"""Read-only import of a dispatch workbook and a text-based wagon report."""
from __future__ import annotations

import io
import re
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

import openpyxl
import pdfplumber

MAX_BYTES = 30 * 1024 * 1024
MAX_ROWS = 15000
T = "{urn:oasis:names:tc:opendocument:xmlns:table:1.0}"
O = "{urn:oasis:names:tc:opendocument:xmlns:office:1.0}"
P = "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}"


def clean(value):
    return re.sub(r"\s+", " ", str(value or "")).strip()


def key(value):
    return clean(value).casefold().replace("ё", "е")


def owner_key(value):
    # Preserve meaningful names/qualifiers, match only case/spacing and punctuation.
    return re.sub(r"[\s.]+", "", key(value))


def direction_key(value):
    return re.sub(r"\s*\(\s*\d+\s*\)\s*$", "", key(value)).strip()


def fraction_key(value):
    s = key(value).replace(" ", "").replace("–", "-").replace("—", "-")
    if "бх" in s:
        return "бх"
    s = re.sub(r"^щ(?:ебень)?", "", s)
    s = s.replace("/", "-").replace("*", "-").replace(",", ".")
    return s


def owner_parts(value):
    raw = clean(value)
    complex_field = bool(re.search(r"\d|\(|\)|оборудован|подход", raw, re.I))
    result = []
    for part in re.split(r"\+|;", raw):
        if re.search(r"оборудован", part, re.I):
            continue
        part = re.sub(r"^\d+\s*:\s*", "", part.strip())
        part = re.sub(r"^\d+\s*(?:ваг\.?\s*)?", "", part, flags=re.I)
        part = re.sub(r"\s*\([^)]*\)\s*$", "", part).strip()
        if part:
            result.append(part)
    return list(dict.fromkeys(result)), complex_field


def _check_zip(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        if sum(x.file_size for x in z.infolist()) > 100 * 1024 * 1024:
            raise ValueError("Слишком большой распакованный файл.")
        if len(z.infolist()) > 2000:
            raise ValueError("Слишком много элементов в файле.")
        return z.read("content.xml") if "content.xml" in z.namelist() else None


def ods_rows(data):
    xml = _check_zip(data)
    if xml is None:
        raise ValueError("В ODS не найден content.xml.")
    if b"<!DOCTYPE" in xml.upper() or b"<!ENTITY" in xml.upper():
        raise ValueError("Небезопасный XML в документе.")
    root = ET.fromstring(xml)
    for sheet in root.findall(f".//{O}spreadsheet/{T}table"):
        idx = 0
        for row in sheet.iter(T+"table-row"):
            vals = []
            for cell in row:
                if cell.tag not in (T+"table-cell", T+"covered-table-cell"):
                    continue
                count = int(cell.get(T+"number-columns-repeated", "1"))
                text = " ".join("".join(p.itertext()) for p in cell.findall(P+"p"))
                val = clean(text or cell.get(O+"value", ""))
                vals.extend([val] * min(count, max(0, 100-len(vals))))
            repeat = int(row.get(T+"number-rows-repeated", "1"))
            if any(vals):
                if idx + repeat > MAX_ROWS:
                    raise ValueError("В таблице слишком много строк.")
                for j in range(repeat):
                    yield sheet.get(T+"name", "Лист"), idx+j+1, vals
            idx += repeat


def xlsx_rows(data):
    _check_zip(data)
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
    try:
        for ws in wb:
            if ws.max_row and ws.max_row > MAX_ROWS:
                raise ValueError("В таблице слишком много строк.")
            for i, cells in enumerate(ws.iter_rows(max_col=min(ws.max_column or 100, 100), values_only=True), 1):
                yield ws.title, i, [clean(c) for c in cells]
    finally:
        wb.close()


def priority(note):
    n = key(note)
    if "строго" in n:
        return 0
    m = re.search(r"\b(i{1,3}|[123])\s*очеред", n)
    if m:
        return {"i":1, "ii":2, "iii":3, "1":1, "2":2, "3":3}[m[1]]
    return 4


def read_orders(data, filename):
    ext = Path(filename).suffix.lower()
    if ext not in (".ods", ".xlsx", ".xlsm"):
        raise ValueError("Поддерживаются ODS и XLSX (а также XLSM без выполнения макросов).")
    source = ods_rows(data) if ext == ".ods" else xlsx_rows(data)
    orders, notes, dates = [], [], []
    columns = None
    sheet_current = None
    section = ""
    for sheet, rowno, cells in source:
        if sheet != sheet_current:
            columns = None
            section = ""
            sheet_current = sheet
        if not any(cells):
            continue
        low = [key(c) for c in cells]
        if any("заявк" in c and "№" in c for c in low) and any("станция назнач" in c for c in low):
            aliases = {
                "request": lambda x: "заявк" in x,
                "valid_until": lambda x: "действует" in x,
                "order": lambda x: "наряд" in x,
                "destination": lambda x: "станция назнач" in x,
                "railway": lambda x: "дорога" in x,
                "consignee": lambda x: "грузополуч" in x,
                "fraction": lambda x: "продукц" in x or "фракц" in x,
                "owners_raw": lambda x: x in ("соб", "соб.", "собственник", "собственники"),
                "quantity": lambda x: "кол" in x and "ваг" in x,
                "shipment": lambda x: "отправка" in x,
                "kind": lambda x: "род ваг" in x or "вид ваг" in x,
                "load_date": lambda x: "дата погруз" in x,
                "note": lambda x: "примечан" in x,
            }
            columns = {k:next((i for i,c in enumerate(low) if fn(c)), None) for k,fn in aliases.items()}
            if any(columns[k] is None for k in ("request","order","destination","fraction","owners_raw","quantity","kind")):
                raise ValueError(f"Не найдены обязательные столбцы на листе {sheet}.")
            continue
        if columns is None:
            continue
        def get(k):
            i = columns.get(k)
            return cells[i] if i is not None and i < len(cells) else ""
        req = re.sub(r"\s+", "", get("request"))
        if re.fullmatch(r"\d{6,14}(?:\.0)?", req):
            req = req.removesuffix(".0")
            m = re.fullmatch(r"\d+(?:[.,]0+)?", get("quantity").replace(" ", ""))
            if not m:
                raise ValueError(f"Лист {sheet}, строка {rowno}: неверное количество вагонов.")
            qty = int(float(m[0].replace(",", ".")))
            if qty < 1:
                raise ValueError(f"Лист {sheet}, строка {rowno}: количество должно быть положительным.")
            row = {k:get(k) for k in columns if k not in ("request","quantity")}
            owners, complex_field = owner_parts(row["owners_raw"])
            if not row["destination"] or not row["fraction"] or not owners or not row["kind"]:
                raise ValueError(f"Лист {sheet}, строка {rowno}: отсутствуют обязательные данные.")
            row.update(id=f"{sheet}:{rowno}", request=req, quantity=qty, owners=owners,
                       section=section, complex=complex_field, priority=priority(row["note"]))
            orders.append(row)
        else:
            c = get("request")
            if c:
                if re.search(r"\d{2}\.\d{2}\.\d{4}", c):
                    dates.append(c)
                elif re.search(r"\b(?:вагон|вагоны|вагонов|долгостои|не более|заказ)\b", key(c)):
                    notes.append(c)
                elif len(c) <= 100:
                    section = c
    if not orders:
        raise ValueError("Не найдено ни одной строки наряда. Проверьте формат разнарядки.")
    return {"orders":orders, "notes":list(dict.fromkeys(notes)), "dates":list(dict.fromkeys(dates)),
            "outstay_allowed": (any("отстой" in key(n) and re.search(r"бер[её]м\s+в\s+погрузку", key(n)) for n in notes)
                                and not any("отстой" in key(n) and re.search(r"не\s+(?:бер[её]м|брать|грузим)",key(n)) for n in notes))}


def read_wagons(data):
    wagons = {}
    stamp = ""
    with pdfplumber.open(io.BytesIO(data)) as doc:
        if not doc.pages or len(doc.pages)>300:
            raise ValueError("Неверное количество страниц PDF.")
        for page in doc.pages:
            if not stamp:
                text = page.extract_text() or ""
                stamp = next((clean(l) for l in text.splitlines() if "простой вагонов на" in key(l)), "")
            recognized = False
            for table in page.extract_tables():
                if not table or len(table[0]) != 16 or "вагона" not in key(table[0][1]):
                    continue
                recognized = True
                for row in table:
                    if len(row) != 16:
                        raise ValueError(f"Страница {page.page_number}: изменилось число столбцов.")
                    values = list(map(clean, row))
                    if not re.fullmatch(r"\d{8}", values[1]):
                        if re.search(r"\d{5,}", values[1]):
                            raise ValueError(f"Страница {page.page_number}: номер вагона не распознан.")
                        continue
                    a,b,kind,mark,state,date,time,hours,over,cargo,dest,station,path,client,nat,pam = values
                    if not all((a,kind,state,cargo,path)) or not re.fullmatch(r"\d+", hours):
                        raise ValueError(f"Страница {page.page_number}: неполные данные о вагоне {b}.")
                    wagon = dict(number=b,owner=a,kind=kind,state=state,arrival=f"{date} {time}",
                                 hours=int(hours),cargo=cargo,direction=dest,station=station,
                                 path=re.sub(r"^путь\s+", "", path, flags=re.I),mark=mark)
                    if b in wagons and wagons[b]!=wagon:
                        raise ValueError(f"Вагон {b} имеет противоречивые записи.")
                    wagons[b]=wagon
            if not recognized:
                raise ValueError(f"Страница {page.page_number}: не найдена ожидаемая таблица. Нужен PDF-отчёт с текстом.")
    if not wagons or not stamp:
        raise ValueError("Не найден отчёт «Простой вагонов» с датой и номерами вагонов.")
    return {"wagons":list(wagons.values()),"stamp":stamp}
