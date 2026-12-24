from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from support import NOW, approve_next, rich, rows

from kompany.org import ErrorCode, StatuteError, approve, create_organization, deployment

pytestmark = pytest.mark.db

LATER = NOW + timedelta(hours=1)


def states(engine, org) -> list[tuple]:
    return rows(
        engine,
        f"SELECT version, state, error_code, error_message FROM kompany.policy_deployment "
        f"WHERE organization_id = '{org}' ORDER BY version",
    )


def set_state(engine, org, version, state, error_code=None, in_force_at=None):
    with engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE kompany.policy_deployment SET state = :state, error_code = :code, in_force_at = :at "
                "WHERE organization_id = :org AND version = :version"
            ),
            {"state": state, "code": error_code, "at": in_force_at, "org": org, "version": version},
        )


def test_an_approval_opens_a_pending_deployment(engine, org, owner):
    version = approve_next(engine, org, owner)
    with engine.connect() as connection:
        assert deployment(connection, org, version) == deployment(connection, org, 1)
        found = deployment(connection, org, version)
    assert (found.organization_id, found.version, found.state, found.attempts) == (org, 1, "pending", 0)
    assert (found.error_code, found.error_message, found.in_force_at, found.updated_at) == (None, None, None, NOW)


def test_a_second_approval_supersedes_the_pending_one(engine, org, owner):
    approve_next(engine, org, owner)
    approve_next(engine, org, owner, rich(), LATER)
    assert states(engine, org) == [(1, "superseded", None, None), (2, "pending", None, None)]
    with engine.connect() as connection:
        assert deployment(connection, org, 1).updated_at == LATER


def test_an_applying_deployment_is_superseded_too(engine, org, owner):
    approve_next(engine, org, owner)
    set_state(engine, org, 1, "applying")
    approve_next(engine, org, owner, rich())
    assert [row[:2] for row in states(engine, org)] == [(1, "superseded"), (2, "pending")]


def test_a_rejected_deployment_is_superseded_and_keeps_its_error(engine, org, owner):
    approve_next(engine, org, owner)
    set_state(engine, org, 1, "rejected", "tools_not_found")
    approve_next(engine, org, owner, rich())
    assert states(engine, org) == [(1, "superseded", "tools_not_found", None), (2, "pending", None, None)]


def test_the_deployment_in_force_stays_until_replaced(engine, org, owner):
    approve_next(engine, org, owner)
    set_state(engine, org, 1, "in_force", in_force_at=NOW)
    approve_next(engine, org, owner, rich())
    assert [row[:2] for row in states(engine, org)] == [(1, "in_force"), (2, "pending")]


def test_the_deployments_of_other_organizations_are_left_alone(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        other = create_organization(connection, "Other", NOW)
    approve_next(engine, other, owner)
    approve_next(engine, org, owner, rich())
    assert states(engine, other) == [(1, "pending", None, None)]


def test_a_failed_approval_leaves_no_deployment(engine, org, owner):
    first = approve_next(engine, org, owner)
    with pytest.raises(StatuteError):
        with engine.begin() as connection:
            approve(connection, org, 99, owner, NOW)
    assert states(engine, org) == [(first, "pending", None, None)]


def test_an_unknown_version_has_no_deployment(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.connect() as connection:
        with pytest.raises(StatuteError) as version:
            deployment(connection, org, 2)
        with pytest.raises(StatuteError) as organization:
            deployment(connection, uuid4(), 1)
    assert (version.value.code, organization.value.code) == (ErrorCode.UNKNOWN_VERSION, ErrorCode.UNKNOWN_ORGANIZATION)


CHECK_VIOLATION = "23514"
UNIQUE_VIOLATION = "23505"

NO_COLUMNS = {"state": "pending", "error_code": None, "error_message": None, "attempts": 0, "in_force_at": None}


def update_first(engine, **columns) -> None:
    """Set the columns of the deployment of version 1; the ones not given are reset to a pending deployment."""
    with engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE kompany.policy_deployment SET state = :state, error_code = :error_code, "
                "error_message = :error_message, attempts = :attempts, in_force_at = :in_force_at WHERE version = 1"
            ),
            NO_COLUMNS | columns,
        )


def sqlstate(error) -> str:
    return error.value.orig.sqlstate


@pytest.mark.parametrize(
    "columns",
    [
        {"state": "unknown"},
        {"state": "rejected"},
        {"state": "pending", "error_code": "boom"},
        {"state": "in_force", "error_code": "boom", "in_force_at": NOW},
        {"state": "rejected", "error_code": "Bad_Code"},
        {"state": "rejected", "error_code": "x" * 65},
        {"state": "rejected", "error_code": "_boom"},
        {"state": "rejected", "error_code": "boom", "error_message": "x" * 1001},
        {"state": "pending", "error_message": "no code"},
        {"state": "pending", "attempts": -1},
        {"state": "in_force"},
        {"state": "pending", "in_force_at": NOW},
        {"state": "applying", "in_force_at": NOW},
        {"state": "rejected", "error_code": "boom", "in_force_at": NOW},
    ],
)
def test_a_deployment_that_breaks_a_check_is_refused(engine, org, owner, columns):
    approve_next(engine, org, owner)
    with pytest.raises(IntegrityError) as error:
        update_first(engine, **columns)
    assert sqlstate(error) == CHECK_VIOLATION


@pytest.mark.parametrize(
    "columns",
    [
        {"state": "applying", "attempts": 3},
        {"state": "in_force", "in_force_at": NOW},
        {"state": "rejected", "error_code": "tools_not_found", "error_message": "x" * 1000},
        {"state": "rejected", "error_code": "boom"},
        {"state": "superseded"},
        {"state": "superseded", "error_code": "tools_not_found", "error_message": "kept"},
        {"state": "superseded", "in_force_at": NOW},
    ],
)
def test_a_deployment_that_keeps_every_check_is_accepted(engine, org, owner, columns):
    approve_next(engine, org, owner)
    update_first(engine, **columns)
    assert states(engine, org)[0][1] == columns["state"]


def test_a_version_that_was_in_force_keeps_the_moment_when_superseded(engine, org, owner):
    approve_next(engine, org, owner)
    update_first(engine, state="in_force", in_force_at=NOW)
    update_first(engine, state="superseded", in_force_at=NOW)
    assert rows(engine, "SELECT in_force_at FROM kompany.policy_deployment") == [(NOW,)]


def test_a_version_superseded_before_it_was_in_force_has_no_such_moment(engine, org, owner):
    approve_next(engine, org, owner)
    approve_next(engine, org, owner, rich())
    assert rows(engine, "SELECT version, in_force_at FROM kompany.policy_deployment ORDER BY version") == [
        (1, None),
        (2, None),
    ]


def test_a_second_open_deployment_is_refused_on_insert(engine, org, owner):
    approve_next(engine, org, owner)
    approve_next(engine, org, owner, rich())
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM kompany.policy_deployment WHERE version = 1"))
    with pytest.raises(IntegrityError, match="policy_deployment_one_open") as error:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO kompany.policy_deployment (organization_id, version, state, updated_at) "
                    "VALUES (:org, 1, 'applying', :now)"
                ),
                {"org": org, "now": NOW},
            )
    assert sqlstate(error) == UNIQUE_VIOLATION


def test_a_second_open_deployment_is_refused_on_update(engine, org, owner):
    approve_next(engine, org, owner)
    approve_next(engine, org, owner, rich())
    with pytest.raises(IntegrityError, match="policy_deployment_one_open"):
        update_first(engine, state="applying")


def test_organizations_have_one_open_deployment_each(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        other = create_organization(connection, "Other", NOW)
    approve_next(engine, other, owner)
    assert rows(engine, "SELECT count(*) FROM kompany.policy_deployment WHERE state = 'pending'") == [(2,)]


def test_a_deployment_needs_an_approval(engine, org):
    with pytest.raises(IntegrityError) as error:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO kompany.policy_deployment (organization_id, version, state, updated_at) "
                    "VALUES (:org, 1, 'pending', :now)"
                ),
                {"org": org, "now": NOW},
            )
    assert sqlstate(error) == "23503"


NAME = "ka-0123456789abcdef0123"


def record(connection, org, version=1, agent="dev", phase="plan", **columns) -> None:
    values = {"name": NAME, "revision": "abc", "tools": '{"free": [], "approval": []}'} | columns
    connection.execute(
        text(
            "INSERT INTO kompany.agent_revision "
            "(organization_id, version, agent_id, phase_id, kagent_name, revision, tools, recorded_at) "
            "VALUES (:org, :version, :agent, :phase, :name, :revision, CAST(:tools AS jsonb), :now)"
        ),
        {"org": org, "version": version, "agent": agent, "phase": phase, "now": NOW, **values},
    )


def test_a_revision_is_recorded_for_a_deployment(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record(connection, org, tools='{"free": ["a.b"], "approval": []}')
    assert rows(engine, "SELECT agent_id, phase_id, kagent_name, revision, tools FROM kompany.agent_revision") == [
        ("dev", "plan", NAME, "abc", {"free": ["a.b"], "approval": []})
    ]


@pytest.mark.parametrize(
    "columns",
    [
        {"name": "ka-0123"},
        {"name": "KA-0123456789abcdef0123"},
        {"name": "ka-0123456789abcdef012g"},
        {"name": "ka-0123456789abcdef01234"},
        {"revision": ""},
        {"revision": "x" * 129},
        {"tools": "[]"},
        {"tools": '"free"'},
    ],
)
def test_a_revision_that_breaks_a_check_is_refused(engine, org, owner, columns):
    approve_next(engine, org, owner)
    with pytest.raises(IntegrityError) as error:
        with engine.begin() as connection:
            record(connection, org, **columns)
    assert sqlstate(error) == CHECK_VIOLATION


def test_a_revision_is_recorded_once_for_each_agent_and_phase(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record(connection, org)
        record(connection, org, phase="build")
        record(connection, org, agent="other")
    with pytest.raises(IntegrityError) as error:
        with engine.begin() as connection:
            record(connection, org)
    assert sqlstate(error) == UNIQUE_VIOLATION


def test_a_revision_needs_a_deployment(engine, org, owner):
    approve_next(engine, org, owner)
    with pytest.raises(IntegrityError) as error:
        with engine.begin() as connection:
            record(connection, org, version=2)
    assert sqlstate(error) == "23503"


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE kompany.agent_revision SET revision = 'other'",
        "UPDATE kompany.agent_revision SET tools = '{}'",
        "UPDATE kompany.agent_revision SET kagent_name = 'ka-ffffffffffffffffffff'",
        "UPDATE kompany.agent_revision SET version = version",
    ],
)
def test_a_recorded_revision_cannot_be_updated(engine, org, owner, statement):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record(connection, org)
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="immutable"):
            connection.execute(text(statement))


def test_the_lookup_of_a_revision_by_name_is_indexed(engine):
    assert rows(
        engine, "SELECT indexdef FROM pg_indexes WHERE indexname = 'agent_revision_lookup'"
    ) == [("CREATE INDEX agent_revision_lookup ON kompany.agent_revision USING btree (kagent_name, revision)",)]


def test_deleting_an_approval_deletes_its_deployment_and_revisions(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record(connection, org)
        connection.execute(text("DELETE FROM kompany.policy_version"))
    assert rows(engine, "SELECT count(*) FROM kompany.policy_deployment") == [(0,)]
    assert rows(engine, "SELECT count(*) FROM kompany.agent_revision") == [(0,)]


def test_deleting_a_deployment_deletes_its_revisions(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record(connection, org)
        connection.execute(text("DELETE FROM kompany.policy_deployment"))
    assert rows(engine, "SELECT count(*) FROM kompany.agent_revision") == [(0,)]
    assert rows(engine, "SELECT count(*) FROM kompany.policy_approval") == [(1,)]


def test_deleting_an_organization_deletes_its_deployments_and_revisions(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record(connection, org)
        connection.execute(text("DELETE FROM kompany.organization"))
    assert rows(engine, "SELECT count(*) FROM kompany.policy_deployment") == [(0,)]
    assert rows(engine, "SELECT count(*) FROM kompany.agent_revision") == [(0,)]


def record_extension(connection, org, version=1, extension="github", **columns) -> None:
    values = {"number": "1.2.0", "name": NAME, "revision": "abc"} | columns
    connection.execute(
        text(
            "INSERT INTO kompany.extension_revision "
            "(organization_id, version, extension, extension_version, kagent_name, revision, recorded_at) "
            "VALUES (:org, :version, :extension, :number, :name, :revision, :now)"
        ),
        {"org": org, "version": version, "extension": extension, "now": NOW, **values},
    )


def extension_revisions(engine) -> list:
    return rows(engine, "SELECT extension, extension_version, kagent_name, revision FROM kompany.extension_revision")


def test_the_revision_of_an_extension_is_recorded_for_a_deployment(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record_extension(connection, org)
    assert extension_revisions(engine) == [("github", "1.2.0", NAME, "abc")]


@pytest.mark.parametrize(
    "columns",
    [
        {"name": "ka-0123"},
        {"name": "KA-0123456789abcdef0123"},
        {"name": "ka-0123456789abcdef012g"},
        {"name": "ka-0123456789abcdef01234"},
        {"revision": ""},
        {"revision": "x" * 129},
    ],
)
def test_the_revision_of_an_extension_that_breaks_a_check_is_refused(engine, org, owner, columns):
    approve_next(engine, org, owner)
    with pytest.raises(IntegrityError) as error:
        with engine.begin() as connection:
            record_extension(connection, org, **columns)
    assert sqlstate(error) == CHECK_VIOLATION


def test_an_extension_has_one_revision_for_each_deployment(engine, org, owner):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record_extension(connection, org)
        record_extension(connection, org, extension="files", number="1.0.0")
    with pytest.raises(IntegrityError) as error:
        with engine.begin() as connection:
            record_extension(connection, org)
    assert sqlstate(error) == UNIQUE_VIOLATION


@pytest.mark.parametrize("columns", [{"version": 2}, {"number": "9.9.9"}, {"extension": "unknown"}])
def test_the_revision_of_an_extension_needs_a_deployment_and_a_registered_version(engine, org, owner, columns):
    approve_next(engine, org, owner)
    with pytest.raises(IntegrityError) as error:
        with engine.begin() as connection:
            record_extension(connection, org, **columns)
    assert sqlstate(error) == "23503"


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE kompany.extension_revision SET revision = 'other'",
        "UPDATE kompany.extension_revision SET kagent_name = 'ka-ffffffffffffffffffff'",
        "UPDATE kompany.extension_revision SET version = version",
    ],
)
def test_the_recorded_revision_of_an_extension_cannot_be_updated(engine, org, owner, statement):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record_extension(connection, org)
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="immutable"):
            connection.execute(text(statement))


@pytest.mark.parametrize("table", ["policy_version", "policy_deployment", "organization"])
def test_deleting_what_a_deployment_hangs_from_deletes_the_revisions_of_its_extensions(engine, org, owner, table):
    approve_next(engine, org, owner)
    with engine.begin() as connection:
        record_extension(connection, org)
        connection.execute(text(f"DELETE FROM kompany.{table}"))
    assert extension_revisions(engine) == []
