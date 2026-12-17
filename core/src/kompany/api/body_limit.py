from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

from kompany.api.errors import REQUEST_TOO_LARGE, error_response

MAX_REQUEST_BYTES = 524288

Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]


class LimitRequestBody:
    """Refuse a body over `limit` bytes before the application reads any of it.

    A pure ASGI middleware, not `BaseHTTPMiddleware`, so that it sits between the server and the application's `receive`.
    The declared length is believed only to refuse early: what counts is what arrives, so a missing or false length
    does not get a larger body through. A body up to the limit is held in memory, which is what the limit bounds, and
    then handed to the application as it came.
    """

    def __init__(self, app: Callable[[Message, Receive, Send], Awaitable[None]], limit: int = MAX_REQUEST_BYTES) -> None:
        self.app = app
        self.limit = limit

    async def __call__(self, scope: Message, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        if self._declared(scope) > self.limit:
            await self._refuse(scope, receive, send)
            return
        messages, received = [], 0
        while True:
            message = await receive()
            messages.append(message)
            if message["type"] != "http.request":
                break
            received += len(message.get("body", b""))
            if received > self.limit:
                await self._refuse(scope, receive, send)
                return
            if not message.get("more_body", False):
                break
        pending = iter(messages)

        async def replay() -> Message:
            return next(pending, None) or await receive()

        await self.app(scope, replay, send)

    @staticmethod
    def _declared(scope: Message) -> int:
        for name, value in scope["headers"]:
            if name == b"content-length":
                try:
                    return int(value)
                except ValueError:
                    return 0
        return 0

    async def _refuse(self, scope: Message, receive: Receive, send: Send) -> None:
        response = error_response(413, REQUEST_TOO_LARGE, f"the request body must be at most {self.limit} bytes")
        await response(scope, receive, send)
