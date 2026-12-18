from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import Connection, insert, select
from sqlalchemy.dialects.postgresql import insert as pg_insert

from kompany import ledger
from kompany.catalog.errors import CatalogError, ErrorCode
from kompany.catalog.names import validate_exposed_names
from kompany.catalog.types import ExtensionVersion, Registered, Tool, ToolDeclaration
from kompany.catalog.validation import content_hash, validate_extension, validate_tools, validate_version
from kompany.storage.tables import catalog_tool, catalog_tool_parameter, extension_version

REGISTERED_KIND = "catalog.version_registered"


def register_version(
    connection: Connection, extension: str, version: str, tools: Sequence[ToolDeclaration], now: datetime
) -> Registered:
    """Add a version to the catalog, or recognize it: the same content again is not an error, other content is."""
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    validate_extension(extension)
    validate_version(version)
    validated = validate_tools(tools)
    validate_exposed_names(extension, validated)
    digest = content_hash(validated)

    # The primary key decides concurrent registrations: the losers wait for the winner and then find its row.
    inserted = connection.execute(
        pg_insert(extension_version)
        .values(extension=extension, version=version, content_hash=digest, registered_at=now)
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
            }
            for tool in validated
        ],
    )
    parameters = [
        {"extension": extension, "version": version, "tool": tool.name, "name": parameter}
        for tool in validated
        for parameter in tool.parameters
    ]
    if parameters:
        connection.execute(insert(catalog_tool_parameter), parameters)
    ledger.append(connection, REGISTERED_KIND, {"extension": extension, "version": version, "content_hash": digest})
    return Registered(ExtensionVersion(extension, version, digest, now, validated), created=True)


def get_version(connection: Connection, extension: str, version: str) -> ExtensionVersion:
    rows = connection.execute(
        select(
            extension_version.c.content_hash,
            extension_version.c.registered_at,
            catalog_tool.c.name,
            catalog_tool.c.description,
            catalog_tool.c.input_schema,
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
        Tool(row.name, row.description, row.input_schema, tuple(sorted(parameters.get(row.name, ()))))
        for row in sorted((row for row in rows if row.name is not None), key=lambda row: row.name)
    )
    return ExtensionVersion(extension, version, rows[0].content_hash, rows[0].registered_at, tools)
