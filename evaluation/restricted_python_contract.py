"""Internal service contract for the restricted numerical evaluator.

No network listener, credentials, files, arbitrary execution, or paid inference.
A future private service adapter may call handle_request only after authenticating
the originating BOR AI user and applying per-user and global quota controls.
"""
import json
from restricted_python_analysis import analyze, Rejected, MAX_SOURCE

MAX_BODY = 8192
MAX_RESPONSE = 65536


def handle_request(body):
    if type(body) is not bytes or len(body) > MAX_BODY:
        return 413, {"error": "request_too_large"}
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeError, ValueError, RecursionError):
        return 400, {"error": "invalid_json"}
    if type(data) is not dict or set(data) != {"source"}:
        return 400, {"error": "invalid_request"}
    source = data["source"]
    if type(source) is not str:
        return 400, {"error": "invalid_source"}
    try:
        size = len(source.encode("utf-8"))
    except UnicodeError:
        return 400, {"error": "invalid_source"}
    if size > MAX_SOURCE:
        return 413, {"error": "source_too_large"}
    try:
        result = analyze(source)
    except Rejected:
        return 422, {"error": "unsupported_or_out_of_bounds"}
    if len(json.dumps(result).encode("utf-8")) > MAX_RESPONSE:
        return 422, {"error": "output_too_large"}
    return 200, result


def self_test():
    checks = [
        (b'{"source":"print(1/3+1/6)"}', 200, {"mode":"restricted-numeric-python","outputs":["1/2"]}),
        (b'{"source":"import os"}', 422, {"error":"unsupported_or_out_of_bounds"}),
        (b'{"source":"print(1/0)"}', 422, {"error":"unsupported_or_out_of_bounds"}),
        (b'{"source":null}', 400, {"error":"invalid_source"}),
        (b'{"source":"print(1)","extra":true}', 400, {"error":"invalid_request"}),
        (b'{"source":"\\ud800"}', 400, {"error":"invalid_source"}),
        (b'not json', 400, {"error":"invalid_json"}),
        (b'x'*(MAX_BODY+1), 413, {"error":"request_too_large"}),
        (json.dumps({"source":" "*(MAX_SOURCE+1)}).encode(), 413, {"error":"source_too_large"}),
    ]
    for body,status,expected in checks:
        assert handle_request(body)==(status,expected)
    # JSON decoder recursion behavior differs by Python version; rejection is the contract.
    assert handle_request(b'['*3000+b']'*3000)[0]==400
    assert handle_request(b'{"source":"x=5"}')[0]==200
    assert handle_request(b'{"source":"print(x)"}')[0]==422
    print(json.dumps({"passed":len(checks)+3,"failed":0,"mode":"offline-service-contract"}))


if __name__ == "__main__":
    self_test()
