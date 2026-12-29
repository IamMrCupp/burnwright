#!/usr/bin/env python3
"""Wait for burnwright's window to show what a working start shows.

    window-text.py <pid> <expected version>

Reads the window through the desktop's accessibility service (AT-SPI), the
way a screen reader does. Three things have to turn up before the time limit:

  - the page: its text is there at all, so the webview loaded the frontend;
  - "burnwright v<version>" and "minipro <version>" in the footer, which the
    page only gets by asking the Rust side, which asks the bundled sidecar;
  - "Why no programmer was found", so the search at startup ran to its end and
    the app looked at USB itself afterwards. (Nothing's plugged in where this
    runs. With a programmer attached, it fails.)

A window that's open but blank fails, and so does an app that exits.
Started by start-app.sh.
"""

import os
import re
import sys
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402

TIME_LIMIT = 90


def collect(node, found, depth=0):
    """Every name and text under `node`, in order."""
    if node is None or depth > 60:
        return
    try:
        found.append(node.get_name() or "")
        if "Text" in node.get_interfaces():
            found.append(Atspi.Text.get_text(node, 0, Atspi.Text.get_character_count(node)))
        for i in range(node.get_child_count()):
            collect(node.get_child_at_index(i), found, depth + 1)
    except GLib.Error:
        # The page redrew and this part of it is gone. The next pass sees it.
        return


def window_text():
    found = []
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is not None and "burnwright" in (app.get_name() or "").lower():
            collect(app, found)
    # U+FFFC stands in for a nested element, which is collected by itself.
    return re.sub(r"\s+", " ", " ".join(found).replace("\ufffc", " "))


def main():
    pid, version = int(sys.argv[1]), sys.argv[2]
    wanted = {
        "burnwright's version": re.compile(rf"burnwright v{re.escape(version)}(?![\w.])"),
        "the sidecar's version": re.compile(r"minipro \d+\.\d+"),
        "the end of the programmer search": re.compile(r"Why no programmer was found"),
    }
    Atspi.init()
    started = time.monotonic()
    text, missing = "", list(wanted)
    while time.monotonic() - started < TIME_LIMIT:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            sys.exit("FAIL: the app exited before its window was ready")
        text = window_text()
        missing = [what for what, pattern in wanted.items() if not pattern.search(text)]
        if not missing:
            print(f"the window was ready after {time.monotonic() - started:.0f} s")
            print(text)
            return
        time.sleep(1)
    print(f"the window's text after {TIME_LIMIT} s: {text or '(nothing)'}")
    sys.exit("FAIL: the window never showed " + ", ".join(missing))


main()
