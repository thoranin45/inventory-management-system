# PDF fonts (reportlab)

Both families are under the SIL Open Font License 1.1 (licence text next to
each file). `app/core/pdf_fonts.py` registers them; Thai text prints in
Sarabun and Latin words in Inter (UI pack 2, Owner decision 2026-12-10).

| File | Family | Source | Changes |
| --- | --- | --- | --- |
| `Sarabun-Regular.ttf`, `Sarabun-Bold.ttf` | Sarabun | google/fonts `ofl/sarabun/` | none (unchanged files) |
| `Inter-Regular.ttf`, `Inter-Bold.ttf` | Inter | google/fonts `ofl/inter/Inter[opsz,wght].ttf` | static instances (opsz 14; wght 400 and 700), subset to Latin / Latin-1 / Latin Extended-A/B, general punctuation, currency and a few symbols; the digits 0-9 point at the font's tabular figures (feature `tnum`) so amounts line up in table columns; name table set to "Inter Regular" / "Inter Bold" |

reportlab cannot use variable fonts, hence the static Inter instances.

Regenerate Inter with fontTools (`pip install fonttools`):

1. `fontTools.varLib.instancer.instantiateVariableFont(font, {"opsz": 14, "wght": 400})`
   (700 for Bold), save, and load the saved file again.
2. `fontTools.subset` with `layout_features=["*"]`, keeping U+0020-007E,
   U+00A0-024F, U+2000-206F, U+20A0-20C0, U+2116, U+2122, U+2190-2193,
   U+2212, U+2215, U+00D7, U+00F7, U+2026, U+25CF, U+2713, U+2715.
3. For each digit, follow the `tnum` single substitution in GSUB and point the
   cmap entry at the substituted glyph.
