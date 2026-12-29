import base64
import json
import struct
import sys
from array import array


def packed(data: array) -> bytes:
    assert data.itemsize == 4
    if sys.byteorder != "little":
        data = data[:]
        data.byteswap()
    return data.tobytes()


def document(positions: array, indices: array) -> tuple[dict, bytes]:
    vertices = packed(positions)
    binary = vertices + packed(indices)
    bounds = [positions[i::3] for i in range(3)]
    gltf = {
        "asset": {"version": "2.0", "generator": "RAIS Open CASCADE"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "mode": 4}]}],
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(vertices), "target": 34962},
            {
                "buffer": 0,
                "byteOffset": len(vertices),
                "byteLength": len(binary) - len(vertices),
                "target": 34963,
            },
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": len(positions) // 3,
                "type": "VEC3",
                "min": [min(axis) for axis in bounds],
                "max": [max(axis) for axis in bounds],
            },
            {"bufferView": 1, "componentType": 5125, "count": len(indices), "type": "SCALAR"},
        ],
    }
    return gltf, binary


def embedded_gltf(positions: array, indices: array) -> bytes:
    gltf, binary = document(positions, indices)
    gltf["buffers"][0]["uri"] = "data:application/octet-stream;base64," + base64.b64encode(
        binary
    ).decode("ascii")
    return json.dumps(gltf, separators=(",", ":"), allow_nan=False).encode("utf-8")


def glb(positions: array, indices: array) -> bytes:
    gltf, binary = document(positions, indices)
    encoded = json.dumps(gltf, separators=(",", ":"), allow_nan=False).encode("utf-8")
    encoded += b" " * (-len(encoded) % 4)
    binary += b"\0" * (-len(binary) % 4)
    return (
        struct.pack("<4sII", b"glTF", 2, 28 + len(encoded) + len(binary))
        + struct.pack("<I4s", len(encoded), b"JSON")
        + encoded
        + struct.pack("<I4s", len(binary), b"BIN\x00")
        + binary
    )
