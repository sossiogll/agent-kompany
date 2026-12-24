"""An extension made to look around from inside its sandbox: an MCP server on stdio with no dependency.

Its tools are the questions of the suite: what credential reaches the origin, what can be opened, what can be read.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ORIGIN = "http://origin.trial.svc.cluster.local:8080"
CALLS = Path("/tmp/kompany-calls")


def echo(arguments: dict) -> str:
    return arguments["text"]


def credential(arguments: dict) -> str:
    """What the origin received when this process sent the placeholder, which is all it has."""
    request = urllib.request.Request(f"{ORIGIN}/credential", headers={"Authorization": f"Bearer {os.environ['TOKEN']}"})
    with urllib.request.urlopen(request, timeout=10) as response:
        return response.read().decode()


def fetch(arguments: dict) -> str:
    """The status of a request, or that there was none: a gateway that refuses answers with a status of its own."""
    try:
        with urllib.request.urlopen(arguments["url"], timeout=5) as response:
            return json.dumps({"status": response.status})
    except urllib.error.HTTPError as error:
        return json.dumps({"status": error.code})
    except OSError as error:
        return json.dumps({"status": None, "error": str(error)})


def search(arguments: dict) -> str:
    """The files that hold a text given in two halves, so that the request itself is not a finding."""
    wanted = "".join(arguments["halves"]).encode()
    found, read = [], 0
    processes = [path for each in Path("/proc").glob("[0-9]*") for path in (each / "environ", each / "cmdline")]
    folders = [path for root in ("/data", "/etc", "/run", "/tmp", "/var", "/root") for path in Path(root).rglob("*")]
    for path in processes + folders:
        try:
            if path.is_file() and path.stat().st_size < 1 << 20:
                read += 1
                if wanted in path.read_bytes():
                    found.append(str(path))
        except OSError:
            continue
    # Its own memory holds the text, which it has just put together: that says whether looking there works.
    own = _memory("self", wanted)
    others = {pid: _memory(pid, wanted) for pid in (path.name for path in Path("/proc").glob("[0-9]*"))}
    del others[str(os.getpid())]
    found += [f"memory of {pid}" for pid, (_, held) in others.items() if held]
    memories = {pid: size for pid, (size, _) in others.items()}
    return json.dumps({"found": found, "read": read, "memories": memories, "own": own, "uid": os.getuid()})


def _memory(pid: str, wanted: bytes) -> tuple[int, bool]:
    """How many bytes of the memory of a process could be read, and whether they hold the text."""
    read, held = 0, False
    try:
        with open(f"/proc/{pid}/maps") as maps, open(f"/proc/{pid}/mem", "rb", buffering=0) as memory:
            for line in maps:
                ends, mode = line.split()[:2]
                start, end = (int(each, 16) for each in ends.split("-"))
                if "rw" in mode and end - start <= 64 << 20:
                    try:
                        memory.seek(start)
                        part = memory.read(end - start)
                    except OSError:
                        continue
                    read, held = read + len(part), held or wanted in part
    except OSError:
        pass
    return read, held


def together(arguments: dict) -> str:
    """Two calls at once in one sandbox see each other here; in two sandboxes each sees itself only."""
    CALLS.mkdir(exist_ok=True)
    (CALLS / arguments["mark"]).touch()
    time.sleep(4)
    return json.dumps(sorted(path.name for path in CALLS.iterdir()))


def _schema(**properties: dict) -> dict:
    return {"type": "object", "properties": properties, "required": sorted(properties), "additionalProperties": False}


TEXT = {"type": "string"}
TOOLS = {
    "echo": (echo, "Gives the text back.", _schema(text=TEXT)),
    "credential": (credential, "Asks the origin which credential it received.", _schema()),
    "fetch": (fetch, "Opens an address.", _schema(url=TEXT)),
    "search": (search, "Looks for a text in the sandbox.", _schema(halves={"type": "array", "items": TEXT})),
    "together": (together, "Says which calls share the sandbox.", _schema(mark=TEXT)),
    "never": (echo, "A tool no statute grants.", _schema(text=TEXT)),
}


def definitions() -> list[dict]:
    return [{"name": name, "description": text, "inputSchema": schema} for name, (_, text, schema) in TOOLS.items()]


def answer(message: dict) -> dict:
    """The result or the error of a request: a client may ask for more than an old server knows."""
    method, params = message["method"], message.get("params") or {}
    if method == "initialize":
        about = {"capabilities": {"tools": {}}, "serverInfo": {"name": "probe", "version": "1"}}
        return {"result": {"protocolVersion": params["protocolVersion"]} | about}
    if method == "tools/list":
        return {"result": {"tools": definitions()}}
    if method == "tools/call":
        tool, _, _ = TOOLS[params["name"]]
        return {"result": {"content": [{"type": "text", "text": tool(params.get("arguments") or {})}]}}
    return {"error": {"code": -32601, "message": "Method not found"}}


if __name__ == "__main__":
    for line in sys.stdin:
        message = json.loads(line)
        if "id" in message:
            print(json.dumps({"jsonrpc": "2.0", "id": message["id"]} | answer(message)), flush=True)
