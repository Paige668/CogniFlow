"""Creates or updates the search index. Reads SEARCH_ENDPOINT, SEARCH_INDEX and SEARCH_API_KEY."""

import os
import sys
from pathlib import Path

from azure.core.credentials import AzureKeyCredential
from azure.search.documents.indexes import SearchIndexClient

sys.path.insert(0, str(Path(__file__).parents[1]))
from doc_ingest.search_index import build_index  # noqa: E402

client = SearchIndexClient(
    os.environ["SEARCH_ENDPOINT"], AzureKeyCredential(os.environ["SEARCH_API_KEY"])
)
index = client.create_or_update_index(build_index(os.environ["SEARCH_INDEX"]))
print(f"Index {index.name}: {len(index.fields)} fields")
