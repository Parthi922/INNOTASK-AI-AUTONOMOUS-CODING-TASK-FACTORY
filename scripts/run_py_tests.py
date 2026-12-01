#!/usr/bin/env python3
"""
Lightweight pytest-compatible test runner for isolated sandbox verification
when pytest is not installed in the host Python environment.
Supports pytest.raises, pytest.mark.parametrize, tmp_path, capsys, monkeypatch,
and unittest.TestCase subclasses.
"""
import contextlib
import importlib.util
import inspect
import io
import json
import os
import re
import shutil
import sys
import tempfile
import traceback
import types
import unittest
from pathlib import Path


def install_pytest_shim():
    if "pytest" in sys.modules:
        return

    pytest_mod = types.ModuleType("pytest")

    class RaisesContext:
        def __init__(self, expected_exception, match=None):
            self.expected_exception = expected_exception
            self.match = match
            self.excinfo = None

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_val, exc_tb):
            if exc_type is None:
                raise AssertionError(f"DID NOT RAISE {self.expected_exception}")
            if not issubclass(exc_type, self.expected_exception):
                return False
            if self.match is not None and not re.search(self.match, str(exc_val)):
                raise AssertionError(f"Regex pattern {self.match!r} did not match {str(exc_val)!r}")
            self.value = exc_val
            return True

    def raises(expected_exception, *args, match=None, **kwargs):
        if args:
            fn = args[0]
            with RaisesContext(expected_exception, match=match):
                fn(*args[1:], **kwargs)
            return None
        return RaisesContext(expected_exception, match=match)

    class MarkNamespace:
        def parametrize(self, argnames, argvalues):
            names = [n.strip() for n in argnames.split(",")] if isinstance(argnames, str) else list(argnames)

            def decorator(fn):
                existing = getattr(fn, "_pytest_parametrize", [])
                existing.append((names, list(argvalues)))
                fn._pytest_parametrize = existing
                return fn

            return decorator

        def skip(self, reason=""):
            def decorator(fn):
                fn._pytest_skip = reason or "skipped"
                return fn

            return decorator

        def skipif(self, condition, reason=""):
            def decorator(fn):
                if condition:
                    fn._pytest_skip = reason or "skipped"
                return fn

            return decorator

        def xfail(self, *args, **kwargs):
            if len(args) == 1 and callable(args[0]) and not kwargs:
                fn = args[0]
                fn._pytest_xfail = True
                return fn

            def decorator(fn):
                fn._pytest_xfail = True
                return fn

            return decorator

        def __getattr__(self, name):
            def generic_mark(*args, **kwargs):
                if len(args) == 1 and callable(args[0]) and not kwargs:
                    return args[0]
                return lambda fn: fn

            return generic_mark

    def fixture(*args, **kwargs):
        if args and callable(args[0]) and len(args) == 1:
            args[0]._is_pytest_fixture = True
            return args[0]

        def decorator(fn):
            fn._is_pytest_fixture = True
            return fn

        return decorator

    def fail(msg=""):
        raise AssertionError(msg or "pytest.fail called")

    def skip(msg=""):
        raise unittest.SkipTest(msg)

    class ParamSpec:
        def __init__(self, values, marks=()):
            self._is_pytest_param = True
            self.values = values if len(values) != 1 else values[0]
            self.marks = marks

    def param(*values, marks=(), id=None):
        return ParamSpec(values, marks=marks)

    class Approx:
        def __init__(self, expected, rel=1e-6, abs=1e-12):
            self.expected = expected
            self.rel = rel
            self.abs = abs

        def __eq__(self, actual):
            return __builtins__["abs"](actual - self.expected) <= max(self.rel * __builtins__["abs"](self.expected), self.abs)

    pytest_mod.raises = raises
    pytest_mod.mark = MarkNamespace()
    pytest_mod.fixture = fixture
    pytest_mod.fail = fail
    pytest_mod.skip = skip
    pytest_mod.param = param
    pytest_mod.approx = Approx
    sys.modules["pytest"] = pytest_mod


class MonkeyPatch:
    def __init__(self):
        self._undo = []

    def setattr(self, target, name, value):
        old = getattr(target, name)
        setattr(target, name, value)
        self._undo.append(lambda: setattr(target, name, old))

    def setenv(self, name, value):
        had = name in os.environ
        old = os.environ.get(name)
        os.environ[name] = str(value)
        if had:
            self._undo.append(lambda: os.environ.__setitem__(name, old))
        else:
            self._undo.append(lambda: os.environ.pop(name, None))

    def delenv(self, name, raising=True):
        had = name in os.environ
        if not had and raising:
            raise KeyError(name)
        old = os.environ.pop(name, None)
        if had:
            self._undo.append(lambda: os.environ.__setitem__(name, old))

    def undo(self):
        for fn in reversed(self._undo):
            fn()


class Capsys:
    def __init__(self, out_buf, err_buf):
        self.out_buf = out_buf
        self.err_buf = err_buf

    def readouterr(self):
        out = self.out_buf.getvalue()
        err = self.err_buf.getvalue()
        self.out_buf.seek(0)
        self.out_buf.truncate(0)
        self.err_buf.seek(0)
        self.err_buf.truncate(0)
        return types.SimpleNamespace(out=out, err=err)


def expand_params(fn):
    params = getattr(fn, "_pytest_parametrize", None)
    if not params:
        return [{}]
    combos = [{}]
    for names, values in params:
        next_combos = []
        for c in combos:
            for raw_val in values:
                val = raw_val.values if getattr(raw_val, "_is_pytest_param", False) else raw_val
                item = dict(c)
                if len(names) == 1:
                    item[names[0]] = val
                else:
                    for n, v in zip(names, val):
                        item[n] = v
                next_combos.append(item)
        combos = next_combos
    return combos


def run_test_file(file_path: Path, repo_root: Path):
    src_path = repo_root / "src"
    if src_path.exists() and str(src_path) not in sys.path:
        sys.path.insert(0, str(src_path))
    if str(repo_root) not in sys.path:
        sys.path.insert(0, str(repo_root))

    install_pytest_shim()

    spec = importlib.util.spec_from_file_location(file_path.stem, str(file_path))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    results = []
    module_fixtures = {}
    for name, obj in inspect.getmembers(module):
        if callable(obj) and getattr(obj, "_is_pytest_fixture", False):
            module_fixtures[name] = obj

    for name, obj in inspect.getmembers(module, inspect.isfunction):
        if not name.startswith("test_"):
            continue
        if getattr(obj, "_pytest_skip", None) or getattr(obj, "_pytest_xfail", False):
            results.append({"name": name, "status": "skipped", "error": None})
            continue
        for idx, param_dict in enumerate(expand_params(obj)):
            case_name = f"{name}[{idx}]" if len(expand_params(obj)) > 1 else name
            tmp_dir = Path(tempfile.mkdtemp(prefix="py_test_"))
            mp = MonkeyPatch()
            out_buf, err_buf = io.StringIO(), io.StringIO()
            try:
                sig = inspect.signature(obj)
                kwargs = {}
                for pname in sig.parameters:
                    if pname in param_dict:
                        kwargs[pname] = param_dict[pname]
                    elif pname == "tmp_path":
                        kwargs[pname] = tmp_dir
                    elif pname == "monkeypatch":
                        kwargs[pname] = mp
                    elif pname == "capsys":
                        kwargs[pname] = Capsys(out_buf, err_buf)
                    elif pname in module_fixtures:
                        kwargs[pname] = module_fixtures[pname]()
                    elif pname == "runner":
                        from click.testing import CliRunner
                        kwargs[pname] = CliRunner()
                with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
                    obj(**kwargs)
                results.append({"name": case_name, "status": "passed", "error": None})
            except unittest.SkipTest as exc:
                results.append({"name": case_name, "status": "skipped", "error": str(exc)})
            except Exception:
                results.append({"name": case_name, "status": "failed", "error": traceback.format_exc()})
            finally:
                mp.undo()
                shutil.rmtree(tmp_dir, ignore_errors=True)

    # Also run any unittest.TestCase classes
    suite = unittest.defaultTestLoader.loadTestsFromModule(module)
    if suite.countTestCases() > 0:
        stream = io.StringIO()
        runner = unittest.TextTestRunner(stream=stream, verbosity=1)
        res = runner.run(suite)
        for test_case, err in res.failures + res.errors:
            results.append({"name": str(test_case), "status": "failed", "error": err})
        passed_ut = res.testsRun - len(res.failures) - len(res.errors) - len(res.skipped)
        for i in range(max(0, passed_ut)):
            results.append({"name": f"unittest_case_{i+1}", "status": "passed", "error": None})

    return results


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"error": "Usage: run_py_tests.py <repo_root> <test_file_or_dir>"}))
        sys.exit(2)

    repo_root = Path(sys.argv[1]).resolve()
    target = Path(sys.argv[2]).resolve()

    all_results = []
    files = [target] if target.is_file() else sorted(target.rglob("test_*.py"))
    for f in files:
        try:
            all_results.extend(run_test_file(f, repo_root))
        except Exception:
            all_results.append({
                "name": f.name,
                "status": "failed",
                "error": traceback.format_exc(),
            })

    passed = sum(1 for r in all_results if r["status"] == "passed")
    failed = sum(1 for r in all_results if r["status"] == "failed")
    skipped = sum(1 for r in all_results if r["status"] == "skipped")

    payload = {
        "total": len(all_results),
        "passed": passed,
        "failed": failed,
        "skipped": skipped,
        "results": all_results,
    }
    print(json.dumps(payload))
    sys.exit(0 if failed == 0 and passed > 0 else 1)


if __name__ == "__main__":
    main()
