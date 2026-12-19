from datetime import datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import Connection

from kompany import access, catalog, org
from kompany.access import SESSION_LIFETIME
from kompany.api import models
from kompany.api.deps import COOKIE_PATH, SESSION_COOKIE, Authenticated, authenticated, current_time, owner, transaction
from kompany.api.models import AccountOut, ErrorResponse, LoginRequest, SessionOut, SetupRequest, SetupState
from kompany.catalog.manifest import EXTENSION_NAME, VERSION
from kompany.org import deployments

router = APIRouter(prefix="/api/v1")

ERRORS = {"model": ErrorResponse}
OWNER_ERRORS = {401: ERRORS, 403: ERRORS}

DEFAULT_PAGE = 50
MAX_PAGE = 100
# `<extension>/<version>`: neither part holds a `/`, so the first one splits.
EXTENSION_CURSOR = rf"^{EXTENSION_NAME.pattern}/{VERSION.pattern}$"


def _account_out(account: access.Account) -> AccountOut:
    return AccountOut(id=account.id, name=account.name, email=account.email, role=account.role)


@router.get("/setup", response_model=SetupState)
def get_setup(connection: Connection = Depends(transaction)) -> SetupState:
    return SetupState(owner_exists=access.owner_exists(connection))


@router.post(
    "/setup",
    status_code=201,
    response_model=AccountOut,
    responses={403: ERRORS, 409: ERRORS, 422: ERRORS},
)
def create_owner(body: SetupRequest, connection: Connection = Depends(transaction)) -> AccountOut:
    return _account_out(access.create_owner(connection, body.code, body.name, body.email, body.password))


@router.post(
    "/sessions",
    status_code=201,
    response_model=SessionOut,
    response_model_exclude_none=True,
    responses={401: ERRORS, 422: ERRORS, 429: ERRORS},
)
def log_in(
    body: LoginRequest,
    request: Request,
    response: Response,
    now: datetime = Depends(current_time),
) -> SessionOut:
    # Its own transaction, committed even when the login is refused: the failure it records must stay.
    with request.app.state.engine.begin() as connection:
        login = access.log_in(connection, body.email, body.password, now)
    if isinstance(login, access.Refused):
        raise login.error
    if body.transport == "cookie":
        response.set_cookie(
            SESSION_COOKIE,
            login.token,
            max_age=int(SESSION_LIFETIME.total_seconds()),
            path=COOKIE_PATH,
            secure=True,
            httponly=True,
            samesite="strict",
        )
        return SessionOut(account=_account_out(login.account), expires_at=login.expires_at)
    return SessionOut(account=_account_out(login.account), expires_at=login.expires_at, token=login.token)


@router.get("/me", response_model=AccountOut, responses={401: ERRORS})
def get_me(caller: Authenticated = Depends(authenticated)) -> AccountOut:
    return _account_out(caller.account)


@router.delete("/sessions/current", status_code=204, responses={401: ERRORS})
def log_out(
    response: Response,
    caller: Authenticated = Depends(authenticated),
    connection: Connection = Depends(transaction),
) -> None:
    access.log_out(connection, caller.token)
    if caller.via_cookie:
        response.delete_cookie(SESSION_COOKIE, path=COOKIE_PATH, secure=True, httponly=True, samesite="strict")


@router.delete("/sessions", status_code=204, responses={401: ERRORS})
def log_out_everywhere(
    caller: Authenticated = Depends(authenticated), connection: Connection = Depends(transaction)
) -> None:
    access.log_out_everywhere(connection, caller.account.id)


def _registered_extension(found: catalog.ExtensionVersion) -> models.RegisteredExtension:
    document = catalog.canonical_manifest(found.extension, found.version, found.manifest_schema, found.runtime, found.tools)
    return models.RegisteredExtension(
        manifest=catalog.ExtensionManifest.model_validate(document),
        content_hash=found.content_hash,
        registered_at=found.registered_at,
    )


@router.post(
    "/extensions",
    status_code=201,
    response_model=models.RegisteredExtension,
    responses={200: {"model": models.RegisteredExtension}, **OWNER_ERRORS, 409: ERRORS, 413: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def register_extension(
    body: catalog.ExtensionManifest,
    request: Request,
    response: Response,
    connection: Connection = Depends(transaction),
    now: datetime = Depends(current_time),
) -> models.RegisteredExtension:
    """201 when the version is new, 200 when the same manifest was already registered."""
    registered = catalog.register_version(connection, body, request.app.state.extensions, now)
    if not registered.created:
        response.status_code = 200
    return _registered_extension(registered.version)


@router.get(
    "/extensions",
    response_model=models.ExtensionPage,
    responses={**OWNER_ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def list_extensions(
    after: str | None = Query(None, pattern=EXTENSION_CURSOR),
    limit: int = Query(DEFAULT_PAGE, ge=1, le=MAX_PAGE),
    connection: Connection = Depends(transaction),
) -> models.ExtensionPage:
    found = catalog.list_versions(connection, None if after is None else tuple(after.split("/")), limit + 1)
    page = found[:limit]
    return models.ExtensionPage(
        items=[
            models.ExtensionVersionSummary(
                name=item.extension, version=item.version, content_hash=item.content_hash, registered_at=item.registered_at
            )
            for item in page
        ],
        next=f"{page[-1].extension}/{page[-1].version}" if len(found) > limit else None,
    )


@router.get(
    "/extensions/{extension}/versions/{version}",
    response_model=models.RegisteredExtension,
    responses={**OWNER_ERRORS, 404: ERRORS},
    dependencies=[Depends(owner)],
)
def get_extension_version(
    extension: str, version: str, connection: Connection = Depends(transaction)
) -> models.RegisteredExtension:
    return _registered_extension(catalog.get_version(connection, extension, version))


def _organization(found: org.Organization) -> models.Organization:
    return models.Organization(
        id=found.id, name=found.name, created_at=found.created_at, statute_version=found.statute_version
    )


def _statute_version(approval: org.Approval) -> dict[str, Any]:
    """A dict, for the response model to read: the snapshot is the stored document, validated as the contract says."""
    return {
        "version": approval.version,
        "proposal_number": approval.proposal_number,
        "document_hash": approval.document_hash,
        "reason": approval.reason,
        "approved_by": approval.approved_by,
        "approved_at": approval.approved_at,
        "document": approval.document,
    }


@router.post(
    "/organizations",
    status_code=201,
    response_model=models.Organization,
    responses={**OWNER_ERRORS, 413: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def create_organization(
    body: models.CreateOrganizationRequest,
    connection: Connection = Depends(transaction),
    now: datetime = Depends(current_time),
) -> models.Organization:
    return _organization(org.get_organization(connection, org.create_organization(connection, body.name, now)))


@router.get(
    "/organizations",
    response_model=models.OrganizationPage,
    responses={**OWNER_ERRORS, 404: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def list_organizations(
    after: UUID | None = None,
    limit: int = Query(DEFAULT_PAGE, ge=1, le=MAX_PAGE),
    connection: Connection = Depends(transaction),
) -> models.OrganizationPage:
    # One more than asked tells whether another page follows.
    found = org.list_organizations(connection, after, limit + 1)
    page = found[:limit]
    return models.OrganizationPage(
        items=[_organization(item) for item in page], next=page[-1].id if len(found) > limit else None
    )


@router.get(
    "/organizations/{organization_id}",
    response_model=models.Organization,
    responses={**OWNER_ERRORS, 404: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def get_organization(organization_id: UUID, connection: Connection = Depends(transaction)) -> models.Organization:
    return _organization(org.get_organization(connection, organization_id))


@router.get(
    "/organizations/{organization_id}/statute",
    response_model=models.StatuteVersion,
    responses={**OWNER_ERRORS, 404: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def get_statute(organization_id: UUID, connection: Connection = Depends(transaction)) -> dict[str, Any]:
    return _statute_version(org.statute_in_force(connection, organization_id))


@router.post(
    "/organizations/{organization_id}/statute/changes",
    response_model=models.Changes,
    responses={**OWNER_ERRORS, 404: ERRORS, 413: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def get_statute_changes(
    organization_id: UUID, body: models.ChangesRequest, connection: Connection = Depends(transaction)
) -> models.Changes:
    preview = org.preview(connection, organization_id, body.document)
    return models.Changes(
        base_version=preview.base_version,
        changes=[models.Change(**vars(change)) for change in preview.changes],
        extensions=[
            models.ExtensionChange(
                name=found.extension,
                version=found.version,
                origins=[models.ExtensionOrigin(**vars(origin)) for origin in found.origins],
                tools=[models.ExtensionToolEffect(**vars(tool)) for tool in found.tools],
            )
            for found in preview.extensions
        ],
    )


@router.put(
    "/organizations/{organization_id}/statute",
    response_model=models.StatuteVersion,
    responses={**OWNER_ERRORS, 404: ERRORS, 409: ERRORS, 413: ERRORS, 422: ERRORS, 500: ERRORS},
)
def save_statute(
    organization_id: UUID,
    body: models.SaveStatuteRequest,
    account: access.Account = Depends(owner),
    connection: Connection = Depends(transaction),
    now: datetime = Depends(current_time),
) -> dict[str, Any]:
    return _statute_version(
        org.save_statute(connection, organization_id, body.document, body.base_version, account.id, body.reason, now)
    )


@router.post(
    "/organizations/{organization_id}/statute/reapply",
    response_model=models.StatuteVersion,
    responses={**OWNER_ERRORS, 404: ERRORS, 409: ERRORS, 422: ERRORS, 500: ERRORS},
)
def reapply_statute(
    organization_id: UUID,
    body: models.ReapplyStatuteRequest,
    account: access.Account = Depends(owner),
    connection: Connection = Depends(transaction),
    now: datetime = Depends(current_time),
) -> dict[str, Any]:
    return _statute_version(
        org.reapply_statute(connection, organization_id, body.base_version, account.id, body.reason, now)
    )


@router.get(
    "/organizations/{organization_id}/statute/versions",
    response_model=models.VersionPage,
    responses={**OWNER_ERRORS, 404: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def list_statute_versions(
    organization_id: UUID,
    before: int | None = Query(None, ge=1),
    limit: int = Query(DEFAULT_PAGE, ge=1, le=MAX_PAGE),
    connection: Connection = Depends(transaction),
) -> models.VersionPage:
    found = org.approved_versions(connection, organization_id, before, limit + 1)
    page = found[:limit]
    return models.VersionPage(
        items=[models.VersionSummary(**vars(item)) for item in page],
        next=page[-1].version if len(found) > limit else None,
    )


@router.get(
    "/organizations/{organization_id}/statute/versions/{version}",
    response_model=models.StatuteVersion,
    responses={**OWNER_ERRORS, 404: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def get_statute_version(
    organization_id: UUID, version: int, connection: Connection = Depends(transaction)
) -> dict[str, Any]:
    return _statute_version(org.approved_version(connection, organization_id, version))


def _deployment(connection: Connection, found: org.Deployment) -> models.Deployment:
    revisions = org.recorded_revisions(connection, found.organization_id, found.version)
    return models.Deployment(
        **{name: getattr(found, name) for name in org.Deployment.__dataclass_fields__ if name != "organization_id"},
        agents=[models.DeploymentAgent(**vars(revision)) for revision in revisions],
    )


@router.get(
    "/organizations/{organization_id}/statute/deployment",
    response_model=models.DeploymentOverview,
    responses={**OWNER_ERRORS, 404: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def get_statute_deployment(
    organization_id: UUID, connection: Connection = Depends(transaction)
) -> models.DeploymentOverview:
    overview = org.deployment_overview(connection, organization_id)
    shown = {
        found.version: _deployment(connection, found) for found in (overview.latest, overview.in_force) if found
    }
    return models.DeploymentOverview(
        latest=overview.latest and shown[overview.latest.version],
        in_force=overview.in_force and shown[overview.in_force.version],
    )


@router.get(
    "/organizations/{organization_id}/statute/versions/{version}/deployment",
    response_model=models.Deployment,
    responses={**OWNER_ERRORS, 404: ERRORS, 422: ERRORS},
    dependencies=[Depends(owner)],
)
def get_version_deployment(
    organization_id: UUID, version: int, connection: Connection = Depends(transaction)
) -> models.Deployment:
    return _deployment(connection, org.deployment(connection, organization_id, version))


@router.post(
    "/organizations/{organization_id}/statute/versions/{version}/deployment/retry",
    response_model=models.Deployment,
    responses={**OWNER_ERRORS, 404: ERRORS, 409: ERRORS, 422: ERRORS},
)
def retry_version_deployment(
    organization_id: UUID,
    version: int,
    account: access.Account = Depends(owner),
    connection: Connection = Depends(transaction),
    now: datetime = Depends(current_time),
) -> models.Deployment:
    return _deployment(connection, deployments.retry(connection, organization_id, version, account.id, now))
