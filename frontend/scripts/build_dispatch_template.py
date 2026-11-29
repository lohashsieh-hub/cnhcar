from __future__ import annotations

import json
import re
import sys
from html import escape
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
A4_WIDTH = 794
A4_HEIGHT = 1123


def col_index(label: str) -> int:
    value = 0
    for char in label:
        value = value * 26 + ord(char.upper()) - 64
    return value - 1


def address_parts(address: str) -> tuple[int, int]:
    match = re.fullmatch(r"([A-Z]+)([0-9]+)", address)
    if not match:
        raise ValueError(f"Invalid cell address: {address}")
    return col_index(match.group(1)), int(match.group(2)) - 1


def border_width(borders, border_id: int, side: str) -> float:
    element = borders[border_id].find(f"m:{side}", NS)
    style = element.get("style") if element is not None else None
    if style == "medium":
        return 1.75
    if style == "thin":
        return 0.8
    if style == "thick":
        return 2.5
    return 0.0


def main(source: Path) -> None:
    root_dir = Path(__file__).resolve().parents[2]
    public_dir = root_dir / "frontend" / "public"
    src_dir = root_dir / "frontend" / "src"
    public_dir.mkdir(parents=True, exist_ok=True)

    with ZipFile(source) as workbook:
        sheet = ET.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
        styles = ET.fromstring(workbook.read("xl/styles.xml"))
        shared_root = ET.fromstring(workbook.read("xl/sharedStrings.xml"))
        shared = ["".join(text.text or "" for text in item.findall(".//m:t", NS)) for item in shared_root.findall("m:si", NS)]

    fonts = styles.find("m:fonts", NS)
    fills = styles.find("m:fills", NS)
    borders = styles.find("m:borders", NS)
    cell_formats = styles.find("m:cellXfs", NS)
    rows = sheet.findall(".//m:sheetData/m:row", NS)
    max_row = max(int(row.get("r", "0")) for row in rows)
    default_row_points = float(sheet.find("m:sheetFormatPr", NS).get("defaultRowHeight", "15"))
    row_points = {int(row.get("r")): float(row.get("ht", default_row_points)) for row in rows}

    column_elements = sheet.findall(".//m:cols/m:col", NS)
    width_by_col = {}
    for column in range(6):
        raw_width = None
        for element in column_elements:
            if int(element.get("min", "1")) - 1 <= column <= int(element.get("max", "1")) - 1:
                raw_width = float(element.get("width", "9"))
                break
        width_by_col[column] = (raw_width * 7 + 5) if raw_width is not None else 64

    margins = sheet.find("m:pageMargins", NS)
    left_margin = float(margins.get("left", "0.7")) * 96
    right_margin = float(margins.get("right", "0.7")) * 96
    top_margin = float(margins.get("top", "0.2")) * 96
    bottom_margin = float(margins.get("bottom", "0.6")) * 96
    content_width = A4_WIDTH - left_margin - right_margin
    scale = content_width / sum(width_by_col.values())
    widths = [width_by_col[i] * scale for i in range(6)]
    xs = [left_margin]
    for width in widths:
        xs.append(xs[-1] + width)

    heights = [row_points.get(i, default_row_points) * 4 / 3 * scale for i in range(1, max_row + 1)]
    content_height = sum(heights)
    available_height = A4_HEIGHT - top_margin - bottom_margin
    y_start = top_margin + max(0, (available_height - content_height) / 2)
    ys = [y_start]
    for height in heights:
        ys.append(ys[-1] + height)

    cell_elements = {cell.get("r"): cell for cell in sheet.findall(".//m:sheetData/m:row/m:c", NS)}
    merges = []
    merged_owner = {}
    for merge in sheet.findall(".//m:mergeCell", NS):
        first, last = merge.get("ref").split(":")
        c1, r1 = address_parts(first)
        c2, r2 = address_parts(last)
        item = {"first": first, "last": last, "c1": c1, "r1": r1, "c2": c2, "r2": r2}
        merges.append(item)
        for row in range(r1, r2 + 1):
            for col in range(c1, c2 + 1):
                merged_owner[(col, row)] = item

    def cell_style(address: str):
        cell = cell_elements.get(address)
        if cell is None:
            return cell_formats[0]
        return cell_formats[int(cell.get("s", "0"))]

    def geometry(c1: int, r1: int, c2: int, r2: int):
        return {"x": xs[c1], "y": ys[r1], "width": xs[c2 + 1] - xs[c1], "height": ys[r2 + 1] - ys[r1]}

    layout = {}
    for row in range(max_row):
        for col in range(6):
            address = f"{chr(65 + col)}{row + 1}"
            owner = merged_owner.get((col, row))
            span = owner or {"c1": col, "r1": row, "c2": col, "r2": row, "first": address}
            cell = cell_elements.get(address)
            style = cell_style(address)
            font = fonts[int(style.get("fontId", "0"))]
            layout[address] = {**geometry(span["c1"], span["r1"], span["c2"], span["r2"]), "fontSizePt": float(font.find("m:sz", NS).get("val", "12")) * scale, "bold": font.find("m:b", NS) is not None}

    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 {A4_WIDTH} {A4_HEIGHT}">', f'<rect width="{A4_WIDTH}" height="{A4_HEIGHT}" fill="#fff"/>']
    for merge in merges:
        cell = cell_elements.get(merge["first"])
        if cell is None:
            continue
        style = cell_style(merge["first"])
        if int(style.get("fillId", "0")) == 2:
            box = geometry(merge["c1"], merge["r1"], merge["c2"], merge["r2"])
            svg.append(f'<rect x="{box["x"]:.3f}" y="{box["y"]:.3f}" width="{box["width"]:.3f}" height="{box["height"]:.3f}" fill="#cecece"/>')
    for address, cell in cell_elements.items():
        if (cell.get("t") == "s" and cell.find("m:v", NS) is not None) or int(cell_style(address).get("fillId", "0")) == 2:
            if cell.get("t") == "s" and cell.find("m:v", NS) is not None:
                col, row = address_parts(address)
                owner = merged_owner.get((col, row))
                box = geometry(owner["c1"], owner["r1"], owner["c2"], owner["r2"]) if owner else geometry(col, row, col, row)
                if int(cell_style(address).get("fillId", "0")) == 2 and not owner:
                    svg.append(f'<rect x="{box["x"]:.3f}" y="{box["y"]:.3f}" width="{box["width"]:.3f}" height="{box["height"]:.3f}" fill="#cecece"/>')
                value = cell.find("m:v", NS)
                text = shared[int(value.text)] if cell.get("t") == "s" else (value.text if value is not None else "")
                style = cell_style(address)
                font = fonts[int(style.get("fontId", "0"))]
                size = float(font.find("m:sz", NS).get("val", "12")) * 4 / 3 * scale
                bold = font.find("m:b", NS) is not None
                alignment = style.find("m:alignment", NS)
                horizontal = alignment.get("horizontal", "left") if alignment is not None else "left"
                x = box["x"] + (box["width"] / 2 if horizontal == "center" else 5 * scale)
                anchor = "middle" if horizontal == "center" else "start"
                y = box["y"] + box["height"] / 2 + size * 0.34
                if text.startswith("□"):
                    check_size = size * 0.72
                    svg.append(f'<rect x="{x:.3f}" y="{y - check_size * 0.72:.3f}" width="{check_size:.3f}" height="{check_size:.3f}" fill="none" stroke="#111" stroke-width="0.8"/>')
                    svg.append(f'<text x="{x + check_size + 3:.3f}" y="{y:.3f}" font-family="DFKai-SB, BiauKai, serif" font-size="{size:.3f}">{escape(text[1:])}</text>')
                else:
                    svg.append(f'<text x="{x:.3f}" y="{y:.3f}" text-anchor="{anchor}" font-family="DFKai-SB, BiauKai, serif" font-weight="{"700" if bold else "400"}" font-size="{size:.3f}">{escape(text)}</text>')

    edge_runs = {}
    vehicle_regions = [(4, 16, 5, 20), (4, 22, 5, 26)]
    for address, cell in cell_elements.items():
        col, row = address_parts(address)
        if any(c1 <= col <= c2 and r1 <= row <= r2 for c1, r1, c2, r2 in vehicle_regions):
            continue
        style = cell_style(address)
        border_id = int(style.get("borderId", "0"))
        owner = merged_owner.get((col, row))
        for side in ("left", "right", "top", "bottom"):
            width = border_width(borders, border_id, side)
            if not width:
                continue
            if owner:
                if side == "left" and col != owner["c1"]: continue
                if side == "right" and col != owner["c2"]: continue
                if side == "top" and row != owner["r1"]: continue
                if side == "bottom" and row != owner["r2"]: continue
            if side in ("left", "right"):
                x = xs[col] if side == "left" else xs[col + 1]
                key = ("v", round(x, 3), round(ys[row], 3), round(ys[row + 1], 3))
                coords = (x, ys[row], x, ys[row + 1])
            else:
                y = ys[row] if side == "top" else ys[row + 1]
                key = ("h", round(y, 3), round(xs[col], 3), round(xs[col + 1], 3))
                coords = (xs[col], y, xs[col + 1], y)
            edge_runs[key] = max(edge_runs.get(key, (0, coords))[0], width), coords
    for width, (x1, y1, x2, y2) in edge_runs.values():
        svg.append(f'<line x1="{x1:.3f}" y1="{y1:.3f}" x2="{x2:.3f}" y2="{y2:.3f}" stroke="#111" stroke-width="{width * scale:.3f}" stroke-linecap="square"/>')

    vehicle_line_width = 0.8 * scale
    for first_row, last_row in ((16, 20), (22, 26)):
        x1, x2 = xs[4], xs[6]
        y1, y2 = ys[first_row], ys[last_row + 1]
        header_bottom = ys[first_row + 1]
        svg.append(f'<rect x="{x1:.3f}" y="{y1:.3f}" width="{x2 - x1:.3f}" height="{y2 - y1:.3f}" fill="none" stroke="#111" stroke-width="{vehicle_line_width:.3f}"/>')
        svg.append(f'<line x1="{x1:.3f}" y1="{header_bottom:.3f}" x2="{x2:.3f}" y2="{header_bottom:.3f}" stroke="#111" stroke-width="{vehicle_line_width:.3f}"/>')

    (public_dir / "dispatch-template.svg").write_text("\n".join(svg + ["</svg>"]), encoding="utf-8")
    (src_dir / "dispatch-template-layout.json").write_text(json.dumps(layout, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Generated template for A1:F{max_row}: {public_dir / 'dispatch-template.svg'}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python build_dispatch_template.py <source.xlsx>")
    main(Path(sys.argv[1]))
