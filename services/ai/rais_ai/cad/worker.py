import json
import resource
import sys
from pathlib import Path

from .gltf import embedded_gltf

MAX_OUTPUT_BYTES = 32 * 1024 * 1024
MAX_ADDRESS_SPACE = 1536 * 1024 * 1024


def main() -> None:
    source, target, report, unit, axis = sys.argv[1:]
    _, hard = resource.getrlimit(resource.RLIMIT_AS)
    limit = MAX_ADDRESS_SPACE if hard == resource.RLIM_INFINITY else min(hard, MAX_ADDRESS_SPACE)
    resource.setrlimit(resource.RLIMIT_AS, (limit, hard))
    from .ocp import tessellate

    try:
        positions, indices, effective, warnings = tessellate(Path(source), unit, axis)
        data = embedded_gltf(positions, indices)
        if len(data) > MAX_OUTPUT_BYTES:
            raise ValueError("Encoded glTF exceeds 32 MiB")
        Path(target).write_bytes(data)
        result = {"sourceUnit": effective, "warnings": warnings}
    except ValueError as error:
        result = {"error": str(error)}
    Path(report).write_text(json.dumps(result), encoding="utf-8")


if __name__ == "__main__":
    main()
