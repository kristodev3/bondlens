// Renders an answer to HTML: the small Markdown subset Claude uses (paragraphs,
// headings, bullet/numbered lists, bold, inline code) plus [n] citation markers
// as buttons. Everything is HTML-escaped first, so model output cannot inject markup.
// Pure: no DOM or Vue imports, so it is unit-tested with node:test.

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/** Inline formatting on already-escaped text. Markers only become buttons for known source ids. */
function renderInline(escaped: string, sourceIds: ReadonlySet<number>): string {
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\[(\d+)\]/g, (match, id: string) =>
      sourceIds.has(Number(id))
        ? `<button type="button" class="cite" data-source="${id}" aria-label="Source ${id}">${id}</button>`
        : match,
    );
}

type Block = { kind: "p" | "h"; lines: string[] } | { kind: "ul" | "ol"; items: string[] };

export function renderAnswer(text: string, sourceIds: ReadonlySet<number>): string {
  const blocks: Block[] = [];
  const last = () => blocks.at(-1);

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trimEnd();
    if (line.trim() === "") {
      blocks.push({ kind: "p", lines: [] }); // paragraph break; empty blocks are dropped below
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "h", lines: [heading[1]!] });
    } else if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      const item = (bullet ?? numbered)![1]!;
      const prev = last();
      if (prev?.kind === kind) prev.items.push(item);
      else blocks.push({ kind, items: [item] });
    } else {
      const prev = last();
      if (prev?.kind === "p") prev.lines.push(line);
      else if ((prev?.kind === "ul" || prev?.kind === "ol") && /^\s{2,}/.test(rawLine)) {
        // Indented continuation of the previous list item.
        prev.items[prev.items.length - 1] += ` ${line.trim()}`;
      } else blocks.push({ kind: "p", lines: [line] });
    }
  }

  const inline = (s: string) => renderInline(escapeHtml(s), sourceIds);
  return blocks
    .map((block) => {
      switch (block.kind) {
        case "p":
          return block.lines.length ? `<p>${block.lines.map(inline).join("<br>")}</p>` : "";
        case "h":
          return `<h4>${inline(block.lines[0]!)}</h4>`;
        case "ul":
        case "ol":
          return `<${block.kind}>${block.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${block.kind}>`;
      }
    })
    .join("");
}
