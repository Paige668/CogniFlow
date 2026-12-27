"""Writes every Markdown document in eval/docs/ as a PDF to eval/docs-pdf/.

Run from apps/api: ../doc-functions/.venv/bin/python eval/make-pdfs.py
Only the headings are styled; all other text is kept as it is, one PDF paragraph per line.
"""

from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate

here = Path(__file__).parent
target = here / "docs-pdf"
target.mkdir(exist_ok=True)
styles = getSampleStyleSheet()

for source in sorted((here / "docs").glob("*.md")):
    story = []
    for line in source.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        level = len(line) - len(line.lstrip("#"))
        style = styles[f"Heading{level}"] if level else styles["BodyText"]
        story.append(Paragraph(escape(line.lstrip("# ")), style))
    pdf = target / f"{source.stem}.pdf"
    # invariant: no timestamp in the file, so a second run writes the same bytes.
    SimpleDocTemplate(str(pdf), title=source.stem, invariant=1).build(story)
    print(pdf.name, pdf.stat().st_size)
