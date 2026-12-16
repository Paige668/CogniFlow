import { CHUNK_OVERLAP, CHUNK_SIZE, chunkText } from './chunking';

// Printable characters that repeat only every 90 positions, so content copied from a wrong offset
// does not match the expected slice by accident.
const textOf = (length: number) =>
  Array.from({ length }, (_, i) => String.fromCharCode(33 + (i % 90))).join('');

describe('chunkText', () => {
  it('returns no chunks for an empty text', () => {
    expect(chunkText('')).toEqual([]);
  });

  it('keeps a text no longer than one chunk whole', () => {
    const text = textOf(CHUNK_SIZE);
    expect(chunkText(text)).toEqual([
      { index: 0, start: 0, end: CHUNK_SIZE, content: text },
    ]);
  });

  it('starts each chunk size - overlap after the previous one, and ends at the text', () => {
    const chunks = chunkText(textOf(2000), 800, 200);
    expect(chunks.map((c) => [c.index, c.start, c.end])).toEqual([
      [0, 0, 800],
      [1, 600, 1400],
      [2, 1200, 2000],
    ]);
  });

  it('does not add a last chunk that lies inside the previous one', () => {
    // Without the early stop, a third chunk [1200, 1400) would repeat the end of the second.
    const chunks = chunkText(textOf(1400), 800, 200);
    expect(chunks.map((c) => [c.start, c.end])).toEqual([
      [0, 800],
      [600, 1400],
    ]);
  });

  it('copies the text exactly, and neighbours share exactly `overlap` characters', () => {
    const text = textOf(3333);
    const chunks = chunkText(text);
    for (const c of chunks) expect(c.content).toBe(text.slice(c.start, c.end));
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i - 1].end - chunks[i].start).toBe(CHUNK_OVERLAP);
    }
    expect(chunks[0].start).toBe(0);
    expect(chunks[chunks.length - 1].end).toBe(text.length);
  });

  it('puts every passage of up to `overlap` characters whole inside some chunk', () => {
    const text = textOf(3333);
    const chunks = chunkText(text);
    for (let start = 0; start + CHUNK_OVERLAP <= text.length; start++) {
      const end = start + CHUNK_OVERLAP;
      expect(chunks.some((c) => c.start <= start && end <= c.end)).toBe(true);
    }
  });

  it.each([
    [0, 0],
    [800, 800],
    [800, -1],
    [800.5, 200],
  ])('rejects size %p with overlap %p', (size, overlap) => {
    expect(() => chunkText('text', size, overlap)).toThrow(RangeError);
  });
});
