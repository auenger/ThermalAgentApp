"""Serve newline-delimited JSON RPC requests over stdin/stdout."""

from __future__ import annotations

import importlib
from contextlib import redirect_stdout
import json
import os
import sys
from typing import Any, Callable

from . import PLUGIN_ID, PLUGIN_VERSION, PROTOCOL_VERSION
from .probe import probe_environment, probe_launchability
from .project import run_project_operation
from .cad import inspect_cad, ModelPreparationError
from .model_preparation import prepare_model
from .model_validation import validate_model
from .managed import start_managed, finish_managed, read_managed_request
from .dynamic_script import run_dynamic_script, DynamicScriptError


def _success(request_id: str, result: object) -> dict[str, object]:
    return {"id": request_id, "ok": True, "result": result}


def _failure(request_id: str, code: str, message: str) -> dict[str, object]:
    return {"id": request_id, "ok": False, "error": {"code": code, "message": message}}


def _project_params(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("params must be an object")
    project_path = value.get("projectPath")
    output_dir = value.get("outputDir")
    if not isinstance(project_path, str) or not project_path.strip():
        raise ValueError("projectPath must be a non-empty string")
    if not isinstance(output_dir, str) or not output_dir.strip():
        raise ValueError("outputDir must be a non-empty string")
    profile = value.get("expectedProfile")
    if profile is not None and not isinstance(profile, dict):
        raise ValueError("expectedProfile must be an object")
    return {
        "source_project": project_path,
        "output_dir": output_dir,
        "version": str(value.get("version") or "2024.2"),
        "design": value.get("design") if isinstance(value.get("design"), str) else None,
        "setup": value.get("setup") if isinstance(value.get("setup"), str) else None,
        "cores": int(value["cores"]) if isinstance(value.get("cores"), int) and not isinstance(value.get("cores"), bool) else None,
        "non_graphical": value.get("nonGraphical") is not False,
        "expected_profile": profile,
        "flow_convergence_criterion": (
            float(value["flowConvergenceCriterion"])
            if isinstance(value.get("flowConvergenceCriterion"), (int, float))
            and not isinstance(value.get("flowConvergenceCriterion"), bool)
            else None
        ),
        "baseline_metrics": value.get("baselineMetrics") if isinstance(value.get("baselineMetrics"), dict) else None,
        "min_improvement_c": float(value.get("minImprovementC", 0.5)),
    }


def handle_request(value: Any, progress: Callable[[str], None] | None = None) -> dict[str, object]:
    """Validate and dispatch one plugin protocol request."""
    if not isinstance(value, dict):
        return _failure("", "INVALID_REQUEST", "request must be an object")
    request_id = value.get("id")
    method = value.get("method")
    if not isinstance(request_id, str) or not request_id:
        return _failure("", "INVALID_REQUEST", "id must be a non-empty string")
    if method == "health":
        return _success(
            request_id,
            {
                "pluginId": PLUGIN_ID,
                "pluginVersion": PLUGIN_VERSION,
                "protocolVersion": PROTOCOL_VERSION,
                "status": "ok",
            },
        )
    if method == "probe_environment":
        return _success(request_id, probe_environment())
    if method == "probe_launchability":
        params = value.get("params", {})
        if not isinstance(params, dict) or (params.get("version") is not None and not isinstance(params["version"], str)):
            return _failure(request_id, "INVALID_REQUEST", "version must be a string")
        return _success(request_id, probe_launchability(params.get("version")))
    if method == "execute_script":
        try:
            return _success(request_id, run_dynamic_script(value.get("params"), progress=progress))
        except DynamicScriptError as exc:
            return _failure(request_id, exc.code, str(exc)[:500])
        except Exception as exc:
            return _failure(request_id, type(exc).__name__.upper(), str(exc)[:500])
    if method in {"prepare_model", "validate_model"}:
        try:
            params = value.get("params")
            if not isinstance(params, dict):
                raise ValueError("params must be an object")
            for key in ("projectPath", "projectSha256", "specSha256", "outputDir"):
                if not isinstance(params.get(key), str) or not params[key].strip():
                    raise ValueError(f"{key} must be a non-empty string")
            operation = prepare_model if method == "prepare_model" else validate_model
            return _success(request_id, operation(project_path=params["projectPath"], project_sha256=params["projectSha256"],
                catalog=params.get("catalog"), spec=params.get("spec"), spec_sha256=params["specSha256"], output_dir=params["outputDir"], progress=progress))
        except ModelPreparationError as exc:
            return _failure(request_id, exc.code, str(exc)[:500])
        except Exception as exc:
            return _failure(request_id, type(exc).__name__.upper(), str(exc)[:500])
    if method == "inspect_cad":
        try:
            params = value.get("params")
            if not isinstance(params, dict):
                raise ValueError("params must be an object")
            for key in ("sourcePath", "sourceSha256", "inspectionId", "outputDir", "version"):
                if not isinstance(params.get(key), str) or not params[key].strip():
                    raise ValueError(f"{key} must be a non-empty string")
            if not isinstance(params.get("healing", False), bool):
                raise ValueError("healing must be a boolean")
            return _success(request_id, inspect_cad(source_path=params["sourcePath"], source_sha256=params["sourceSha256"],
                inspection_id=params["inspectionId"], output_dir=params["outputDir"], version=params["version"],
                healing=params.get("healing", False), progress=progress))
        except ModelPreparationError as exc:
            return _failure(request_id, exc.code, str(exc)[:500])
        except Exception as exc:
            return _failure(request_id, type(exc).__name__.upper(), str(exc)[:500])
    if method in {"inspect_project", "fan_check", "solve_project", "fan_solve", "check_changes"}:
        try:
            params = _project_params(value.get("params"))
            params["mode"] = {
                "inspect_project": "inspect",
                "fan_check": "fan-check",
                "solve_project": "solve",
                "fan_solve": "fan-solve",
                "check_changes": "check-changes",
            }[method]
            if method == "check_changes":
                params["changes"] = value["params"].get("changes")
            if method in {"fan_check", "fan_solve"}:
                params["fan_speed_ratio"] = value["params"].get("fanSpeedRatio", 1.1)
            return _success(request_id, run_project_operation(**params, progress=progress))
        except Exception as exc:
            return _failure(request_id, type(exc).__name__.upper(), str(exc)[:500])
    return _failure(request_id, "METHOD_NOT_FOUND", f"unsupported method: {method}")


def preload_engineering(request, progress):
    """Windows extension loading must precede managed watcher threads.

    Keep health/environment probes independent of PyAEDT imports. Fail explicitly
    on import errors; the host timeout still bounds a stalled native loader.
    """
    methods = {"probe_launchability", "inspect_project", "check_changes", "fan_check",
               "solve_project", "fan_solve", "inspect_cad", "prepare_model", "validate_model", "execute_script"}
    if sys.platform != "win32" or not isinstance(request, dict) or request.get("method") not in methods:
        return
    progress("pyaedt_preloading")
    with redirect_stdout(sys.stderr):
        importlib.import_module("ansys.aedt.core")
    progress("pyaedt_preloaded")


def main() -> int:
    """Read requests until stdin closes and emit exactly one response per input line."""
    # The host speaks UTF-8 even when Windows uses a legacy console code page.
    # Configure before the first read; library imports must not alter callers' IO.
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    managed = os.environ.get("THERMAL_ICEPAK_MANAGED_ONESHOT") == "1"
    control = None
    protocol_output = sys.stdout
    if managed:
        raw_line, control = read_managed_request(sys.stdin)
        requests = [raw_line]
    else:
        requests = sys.stdin
    for raw_line in requests:
        if not raw_line.strip():
            continue
        try:
            request = json.loads(raw_line)
            request_id = request.get("id", "") if isinstance(request, dict) else ""
            lifecycle = None
            try:
                if managed:
                    preload_engineering(request, lambda stage: print(json.dumps({"id": request_id, "event": "progress", "stage": stage}), file=protocol_output, flush=True))
                    lifecycle = start_managed(int(os.environ["THERMAL_ICEPAK_PARENT_PID"]),
                        lambda pid, created: print(json.dumps({"id": request_id, "event": "managed_process", "pid": pid, "creationTime": created}), file=protocol_output, flush=True), control)
                response = handle_request(request, progress=lambda stage: print(
                    json.dumps({"id": request_id, "event": "progress", "stage": stage}, ensure_ascii=False), file=protocol_output, flush=True))
            finally:
                if lifecycle is not None: finish_managed(lifecycle)
        except json.JSONDecodeError:
            response = _failure("", "INVALID_JSON", "request is not valid JSON")
        except Exception as exc:  # plugin boundary must return a stable protocol error
            request_id = request.get("id", "") if isinstance(request, dict) else ""
            response = _failure(str(request_id), type(exc).__name__.upper(), str(exc)[:500])
        print(json.dumps(response, ensure_ascii=False), flush=True)
        if os.environ.get("THERMAL_ICEPAK_MANAGED_ONESHOT") == "1":
            return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
