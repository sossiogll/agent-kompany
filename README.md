# Kompany

> Based on Kompany — https://github.com/sossiogll/agent-kompany

Kompany runs a group of AI agents as a small organization: roles and an org chart, work in phases with a plan
someone confirms, a written policy of what each agent may do, a budget, and goals that are measured, not claimed.
The people who use it decide how their organization works and which tools it gets; Kompany decides nothing on their
behalf.

It is built on [kagent](https://github.com/kagent-dev/kagent), which runs every agent and every tool in its own
sandbox, with no network but the destinations that are allowed and with credentials that the sandbox never sees.

## How it is built

- **The core** (Python) holds what kagent does not know: organizations, phases, the policy with its versions and
  approvals, budgets, goals and an event log that cannot be rewritten unnoticed. It is the only tool server the
  agents see, and it admits every call against the policy, arguments included.
- **kagent** runs the agents and the extensions, and keeps what it already knows how to describe: which model and
  which tools an agent has in a phase, which destinations an extension may reach.
- **Extensions** are existing MCP servers, unchanged, packaged with a manifest and run in their own sandbox. What an
  extension may do is reviewed when it is installed and checked again before every run.
- **Clients** (web, mobile) talk to the core through its public API only.

## Status

The design is decided; the code is starting. Nothing here is ready to run yet.

## License

Kompany is free software under the GNU Affero General Public License, version 3 or later, with additional
attribution terms: see [`LICENSE`](LICENSE) and [`NOTICE.md`](NOTICE.md).
