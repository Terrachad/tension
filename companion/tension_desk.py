#!/usr/bin/env python3
"""
Tension Desk: the companion that lets Tension move your real pointer.

    python companion/tension_desk.py            # listen on 127.0.0.1:47321
    python companion/tension_desk.py --dry-run  # log commands, touch nothing

Standard library only. On Windows it drives input through SendInput; on
macOS and Linux it uses pyautogui if installed (pip install pyautogui).

Safety: it binds to 127.0.0.1 only, accepts browser connections only from the
origins below (add yours with --origin), and the page must be "armed" before
it sends anything. Ctrl+C stops it.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import struct
import sys

PORT = 47321
# the development server and the local preview of a build; a deployed page
# shows its own command with --origin
DEFAULT_ORIGINS = {
    "http://localhost:5196",
    "http://127.0.0.1:5196",
    "http://localhost:5197",
    "http://127.0.0.1:5197",
}
GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


# --------------------------------------------------------------------- input


class Input:
    """Absolute pointer moves, buttons, wheel, and a few key chords."""

    def __init__(self, dry: bool):
        self.dry = dry
        self.size = (1920, 1080)
        self.win = None
        self.gui = None
        if dry:
            return
        if sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            self.ctypes = ctypes
            user32 = ctypes.WinDLL("user32", use_last_error=True)
            try:
                user32.SetProcessDPIAware()
            except Exception:
                pass
            self.size = (user32.GetSystemMetrics(0), user32.GetSystemMetrics(1))

            class MOUSEINPUT(ctypes.Structure):
                _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                            ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]

            class KEYBDINPUT(ctypes.Structure):
                _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                            ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]

            class _U(ctypes.Union):
                _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("pad", ctypes.c_byte * 32)]

            class INPUT(ctypes.Structure):
                _fields_ = [("type", wintypes.DWORD), ("u", _U)]

            self.MOUSEINPUT, self.KEYBDINPUT, self.INPUT = MOUSEINPUT, KEYBDINPUT, INPUT
            self.win = user32
        else:
            try:
                import pyautogui  # type: ignore

                pyautogui.FAILSAFE = True
                pyautogui.PAUSE = 0
                self.gui = pyautogui
                self.size = pyautogui.size()
            except ImportError:
                print("pyautogui not found: running as --dry-run. pip install pyautogui", file=sys.stderr)
                self.dry = True

    # Windows helpers
    def _mouse(self, flags: int, dx: int = 0, dy: int = 0, data: int = 0) -> None:
        inp = self.INPUT(type=0)
        inp.u.mi = self.MOUSEINPUT(dx, dy, data & 0xFFFFFFFF, flags, 0, 0)
        self.win.SendInput(1, self.ctypes.byref(inp), self.ctypes.sizeof(inp))

    def _key(self, vk: int, up: bool) -> None:
        inp = self.INPUT(type=1)
        inp.u.ki = self.KEYBDINPUT(vk, 0, 2 if up else 0, 0, 0)
        self.win.SendInput(1, self.ctypes.byref(inp), self.ctypes.sizeof(inp))

    def move(self, x: float, y: float) -> None:
        x, y = min(max(x, 0.0), 1.0), min(max(y, 0.0), 1.0)
        if self.dry:
            return
        if self.win:
            # MOUSEEVENTF_MOVE | ABSOLUTE | VIRTUALDESK
            self._mouse(0x0001 | 0x8000 | 0x4000, int(x * 65535), int(y * 65535))
        else:
            self.gui.moveTo(int(x * (self.size[0] - 1)), int(y * (self.size[1] - 1)))

    def button(self, down: bool) -> None:
        if self.dry:
            return
        if self.win:
            self._mouse(0x0002 if down else 0x0004)
        else:
            (self.gui.mouseDown if down else self.gui.mouseUp)()

    def scroll(self, dy: float) -> None:
        if self.dry:
            return
        if self.win:
            self._mouse(0x0800, data=int(dy))  # WHEEL, 120 per notch
        else:
            self.gui.scroll(int(dy / 40))

    VK = {"ctrl": 0x11, "alt": 0x12, "shift": 0x10, "win": 0x5B, "left": 0x25, "right": 0x27, "tab": 0x09}

    def chord(self, combo: str) -> None:
        keys = [k for k in combo.lower().split("+") if k in self.VK]
        if self.dry or not keys:
            return
        if self.win:
            for k in keys:
                self._key(self.VK[k], False)
            for k in reversed(keys):
                self._key(self.VK[k], True)
        else:
            mac = {"win": "ctrl", "ctrl": "ctrl"} if sys.platform == "darwin" else {"win": "winleft"}
            self.gui.hotkey(*[mac.get(k, k) for k in keys])


# ----------------------------------------------------------------- websocket


async def handshake(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, origins: set[str]) -> bool:
    head = await reader.readuntil(b"\r\n\r\n")
    lines = head.decode("latin-1").split("\r\n")
    headers = {k.strip().lower(): v.strip() for k, _, v in (l.partition(":") for l in lines[1:] if l)}
    origin = headers.get("origin", "")
    if origin and origin not in origins:
        writer.write(b"HTTP/1.1 403 Forbidden\r\n\r\n")
        await writer.drain()
        print(f"refused origin {origin!r} (add it with --origin)")
        return False
    key = headers.get("sec-websocket-key")
    if not key:
        writer.write(b"HTTP/1.1 400 Bad Request\r\n\r\n")
        return False
    accept = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()
    writer.write(
        ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
         f"Sec-WebSocket-Accept: {accept}\r\n\r\n").encode()
    )
    await writer.drain()
    return True


async def read_frame(reader: asyncio.StreamReader) -> tuple[int, bytes]:
    b1, b2 = await reader.readexactly(2)
    op, masked, n = b1 & 0x0F, b2 & 0x80, b2 & 0x7F
    if n == 126:
        n = struct.unpack(">H", await reader.readexactly(2))[0]
    elif n == 127:
        n = struct.unpack(">Q", await reader.readexactly(8))[0]
    mask = await reader.readexactly(4) if masked else b"\0\0\0\0"
    data = bytearray(await reader.readexactly(n))
    for i in range(n):
        data[i] ^= mask[i % 4]
    return op, bytes(data)


def text_frame(s: str) -> bytes:
    p = s.encode()
    head = bytes([0x81, len(p)]) if len(p) < 126 else bytes([0x81, 126]) + struct.pack(">H", len(p))
    return head + p


async def serve(args: argparse.Namespace) -> None:
    io = Input(args.dry_run)
    origins = DEFAULT_ORIGINS | set(args.origin or [])

    async def client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        peer = writer.get_extra_info("peername")
        pressed = False
        try:
            if not await handshake(reader, writer, origins):
                return
            print(f"connected {peer}")
            while True:
                op, data = await read_frame(reader)
                if op == 0x8:
                    break
                if op == 0x9:  # ping
                    writer.write(bytes([0x8A, len(data)]) + data)
                    continue
                if op != 0x1:
                    continue
                m = json.loads(data)
                t = m.get("t")
                if t == "hello":
                    writer.write(text_frame(json.dumps({"t": "ready", "screen": list(io.size), "dry": io.dry})))
                    await writer.drain()
                elif t == "move":
                    io.move(float(m["x"]), float(m["y"]))
                elif t == "down":
                    pressed = True
                    io.button(True)
                elif t == "up":
                    pressed = False
                    io.button(False)
                elif t == "scroll":
                    io.scroll(float(m.get("dy", 0)))
                elif t == "key":
                    io.chord(str(m.get("combo", "")))
                if args.dry_run and t != "move":
                    print("-", m)
        except (asyncio.IncompleteReadError, ConnectionError, json.JSONDecodeError, KeyError, ValueError):
            pass
        finally:
            if pressed:
                io.button(False)  # never leave a button held down
            writer.close()
            print(f"closed {peer}")

    server = await asyncio.start_server(client, "127.0.0.1", args.port)
    mode = "dry run" if io.dry else f"live, screen {io.size[0]}×{io.size[1]}"
    print(f"Tension Desk listening on ws://127.0.0.1:{args.port} ({mode}). Ctrl+C to stop.")
    async with server:
        await server.serve_forever()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--origin", action="append", help="extra allowed page origin, e.g. https://tension.example.com")
    ap.add_argument("--dry-run", action="store_true", help="log commands without moving anything")
    try:
        asyncio.run(serve(ap.parse_args()))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
