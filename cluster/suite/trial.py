"""What the suite does to the installation: the owner's requests to Kompany and a person's messages to an agent."""
import json
import ssl
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from kompany.kagent import object_name
from kompany.kagent.credential import core_token

ACCOUNT = Path("/var/run/secrets/kubernetes.io/serviceaccount")
API = "http://api.kompany.svc.cluster.local:8000/api/v1"
KAGENT = "http://kagent-controller.kagent.svc.cluster.local:8083"
ORIGIN = "http://origin.trial.svc.cluster.local:8080"
# The installation is disposable and so is its owner.
OWNER = {"email": "owner@example.com", "password": "owner of a trial only"}
DEPLOY_SECONDS = 120
# How long kagent waits for a tool of the core.
TOOL_SECONDS = 30


class Kubernetes:
    """The few requests the suite needs, with the ServiceAccount of its pod."""

    def __init__(self) -> None:
        self._client = httpx.Client(
            base_url="https://kubernetes.default.svc",
            verify=ssl.create_default_context(cafile=str(ACCOUNT / "ca.crt")),
            headers={"Authorization": f"Bearer {(ACCOUNT / 'token').read_text()}"},
            timeout=30,
        )

    def setup_code(self) -> str:
        """The code `api` prints when it starts and there is no owner."""
        pods = self._get("/api/v1/namespaces/kompany/pods", labelSelector="app=api").json()["items"]
        (running,) = [pod for pod in pods if "deletionTimestamp" not in pod["metadata"]]
        log = self._get(f"/api/v1/namespaces/kompany/pods/{running['metadata']['name']}/log").text
        return next(line.rsplit(" ", 1)[1] for line in log.splitlines() if line.startswith("Create the owner"))

    def create_secret(self, name: str, values: dict[str, str]) -> None:
        body = {"metadata": {"name": name}, "stringData": values}
        self._client.post("/api/v1/namespaces/kagent/secrets", json=body).raise_for_status()

    def _get(self, path: str, **params: str) -> httpx.Response:
        return self._client.get(path, params=params).raise_for_status()


class Owner:
    """The owner of the installation, over the public API."""

    def __init__(self, kubernetes: Kubernetes) -> None:
        self._client = httpx.Client(timeout=30)
        if not self._client.get(f"{API}/setup").raise_for_status().json()["owner_exists"]:
            body = OWNER | {"name": "Owner", "code": kubernetes.setup_code()}
            self._client.post(f"{API}/setup", json=body).raise_for_status()
        session = self.send("POST", "/sessions", OWNER | {"transport": "bearer"})
        self._client.headers["Authorization"] = f"Bearer {session['token']}"

    def send(self, method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        response = self._client.request(method, f"{API}{path}", json=body)
        assert response.is_success, f"{method} {path}: {response.status_code} {response.text}"
        return response.json()

    def find(self, path: str) -> dict[str, Any] | None:
        """What is at `path`, or None while it is not there: `runs` writes a deployment a little after the approval."""
        response = self._client.get(f"{API}{path}")
        return None if response.status_code == 404 else response.raise_for_status().json()

    def register(self, manifest: dict[str, Any]) -> None:
        """A version never changes, so finding it there from an earlier run is as good as writing it."""
        response = self._client.post(f"{API}/extensions", json=manifest)
        assert response.is_success or response.status_code == 409, response.text


class Company:
    """An organization of its own for the tests of a module, so that runs do not meet."""

    def __init__(self, owner: Owner, name: str) -> None:
        self._owner = owner
        self.id = owner.send("POST", "/organizations", {"name": f"{name} {uuid.uuid4().hex[:8]}"})["id"]
        self.version: int | None = None

    def secret_name(self, extension: str) -> str:
        return object_name(self.id, extension)

    def approve(self, statute: dict[str, Any]) -> None:
        body = {"document": statute, "base_version": self.version, "reason": "trial"}
        self.version = self._owner.send("PUT", f"/organizations/{self.id}/statute", body)["version"]

    def deployed(self) -> dict[str, Any]:
        """The deployment of the version just approved, once kagent runs it."""
        end = time.monotonic() + DEPLOY_SECONDS
        while True:
            found = self._owner.find(f"/organizations/{self.id}/statute/versions/{self.version}/deployment")
            if found is not None and found["state"] == "in_force":
                return found
            assert (found is None or found["state"] != "rejected") and time.monotonic() < end, found
            time.sleep(1)

    def agent(self, deployment: dict[str, Any], agent_id: str) -> str:
        (name,) = [each["kagent_name"] for each in deployment["agents"] if each["agent_id"] == agent_id]
        return name


@dataclass(frozen=True)
class Turn:
    """What an agent did with a script: the tools it was offered and what each call gave back."""

    session: str
    offered: list[str]
    results: list[str]
    seconds: float


def call(name: str, **arguments: Any) -> dict[str, Any]:
    return {"name": name, "arguments": arguments}


def ask(agent: str, *steps: list[dict[str, Any]], session: str | None = None) -> Turn:
    """Have the model of `agent` follow `steps`, each a list of calls made at once, in `session` or in a new one."""
    message = {
        "messageId": str(uuid.uuid4()),
        "role": "ROLE_USER",
        "parts": [{"text": json.dumps({"trial": steps}, separators=(",", ":"))}],
    }
    if session is not None:
        message["contextId"] = session
    began = time.monotonic()
    response = httpx.post(
        f"{KAGENT}/agents/kagent/{agent}",
        json={"jsonrpc": "2.0", "id": 1, "method": "SendMessage", "params": {"message": message}},
        headers={"Authorization": f"Bearer {core_token(datetime.now(UTC), 600)}", "A2A-Version": "1.0"},
        timeout=300,
    )
    seconds = time.monotonic() - began
    assert response.is_success, f"{response.status_code} {response.text}"
    body = response.json()
    assert "error" not in body, body
    task = body["result"]["task"]
    assert task["status"]["state"] == "TASK_STATE_COMPLETED", task["status"]
    answer = "".join(part.get("text", "") for artifact in task["artifacts"] for part in artifact["parts"])
    report = json.loads(answer[answer.index('{"offered"'):])
    return Turn(task["contextId"], report["offered"], [_text(result) for result in report["results"]], seconds)


def _text(result: str) -> str:
    """The text of a tool that worked, which kagent gives the model inside an object; anything else as it came."""
    try:
        document = json.loads(result)
    except ValueError:
        return result
    return document["output"] if isinstance(document, dict) and document.keys() == {"output"} else result
