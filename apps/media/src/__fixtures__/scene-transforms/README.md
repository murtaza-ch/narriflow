# Studio transform ink

Captured 2026-12-03 from the real Studio Scene painter through the existing development parity page:

`http://localhost:3290/prototype/caption-parity?scene=overdrive&t=1100&bg=flat&edge=urdu`

This is Overdrive's `overdrive:0:w2`, Urdu `اچھا`, size 190 px, Fugaz One with the pinned Noto Nastaliq Urdu fallback, baseline-center, letter spacing −0.01 em. The Studio disables spacing for the Urdu run. Only `[data-scene-piece="2"]` remains displayed; its text stroke is zero and the Next development overlay is hidden. No font, baseline or layer offset is replaced.

The piece's transform is replaced with:

```js
`translate(540px,1290px) perspective(312.5px) rotateX(${rx}deg) rotateY(${ry}deg) rotate(${rz}deg) scale(${sx},${sy})`
```

The poses are declared in `caption-scene-transform-parity.test.ts`. `shear0` is the upright control; the name matches the investigation's shear triplet. All these fixtures have zero shear. The 1080×1920 CSS viewport was captured at device scale 2, downsampled with Sharp to 1080×1920, then cropped at `{ left: 180, top: 870, width: 720, height: 600 }`. The resulting pivot is `(360,420)`. The PNGs retain their flat `#707070` background.

The regression renders each same piece through the production ASS writer and the installed real libass. It exercises both the constant-pose path and a sampled animation arriving at the combined pose at 500 ms. MAE is over the union of inked pixels, using the existing triptych metric. The threshold is 8; measured values are 1.96 upright, 2.27 unequal scale, 2.02 Z turn, 4.29 X tilt, 5.03 Y tilt and 4.99 combined tilt. The combined case was 38.37 before the ASS Euler-order correction.

These are recorded Studio references, so the test needs neither a web server nor a browser. A Studio transform or font change requires recapturing the references and reviewing the comparison, rather than regenerating them from libass. See [the investigation](../../caption-scene-transforms.md) for the independent HarfBuzz outline control and the separate sheared-mark limitation.
