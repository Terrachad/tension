# Tension Hands

The hands that work the matter can drive an ordinary web page. Tension Hands is the same camera pipeline and gesture engine, packaged as one script. A page driver turns gestures into the events the page already understands.

## Embedding

```html
<script type="module">
  import { createHands } from '/hands/tension-hands.js';
  createHands(); // a "Use your hands" toggle appears, bottom left
</script>
```

`npm run build:hands` writes `dist-hands/`: `tension-hands.js` (31 KB, 10 KB compressed), the chunks and hand worker it loads, and the `mediapipe/` folder with the runtime and model (about 37 MB). Host the whole folder. Nothing heavy loads until the visitor turns hands on, and no video leaves the device. If the folder doesn't sit beside the script, point `assets` at it.

## What the page hears

| Gesture | Events |
| --- | --- |
| Point with an open hand | Pointer moves with `pointerover`, `pointerenter`, `pointerout` and `pointerleave`, plus the matching mouse events. The aimed element and its ancestors get `.hand-hover`. |
| Pinch and let go | `pointerdown`, `pointerup`, `click`, and the mouse events, with focus and the caret placed in text fields. |
| Pinch and drag up or down | Scroll: the innermost scroller first, then outward. Content follows the hand, and a throw carries on. |
| Pinch and drag sideways | A sideways scroller moves if there is one. Otherwise it's a mouse drag, for rails, carousels and sliders built on pointer events. |
| Pinch on a range input | The value follows the hand, with `input` and then `change`. |
| Pinch on a select | A hand-sized list of its options; picking a row sets the select. |
| Sweep an open hand | Back or forward, but never off the site (Navigation API). |
| Hold an open palm still over empty space | Escape: it closes dialogs and popovers, and anything else the page closes on Escape. Over a button, field, slider or list row, a still palm is aiming, so nothing is sent. |

## Made for hands, not for a mouse

- **Generous aim.** Aim stays on a target until the hand clearly leaves it. A pinch just beside a link or button means that link or button.
- **Clicks only from opened fingers.** A hand that vanishes mid-pinch is let go, never clicked.
- **Hover styles without changes.** Script-made pointer events never match `:hover` or `:active`, so each rule that uses them is copied once with `.hand-hover` and `.hand-active` in their place (`mirrorHover`). Stylesheets from other origins can't be read and are skipped.
- **Smooth-scroll sites.** On a page that runs its own smooth scrolling (Lenis and similar), scrolling arrives as wheel events, so the page's own easing applies. A page that scrolls itself under a finger (`touch-action: none` or `pinch-zoom` on the page root) gets a real drag, so its own momentum and settling apply.
- **Pointer capture.** Maps, canvases and sliders that capture the pointer keep working: capture of the hand's pointer id is honoured.
- **Per-element control.** `data-hand-drag` makes an element drag instead of scroll; `data-hand-scroll` forces scrolling.
- **Shadow DOM and same-origin frames** are hit-tested through.

**What only a real click can do.** Browsers keep some actions for trusted input:
- New-tab links open in the same tab.
- File and colour pickers, full screen and pop-ups are refused, with a note to the visitor.
- `mailto:` and `tel:` links are refused, and the address is shown.

## Options

| Option | Default | |
| --- | --- | --- |
| `assets` | beside the script | folder that holds `mediapipe/` |
| `hands` | `1` | hands the model watches for; one is far cheaper per frame ([why](hand-tracking.md#one-hand-when-one-is-enough)) |
| `frameRate` | `60` | camera rate to ask for, as a preference |
| `scroll` | `'auto'` | `'native'`, `'wheel'`, or your own function |
| `sweep` | `'history'` | `'none'`, or your own function of `'back' \| 'forward'` |
| `hold` | `'escape'` | `'none'`, or your own function |
| `links` | `'same-tab'` | how new-tab links are followed |
| `button` | `true` | `false` to drive it from your own control with `start()`, `stop()` and `toggle()` |
| `cursor` | `true` | `false` if the page draws its own cursor from pointer events |
| `mirrorHover` | `true` | copy `:hover` and `:active` rules to the hand's classes |
| `resume` | `true` | turn back on after a reload when the camera is already allowed |
| `labels` | English | words on the toggle, for other languages |
| `onState`, `onNote`, `onActivity` | | state changes, messages for the visitor, what the hand is doing |

`stats()` returns what tracking is doing on the visitor's device: path, hands watched, camera fps as delivered, detections a second, model time, capture-to-page delay, and what [limits the rate](hand-tracking.md#what-limits-the-rate).

## Steering a page inside Tension

Tension's Web act shows a page in a frame and steers it through a small bridge. The bridge is built from the same page driver (`npm run build:bridge`), so a framed page behaves exactly as an embedding one. Pages served by Tension need no setup. Any other site adds one line:

```html
<script src="https://YOUR-TENSION-HOST/tension-bridge.js" data-origins="https://YOUR-TENSION-HOST" defer></script>
```

The bridge does nothing unless the page is framed, and it obeys only the origins in `data-origins`. Tension sends messages to the framed page's own origin only. Sites that forbid framing (`X-Frame-Options`, `frame-ancestors`) can't be shown at all; embed Tension Hands in them instead.

## The sample page

`site.html` is a page with every kind of control: hover menu, buttons, checkboxes, radio buttons, a slider, a select, text fields, a pointer-capture pad, a sideways strip, a nested scroller, a dialog, new-tab links and a file input. Opened on its own, it is played by the embedded hands; inside the Web act, through the bridge. `node tools/e2e-web.mjs` drives both with a scripted hand (needs `npm run dev`).
