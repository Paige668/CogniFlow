// About one or two paragraphs: small enough that a chunk is about one topic, so its vector is not
// diluted by the rest of the document, and large enough to keep a fact together with its context.
export const CHUNK_SIZE = 800;
// Neighbouring chunks share this many characters. Any passage of at most CHUNK_OVERLAP characters,
// wherever it starts, then lies whole inside at least one chunk instead of being cut in two.
export const CHUNK_OVERLAP = 200;

export interface Chunk {
  index: number; // position of the chunk in the document, from 0
  start: number; // offset of its first character in the document
  end: number; // offset just after its last character
  content: string;
}

/**
 * Splits text into chunks of `size` characters (the last one may be shorter); each chunk starts
 * `size - overlap` characters after the previous one. Counts UTF-16 code units, as String.slice does.
 */
export function chunkText(
  text: string,
  size = CHUNK_SIZE,
  overlap = CHUNK_OVERLAP,
): Chunk[] {
  if (!Number.isInteger(size) || size <= 0) {
    throw new RangeError('size must be a positive integer');
  }
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= size) {
    throw new RangeError('overlap must be an integer from 0 to size - 1');
  }

  const step = size - overlap;
  const chunks: Chunk[] = [];
  for (let start = 0; start < text.length; start += step) {
    const end = Math.min(start + size, text.length);
    chunks.push({
      index: chunks.length,
      start,
      end,
      content: text.slice(start, end),
    });
    // Stop at the first chunk that reaches the end: a further chunk would lie inside this one.
    if (end === text.length) break;
  }
  return chunks;
}
