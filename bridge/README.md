# kompany-bridge

> Based on Kompany — https://github.com/sossiogll/agent-kompany

License: GNU Lesser General Public License, version 3 or later (see `COPYING.LESSER` and `COPYING`).

`kompany-bridge` is a static binary that calls one tool of an MCP server, for Kompany's core. An extension copies it
next to its server; the core runs it inside the extension's sandbox, which has no shell and no interpreter.

    kompany-bridge call <request-file>

Any other use prints a usage message on stderr and exits with 2. Otherwise it prints one JSON document on stdout and exits
with 0 (non-zero only if stdout cannot be written). It never retries.

## What it does

1. Starts the server (`command`) on stdio, in its own process group, with the bridge's environment plus `env`
   (`env` wins). The group is always killed at the end.
2. Initializes the MCP session and reads `tools/list` through every page (at most 100 pages and 10 000 tools).
3. Compares the tool with the approved definition: `description` as a string, `input_schema` as a JSON value (key order
   does not matter, and numbers compare by value: `1.50` and `1.5` are the same). If it differs or is missing, the tool is **not** called.
4. Calls the tool with `arguments`.

Steps 1 to 4 share one deadline, `timeout_seconds`.

**The server's user.** If the bridge runs as root, the server runs as uid and gid 65534, with no supplementary groups,
and with `HOME` and its working directory in a new temporary directory it owns, removed at the end. Otherwise the server
runs as the bridge's own user (same directory). *Why:* the sandbox starts processes as root in whatever image the
extension uses, and the image guarantees nothing else. The server's executable must be readable and executable by 65534.

## Request

A JSON document of at most 1 MiB. Unknown, missing or mistyped fields are refused.

    {
      "schema": 1,
      "command": ["/server/github-mcp-server", "stdio", "--read-only"],
      "env": {"NAME": "value"},
      "tool": {"name": "get_file_contents", "description": "…", "input_schema": {"type": "object"}},
      "arguments": {"owner": "x"},
      "timeout_seconds": 20,
      "max_response_bytes": 262144
    }

- `command`: the server and its arguments; not empty.
- `env`: variables added to the server's environment.
- `tool`: the definition the owner approved.
- `arguments`: a JSON object passed to the tool.
- `timeout_seconds`, `max_response_bytes`: positive limits for the whole call and for the total size of the response texts.

## Outcome

    {"schema": 1, "outcome": "ok", "text": ["…"], "omitted": 0, "detail": ""}

- `text`: for `ok` and `tool_failed`, the response's text contents and textual embedded resources, in order. Empty otherwise.
- `omitted`: how many non-textual contents (images, audio, binary resources, links) were left out.
- `detail`: one line for the core's log, never for the model: at most 8 KiB, never the arguments or the response text;
  it may carry the last 4 KiB of the server's stderr. `structuredContent` is ignored.

| `outcome` | Meaning |
|---|---|
| `ok` | The tool answered. A response with no content at all gives an empty `text`. |
| `tool_failed` | The tool answered with `isError`; `text` holds its message. |
| `unsupported_content` | The response has non-textual contents and no text. |
| `extension_changed` | The tool is missing or differs from the approved definition; it was not called. |
| `extension_failed` | The server could not be started, closed, spoke badly, or listed more than the limits. |
| `tool_timeout` | `timeout_seconds` passed; the server was stopped. |
| `response_too_large` | The texts add up to more than `max_response_bytes`. |
| `invalid_request` | The request file is unreadable or invalid. A fault of the core, not of the extension. |

## In an extension's image

    FROM <bridge image> AS bridge
    FROM <the extension's original image>
    COPY --from=bridge /kompany-bridge /kompany/bridge

Publishing the bridge image is not part of this repository yet; build it locally with `docker build bridge`.

## Build and test

From the repository root, in containers only:

    docker build --target test bridge   # gofmt, go vet, go test -race, as root
    docker build bridge                 # the image with only /kompany-bridge

The tests start this same test binary as a fake MCP server and run the bridge from the request file to stdout.
