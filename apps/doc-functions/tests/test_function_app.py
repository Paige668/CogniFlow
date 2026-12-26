import json

import azure.functions as func
from fakes import FakeOpenAI, FakeSearch

import function_app


class Output:
    def set(self, value):
        self.value = value


def test_takes_the_ids_from_the_blob_path_and_writes_the_result_file(monkeypatch):
    search = FakeSearch()
    monkeypatch.setattr(function_app, "_openai", FakeOpenAI)
    monkeypatch.setattr(function_app, "_search", lambda: search)
    blob = func.blob.InputStream(data="Résumé".encode(), name="documents/user_a/doc1/source")
    out = Output()

    function_app.ingest_document.build().get_user_function()(blob, out)

    assert json.loads(out.value) == {
        "userId": "user_a",
        "documentId": "doc1",
        "status": "READY",
        "error": None,
        "text": "Résumé",
        "chunkCount": 1,
    }
    assert search.docs["doc1-0"]["userId"] == "user_a"


def test_the_output_is_in_another_container_than_the_trigger():
    bindings = {b.name: b for b in function_app.ingest_document.build().get_bindings()}
    assert bindings["source"].path.startswith("documents/")
    assert bindings["result"].path.startswith("results/")
