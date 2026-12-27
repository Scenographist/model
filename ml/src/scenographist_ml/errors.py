"""One refusal type, with a code that callers can act on."""


class Refusal(Exception):
    """Something was asked for that this package does not do. `code` is stable; the message is for people."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def need(condition: object, code: str, message: str) -> None:
    if not condition:
        raise Refusal(code, message)
