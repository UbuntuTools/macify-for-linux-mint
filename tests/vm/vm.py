#!/usr/bin/env python3
"""Drive the Mint test machine through QEMU's monitor (US keyboard layout).

Usage: tests/vm/vm.py type 'text\\n'         type text (\\n presses Enter)
       tests/vm/vm.py key ctrl-alt-t          press a key combination
       tests/vm/vm.py click 960 540           left click at screen pixels (usb-tablet)
       tests/vm/vm.py shot out.png            save a screenshot
"""

from __future__ import annotations

import os
import shutil
import socket
import sys
import tempfile
import time
from pathlib import Path

VM_DIR = Path(os.environ.get("MINT_VM_DIR", Path(__file__).resolve().parents[2].parent / "test-vms"))
MONITOR = VM_DIR / "monitor.sock"
NAMES = {
    " ": "spc", "\n": "ret", "-": "minus", "=": "equal", "/": "slash", ".": "dot", ",": "comma",
    ";": "semicolon", "'": "apostrophe", "\\": "backslash", "[": "bracket_left", "]": "bracket_right",
    "`": "grave_accent", "\t": "tab",
}  # fmt: skip
SHIFTED = {
    "_": "minus", "+": "equal", "?": "slash", ">": "dot", "<": "comma", ":": "semicolon", '"': "apostrophe",
    "|": "backslash", "{": "bracket_left", "}": "bracket_right", "~": "grave_accent", "!": "1", "@": "2",
    "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
}  # fmt: skip


def monitor(commands: list[str], pause: float = 0.04) -> None:
    with socket.socket(socket.AF_UNIX) as sock:
        sock.connect(str(MONITOR))
        for command in commands:
            sock.sendall(f"{command}\n".encode())
            time.sleep(pause)
        time.sleep(0.3)


def key_for(char: str) -> str:
    if char in SHIFTED:
        return f"shift-{SHIFTED[char]}"
    if char.isupper():
        return f"shift-{char.lower()}"
    return NAMES.get(char, char)


def shot(target: str) -> None:
    # The monitor splits its arguments on spaces, so dump to a plain path and move it.
    with tempfile.TemporaryDirectory() as folder:
        plain = Path(folder) / "shot.png"
        monitor([f"screendump {plain} -f png"])
        for _ in range(50):
            if plain.exists() and plain.stat().st_size:
                break
            time.sleep(0.1)
        shutil.move(plain, target)


def main() -> None:
    action, args = sys.argv[1], sys.argv[2:]
    if action == "type":
        monitor([f"sendkey {key_for(c)}" for c in args[0].encode().decode("unicode_escape")])
    elif action == "key":
        monitor([f"sendkey {k}" for k in args])
    elif action == "click":
        monitor([f"mouse_move {args[0]} {args[1]}", "mouse_button 1", "mouse_button 0"], pause=0.15)
    elif action == "shot":
        shot(args[0])
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
