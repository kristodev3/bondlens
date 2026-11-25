import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chunkPages, normalizeText } from "./chunking.js";

describe("normalizeText", () => {
  it("strips NUL, collapses spaces, and limits blank lines", () => {
    assert.equal(normalizeText("  a\u0000b \t c\r\n\n\n\nd  "), "ab c\n\nd");
  });
});

describe("chunkPages", () => {
  it("keeps a short page as one chunk with its 1-based page number", () => {
    assert.deepEqual(chunkPages(["", "Kupon 7,50% per tahun."]), [{ pageNumber: 2, content: "Kupon 7,50% per tahun." }]);
  });

  it("returns nothing for pages without text", () => {
    assert.deepEqual(chunkPages(["", "   ", "\n"]), []);
  });

  it("splits long pages within the size limit, with overlap, never across pages", () => {
    const sentence = (i: number) => `Kalimat nomor ${i} menjelaskan ketentuan obligasi secara rinci.`;
    const longPage = Array.from({ length: 80 }, (_, i) => sentence(i)).join(" ");
    const options = { maxChars: 500, overlapChars: 100 };
    const chunks = chunkPages([longPage, "Halaman dua."], options);

    const pageOne = chunks.filter((c) => c.pageNumber === 1);
    assert.ok(pageOne.length > 1);
    assert.ok(pageOne.every((c) => c.content.length <= options.maxChars));
    assert.deepEqual(chunks.at(-1), { pageNumber: 2, content: "Halaman dua." });

    // Consecutive chunks share text, and the first sentence and the last sentence both survive.
    for (let i = 1; i < pageOne.length; i++) {
      const tail = pageOne[i - 1]!.content.slice(-40);
      assert.ok(pageOne[i]!.content.includes(tail.slice(tail.indexOf(" ") + 1)), `chunk ${i} lacks overlap`);
    }
    assert.ok(pageOne[0]!.content.startsWith(sentence(0)));
    assert.ok(pageOne.at(-1)!.content.endsWith(sentence(79)));
  });

  it("prefers sentence boundaries when splitting", () => {
    const text = `${"a".repeat(300)}. ${"b".repeat(300)}`;
    const [first] = chunkPages([text], { maxChars: 400, overlapChars: 50 });
    assert.equal(first?.content, `${"a".repeat(300)}.`);
  });
});
