# Hand tracking

How a camera frame becomes 21 points per hand, what limits how often that happens, and how each figure in this repository was measured.

## The frame path

1. **Camera.** `getUserMedia` asks for 640×480 at 60 fps. Both are preferences, never demands: a camera that can't meet them still starts, and one that refuses them gets a plain request. Most webcams deliver 30 fps; Chrome scales down a camera that offers 60 at a larger size.
2. **A new frame.** `requestVideoFrameCallback` fires once for each new frame and carries the frame's capture time.
3. **Prepare.** The frame is copied into an `ImageBitmap` 480 pixels wide and transferred to a worker.
4. **Detect.** MediaPipe's Hand Landmarker runs in a module worker in video mode, on the GPU (a WebGL delegate). One frame is in flight at a time.
5. **Next.** When an answer returns, a newer frame is sent at once if one arrived meanwhile. Otherwise the next frame callback sends it.
6. **Stamp.** Each result carries two times: when the camera captured the frame, used for motion, and when the answer reached the page, used for freshness. Measuring motion between arrival times would add the model's own 10 to 45 ms of variation as jitter.

Rendering never waits for the model. A slow device loses tracking rate, not frame rate.

## Paths and recovery

Detection can run in four places, tried in this order: worker on the GPU, page on the GPU, worker on the CPU, page on the CPU.

- **Calibration.** About three seconds after the camera starts, the running path is checked. If it is detecting fewer than 80% of the frames the camera delivers, and fewer than 18 a second, the other worker paths are tried for two seconds each. The clearly fastest one is kept: it must beat the others by 10%, and a near tie goes to the GPU. That choice is remembered for the device. Main-thread paths are never chosen, because they freeze the page.
- **A hung worker** is replaced. A worker counts as hung when a frame gets no answer within 2.5 s, or 15 s for a worker's first frames and until it first sees a hand, while the GPU may still be building programs.
- **A browser whose frame callbacks go quiet** (three silent waits in a row) falls back to a timer that assumes one frame per camera interval. It returns to callbacks as soon as one fires. A camera that is merely slow, say 7 fps in a dim room, keeps its callbacks, so it is never given invented frames.

## Findings

### Each frame, once

The first version decided a frame was new when `video.currentTime` had changed. For a live camera, Chrome advances `currentTime` continuously: a 4 ms poll saw 250 distinct values a second from a 30 fps camera. So the test always passed, and the model was handed the frame it had just seen.

| Fake camera | Delivered | Detections before | Detections after |
| --- | --- | --- | --- |
| 30 fps | 30 fps | 71.5 a second | 30 a second |
| 60 fps | 51–56 fps | 73–79 a second | 49–54 a second |

The repeats did two kinds of harm:
- **GPU time.** They competed with the page's own rendering for the GPU.
- **Motion.** Each repeat was stamped with the time it was sent, so a hand moving at constant speed arrived as "still, still, jump". The engine's smoothing and drawing then had to undo stepping that the camera never produced.

Frame callbacks fire once per new frame, so they now decide what is new.

The new rule never waits for a frame the old rule would have used. A simulation pinned that down: a 28 or 41 ms model under a page kept busy 12 ms every frame. Both rules gave the same detection rate (20 and 15 a second). The new rule cut capture-to-page delay from 90 to 80 ms and from 129 to 96 ms, because repeats no longer queued in front of real frames.

### Warm before ready

The worker reported ready as soon as the model had loaded. But the GPU builds the model's programs on the first detection: 1.4 to 5 s on a desktop, and longer on a slow phone. That first frame ran past the 2.5 s watchdog, so the worker was killed, and its replacement had to build everything again.

The worker now runs one blank frame before it reports ready, while the page still says "Loading the hand model". The first real frame then answers in about 70 ms, and later frames in about 15 to 20 ms. A blank frame exercises only the part of the model that searches for hands. The part that places the 21 points first runs when a hand appears, so the watchdog stays patient until then.

### A pointer at display rate

The engine has always drawn the hand gliding between detections. The cursor and the grip point, which move page pointers, hovers and drags, were still set once per detection, so they stepped at the camera's rate.

They now have drawn counterparts, `drawnCursor` and `drawnGrip`. On every display frame these move linearly from where they were to the latest detection, over 80% of the measured detection interval. Gesture logic keeps the per-detection values.

- **Measured:** 58 pointer moves a second from 30 camera samples a second, on a 60 Hz display.
- **Cost:** the drawn pointer runs up to one camera frame behind the hand.

Each glide starts from where the previous glide had reached at the new frame's arrival time, not from where it was last drawn. The drawn position is therefore a pure function of time. A page that drew no frame between two detections (busy, or in a background tab) is never left behind.

### One hand when one is enough

With room for two hands, MediaPipe searches the whole frame for the second hand on every frame while only one is up. With room for one, it follows that hand from its last position and skips the search. Measured on a Snapdragon 8 Gen 3:

| Hands watched | Model per frame, nothing drawn | Model per frame, full rendering |
| --- | --- | --- |
| Two | 46 ms | 70 ms |
| One | 29 ms | 41 ms |

Tension's Matter act needs two hands. Pages driven by Tension Hands watch for one by default (`hands: 1`).

## What limits the rate

Tracking runs no faster than the lower of two rates: what the camera delivers, and 1000 ÷ model time. It then loses whatever time frames spend waiting for a busy page. `stats().limit` names which one applies on the device in front of you, and `?debug` shows it:

| Limit | Meaning | The way past it |
| --- | --- | --- |
| `camera` | every delivered frame is detected | a faster camera; few offer more than 60 fps to a browser |
| `model` | the model runs back to back | less GPU work from the page while tracking, or a lighter model |
| `page` | frames wait between detections on a busy page | moving frames straight into the worker |

- **Phone (`model`):** the model's time grows by 40% when the page renders (29 ms alone, 41 ms under full rendering), because they share one GPU. With the camera on, the [quality ladder](rendering.md#quality) eases the page's rendering while the model stays slow, and sharpens it again as the model recovers.
- **Desktop (`camera`):** at 30 fps, every frame is detected. At 60 fps in headless Chrome, the page's own frame loop starts to show: 44 detections from 50 delivered frames. The next step is reading frames straight into the worker with `MediaStreamTrackProcessor`. In Chrome the processor runs on the page and hands its stream to the worker.

## Measuring

| Tool | What it measures |
| --- | --- |
| `tools/bench-hands.mjs <url> [fps] [phone] [--switch=<selector>]` | Any page in headless Chromium, with Chrome's fake camera at 30 or 60 fps. It counts the worker's answers from outside the page, so any build can be measured the same way. The fake picture holds no hand, so the model searches the whole frame every time: a ceiling, not a hand-in-view figure. |
| `tools/check-tracking.mjs [fps] [silent] [slow=N] [busy=N]` | The live pipeline on its own. `silent` stops frame callbacks; `slow=N` holds each frame N ms before the worker gets it, like a slower model; `busy=N` keeps the main thread busy N ms every frame. |
| `?diag` | A guided 30-second recording on a real device: still, slow sweep, fast sweep, pinch and drag, both hands. It records device, camera settings, every detection's capture, send and answer times, and every landmark. It stores no images. The development server keeps reports in `diag-reports/`; anywhere else the report is saved as a file. |
| `?debug`, `stats()` | A live readout: path, hands watched, camera fps as delivered, as set and at most, detections a second, model time, capture-to-page delay, and the limit. |
| `npx vite-node tools/replay.ts` | Replays the newest `?diag` recording through the engine, scoring lag and jerk for each smoothing setting. The current filter and glide values were chosen this way. |

**Not yet measured:**
- Today's pipeline with a real webcam. The phone figures predate the frame-once, warm-up and display-rate changes.
- The first appearance of a hand on a slow phone, when the landmark part of the model first runs.
- Safari.
