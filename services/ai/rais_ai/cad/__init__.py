import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from threading import Lock

from ..contracts import ApiError

MAX_STEP_BYTES = 32 * 1024 * 1024
TIMEOUT_SECONDS = 60
BACKEND_NAME = "Open CASCADE (OCP)"
INSTALL_HINT = "Install the CAD extra: python -m pip install '.[cad]' in services/ai."


class CadBackend:
    def __init__(self, staging: Path):
        self.staging = staging.resolve()
        self.staging.mkdir(parents=True, exist_ok=True)
        self._lock = Lock()
        try:
            probe = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    "from OCP.STEPControl import STEPControl_Reader; from OCP.BRepMesh import BRepMesh_IncrementalMesh",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=False,
            )
            self.available = probe.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            self.available = False

    def status(self) -> dict:
        if self.available:
            return {"state": "AVAILABLE", "name": BACKEND_NAME}
        return {"state": "UNAVAILABLE", "reason": f"CAD_BACKEND_UNAVAILABLE: {INSTALL_HINT}"}

    def _staged_path(self, key: str) -> Path:
        path = self.staging.joinpath(*key.split("/"))
        try:
            resolved = path.resolve()
        except (OSError, RuntimeError) as error:
            raise ApiError("INVALID_ARGUMENT", "Invalid staging path") from error
        if resolved != path or not resolved.is_relative_to(self.staging):
            raise ApiError(
                "INVALID_ARGUMENT",
                "Staging keys must resolve inside the staging root without symlinks",
            )
        return resolved

    def convert(self, input_key: str, output_key: str, source_unit: str, source_axis: str) -> dict:
        if not self.available:
            raise ApiError("UNAVAILABLE", f"CAD_BACKEND_UNAVAILABLE: {INSTALL_HINT}", 503)
        source, target = self._staged_path(input_key), self._staged_path(output_key)
        if not source.is_file():
            raise ApiError("NOT_FOUND", "Staged STEP input does not exist", 404)
        if source.stat().st_size > MAX_STEP_BYTES:
            raise ApiError("INVALID_ARGUMENT", "STEP input exceeds 32 MiB")
        if target.exists():
            raise ApiError("CONFLICT", "Staged glTF output already exists", 409)
        if not self._lock.acquire(blocking=False):
            raise ApiError("RATE_LIMITED", "A CAD conversion is already in progress", 429)
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix=".rais-cad-", dir=target.parent) as directory:
                working = Path(directory)
                document = working / "mesh.gltf"
                response = working / "result.json"
                try:
                    worker = subprocess.run(
                        [
                            sys.executable,
                            "-m",
                            "rais_ai.cad.worker",
                            str(source),
                            str(document),
                            str(response),
                            source_unit,
                            source_axis,
                        ],
                        cwd=Path(__file__).resolve().parents[2],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=TIMEOUT_SECONDS,
                        check=False,
                    )
                except subprocess.TimeoutExpired as error:
                    raise ApiError(
                        "UNAVAILABLE", "CAD conversion exceeded 60 seconds", 503
                    ) from error
                if worker.returncode != 0 or not response.is_file():
                    raise ApiError("UNAVAILABLE", "CAD conversion worker stopped unexpectedly", 503)
                result = json.loads(response.read_text(encoding="utf-8"))
                if "error" in result:
                    raise ApiError("INVALID_ARGUMENT", result["error"])
                try:
                    os.link(document, self._staged_path(output_key), follow_symlinks=False)
                except FileExistsError as error:
                    raise ApiError("CONFLICT", "Staged glTF output already exists", 409) from error
                return {
                    "outputKey": output_key,
                    "format": "gltf",
                    "sizeBytes": target.stat().st_size,
                    "sourceUnit": result["sourceUnit"],
                    "unit": "m",
                    "upAxis": "y",
                    "warnings": result["warnings"],
                }
        finally:
            self._lock.release()
