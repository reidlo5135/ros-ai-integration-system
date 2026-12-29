from array import array
from math import isfinite
from pathlib import Path

from OCP.BRep import BRep_Tool
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_Reader
from OCP.TColStd import TColStd_SequenceOfAsciiString
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS

MAX_TRIANGLES = 250_000
MAX_VERTICES = 500_000
MAX_COORDINATE_M = 10_000
_MM_PER_UNIT = {"mm": 1, "m": 1000}
_UNITS = {"millimetre": "mm", "millimeter": "mm", "mm": "mm", "metre": "m", "meter": "m", "m": "m"}


def tessellate(
    path: Path, source_unit: str, source_axis: str
) -> tuple[array, array, str, list[str]]:
    reader = STEPControl_Reader()
    if reader.ReadFile(str(path)) != IFSelect_RetDone:
        raise ValueError("Open CASCADE could not read the STEP file")
    lengths, angles, solid_angles = (TColStd_SequenceOfAsciiString() for _ in range(3))
    reader.FileUnits(lengths, angles, solid_angles)
    declared_names = {
        lengths.Value(i).ToCString().strip().lower() for i in range(1, lengths.Length() + 1)
    }
    declared_units = {_UNITS.get(name) for name in declared_names}
    if None in declared_units or len(declared_units) > 1:
        raise ValueError("STEP length units must be consistently millimetres or metres")
    warnings = []
    if not declared_units:
        if source_unit == "auto":
            raise ValueError("No STEP length unit was detected; specify sourceUnit mm or m")
        warnings.append("No STEP length unit detected. Numeric coordinates use sourceUnit.")
    declared = next(iter(declared_units), "mm")
    effective = declared if source_unit == "auto" else source_unit
    if declared_units and effective != declared:
        warnings.append(f"Explicit sourceUnit {effective} overrides the STEP unit {declared}.")

    reader.SetSystemLengthUnit(1.0)  # OCCT coordinates after transfer are in mm.
    if reader.TransferRoots() != reader.NbRootsForTransfer() or reader.NbShapes() == 0:
        raise ValueError("Open CASCADE could not transfer all STEP shape roots")
    shape = reader.OneShape()
    # 1 mm linear deflection and 0.2 rad angular deflection in the transferred model.
    mesher = BRepMesh_IncrementalMesh(shape, 1.0, False, 0.2, False)
    if not mesher.IsDone():
        raise ValueError("Open CASCADE could not mesh the STEP shape")

    scale = _MM_PER_UNIT[effective] / _MM_PER_UNIT[declared] / 1000
    positions, indices = array("f"), array("I")
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    while faces.More():
        face = TopoDS.Face_s(faces.Current())
        location = TopLoc_Location()
        mesh = BRep_Tool.Triangulation_s(face, location)
        if mesh is None or mesh.NbTriangles() == 0:
            raise ValueError("STEP shape contains a face without a triangulation")
        start = len(positions) // 3
        if (
            start + mesh.NbNodes() > MAX_VERTICES
            or len(indices) // 3 + mesh.NbTriangles() > MAX_TRIANGLES
        ):
            raise ValueError(
                f"Mesh exceeds the {MAX_VERTICES} vertex or {MAX_TRIANGLES} triangle limit"
            )
        for i in range(1, mesh.NbNodes() + 1):
            x, y, z = (
                coordinate * scale
                for coordinate in mesh.Node(i).Transformed(location.Transformation()).Coord()
            )
            point = (x, z, -y) if source_axis == "z" else (x, y, z)
            if not all(isfinite(value) and abs(value) <= MAX_COORDINATE_M for value in point):
                raise ValueError(f"Mesh coordinates must be within ±{MAX_COORDINATE_M} m")
            positions.extend(point)
        reverse = face.Orientation() == TopAbs_REVERSED
        for i in range(1, mesh.NbTriangles() + 1):
            a, b, c = mesh.Triangle(i).Get()
            offset = start - 1
            indices.extend(
                (offset + a, offset + c, offset + b)
                if reverse
                else (offset + a, offset + b, offset + c)
            )
        faces.Next()
    if not indices:
        raise ValueError("STEP shape contains no meshed faces")
    return positions, indices, effective, warnings
