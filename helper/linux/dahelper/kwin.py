"""Ask KWin (KDE Plasma on Wayland) for window stacking, window geometry and the cursor position.

Wayland clients can't see global coordinates, so a one-shot KWin script collects them and
reports back over D-Bus to an object this process exports on its own (unique) bus name.
"""
import json
import os
import tempfile
import time

from gi.repository import Gio, GLib

OBJECT_PATH = "/com/dashlane_assistor/Helper"
INTERFACE = "com.dashlane_assistor.Helper"
INTROSPECTION = f"""
<node><interface name="{INTERFACE}"><method name="Report"><arg type="s" direction="in"/></method></interface></node>
"""

SCRIPT = """
const area = workspace.virtualScreenGeometry;
const win = (w) => ({
    pid: w.pid, resourceClass: String(w.resourceClass), caption: String(w.caption),
    x: w.clientGeometry.x, y: w.clientGeometry.y, width: w.clientGeometry.width, height: w.clientGeometry.height,
    // Fully transparent windows and input-less overlays (e.g. shell layers) don't catch clicks.
    covers: !w.minimized && !w.hidden && w.opacity > 0 && w.wantsInput && !w.desktopWindow
        && (w.onAllDesktops || w.desktops.indexOf(workspace.currentDesktop) >= 0),
});
callDBus("%(bus)s", "%(path)s", "%(iface)s", "Report", JSON.stringify({
    cursor: { x: workspace.cursorPos.x, y: workspace.cursorPos.y },
    screen: { x: area.x, y: area.y, width: area.width, height: area.height },
    active: workspace.activeWindow ? win(workspace.activeWindow) : null,
    stack: workspace.stackingOrder.map(win),
}));
"""


def available():
    return os.environ.get("XDG_SESSION_TYPE") == "wayland" and "KDE" in os.environ.get("XDG_CURRENT_DESKTOP", "")


class KWinBridge:
    def __init__(self):
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.reply = None
        info = Gio.DBusNodeInfo.new_for_xml(INTROSPECTION).interfaces[0]
        self.bus.register_object(OBJECT_PATH, info, self._on_call, None, None)

    def _on_call(self, _conn, _sender, _path, _iface, method, params, invocation):
        if method == "Report":
            self.reply = json.loads(params.unpack()[0])
        invocation.return_value(None)

    def _kwin(self, path, iface, method, args=None, reply_type=None):
        return self.bus.call_sync("org.kde.KWin", path, iface, method, args,
                                  GLib.VariantType(reply_type) if reply_type else None,
                                  Gio.DBusCallFlags.NONE, 2000, None)

    def query(self, timeout=1.5):
        """Dict with cursor, screen, active window and stacking order (bottom to top), or None."""
        self.reply = None
        plugin = f"dashlane-assistor-{os.getpid()}-{time.monotonic_ns()}"
        with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as handle:
            handle.write(SCRIPT % {"bus": self.bus.get_unique_name(), "path": OBJECT_PATH, "iface": INTERFACE})
            script_path = handle.name
        try:
            script_id = self._kwin("/Scripting", "org.kde.kwin.Scripting", "loadScript",
                                   GLib.Variant("(ss)", (script_path, plugin)), "(i)").unpack()[0]
            if script_id < 0:
                return None
            self._kwin(f"/Scripting/Script{script_id}", "org.kde.kwin.Script", "run")
            deadline = time.monotonic() + timeout
            context = GLib.MainContext.default()
            while self.reply is None and time.monotonic() < deadline:
                if not context.iteration(False):
                    time.sleep(0.01)
            return self.reply
        except GLib.Error:
            return None
        finally:
            try:
                self._kwin("/Scripting", "org.kde.kwin.Scripting", "unloadScript", GLib.Variant("(s)", (plugin,)), "(b)")
            except GLib.Error:
                pass
            os.unlink(script_path)


def top_window_at(info, x, y):
    """The topmost window that would catch a click at containing (x, y), from a query() result."""
    for window in reversed(info["stack"]):
        if window["covers"] and window["x"] <= x < window["x"] + window["width"] and window["y"] <= y < window["y"] + window["height"]:
            return window
    return None
