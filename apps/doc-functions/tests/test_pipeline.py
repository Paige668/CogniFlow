import pytest
from fakes import FakeOpenAI, FakeSearch
from pdfs import pdf_with_pages, scanned_pdf

from doc_ingest.embedding import BATCH_SIZE, EMBEDDING_DIMENSIONS
from doc_ingest.pipeline import ingest
from doc_ingest.search_index import build_index


@pytest.fixture
def search():
    return FakeSearch()


def run(data: bytes, search, openai=None, user="user_a", doc="doc1"):
    return ingest(data, user, doc, openai or FakeOpenAI(), search)


def test_indexes_a_pdf_and_reports_ready(search):
    result = run(pdf_with_pages("Budget is 40,000 euros"), search)

    assert result["status"] == "READY"
    assert result["error"] is None
    assert result["chunkCount"] == 1
    assert "Budget is 40,000 euros" in result["text"]
    assert search.docs["doc1-0"]["content"] == result["text"]


def test_every_chunk_carries_its_owner_and_its_own_vector(search):
    # More chunks than one batch holds, so batches must be joined in the right order.
    text = "".join(f"{i:06d}" for i in range(100 * (BATCH_SIZE + 5)))
    result = run(text.encode(), search)

    assert result["chunkCount"] == len(search.docs) > BATCH_SIZE
    for i in range(result["chunkCount"]):
        doc = search.docs[f"doc1-{i}"]
        assert (doc["userId"], doc["documentId"], doc["chunkIndex"]) == ("user_a", "doc1", i)
        assert doc["content"] == text[i * 600 : i * 600 + 800]
        assert doc["embedding"][0] == i


def test_running_twice_changes_nothing(search):
    data = ("x" * 2000).encode()
    run(data, search)
    keys = set(search.docs)
    run(data, search)
    assert set(search.docs) == keys == {"doc1-0", "doc1-1", "doc1-2"}


def test_removes_chunks_left_by_a_longer_earlier_run_of_this_document_only(search):
    run(("x" * 2000).encode(), search)
    run(("x" * 2000).encode(), search, user="user_b", doc="doc2")
    run(b"short", search)
    assert set(search.docs) == {"doc1-0", "doc2-0", "doc2-1", "doc2-2"}


def test_a_scan_fails_with_the_reason_and_without_an_openai_call(search):
    openai = FakeOpenAI()
    result = run(scanned_pdf(), search, openai)

    assert result["status"] == "FAILED"
    assert "may be a scan" in result["error"]
    assert openai.batches == []
    assert search.docs == {}


def test_a_service_error_fails_without_showing_its_details(search):
    result = run(b"text", search, FakeOpenAI(RuntimeError("key sk-secret rejected")))

    assert result["status"] == "FAILED"
    assert "could not be processed" in result["error"]
    assert "sk-secret" not in str(result)


def test_is_not_ready_when_the_index_rejects_a_single_chunk(search):
    search.reject = {"doc1-1"}
    assert run(("x" * 2000).encode(), search)["status"] == "FAILED"


@pytest.mark.parametrize("bad", ["x' or userId ne '", "a/b", "", "doc1\n"])
def test_ids_that_could_change_a_filter_are_refused(search, bad):
    assert run(b"text", search, doc=bad)["status"] == "FAILED"
    assert run(b"text", search, user=bad)["status"] == "FAILED"
    assert search.docs == {}


def test_the_index_has_exactly_the_fields_that_are_written(search):
    run(b"text", search)
    index = build_index("chunks")
    fields = {field.name: field for field in index.fields}

    assert set(fields) == set(search.docs["doc1-0"])
    assert fields["userId"].filterable
    assert fields["embedding"].vector_search_dimensions == EMBEDDING_DIMENSIONS
