"""What running a pinned extension takes, shared by the process that checks it and the one that calls its tools."""
from kompany.extensions.bridge import Answer, BridgeError, ask, definition, request
from kompany.extensions.templates import EXTENSION_ANNOTATION, VERSION_ANNOTATION, desired_templates

__all__ = [
    "EXTENSION_ANNOTATION",
    "VERSION_ANNOTATION",
    "Answer",
    "BridgeError",
    "ask",
    "definition",
    "desired_templates",
    "request",
]
