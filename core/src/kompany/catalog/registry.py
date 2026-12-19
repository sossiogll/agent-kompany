from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import Connection, insert, select, tuple_
from sqlalchemy.dialects.postgresql import insert as pg_insert

from kompany import ledger
from kompany.catalog.errors import CatalogError, ErrorCode
from kompany.catalog.manifest import SCHEMA, ExtensionManifest
from kompany.catalog.types import (
    ExtensionVersion,
    ExtensionVersionSummary,
    Origin,
    Registered,
    Tool,
    ToolEffect,
    VersionOverview,
)
from kompany.catalog.validation import validate_manifest
from kompany.config import ExtensionSettings
from kompany.storage.tables import catalog_tool, catalog_tool_parameter, extension_version

REGISTERED_KIND = "catalog.version_registered"


def register_version(
    connection: Connection, manifest: ExtensionManifest, settings: ExtensionSettings, now: datetime
) -> Registered:
    """Add a version to the catalog, or recognize it: the same manifest again is not an error, another one is."""
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    validated = validate_manifest(manifest, settings)
    extension, version, digest = validated.name, validated.version, validated.content_hash

    # The primary key decides concurrent registrations: the losers wait for the winner and then find its row.
    inserted = connection.execute(
        pg_insert(extension_version)
        .values(
            extension=extension,
            version=version,
            content_hash=digest,
            registered_at=now,
            manifest_schema=SCHEMA,
            runtime=validated.runtime,
        )
        .on_conflict_do_nothing(index_elements=["extension", "version"])
        .returning(extension_version.c.extension)
    ).first()
    if inserted is None:
        stored = get_version(connection, extension, version)
        if stored.content_hash != digest:
            raise CatalogError(ErrorCode.VERSION_CONFLICT, f"{extension} {version} is already registered with other content")
        return Registered(stored, created=False)

    connection.execute(
        insert(catalog_tool),
        [
            {
                "extension": extension,
                "version": version,
                "name": tool.name,
                "description": tool.description,
                "input_schema": tool.input_schema,
                "effect": tool.effect,
                "audience": tool.audience,
            }
            for tool in validated.tools
        ],
    )
    parameters = [
        {"extension": extension, "version": version, "tool": tool.name, "name": parameter}
        for tool in validated.tools
        for parameter in tool.parameters
    ]
    if parameters:
        connection.execute(insert(catalog_tool_parameter), parameters)
    ledger.append(connection, REGISTERED_KIND, {"extension": extension, "version": version, "content_hash": digest})
    return Registered(ExtensionVersion(extension, version, digest, now, SCHEMA, validated.runtime, validated.tools), created=True)


def get_version(connection: Connection, extension: str, version: str) -> ExtensionVersion:
    rows = connection.execute(
        select(
            extension_version.c.content_hash,
            extension_version.c.registered_at,
            extension_version.c.manifest_schema,
            extension_version.c.runtime,
            catalog_tool.c.name,
            catalog_tool.c.description,
            catalog_tool.c.input_schema,
            catalog_tool.c.effect,
            catalog_tool.c.audience,
        )
        .select_from(
            extension_version.outerjoin(
                catalog_tool,
                (catalog_tool.c.extension == extension_version.c.extension)
                & (catalog_tool.c.version == extension_version.c.version),
            )
        )
        .where(extension_version.c.extension == extension, extension_version.c.version == version)
    ).all()
    if not rows:
        raise CatalogError(ErrorCode.UNKNOWN_VERSION, f"{extension} {version} is not registered")
    parameters: dict[str, list[str]] = {}
    for tool, name in connection.execute(
        select(catalog_tool_parameter.c.tool, catalog_tool_parameter.c.name).where(
            catalog_tool_parameter.c.extension == extension, catalog_tool_parameter.c.version == version
        )
    ):
        parameters.setdefault(tool, []).append(name)
    # Sorted here, not by the database, whose collation is not the order the content hash uses.
    tools = tuple(
        Tool(
            row.name,
            row.description,
            row.input_schema,
            tuple(sorted(parameters.get(row.name, ()))),
            row.effect,
            row.audience,
        )
        for row in sorted((row for row in rows if row.name is not None), key=lambda row: row.name)
    )
    first = rows[0]
    return ExtensionVersion(extension, version, first.content_hash, first.registered_at, first.manifest_schema, first.runtime, tools)


def list_versions(
    connection: Connection, after: tuple[str, str] | None, limit: int
) -> list[ExtensionVersionSummary]:
    """The versions after `(extension, version)`, `limit` of them, in the byte order of the names.

    The `C` collation makes the order the same whatever the collation of the database, so a page ends where the next
    begins.
    """
    extension = extension_version.c.extension.collate("C")
    version = extension_version.c.version.collate("C")
    query = (
        select(
            extension_version.c.extension,
            extension_version.c.version,
            extension_version.c.content_hash,
            extension_version.c.registered_at,
        )
        .order_by(extension, version)
        .limit(limit)
    )
    if after is not None:
        query = query.where(tuple_(extension, version) > tuple_(*after))
    return [ExtensionVersionSummary(*row) for row in connection.execute(query)]


def overviews(connection: Connection, versions: Sequence[tuple[str, str]]) -> dict[tuple[str, str], VersionOverview]:
    """The origins, credentials and tools of each version, from one query per table."""
    if not versions:
        return {}
    wanted = tuple_(extension_version.c.extension, extension_version.c.version).in_(list(versions))
    runtimes = {
        (row.extension, row.version): row.runtime
        for row in connection.execute(
            select(extension_version.c.extension, extension_version.c.version, extension_version.c.runtime).where(wanted)
        )
    }
    effects: dict[tuple[str, str], list[ToolEffect]] = {key: [] for key in runtimes}
    for row in connection.execute(
        select(catalog_tool.c.extension, catalog_tool.c.version, catalog_tool.c.name, catalog_tool.c.effect).where(
            tuple_(catalog_tool.c.extension, catalog_tool.c.version).in_(list(versions))
        )
    ):
        effects[(row.extension, row.version)].append(ToolEffect(row.name, row.effect))
    return {
        key: VersionOverview(
            key[0],
            key[1],
            tuple(
                sorted(
                    (
                        Origin(egress["origin"], egress["credential"] and egress["credential"]["name"])
                        for egress in runtime["egress"]
                    ),
                    key=lambda origin: origin.origin,
                )
            ),
            tuple(sorted(effects[key], key=lambda tool: tool.name)),
        )
        for key, runtime in runtimes.items()
    }
