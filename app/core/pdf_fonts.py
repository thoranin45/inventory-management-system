"""Fonts for PDF documents (reportlab): Sarabun for Thai, Inter for Latin.

reportlab's built-in Helvetica has no Thai glyphs, so Thai names and
addresses would print as empty boxes. UI pack 2 (Owner decision 2026-12-10):
Thai text prints in Sarabun and Latin letters, digits and punctuation in
Inter, the same Latin face as the screen. Both are under the SIL Open Font
License 1.1 (app/assets/fonts/Sarabun-OFL.txt and Inter-OFL.txt). Sarabun is
the unchanged google/fonts file; Inter is a static Regular/Bold instance of
the variable font, cut to Latin, with tabular digits (see
app/assets/fonts/README.md).

reportlab uses one font per text run and has no font fallback, so
``mixed_script()`` puts each all-Latin word of a paragraph in a
``<font face="Inter">`` tag and leaves words with Thai in Sarabun.
``doc_paragraph()`` does that for every paragraph of a document.

Thai needs complex text shaping: a tone mark over an upper vowel (e.g. the
tone mark in "ที่", "ซื้อ", "ดื่ม") must be moved or swapped for a variant glyph,
or it is drawn on top of the vowel. reportlab 5 does this with uharfbuzz, but
only for a paragraph style with ``shaping=1``. Build every document paragraph
style with ``thai_style()`` so shaping is never forgotten (F1-0; reportlab
4.2.2 could not shape at all, verified on a rendered sample in F0a).
"""
import re
from pathlib import Path

from reportlab.lib.fonts import addMapping
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph

try:  # reportlab shapes text only when uharfbuzz is importable
    import uharfbuzz  # noqa: F401
except ImportError:  # pragma: no cover - requirements.txt pins it
    uharfbuzz = None

FONT_DIR = Path(__file__).resolve().parent.parent / "assets" / "fonts"
THAI_FONT = "Sarabun"
THAI_FONT_BOLD = "Sarabun-Bold"
LATIN_FONT = "Inter"
LATIN_FONT_BOLD = "Inter-Bold"

_FILES = {
    THAI_FONT: "Sarabun-Regular.ttf",
    THAI_FONT_BOLD: "Sarabun-Bold.ttf",
    LATIN_FONT: "Inter-Regular.ttf",
    LATIN_FONT_BOLD: "Inter-Bold.ttf",
}

_latin_chars: frozenset[int] | None = None


def register_thai_fonts() -> tuple[str, str]:
    """Register the document fonts once; returns the Thai (regular, bold) names.

    Inter is registered too, with its bold mapping, for ``mixed_script()``.
    """
    registered = set(pdfmetrics.getRegisteredFontNames())
    for name, filename in _FILES.items():
        if name not in registered:
            pdfmetrics.registerFont(TTFont(name, str(FONT_DIR / filename)))
    for family, bold in ((THAI_FONT, THAI_FONT_BOLD), (LATIN_FONT, LATIN_FONT_BOLD)):
        addMapping(family, 0, 0, family)
        addMapping(family, 1, 0, bold)
        addMapping(family, 0, 1, family)
        addMapping(family, 1, 1, bold)
    return THAI_FONT, THAI_FONT_BOLD


def _inter_has(cp: int) -> bool:
    global _latin_chars
    if _latin_chars is None:
        register_thai_fonts()
        _latin_chars = frozenset(pdfmetrics.getFont(LATIN_FONT).face.charToGlyph)
    return cp in _latin_chars


def _is_latin(ch: str) -> bool:
    cp = ord(ch)
    return not (0x0E00 <= cp <= 0x0E7F) and _inter_has(cp)


# markup tokens: a tag, a run of spaces, or a word (which may hold entities from escape())
_TOKEN = re.compile(r"<[^>]*>|\s+|[^\s<]+|<")
_ENTITY = re.compile(r"&#?\w+;")


def _latin_word(word: str) -> bool:
    text = _ENTITY.sub("", word)  # an entity (&amp; &lt; &gt;) stands for a Latin character
    return all(_is_latin(ch) for ch in text)


def mixed_script(markup: str, *, bold: bool = False) -> str:
    """Wrap every Latin run of paragraph markup in a ``<font face>`` tag for Inter.

    ``markup`` is reportlab paragraph text: escaped characters plus tags such
    as ``<br/>``. The split is per word, never inside one: reportlab shapes a
    word with the font of its first character, so a word that mixes fonts
    prints wrong glyphs. A word with any Thai letter, or any character Inter
    does not have, stays whole in the paragraph's own font (Sarabun, which
    also has Latin glyphs): "(อโศก)", "มล.", "600มล.". Words that are all
    Latin, digits or punctuation go to Inter, together with the spaces
    between them. Tags are copied as they are and end a run.
    """
    face = LATIN_FONT_BOLD if bold else LATIN_FONT
    out: list[str] = []
    run: list[str] = []
    pending_space = ""

    def flush() -> None:
        if run:
            out.append(f'<font face="{face}">{"".join(run)}</font>')
            run.clear()

    for tok in _TOKEN.findall(markup):
        if tok.isspace():
            if run:
                pending_space += tok  # kept inside the run only if another Latin word follows
            else:
                out.append(tok)
            continue
        if tok.startswith("<") or not _latin_word(tok):
            flush()
            out.append(pending_space)
            pending_space = ""
            out.append(tok)
            continue
        run.append(pending_space + tok)
        pending_space = ""
    flush()
    out.append(pending_space)
    return "".join(out)


def thai_style(name: str, *, bold: bool = False, **kwargs) -> ParagraphStyle:
    """A ParagraphStyle in the Thai font with text shaping switched on.

    Raises if shaping cannot run (uharfbuzz missing), so a document never
    silently prints misplaced Thai tone marks.
    """
    regular, bold_name = register_thai_fonts()
    if uharfbuzz is None or not pdfmetrics.getFont(regular).shapable:
        raise RuntimeError("Thai PDF text needs uharfbuzz for shaping; install requirements.txt")
    kwargs.setdefault("fontName", bold_name if bold else regular)
    return ParagraphStyle(name, shaping=1, **kwargs)


def doc_paragraph(markup: str, style: ParagraphStyle) -> Paragraph:
    """A document paragraph: Thai in Sarabun, Latin runs in Inter of the same weight."""
    return Paragraph(mixed_script(markup, bold=style.fontName == THAI_FONT_BOLD), style)


# UI pack 3c: a big faint diagonal word across every page. "ร่าง / DRAFT" on
# the preview of a document that is not issued yet, and "ทดสอบ / TEST" on
# every PDF printed from the test system (settings.pdf_test_watermark), so a
# test document can never pass for a real one.
DRAFT_WATERMARK = ("ร่าง", "DRAFT")
TEST_WATERMARK = ("ทดสอบ", "TEST")


def watermark_painter(*marks: tuple[str, str] | None):
    """A page callback for ``SimpleDocTemplate.build`` that draws each mark
    (Thai word over its English word), or None when there is nothing to draw."""
    words = [m for m in marks if m]
    if not words:
        return None
    from reportlab.lib import colors  # local: only documents with a mark need it

    def paint(canvas, doc) -> None:
        register_thai_fonts()
        width, height = doc.pagesize
        canvas.saveState()
        canvas.setFillColor(colors.Color(0.78, 0.12, 0.1, alpha=0.13))
        canvas.translate(width / 2, height / 2)
        canvas.rotate(35)
        offset = (len(words) - 1) * 60
        for index, (thai, english) in enumerate(words):
            y = offset - index * 120
            canvas.setFont(THAI_FONT_BOLD, 88)
            canvas.drawCentredString(0, y, thai)
            canvas.setFont(LATIN_FONT_BOLD, 34)
            canvas.drawCentredString(0, y - 40, english)
        canvas.restoreState()

    return paint


def build_document(template, story: list, *marks: tuple[str, str] | None) -> None:
    """``template.build(story)`` with the watermark callbacks when any mark is set."""
    painter = watermark_painter(*marks)
    if painter is None:
        template.build(story)
    else:
        template.build(story, onFirstPage=painter, onLaterPages=painter)
