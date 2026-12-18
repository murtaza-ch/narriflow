# Real-footage layout samples

Detector output (not video) from short clips, used by
`src/tasks/scene-evidence-fixtures.test.ts` to pin facecam and 3–4 subject
behaviour. Each JSON file holds the multi-face samples (`reframe_detect.py
--multi`, 4 samples/s, longer side 640, run on the 540p preparation proxy),
`pip_detect.py`'s result, the source scene cuts (ffmpeg `scene>0.3`) and a
`meta` block with the source, window and licence. Face boxes are rounded to
three decimals; mouth and content signals are dropped. No video is committed.

| File | Source (CC BY unless noted) | Shows |
| --- | --- | --- |
| `gameplay-facecam.json` | youtube NPHfewLSdBU, Iphiclus | Gameplay with a facecam halfway up the right side (face ≈ 0.06 of the frame height) |
| `gameplay-cutout-facecam.json` | youtube Vlt12YGU8es, CarryisLive (standard YouTube licence; detector output only), source 2730–2790 s | Gameplay with a cut-out streamer (no border) drifting in the bottom-left corner (face ≈ 0.15 of the frame height); scene cuts from `sceneCutTimes` |
| `gameplay-no-facecam.json` | youtube Bbc4f9P_ykE, UnoriginallyChrisLPS | Moving gameplay, no facecam |
| `group-of-four.json` | youtube Iy7drPXqzps, PolyU ELC | Four seated people in one wide shot (faces 0.08–0.12) |
| `panel-two-up.json` | youtube HEVUmOabjl4, Entrepreneur Media | Two panelists per shot |
| `talking-head.json` | youtube 4JbQ1zJI4-g, Ty Myers | One large talking head |
| `screen-recording.json` | youtube X1bPSdcVWU0, GKCodeLabs | Static screen recording, no facecam |
| `screen-recording-facecam.json` | X1bPSdcVWU0 + HEVUmOabjl4 | The screen recording with a panelist cut composited bottom-right (ffmpeg overlay, 360×270) |

Regenerate by downloading the same windows (see `meta.window`), encoding the
540p proxy the way `prepare-clip.ts` does (`scale=-2:'min(540,ih)'`, x264
veryfast CRF 30), running the detectors from `apps/media/python/detectors/`
with the YuNet model in `apps/media/models/`, and rounding as above.
