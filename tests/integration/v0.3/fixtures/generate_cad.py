"""Generate the synthetic STEP plate and its GLB counterpart (requires the CAD extra)."""

import re
from pathlib import Path

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.IFSelect import IFSelect_RetDone
from OCP.Interface import Interface_Static
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer
from rais_ai.cad.gltf import glb
from rais_ai.cad.ocp import tessellate


def generate(directory: Path, unit: str = "MM") -> None:
    plate = BRepPrimAPI_MakeBox(1000, 600, 200).Shape()
    axis = gp_Ax2(gp_Pnt(500, 300, -10), gp_Dir(0, 0, 1))
    drill = BRepPrimAPI_MakeCylinder(axis, 100, 220).Shape()
    shape = BRepAlgoAPI_Cut(plate, drill).Shape()
    step = directory / "plate.step"
    writer = STEPControl_Writer()
    previous = Interface_Static.CVal_s("write.step.unit")
    try:
        if not Interface_Static.SetCVal_s("write.step.unit", unit):
            raise RuntimeError("Could not select STEP unit")
        if (
            writer.Transfer(shape, STEPControl_AsIs) != IFSelect_RetDone
            or writer.Write(str(step)) != IFSelect_RetDone
        ):
            raise RuntimeError("Could not write the generated STEP plate")
    finally:
        Interface_Static.SetCVal_s("write.step.unit", previous)
    source = step.read_text(encoding="ascii")
    source = re.sub(
        r"(FILE_NAME\(')[^']*('.*,')\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d",
        r"\1plate.step\g<2>2026-01-01T00:00:00",
        source,
    )
    step.write_text(source, encoding="ascii")
    vertices, indices, _, _ = tessellate(step, "auto", "z")
    (directory / "plate.glb").write_bytes(glb(vertices, indices))


if __name__ == "__main__":
    generate(Path(__file__).resolve().parent)
