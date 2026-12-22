import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import patch

import worker


class WorkerTests(unittest.TestCase):
    def test_literal_and_duplicate(self):
        with tempfile.TemporaryDirectory() as directory, patch("worker.ROOT", Path(directory)):
            worker.execute(
                {
                    "operation": "create",
                    "sheets": [
                        {
                            "name": "Sheet1",
                            "cells": [{"row": 0, "column": 0, "kind": "string", "value": "literal"}],
                        }
                    ],
                }
            )
            book = worker.load("candidate.xlsx")
            self.assertEqual(book.active["A1"].data_type, "s")
            with self.assertRaisesRegex(ValueError, "Duplicate cell"):
                worker.changes([{"row": 0, "column": 0, "kind": "blank"}] * 2, 256)

    def test_unknown_fields(self):
        with self.assertRaises(ValueError):
            worker.execute({"operation": "verify", "path": "/tmp/no"})


class WorkbookTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.scope = patch("worker.ROOT", self.root)
        self.scope.start()

    def tearDown(self):
        self.scope.stop()
        self.directory.cleanup()

    def create(self, cells=None):
        return worker.execute(
            {
                "operation": "create",
                "sheets": [
                    {
                        "name": "Sheet1",
                        "cells": cells or [{"row": 0, "column": 0, "kind": "number", "value": 2}],
                    }
                ],
            }
        )

    def selection(self, value=2):
        return {
            "sheetId": "native-sheet-id",
            "sheetName": "Sheet1",
            "coordinates": "absolute-zero-based",
            "range": {"startRow": 0, "startColumn": 0, "endRow": 0, "endColumn": 0},
            "cells": [{"row": 0, "column": 0, "value": value}],
        }

    def test_edit_expected_and_outside(self):
        self.create()
        (self.root / "candidate.xlsx").rename(self.root / "input.xlsx")
        change = {"row": 0, "column": 0, "kind": "string", "value": "literal"}
        with self.assertRaisesRegex(ValueError, "Stale"):
            worker.execute({"operation": "edit", "selection": self.selection(3), "cells": [change]})
        with self.assertRaisesRegex(ValueError, "outside"):
            worker.execute(
                {"operation": "edit", "selection": self.selection(), "cells": [dict(change, row=1)]}
            )
        worker.execute({"operation": "edit", "selection": self.selection(), "cells": [change]})
        book = worker.load("candidate.xlsx")
        self.assertEqual(book.active["A1"].value, change["value"])
        self.assertEqual(book.active["A1"].data_type, "s")
        self.assertEqual(worker.load("input.xlsx").active["A1"].value, 2)

    def test_verify_retains_values_and_rejects_changes(self):
        import shutil

        self.create()
        shutil.copyfile(self.root / "candidate.xlsx", self.root / "recalculated.xlsx")
        self.assertEqual(worker.execute({"operation": "verify"}), {"ok": True, "formulas": []})
        book = worker.load("recalculated.xlsx")
        book.active["A1"] = 3
        book.save(self.root / "recalculated.xlsx")
        with self.assertRaisesRegex(ValueError, "value changed"):
            worker.execute({"operation": "verify"})

    def test_verify_formula_cache_and_dropped_formula(self):
        import zipfile

        self.create([{"row": 0, "column": 0, "kind": "formula", "formula": "=1+1"}])
        with (
            zipfile.ZipFile(self.root / "candidate.xlsx") as original,
            zipfile.ZipFile(self.root / "recalculated.xlsx", "w") as result,
        ):
            for entry in original.infolist():
                data = original.read(entry)
                if entry.filename == "xl/worksheets/sheet1.xml":
                    sheet = ET.fromstring(data)
                    cached = sheet.find('.//{*}c[@r="A1"]/{*}v')
                    self.assertIsNotNone(cached)
                    cached.text = "2"
                    data = ET.tostring(sheet, encoding="utf-8")
                result.writestr(entry, data)
        self.assertEqual(
            worker.execute({"operation": "verify"})["formulas"],
            [{"sheet": "Sheet1", "cell": "A1", "formula": "=1+1", "value": 2}],
        )
        book = worker.load("recalculated.xlsx")
        book.active["A1"] = 2
        book.save(self.root / "recalculated.xlsx")
        with self.assertRaisesRegex(ValueError, "dropped"):
            worker.execute({"operation": "verify"})

    def test_unsupported_and_budget(self):
        for cell in [
            {"row": True, "column": 0, "kind": "blank"},
            {"row": 0, "column": 0, "kind": "number", "value": float("inf")},
            {"row": 0, "column": 0, "kind": "formula", "formula": "=[evil]A1"},
            {"row": 0, "column": 0, "kind": "blank", "value": None},
        ]:
            with self.assertRaises(ValueError):
                self.create([cell])
        self.create()
        book = worker.load("candidate.xlsx")
        book.active.merge_cells("A1:B1")
        book.save(self.root / "input.xlsx")
        with self.assertRaisesRegex(ValueError, "Unsupported worksheet"):
            worker.load("input.xlsx")

    def test_sparse_sheet_rejected_before_conversion(self):
        with self.assertRaisesRegex(ValueError, "Workbook dimensions"):
            self.create([{"row": 9999, "column": 10, "kind": "number", "value": 1}])
        self.assertFalse((self.root / "candidate.xlsx").exists())

    def test_external_relationship(self):
        import zipfile

        with zipfile.ZipFile(self.root / "input.xlsx", "w") as result:
            result.writestr(
                "_rels/.rels", '<Relationships><Relationship TargetMode = "External" /></Relationships>'
            )
        with self.assertRaisesRegex(ValueError, "External relationship"):
            worker.load("input.xlsx")

    def test_suspicious_zip(self):
        import zipfile

        for name in ["../escape.xml", "xl/drawings/drawing1.xml", "xl/vbaProject.bin"]:
            with zipfile.ZipFile(self.root / "input.xlsx", "w") as result:
                result.writestr(name, "<x/>")
            with self.assertRaises(ValueError):
                worker.load("input.xlsx")

    def test_candidate_never_overwritten(self):
        self.create()
        before = (self.root / "candidate.xlsx").read_bytes()
        with self.assertRaisesRegex(ValueError, "already exists"):
            self.create()
        self.assertEqual((self.root / "candidate.xlsx").read_bytes(), before)


class FormulaTests(unittest.TestCase):
    def test_allowlisted_formula_grammar(self):
        for formula in ["=SUM('销售'!B2:B3)", "=SUM(A1:A3,2)+3/2", "=(1+2)*3", "=SUM(销售!B2:B3)"]:
            worker.validate_formula(formula)
        for formula in [
            '=WEBSERVICE("https://evil")',
            '=HYPERLINK("x")',
            "=SUM([evil]A1)",
            "=SUM(A1)+NOW()",
            "=SUM(A1)garbage",
            "=1+",
        ]:
            with self.assertRaises(ValueError):
                worker.validate_formula(formula)

    def test_formula_literals_are_rejected(self):
        with self.assertRaises(ValueError):
            worker.changes([{"row": 0, "column": 0, "kind": "string", "value": "=1+1"}], 256)


class ExtensionTests(unittest.TestCase):
    def test_only_known_libreoffice_calculation_extension_is_accepted(self):
        import zipfile

        with tempfile.TemporaryDirectory() as directory, patch("worker.ROOT", Path(directory)):
            root = Path(directory)
            book = worker.openpyxl.Workbook()
            book.active["A1"] = 1
            book.save(root / "original.xlsx")
            for syntax, accepted in [("ExcelA1", True), ("evil", False)]:
                with (
                    zipfile.ZipFile(root / "original.xlsx") as original,
                    zipfile.ZipFile(root / "input.xlsx", "w") as output,
                ):
                    for entry in original.infolist():
                        content = original.read(entry)
                        if entry.filename == "xl/workbook.xml":
                            extension = (
                                '<extLst><ext uri="{7626C862-2A13-11E5-B345-FEFF819CDC9F}"><loext:extCalcPr xmlns:loext="http://schemas.libreoffice.org/" stringRefSyntax="'
                                + syntax
                                + '"/></ext></extLst>'
                            ).encode()
                            content = content.replace(b"</workbook>", extension + b"</workbook>")
                        output.writestr(entry, content)
                if accepted:
                    self.assertEqual(worker.load("input.xlsx").active["A1"].value, 1)
                else:
                    with self.assertRaisesRegex(ValueError, "calculation extension"):
                        worker.load("input.xlsx")


if __name__ == "__main__":
    unittest.main()
