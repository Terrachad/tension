# Gestures

The hand model returns 21 points per hand, 10 to 60 times a second, with jitter, dropped frames and the occasional misread finger. The gesture engine (`src/gesture/engine.ts`) turns that into hands with stable identities and a small set of events. The conductor (`src/gesture/conductor.ts`) decides which of those events may act right now. Every threshold sits in one table, `TUNING`, so tuning never means hunting.

## Events

| Event | Fires when |
| --- | --- |
| `enter`, `leave` | a hand is first seen; a hand has been gone for longer than its grace period (160 ms, or three detection intervals if longer) |
| `pinchstart`, `pinchend` | thumb and index close or open, after hysteresis and confirmation |
| `swipe` | a settled, open hand sweeps sideways, fast |
| `hold` | an open palm stays still for 1.2 s |
| `twostart`, `twoend` | two hands pinch together, or one of the two lets go |

## Rules

- **Identity by position, never by label.** Each detection is matched to the nearest hand where that hand was predicted to be. MediaPipe's left and right labels flip under motion blur, so they only name a hand, by majority vote. They never decide which hand it is. A second hand arriving can't take over the first one's motion history, and so can't look like a sweep.
- **Scaled to the hand.** The pinch distance is measured against palm size, so it reads the same near the camera and across the room. It switches on below 0.30 and off above 0.46: the gap between them is the hysteresis.
- **Confirmed in time, not only in frames.** A change of pinch state needs two consecutive frames spanning at least 24 ms. At 30 fps that is exactly two frames. At 120 fps, a 20 ms blur spans three frames and would otherwise pass as a pinch.
- **Grip versus aim.** Turning and dragging follow the knuckles, which stay put while the fingertips close. A click lands where the hand aimed just before the fingers began to close, not where the closing fingers pulled the aim.
- **Smoothing.** A One Euro filter smooths heavily while the hand is still and hardly at all while it moves fast. That removes tremor without the rubber-band lag of a fixed filter. Its settings (minimum cutoff 3 Hz, beta 20) were chosen by replaying real phone recordings and scoring lag against jerk.
- **Sweeps are hard to fake.** The hand must be settled (450 ms old), open, and at rest for 220 ms before it moves. It must cover a fifth of the screen within 280 ms. Sweeps are ignored while anything is held, for 550 ms after a pinch ends, for 400 ms after a hand arrives or leaves, and for 900 ms after a two-hand move.
- **Holding still is not always a hold.** On a web page, a palm held still over something it could press, type into or drag is aiming: someone deciding which row of a list to pick holds still too. The hold's Escape goes out only over empty space. An end-to-end check caught this: with Escape sent over controls, a list closed under a hand that was choosing a row.
- **Arbitration.** A pinch made while the other hand pinches joins a two-hand hold. When one of the two lets go, the other is spent until it opens, so the object doesn't suddenly turn under it. A pinch that starts on the interface belongs to the interface.
- **Throws.** Release speed is measured over a window that ends before the fingers open. Opening the fingers jerks the knuckles, and that twitch would otherwise set the throw.
- **Drawing between detections.** The drawn hand, cursor and grip glide to each new detection on every display frame. They never run past it. Gliding was chosen over extrapolating ahead by replaying recorded phone traces and scoring each way for lag and jerk. See [hand tracking](hand-tracking.md#a-pointer-at-display-rate).

## Tests

`tests/gestures.test.ts` runs scripted performances through the real engine and conductor. Synthetic hands (`src/input/synthHand.ts`) carry landmark jitter, dropped frames, misread fingers and clock wobble. The suite runs at 10, 15, 20, 30, 60 and 120 detections a second and asserts that:

- a real sweep lands exactly once;
- a second hand arriving never sweeps;
- a pinch-turn survives dropouts as one gesture;
- a throw keeps the speed of the hand;
- a resting hand neither sweeps nor flickers away;
- a 20 ms misread is not a pinch, while a real pinch lands within two camera frames;
- the drawn cursor and grip move on display frames between detections, never step back and never pass the hand.

`tests/handPage.test.ts` does the same for the web-page controller, at a camera frame every 33, 16 and 8 ms:

- hover;
- click;
- drag;
- a hand that vanishes mid-press, which is cancelled and never clicked;
- a second hand arriving;
- a pinch outside the page;
- the palm-hold Escape;
- switching off mid-press.

The built-in performer (`src/input/demoSource.ts`) uses the same synthetic hands to play the gestures when no camera is on. It goes through the real engine, so it doubles as a check that the gestures are reachable.
