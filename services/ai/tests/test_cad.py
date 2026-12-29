import base64
import json
import runpy
import shutil
import struct
from pathlib import Path
from types import SimpleNamespace

import pytest
from rais_ai.cad import CadBackend
from rais_ai.cad.gltf import glb
from rais_ai.contracts import ApiError, cad_request

FIXTURES = Path(__file__).resolve().parents[3] / "tests/integration/v0.3/fixtures"


def test_cad_unavailable_returns_contract_error(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "rais_ai.cad.subprocess.run", lambda *args, **kwargs: SimpleNamespace(returncode=1)
    )
    backend = CadBackend(tmp_path)
    assert backend.status()["state"] == "UNAVAILABLE"
    with pytest.raises(ApiError, match="CAD_BACKEND_UNAVAILABLE") as denied:
        backend.convert("input.step", "output.gltf", "auto", "z")
    assert (denied.value.code, denied.value.status) == ("UNAVAILABLE", 503)
    assert not (tmp_path / "output.gltf").exists()


@pytest.mark.parametrize(
    "key",
    ["../plate.step", "a/../plate.step", "/plate.step", "http://host/plate.step", "a\\plate.step"],
)
def test_staging_key_contract_rejects_unscoped_input(key):
    with pytest.raises(ApiError, match="staging key"):
        cad_request({"inputKey": key, "outputKey": "out.gltf"})


def test_millimetre_step_converts_into_self_contained_y_up_gltf(tmp_path):
    pytest.importorskip("OCP")
    shutil.copyfile(FIXTURES / "plate.step", tmp_path / "plate.step")
    backend = CadBackend(tmp_path)
    result = backend.convert("plate.step", "out/plate.gltf", "auto", "z")
    path = tmp_path / "out/plate.gltf"
    assert result == {
        "outputKey": "out/plate.gltf",
        "format": "gltf",
        "sizeBytes": path.stat().st_size,
        "sourceUnit": "mm",
        "unit": "m",
        "upAxis": "y",
        "warnings": [],
    }
    document = json.loads(path.read_text())
    accessor, index = document["accessors"]
    assert accessor["max"] == pytest.approx([1, 0.2, 0])
    assert accessor["min"] == pytest.approx([0, 0, -0.6])
    assert index["count"] % 3 == 0 and index["count"] > 36  # cylindrical cut, not a bounding box
    buffer = document["buffers"][0]
    data = base64.b64decode(buffer["uri"].split(",", 1)[1], validate=True)
    assert len(data) == buffer["byteLength"]
    indices = struct.iter_unpack("<I", data[document["bufferViews"][1]["byteOffset"] :])
    assert max(i for (i,) in indices) < accessor["count"]
    with pytest.raises(ApiError, match="already exists") as collision:
        backend.convert("plate.step", "out/plate.gltf", "auto", "z")
    assert collision.value.status == 409


def test_metres_auto_and_explicit_units(tmp_path):
    pytest.importorskip("OCP")
    from rais_ai.cad.ocp import tessellate

    generate = runpy.run_path(str(FIXTURES / "generate_cad.py"))["generate"]
    generate(tmp_path, unit="M")
    path = tmp_path / "plate.step"
    vertices, _, unit, warnings = tessellate(path, "auto", "y")
    assert unit == "m" and warnings == []
    assert [max(vertices[i::3]) for i in range(3)] == pytest.approx([1, 0.6, 0.2])
    vertices, _, unit, warnings = tessellate(path, "mm", "y")
    assert unit == "mm" and "overrides" in warnings[0]
    assert [max(vertices[i::3]) for i in range(3)] == pytest.approx([0.001, 0.0006, 0.0002])


def test_triangle_limit_and_glb_container(monkeypatch):
    pytest.importorskip("OCP")
    from rais_ai.cad import ocp

    positions, indices, _, _ = ocp.tessellate(FIXTURES / "plate.step", "auto", "z")
    binary = glb(positions, indices)
    assert struct.unpack_from("<4sII", binary) == (b"glTF", 2, len(binary))
    chunk, label = struct.unpack_from("<I4s", binary, 12)
    assert label == b"JSON"
    assert json.loads(binary[20 : 20 + chunk])["asset"]["version"] == "2.0"
    assert struct.unpack_from("<4s", binary, 24 + chunk)[0] == b"BIN\0"
    monkeypatch.setattr(ocp, "MAX_TRIANGLES", 1)
    with pytest.raises(ValueError, match="triangle limit"):
        ocp.tessellate(FIXTURES / "plate.step", "auto", "z")


def test_cad_does_not_follow_symlinks_or_leave_output_for_invalid_step(tmp_path):
    pytest.importorskip("OCP")
    backend = CadBackend(tmp_path)
    (tmp_path / "link.step").symlink_to(FIXTURES / "plate.step")
    with pytest.raises(ApiError, match="without symlinks"):
        backend.convert("link.step", "result.gltf", "auto", "z")
    (tmp_path / "bad.step").write_text("not a STEP model")
    with pytest.raises(ApiError, match="could not read"):
        backend.convert("bad.step", "result.gltf", "auto", "z")
    assert not (tmp_path / "result.gltf").exists()
