from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    Computed,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Identity,
    Index,
    Integer,
    MetaData,
    Numeric,
    PrimaryKeyConstraint,
    SmallInteger,
    Table,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB

SCHEMA = "kompany"

metadata = MetaData(schema=SCHEMA)

# Mirrors the migrations; the trigger that makes the event table append-only lives in the first one.
event = Table(
    "event",
    metadata,
    Column("seq", BigInteger, primary_key=True, autoincrement=False),
    Column("at", DateTime(timezone=True), nullable=False),
    Column("kind", Text, nullable=False),
    Column("data", Text, nullable=False),
    Column("prev_hash", Text, nullable=False),
    Column("hash", Text, nullable=False, unique=True),
    CheckConstraint("seq >= 1"),
    CheckConstraint("kind <> ''"),
    CheckConstraint("char_length(prev_hash) = 64"),
    CheckConstraint("char_length(hash) = 64"),
)

account = Table(
    "account",
    metadata,
    Column("id", Uuid, primary_key=True),
    Column("name", Text, nullable=False),
    Column("email", Text, nullable=False, unique=True),
    Column("password_hash", Text, nullable=False),
    Column("role", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    CheckConstraint("name <> ''"),
    CheckConstraint("email = lower(email)"),
    CheckConstraint("role IN ('owner')"),
    Index("account_one_owner", "role", unique=True, postgresql_where=text("role = 'owner'")),
)

setup_code = Table(
    "setup_code",
    metadata,
    Column("code_hash", Text, primary_key=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
)

api_session = Table(
    "api_session",
    metadata,
    Column("token_hash", Text, primary_key=True),
    Column("account_id", Uuid, ForeignKey(account.c.id, ondelete="CASCADE"), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("last_used_at", DateTime(timezone=True), nullable=False),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    Index("api_session_account_id_idx", "account_id"),
    Index("api_session_expires_at_idx", "expires_at"),
)

login_failure = Table(
    "login_failure",
    metadata,
    Column("email", Text, nullable=False),
    Column("at", DateTime(timezone=True), nullable=False),
    Index("login_failure_email_at_idx", "email", "at"),
    Index("login_failure_at_idx", "at"),
)

# Mirrors the migration; the triggers that make a registered version immutable live there.
extension_version = Table(
    "extension_version",
    metadata,
    Column("extension", Text, primary_key=True),
    Column("version", Text, primary_key=True),
    Column("content_hash", Text, nullable=False),
    Column("registered_at", DateTime(timezone=True), nullable=False),
    Column("manifest_schema", SmallInteger, nullable=False),
    Column("runtime", JSONB, nullable=False),
    CheckConstraint("extension ~ '^[a-z][a-z0-9-]{0,62}$'"),
    CheckConstraint("version ~ '^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$'"),
    CheckConstraint("char_length(content_hash) = 64"),
    CheckConstraint("manifest_schema = 1"),
    CheckConstraint("jsonb_typeof(runtime) = 'object'"),
)

catalog_tool = Table(
    "catalog_tool",
    metadata,
    Column("extension", Text, primary_key=True),
    Column("version", Text, primary_key=True),
    Column("name", Text, primary_key=True),
    Column("description", Text, nullable=False),
    Column("input_schema", JSONB, nullable=False),
    Column("effect", Text, nullable=False),
    Column("audience", Text, nullable=False),
    ForeignKeyConstraint(
        ["extension", "version"], [extension_version.c.extension, extension_version.c.version], ondelete="CASCADE"
    ),
    CheckConstraint("name ~ '^[A-Za-z0-9_-]{1,64}$'"),
    CheckConstraint("effect = 'read'"),
    CheckConstraint("audience = 'agent'"),
    CheckConstraint("char_length(description) <= 4096"),
    CheckConstraint("jsonb_typeof(input_schema) = 'object'"),
    CheckConstraint("char_length(extension) + 2 + char_length(name) <= 48", name="catalog_tool_exposed_name_length"),
)

catalog_tool_parameter = Table(
    "catalog_tool_parameter",
    metadata,
    Column("extension", Text, primary_key=True),
    Column("version", Text, primary_key=True),
    Column("tool", Text, primary_key=True),
    Column("name", Text, primary_key=True),
    ForeignKeyConstraint(
        ["extension", "version", "tool"],
        [catalog_tool.c.extension, catalog_tool.c.version, catalog_tool.c.name],
        ondelete="CASCADE",
    ),
    CheckConstraint("char_length(name) BETWEEN 1 AND 128"),
)

ID = "~ '^[a-z][a-z0-9-]{0,30}$'"
DEFERRED = {"deferrable": True, "initially": "DEFERRED"}

# Mirrors the migration; the comments on why each constraint is deferred or checked at commit live there.
organization = Table(
    "organization",
    metadata,
    Column("id", Uuid, primary_key=True),
    Column("name", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    CheckConstraint("char_length(name) BETWEEN 1 AND 120"),
)

policy = Table(
    "policy",
    metadata,
    Column("organization_id", Uuid, ForeignKey(organization.c.id, ondelete="CASCADE"), primary_key=True),
    Column("version", Integer, nullable=False),
    Column("mission", Text, nullable=False),
    Column("budget_currency", Text, nullable=False),
    Column("budget_monthly", Numeric(12, 2), nullable=False),
    Column("unknown_cost", Text, nullable=False),
    Column("approver", Text, nullable=False),
    CheckConstraint("version >= 1"),
    CheckConstraint("char_length(mission) <= 4000"),
    CheckConstraint("budget_currency ~ '^[A-Z]{3}$'"),
    CheckConstraint("budget_monthly > 0"),
    CheckConstraint("unknown_cost IN ('stop', 'approval')"),
    CheckConstraint("approver IN ('owner')"),
)


def _organization_column() -> Column:
    return Column("organization_id", Uuid, ForeignKey(policy.c.organization_id, ondelete="CASCADE"), nullable=False)


policy_extension = Table(
    "policy_extension",
    metadata,
    _organization_column(),
    Column("extension", Text, nullable=False),
    Column("version", Text, nullable=False),
    PrimaryKeyConstraint("organization_id", "extension"),
    UniqueConstraint("organization_id", "extension", "version"),
    ForeignKeyConstraint(
        ["extension", "version"], [extension_version.c.extension, extension_version.c.version], **DEFERRED
    ),
)

phase = Table(
    "phase",
    metadata,
    _organization_column(),
    Column("id", Text, nullable=False),
    Column("name", Text, nullable=False),
    Column("position", Integer, nullable=False),
    Column("plan_confirmation", Boolean, nullable=False),
    PrimaryKeyConstraint("organization_id", "id"),
    UniqueConstraint("organization_id", "position", **DEFERRED),
    CheckConstraint(f"id {ID}"),
    CheckConstraint("char_length(name) BETWEEN 1 AND 120"),
    CheckConstraint("position >= 0"),
)

agent = Table(
    "agent",
    metadata,
    _organization_column(),
    Column("id", Text, nullable=False),
    Column("name", Text, nullable=False),
    Column("role", Text, nullable=False),
    Column("model", Text, nullable=False),
    Column("parent_id", Text),
    Column("depth", Integer, nullable=False),
    Column("parent_depth", Integer),
    PrimaryKeyConstraint("organization_id", "id"),
    UniqueConstraint("organization_id", "id", "depth"),
    CheckConstraint(f"id {ID}"),
    CheckConstraint("char_length(name) BETWEEN 1 AND 120"),
    CheckConstraint("char_length(role) <= 4000"),
    CheckConstraint("model ~ '^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$'"),
    CheckConstraint("depth >= 0"),
    CheckConstraint(
        "(parent_id IS NULL AND parent_depth IS NULL AND depth = 0)"
        " OR (parent_id IS NOT NULL AND parent_depth IS NOT NULL AND depth = parent_depth + 1)"
    ),
    ForeignKeyConstraint(
        ["organization_id", "parent_id", "parent_depth"], ["agent.organization_id", "agent.id", "agent.depth"], **DEFERRED
    ),
)
Index("agent_name_key", agent.c.organization_id, func.lower(agent.c.name), unique=True)

action_rule = Table(
    "action_rule",
    metadata,
    _organization_column(),
    Column("extension", Text, nullable=False),
    Column("version", Text, nullable=False),
    Column("tool", Text, nullable=False),
    Column("class", Text, nullable=False),
    PrimaryKeyConstraint("organization_id", "extension", "tool"),
    UniqueConstraint("organization_id", "extension", "version", "tool"),
    CheckConstraint("class IN ('free', 'approval', 'forbidden')"),
    ForeignKeyConstraint(
        ["organization_id", "extension", "version"],
        [policy_extension.c.organization_id, policy_extension.c.extension, policy_extension.c.version],
        onupdate="CASCADE",
        **DEFERRED,
    ),
    ForeignKeyConstraint(
        ["extension", "version", "tool"],
        [catalog_tool.c.extension, catalog_tool.c.version, catalog_tool.c.name],
        **DEFERRED,
    ),
)

action_cap = Table(
    "action_cap",
    metadata,
    _organization_column(),
    Column("extension", Text, nullable=False),
    Column("tool", Text, nullable=False),
    Column("period", Text, nullable=False),
    Column("max", Integer, nullable=False),
    PrimaryKeyConstraint("organization_id", "extension", "tool", "period"),
    CheckConstraint("period IN ('hour', 'day', 'week', 'month')"),
    CheckConstraint("max > 0"),
    ForeignKeyConstraint(
        ["organization_id", "extension", "tool"],
        [action_rule.c.organization_id, action_rule.c.extension, action_rule.c.tool],
        ondelete="CASCADE",
    ),
)

argument_rule = Table(
    "argument_rule",
    metadata,
    _organization_column(),
    Column("extension", Text, nullable=False),
    Column("version", Text, nullable=False),
    Column("tool", Text, nullable=False),
    Column("parameter", Text, nullable=False),
    Column("allowed", JSONB, nullable=False),
    PrimaryKeyConstraint("organization_id", "extension", "tool", "parameter"),
    CheckConstraint("jsonb_typeof(allowed) = 'array' AND jsonb_array_length(allowed) BETWEEN 1 AND 256"),
    ForeignKeyConstraint(
        ["organization_id", "extension", "version", "tool"],
        [action_rule.c.organization_id, action_rule.c.extension, action_rule.c.version, action_rule.c.tool],
        onupdate="CASCADE",
        ondelete="CASCADE",
        **DEFERRED,
    ),
    ForeignKeyConstraint(
        ["extension", "version", "tool", "parameter"],
        [
            catalog_tool_parameter.c.extension,
            catalog_tool_parameter.c.version,
            catalog_tool_parameter.c.tool,
            catalog_tool_parameter.c.name,
        ],
        **DEFERRED,
    ),
)

tool_grant = Table(
    "tool_grant",
    metadata,
    _organization_column(),
    Column("agent_id", Text, nullable=False),
    Column("phase_id", Text, nullable=False),
    Column("extension", Text, nullable=False),
    Column("tool", Text, nullable=False),
    PrimaryKeyConstraint("organization_id", "agent_id", "phase_id", "extension", "tool"),
    ForeignKeyConstraint(
        ["organization_id", "agent_id"], [agent.c.organization_id, agent.c.id], ondelete="CASCADE"
    ),
    ForeignKeyConstraint(
        ["organization_id", "phase_id"], [phase.c.organization_id, phase.c.id], ondelete="CASCADE"
    ),
    ForeignKeyConstraint(
        ["organization_id", "extension", "tool"],
        [action_rule.c.organization_id, action_rule.c.extension, action_rule.c.tool],
        **DEFERRED,
    ),
)

goal = Table(
    "goal",
    metadata,
    _organization_column(),
    Column("id", Text, nullable=False),
    Column("position", Integer, nullable=False),
    Column("title", Text, nullable=False),
    Column("description", Text, nullable=False),
    Column("deadline", Date),
    Column("target_kind", Text),
    Column("target_value", Numeric),
    Column("for_all", Boolean, nullable=False),
    Column("responsible_id", Text),
    Column("measure_phase", Text),
    Column("measure_extension", Text),
    Column("measure_tool", Text),
    Column("cadence", Text, nullable=False),
    Column("cadence_day", Text),
    Column("state", Text, nullable=False),
    Column(
        "audience_responsible_id",
        Text,
        Computed("CASE WHEN for_all THEN NULL ELSE responsible_id END", persisted=True),
    ),
    PrimaryKeyConstraint("organization_id", "id"),
    UniqueConstraint("organization_id", "position", **DEFERRED),
    UniqueConstraint("organization_id", "id", "for_all"),
    CheckConstraint(f"id {ID}"),
    CheckConstraint("position BETWEEN 0 AND 11"),
    CheckConstraint("char_length(title) BETWEEN 1 AND 120"),
    CheckConstraint("char_length(description) <= 1000"),
    CheckConstraint("target_kind IN ('min', 'max')"),
    CheckConstraint("cadence IN ('manual', 'week')"),
    CheckConstraint("cadence_day IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')"),
    CheckConstraint("state IN ('active', 'paused', 'reached')"),
    CheckConstraint("(target_kind IS NULL) = (target_value IS NULL)"),
    CheckConstraint(
        "(measure_phase IS NULL) = (measure_extension IS NULL) AND (measure_phase IS NULL) = (measure_tool IS NULL)"
    ),
    CheckConstraint("measure_phase IS NULL OR responsible_id IS NOT NULL"),
    CheckConstraint("target_kind IS NULL OR measure_phase IS NOT NULL"),
    CheckConstraint("(cadence = 'week') = (cadence_day IS NOT NULL)"),
    CheckConstraint("cadence <> 'week' OR responsible_id IS NOT NULL"),
    ForeignKeyConstraint(
        ["organization_id", "responsible_id"], [agent.c.organization_id, agent.c.id], **DEFERRED
    ),
    ForeignKeyConstraint(
        ["organization_id", "responsible_id", "measure_phase", "measure_extension", "measure_tool"],
        [
            tool_grant.c.organization_id,
            tool_grant.c.agent_id,
            tool_grant.c.phase_id,
            tool_grant.c.extension,
            tool_grant.c.tool,
        ],
        **DEFERRED,
    ),
)

goal_audience = Table(
    "goal_audience",
    metadata,
    _organization_column(),
    Column("goal_id", Text, nullable=False),
    Column("agent_id", Text, nullable=False),
    Column("for_all", Boolean, nullable=False, server_default=text("false")),
    PrimaryKeyConstraint("organization_id", "goal_id", "agent_id"),
    CheckConstraint("for_all = false"),
    ForeignKeyConstraint(
        ["organization_id", "goal_id", "for_all"],
        [goal.c.organization_id, goal.c.id, goal.c.for_all],
        ondelete="CASCADE",
        **DEFERRED,
    ),
    ForeignKeyConstraint(
        ["organization_id", "agent_id"], [agent.c.organization_id, agent.c.id], ondelete="CASCADE"
    ),
)
goal.append_constraint(
    ForeignKeyConstraint(
        ["organization_id", "id", "audience_responsible_id"],
        [goal_audience.c.organization_id, goal_audience.c.goal_id, goal_audience.c.agent_id],
        name="goal_audience_responsible_fkey",
        use_alter=True,
        **DEFERRED,
    )
)

# Mirrors the migration; the trigger that makes a proposal immutable lives there.
policy_version = Table(
    "policy_version",
    metadata,
    Column("organization_id", Uuid, ForeignKey(organization.c.id, ondelete="CASCADE"), nullable=False),
    Column("number", Integer, nullable=False),
    Column("base_version", Integer),
    Column("document", JSONB, nullable=False),
    Column("document_hash", Text, nullable=False),
    Column("proposed_by", Uuid, ForeignKey(account.c.id), nullable=False),
    Column("reason", Text, nullable=False),
    Column("proposed_at", DateTime(timezone=True), nullable=False),
    PrimaryKeyConstraint("organization_id", "number"),
    CheckConstraint("number >= 1"),
    CheckConstraint("jsonb_typeof(document) = 'object'"),
    CheckConstraint("char_length(document_hash) = 64"),
    CheckConstraint("char_length(reason) <= 1000"),
)

# Mirrors the migration; the trigger that makes an approval immutable lives there.
policy_approval = Table(
    "policy_approval",
    metadata,
    Column("organization_id", Uuid, nullable=False),
    Column("version", Integer, nullable=False),
    Column("proposal_number", Integer, nullable=False),
    Column("approved_by", Uuid, ForeignKey(account.c.id), nullable=False),
    Column("approved_at", DateTime(timezone=True), nullable=False),
    PrimaryKeyConstraint("organization_id", "version"),
    UniqueConstraint("organization_id", "proposal_number"),
    ForeignKeyConstraint(
        ["organization_id", "proposal_number"],
        [policy_version.c.organization_id, policy_version.c.number],
        ondelete="CASCADE",
    ),
    CheckConstraint("version >= 1"),
)

# Mirrors the migration; the open-deployment index is part of it as well.
policy_deployment = Table(
    "policy_deployment",
    metadata,
    Column("organization_id", Uuid, nullable=False),
    Column("version", Integer, nullable=False),
    Column("state", Text, nullable=False),
    Column("error_code", Text),
    Column("error_message", Text),
    Column("attempts", Integer, nullable=False, server_default=text("0")),
    Column("updated_at", DateTime(timezone=True), nullable=False),
    Column("in_force_at", DateTime(timezone=True)),
    Column("next_attempt_at", DateTime(timezone=True)),
    PrimaryKeyConstraint("organization_id", "version"),
    ForeignKeyConstraint(
        ["organization_id", "version"],
        [policy_approval.c.organization_id, policy_approval.c.version],
        ondelete="CASCADE",
    ),
    CheckConstraint("state IN ('pending', 'applying', 'in_force', 'rejected', 'superseded')"),
    CheckConstraint("error_code ~ '^[a-z][a-z_]{0,63}$'"),
    CheckConstraint("char_length(error_message) <= 1000"),
    CheckConstraint("attempts >= 0"),
    CheckConstraint("state <> 'rejected' OR error_code IS NOT NULL"),
    CheckConstraint("error_code IS NULL OR state IN ('rejected', 'superseded')"),
    CheckConstraint("error_message IS NULL OR error_code IS NOT NULL"),
    CheckConstraint("state = 'superseded' OR (state = 'in_force') = (in_force_at IS NOT NULL)"),
    Index(
        "policy_deployment_one_open",
        "organization_id",
        unique=True,
        postgresql_where=text("state IN ('pending', 'applying')"),
    ),
)

# Mirrors the migration; the trigger that makes a recorded revision immutable lives there.
agent_revision = Table(
    "agent_revision",
    metadata,
    Column("organization_id", Uuid, nullable=False),
    Column("version", Integer, nullable=False),
    Column("agent_id", Text, nullable=False),
    Column("phase_id", Text, nullable=False),
    Column("kagent_name", Text, nullable=False),
    Column("revision", Text, nullable=False),
    Column("tools", JSONB, nullable=False),
    Column("recorded_at", DateTime(timezone=True), nullable=False),
    PrimaryKeyConstraint("organization_id", "version", "agent_id", "phase_id"),
    ForeignKeyConstraint(
        ["organization_id", "version"],
        [policy_deployment.c.organization_id, policy_deployment.c.version],
        ondelete="CASCADE",
    ),
    CheckConstraint("kagent_name ~ '^ka-[0-9a-f]{20}$'"),
    CheckConstraint("char_length(revision) BETWEEN 1 AND 128"),
    CheckConstraint("jsonb_typeof(tools) = 'object'"),
    Index("agent_revision_lookup", "kagent_name", "revision"),
)

# Mirrors the migration; the trigger that refuses an UPDATE lives there.
extension_revision = Table(
    "extension_revision",
    metadata,
    Column("organization_id", Uuid, nullable=False),
    Column("version", Integer, nullable=False),
    Column("extension", Text, nullable=False),
    Column("extension_version", Text, nullable=False),
    Column("kagent_name", Text, nullable=False),
    Column("revision", Text, nullable=False),
    Column("recorded_at", DateTime(timezone=True), nullable=False),
    PrimaryKeyConstraint("organization_id", "version", "extension"),
    ForeignKeyConstraint(
        ["organization_id", "version"],
        [policy_deployment.c.organization_id, policy_deployment.c.version],
        ondelete="CASCADE",
    ),
    ForeignKeyConstraint(["extension", "extension_version"], [extension_version.c.extension, extension_version.c.version]),
    CheckConstraint("kagent_name ~ '^ka-[0-9a-f]{20}$'"),
    CheckConstraint("char_length(revision) BETWEEN 1 AND 128"),
)

# Mirrors the migration; the trigger that refuses an UPDATE lives there.
tool_call = Table(
    "tool_call",
    metadata,
    Column("id", BigInteger, Identity(always=True), primary_key=True),
    Column("organization_id", Uuid, ForeignKey(organization.c.id, ondelete="CASCADE"), nullable=False),
    Column("agent_id", Text, nullable=False),
    Column("phase_id", Text, nullable=False),
    Column("session_id", Text, nullable=False),
    Column("revision", Text, nullable=False),
    Column("extension", Text),
    Column("tool", Text),
    Column("arguments_hash", Text, nullable=False),
    Column("admitted", Boolean, nullable=False),
    Column("code", Text),
    Column("called_at", DateTime(timezone=True), nullable=False),
    CheckConstraint(f"agent_id {ID}"),
    CheckConstraint(f"phase_id {ID}"),
    CheckConstraint("char_length(session_id) BETWEEN 1 AND 128"),
    CheckConstraint("char_length(revision) BETWEEN 1 AND 128"),
    CheckConstraint("extension ~ '^[a-z][a-z0-9-]{0,62}$'"),
    CheckConstraint("tool ~ '^[A-Za-z0-9_-]{1,64}$'"),
    CheckConstraint("arguments_hash ~ '^[0-9a-f]{64}$'"),
    CheckConstraint("code ~ '^[a-z][a-z_]{0,63}$'"),
    CheckConstraint("admitted = (code IS NULL)"),
    CheckConstraint("(extension IS NULL) = (tool IS NULL)"),
    Index(
        "tool_call_caps", "organization_id", "extension", "tool", "called_at", postgresql_where=text("admitted")
    ),
)

# Mirrors the migration; the triggers that let these tables only grow live there.
model_price = Table(
    "model_price",
    metadata,
    Column("id", BigInteger, Identity(always=True), primary_key=True),
    Column("model", Text, nullable=False),
    Column("currency", Text, nullable=False),
    Column("above_input_tokens", Integer, nullable=False),
    Column("input", Numeric(12, 6), nullable=False),
    Column("output", Numeric(12, 6), nullable=False),
    Column("cache_read", Numeric(12, 6)),
    Column("cache_write", Numeric(12, 6)),
    Column("source", Text, nullable=False),
    Column("valid_from", DateTime(timezone=True), nullable=False),
    Column("added_by", Uuid, ForeignKey(account.c.id), nullable=False),
    Column("added_at", DateTime(timezone=True), nullable=False),
    CheckConstraint("model ~ '^[!-~]{1,200}$'"),
    CheckConstraint("currency ~ '^[A-Z]{3}$'"),
    CheckConstraint("above_input_tokens BETWEEN 0 AND 1000000000"),
    CheckConstraint("input BETWEEN 0 AND 100000"),
    CheckConstraint("output BETWEEN 0 AND 100000"),
    CheckConstraint("cache_read BETWEEN 0 AND 100000"),
    CheckConstraint("cache_write BETWEEN 0 AND 100000"),
    CheckConstraint("char_length(source) BETWEEN 1 AND 500"),
    UniqueConstraint("model", "above_input_tokens", "valid_from"),
)

exchange_rate = Table(
    "exchange_rate",
    metadata,
    Column("id", BigInteger, Identity(always=True), primary_key=True),
    Column("base", Text, nullable=False),
    Column("quote", Text, nullable=False),
    Column("rate", Numeric(15, 8), nullable=False),
    Column("source", Text, nullable=False),
    Column("valid_from", DateTime(timezone=True), nullable=False),
    Column("added_by", Uuid, ForeignKey(account.c.id), nullable=False),
    Column("added_at", DateTime(timezone=True), nullable=False),
    CheckConstraint("base ~ '^[A-Z]{3}$'"),
    CheckConstraint("quote ~ '^[A-Z]{3}$'"),
    CheckConstraint("rate > 0 AND rate <= 1000000"),
    CheckConstraint("char_length(source) BETWEEN 1 AND 500"),
    CheckConstraint("base <> quote"),
    UniqueConstraint("base", "quote", "valid_from"),
)

# Mirrors the migration; the comments on what is not a foreign key, and why, live there.
task = Table(
    "task",
    metadata,
    Column("id", Uuid, primary_key=True),
    Column("organization_id", Uuid, ForeignKey(organization.c.id, ondelete="CASCADE"), nullable=False),
    Column("title", Text, nullable=False),
    Column("description", Text, nullable=False),
    Column("agent_id", Text, nullable=False),
    Column("phase_id", Text),
    Column("state", Text, nullable=False),
    Column("state_since", DateTime(timezone=True), nullable=False),
    Column("code", Text),
    Column("request", Text),
    Column("note", Text),
    Column("plan_run_id", Uuid),
    Column("created_by", Uuid, ForeignKey(account.c.id), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    UniqueConstraint("id", "organization_id", "agent_id"),
    CheckConstraint("char_length(title) BETWEEN 1 AND 200"),
    CheckConstraint("char_length(description) <= 20000"),
    CheckConstraint(f"agent_id {ID}"),
    CheckConstraint(f"phase_id {ID}"),
    CheckConstraint("state IN ('backlog', 'queued', 'working', 'awaiting_confirmation', 'stopped', 'failed', 'done')"),
    CheckConstraint("code ~ '^[a-z][a-z_]{0,63}$'"),
    CheckConstraint("request IN ('begin', 'proceed', 'revise', 'resume', 'retry')"),
    CheckConstraint("char_length(note) BETWEEN 1 AND 4000"),
    CheckConstraint("(phase_id IS NULL) = (state = 'backlog')"),
    CheckConstraint("code IS NULL OR state IN ('queued', 'stopped', 'failed')"),
    CheckConstraint("code IS NOT NULL OR state NOT IN ('stopped', 'failed')"),
    CheckConstraint("(request IS NULL) = (state IN ('awaiting_confirmation', 'done'))"),
    CheckConstraint("note IS NULL OR (request IS NOT NULL AND request IN ('proceed', 'revise'))"),
    CheckConstraint("request <> 'revise' OR note IS NOT NULL"),
    CheckConstraint("(plan_run_id IS NOT NULL) = (state = 'awaiting_confirmation')"),
    Index("task_queue", "state_since", postgresql_where=text("state = 'queued'")),
    Index(
        "task_waiting_plans", "organization_id", "agent_id", postgresql_where=text("state = 'awaiting_confirmation'")
    ),
)

run = Table(
    "run",
    metadata,
    Column("id", Uuid, primary_key=True),
    Column("task_id", Uuid, nullable=False),
    Column("organization_id", Uuid, nullable=False),
    Column("agent_id", Text, nullable=False),
    Column("phase_id", Text, nullable=False),
    Column("statute_version", Integer, nullable=False),
    Column("request", Text, nullable=False),
    Column("note", Text),
    Column("started_at", DateTime(timezone=True), nullable=False),
    Column("stop_code", Text),
    Column("outcome", Text),
    Column("code", Text),
    Column("result", Text),
    Column("finished_at", DateTime(timezone=True)),
    UniqueConstraint("id", "task_id"),
    ForeignKeyConstraint(
        ["task_id", "organization_id", "agent_id"], [task.c.id, task.c.organization_id, task.c.agent_id], ondelete="CASCADE"
    ),
    CheckConstraint(f"phase_id {ID}"),
    CheckConstraint("statute_version >= 1"),
    CheckConstraint("request IN ('begin', 'proceed', 'revise', 'resume', 'retry')"),
    CheckConstraint("char_length(note) BETWEEN 1 AND 4000"),
    CheckConstraint("stop_code ~ '^[a-z][a-z_]{0,63}$'"),
    CheckConstraint("outcome IN ('completed', 'failed', 'stopped', 'timed_out')"),
    CheckConstraint("code ~ '^[a-z][a-z_]{0,63}$'"),
    CheckConstraint("(outcome IS NULL) = (finished_at IS NULL)"),
    CheckConstraint("(outcome IS NULL OR outcome = 'completed') = (code IS NULL)"),
    CheckConstraint("outcome IS NULL OR (outcome = 'stopped') = (stop_code IS NOT NULL)"),
    CheckConstraint("outcome <> 'completed' OR result IS NOT NULL"),
    CheckConstraint("result IS NULL OR (outcome IS NOT NULL AND outcome IN ('completed', 'stopped'))"),
    Index("run_one_per_agent", "organization_id", "agent_id", unique=True, postgresql_where=text("outcome IS NULL")),
    Index("run_task_id_idx", "task_id"),
)
task.append_constraint(
    ForeignKeyConstraint(["plan_run_id", "id"], [run.c.id, run.c.task_id], name="task_plan_run_fkey", use_alter=True)
)
