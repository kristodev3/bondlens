import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderAnswer } from "./answer.js";

const ids = new Set([1, 2]);

describe("renderAnswer", () => {
  it("escapes HTML before formatting", () => {
    assert.equal(
      renderAnswer('<img src=x onerror="alert(1)"> **tebal**', ids),
      "<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt; <strong>tebal</strong></p>",
    );
  });

  it("turns known markers into buttons and leaves unknown ones as text", () => {
    const html = renderAnswer("Kupon 11% [1][2], lihat [3].", ids);
    assert.match(html, /data-source="1"/);
    assert.match(html, /data-source="2"/);
    assert.match(html, /lihat \[3\]\./);
  });

  it("groups lists, headings and paragraphs", () => {
    const html = renderAnswer("## Hasil\n- satu\n- dua\n\n1. a\n2. b\nbaris\nlanjut", ids);
    assert.equal(html, "<h4>Hasil</h4><ul><li>satu</li><li>dua</li></ul><ol><li>a</li><li>b</li></ol><p>baris<br>lanjut</p>");
  });

  it("joins indented continuation lines into the list item", () => {
    assert.equal(renderAnswer("- satu\n  lanjutan", ids), "<ul><li>satu lanjutan</li></ul>");
  });
});
