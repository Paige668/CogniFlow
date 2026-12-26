"""Splits text into overlapping chunks: the Python twin of apps/api/src/documents/chunking.ts.

Both must cut the same way, or the pgvector and Azure results of the eval are not comparable.
One known difference: this counts Unicode code points and the TypeScript version UTF-16 code
units, so positions shift after a character outside the Basic Multilingual Plane (e.g. an emoji).
"""

from dataclasses import dataclass

CHUNK_SIZE = 800
CHUNK_OVERLAP = 200


@dataclass(frozen=True)
class Chunk:
    index: int  # position of the chunk in the document, from 0
    content: str


def chunk_text(text: str, size: int = CHUNK_SIZE, overlap: int = CHUNK_OVERLAP) -> list[Chunk]:
    if size <= 0:
        raise ValueError("size must be positive")
    if not 0 <= overlap < size:
        raise ValueError("overlap must be from 0 to size - 1")

    chunks: list[Chunk] = []
    for start in range(0, len(text), size - overlap):
        chunks.append(Chunk(index=len(chunks), content=text[start : start + size]))
        # Stop at the first chunk that reaches the end: a further one would lie inside it.
        if start + size >= len(text):
            break
    return chunks
