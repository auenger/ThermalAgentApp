"""Generate a tiny nested assembly with repeated parts for viewer evaluation.

uv run --python 3.11 --with cadquery-ocp==8.0.1.1.0 python scripts/cad-viewer-evaluation-sample.py /tmp/assembly.step
Only a tooling dependency; not required by the application.
"""
import sys
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.gp import gp_Trsf, gp_Vec
from OCP.TopLoc import TopLoc_Location
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDocStd import TDocStd_Document
from OCP.XCAFDoc import XCAFDoc_DocumentTool
from OCP.STEPCAFControl import STEPCAFControl_Writer
from OCP.STEPControl import STEPControl_AsIs
from OCP.IFSelect import IFSelect_RetDone

doc = TDocStd_Document(TCollection_ExtendedString('MDTV-XCAF'))
tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())

def named(label, name):
    TDataStd_Name.Set_s(label, TCollection_ExtendedString(name))
    return label

def located(x, y, z):
    transform = gp_Trsf()
    transform.SetTranslation(gp_Vec(x, y, z))
    return TopLoc_Location(transform)

chip = named(tool.AddShape(BRepPrimAPI_MakeBox(10, 10, 2).Shape(), False), 'RepeatedChip')
plate = named(tool.AddShape(BRepPrimAPI_MakeBox(45, 25, 2).Shape(), False), 'BasePlate')
module = named(tool.NewShape(), 'ChipModule')
named(tool.AddComponent(module, chip, located(0, 0, 0)), 'Chip_A')
named(tool.AddComponent(module, chip, located(20, 0, 0)), 'Chip_B')
assembly = named(tool.NewShape(), 'ThermalAssembly')
named(tool.AddComponent(assembly, plate, located(0, 0, 0)), 'Plate_Instance')
named(tool.AddComponent(assembly, module, located(5, 5, 2)), 'Module_Instance')
tool.UpdateAssemblies()
writer = STEPCAFControl_Writer()
writer.SetNameMode(True)
assert writer.Transfer(doc, STEPControl_AsIs)
assert writer.Write(sys.argv[1]) == IFSelect_RetDone
print(sys.argv[1])
