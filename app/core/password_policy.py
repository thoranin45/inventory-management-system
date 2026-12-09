"""Rules for a password that a person chooses (go-live G2).

They apply wherever a password is set: changing your own password, an admin
creating a user or resetting a password, and ``scripts/set_password.py``.
They are never applied at sign-in, so a password set before these rules
keeps working until its owner changes it.
"""

MIN_PASSWORD_CHARS = 10

# bcrypt only reads the first 72 bytes. A longer password would be cut
# silently, so it is refused instead.
MAX_PASSWORD_BYTES = 72


def password_problem(password: str | None, username: str | None = None) -> str | None:
    """Return why ``password`` can't be used, or ``None`` when it can.

    The messages are stable API text: the frontend maps them to TH/EN copy.
    """
    if not password or not password.strip():
        return "Password must not be blank"
    if len(password) < MIN_PASSWORD_CHARS:
        return f"Password must be at least {MIN_PASSWORD_CHARS} characters"
    if len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        return f"Password must not exceed {MAX_PASSWORD_BYTES} UTF-8 bytes"
    if username and password.strip().casefold() == username.strip().casefold():
        return "Password must not be the same as the username"
    return None
