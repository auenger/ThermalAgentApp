"""Parameter edits must survive serialization and an independent reload, not a cached read."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from test_plugin import _FakeIcepak, _Fan, _Named
from thermal_icepak_plugin.parameters import discover_parameters, validate_changes, apply_changes, verify_changes, create_default_registry
from thermal_icepak_plugin.parameter_registry import ParameterAdapter
from thermal_icepak_plugin.project import run_project_operation


class VariableManager:
    def __init__(self):
        self.variables = {
            'FinGap': SimpleNamespace(expression='2mm', read_only=False),
            '$Power': SimpleNamespace(expression='20W', read_only=False),
            'Derived': SimpleNamespace(expression='FinGap*2', read_only=False),
            'Locked': SimpleNamespace(expression='1mm', read_only=True),
            'Unused': SimpleNamespace(expression='1mm', read_only=False),
        }
        self.writes = []

    def is_used(self, name):
        return name != 'Unused'

    def set_variable(self, name, expression):
        self.writes.append((name, expression))
        self.variables[name].expression = expression
        return True


class Boundary(_Named):
    def update(self):
        return True


class Modeler:
    object_names = ['Sink', 'Air']

    def __init__(self):
        self.objects = {'Sink': SimpleNamespace(material_name='aluminum', object_type='Solid'), 'Air': SimpleNamespace(material_name='air', object_type='Solid')}

    def __getitem__(self, name):
        return self.objects[name]


class PersistedIcepak(_FakeIcepak):
    def __init__(self, corrupt=False, reopen=False):
        super().__init__()
        self.variable_manager = VariableManager()
        self.modeler = Modeler()
        self.materials = SimpleNamespace(material_keys={'aluminum': object(), 'copper': object(), 'air': object()})
        self.boundaries.append(Boundary('CPU', 'Block', {'Total Power': '20W'}))
        self.native_components['Fan2'] = _Fan()
        self.corrupt = corrupt
        self.fail_reopen = reopen
        self.reloaded = False

    def assign_material(self, name, value):
        self.modeler[name].material_name = value
        return True

    def save_project(self, file_name, overwrite):
        Path(file_name).write_text(json.dumps({
            'variables': {k: v.expression for k, v in self.variable_manager.variables.items()},
            'materials': {k: v.material_name for k, v in self.modeler.objects.items()},
            'boundaries': [b.props for b in self.boundaries],
            'fans': {k: f.native_properties for k, f in self.native_components.items()},
        }))
        return True

    def load_project(self, path, design):
        if self.fail_reopen:
            return False
        data = json.loads(Path(path).read_text())
        self.variable_manager = VariableManager()
        for k, v in data['variables'].items():
            self.variable_manager.variables[k].expression = v
        if self.corrupt:
            self.variable_manager.variables['FinGap'].expression = '2mm'
        self.modeler = Modeler()
        for k, v in data['materials'].items():
            self.modeler[k].material_name = v
        for b, props in zip(self.boundaries, data['boundaries']):
            b.props = props
        for k, props in data['fans'].items():
            self.native_components[k] = _Fan()
            self.native_components[k].native_properties = props
        self.reloaded = True
        return True


def change(ipk, key, value, role='design'):
    descriptor = next(p for p in discover_parameters(ipk) if p['id'] == key)
    return {'parameter': descriptor, 'value': value, 'role': role}


class ParameterTests(unittest.TestCase):
    def custom_registry(self, schema=None):
        registry = create_default_registry()
        def discover(ipk):
            return [{"id": "surface-emissivity:Sink", "target": "Sink", "label": "表面发射率", "currentValue": ipk.emissivity,
                     "fingerprint": ipk.emissivity, "unit": "", "role": "design",
                     "valueSchema": schema or {"version": 1, "type": "number", "minimum": 0, "maximum": 1, "defaultValue": "0.9"}}]
        def apply(ipk, parameter, value):
            ipk.emissivity = value
            return {"target": parameter["target"]}
        registry.register(ParameterAdapter("surface-emissivity", "1.0.0", "表面辐射", discover, apply,
                                           lambda ipk, _p, _r: ipk.emissivity))
        return registry

    def test_numeric_looking_enum_labels_are_distinct_values(self):
        registry = self.custom_registry({"version": 1, "type": "enum", "values": ["1", "1.0"]})
        ipk = PersistedIcepak()
        ipk.emissivity = "1"
        descriptor = next(p for p in discover_parameters(ipk, registry) if p["adapter"] == "surface-emissivity")
        edit = {"parameter": descriptor, "value": "1.0", "role": "design"}
        results = apply_changes(ipk, [edit], registry)
        verify_changes(SimpleNamespace(emissivity="1.0"), [edit], results, registry)
        with self.assertRaisesRegex(RuntimeError, "persisted parameter verification failed"):
            verify_changes(SimpleNamespace(emissivity="1"), [edit], results, registry)

    def test_registered_extension_survives_independent_reload_and_detects_lost_write(self):
        registry = self.custom_registry()
        ipk = PersistedIcepak()
        ipk.emissivity = "0.5"
        descriptor = next(p for p in discover_parameters(ipk, registry) if p["adapter"] == "surface-emissivity")
        edit = {"parameter": descriptor, "value": "0.9", "role": "design"}
        result = apply_changes(ipk, [edit], registry)
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "saved.json"
            path.write_text(json.dumps({"emissivity": ipk.emissivity}))
            reopened = SimpleNamespace(**json.loads(path.read_text()))
            verify_changes(reopened, [edit], result, registry)
            self.assertEqual(result[0]["verifiedAfter"], "0.9")
            reopened.emissivity = "0.5"
            with self.assertRaisesRegex(RuntimeError, "persisted parameter verification failed"):
                verify_changes(reopened, [edit], result, registry)

    def test_extension_schema_and_adapter_identity_cannot_change_between_discovery_and_apply(self):
        registry = self.custom_registry()
        ipk = PersistedIcepak()
        ipk.emissivity = "0.5"
        descriptor = next(p for p in discover_parameters(ipk, registry) if p["adapter"] == "surface-emissivity")
        for key, value in [("adapterVersion", "2.0.0"), ("valueSchema", {"version": 1, "type": "number", "maximum": 100})]:
            changed = {**descriptor, key: value}
            with self.assertRaisesRegex(ValueError, "changed since inspection"):
                apply_changes(ipk, [change(ipk, 'variable:FinGap', '1mm'), {"parameter": changed, "value": "0.9", "role": "design"}], registry)
            self.assertEqual(ipk.variable_manager.writes, [])
        with self.assertRaisesRegex(ValueError, "permitted range"):
            apply_changes(ipk, [{"parameter": descriptor, "value": "1.1", "role": "design"}], registry)
        with self.assertRaisesRegex(ValueError, "already registered"):
            registry.register(registry.get("surface-emissivity"))
        with self.assertRaisesRegex(ValueError, "unknown parameter adapter"):
            registry.get("arbitrary-code")

    def run_check(self, ipk, edits):
        with tempfile.TemporaryDirectory() as root:
            source = Path(root) / 'source.aedt'
            source.write_text('original')
            result = run_project_operation(source, Path(root) / 'run', mode='check-changes', changes=edits, icepak_factory=lambda **_: ipk)
            self.assertEqual(source.read_text(), 'original')
            self.assertTrue(Path(result['verifiedProjectPath']).is_file())
            return result

    def test_mixed_batch_is_persisted_and_reopened_without_solving(self):
        ipk = PersistedIcepak()
        edits = [change(ipk, 'variable:FinGap', '1.5mm'), change(ipk, 'material:Sink', 'copper'),
                 change(ipk, 'boundary-power:CPU', '25W', 'operating-condition'), change(ipk, 'fan:Fan1', '1.1')]
        untouched = copy.deepcopy(ipk.native_components['Fan2'].native_properties)
        result = self.run_check(ipk, edits)
        self.assertTrue(ipk.reloaded)
        self.assertEqual(ipk.analyze_calls, [])
        self.assertIn('persistedParameters', result['validation']['checks'])
        self.assertTrue(all(a['verified'] for a in result['actionResults']))
        self.assertEqual(result['actionResults'][0]['verifiedAfter'], '1.5mm')
        self.assertEqual(ipk.native_components['Fan2'].native_properties, untouched)
        self.assertTrue(ipk.closed and ipk.released)

    def test_lost_write_on_reopen_fails(self):
        ipk = PersistedIcepak(corrupt=True)
        with self.assertRaisesRegex(RuntimeError, 'persisted parameter verification failed'):
            self.run_check(ipk, [change(ipk, 'variable:FinGap', '1mm')])
        self.assertEqual(ipk.analyze_calls, [])

    def test_reopen_failure_is_not_a_success(self):
        ipk = PersistedIcepak(reopen=True)
        with self.assertRaisesRegex(RuntimeError, 'reopen failed'):
            self.run_check(ipk, [change(ipk, 'variable:FinGap', '1mm')])

    def test_entire_batch_validated_before_any_write(self):
        ipk = PersistedIcepak()
        with self.assertRaisesRegex(ValueError, 'numeric value'):
            self.run_check(ipk, [change(ipk, 'variable:FinGap', '1mm'), change(ipk, 'boundary-power:CPU', '5mm', 'operating-condition')])
        self.assertEqual(ipk.variable_manager.writes, [])

    def test_stale_parameter_and_duplicate_are_rejected(self):
        ipk = PersistedIcepak()
        edit = change(ipk, 'variable:FinGap', '1mm')
        with self.assertRaisesRegex(ValueError, 'duplicated'):
            validate_changes(ipk, [edit, edit])
        ipk.variable_manager.variables['FinGap'].expression = '3mm'
        with self.assertRaisesRegex(ValueError, 'changed since inspection'):
            validate_changes(ipk, [edit])

    def test_power_cannot_be_classified_as_design(self):
        ipk = PersistedIcepak()
        for key in ['variable:$Power', 'boundary-power:CPU']:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'separate baseline'):
                validate_changes(ipk, [change(ipk, key, '10W')])

    def test_inventory_excludes_expressions_locked_unused_and_air_objects(self):
        ids = {p['id'] for p in discover_parameters(PersistedIcepak())}
        self.assertEqual(ids, {'variable:FinGap', 'variable:$Power', 'material:Sink', 'boundary-power:CPU', 'fan:Fan1', 'fan:Fan2'})

    def test_native_fan_sheets_and_missing_materials_do_not_invalidate_catalog(self):
        ipk = PersistedIcepak()
        ipk.modeler.objects.update({
            'Native_Fan_Surface': SimpleNamespace(material_name='', object_type='Sheet'),
            'CopperSheet': SimpleNamespace(material_name='copper', object_type='Sheet'),
            'Line': SimpleNamespace(material_name='copper', object_type='Line'),
            'Unknown': SimpleNamespace(material_name='copper'),
            'EmptySolid': SimpleNamespace(material_name='', object_type='Solid'),
            'NoneSolid': SimpleNamespace(material_name=None, object_type='Solid'),
            'Water': SimpleNamespace(material_name='water', object_type='Solid'),
        })
        ipk.modeler.object_names = list(ipk.modeler.objects)
        ipk.materials.liquids = ['water']
        catalog = discover_parameters(ipk)
        self.assertEqual([p['target'] for p in catalog if p['adapter'] == 'material'], ['Sink'])
        self.assertIn('fan:Fan1', {p['id'] for p in catalog})

    def test_material_write_rechecks_object_type_before_calling_aedt(self):
        ipk = PersistedIcepak()
        edit = change(ipk, 'material:Sink', 'copper')
        ipk.modeler['Sink'].object_type = 'Sheet'
        ipk.assign_material = Mock(side_effect=AssertionError('unsafe material API called'))
        # Stale UI edits are rejected during rediscovery before any batch write.
        with self.assertRaisesRegex(ValueError, 'unavailable'):
            apply_changes(ipk, [change(ipk, 'variable:FinGap', '1mm'), edit])
        self.assertEqual(ipk.variable_manager.writes, [])
        # Also protect direct adapter invocation and changes after validation.
        with self.assertRaisesRegex(ValueError, 'Solid'):
            create_default_registry().get('material').apply(ipk, edit['parameter'], 'copper')
        ipk.assign_material.assert_not_called()

    def test_prepared_project_solve_compares_against_original_baseline(self):
        with tempfile.TemporaryDirectory() as root:
            source = Path(root) / 'prepared.aedt'
            source.write_text('verified project')
            ipk = _FakeIcepak(maximum=90)
            result = run_project_operation(source, Path(root) / 'run', mode='solve',
                                           baseline_metrics={'tmaxC': 95}, icepak_factory=lambda **_: ipk)
            self.assertEqual(result['comparison']['deltaTmaxC'], -5)
            self.assertTrue(result['comparison']['improved'])
            self.assertEqual(ipk.native_components['Fan1'].update_calls, 0)

    def test_invalid_material_range_and_nonfinite_are_rejected(self):
        ipk = PersistedIcepak()
        for key, value in [('material:Sink', 'unknown'), ('variable:FinGap', '-1mm'), ('variable:FinGap', '1e999mm'), ('fan:Fan1', '1.6')]:
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                validate_changes(ipk, [change(ipk, key, value)])

    def test_scalar_noop_is_rejected(self):
        ipk = PersistedIcepak()
        with self.assertRaisesRegex(ValueError, 'unchanged'):
            validate_changes(ipk, [change(ipk, 'variable:FinGap', '2.000mm')])


if __name__ == '__main__':
    unittest.main()
