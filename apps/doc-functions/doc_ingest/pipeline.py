"""One document from uploaded bytes to searchable chunks."""

import logging
import re
from typing import TypedDict

from azure.search.documents import SearchClient
from openai import OpenAI

from .chunking import chunk_text
from .embedding import embed_texts
from .errors import DocumentError
from .extract import extract_text
from .search_index import replace_chunks

logger = logging.getLogger(__name__)

# Clerk user IDs and cuid document IDs. Both end up in index keys and filters, so nothing that
# could change a filter's meaning, such as a quote, may pass.
SAFE_ID = re.compile(r"[A-Za-z0-9_-]+")


class IngestResult(TypedDict):
    """The result file the API reads to update the document's status."""

    userId: str
    documentId: str
    status: str  # READY or FAILED, as in the API's DocumentStatus
    error: str | None  # shown to the user
    text: str | None  # the extracted text, if it got that far
    chunkCount: int


def ingest(
    data: bytes, user_id: str, document_id: str, openai: OpenAI, search: SearchClient
) -> IngestResult:
    """Never raises: every failure becomes a FAILED result, so no document stays PENDING.

    Temporary errors are retried inside the OpenAI and Azure clients. What still fails after that
    is reported instead of raised, so that the Functions host does not retry on top of them.
    """
    result: IngestResult = {
        "userId": user_id,
        "documentId": document_id,
        "status": "FAILED",
        "error": None,
        "text": None,
        "chunkCount": 0,
    }
    try:
        if not SAFE_ID.fullmatch(user_id) or not SAFE_ID.fullmatch(document_id):
            raise ValueError("Unexpected characters in the user or document ID")
        text = extract_text(data)
        result["text"] = text
        chunks = chunk_text(text)
        vectors = embed_texts(openai, [chunk.content for chunk in chunks])
        replace_chunks(search, user_id, document_id, chunks, vectors)
    except DocumentError as error:
        logger.warning("Document %s rejected: %s", document_id, error)
        result["error"] = str(error)
    except Exception:
        # Details stay in the log; the user only learns what happened.
        logger.exception("Document %s failed", document_id)
        result["error"] = "The document could not be processed. Delete it and upload it again."
    else:
        result["status"] = "READY"
        result["chunkCount"] = len(chunks)
        logger.info("Document %s indexed as %d chunks", document_id, len(chunks))
    return result
