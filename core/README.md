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

A request body is at most 524288 bytes, whatever the route: a larger one is refused with 413 `request_too_large`, by its
declared length before it is read and, when there is none or it is false, by counting what arrives. A statute document
is at most 262144 bytes of canonical JSON.

`/api/v1` becomes stable with the first release. Until then a published route may still be corrected; after it, the
contract only grows within a major version.
