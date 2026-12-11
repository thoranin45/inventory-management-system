"""F0a/F1-0 + UI pack 2: PDF text uses embedded Sarabun (Thai) and Inter (Latin), and Thai is shaped."""
import os
from pathlib import Path

import reportlab
import uharfbuzz

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

from app.core.pdf_fonts import (
    FONT_DIR,
    LATIN_FONT,
    LATIN_FONT_BOLD,
    THAI_FONT,
    THAI_FONT_BOLD,
    doc_paragraph,
    mixed_script,
    register_thai_fonts,
    thai_style,
)

SAMPLE_LINES = [
    "ใบแจ้งหนี้ / INVOICE  INV-2026-0001",
    "ผู้ซื้อ: บริษัท ตัวอย่าง จำกัด (สำนักงานใหญ่ 00000)",
    "ที่อยู่: 99 ถนนพระราม 9 แขวงห้วยขวาง เขตห้วยขวาง กรุงเทพฯ 10310",
    "รายการ: น้ำดื่ม 600 มล. จำนวน 1.125 ลัง ราคา 1,234.50 บาท",
    "วรรณยุกต์ซ้อน: ที่ นี่ ปู่ ผู้ เสื้อ ป้า ก๊ก จ๋า ฟ้า ญี่ปุ่น ฎีกา ฐาน",
]


def build_sample(path: Path, *, shaped: bool = True) -> Path:
    if shaped:
        body = thai_style("th", fontSize=12, leading=20)
        title = thai_style("th-title", bold=True, fontSize=16, leading=26)
    else:  # the pre-F1-0 behaviour, kept only to prove shaping changes the output
        regular, bold = register_thai_fonts()
        body = ParagraphStyle("th", fontName=regular, fontSize=12, leading=20)
        title = ParagraphStyle("th-title", parent=body, fontName=bold, fontSize=16, leading=26)
    story = [Paragraph(SAMPLE_LINES[0], title), Spacer(1, 8)]
    story += [Paragraph(line, body) for line in SAMPLE_LINES[1:]]
    SimpleDocTemplate(str(path), pagesize=A4, invariant=1).build(story)
    return path


def test_fonts_and_license_ship_with_the_app():
    for name in ("Sarabun-Regular.ttf", "Sarabun-Bold.ttf", "Inter-Regular.ttf", "Inter-Bold.ttf",
                 "Sarabun-OFL.txt", "Inter-OFL.txt"):
        assert (FONT_DIR / name).is_file(), name
    for licence in ("Sarabun-OFL.txt", "Inter-OFL.txt"):
        assert "SIL Open Font License" in (FONT_DIR / licence).read_text(encoding="utf-8")


def test_registration_is_idempotent():
    assert register_thai_fonts() == (THAI_FONT, THAI_FONT_BOLD)
    assert register_thai_fonts() == (THAI_FONT, THAI_FONT_BOLD)


def test_thai_sample_pdf_embeds_the_thai_font(tmp_path):
    pdf = build_sample(tmp_path / "thai-sample.pdf").read_bytes()
    assert pdf.startswith(b"%PDF")
    assert b"FontFile2" in pdf                 # a TrueType font program is embedded
    assert b"Sarabun" in pdf
    out = os.environ.get("THAI_SAMPLE_PDF")   # set to keep a copy for visual review
    if out:
        Path(out).write_bytes(pdf)


def test_reportlab_can_shape_thai():
    assert int(reportlab.Version.split(".")[0]) >= 5   # 4.x has no shaping
    style = thai_style("probe")
    assert style.shaping == 1
    assert style.fontName == THAI_FONT
    assert thai_style("probe-bold", bold=True).fontName == THAI_FONT_BOLD


def test_font_shaping_moves_the_tone_mark_off_the_upper_vowel():
    # "ที่" = tho thahan + sara ii + mai ek. Shaped, the tone mark becomes the
    # font's raised ".small" variant instead of the base glyph that overlaps.
    font = uharfbuzz.Font(uharfbuzz.Face(uharfbuzz.Blob.from_file_path(str(FONT_DIR / "Sarabun-Regular.ttf"))))
    buf = uharfbuzz.Buffer()
    buf.add_str("ที่")
    buf.guess_segment_properties()
    uharfbuzz.shape(font, buf, {})
    names = [font.glyph_to_string(info.codepoint) for info in buf.glyph_infos]
    assert names[-1] != "uni0E48" and names[-1].startswith("uni0E48.")


def test_shaping_changes_the_rendered_pdf(tmp_path):
    shaped = build_sample(tmp_path / "shaped.pdf").read_bytes()
    plain = build_sample(tmp_path / "plain.pdf", shaped=False).read_bytes()
    # invariant=1 makes the same input render to identical bytes (no date or
    # random id), so any difference here comes from shaping alone
    assert build_sample(tmp_path / "plain2.pdf", shaped=False).read_bytes() == plain
    assert shaped != plain


# --- UI pack 2: Thai in Sarabun, Latin in Inter ------------------------------

def test_registration_includes_inter_with_its_bold():
    register_thai_fonts()
    from reportlab.lib.fonts import tt2ps
    from reportlab.pdfbase import pdfmetrics

    names = set(pdfmetrics.getRegisteredFontNames())
    assert {THAI_FONT, THAI_FONT_BOLD, LATIN_FONT, LATIN_FONT_BOLD} <= names
    assert tt2ps(LATIN_FONT, 1, 0) == LATIN_FONT_BOLD
    assert tt2ps(THAI_FONT, 1, 0) == THAI_FONT_BOLD


def test_inter_digits_are_tabular():
    # amounts line up in table columns: every digit has the same advance width
    from reportlab.pdfbase import pdfmetrics

    register_thai_fonts()
    for name in (LATIN_FONT, LATIN_FONT_BOLD):
        widths = {pdfmetrics.stringWidth(d, name, 10) for d in "0123456789"}
        assert len(widths) == 1, (name, widths)


def test_mixed_script_puts_latin_words_in_inter_and_keeps_thai_in_sarabun():
    assert mixed_script("ใบเสนอราคา / QUOTATION") == 'ใบเสนอราคา <font face="Inter">/ QUOTATION</font>'
    assert mixed_script("ภาษีมูลค่าเพิ่ม / VAT 7.00%", bold=True) == (
        'ภาษีมูลค่าเพิ่ม <font face="Inter-Bold">/ VAT 7.00%</font>'
    )
    # Thai only, or nothing: unchanged
    assert mixed_script("ยอดรวมทั้งสิ้น") == "ยอดรวมทั้งสิ้น"
    assert mixed_script("") == ""


def test_mixed_script_never_splits_a_word_between_fonts():
    # reportlab shapes a word with the font of its first character, so a word
    # with Thai stays whole in Sarabun, punctuation and digits included
    assert mixed_script("12 ซอยสุขุมวิท 21 (อโศก)") == (
        '<font face="Inter">12</font> ซอยสุขุมวิท <font face="Inter">21</font> (อโศก)'
    )
    assert mixed_script("น้ำดื่ม 600มล.") == 'น้ำดื่ม 600มล.'
    assert mixed_script("(หนึ่งพันบาทถ้วน)") == "(หนึ่งพันบาทถ้วน)"


def test_mixed_script_keeps_tags_entities_and_spaces():
    assert mixed_script("ฟ้าใส &amp; Sons") == 'ฟ้าใส <font face="Inter">&amp; Sons</font>'
    assert mixed_script("A&lt;B<br/>ข c ") == '<font face="Inter">A&lt;B</font><br/>ข <font face="Inter">c</font> '
    assert mixed_script("  lead  ") == '  <font face="Inter">lead</font>  '


def test_mixed_script_leaves_characters_inter_lacks_in_sarabun():
    # U+0E3F (Baht sign) is in the Thai block; U+25A1 is in neither font's Latin cut
    assert mixed_script("฿100") == "฿100"
    assert mixed_script("\u25a1 box") == '\u25a1 <font face="Inter">box</font>'


def test_mixed_document_pdf_embeds_both_fonts_and_matches_the_glyphs(tmp_path):
    body = thai_style("mix", fontSize=10, leading=14)
    bold = thai_style("mix-bold", bold=True, fontSize=10, leading=14)
    path = tmp_path / "mixed.pdf"
    SimpleDocTemplate(str(path), pagesize=A4, invariant=1).build([
        doc_paragraph("12 ซอยสุขุมวิท 21 (อโศก) / Tax ID 0105561234567", body),
        doc_paragraph("ยอดรวมทั้งสิ้น / Grand total (THB) 2,402.02", bold),
    ])
    pdf = path.read_bytes()
    for name in (b"Sarabun-Regular", b"Sarabun-Bold", b"Inter-Regular", b"Inter-Bold"):
        assert name in pdf, name
    out = os.environ.get("MIXED_SAMPLE_PDF")   # set to keep a copy for visual review
    if out:
        Path(out).write_bytes(pdf)
