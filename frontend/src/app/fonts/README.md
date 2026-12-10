# Web fonts (self-hosted)

All three families are under the SIL Open Font License 1.1 (licence text next
to each file). They are served by `next/font/local` from `app/layout.tsx`, so
builds no longer download fonts from Google.

| File | Family | Source | Changes |
| --- | --- | --- | --- |
| `Inter-Variable.woff2` | Inter | google/fonts `ofl/inter/Inter[opsz,wght].ttf` | opsz pinned at 14, wght limited to 400–700, subset to Latin / Latin-1 / Latin Extended-A/B, general punctuation, currency and a few symbols, WOFF2 |
| `Anuphan-Variable.woff2` | Anuphan | google/fonts `ofl/anuphan/Anuphan[wght].ttf` | wght limited to 400–700, subset to Thai + Basic Latin, WOFF2 |
| `IBMPlexMono-Regular.woff2`, `IBMPlexMono-Medium.woff2` | IBM Plex Mono | google/fonts `ofl/ibmplexmono/` | WOFF2 re-encoding only (no glyph changes; "Plex" is a Reserved Font Name) |

Regenerate with fontTools (`pip install fonttools brotli`): instance with
`fontTools.varLib.instancer`, then `fontTools.subset` with `flavor="woff2"`.
