"""A model that follows a script, behind the chat completions of OpenAI: no key, and the same answer every time.

The prompt holds the script: `{"trial": [[{"name": ..., "arguments": {...}}, ...], ...]}`, a list of steps, each a list
of tools to call at once. After the last step the answer is a JSON document with the tools the agent was offered and
what each call gave back, which is what the suite reads.
"""
import json
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MARK = '{"trial":'


def text(content) -> str:
    if isinstance(content, list):
        return "".join(part.get("text", "") for part in content)
    return content or ""


def answer(body: dict) -> dict:
    messages = body["messages"]
    scripts = (at for at, each in enumerate(messages) if each["role"] == "user" and MARK in text(each["content"]))
    asked = max(scripts)
    prompt = text(messages[asked]["content"])
    steps = json.JSONDecoder().raw_decode(prompt[prompt.index(MARK):])[0]["trial"]
    since = messages[asked + 1:]
    done = sum(1 for message in since if message.get("tool_calls"))
    if done < len(steps):
        calls = [
            {
                "index": at,
                "id": f"call_{uuid.uuid4().hex}",
                "type": "function",
                "function": {"name": call["name"], "arguments": json.dumps(call["arguments"])},
            }
            for at, call in enumerate(steps[done])
        ]
        return {"role": "assistant", "content": None, "tool_calls": calls}
    given = {message["tool_call_id"]: text(message["content"]) for message in since if message["role"] == "tool"}
    order = [call["id"] for message in since for call in message.get("tool_calls") or []]
    report = {
        "offered": sorted(tool["function"]["name"] for tool in body.get("tools") or []),
        "results": [given.get(each) for each in order],
    }
    return {"role": "assistant", "content": json.dumps(report)}


class Handler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        message = answer(body)
        reason = "tool_calls" if message.get("tool_calls") else "stop"
        common = {"id": f"chatcmpl-{uuid.uuid4().hex}", "created": 0, "model": body["model"]}
        usage = {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}
        self.send_response(200)
        if body.get("stream"):
            chunk = common | {"object": "chat.completion.chunk"}
            events = [
                chunk | {"choices": [{"index": 0, "delta": message, "finish_reason": None}]},
                chunk | {"choices": [{"index": 0, "delta": {}, "finish_reason": reason}]},
                chunk | {"choices": [], "usage": usage},
            ]
            payload = "".join(f"data: {json.dumps(event)}\n\n" for event in events) + "data: [DONE]\n\n"
            self.send_header("Content-Type", "text/event-stream")
        else:
            choice = {"index": 0, "message": message, "finish_reason": reason}
            payload = json.dumps(common | {"object": "chat.completion", "choices": [choice], "usage": usage})
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload.encode())))
        self.end_headers()
        self.wfile.write(payload.encode())


ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
