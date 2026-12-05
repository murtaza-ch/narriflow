# Background fixes re-check

Reviewed commit `8a561773d912fac71f422a88a7aa4196a542e941` on 2026-12-05, in code and on the deployed development Studio. Used the owner's existing Chrome tab through the existing port 9333 relay, attached with flatten and activated it, then navigated to the supplied Studio URL and hard-reloaded. No connection to port 9222, no relay restart, and no tracked-file edits, staging, or commits.

The exact live repros pass. One P2 remains in the general scene-seek rule, reproduced in focused code tests.

## Checks

| Check | Result | Evidence and observation |
| --- | --- | --- |
| Fill #1 custom look | PASS | Blur 81, Corner 19, Padding 7. Apply and Reset enabled. Display 00:00.03. Returning retained the look. Evidence 01, 06. |
| Click Split layout-lane segment | PASS | Display 00:11.07, Layout: Split, Blur 30 / Corner 0 / Padding 0. Apply and Reset disabled. Evidence 02. |
| Click Fill #3 segment | PASS | Display 00:13.41, Layout: Fill, default 30/0/0. Apply and Reset enabled because Fill #1 differs. Evidence 03. |
| Click Fit segment | PASS | Display 00:34.90, Layout: Fit, default 30/0/0. Both buttons disabled. Evidence 04. |
| Click last Fill segment | PASS | Display 00:38.65, Layout: Fill, default 30/0/0. Apply and Reset enabled. Evidence 05. |
| Image plus URL, then Apply to all same layout | PASS | Set Image through the style submenu, entered the public site image through the URL field, pressed its Apply, set Padding 12. Same-layout Apply copied Image, Corner 19, Padding 12 to Fill #3. Apply then disabled and Reset enabled. Evidence 07–09. |
| Reset clears the stored URL without manual URL clearing | PASS | Reset Fill, then the separately edited Fit layout. Waited for exact Saved. Read-only psql query returned revision 157 with `{"scenes": [], "imageUrl": null}`. Final verification at revision 159 returned the same shape. Evidence 11, 12, db-final.json. |
| Reset image history | PASS | Undoing the two layout resets restored Fill's Image look and a nonempty URL field. Redoing both restored defaults and null stored URL. Evidence 15, 16 and final DB read. The earlier 13 probe stayed on Fit, which correctly did not show an Image input; 15 verifies the Image scene itself. |
| Another ratio still needs the image | PASS | Focused model test set Image in 9:16 and 16:9. Resetting 9:16 retained the URL and the 16:9 record. Resetting the last Image ratio removed both. See adversarial-tests.txt. |
| Order of setting Image and its URL | PASS | UI selects Image before mounting the URL field, then URL Apply writes it directly. Focused test confirms subsequent Padding and another scene's edits preserve the supplied URL. No URL-before-style UI path exists in this panel. |
| Colour row | PASS | Live row reads `Select color`. Evidence 10, visually inspected. |
| Toolbar and other scene navigation | PASS for inspected paths | The Layout toolbar edits the current scene and has no separate scene-seek handler. Timeline toolbar Back to start and Go to end showed Fill at 00:00.00 and 00:39.32, with correct default Background controls. Evidence 17, 18. Source search found inserted Scene preview/chip seeks to `anchorSec`, which use inserted-scene playback; no additional source-layout navigation command beyond the lane. Transcript and B-roll seeks were outside scope. |
| General lane seek rule | FAIL | Short scenes and proxies below 20 fps can still select the preceding scene. P2 below. |
| Committed regression suites | PASS, incomplete coverage | 89 tests passed across layout-menu-model, background-menu-model, background-menu, and background-menu-history. The new image assertions catch the prior retained URL, and the text assertion catches the old label. The lane test catches the original long-scene case at 20–60 fps, but only asserts the requested midpoint for a short scene, not the frame it settles on. |
| Additional adversarial tests | FAIL overall | Two image tests passed. Two scene-seek assertions failed, both returning the previous scene. No repository tests changed. |
| Console and exceptions | PASS | Observed no console errors or uncaught application exceptions. Collected Clerk development-key warnings and informational CSP report-only / slow-font notices. The two review attachments duplicated some messages. Saved console evidence omits asset URLs. Final event drain was empty. |
| Finish | PASS | Waited for Saved, verified revision 159 with empty scenes and null imageUrl, navigated to `/home`, captured evidence 19, and detached both review attachments. Relay left running. |

Image URL input, no Video style, and Amount 0–100 are accepted owner deviations and are not findings.

## Finding

### P2: The lane's fixed inset still exposes the previous scene for valid short scenes and low-frame-rate proxies

Location: [layout-menu-model.ts:98](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/layout/layout-menu-model.ts:98).

`Math.min(start + 0.05, midpoint)` does not ensure that the displayed frame belongs to the chosen scene. Two counterexamples use the same frame-at-or-before model as the committed regression:

| Scene range | Proxy rate | Requested seek | Settled frame | First valid frame inside scene |
| --- | --- | --- | --- | --- |
| [2.001, 2.061) | 30 fps | 2.031 | 2.000 | 2.033333 |
| [2.001, 4.000) | 15 fps | 2.051 | 2.000 | 2.066667 |

Both return the preceding scene through the real `layoutSceneAt` helper. Both target scenes contain a displayable frame, so this is not an unavoidable scene-with-no-frame case. The first failure also contradicts a guarantee for all proxies at 20 fps or faster: shortening the inset to the midpoint removes that guarantee.

15 fps is supported. [clip-preview.ts:628](/Users/murtaza/Documents/dev/narriflow/apps/media/src/tasks/clip-preview.ts:628) preserves the source constant/rational frame rate for the proxy rather than imposing a minimum of 20 fps. Existing composition tests also cover 15 fps sources.

Impact is the original P2 under these conditions: clicking the chosen lane segment can show the preceding layout/look, and Apply or Reset consequently targets that preceding layout. The supplied deployed clip has long scenes and passes; these additional cases are code reproductions, not live reproductions on that clip.

Choose a seek target using the media frame grid and its offset so its settled frame lies inside the target scene when one exists. Add regressions that assert the settled scene for short scenes and supported low rates. Merely increasing 50 ms would not fix short scenes clamped to their midpoint.

## Evidence and commands

Evidence directory: [recheck-background-buttons-sol](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck-background-buttons-sol). Each numbered state has JSON measurements and a screenshot. `02-split.jpg` and `10-fit-select-color.jpg` were visually inspected.

- [Adversarial test source](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck-sol/audit.test.ts)
- [Adversarial test output](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck-background-buttons-sol/adversarial-tests.txt)
- [Final read-only DB result](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck-background-buttons-sol/db-final.json)
- [Sanitized console summaries](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck-background-buttons-sol/console.json)

Ran the four targeted committed suites with `bun test <file paths>`: 89 pass, 0 fail, 305 assertions. Ran `bun test ./.scratch/opus-layout/recheck-sol/audit.test.ts`: 2 pass, 2 fail. Read-only SQL reused the previous review's psql command and connection handling; output omitted any non-null image URL. No heavy or PostgreSQL test suite was run.

Standards review found no separate documented-standard breach in the changed hunks. Spec review has the P2 above.
