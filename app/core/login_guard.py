"""Per-account sign-in limit.

The rate limiter counts sign-ins per client IP, so password guessing spread
over many addresses gets past it. This guard counts the failures of one
username whatever address they come from: after
``ACCOUNT_LOGIN_MAX_FAILURES`` in ``ACCOUNT_LOGIN_WINDOW_SECONDS`` further
attempts are refused (429) until old failures leave the window.

A stranger must not be able to lock a real person out by failing on purpose,
so an address that signed in to that account in the last 30 days is not held
back by the account limit (the per-IP limit still applies to it).

Usernames that do not exist are counted the same way, so the answer never
tells whether an account exists. State is per process, like the rate
limiter's: V1 runs one API instance, and a restart starts from zero.
"""
import threading
from time import time as _now

from app.core.config import settings

_KNOWN_ADDRESS_SECONDS = 30 * 24 * 3600
_MAX_ENTRIES = 10_000

_lock = threading.Lock()
_failures: dict[str, list[float]] = {}
_known: dict[tuple[str, str], float] = {}


def reset_login_guard() -> None:
    """Test helper: forget every failure and known address."""
    with _lock:
        _failures.clear()
        _known.clear()


def _recent(username: str, now: float) -> list[float]:
    horizon = now - settings.account_login_window_seconds
    return [t for t in _failures.get(username, []) if t > horizon]


def _trim(entries: dict, last_used) -> None:
    """Bound the memory a flood of made-up usernames can take."""
    if len(entries) > _MAX_ENTRIES:
        oldest_first = sorted(entries, key=lambda key: last_used(entries[key]))
        for key in oldest_first[: len(entries) - _MAX_ENTRIES // 2]:
            del entries[key]


def seconds_until_allowed(username: str, client_ip: str) -> int:
    """0 when this address may try this username now, else seconds to wait."""
    now = _now()
    with _lock:
        known_since = _known.get((username, client_ip))
        if known_since is not None and now - known_since < _KNOWN_ADDRESS_SECONDS:
            return 0
        recent = _recent(username, now)
        limit = settings.account_login_max_failures
        if len(recent) < limit:
            return 0
        return max(1, int(recent[-limit] + settings.account_login_window_seconds - now) + 1)


def record_failure(username: str) -> bool:
    """Count one failure. True when this one makes the account reach its limit."""
    now = _now()
    with _lock:
        recent = _recent(username, now)
        recent.append(now)
        _failures[username] = recent
        _trim(_failures, lambda times: times[-1])
        return len(recent) == settings.account_login_max_failures


def record_success(username: str, client_ip: str) -> None:
    """Remember the address. Failures stay counted: they may be someone else's."""
    with _lock:
        _known[(username, client_ip)] = _now()
        _trim(_known, lambda seen: seen)
