# Kompany core

Tests run in containers only; nothing is installed on the host.

```
docker compose -f core/compose.test.yml run --rm --build tests
docker compose -f core/compose.test.yml down -v
```

Run from the repository root. The suite needs `KOMPANY_TEST_DATABASE_URL` (set by the compose file) and
drops and recreates the `kompany` schema of that database for every test.

Migrations are applied with `kompany migrate`, which needs `KOMPANY_DATABASE_URL`
(`postgresql+psycopg://user:password@host:port/database`).

`kompany api` also needs `KOMPANY_API_LISTEN` (`host:port`) and `KOMPANY_ALLOWED_HOSTS` (comma-separated values
the `Host` header may take, with the port when the proxy sends it). It applies the migrations, prints a one-time setup
code on stderr while no owner exists, then serves `/api/v1`. It does not trust proxy headers, and it expects a proxy in
front that terminates TLS: the session cookie is `Secure`.

The API also decides what an extension may ask in its manifest, so it needs what the installation concedes:
`KOMPANY_KAGENT_NAMESPACE`, `KOMPANY_SUBSTRATE_NAMESPACE` and `KOMPANY_NAMESPACE` (Kubernetes names; no extension reaches
a service in them), `KOMPANY_EXTENSION_MAX_TIMEOUT` (whole seconds, 1 to 3600: the guest closes a process after an hour)
and `KOMPANY_EXTENSION_MAX_RESPONSE_BYTES` (whole bytes, 1 to 10485760: the guest truncates every stream past 10 MiB); a
manifest can only ask for less. `KOMPANY_INTERNAL_ORIGINS` is optional: the services of the cluster an extension may
reach, comma-separated and written exactly `http(s)://<service>.<namespace>.svc.cluster.local:<port>`; absent or empty
it allows none, and a list that names one of the three namespaces above makes the process refuse to start.

`core/openapi.json` is the published API contract. A test fails when it differs from the schema the code generates;
regenerate it on purpose after changing the API:

```
docker compose -f core/compose.test.yml run --rm --build --no-deps -T tests kompany openapi > core/openapi.json
```

Every request body is read by strict models (no unknown fields, no type coercion), and those models are what the
contract shows, so a client can generate its types from it. The database keeps the same limits as the last guarantee;
a test checks that the two accept and refuse the same values.

The statute of an organization is read and saved under `/api/v1/organizations/{id}/statute`, for the owner only. A save
is a proposal and its approval in one transaction, and it carries the `base_version` the document was written from
(null when there was no statute): if another save got in first, the answer is 409 `stale_proposal` and nothing is
written. `POST .../statute/changes` takes the same document and says what it would change against the statute in force,
with what widens the permissions marked; it validates with the database and writes nothing, not even a ledger entry.
A document the core refuses is answered with its code, the `path` of the field and, when the database refused it, the
name of the `constraint`.

An approved version is not yet what the agents run: it has a deployment state (`pending`, `applying`, `in_force`,
`rejected`, `superseded`), moved by the `runs` process, which writes the agents to kagent, waits until they are ready
and records the revision of each. The API only reads it from the database and talks to no Kubernetes:
`GET .../statute/deployment` gives the deployment of the latest version and of the one in force, and
`GET .../statute/versions/{version}/deployment` that of one version, with the recorded revisions of an agent and phase
once it is in force. A rejection (kagent refused the agents) stays until the owner asks again with
`POST .../statute/versions/{version}/deployment/retry`, which puts the latest version back to `pending` from its first
attempt and wakes the `runs` process; any other state answers 409 `not_rejected`.

`kompany runs` applies the approved versions to kagent. Besides `KOMPANY_DATABASE_URL` it needs the variables of the
extensions above (`KOMPANY_KAGENT_NAMESPACE` is the same one), and `KOMPANY_KAGENT_HARNESS`, `KOMPANY_KAGENT_MCP_SERVER`
(Kubernetes names), `KOMPANY_KUBERNETES_API_URL` (`https://`), `KOMPANY_KUBERNETES_TOKEN_FILE`,
`KOMPANY_KUBERNETES_CA_FILE`, `KOMPANY_KAGENT_READY_TIMEOUT` (whole seconds, 1 to 3600), `KOMPANY_KAGENT_GRPC_ADDRESS`
(`host:port`) and `KOMPANY_KAGENT_GRPC_TIMEOUT` (whole seconds, 1 to 30), the same two `kompany mcp` reads,
`KOMPANY_KAGENT_WORKER_POOL` (the Substrate pool the sandboxes run in, a Kubernetes name) and
`KOMPANY_KAGENT_SNAPSHOT_LOCATION` (where their snapshots are kept: not empty, no white space). Every missing
variable is named in one error.

For every extension a statute pins, `runs` writes, besides the Agents, an `EgressPolicy` with the origins of the manifest
and a `SandboxTemplate` with its image, its environment and the pool and snapshot place above. Both are named
`ka-<digest>` of the organization, the extension and its **version**, so the version being applied is prepared beside the
one in force, which keeps working if kagent refuses the new one; they are deleted, templates first, only after the new
version is in force (a failure there is logged and the next deployment tries again). A template whose extension has no
destinations gets no policy and refers to none: it has no way out, and kagent refuses an empty policy. A credential of
the manifest becomes a reference to a key of the `Secret` named `ka-<digest>` of the organization and the extension, with
the version left out so it is written once; the key is the name of the credential. **Whoever installs writes that
`Secret`; the core never reads it, and has no permission on `Secret`s.** A version is in force when its Agents are
ready and each template is `Ready` with `EgressPoliciesApplied`. kagent saying the policy is invalid
(`InvalidEgressPolicy`, `EgressGrantConflict`) rejects it at once with `egress_refused`, naming the `Secret` and the keys
to write; any other reason is waited for (kagent may see the template before the policy) and is `egress_refused` only at
the deadline; a template not `Ready` at the deadline is `kagent_not_ready` with kagent's reason.

Before anything is written, each origin is judged again with the list above (`origin_not_allowed`), and for an origin of
the cluster its `Service` is read: one that does not exist, is an `ExternalName` or has no selector is refused with the
same code, because such a name may lead to kagent itself.

Once the Agents and templates are ready, and before the version is in force, each pinned extension is checked, one after
the other: `runs` makes a sandbox of its template, writes there the approved tools and runs the bridge
(`/kompany/bridge check`), which starts the server and compares the tools it lists with them; no tool is called. The
sandbox is deleted whatever comes of it, and expires by itself if that fails. An approved tool that is missing or differs
rejects the version with `extension_changed`, a server that does not list its tools within the manifest's timeout with
`extension_timeout`, and anything else that goes wrong in the sandbox with `extension_failed`; tools beyond the approved
ones are only logged. The message the owner reads names approved tools only: what the server and the bridge say goes to
the log of `runs`. When the version comes into force, the revision each extension was checked at is recorded in
`extension_revision`, which is never updated. The sandboxes are asked of kagent over gRPC at
`KOMPANY_KAGENT_GRPC_ADDRESS`, as `core` in an unsigned token: kagent does not verify it, and forwards it to the sandbox,
where it is worth nothing (ADR 0005).

`kompany runs` and `kompany mcp` ask kagent, at start and before they touch the database, whether its API is closed: a call
to `ListSandboxes` without any metadata must be refused with `UNAUTHENTICATED`. Any other answer is `kagent_open` and no
answer is `kagent_unreachable`; either way the process prints `kompany: <code>: <message>` and exits with 1, so the
installation (or the next restart) decides. `runs` asks again before every deployment: `kagent_open` rejects it, and
`kagent_unreachable` postpones it like any other unreachable kagent.

`POST /api/v1/organizations/{id}/statute/reapply` (owner only; body `{base_version, reason}`) saves the latest version
again as it is, as the next version, with its own deployment: it is how the statute is made to be prepared afresh after
kagent or its guest were updated, so call it once kagent has finished preparing the templates again. The latest version
must be in force (409 `not_in_force`, with its state, otherwise: wait for a pending one, retry a rejected one) and
`base_version` must be it (409 `stale_proposal`); two calls at once let one through.

The Kubernetes permissions of `runs`: in the namespace of kagent, `create`, `patch`, `delete`, `list` and `watch` on
`agents`, `sandboxtemplates` and `egresspolicies` (an object is written with a server-side apply, which needs `create` to
make it and `patch` to change it; no single object is read, so no `get`); `get` on `services`, in the namespaces of
`KOMPANY_INTERNAL_ORIGINS` only; no permission on `Secret`s.

A tool is shown to the model as `<extension>__<tool>` (`github__get_issue`), at most 48 characters, because some providers
refuse a dot and a harness prefixes the name; the catalog refuses a tool whose name would be longer, and an input schema
that is not a valid JSON Schema (draft 2020-12) or refers to anything outside itself: the core never downloads a schema.
`kompany.mcp` decides whether a call may go through, on the statute
approved now: the tool must be in the revision of the session and still granted to the agent in its phase; then come its
class (`forbidden` is not granted, `approval` is refused until approvals are recorded), the arguments against the
input schema, the values a rule allows (compared as canonical JSON, so `true` is not `1`) and the caps, each a moving
window of 1 hour, 24 hours, 7 days or 30 days over the admitted calls of the organization, counted under a lock so
two calls at once cannot both take the last place. The first check that fails decides. Every decision, admitted or
refused with its code, is a row of `tool_call`; the arguments are never stored nor logged, only their hash.

`kompany mcp` serves those tools to the agents at `POST /mcp`, as a stateless MCP server: every request carries the token
kagent signed for the session, and the process keeps no MCP session. It applies the migrations, then needs
`KOMPANY_DATABASE_URL`, `KOMPANY_MCP_LISTEN` (`host:port`), `KOMPANY_IDP_ISSUER` and `KOMPANY_IDP_JWKS_URL` (both
`https://`), `KOMPANY_IDP_CA_FILE` (the CA that vouches for the identity provider, read again at every fetch of the keys),
`KOMPANY_MCP_AUDIENCE` (the audience a token must name; not one of kagent's own, `kagent-agent-info` and
`kagent-runtime`), `KOMPANY_KAGENT_GRPC_ADDRESS` (`host:port`), `KOMPANY_KAGENT_GRPC_TIMEOUT` (whole seconds, 1 to 30),
`KOMPANY_KAGENT_MCP_TIMEOUT` (whole seconds, 1 to 3600: the `timeout` of the `RemoteMCPServer` that names the core,
which kagent takes as 30 when it is not written) and the variables of the extensions above, because it judges the
origins and applies the limits at every call. `KOMPANY_EXTENSION_MAX_TIMEOUT` must be at least 7 seconds less than
`KOMPANY_KAGENT_MCP_TIMEOUT` (5 to prepare the sandbox, 1 to start the process and read its answer, 1 to answer), or the
process does not start. `api` and `runs` read none of the variables that are only `mcp`'s. The HTTP layer refuses, before the body is
read, any path but `/mcp` (404 `not_found`), any method but POST (405 `method_not_allowed`), a missing, repeated or
malformed `Authorization: Bearer` header or a token that is not valid (401 `unauthenticated`: ES256 or ES384, the issuer, the
audience, the expiry), and answers 503 `keys_unavailable` when the keys of the issuer cannot be read; a body over
524288 bytes is 413. Everything else is an MCP answer. Who calls is asked of kagent again at every request (a gRPC
call with the same token), so a deleted session stops passing at once; when that cannot be known, `tools/list` is a
JSON-RPC error with `data.code` (`identity_unreachable`, which is worth retrying, `unknown_identity`, `unknown_revision`)
rather than an empty list, and `tools/call` is a result in error with the same code. A refusal of admission is also a
result in error, `{"code", "message"}` and, when they apply, the `parameter` or the `period`, as text and as structured
content; any other failure is the JSON-RPC error `internal_error`, whose text says nothing of its cause, which is
logged. A call is recorded and committed before the extension runs, so a slow tool holds no lock nor connection. The
process must be reachable only from kagent: the gRPC channel to kagent is in the clear, as kagent serves it, and the
token reaches `kompany mcp` the same way.

An admitted call runs only the version of the extension that the deployment in force checked: while the version the
statute now pins is being prepared, or was rejected, the answer is `tool_unavailable`, to try again later. Every call has
`KOMPANY_KAGENT_MCP_TIMEOUT` less one second from the arrival of its request. Tools run in 20 places of their own, apart
from the threads that serve the other requests; with all of them taken a call is answered at once with
`extension_unreachable`. The tool's time is the manifest's timeout, and the size of its texts the manifest's maximum,
both lowered to the installation's. In order:

1. every origin of the manifest is judged again with the installation's list;
2. the sandbox of the session is asked of kagent (`CreateSandbox`): the `request_id` is a hash of the session, the
   checked revision, the template and the half hour, and the sandbox lives an hour, so the calls of a session share one
   without the core keeping any state, and two sessions never do. It is the only request the core repeats, when kagent
   answers that another call is making that sandbox;
3. the sandbox must be of the checked revision, its `SandboxTemplate` must list the policy of the manifest and no other
   (none when the manifest has no egress: the list is not part of the revision, and a policy added to it opens the
   sandboxes already running), and the `EgressPolicy` must be the one `runs` writes. kagent has no call that reads one
   template, so the templates of the namespace are listed. A change made between this and the call is not seen;
4. the request is written to a new file of the sandbox, which stays there, readable by `root` only, until the sandbox
   expires (the guest cannot delete a file), and `/kompany/bridge call` runs once. Everything up to here must be done early
   enough to leave the tool its whole time.

The texts of the tool are the answer, each a content of its own; a last one says how many non-textual contents were left
out, or that the tool gave none. A call that fails answers with one of these codes and a fixed sentence of the core
(`tool_failed` with the tool's own texts):

| Code | Meaning | Try again |
|---|---|---|
| `tool_unavailable` | the version of the extension is not in force yet | later |
| `extension_unreachable` | kagent or the sandbox do not answer, there was no time to prepare it, or no place was free | yes; when the tool may have run, the message says to check first |
| `extension_changed` | the revision, the policies of the template or the egress policy are not the approved ones | no, the owner acts |
| `origin_not_allowed` | the installation no longer allows an origin of the manifest | no, the installer acts |
| `tool_timeout` | the tool took longer than its time | the agent's choice |
| `response_too_large` | the answer is larger than allowed | with a narrower request |
| `unsupported_content` | the answer holds nothing but non-textual contents | no |
| `extension_failed` | the bridge or the server ended without a valid answer, or the arguments cannot be written as JSON | no |
| `tool_failed` | the tool answered with an error of its own | as its text says |

The guest sends the output of a process in one message and gRPC takes at most 4 MiB in one, so an answer beyond about
4 MiB is `response_too_large` even where the installation concedes more. Each execution logs one line (organization,
extension, version, tool, outcome); a failure also logs, quoted, what the bridge, the standard error of the process or
kagent said (an error when the bridge refuses the request, which is a fault of the core). The core never logs arguments,
texts of the tools or tokens; what a server itself writes in its errors is logged as it is.

The gRPC clients are built on the protos of `kagent/`: `agent_identity.proto` and `kagent_api.proto` (sandboxes,
egress policies and sandbox templates), copied from kagent v1.0.2, and `guest.proto`, copied from agent-substrate/env at
`0d359ea73823`; the last two are trimmed to what the core calls. Their `_pb2.py` modules are generated with
`grpcio-tools`, and a test fails when one differs. To regenerate them after changing a proto, in the test image (built first, so that its log does not end up in the files):

```
docker compose -f core/compose.test.yml build tests
for name in agent_identity kagent_api guest; do
  docker compose -f core/compose.test.yml run --rm --no-deps -T tests sh -c \
    "cd src/kompany/kagent && python -m grpc_tools.protoc -I. --python_out=. $name.proto && cat ${name}_pb2.py" \
    > core/src/kompany/kagent/${name}_pb2.py
done
```

A request body is at most 524288 bytes, whatever the route: a larger one is refused with 413 `request_too_large`, by its
declared length before it is read and, when there is none or it is false, by counting what arrives. A statute document
is at most 262144 bytes of canonical JSON.

`/api/v1` becomes stable with the first release. Until then a published route may still be corrected; after it, the
contract only grows within a major version.
