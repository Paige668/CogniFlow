import pytest

from doc_ingest.chunking import CHUNK_OVERLAP, CHUNK_SIZE, chunk_text


def text_of(length: int) -> str:
    # Repeats only every 90 characters, so text from a wrong offset does not match by accident.
    return "".join(chr(33 + i % 90) for i in range(length))


def test_empty_text_has_no_chunks():
    assert chunk_text("") == []


def test_text_of_one_chunk_stays_whole():
    text = text_of(CHUNK_SIZE)
    assert [c.content for c in chunk_text(text)] == [text]


# The same cases as chunking.spec.ts in apps/api.
@pytest.mark.parametrize(
    ("length", "expected"),
    [
        (2000, [(0, 800), (600, 1400), (1200, 2000)]),
        (1400, [(0, 800), (600, 1400)]),  # no last chunk inside the previous one
        (1401, [(0, 800), (600, 1400), (1200, 1401)]),
    ],
)
def test_positions_match_the_typescript_version(length, expected):
    text = text_of(length)
    chunks = chunk_text(text)
    assert [c.index for c in chunks] == list(range(len(expected)))
    assert [c.content for c in chunks] == [text[start:end] for start, end in expected]


def test_every_passage_up_to_the_overlap_is_whole_in_some_chunk():
    text = text_of(3333)
    contents = [c.content for c in chunk_text(text)]
    for start in range(len(text) - CHUNK_OVERLAP + 1):
        assert any(text[start : start + CHUNK_OVERLAP] in content for content in contents)


@pytest.mark.parametrize(("size", "overlap"), [(0, 0), (800, 800), (800, -1)])
def test_invalid_sizes_are_rejected(size, overlap):
    with pytest.raises(ValueError):
        chunk_text("text", size, overlap)
