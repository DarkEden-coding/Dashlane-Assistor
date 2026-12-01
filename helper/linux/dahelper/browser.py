"""Finding the browser's windows and page documents in the AT-SPI tree."""
from .a11y import Node, Role, desktop_apps

from gi.repository import Atspi

BROWSER_APP_NAMES = ("brave browser", "brave", "google chrome", "chromium", "chromium browser")


def browser_apps():
    return [app for app in desktop_apps() if app.name.lower() in BROWSER_APP_NAMES]


def windows(app):
    return [child for child in app.children if child.role in (Role.FRAME, Role.WINDOW, Role.DIALOG)]


def active_window():
    """(app, window) of the browser window that currently has focus, or None."""
    for app in browser_apps():
        for window in windows(app):
            if window.has_state(Atspi.StateType.ACTIVE):
                return app, window
    return None


def documents(root):
    """Web documents under root, including iframes and extension frames."""
    return root.find_all(lambda n: n.role == Role.DOCUMENT_WEB)


def any_web_content():
    """True if some browser window exposes a web document (i.e. renderer accessibility is on)."""
    for app in browser_apps():
        for window in windows(app):
            if window.first(lambda n: n.role == Role.DOCUMENT_WEB):
                return True
    return False


def request_web_content():
    """Read every node's name, attributes and extents, the way an assistive tool would.

    Best effort: a browser started without --force-renderer-accessibility has been seen to
    switch on its web tree after such a pass. The flag is the reliable fix.
    """
    for app in browser_apps():
        for window in windows(app):
            for node, _ in window.walk(60):
                node.name, node.attributes, node.bounds
