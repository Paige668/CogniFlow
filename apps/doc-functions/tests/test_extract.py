import pytest
from pdfs import encrypted_pdf, pdf_with_pages, scanned_pdf

from doc_ingest.errors import DocumentError
from doc_ingest.extract import extract_text


def test_reads_every_page_of_a_pdf_in_order():
    text = extract_text(pdf_with_pages("Budget is 40,000 euros", "Deadline is Friday"))
    assert text.index("Budget is 40,000 euros") < text.index("Deadline is Friday")


def test_reads_a_text_file_unchanged():
    text = "# Überblick\r\n\nCafé 🙂\n"
    assert extract_text(text.encode()) == text


def test_opens_a_pdf_that_only_restricts_editing():
    # Encrypted, but with an empty password for reading, as many published PDFs are.
    assert "Open to read" in extract_text(encrypted_pdf("Open to read", user_password=""))


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (scanned_pdf(), "may be a scan"),
        (encrypted_pdf("secret", user_password="pw"), "password-protected"),
        (b"%PDF-1.7 this is not really a PDF", "could not be read"),
        (b"\x89PNG\r\n\x1a\n\xff\xfe", "Only PDF and UTF-8"),
        (b"text with a \x00 byte", "Only PDF and UTF-8"),
        (b" \n\t", "no text"),
        (b"", "no text"),
    ],
    ids=["scan", "password", "damaged", "image", "nul", "blank", "empty"],
)
def test_says_why_a_file_cannot_be_used(data, message):
    with pytest.raises(DocumentError, match=message):
        extract_text(data)
