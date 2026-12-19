from collections.abc import Awaitable, Callable
from importlib.metadata import version
from typing import Any

from fastapi import FastAPI, Request, Response
from sqlalchemy import Engine

from kompany.api.body_limit import LimitRequestBody
from kompany.api.errors import HOST_NOT_ALLOWED, error_response, install_error_handlers
from kompany.api.routes import router
from kompany.config import ApiSettings, ExtensionSettings


def _application(allowed_hosts: tuple[str, ...], engine: Engine | None, extensions: ExtensionSettings | None) -> FastAPI:
    # No docs or schema routes: the published contract is the openapi.json file.
    app = FastAPI(title="Kompany", version=version("kompany"), docs_url=None, redoc_url=None, openapi_url=None)
    app.state.engine = engine
    app.state.extensions = extensions
    install_error_handlers(app)
    app.include_router(router)
    app.add_middleware(LimitRequestBody)

    @app.middleware("http")
    async def only_allowed_hosts(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        # The proxy decides which names reach the core; any other Host is refused before routing.
        if request.headers.get("host", "").lower() not in allowed_hosts:
            return error_response(400, HOST_NOT_ALLOWED, "the Host header is not allowed")
        return await call_next(request)

    return app


def create_app(settings: ApiSettings, engine: Engine) -> FastAPI:
    return _application(settings.allowed_hosts, engine, settings.extensions)


def openapi_schema() -> dict[str, Any]:
    """The schema depends on neither the settings nor the database, so it is generated without them."""
    return _application((), None, None).openapi()
