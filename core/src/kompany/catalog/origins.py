"""The one judgement of an origin an extension may reach.

The manifest names the origins it needs and the installation grants the ones of the cluster. The same function answers
when a manifest is registered, when a statute is applied and at every call, so the three cannot disagree.

Limit: a public name may resolve to an address inside the cluster. The core cannot know it from the name; the gateway
that opens the connection decides, and this function promises no more than what the text of the origin says.
"""
import re

from kompany.catalog.errors import CatalogError, ErrorCode
from kompany.config import DNS_LABEL, MAX_PORT, ExtensionSettings, internal_origin_service

MAX_HOST_LENGTH = 253
HTTPS = "https://"
DEFAULT_HTTPS_PORT = "443"
HOST = re.compile(rf"{DNS_LABEL.pattern}(\.{DNS_LABEL.pattern})+")
PORT = re.compile(r"[1-9][0-9]{0,4}")
# Names that look like the cluster or the machine itself; the exact form of a service is the only one accepted, so any
# other name that ends like this would be a second way to write one.
INTERNAL_SUFFIXES = (".svc", ".local", ".internal", ".localhost")


def check_origin(origin: str, settings: ExtensionSettings) -> None:
    """Raise `CatalogError` unless an extension may reach `origin`.

    `invalid_origin` is a form that is never acceptable; `origin_not_allowed` is a service of the cluster that the
    installation does not grant: it can change with the installation, so it is told apart.
    """
    service = internal_origin_service(origin)
    if service is not None:
        # Both are asked at every call: the installation may add a protected namespace or drop an origin after a manifest.
        if service.namespace in settings.protected_namespaces or origin not in settings.internal_origins:
            raise CatalogError(ErrorCode.ORIGIN_NOT_ALLOWED, f"the origin {origin!r} is not granted by the installation")
        return
    _check_public(origin)


def _check_public(origin: str) -> None:
    if not origin.startswith(HTTPS):
        raise _invalid(origin, "must start with https:// (clear text is only for services of the cluster)")
    host, separator, port = origin.removeprefix(HTTPS).partition(":")
    if len(host) > MAX_HOST_LENGTH or not HOST.fullmatch(host) or host.rsplit(".", 1)[1].isdigit():
        raise _invalid(origin, "must have a lowercase host name of at least two labels, and not an IP address")
    if host.endswith(INTERNAL_SUFFIXES):
        raise _invalid(origin, "must not look like a name of the cluster or of the machine")
    if separator and (not PORT.fullmatch(port) or int(port) > MAX_PORT or port == DEFAULT_HTTPS_PORT):
        raise _invalid(origin, f"must have a port between 1 and {MAX_PORT} without leading zeros, and not 443")


def _invalid(origin: str, rule: str) -> CatalogError:
    return CatalogError(
        ErrorCode.INVALID_ORIGIN, f"the origin {origin!r} {rule}; it is https://<host> or https://<host>:<port>, nothing more"
    )
