"""Candidate adapter for Cloudflare Python Workers; not deployed.
Only trusted callers with an explicit service binding can call analyze_numeric.
Caller must enforce authenticated per-user and global quota before invoking.
No user-supplied Python is executed; the bounded AST evaluator parses it.
"""
import json
from workers import WorkerEntrypoint, Response
from restricted_python_contract import handle_request, MAX_BODY


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        # Deliberately no HTTP execution endpoint.
        return Response("Not found", status=404)

    async def analyze_numeric(self, request_json):
        if not isinstance(request_json, str) or len(request_json) > MAX_BODY:
            return json.dumps({"status": 413, "result": {"error": "request_too_large"}})
        try:
            body = request_json.encode("utf-8")
        except UnicodeError:
            return json.dumps({"status": 400, "result": {"error": "invalid_json"}})
        status, result = handle_request(body)
        return json.dumps({"status": status, "result": result}, separators=(",", ":"))
