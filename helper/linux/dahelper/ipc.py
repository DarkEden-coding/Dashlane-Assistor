"""The agent's Unix socket, the native-messaging relay, and the request log.

One JSON object per line in each direction on the socket. The socket lives in
$XDG_RUNTIME_DIR/dashlane-assistor (0700) and is only accessible to this user (0600).
"""
import datetime
import json
import os
import socket
import struct
import sys

AGENT_NOT_RUNNING = {"ok": False, "result": "agent-not-running", "trusted": False}
MAX_MESSAGE = 1_000_000


def runtime_dir():
    base = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"
    return os.path.join(base, "dashlane-assistor")


def socket_path():
    return os.path.join(runtime_dir(), "helper.sock")


def log_path():
    state = os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state")
    return os.path.join(state, "dashlane-assistor", "helper.log")


def log(message):
    """Append a line to the request log. Requests carry the username, never a password."""
    path = log_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    stamp = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(f"{stamp} {message}\n")


def _read_line(conn):
    data = bytearray()
    while len(data) < MAX_MESSAGE:
        chunk = conn.recv(4096)
        if not chunk:
            break
        data.extend(chunk)
        if b"\n" in chunk:
            break
    return bytes(data).split(b"\n", 1)[0]


def serve(handler):
    """Serve forever, one request at a time. handler maps request bytes to response bytes."""
    directory = runtime_dir()
    os.makedirs(directory, mode=0o700, exist_ok=True)
    os.chmod(directory, 0o700)
    path = socket_path()
    if os.path.exists(path):
        os.unlink(path)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    old_umask = os.umask(0o177)
    try:
        server.bind(path)
    finally:
        os.umask(old_umask)
    os.chmod(path, 0o600)
    server.listen(8)
    while True:
        conn, _ = server.accept()
        with conn:
            conn.settimeout(5)
            try:
                request = _read_line(conn)
            except OSError:
                continue
            conn.settimeout(None)
            conn.sendall(handler(request) + b"\n")


def send(request, timeout=30):
    """Send one request to the agent. None when the agent isn't running."""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            conn.settimeout(timeout)
            conn.connect(socket_path())
            conn.sendall(request.rstrip(b"\n") + b"\n")
            return _read_line(conn)
    except OSError:
        return None


def native_host():
    """Chrome native messaging: 4-byte native-endian length, then UTF-8 JSON, on stdin/stdout."""
    stdin, stdout = sys.stdin.buffer, sys.stdout.buffer
    header = stdin.read(4)
    if len(header) != 4:
        return
    (length,) = struct.unpack("=I", header)
    if length > MAX_MESSAGE:
        return
    message = stdin.read(length)
    reply = send(message) or json.dumps(AGENT_NOT_RUNNING).encode()
    stdout.write(struct.pack("=I", len(reply)) + reply)
    stdout.flush()
