"""Bounded XLSX operations on fixed private working-directory filenames."""

import json
import math
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import openpyxl

ROOT = Path.cwd()
MAX_ROW, MAX_COLUMN, MAX_CELLS = 10000, 256, 10000


def require(condition, message):
    if not condition:
        raise ValueError(message)


def fields(value, required, optional=()):
    require(
        type(value) is dict
        and set(required) <= set(value)
        and set(value) <= set(required) | set(optional),
        "Invalid fields",
    )


def scalar(value):
    return (
        value is None
        or type(value) in (str, bool)
        or type(value) in (int, float)
        and math.isfinite(value)
    )


def equal_value(left, right):
    numeric = type(left) in (int, float) and type(right) in (int, float)
    return (numeric or type(left) is type(right)) and left == right


def coordinate(cell):
    row, column = cell["row"], cell["column"]
    require(
        type(row) is int and type(column) is int and 0 <= row < MAX_ROW and 0 <= column < MAX_COLUMN,
        "Cell outside supported bounds",
    )
    return row + 1, column + 1


FORMULA_TOKEN = re.compile(
    r"\s*(?:(SUM)(?=\s*\()|((?:(?:'(?:[^']|'')+'|[^\W\d]\w*)!)?\$?[A-Za-z]{1,3}\$?[1-9][0-9]*(?::\$?[A-Za-z]{1,3}\$?[1-9][0-9]*)?)|([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)|([()+*/^,;+-]))",
    re.UNICODE,
)


def validate_formula(formula):
    require(
        type(formula) is str and formula.startswith("=") and 1 < len(formula) <= 32767,
        "Invalid formula",
    )
    require(
        not any(token in formula for token in ("[", "]", "|", "://")),
        "External formula reference unsupported",
    )
    text, tokens, offset = formula[1:], [], 0
    while offset < len(text):
        match = FORMULA_TOKEN.match(text, offset)
        require(match is not None, "Unsupported formula syntax")
        require(len(tokens) < 512, "Formula complexity budget exceeded")
        tokens.append(
            (
                next(i for i, value in enumerate(match.groups()) if value is not None),
                match.group(0).strip(),
            )
        )
        offset = match.end()
    index = 0

    def expression():
        nonlocal index
        atom()
        while index < len(tokens) and tokens[index][1] in ("+", "-", "*", "/", "^"):
            index += 1
            atom()

    def atom():
        nonlocal index
        require(index < len(tokens), "Incomplete formula")
        kind, token = tokens[index]
        index += 1
        if token in ("+", "-"):
            atom()
        elif kind == 1:
            reference = token.rsplit("!", 1)[-1]
            for endpoint in reference.split(":"):
                column, row = openpyxl.utils.cell.coordinate_from_string(endpoint.replace("$", ""))
                require(
                    int(row) <= MAX_ROW
                    and openpyxl.utils.cell.column_index_from_string(column) <= MAX_COLUMN,
                    "Formula reference outside supported bounds",
                )
            return
        elif kind == 2:
            require(math.isfinite(float(token)), "Invalid formula number")
            return
        elif kind == 0:
            require(index < len(tokens) and tokens[index][1] == "(", "Invalid SUM")
            index += 1
            expression()
            while index < len(tokens) and tokens[index][1] in (",", ";"):
                index += 1
                expression()
            require(index < len(tokens) and tokens[index][1] == ")", "Unclosed SUM")
            index += 1
        elif token == "(":
            expression()
            require(index < len(tokens) and tokens[index][1] == ")", "Unclosed formula")
            index += 1
        else:
            raise ValueError("Unsupported formula syntax")

    expression()
    require(index == len(tokens), "Unsupported formula syntax")


def changes(cells, limit):
    require(type(cells) is list and 0 < len(cells) <= limit, "Invalid cell count")
    seen, total = set(), 0
    for cell in cells:
        fields(cell, ("row", "column", "kind"), ("value", "formula"))
        position = coordinate(cell)
        require(position not in seen, "Duplicate cell")
        seen.add(position)
        kind = cell["kind"]
        if kind == "blank":
            require(set(cell) == {"row", "column", "kind"}, "Blank must not carry a value")
        elif kind == "number":
            require(
                set(cell) == {"row", "column", "kind", "value"}
                and type(cell["value"]) in (int, float)
                and math.isfinite(cell["value"]),
                "Invalid number",
            )
        elif kind == "string":
            require(
                set(cell) == {"row", "column", "kind", "value"}
                and type(cell["value"]) is str
                and not cell["value"].startswith("="),
                "Invalid literal",
            )
        elif kind == "formula":
            require(set(cell) == {"row", "column", "kind", "formula"}, "Invalid formula fields")
            validate_formula(cell["formula"])
        else:
            raise ValueError("Unsupported cell kind")
        text = cell.get("value", cell.get("formula", ""))
        if isinstance(text, str):
            require(
                len(text) <= 32767 and not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", text),
                "Invalid cell text",
            )
            total += len(text)
    require(total <= 64000, "Cell text budget exceeded")
    return cells


def check_dimensions(sheet):
    require(
        sheet.max_row <= MAX_ROW
        and sheet.max_column <= MAX_COLUMN
        and sheet.max_row * sheet.max_column <= 100000,
        "Workbook dimensions unsupported",
    )


def load(name, data_only=False):
    path = ROOT / name
    require(
        path.is_file() and not path.is_symlink() and path.stat().st_size <= 8_000_000,
        "Invalid workbook file",
    )
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        require(
            len(entries) <= 512 and len({i.filename for i in entries}) == len(entries),
            "Suspicious ZIP entries",
        )
        require(sum(i.file_size for i in entries) <= 32_000_000, "Expanded workbook too large")
        for entry in entries:
            name = entry.filename
            require(
                not name.startswith("/")
                and ".." not in name.split("/")
                and "\\" not in name
                and not entry.flag_bits & 1,
                "Unsafe ZIP member",
            )
            require(
                entry.file_size <= 16_000_000 and entry.file_size <= max(1, entry.compress_size) * 200,
                "Suspicious ZIP compression",
            )
            require(
                not any(
                    x in name.lower()
                    for x in (
                        "drawing",
                        "vba",
                        "externallink",
                        "embedding",
                        "pivot",
                        "querytable",
                        "customxml",
                        "activex",
                        "calcchain",
                    )
                ),
                "Unsupported workbook feature",
            )
            if name.endswith((".xml", ".rels")):
                content = archive.read(entry)
                require(
                    b"<!DOCTYPE" not in content.upper() and b"<!ENTITY" not in content.upper(),
                    "Unsafe XML",
                )
                extension_content = content
                if name == "xl/workbook.xml" and b"extLst" in content:
                    root = ET.fromstring(content)
                    namespace = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
                    for extensions in root.findall(namespace + "extLst"):
                        for extension in extensions:
                            require(
                                extension.tag == namespace + "ext"
                                and extension.attrib
                                == {"uri": "{7626C862-2A13-11E5-B345-FEFF819CDC9F}"}
                                and len(extension) == 1,
                                "Unsupported workbook extension",
                            )
                            node = extension[0]
                            require(
                                node.tag == "{http://schemas.libreoffice.org/}extCalcPr"
                                and node.attrib == {"stringRefSyntax": "ExcelA1"}
                                and len(node) == 0,
                                "Unsupported calculation extension",
                            )
                        root.remove(extensions)
                    extension_content = ET.tostring(root)
                require(
                    not re.search(
                        rb"<(?:[A-Za-z0-9_]+:)?(?:extLst|oleObjects|drawing|legacyDrawing|AlternateContent)(?:\s|>)",
                        extension_content,
                    ),
                    "Unsupported XML extension",
                )
                if name.endswith(".rels"):
                    require(
                        all(
                            rel.get("TargetMode", "Internal") == "Internal"
                            for rel in ET.fromstring(content)
                        ),
                        "External relationship unsupported",
                    )
    book = openpyxl.load_workbook(path, data_only=data_only, keep_links=False)
    require(
        0 < len(book.worksheets) <= 16 and not book.defined_names, "Unsupported workbook definitions"
    )
    count = 0
    for sheet in book:
        check_dimensions(sheet)
        require(
            not sheet.merged_cells.ranges
            and not sheet.tables
            and not sheet.data_validations.count
            and not sheet.conditional_formatting
            and not sheet.protection.sheet,
            "Unsupported worksheet feature",
        )
        for row in sheet:
            for cell in row:
                require(not cell.comment and not cell.hyperlink, "Unsupported cell annotation")
                if cell.value is not None:
                    count += 1
                    require(scalar(cell.value) and cell.data_type != "e", "Unsupported cell")
                    if cell.data_type == "f":
                        validate_formula(cell.value)
                    elif type(cell.value) is str:
                        require(not cell.value.startswith("="), "Ambiguous formula literal")
    require(count <= MAX_CELLS, "Workbook cell budget exceeded")
    return book


def write(sheet, cell):
    target = sheet.cell(*coordinate(cell))
    target.value = cell.get("formula") if cell["kind"] == "formula" else cell.get("value")
    if cell["kind"] == "string":
        target.data_type = "s"


def normalized(formula):
    return re.sub(r"'((?:[^']|'')+)'!", lambda match: match.group(1).replace("''", "'") + "!", formula)


def verify():
    original, result, values = (
        load("candidate.xlsx"),
        load("recalculated.xlsx"),
        load("recalculated.xlsx", True),
    )
    require(original.sheetnames == result.sheetnames, "Sheet structure changed")
    formulas = []
    for before, after, calculated in zip(original, result, values):
        require(
            before.sheet_state == after.sheet_state
            and before.max_row == after.max_row
            and before.max_column == after.max_column,
            "Sheet dimensions changed",
        )
        for row in before:
            for cell in row:
                other = after[cell.coordinate]
                if cell.data_type == "f":
                    require(
                        other.data_type == "f" and normalized(cell.value) == normalized(other.value),
                        "Formula changed or dropped",
                    )
                    cached = calculated[cell.coordinate]
                    require(
                        cached.data_type != "e" and cached.value is not None and scalar(cached.value),
                        "Formula calculation failed",
                    )
                    formulas.append(
                        {
                            "sheet": before.title,
                            "cell": cell.coordinate,
                            "formula": cell.value,
                            "value": cached.value,
                        }
                    )
                else:
                    require(
                        equal_value(cell.value, other.value) and cell.data_type == other.data_type,
                        "Workbook value changed",
                    )
    return {"ok": True, "formulas": formulas}


def execute(request):
    require(type(request) is dict, "Request must be an object")
    operation = request.get("operation")
    if operation == "verify":
        fields(request, ("operation",))
        return verify()
    require(not (ROOT / "candidate.xlsx").exists(), "Candidate already exists")
    if operation == "create":
        fields(request, ("operation", "sheets"))
        require(
            type(request["sheets"]) is list and 0 < len(request["sheets"]) <= 16, "Invalid sheet count"
        )
        book = openpyxl.Workbook()
        book.remove(book.active)
        names, count = set(), 0
        for spec in request["sheets"]:
            fields(spec, ("name", "cells"))
            name = spec["name"]
            require(
                type(name) is str
                and 0 < len(name) <= 31
                and not name.startswith("'")
                and not name.endswith("'")
                and not re.search(r"[\x00-\x1f]", name)
                and not re.search(r"[\\/*?:\[\]]", name)
                and name.casefold() not in names,
                "Invalid sheet name",
            )
            names.add(name.casefold())
            cells = changes(spec["cells"], MAX_CELLS)
            count += len(cells)
            require(count <= MAX_CELLS, "Create cell budget exceeded")
            sheet = book.create_sheet(name)
            for cell in cells:
                write(sheet, cell)
    elif operation == "edit":
        fields(request, ("operation", "selection", "cells"))
        selection = request["selection"]
        fields(selection, ("sheetId", "sheetName", "coordinates", "range", "cells"))
        require(
            type(selection["sheetId"]) is str
            and selection["sheetId"]
            and type(selection["sheetName"]) is str
            and selection["coordinates"] == "absolute-zero-based",
            "Invalid selection",
        )
        area = selection["range"]
        fields(area, ("startRow", "startColumn", "endRow", "endColumn"))
        require(all(type(v) is int for v in area.values()), "Invalid selection range")
        sr, sc, er, ec = (area[k] for k in ("startRow", "startColumn", "endRow", "endColumn"))
        require(
            0 <= sr <= er < MAX_ROW
            and 0 <= sc <= ec < MAX_COLUMN
            and (er - sr + 1) * (ec - sc + 1) <= 256,
            "Selection budget exceeded",
        )
        book = load("input.xlsx")
        require(selection["sheetName"] in book.sheetnames, "Selection sheet missing")
        sheet = book[selection["sheetName"]]
        expected = selection["cells"]
        require(
            type(expected) is list and len(expected) == (er - sr + 1) * (ec - sc + 1),
            "Incomplete expected selection",
        )
        seen = set()
        cached_book = load("input.xlsx", True)
        for cell in expected:
            fields(cell, ("row", "column", "value"), ("formula",))
            r, c = coordinate(cell)
            require(
                sr <= r - 1 <= er
                and sc <= c - 1 <= ec
                and (r, c) not in seen
                and scalar(cell["value"]),
                "Invalid expected cell",
            )
            seen.add((r, c))
            actual = sheet.cell(r, c)
            if "formula" in cell:
                require(
                    type(cell["formula"]) is str
                    and actual.data_type == "f"
                    and actual.value == cell["formula"],
                    "Stale selection formula",
                )
                # Expected formula caches are checked against the stored data-only view below.
                require(
                    equal_value(cached_book[sheet.title].cell(r, c).value, cell["value"]),
                    "Stale selection value",
                )
            else:
                require(
                    actual.data_type != "f" and equal_value(actual.value, cell["value"]),
                    "Stale selection value",
                )
        for cell in changes(request["cells"], 256):
            r, c = coordinate(cell)
            require(sr <= r - 1 <= er and sc <= c - 1 <= ec, "Change outside selection")
            write(sheet, cell)
    else:
        raise ValueError("Unknown operation")
    for sheet in book:
        check_dimensions(sheet)
    with (ROOT / "candidate.xlsx").open("xb") as output:
        book.save(output)
    return {"ok": True}


def main():
    try:
        raw = sys.stdin.buffer.read(128001)
        require(len(raw) <= 128000, "Request too large")

        def unique(pairs):
            value = {}
            for key, item in pairs:
                require(key not in value, "Duplicate JSON field")
                value[key] = item
            return value

        request = json.loads(
            raw,
            object_pairs_hook=unique,
            parse_constant=lambda _: (_ for _ in ()).throw(ValueError("Invalid JSON number")),
        )
        print(json.dumps(execute(request), allow_nan=False))
    except (
        ValueError,
        TypeError,
        OverflowError,
        OSError,
        KeyError,
        zipfile.BadZipFile,
        ET.ParseError,
    ) as error:
        print(json.dumps({"ok": False, "error": str(error)[:300]}))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
