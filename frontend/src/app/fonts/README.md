# Web fonts (self-hosted)

Both families are under the SIL Open Font License 1.1 (licence text next to
each file). They are served by `next/font/local` from `app/app-fonts.ts`, so
builds never download fonts from Google. They are the app's only fonts: codes,
quantities and money use Inter's tabular figures (UI pack 3c removed IBM Plex
Mono).

| File | Family | Source | Changes |
| --- | --- | --- | --- |
| `Inter-Variable.woff2` | Inter | google/fonts `ofl/inter/Inter[opsz,wght].ttf` | opsz pinned at 14, wght limited to 400–700, subset to Latin / Latin-1 / Latin Extended-A/B, general punctuation, currency and a few symbols, WOFF2 |
| `Anuphan-Variable.woff2` | Anuphan | google/fonts `ofl/anuphan/Anuphan[wght].ttf` | wght limited to 400–700, subset to Thai + Basic Latin, WOFF2 |

Regenerate with fontTools (`pip install fonttools brotli`): instance with
`fontTools.varLib.instancer`, then `fontTools.subset` with `flavor="woff2"`.
