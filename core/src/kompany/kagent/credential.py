"""The identity the core states to kagent when it uses a sandbox."""
import base64
import json
from datetime import datetime

ISSUER = "kompany"
SUBJECT = "core"


def core_token(now: datetime, lifetime_seconds: int) -> str:
    """An unsigned JWT that says the caller is the core, valid for `lifetime_seconds` from `now`.

    In `trusted-proxy` mode kagent reads the identity without verifying it, and kagent forwards the caller's credential
    to the sandbox, so a token that proves nothing gives nothing to whoever reads it (ADR 0005).
    """
    claims = {"iss": ISSUER, "sub": SUBJECT, "exp": int(now.timestamp()) + lifetime_seconds}
    # The signature is empty: the token ends with the dot that would precede it.
    return f"{_part({'alg': 'none', 'typ': 'JWT'})}.{_part(claims)}."


def _part(value: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(value, separators=(",", ":")).encode()).decode().rstrip("=")
