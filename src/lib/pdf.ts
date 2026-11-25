import { extractText, getDocumentProxy } from "unpdf";

/** Checks the PDF magic bytes; the client-supplied MIME type is not trusted. */
export function isPdf(data: Uint8Array): boolean {
  return Buffer.from(data.subarray(0, 5)).toString("latin1") === "%PDF-";
}

/** Returns the text of each page, index 0 = page 1. */
export async function extractPages(data: Uint8Array): Promise<string[]> {
  // Copy: pdf.js may detach the buffer it is given, and the caller still holds it.
  const pdf = await getDocumentProxy(new Uint8Array(data));
  try {
    const { text } = await extractText(pdf, { mergePages: false });
    return text;
  } finally {
    await pdf.loadingTask.destroy();
  }
}
