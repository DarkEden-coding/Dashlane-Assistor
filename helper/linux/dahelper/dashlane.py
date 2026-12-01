"""Drives Dashlane's in-page UI through AT-SPI: opens its account dropdown from a login field,
picks the learned account, and confirms its "Log in with Dashlane" passkey dialog.
Mirrors helper/macos/Sources/DashlaneAssistorHelper/Dashlane.swift.
"""
import time
from urllib.parse import urlparse

from .a11y import Role, accessibility_enabled
from . import browser
from .pointer import ClickResult, Pointer

POLL_SECONDS = 0.1
BUTTON_ROLES = (Role.PUSH_BUTTON, Role.TOGGLE_BUTTON)
ICON_ROLES = (Role.PANEL, Role.SECTION, Role.GROUPING, Role.IMAGE, Role.UNKNOWN, Role.FILLER)
ACCOUNT_ROLES = (Role.PUSH_BUTTON, Role.RADIO_BUTTON, Role.TABLE_CELL, Role.LIST_ITEM, Role.TABLE_ROW, Role.SECTION, Role.PANEL)
CONFIRM_PREFIXES = ("confirm", "continue")
DIALOG_BUTTON_PREFIXES = CONFIRM_PREFIXES + ("cancel", "close")

pointer = Pointer()


def response(ok, result):
    return {"ok": ok, "result": result, "trusted": trusted()}


def trusted():
    """Accessibility is on and the browser exposes page content (Brave started with it enabled)."""
    if not accessibility_enabled():
        return False
    if not browser.browser_apps() or browser.any_web_content():
        return True
    browser.request_web_content()
    return browser.any_web_content()


def host_of(url):
    return (urlparse(url).hostname or "").lower()


# Account matching ------------------------------------------------------------

def login_from_label(label):
    """Dashlane labels accounts "login: domain" in the dropdown and "login" in the passkey dialog."""
    label = label.strip()
    return label.split(": ", 1)[0] if ": " in label else label


def matches(login, username):
    """Exact match (case-insensitive), or the local part of an email against a bare login."""
    a, b = login.lower(), username.lower()
    if a == b:
        return True
    if ("@" in a) == ("@" in b):
        return False
    email, bare = (a, b) if "@" in a else (b, a)
    return email.split("@", 1)[0] == bare


# Tree queries ------------------------------------------------------------------

def is_dashlane_document(node):
    return node.role == Role.DOCUMENT_WEB and "dashlane" in (node.name + " " + node.doc_title).lower()


def dashlane_documents(root):
    return [doc for doc in browser.documents(root) if is_dashlane_document(doc)]


def active_page(origin):
    """(app, window, page) when the active browser window shows the requesting origin's host."""
    found = browser.active_window()
    wanted = host_of(origin)
    if not found or not wanted:
        return None
    app, window = found
    for doc in browser.documents(window):
        if not is_dashlane_document(doc) and host_of(doc.url) == wanted:
            return app, window, doc
    return None


def account_button(root, username):
    """The single account button in an open Dashlane dropdown that matches username."""
    buttons = [
        button
        for doc in dashlane_documents(root)
        for button in doc.find_all(lambda n: n.role in BUTTON_ROLES and ": " in n.name)
        if matches(login_from_label(button.name), username)
    ]
    return buttons[0] if len(buttons) == 1 else None


def find_field(page, field_id):
    if field_id:
        by_id = page.first(lambda n: n.role in (Role.ENTRY, Role.PASSWORD_TEXT) and n.dom_id == field_id)
        if by_id:
            return by_id
    return page.first(lambda n: n.role == Role.PASSWORD_TEXT)


def field_icon(field, page):
    """Dashlane's in-field icon: a small, unnamed, childless square in the field's row, right of its middle."""
    field_box = field.bounds
    if not field_box:
        return None
    row = field_box.inset(-40, -6)

    def is_icon(node):
        box = node.bounds
        if node.role not in ICON_ROLES or node.name or not box or node.children:
            return False
        return (10 <= box.width <= 28 and abs(box.width - box.height) <= 2
                and row.contains(box.mid_x, box.mid_y) and box.mid_x > field_box.mid_x)

    icons = page.find_all(is_icon)
    return max(icons, key=lambda n: n.bounds.mid_x) if icons else None


def wait_for(timeout_ms, check):
    deadline = time.monotonic() + timeout_ms / 1000
    while True:
        found = check()
        if found is not None or time.monotonic() >= deadline:
            return found
        time.sleep(POLL_SECONDS)


# Actions -------------------------------------------------------------------------

def fill(request):
    """Open Dashlane's dropdown on the password field and pick the learned account."""
    if not accessibility_enabled():
        return response(False, "not-trusted")
    origin, username = request.get("origin"), request.get("username")
    if not origin or not username:
        return response(False, "bad-request")
    found = active_page(origin)
    if not found:
        return response(False, "page-not-in-front")
    app, window, page = found

    button = account_button(window, username)
    if button:
        return response(button.press(), "picked-account")
    field = find_field(page, request.get("fieldId"))
    if not field:
        return response(False, "no-field")

    icon = field_icon(field, page)
    opened = False
    if icon:
        # The icon may expose a click action; otherwise click it for real where the display server allows.
        opened = icon.press()
        if not opened and icon.bounds and window.bounds:
            box = icon.bounds
            clicked = pointer.click((box.mid_x, box.mid_y), window.bounds, app.pid)
            if clicked == ClickResult.COVERED:
                return response(False, "icon-covered")
            opened = clicked == ClickResult.CLICKED
    if not opened:
        field.focus()  # Dashlane often opens its dropdown on focus

    button = wait_for(request.get("timeoutMs") or 2000, lambda: account_button(window, username))
    if not button:
        return response(False, "account-not-listed" if dashlane_documents(window) else "no-dropdown")
    return response(button.press(), "picked-account")


def passkey_dialog(app):
    """(document, confirm button) of a Dashlane "Log in with Dashlane" dialog in any window of app."""
    for window in browser.windows(app):
        for doc in dashlane_documents(window):
            confirm = doc.find_all(lambda n: n.role in BUTTON_ROLES and n.name.lower().startswith(CONFIRM_PREFIXES))
            if len(confirm) == 1:
                return doc, confirm[0]
    return None


def passkey_accounts(doc):
    """Account choices in the dialog as (node, login): selectable nodes whose text or name is a login.

    A list item wrapping an account button counts once, as the innermost node.
    """
    candidates = []
    for node in doc.find_all(lambda n: n.role in ACCOUNT_ROLES):
        runs = node.text_runs()
        label = node.name or " ".join(runs)
        if not label or label.lower().startswith(DIALOG_BUTTON_PREFIXES):
            continue
        if node.role in (Role.SECTION, Role.PANEL) and not node.can_press():
            continue
        candidates.append((node, login_from_label(runs[0] if runs else label)))
    nodes = {node for node, _ in candidates}
    return [
        (node, login) for node, login in candidates
        if not any(other in nodes for other, _ in node.walk() if other != node)
    ]


def confirm_passkey(request):
    """Wait for the passkey dialog, check it is for this site and offers the recorded account, and press Continue."""
    if not accessibility_enabled():
        return response(False, "not-trusted")
    found = browser.active_window()
    if not found:
        return response(False, "page-not-in-front")
    app = found[0]
    dialog = wait_for(request.get("timeoutMs") or 6000, lambda: passkey_dialog(app))
    if not dialog:
        return response(False, "no-dialog")
    doc, confirm = dialog

    text = [run for run in doc.all_text() if run]
    domains = [t.lower() for t in text if "." in t and " " not in t]
    host = host_of(request.get("origin") or "")
    if host and not any(host == d or host.endswith("." + d) for d in domains):
        return response(False, "dialog-for-other-site")

    username = request.get("username")
    accounts = passkey_accounts(doc)
    if not username:
        # Without a recorded account, only confirm when the dialog offers a single account.
        if len(accounts) > 1:
            return response(False, "account-not-listed")
    else:
        listed = any(matches(t, username) for t in text)
        if len(accounts) > 1:
            matching = [node for node, login in accounts if listed and matches(login, username)]
            if len(matching) != 1:
                return response(False, "account-not-listed")
            matching[0].press()
            time.sleep(0.2)
        elif not listed:
            return response(False, "account-not-listed")
    return response(confirm.press(), "confirmed-passkey")


def handle(request):
    action = request.get("action")
    if action == "ping":
        return response(True, "pong")
    if action == "fill":
        return fill(request)
    if action == "confirmPasskey":
        return confirm_passkey(request)
    return response(False, "unknown-action")
