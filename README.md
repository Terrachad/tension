# Tension

Liquid matter you shape with your bare hands, through an ordinary webcam.

**[tension.vo.digital](https://tension.vo.digital)**: a laptop or desktop with a webcam shows it best, and a phone works too.

Tension is a browser study in real-time hand tracking, gesture design and ray-marched rendering. A refractive liquid hangs in a black void. You turn it, stretch it and pull drops out of it in mid-air. The same hands then steer web pages and the desktop pointer. Everything runs on the device; no video leaves it.

![Tension: the Drop in glass, refracting its own name](docs/media/hero.jpg)

## What it does

| Surface | What your hands do |
| --- | --- |
| **01 Matter** | Six ray-marched forms (Drop, Ring, Knot, Cube, Gyroid, Jellyfish) in four materials (glass, chrome, oil, ink). Pinch and drag to turn a form; let go and it coasts. Two hands zoom, twist and carry it. Pinch the Drop's edge and pull: a drop comes away on a strand that thins and snaps. A sweep brings the next form, and a still palm resets everything. A dropped-in `.glb` model takes the same gestures. |
| **02 Web** | Point to aim, pinch to click, pinch and drag to scroll with momentum, sweep to go back. It works in any page through one script, [Tension Hands](docs/tension-hands.md). |
| **03 Desktop** | A small local [companion](companion/) hands the system pointer to your hand: point to move, pinch to click and drag, make a fist and lift to scroll. |

Without a camera, the mouse and touch work the matter. After nine idle seconds, a built-in performer plays the gestures through the real gesture engine.

![The six forms in glass](docs/media/forms.jpg)

![One form in glass, chrome, oil and ink](docs/media/materials.jpg)

| The web act | The desktop act |
| --- | --- |
| ![A sample page steered by hand inside Tension](docs/media/web.jpg) | ![The desktop act, waiting for its companion](docs/media/desktop.jpg) |

<p align="center"><img src="docs/media/phone.jpg" width="560" alt="Tension on a phone: the matter and the web act"></p>

## How it works

```
camera ─► hand landmarks   MediaPipe Hand Landmarker in a Web Worker, on the GPU; each camera frame once
       ─► GestureEngine    identity by position, One Euro smoothing, pinch, pose, sweep, hold
       ─► Conductor        who may do what right now (pure logic, unit-tested)
       ─► Acts             matter · web page · desktop companion
       ─► Stage            ray-marched signed-distance liquid, refraction of type and camera, bloom, grain
```

The detail lives in four short documents:

- **[Hand tracking](docs/hand-tracking.md)**: the frame path, what limits the tracking rate, and how each figure was measured.
- **[Gestures](docs/gestures.md)**: turning 21 noisy points per hand into gestures that land the same at 10 or 120 detections a second.
- **[Rendering](docs/rendering.md)**: the liquid, its materials, and keeping refraction sharp when a phone lowers the resolution.
- **[Tension Hands](docs/tension-hands.md)**: steering any web page by hand, and what script-made input cannot do.

## Findings

- **Each camera frame, once.** A live video's `currentTime` keeps advancing between frames: 250 distinct values a second from a 30 fps camera. As a test for "new frame" it always passed. The model re-ran frames it had already seen (79 detections a second from 51 delivered frames), and each repeat carried a fresh timestamp, so smooth motion read as stop-and-jump. Frame callbacks now decide what is new.
- **A pointer at display rate.** The camera delivers 30 frames a second, but the pointer, hover and drag glide to each detection on every display frame: 58 pointer moves a second from 30 camera samples on a 60 Hz display.
- **Warm before ready.** The GPU builds the model's programs on its first detection. On a desktop that took 1.4 to 5 s, long enough for the hang watchdog to kill the worker and start over. One blank frame now runs while "Loading the hand model" is on screen, and the first real frame answers in about 70 ms.
- **One hand when one is enough.** A model watching for two hands searches the whole frame on every frame while only one is up. On a Snapdragon 8 Gen 3 under full rendering, one frame took 70 ms watching for two hands and 41 ms watching for one.
- **Sharp refraction at low resolution.** The liquid is marched at a fraction of screen resolution into two targets: its own colour, and how it bends the world behind it. The backdrop is then sampled through that bend at full resolution.

## Measured

| Device | Camera delivers | Model per frame | Tracking | Limit |
| --- | --- | --- | --- | --- |
| Desktop, RTX 2070, Chrome 158, Matter act | 30 fps (fake camera) | 10 ms | 30 a second | camera |
| Same, camera set to 60 | 50 fps | 8 ms | 44 a second | page |
| Phone, Snapdragon 8 Gen 3, Chrome Android, two hands | 30 fps (60 set; room light held it at 30) | 48 ms | 20.5 a second | model |

The desktop rows come from `tools/bench-hands.mjs` with Chrome's fake camera, whose picture holds no hand. That makes them a ceiling, not a hand-in-view figure. The phone row is a `?diag` recording from a real device, made before the frame-once and display-rate changes above. Today's pipeline has not yet been measured with a real webcam. [Hand tracking](docs/hand-tracking.md#measuring) explains each method.

## Run it

```bash
npm install
npm run setup:model   # copies the MediaPipe runtime and fetches the hand model into public/mediapipe
npm run dev           # http://localhost:5196
npm test              # gesture and page-control scenarios
npm run build         # dist/ (the site), dist-hands/ (Tension Hands) and public/tension-bridge.js
```

The camera needs a secure origin: `localhost`, or any `https` host. `dist/` is a static site. To deploy it, set the public address in [`site.config.json`](site.config.json), build, and upload `dist/` ([deploy/](deploy/)).

**Keys:**
- `←` `→`: change the form.
- `+` `−`: zoom.
- `R`: back to rest.
- `C`: camera.
- `M`: sound.
- `H`: hide the interface.
- `1` `2` `3`: switch surfaces.

**URL flags:**
- `?f=2`: open on a form; `?m=1`: open in a material.
- `?demo`: start with the performer.
- `?debug`: show tracking and render figures.
- `?diag`: a guided 30-second tracking recording.

## Project layout

```
src/input/      camera, detector paths and hand worker, the performer, synthetic hands
src/gesture/    gesture engine, conductor (arbitration), camera-to-screen mapping
src/acts/       matter, imported model, web page, desktop
src/stage/      the liquid, renderer and quality ladder, hand lines, imported models
src/web/        Tension Hands: page driver, hand controller, embeddable entry, bridge
src/ui/         hand cursors, the guide, sound
companion/      desktop companion (Python, standard library on Windows)
tests/          gesture and page-control scenarios
tools/          model setup, benchmarks, end-to-end checks, media capture
docs/           the documents above, and the images in this file
```

## Testing

- **Unit (`npm test`):** 98 scenarios. Scripted hands with landmark jitter and clock wobble run through the real engine at 10, 15, 20, 30, 60 and 120 detections a second, covering sweeps, pinches, throws, holds, second hands arriving and dropped frames. The web-page controller is tested at 33, 16 and 8 ms per camera frame.
- **End to end:** `node tools/e2e-web.mjs` drives the sample page with a scripted hand in headless Chromium, both embedded and through the bridge (20 checks).
- **Camera pipeline:** `node tools/check-tracking.mjs [fps] [silent] [slow=N] [busy=N]` runs Chrome's fake camera through the live pipeline. It checks that each frame is detected once, that a slow camera isn't mistaken for a slow model, and that tracking survives frame callbacks going quiet, a slow model and a busy page.

## Privacy

The hand model and its runtime are served by the site itself. Frames go from the camera to a worker on the device and are never stored or sent. `?diag` records landmark numbers and timings only, never images. The desktop companion listens on `127.0.0.1` only, and only to pages from origins it was told about.

## Credits

- [MediaPipe](https://developers.google.com/mediapipe) Hand Landmarker model and the [`@mediapipe/tasks-vision`](https://www.npmjs.com/package/@mediapipe/tasks-vision) runtime, Apache License 2.0.
- [three.js](https://threejs.org), MIT.
- [postprocessing](https://github.com/pmndrs/postprocessing), Zlib.
- [Mona Sans](https://github.com/github/mona-sans), SIL Open Font License 1.1.

## License

Copyright 2026 Vladyslav Olshevkyi. All rights reserved. The source is published to be read; reusing it needs permission. The third-party components above keep their own licences.
