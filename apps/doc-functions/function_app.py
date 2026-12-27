"""Azure Function: a new file in Blob Storage becomes searchable chunks in Azure AI Search."""

import json
import os
from functools import lru_cache

import azure.functions as func
from azure.core.credentials import AzureKeyCredential
from azure.search.documents import SearchClient
from openai import OpenAI

from doc_ingest.pipeline import ingest

app = func.FunctionApp()

# Name of the setting that holds the storage account's connection string.
STORAGE = "DOCUMENTS_STORAGE"


# Created on first use and then kept, so that a warm instance reuses its connections.
@lru_cache
def _openai() -> OpenAI:
    return OpenAI(api_key=os.environ["OPENAI_API_KEY"], max_retries=4)


@lru_cache
def _search() -> SearchClient:
    return SearchClient(
        endpoint=os.environ["SEARCH_ENDPOINT"],
        index_name=os.environ["SEARCH_INDEX"],
        credential=AzureKeyCredential(os.environ["SEARCH_API_KEY"]),
    )


# The result goes to another container: a file written to `documents` would trigger this again.
@app.function_name("ingest_document")
@app.blob_trigger(
    arg_name="source",
    path="documents/{userId}/{documentId}/source",
    connection=STORAGE,
    source=func.BlobSource.EVENT_GRID,  # the only kind the Flex Consumption plan supports
)
@app.blob_output(arg_name="result", path="results/{userId}/{documentId}.json", connection=STORAGE)
def ingest_document(source: func.InputStream, result: func.Out[str]) -> None:
    _container, user_id, document_id, _file = source.name.split("/")
    outcome = ingest(source.read(), user_id, document_id, _openai(), _search())
    result.set(json.dumps(outcome, ensure_ascii=False))
