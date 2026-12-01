"""Restricted numerical Python syntax evaluator, NOT a general Python sandbox.

Offline prototype: no dynamic code execution, imports from submitted code, I/O,
attributes, loops, network, object introspection or third-party packages.
Do not expose this module as a public service until separately integrated and reviewed.
"""
import ast
import json
import operator
import sys
from fractions import Fraction

MAX_SOURCE = 4096
MAX_NODES = 256
MAX_DEPTH = 16
MAX_ITEMS = 64
MAX_BITS = 120
MAX_OUTPUTS = 16
MAX_NAMES = 16
FUNCTIONS = frozenset(("sum", "mean", "min", "max", "len", "abs", "print"))
OPS = {ast.Add: operator.add, ast.Sub: operator.sub,
       ast.Mult: operator.mul, ast.Div: operator.truediv,
       ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod}


class Rejected(ValueError):
    pass


def bounded(value):
    if type(value) is int:
        value = Fraction(value)
    if not isinstance(value, Fraction):
        raise Rejected("number required")
    if max(value.numerator.bit_length(), value.denominator.bit_length()) > MAX_BITS:
        raise Rejected("numeric limit")
    return value


def display(value):
    if isinstance(value, tuple):
        return [display(item) for item in value]
    return str(bounded(value))


def analyze(source):
    if not isinstance(source, str) or len(source.encode("utf-8")) > MAX_SOURCE:
        raise Rejected("source limit")
    try:
        tree = ast.parse(source, mode="exec")
    except (SyntaxError, ValueError, RecursionError, OverflowError):
        raise Rejected("invalid syntax") from None
    if sum(1 for _ in ast.walk(tree)) > MAX_NODES:
        raise Rejected("syntax limit")
    names = {}
    outputs = []

    def expr(node, depth=0):
        if depth > MAX_DEPTH:
            raise Rejected("nesting limit")
        def sub(n):
            return expr(n, depth + 1)
        if isinstance(node, ast.Constant) and type(node.value) is int:
            return bounded(node.value)
        if isinstance(node, ast.Name) and node.id in names:
            return names[node.id]
        if isinstance(node, ast.List):
            if len(node.elts) > MAX_ITEMS:
                raise Rejected("list limit")
            return tuple(bounded(sub(n)) for n in node.elts)
        if isinstance(node, ast.UnaryOp) and type(node.op) in (ast.UAdd, ast.USub):
            n = bounded(sub(node.operand))
            return bounded(-n if isinstance(node.op, ast.USub) else n)
        if isinstance(node, ast.BinOp) and type(node.op) in OPS:
            a, b = bounded(sub(node.left)), bounded(sub(node.right))
            try:
                return bounded(OPS[type(node.op)](a, b))
            except ZeroDivisionError:
                raise Rejected("division by zero") from None
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            name = node.func.id
            if name not in FUNCTIONS - {"print"} or node.keywords or len(node.args) != 1:
                raise Rejected("function not allowed")
            v = sub(node.args[0])
            if name == "abs":
                return bounded(abs(bounded(v)))
            if not isinstance(v, tuple):
                raise Rejected("numeric list required")
            if name == "len":
                return bounded(len(v))
            if name in ("mean", "min", "max") and not v:
                raise Rejected("empty list")
            if name == "min":
                return min(v)
            if name == "max":
                return max(v)
            total = Fraction(0)
            for n in v:
                total = bounded(total + n)
            return bounded(total / len(v)) if name == "mean" else total
        raise Rejected("expression not allowed")

    for stmt in tree.body:
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            name = stmt.targets[0].id
            if (not name.isascii() or len(name) > 32 or name.startswith("_") or
                    name in FUNCTIONS or (name not in names and len(names) >= MAX_NAMES)):
                raise Rejected("variable not allowed")
            names[name] = expr(stmt.value)
        elif isinstance(stmt, ast.Expr):
            node = stmt.value
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and
                    node.func.id == "print" and not node.keywords and len(node.args) == 1):
                node = node.args[0]
            if len(outputs) >= MAX_OUTPUTS:
                raise Rejected("output limit")
            outputs.append(display(expr(node)))
        else:
            raise Rejected("statement not allowed")
    return {"mode": "restricted-numeric-python", "outputs": outputs}


def self_test():
    cases = [
        ("x = [4000, 30000]\nprint(sum(x)-32000)", ["2000"]),
        ("print(mean([1, 2, 3]))", ["2"]),
        ("print(1/3+1/6)", ["1/2"]),
        ("a=[12*15000,3*25000]\nprint(sum(a)-5000)", ["250000"]),
        ("print(max([1, 4, 2]))\nprint(len([1, 2]))", ["4", "2"]),
    ]
    denied = [
        "import os", "open('file')", "x.__class__", "__import__('os')",
        "print((1).__class__)", "while True: pass", "x=[i for i in range(4)]",
        "print(2**999999)", "print(1/0)", "print([1]*999999)",
        "print(1.5)", "print(sum([True]))", "print(min([]))", "print(abs([1]))",
        "def f(): pass", "print(sum(x=1))", "x=1\n" + "print(x)\n"*17,
        "print(" + "9"*150 + ")", "print(" + "1+"*300 + "1)",
        "x=" + str(list(range(65))), " " * 4097,
    ]
    for source, expected in cases:
        assert analyze(source)["outputs"] == expected, source
    for source in denied:
        try:
            analyze(source)
        except Rejected:
            continue
        raise AssertionError("unexpected acceptance: " + source[:80])
    print(json.dumps({"passed": len(cases)+len(denied), "failed": 0, "mode": "offline"}))


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    elif not sys.argv[1:]:
        try:
            raw = sys.stdin.buffer.read(MAX_SOURCE + 1)
            if len(raw) > MAX_SOURCE:
                raise Rejected("source limit")
            print(json.dumps(analyze(raw.decode("utf-8"))))
        except (Rejected, UnicodeError):
            print(json.dumps({"error": "unsupported or out-of-bounds input"}))
            sys.exit(2)
    else:
        sys.exit(2)
