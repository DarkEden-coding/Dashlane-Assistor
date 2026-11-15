"""Thin wrapper over AT-SPI accessibles: role, name, bounds, children, search and actions."""
import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

Role = Atspi.Role
EMBEDDED_OBJECT = "\ufffc"  # stands in for child objects inside a node's text
PRESS_ACTIONS = ("press", "click", "activate", "jump", "dodefault")


class Rect:
    def __init__(self, x, y, width, height):
        self.x, self.y, self.width, self.height = x, y, width, height

    @property
    def mid_x(self):
        return self.x + self.width / 2

    @property
    def mid_y(self):
        return self.y + self.height / 2

    def inset(self, dx, dy):
        return Rect(self.x + dx, self.y + dy, self.width - 2 * dx, self.height - 2 * dy)

    def contains(self, x, y):
        return self.x <= x <= self.x + self.width and self.y <= y <= self.y + self.height

    def __str__(self):
        return f"@{self.x},{self.y} {self.width}x{self.height}"


class Node:
    def __init__(self, accessible):
        self.acc = accessible

    def __eq__(self, other):
        return isinstance(other, Node) and self.acc == other.acc

    def __hash__(self):
        return hash(self.acc)

    def _safe(self, getter, default):
        try:
            return getter()
        except Exception:  # the element went away or doesn't implement the interface
            return default

    @property
    def role(self):
        return self._safe(self.acc.get_role, Role.INVALID)

    @property
    def role_name(self):
        return self._safe(self.acc.get_role_name, "")

    @property
    def name(self):
        return self._safe(self.acc.get_name, "") or ""

    @property
    def pid(self):
        return self._safe(self.acc.get_process_id, 0)

    @property
    def attributes(self):
        return self._safe(self.acc.get_attributes, None) or {}

    @property
    def dom_id(self):
        return self.attributes.get("id", "")

    @property
    def url(self):
        """URI of a document node, e.g. https://example.okta.com/signin."""
        attrs = self._safe(lambda: self.acc.get_document_iface() and self.acc.get_document_attributes(), None) or {}
        return attrs.get("URI") or attrs.get("DocURL") or ""

    @property
    def doc_title(self):
        attrs = self._safe(lambda: self.acc.get_document_iface() and self.acc.get_document_attributes(), None) or {}
        return attrs.get("Title", "")

    @property
    def bounds(self):
        ext = self._safe(lambda: self.acc.get_extents(Atspi.CoordType.SCREEN), None)
        return Rect(ext.x, ext.y, ext.width, ext.height) if ext else None

    def has_state(self, state):
        states = self._safe(self.acc.get_state_set, None)
        return bool(states and states.contains(state))

    @property
    def children(self):
        count = self._safe(self.acc.get_child_count, 0)
        result = []
        for i in range(count):
            child = self._safe(lambda: self.acc.get_child_at_index(i), None)
            if child is not None:
                result.append(Node(child))
        return result

    def walk(self, max_depth=200, depth=0):
        """Depth-first iteration of (node, depth)."""
        yield self, depth
        if depth < max_depth:
            for child in self.children:
                yield from child.walk(max_depth, depth + 1)

    def find_all(self, predicate):
        return [node for node, _ in self.walk() if predicate(node)]

    def first(self, predicate):
        return next((node for node, _ in self.walk() if predicate(node)), None)

    def text_runs(self):
        """Visible text of this node, split at embedded children, without blanks."""
        def read():
            if not self.acc.get_text_iface():
                return ""
            # Call through Atspi.Text: Accessible.get_text is a different, deprecated method.
            return Atspi.Text.get_text(self.acc, 0, Atspi.Text.get_character_count(self.acc))
        text = self._safe(read, "") or ""
        return [part.strip() for part in text.split(EMBEDDED_OBJECT) if part.strip()]

    def all_text(self):
        """Every text run in this subtree, plus names of nodes that have no text (e.g. headings in some trees)."""
        runs = []
        for node, _ in self.walk():
            node_runs = node.text_runs()
            runs.extend(node_runs)
            if not node_runs and node.name and node.role in (Role.STATIC, Role.LABEL, Role.HEADING):
                runs.append(node.name.strip())
        return runs

    def action_names(self):
        def names():
            if not self.acc.get_action_iface():
                return []
            return [self.acc.get_action_name(i) for i in range(self.acc.get_n_actions())]
        return self._safe(names, [])

    def can_press(self):
        return any(name.lower() in PRESS_ACTIONS for name in self.action_names())

    def press(self):
        """Perform the node's press/click action. Returns True on success."""
        names = [n.lower() for n in self.action_names()]
        for wanted in PRESS_ACTIONS:
            if wanted in names:
                return bool(self._safe(lambda: self.acc.do_action(names.index(wanted)), False))
        return False

    def focus(self):
        return bool(self._safe(lambda: self.acc.get_component_iface() and self.acc.grab_focus(), False))


def desktop_apps():
    desktop = Atspi.get_desktop(0)
    return Node(desktop).children


def accessibility_enabled():
    """org.a11y.Status.IsEnabled on the session bus (what toolkits check before exposing a tree)."""
    from gi.repository import Gio, GLib
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        reply = bus.call_sync("org.a11y.Bus", "/org/a11y/bus", "org.freedesktop.DBus.Properties", "Get",
                              GLib.Variant("(ss)", ("org.a11y.Status", "IsEnabled")), None,
                              Gio.DBusCallFlags.NONE, 2000, None)
        return bool(reply.unpack()[0])
    except Exception:
        return False
