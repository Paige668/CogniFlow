"""Stand-ins for the two services, with only the calls the code makes."""

import re
from types import SimpleNamespace

from doc_ingest.embedding import EMBEDDING_DIMENSIONS


class FakeOpenAI:
    """The vector of the n-th text ever sent starts with n, so a mix-up is visible."""

    def __init__(self, error: Exception | None = None):
        self.embeddings = self
        self.batches: list[list[str]] = []
        self.error = error

    def create(self, model: str, input: list[str]):
        if self.error:
            raise self.error
        first = sum(len(batch) for batch in self.batches)
        self.batches.append(input)
        data = [
            SimpleNamespace(
                index=i, embedding=[float(first + i)] + [0.0] * (EMBEDDING_DIMENSIONS - 1)
            )
            for i in range(len(input))
        ]
        return SimpleNamespace(data=data[::-1])  # order is not guaranteed, only `index` is


class FakeSearch:
    """Keeps documents by key, as the real index does, and applies the one filter used."""

    def __init__(self):
        self.docs: dict[str, dict] = {}
        self.reject: set[str] = set()

    def merge_or_upload_documents(self, documents):
        for doc in documents:
            if doc["id"] not in self.reject:
                self.docs[doc["id"]] = doc
        return self._results(documents)

    def delete_documents(self, documents):
        for doc in documents:
            self.docs.pop(doc["id"], None)
        return self._results(documents)

    def search(self, search_text, filter, select):
        match = re.fullmatch(r"documentId eq '([\w-]+)' and chunkIndex ge (\d+)", filter)
        assert match, f"unexpected filter: {filter}"
        return [
            {"id": doc["id"]}
            for doc in self.docs.values()
            if doc["documentId"] == match[1] and doc["chunkIndex"] >= int(match[2])
        ]

    def _results(self, documents):
        return [
            SimpleNamespace(
                key=doc["id"], succeeded=doc["id"] not in self.reject, error_message="too big"
            )
            for doc in documents
        ]
