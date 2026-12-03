"""Thermal Agent Icepak plugin process."""

import json
from pathlib import Path
import re

PLUGIN_ID = "icepak-pyaedt"
PROTOCOL_VERSION = "1.0.0"


def _package_version() -> str:
    # Managed releases have a root manifest above python/. The source checkout
    # keeps the same manifest inside python/. Never fall back from a corrupt
    # managed manifest to a stale copy or a hardcoded version.
    module = Path(__file__).resolve()
    managed_manifest = module.parents[2] / "plugin.json"
    manifest_path = managed_manifest if managed_manifest.exists() else module.parents[1] / "plugin.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    version = manifest.get("version") if isinstance(manifest, dict) else None
    if (not isinstance(manifest, dict) or manifest.get("id") != PLUGIN_ID or
            not isinstance(version, str) or not re.fullmatch(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?", version)):
        raise RuntimeError("Invalid Icepak plugin manifest identity")
    return version


PLUGIN_VERSION = _package_version()
