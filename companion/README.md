# Tension Desk

A browser can't move the system pointer. `tension_desk.py` is a small local process that does it for Tension's Desktop act: the page tracks your hand and sends pointer commands, and the companion performs them.

```bash
python tension_desk.py                                     # Windows: standard library only
pip install pyautogui && python tension_desk.py            # macOS and Linux
python tension_desk.py --origin https://your-tension-host  # a deployed page, not localhost
python tension_desk.py --dry-run                           # print commands, move nothing
```

Python 3.9 or newer. The Desktop act shows the exact command for the page you are on.

| Gesture | Pointer |
| --- | --- |
| Point with an open hand | moves the pointer |
| Pinch | presses; opening releases, so pinch, move and open is a drag |
| Make a fist and lift or lower it | scrolls |
| Sweep | switches virtual desktop (Ctrl+Win+arrow on Windows, Ctrl+arrow on macOS) |
| Hold an open palm still, or press Esc | disarms |

## Safety

- **Local only.** It binds to `127.0.0.1` and accepts WebSocket connections from known page origins only: the development server and local preview by default, plus any you add with `--origin`.
- **Armed by you.** Nothing moves until you press "Arm the desktop" in the page, which needs the camera on. A still palm or Esc disarms it at any time.
- **Releases on disconnect.** If the page closes or the connection drops, a held button is released.
- **Ctrl+C stops it.**

On Windows, input goes through `SendInput`. On macOS, the terminal running the companion needs Accessibility permission (System Settings, Privacy and Security, Accessibility).
