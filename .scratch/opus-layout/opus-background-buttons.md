# OpusClip editor Background panel

Test clip: “Type Faster: 6 Exercises to Boost Your WPM.” A and B were the first two Fill segments in the layout lane. C was the following Fit segment. A started at Blur 30, Corner 0, Padding 10%. B and C both started at None, Corner 0, Padding 0%.

## 1. Individual control scope

| Control | Change on A | B, same layout | C, different layout |
| --- | --- | --- | --- |
| Corner | 0 → 31 | Stayed 0 | Stayed 0 |
| Padding | 10% → 36% | Stayed 0% | Stayed 0% |
| Amount | 30 → 47 | Stayed None, so Amount was hidden | Stayed None, so Amount was hidden |
| Amount, second test | After applying Blur 47 to both Fill scenes, changed A to 19 | Stayed Blur 47 | C had no visible Amount |
| Background style | Blur → Color, then selected #763B3BFF | Stayed Blur 47 | Stayed None |

Each tested edit operated on the current scene. Switching back to A showed its edited values. [Starting panel](evidence/background-buttons/01-blur-panel.jpg) · [Edited Blur](evidence/background-buttons/02-edited-blur.jpg) · [Color panel](evidence/background-buttons/04-color-panel.jpg).

## 2. Apply to all same layout

Applying from A copied Blur, Amount 47, Corner 31 and Padding 36% to B. In a separate application it copied Color and the selected swatch (RGB 118, 59, 59). C stayed None, Corner 0, Padding 0%. Other Fill segments were not individually checked. The panel stayed open. No toast was observed. One Undo of the Color apply returned B to Blur 47 while A retained Color. [B after Blur apply](evidence/background-buttons/03-fill-after-apply-blur.jpg) · [Panel immediately after Color apply](evidence/background-buttons/05-after-apply-color.jpg) · [B](evidence/background-buttons/06-fill-color.jpg) · [C](evidence/background-buttons/07-fit-after-apply.jpg) · [B after Undo](evidence/background-buttons/11-undo-apply.jpg).

## 3. Reset all same layout

Both A and B returned to **None, Corner 0, Padding 0%**. Amount was hidden. A had originally used Blur 30 with 10% padding. Before resetting, I set C’s Corner to 21 specifically to detect an unintended reset. It stayed 21. Undo restored B’s applied Color settings. Whether reset reads the brand template or uses fixed defaults is **not tested**. [A after reset](evidence/background-buttons/08-reset-current-fill.jpg) · [B after reset](evidence/background-buttons/09-reset-other-fill.jpg) · [C retained Corner 21](evidence/background-buttons/10-fit-after-reset.jpg).

## 4. Button availability

Both buttons were visible and enabled on A at the start. Both were visible and disabled on A after resetting the Fill scenes. Both were also disabled on the sole Three segment, which had None, Corner 0, Padding 0%. That observation alone does not distinguish the effect of a unique layout from the effect of default values. A single-scene clip is **not tested**. [Reset state](evidence/background-buttons/08-reset-current-fill.jpg) · [Only Three segment](evidence/background-buttons/13-unique-layout.jpg).

## 5. Visible panel contents

A dark rounded popover opens below **Background**. From top to bottom:

1. Muted heading **Background style**.
2. Current style with a right-facing chevron. Observed choices across the menus were **None**, **Color**, **Blur**, **Image**, **Video**. In the Blur menu the alternatives read **None**, **Color**, **Image**, **Video**.
3. Blur shows **Amount** with a horizontal slider (accessible range 1–60). Color shows **Select color** with a color swatch. None has no style-specific row. Selecting Image or Video opened **Media**, with **All**, **Images**, **Videos**, **Audio**, and **Upload image** or **Upload video**. Appearance after choosing a media asset is **not tested**.
4. Muted heading **Adjust settings**.
5. **Corner**, then **Padding**, each with a horizontal slider on the right. Tracks have a light filled segment, gray remainder and round dark thumb. At rest, the labels are visible and there are no numeric values beside the sliders. The value and label occupy the same left-hand space in the inspected markup. Padding is formatted with a percent sign.
6. **Apply to all same layout**, a full-width white primary button with dark text when enabled.
7. **Reset all same layout**, a full-width dark gray secondary button with light text when enabled.

No helper text appeared in the panel. [Panel at rest](evidence/background-buttons/01-blur-panel.jpg) · [Style submenu](evidence/background-buttons/14-style-menu.jpg) · [Image](evidence/background-buttons/image-panel.jpg) · [Video](evidence/background-buttons/video-panel.jpg).

I also hovered directly over the Amount thumb. The label remained visible and the value remained hidden. [Thumb hover](evidence/background-buttons/16-slider-thumb-hover.jpg). Value display while dragging is **not tested**.

After undoing the tests, I reopened the existing draft and verified the original settings on A, B and C. [Restored A](evidence/background-buttons/15-restored.jpg). No asset was uploaded and no clip was exported or published.
