"""Embeds text with OpenAI."""

from openai import OpenAI

# Must be the model the API embeds queries with (EMBEDDING_MODEL in
# apps/api/src/embedding.service.ts), or queries and chunks cannot be compared.
EMBEDDING_MODEL = "text-embedding-3-small"
EMBEDDING_DIMENSIONS = 1536

# OpenAI limits both the texts (2048) and the tokens (300,000) of one request. 128 chunks of 800
# characters stay below the token limit even at two tokens per character.
BATCH_SIZE = 128


def embed_texts(client: OpenAI, texts: list[str]) -> list[list[float]]:
    """Returns one vector per text, in the same order."""
    vectors: list[list[float]] = []
    for start in range(0, len(texts), BATCH_SIZE):
        batch = texts[start : start + BATCH_SIZE]
        response = client.embeddings.create(model=EMBEDDING_MODEL, input=batch)
        items = sorted(response.data, key=lambda item: item.index)
        if len(items) != len(batch):
            raise RuntimeError(f"Asked for {len(batch)} embeddings, got {len(items)}")
        vectors.extend(item.embedding for item in items)
    return vectors
