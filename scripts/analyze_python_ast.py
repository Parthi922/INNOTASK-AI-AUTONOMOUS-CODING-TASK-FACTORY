#!/usr/bin/env python3
"""
Real Python AST repository analyzer for Click.
Walks src/click and tests directories, extracts modules, classes, methods,
functions, decorators, signatures, docstrings, __all__ exports, and existing tests.
"""
import ast
import json
import os
import sys
from pathlib import Path


def format_annotation(node):
    if node is None:
        return None
    try:
        return ast.unparse(node)
    except Exception:
        return None


def format_signature(fn_node):
    args = []
    posonly = getattr(fn_node.args, "posonlyargs", [])
    regular = fn_node.args.args
    all_pos = posonly + regular
    defaults = [None] * (len(all_pos) - len(fn_node.args.defaults)) + list(fn_node.args.defaults)

    for idx, (arg, default) in enumerate(zip(all_pos, defaults)):
        part = arg.arg
        ann = format_annotation(arg.annotation)
        if ann:
            part += f": {ann}"
        if default is not None:
            try:
                part += f" = {ast.unparse(default)}"
            except Exception:
                part += " = ..."
        args.append(part)
        if posonly and idx == len(posonly) - 1:
            args.append("/")

    if fn_node.args.vararg:
        part = f"*{fn_node.args.vararg.arg}"
        ann = format_annotation(fn_node.args.vararg.annotation)
        if ann:
            part += f": {ann}"
        args.append(part)
    elif fn_node.args.kwonlyargs:
        args.append("*")

    for kwarg, default in zip(fn_node.args.kwonlyargs, fn_node.args.kw_defaults):
        part = kwarg.arg
        ann = format_annotation(kwarg.annotation)
        if ann:
            part += f": {ann}"
        if default is not None:
            try:
                part += f" = {ast.unparse(default)}"
            except Exception:
                part += " = ..."
        args.append(part)

    if fn_node.args.kwarg:
        part = f"**{fn_node.args.kwarg.arg}"
        ann = format_annotation(fn_node.args.kwarg.annotation)
        if ann:
            part += f": {ann}"
        args.append(part)

    ret = format_annotation(fn_node.returns)
    sig = f"({', '.join(args)})"
    if ret:
        sig += f" -> {ret}"
    return sig


def extract_all_exports(tree):
    exports = []
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "__all__":
                    if isinstance(node.value, (ast.List, ast.Tuple)):
                        for elt in node.value.elts:
                            if isinstance(elt, ast.Constant) and isinstance(elt.value, str):
                                exports.append(elt.value)
    return exports


def analyze_python_file(path: Path, repo_root: Path):
    source = path.read_text(encoding="utf-8", errors="replace")
    tree = ast.parse(source, filename=str(path))
    rel = str(path.relative_to(repo_root))
    lines = len(source.splitlines())
    classes = []
    functions = []
    imports = []

    for node in tree.body:
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.append(alias.name)
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            imports.append(mod)
        elif isinstance(node, ast.ClassDef):
            methods = []
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    methods.append({
                        "name": item.name,
                        "signature": format_signature(item),
                        "line": item.lineno,
                        "is_public": not item.name.startswith("_"),
                        "decorators": [ast.unparse(d) for d in item.decorator_list] if item.decorator_list else [],
                    })
            classes.append({
                "name": node.name,
                "bases": [ast.unparse(b) for b in node.bases],
                "line": node.lineno,
                "docstring": (ast.get_docstring(node) or "").splitlines()[0] if ast.get_docstring(node) else "",
                "methods": methods,
            })
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            functions.append({
                "name": node.name,
                "signature": format_signature(node),
                "line": node.lineno,
                "is_public": not node.name.startswith("_"),
                "docstring": (ast.get_docstring(node) or "").splitlines()[0] if ast.get_docstring(node) else "",
                "decorators": [ast.unparse(d) for d in node.decorator_list] if node.decorator_list else [],
            })

    return {
        "path": rel,
        "lines": lines,
        "exports": extract_all_exports(tree),
        "imports": sorted(set(i for i in imports if i)),
        "classes": classes,
        "functions": functions,
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing repo path"}))
        sys.exit(1)

    repo_root = Path(sys.argv[1]).resolve()
    src_dir = repo_root / "src" / "click"
    if not src_dir.exists():
        src_dir = repo_root / "click"
    tests_dir = repo_root / "tests"

    modules = []
    public_apis = []
    if src_dir.exists():
        for py_file in sorted(src_dir.rglob("*.py")):
            info = analyze_python_file(py_file, repo_root)
            modules.append(info)
            for cls in info["classes"]:
                if not cls["name"].startswith("_"):
                    public_apis.append({
                        "symbol": cls["name"],
                        "kind": "class",
                        "module": info["path"],
                        "signature": f"class {cls['name']}({', '.join(cls['bases'])})",
                        "methods": [m["name"] for m in cls["methods"] if m["is_public"]],
                    })
            for fn in info["functions"]:
                if fn["is_public"]:
                    public_apis.append({
                        "symbol": fn["name"],
                        "kind": "function",
                        "module": info["path"],
                        "signature": f"def {fn['name']}{fn['signature']}",
                    })

    test_files = []
    if tests_dir.exists():
        for py_file in sorted(tests_dir.rglob("test_*.py")):
            info = analyze_python_file(py_file, repo_root)
            test_names = [f["name"] for f in info["functions"] if f["name"].startswith("test_")]
            for cls in info["classes"]:
                for m in cls["methods"]:
                    if m["name"].startswith("test_"):
                        test_names.append(f"{cls['name']}::{m['name']}")
            test_files.append({
                "path": info["path"],
                "lines": info["lines"],
                "test_count": len(test_names),
                "test_names": test_names[:60],
            })

    total_files = sum(1 for _ in repo_root.rglob("*") if _.is_file() and ".git" not in _.parts)
    result = {
        "language": "Python",
        "test_framework": "pytest",
        "total_files": total_files,
        "source_modules": modules,
        "public_apis": public_apis,
        "test_files": test_files,
        "summary": {
            "module_count": len(modules),
            "class_count": sum(len(m["classes"]) for m in modules),
            "function_count": sum(len(m["functions"]) for m in modules),
            "public_api_count": len(public_apis),
            "test_file_count": len(test_files),
            "total_test_cases": sum(t["test_count"] for t in test_files),
        },
    }
    print(json.dumps(result))


if __name__ == "__main__":
    main()
