# Kompany on a real kagent

The trial of the whole path: an approved statute becomes agents in kagent, an agent calls a tool, and the call goes
through admission, a sandbox and the bridge to a server and back. It runs on request and never in CI: it needs a machine of
its own and takes a few minutes.

These manifests exist for the trial only. Passwords are written in them and the database is not kept: they are **not** how
Kompany is installed.

## Run it

On a Mac with OrbStack; everything else is installed inside the machine. It wants about 5 GB of memory while it runs.

    orb create ubuntu:noble kompany-prova
    tar c -C cluster machine.sh kagent.yaml | orb -m kompany-prova -u root sh -c 'mkdir -p /root/cluster && tar x -C /root/cluster'
    orb -m kompany-prova -u root sh /root/cluster/machine.sh    # k3s, helm, kagent: about three minutes, once
    cluster/run.sh kompany-prova                                # images, Kompany, suite: about three minutes
    cluster/open.sh kompany-prova                               # after run.sh: `runs` and `mcp` refuse an open kagent

`run.sh` ends with the exit code of the suite. No image is published: the images of extensions go to a registry inside the
machine, at an address of the cluster that its runtime accepts without TLS.

A session keeps its sandbox for up to an hour, so after a few runs the worker has no room and calls answer
`extension_unreachable`. To free it: `kubectl -n kagent rollout restart deployment/kagent-default`.

## What is there

| Path | What it is |
|---|---|
| `machine.sh`, `kagent.yaml` | The versions of k3s, helm and kagent, and the settings of kagent |
| `kompany.yaml` | Kompany's three processes, PostgreSQL, their permissions, and who may reach `mcp` and kagent |
| `trial.yaml` | The registry, the model and the origin |
| `suite.yaml`, `suite/` | The tests, which run in the cluster |
| `fakes/model.py` | A model that follows the script written in the prompt |
| `fakes/origin.py` | A service that says which credential it received, as a hash |
| `fakes/extension.py` | An extension that looks around from inside its sandbox |
| `github/` | GitHub's own MCP server as an extension; the suite only has its tools checked, without a token |

## The settings of kagent that Kompany needs

- `config.server.auth.mode: trusted-proxy`: otherwise the shell of an agent is an administrator of kagent, and `runs` and
  `mcp` refuse to start.
- `config.sandboxes.guestImage`, with a digest: kagent leaves it empty, and then no sandbox is ever prepared.
- `config.sandboxes.cpu` and `memory`: what each session of each extension holds for up to an hour. By default a whole CPU
  and 1 GiB.
- The two NetworkPolicies of `kompany.yaml`: kagent and `mcp` believe the identity that the gateway writes, so nobody may
  reach them another way.
