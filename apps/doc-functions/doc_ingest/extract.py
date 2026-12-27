"""Turns the bytes of an uploaded file into text."""

import io
import logging

from pypdf import PdfReader
from pypdf.errors import FileNotDecryptedError

from .errors import DocumentError

logger = logging.getLogger(__name__)

# The PDF header may be preceded by a few other bytes, so look for it near the start.
PDF_HEADER_WINDOW = 1024


def extract_text(data: bytes) -> str:
    """Decides by the content, not by the file type the browser claimed, which can be wrong."""
    if b"%PDF-" in data[:PDF_HEADER_WINDOW]:
        text = _extract_pdf(data)
        if not text.strip():
            raise DocumentError(
                "No text found in this PDF. It may be a scan; reading text from images "
                "is not supported."
            )
        return text

    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise DocumentError("Only PDF and UTF-8 text files are supported.") from None
    if "\x00" in text:
        raise DocumentError("Only PDF and UTF-8 text files are supported.")
    if not text.strip():
        raise DocumentError("Document has no text to search.")
    return text


def _extract_pdf(data: bytes) -> str:
    try:
        reader = PdfReader(io.BytesIO(data))
        pages = [page.extract_text() for page in reader.pages]
    except FileNotDecryptedError:
        raise DocumentError("This PDF is password-protected.") from None
    except Exception:
        # pypdf raises many exception types on damaged files, not only its own.
        logger.exception("PDF could not be parsed")
        raise DocumentError("This PDF could not be read. The file may be damaged.") from None

    text = "\n\n".join(pages)
    # A broken font table can yield NUL characters, which PostgreSQL rejects in text, and lone
    # surrogates, which cannot be encoded as UTF-8.
    return text.replace("\x00", "").encode("utf-8", "replace").decode("utf-8")
