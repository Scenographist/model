"""No test reaches the network. An audit hook cannot be taken away again, so this holds for the whole run."""

import sys


def _offline(event: str, arguments: tuple[object, ...]) -> None:
    if event in ("socket.connect", "socket.getaddrinfo", "socket.bind", "urllib.Request"):
        # A Unix socket has a path for an address and never leaves the machine.
        if event in ("socket.connect", "socket.bind") and isinstance(arguments[1], str | bytes):
            return
        raise RuntimeError(f"a test asked for the network: {event}")


sys.addaudithook(_offline)
