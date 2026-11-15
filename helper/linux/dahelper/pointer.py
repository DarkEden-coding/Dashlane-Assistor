"""Real pointer clicks for page elements that ignore accessibility actions (Dashlane's in-field icon).

KDE Plasma on Wayland: KWin reports window positions and stacking, and a uinput device clicks.
X11: xdotool moves, clicks and restores the pointer.
Other Wayland compositors: no global coordinates, so no click.
"""
import os
import shutil
import subprocess
import time

from . import kwin, uinput


class ClickResult:
    CLICKED = "clicked"
    COVERED = "icon-covered"
    UNAVAILABLE = "unavailable"


class Pointer:
    def __init__(self):
        self._kwin = None
        self._device = None

    def _kwin_bridge(self):
        if self._kwin is None:
            self._kwin = kwin.KWinBridge()
        return self._kwin

    def _uinput_device(self):
        if self._device is None:
            self._device = uinput.AbsolutePointer()
        return self._device

    @staticmethod
    def method():
        """Which click method works in this session, or None."""
        if os.environ.get("XDG_SESSION_TYPE") == "x11" and shutil.which("xdotool"):
            return "xdotool"
        if kwin.available() and uinput.available():
            return "kwin-uinput"
        return None

    def click(self, point, window_bounds, pid):
        """Click at point, given in the browser window's AT-SPI coordinates, then put the pointer back.

        window_bounds is the browser frame's AT-SPI rect, pid the browser's process id.
        """
        method = self.method()
        if method == "xdotool":
            return self._click_x11(point)
        if method == "kwin-uinput":
            return self._click_kwin(point, window_bounds, pid)
        return ClickResult.UNAVAILABLE

    def _click_x11(self, point):
        # On X11 AT-SPI already reports screen coordinates.
        location = subprocess.run(["xdotool", "getmouselocation", "--shell"], capture_output=True, text=True).stdout
        original = dict(line.split("=", 1) for line in location.split() if "=" in line)
        subprocess.run(["xdotool", "mousemove", str(int(point[0])), str(int(point[1])), "click", "1"], check=False)
        if "X" in original:
            subprocess.run(["xdotool", "mousemove", original["X"], original["Y"]], check=False)
        return ClickResult.CLICKED

    def _click_kwin(self, point, window_bounds, pid):
        info = self._kwin_bridge().query()
        if not info:
            return ClickResult.UNAVAILABLE
        window = next((w for w in reversed(info["stack"]) if w["pid"] == pid and w["covers"]), None)
        if not window:
            return ClickResult.UNAVAILABLE
        # Chromium on Wayland reports its window at (0, 0); KWin knows where it really is.
        x = window["x"] + point[0] - window_bounds.x
        y = window["y"] + point[1] - window_bounds.y
        top = kwin.top_window_at(info, x, y)
        if not top or top["pid"] != pid:
            return ClickResult.COVERED
        device = self._uinput_device()
        device.move(x, y, info["screen"])
        time.sleep(0.03)
        device.click()
        time.sleep(0.03)
        device.move(info["cursor"]["x"], info["cursor"]["y"], info["screen"])
        return ClickResult.CLICKED
