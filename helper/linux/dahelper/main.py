"""Command-line entry point.

Modes:
  agent                     long-running helper (systemd user service) serving the socket
  chrome-extension://<id>/  native-messaging host started by the browser; relays to the agent
  dump [depth]              print the active browser window's accessibility tree
  where                     print the active browser window and its document URLs
  send '<json>'             send one request to the agent, e.g. '{"action":"ping"}'
"""
import json
import sys

USAGE = "usage: dashlane-assistor-helper agent | dump [depth] | where | send '<json>'"


def handle_raw(data):
    from . import dashlane
    try:
        request = json.loads(data)
        if not isinstance(request, dict) or not isinstance(request.get("action"), str):
            raise ValueError
        reply = dashlane.handle(request)
    except ValueError:
        reply = {"ok": False, "result": "bad-request", "trusted": dashlane.trusted()}
    except Exception as error:  # keep serving; report what broke
        reply = {"ok": False, "result": f"error: {error}", "trusted": False}
    encoded = json.dumps(reply).encode()
    from .ipc import log
    log(f"{data.decode(errors='replace')} -> {encoded.decode()}")
    return encoded


def dump(max_depth):
    from . import browser
    found = browser.active_window()
    targets = [found[1]] if found else [w for app in browser.browser_apps() for w in browser.windows(app)]
    if not found:
        print("(no active browser window; dumping all browser windows)")
    for window in targets:
        for node, depth in window.walk(max_depth):
            line = "  " * depth + node.role_name
            if node.name:
                line += f' "{node.name[:80]}"'
            if node.role.value_nick == "document-web" and node.url:
                line += f" <{node.url}>"
            if node.dom_id:
                line += f" #{node.dom_id}"
            box = node.bounds
            if box:
                line += f" {box}"
            print(line)


def where():
    from . import browser
    from .a11y import accessibility_enabled
    print("accessibility enabled:", accessibility_enabled())
    print("browsers:", ", ".join(f"{app.name} (pid {app.pid})" for app in browser.browser_apps()) or "none")
    found = browser.active_window()
    if not found:
        print("active window: none (the browser is not in front)")
        return
    _, window = found
    print("active window:", window.name)
    for doc in browser.documents(window):
        print("  document:", doc.name or doc.doc_title, doc.url or "(no url)")


def main(argv):
    mode = argv[1] if len(argv) > 1 else ""
    if mode.startswith("chrome-extension://"):
        from .ipc import native_host
        native_host()
    elif mode == "agent":
        from .ipc import serve
        serve(handle_raw)
    elif mode == "dump":
        dump(int(argv[2]) if len(argv) > 2 else 60)
    elif mode == "where":
        where()
    elif mode == "send" and len(argv) > 2:
        from .ipc import send
        reply = send(argv[2].encode())
        print(reply.decode() if reply is not None else "agent not running")
    else:
        print(USAGE)
        return 2
    return 0
