# Kompany web client

The browser client of the core. It lives beside the client of ai-company (`web/src`), shares its dependencies, base
components (`web/src/ui`) and styles, and speaks only `/api/v1`. The texts are in Italian, as in ai-company.

Everything runs in containers, from the root of the repository.

```
docker compose -f web/kompany/compose.test.yml run --rm --build check   # types in step with the contract, type check, unit tests
docker compose -f web/kompany/compose.test.yml run --rm --build e2e     # the built client in a browser, against a real core
docker compose -f web/kompany/compose.test.yml down -v
```

To work on it, the same core with the development server on the sources of the host, at http://localhost:5174:

```
docker compose -f web/kompany/compose.test.yml -f web/kompany/compose.dev.yml up --build web
docker compose -f web/kompany/compose.test.yml logs api     # the setup code, until there is an owner
```

The database is in memory: `down` starts over. Use `localhost` and a browser that keeps a `Secure` cookie for it without
TLS (Chrome and Firefox do, Safari does not).

## How it is organized

| Folder | What it holds |
| --- | --- |
| `src/contract` | the types generated from `core/openapi.json`, the client, failures and their texts |
| `src/session`, `src/organizations`, `src/extensions`, `src/statute`, `src/deployment` | one area of the API each: its queries in one file, and its pages |
| `src/shell` | the frame of the pages |
| `src/ui` | components that know nothing of the API's areas |
| `src/routes.ts` | every address |

- `src/contract/schema.d.ts` is generated and `check` fails when it is behind the contract. To write it again:

  ```
  docker compose -f web/kompany/compose.test.yml build check
  docker compose -f web/kompany/compose.test.yml run --rm -T check \
    sh -c 'npm run -s kompany:types >&2 && cat kompany/src/contract/schema.d.ts' > web/kompany/src/contract/schema.d.ts
  ```

- The core decides and the client shows: no rule of permission or validation is computed here. A refusal is shown with
  the text of its code (`messages.ts`), or with the core's own words when the code is new.
- A statute is written in one draft (`statute/drafts.tsx`) that the tabs share and that lasts until it is saved, thrown
  away, or the session ends. The same pages show an approved version, where nothing can be changed. A choice nobody has
  made yet is null and is sent as it is: the core says what is missing and where. Something in use is taken away only
  after its uses, so that nothing else in the document changes in silence.
- The sizes of the texts (`contract/limits.ts`) are only counted; a test compares them with the contract.
- A failure to reach the core is never shown as an empty list or as a session that ended.
- Only `src/contract/client.ts` calls the network, and only `ui` and `styles` are taken from ai-company's client: a test
  (`tests/boundaries.test.ts`) fails otherwise.

An installation serves the files of `npm run kompany:build` and `/api` from the same origin, over TLS.
