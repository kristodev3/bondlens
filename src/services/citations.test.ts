import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { assembleAnswer, toSearchResult } from "./citations.js";
import type { RetrievedChunk } from "./retrieval.js";

const chunk = (pageNumber: number, content: string): RetrievedChunk => ({
  chunkId: String(pageNumber),
  documentId: "11111111-1111-4111-8111-111111111111",
  documentTitle: "Prospektus Contoh",
  pageNumber,
  content,
  distance: 0.2,
});

const text = (value: string, cites: Array<{ index: number; cited: string }> = []): Anthropic.TextBlock => ({
  type: "text",
  text: value,
  citations: cites.length
    ? cites.map(({ index, cited }) => ({
        type: "search_result_location",
        search_result_index: index,
        cited_text: cited,
        source: "test",
        title: null,
        start_block_index: 0,
        end_block_index: 1,
      }))
    : null,
});

const chunks = [
  chunk(2, "Seri A: bunga tetap 7,50% per tahun,\nSeri B: bunga tetap 8,25% per tahun,"),
  chunk(4, "a. Rasio total utang terhadap ekuitas tidak lebih dari 2,5 kali."),
];
const RATIO_LINE = "a. Rasio total utang terhadap ekuitas tidak lebih dari 2,5 kali.";

describe("assembleAnswer", () => {
  it("appends a marker after a paraphrased cited span", () => {
    const { answer, sources } = assembleAnswer(
      [text("Seri A berkupon "), text("7,50% per tahun", [{ index: 0, cited: "Seri A: bunga tetap 7,50% per tahun," }]), text(".")],
      chunks,
    );
    assert.equal(answer, "Seri A berkupon 7,50% per tahun [1].");
    assert.deepEqual(
      sources.map((s) => [s.id, s.pageNumber]),
      [[1, 2]],
    );
  });

  it("drops a copy that restates the figures of a finished sentence and moves the marker before the period", () => {
    const { answer, sources } = assembleAnswer(
      [text("Debt to equity may not exceed 2.5 times. "), text(RATIO_LINE, [{ index: 1, cited: RATIO_LINE }]), text("\nNext point.")],
      chunks,
    );
    assert.equal(answer, "Debt to equity may not exceed 2.5 times [1].\nNext point.");
    assert.deepEqual(sources[0]?.quotes, [RATIO_LINE]);
  });

  it("drops a restating copy wrapped in brackets along with the brackets", () => {
    const { answer } = assembleAnswer(
      [text("Debt to equity must stay at or below 2.5 times ("), text(RATIO_LINE, [{ index: 1, cited: RATIO_LINE }]), text(").\nNext.")],
      chunks,
    );
    assert.equal(answer, "Debt to equity must stay at or below 2.5 times [1].\nNext.");
  });

  it("merges markers instead of repeating them (real prospectus output)", () => {
    const cited = "Seri A: 10,50% (sepuluh koma lima persen) per tahun,Seri B: 11,00% (sebelas persen) per tahun";
    const { answer } = assembleAnswer(
      [
        text("Seri A memiliki kupon tetap 10,50% per tahun, sedangkan Seri B 11,00% per tahun.", [{ index: 0, cited }]),
        text(", dan Seri B: 11,00% (sebelas persen) per tahun", [{ index: 0, cited }]),
        text(".\n\nUntuk jatuh tempo..."),
      ],
      chunks,
    );
    assert.equal(answer, "Seri A memiliki kupon tetap 10,50% per tahun, sedangkan Seri B 11,00% per tahun [1].\n\nUntuk jatuh tempo...");
  });

  it("drops a restating copy without numbers when most of its words are already on the line (real prospectus output)", () => {
    const cited = "Pelunasan masing-masing seri Obligasi akan dilakukan secara penuh (bullet payment) pada saat jatuh tempo.";
    const { answer } = assembleAnswer(
      [
        text("Pelunasan tiap seri dilakukan sekaligus pada saat jatuh tempo ("),
        text(cited, [{ index: 0, cited }]),
        text(")."),
      ],
      chunks,
    );
    assert.equal(answer, "Pelunasan tiap seri dilakukan sekaligus pada saat jatuh tempo [1].");
  });

  it("keeps a copy that carries new information", () => {
    const { answer } = assembleAnswer([text("Both series pay fixed coupons. "), text(RATIO_LINE, [{ index: 1, cited: RATIO_LINE }])], chunks);
    assert.equal(answer, `Both series pay fixed coupons. ${RATIO_LINE} [1]`);
  });

  it("keeps a copy that completes an unfinished sentence", () => {
    const { answer } = assembleAnswer([text("Dokumen menyatakan: "), text(RATIO_LINE, [{ index: 1, cited: RATIO_LINE }])], chunks);
    assert.equal(answer, `Dokumen menyatakan: ${RATIO_LINE} [1]`);
  });

  it("keeps a copied phrase woven into the sentence", () => {
    const line = "1. Sekitar 60% untuk pembangunan pembangkit listrik tenaga surya di Nusa Tenggara Timur.";
    const { answer } = assembleAnswer(
      [
        text("Sekitar 60% dipakai untuk "),
        text("pembangunan pembangkit listrik tenaga surya di Nusa Tenggara Timur", [{ index: 0, cited: line }]),
        text("."),
      ],
      chunks,
    );
    assert.equal(answer, "Sekitar 60% dipakai untuk pembangunan pembangkit listrik tenaga surya di Nusa Tenggara Timur [1].");
  });

  it("keeps a copy that completes a sentence even when the paragraph mentions the same words (real prospectus output)", () => {
    const cited = "Pada saat Prospektus ini diterbitkan, Perseroan dalam tahap negosiasi dengan pemilik lahan untuk rencana akuisisi tersebut.";
    const { answer } = assembleAnswer(
      [
        text("Perseroan akan memakai pinjaman bank untuk tetap mencapai rencana akuisisi tersebut. Pada saat prospektus disusun, "),
        text("Perseroan dalam tahap negosiasi dengan pemilik lahan untuk rencana akuisisi tersebut.", [{ index: 0, cited }]),
      ],
      chunks,
    );
    assert.equal(
      answer,
      "Perseroan akan memakai pinjaman bank untuk tetap mencapai rencana akuisisi tersebut. Pada saat prospektus disusun, Perseroan dalam tahap negosiasi dengan pemilik lahan untuk rencana akuisisi tersebut. [1]",
    );
  });

  it("treats a copy as verbatim even when the model adds punctuation between source lines (real prospectus output)", () => {
    const cited = "Divisi Treasury, Grup Kustodian dan Wali AmanatMenara Taspen Lantai 1Jl. Jend. Sudirman Kav. 2, Jakarta 10220";
    const { answer } = assembleAnswer(
      [
        text("- Alamat: Menara Taspen Lantai 1, Jl. Jend. Sudirman Kav. 2, Jakarta 10220 ("),
        text("Divisi Treasury, Grup Kustodian dan Wali Amanat, Menara Taspen Lantai 1, Jl. Jend. Sudirman Kav. 2, Jakarta 10220", [{ index: 0, cited }]),
        text(")"),
      ],
      chunks,
    );
    assert.equal(answer, "- Alamat: Menara Taspen Lantai 1, Jl. Jend. Sudirman Kav. 2, Jakarta 10220 [1]");
  });

  it("only compares against the current line, not earlier bullets", () => {
    const { answer } = assembleAnswer(
      [text("- Leverage: at most 2.5 times.\n- Ratio clause: "), text(RATIO_LINE, [{ index: 1, cited: RATIO_LINE }])],
      chunks,
    );
    assert.equal(answer, `- Leverage: at most 2.5 times.\n- Ratio clause: ${RATIO_LINE} [1]`);
  });

  it("numbers sources by first citation and collects distinct quotes per source", () => {
    const { answer, sources } = assembleAnswer(
      [
        text("Leverage capped", [{ index: 1, cited: "ratio line" }]),
        text("; coupon A", [{ index: 0, cited: "Seri A line" }]),
        text("; coupon B", [{ index: 0, cited: "Seri B line" }]),
        text("; coupon A again", [{ index: 0, cited: "Seri A line" }]),
      ],
      chunks,
    );
    assert.equal(answer, "Leverage capped [1]; coupon A [2]; coupon B [2]; coupon A again [2]");
    assert.deepEqual(
      sources.map((s) => ({ id: s.id, page: s.pageNumber, quotes: s.quotes })),
      [
        { id: 1, page: 4, quotes: ["ratio line"] },
        { id: 2, page: 2, quotes: ["Seri A line", "Seri B line"] },
      ],
    );
  });

  it("returns no sources for an uncited answer and ignores thinking blocks", () => {
    const thinking = { type: "thinking", thinking: "", signature: "sig" } as Anthropic.ContentBlock;
    const { answer, sources } = assembleAnswer(
      [thinking, text("Informasi tersebut tidak ditemukan dalam dokumen.")],
      chunks,
    );
    assert.equal(answer, "Informasi tersebut tidak ditemukan dalam dokumen.");
    assert.equal(sources.length, 0);
  });

  it("ignores citations that point outside the retrieved chunks", () => {
    const { answer, sources } = assembleAnswer([text("Claim", [{ index: 9, cited: "x" }])], chunks);
    assert.equal(answer, "Claim");
    assert.equal(sources.length, 0);
  });
});

describe("toSearchResult", () => {
  it("splits a chunk into one citable block per non-empty line", () => {
    const result = toSearchResult(chunk(7, "line one\n\nline two\n"));
    assert.equal(result.source, "bondlens://documents/11111111-1111-4111-8111-111111111111#page=7");
    assert.equal(result.title, "Prospektus Contoh (page 7)");
    assert.deepEqual(
      result.content.map((b) => b.text),
      ["line one", "line two"],
    );
    assert.deepEqual(result.citations, { enabled: true });
  });
});
