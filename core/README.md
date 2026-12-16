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
