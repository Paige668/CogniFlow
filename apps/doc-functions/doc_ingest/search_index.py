"""The Azure AI Search index of chunks: its schema, and how a document's chunks are written."""

from azure.search.documents import SearchClient
from azure.search.documents.indexes.models import (
    ExhaustiveKnnAlgorithmConfiguration,
    ExhaustiveKnnParameters,
    SearchableField,
    SearchField,
    SearchFieldDataType,
    SearchIndex,
    SimpleField,
    VectorSearch,
    VectorSearchProfile,
)

from .chunking import Chunk
from .embedding import EMBEDDING_DIMENSIONS

# A request may hold 1000 documents and 16 MB; a chunk with its vector is about 35 KB of JSON.
BATCH_SIZE = 128


def build_index(name: str) -> SearchIndex:
    return SearchIndex(
        name=name,
        fields=[
            SimpleField(name="id", type=SearchFieldDataType.String, key=True),
            # Filterable, because every search must filter on the owner.
            SimpleField(name="userId", type=SearchFieldDataType.String, filterable=True),
            SimpleField(name="documentId", type=SearchFieldDataType.String, filterable=True),
            SimpleField(name="chunkIndex", type=SearchFieldDataType.Int32, filterable=True),
            SearchableField(name="content", type=SearchFieldDataType.String),
            SearchField(
                name="embedding",
                type=SearchFieldDataType.Collection(SearchFieldDataType.Single),
                searchable=True,
                hidden=True,  # used for ranking only, never returned
                vector_search_dimensions=EMBEDDING_DIMENSIONS,
                vector_search_profile_name="exact",
            ),
        ],
        # Exhaustive, not approximate (HNSW): the pgvector search is exact too, so the eval
        # compares the two services and not two algorithms.
        vector_search=VectorSearch(
            algorithms=[
                ExhaustiveKnnAlgorithmConfiguration(
                    name="exact-cosine", parameters=ExhaustiveKnnParameters(metric="cosine")
                )
            ],
            profiles=[
                VectorSearchProfile(name="exact", algorithm_configuration_name="exact-cosine")
            ],
        ),
    )


def replace_chunks(
    client: SearchClient,
    user_id: str,
    document_id: str,
    chunks: list[Chunk],
    vectors: list[list[float]],
) -> None:
    """Makes `chunks` the document's only chunks in the index. Safe to run again.

    A chunk's key is built from the document ID and its position, so a second run overwrites the
    first instead of adding duplicates. The IDs must be checked before (see pipeline.py): they go
    into the key and the filter as they are.
    """
    rows = [
        {
            "id": f"{document_id}-{chunk.index}",
            "userId": user_id,
            "documentId": document_id,
            "chunkIndex": chunk.index,
            "content": chunk.content,
            "embedding": vector,
        }
        for chunk, vector in zip(chunks, vectors, strict=True)
    ]
    for start in range(0, len(rows), BATCH_SIZE):
        _check(client.merge_or_upload_documents(rows[start : start + BATCH_SIZE]))

    # Only there if an earlier run cut the document into more chunks.
    leftover = client.search(
        search_text="*",
        filter=f"documentId eq '{document_id}' and chunkIndex ge {len(chunks)}",
        select=["id"],
    )
    stale = [{"id": row["id"]} for row in leftover]
    for start in range(0, len(stale), BATCH_SIZE):
        _check(client.delete_documents(stale[start : start + BATCH_SIZE]))


def _check(results) -> None:
    # The request can succeed as a whole while single documents in it fail.
    failed = [r for r in results if not r.succeeded]
    if failed:
        raise RuntimeError(
            f"{len(failed)} chunks were not indexed; first: {failed[0].key}: "
            f"{failed[0].error_message}"
        )
