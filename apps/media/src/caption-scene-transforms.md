# Scene text transforms and positioned glyphs

Measured 2026-12-03 with FFmpeg 7.1.5, libass 0.17.5 and the repository's pinned fonts. The renderer regression is `caption-scene-transform-parity.test.ts`; its Studio references and capture recipe live in `__fixtures__/scene-transforms/`.

## Shear is not an affine transform of a shaped ASS text run

The reported Nastaliq mismatch is real, and the Studio is correct. This is not a general fallback-font bug or the unequal-scale convention fixed by `a3494ecfd`. It also happens when Noto Nastaliq Urdu is the only requested font.

The minimized piece is `اچھا`, 190 px, baseline-center, `sx=1.1`, `sy=1`, no stroke, shadow or blur. The same glyphs were independently shaped with HarfBuzz, drawn with `Font.glyphToPath`, positioned with every glyph's `xOffset` and `yOffset`, then transformed together with an SVG affine matrix. MAE over the union of inked pixels on flat grey:

| CSS skewX | Export vs Studio | Independent outlines vs Studio | Independent outlines vs export |
| --- | ---: | ---: | ---: |
| 0° | 1.96 | 1.16 | 1.50 |
| −6° | 22.94 | 1.17 | 23.10 |
| −14° | 42.40 | 1.16 | 42.93 |

The independent outlines preserve the dots and letter placement under shear, agreeing with the Studio at every angle. Removing the empty requested-font tags and drawing the whole event directly in Noto Nastaliq Urdu produces byte-identical libass frames at all three angles. A fallback-font switch is not required.

In [libass 0.17.5 `calc_transform_matrix`](https://github.com/libass/libass/blob/0.17.5/libass/ass_render.c#L1341), the shear's X translation includes `info->asc * fax`. The glyph's positioned Y coordinate enters the shift outside that shear. `reorder_text` assigns `info->pos.y = info->offset.y + cluster_pen.y`. Thus each outline shears about its own font ascender without shearing the glyph's shaped vertical placement. For one font and one baseline that happens to equal a whole-run affine shear; vertically positioned glyphs and mixed font ascenders break that equivalence. The same formulas remain in upstream master at the investigation date.

HarfBuzz gives this word glyph Y offsets of 0, 362 and 395 units at 1000 units/em. At 190 px and −14°, omitting those offsets from the shear can separate the glyphs from their affine positions by 17.15 and 18.71 px. Comparing each row of libass's sheared ink with an affine shear of its upright ink measured up to 14.52 px centroid error. A single `\pos` compensation cannot correct different glyphs by different amounts. The current `\fax = tan(skx) * sy/sx` remains correct for scale order; changing it would regress ordinary text and drawings.

The same affine probe at `sx=1` and `1.1`, −6° and −14°, tested English `COMMIT`, Cyrillic `ПРИВЕТ`, Hindi `नमस्ते` and CJK `你好世界`. Their mean row errors stayed under 0.16 px; Urdu reached 5.86 px. Thin CJK edge rows had centroid noise up to 3.48 px. These particular Hindi/CJK words passing does not establish that every positioned mark or mixed-face run passes.

## Gate scope

Overdrive's `LEANING` and Prism's `LEANS` are tested script allowlists. Keep them until the exact newly allowed words, marks and font combinations pass a real export/Studio comparison well below MAE 18 and a 230 px readability review. Prism already turns every script; only its shear is gated. A broad ban on all rotation or all fallback fonts would exclude working transforms.

The narrowest geometric condition is that each glyph's baseline-relative Y placement minus its own font ascender is the same across the run. With the current line-top compensation, that common value must also equal minus the measured line ascent. Uniform-font runs with zero shaped vertical offsets satisfy this condition. A font-aware gate could use that condition, then validate raster parity. The shared browser `Measure` currently supplies aggregate metrics, not per-glyph positioning, so the existing script allowlists remain the safe product gate. A narrower text-only test such as "no combining code points" is insufficient: this Urdu word contains letters only and its font still positions glyphs vertically.

A general fix would need positioned glyph outlines transformed together, or a libass change. Splitting the word into independently shaped text events would lose joining and mark attachment. No alternate renderer or per-glyph correction pipeline was added for this limitation, and neither template's gate was lifted.

## Combined X and Y tilt needed an ASS angle conversion

Pure Z rotation, X tilt, Y tilt and unequal scale already matched the Studio. A separate real bug appeared when both X and Y tilt were nonzero: CSS applies scale, shear, Z, Y, X; libass applies scale, shear, Z, X, Y. Copying the same Euler angles into tags changes the picture. This also affects primary-font text and drawings, regardless of fallback or shaping.

The writer now re-expresses `RX(x) RY(y) RZ(z)` as `RY(b) RX(a) RZ(c)` before emitting ASS's signs. With angles in radians:

```text
a = asin(sin(x) cos(y))
b = atan2(sin(y), cos(x) cos(y))
c = z + atan2(sin(x) sin(y), cos(x))
frx = a; fry = b; frz = -c
```

Single-axis poses preserve their original tags. For `rx=10°, ry=14°, rz=8°, sx=1.1, sy=0.8`, export/Studio MAE drops from 38.37 to 4.99. The recorded Studio ink regression fails at 38.37 before the correction and passes below 8 afterward. It uses the production writer and real libass, without a live browser. The sheared Nastaliq limitation remains even with the corrected rotation order.

Local investigation artifacts, kept outside the product source:

- `.scratch/shear-fallback/probe.ts`: libass vs affine upright-ink row-centroid probe, six scripts and both scales.
- `.scratch/shear-fallback/harfbuzz.ts`, `hb-compare.ts`: independent shaped outlines and metrics.
- `.scratch/shear-fallback/out/independent.png`: export, Studio and independent outlines; rows 0°, −6°, −14°.
- `.scratch/shear-fallback/out/hb-metrics.json`, `extra-metrics.json`: numerical results, including rotation controls.
- `.scratch/shear-fallback/primary.ts`: single primary-font run control.
