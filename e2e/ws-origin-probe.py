#!/usr/bin/env python3
"""WebSocket upgrade against code-server with a browser Origin: the header contract.

  e2e/ws-origin-probe.py <host:port>     (code-server directly, no proxy)

code-server checks the Origin of a WebSocket upgrade against the Host it sees,
and since 4.146.0 `addForwardedPort` appends X-Forwarded-Port to that Host. Behind
TLS termination the reverse proxy therefore has to send X-Forwarded-Port: 443
(Traefik at site A, creator PR #677). Incident 2026-12-05: port 80 -> 403 -> the
IDE showed "WebSocket close 1006". This probe pins the contract:

  X-Forwarded-Port: 443 + Origin https://example.test  -> 101
  X-Forwarded-Port: 80  + Origin https://example.test  -> 403   (the counter-probe)

If a future code-server changes either answer, this goes red before a rollout.
Exit 0 = contract holds, 1 = contract broken, 2 = no answer at all.
"""
import base64
import os
import socket
import sys

HOST = "example.test"
ORIGIN = "https://" + HOST


def status(addr, forwarded_port):
    host, port = addr.rsplit(":", 1)
    key = base64.b64encode(os.urandom(16)).decode()
    lines = [
        "GET /?reconnectionToken=probe&reconnection=false&skipWebSocketFrames=true HTTP/1.1",
        "Host: " + HOST,
        "X-Forwarded-Host: " + HOST,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: " + key,
        "Origin: " + ORIGIN,
    ]
    if forwarded_port is not None:
        lines.insert(3, "X-Forwarded-Port: " + str(forwarded_port))
    with socket.create_connection((host, int(port)), timeout=10) as s:
        s.sendall(("\r\n".join(lines) + "\r\n\r\n").encode())
        first = s.recv(512).split(b"\r\n", 1)[0].decode("latin-1")
    parts = first.split(" ", 2)
    return int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else None


def main():
    if len(sys.argv) != 2 or ":" not in sys.argv[1]:
        print(__doc__.strip().splitlines()[0], file=sys.stderr)
        return 2
    addr = sys.argv[1]
    try:
        https = status(addr, 443)
        plain = status(addr, 80)
    except OSError as e:
        print("FAIL - no answer from %s: %s" % (addr, e))
        return 2
    ok = True
    for label, got, want in (
        ("X-Forwarded-Port 443 + https Origin", https, 101),
        ("X-Forwarded-Port 80  + https Origin (counter-probe)", plain, 403),
    ):
        good = got == want
        ok &= good
        print("%s - %s: HTTP %s (expected %s)" % ("ok" if good else "FAIL", label, got, want))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
