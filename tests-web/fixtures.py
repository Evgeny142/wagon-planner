"""Synthetic importer fixtures only. No user files or external packages."""
from io import BytesIO
from sys import argv, stdout
from zipfile import ZipFile, ZIP_DEFLATED

def spreadsheet(ext, request):
    rows = [
        ['№ заявки', '№ наряда', 'Станция назначения', 'Продукция', 'Соб',
         'Кол-во ваг.', 'Род ваг', 'Примечание'],
        [request, '1', 'Пункт А', '5-20', 'А + Б', '2', 'ПВ', 'II очередь'],
    ]
    if not request.strip():
        # A buyer continuation, two identical unnumbered orders and a numbered
        # order at another station must remain distinguishable after import.
        rows.extend([
            ['', '', 'Покупатель', '', '', '', '', ''],
            rows[1].copy(),
            ['87654321', '1', 'Пункт Б', '5-20', 'А + Б', '1', 'ПВ', ''],
        ])
    if request in ('hidden','visible'):
        rows[1] = ['12345678', '1', 'Пункт А', '5-20', 'ФГК аг', '3', 'ПВ', '']
        rows[1:1] = [
            ['01.01.2027'],
            ['02.01.2027 — 12.01.2027'],
            ['Пункт А не более — 1 универсальных'],
            ['Вагоны из отстоя не брать'],
            ['99999999','1','Пункт Б','5-20','А','1','ПВ',''],
            ['Вагоны из отстоя берем в погрузку'],
            ['Накопление ПВ, отгрузка после 08.01.2027г'],
        ]
    buf = BytesIO()
    with ZipFile(buf, 'w', compression=ZIP_DEFLATED) as z:
        if ext == 'ods':
            body = ''.join('<table:table-row>' + ''.join(
                f'<table:table-cell><text:p>{v}</text:p></table:table-cell>' for v in row)
                + '</table:table-row>' for row in rows)
            if request == 'hidden':
                split = body.split('<table:table-row>')[1:]
                for i, row in enumerate(split, 1):
                    props = {4:' table:visibility="collapse" table:number-rows-repeated="2"',
                             5:' table:visibility="filter"'}.get(i, '')
                    split[i-1] = f'<table:table-row{props}>' + row
                split[5] = ('<table:table-row-group table:display="false">' +
                            split[5] + '</table:table-row-group>')
                body = ''.join(split)
            z.writestr('content.xml', '<doc xmlns:table="table" xmlns:text="text">'
                       '<table:table table:name="Лист">' + body + '</table:table></doc>')
        else:
            z.writestr('xl/workbook.xml', '<workbook xmlns:r="rels"><sheets>'
                       '<sheet name="Лист" r:id="r1"/></sheets></workbook>')
            z.writestr('xl/_rels/workbook.xml.rels', '<Relationships>'
                       '<Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>')
            body = ''.join(f'<row r="{n}">' + ''.join(
                f'<c r="{chr(65+i)}{n}" t="inlineStr"><is><t>{v}</t></is></c>'
                for i, v in enumerate(row)) + '</row>' for n, row in enumerate(rows, 1))
            if request == 'hidden':
                for i, prop in [(4,'hidden="1"'),(5,'hidden="true"'),(6,'ht="0"')]:
                    body = body.replace(f'<row r="{i}">', f'<row r="{i}" {prop}>')
            z.writestr('xl/worksheets/sheet1.xml', '<worksheet><sheetData>' + body +
                       '</sheetData></worksheet>')
    return buf.getvalue()

def pdf():
    # A minimal one-page text PDF. Provide Cyrillic extraction via ToUnicode.
    lines = [
        (760, ['Простой вагонов на 19 декабря 06 час 49 мин']),
        (700, ['Владелец', '№', 'Вид', 'Разме', 'испр', 'Дата', 'Время', 'Простой,',
               'Пере-й,', 'Вид груза', 'Направление', 'Станция', 'Путь', 'Клиент', '№', '№']),
        (660, ['А', '1234 5678', 'ПВ', '20', 'Исправный', '19.12.2026', '02:35',
               '45', '', 'ПОРОЖ', '', 'Станция', 'путь 45']),
        (600, ['Всего вагонов 1'])
    ]
    chars = sorted(set(''.join(v for _, row in lines for v in row)))
    codes = {c: f'{i:02x}' for i, c in enumerate(chars, 32)}
    cmap = f"""begincmap
1 begincodespacerange
<00> <ff>
endcodespacerange
{len(chars)} beginbfchar
""" + ''.join(f'<{v}> <{ord(k):04x}>\n' for k,v in codes.items()) + 'endbfchar\nendcmap'
    content = ''.join(f'BT /F1 10 Tf {20+i*100} {y} Td <' +
                      ''.join(codes[c] for c in value) + '> Tj ET\n'
                      for y,row in lines for i,value in enumerate(row) if value)
    def stream(code):
        return f'<< /Length {len(code)} >>\nstream\n{code}\nendstream'
    objects = ['<< /Type /Catalog /Pages 2 0 R >>',
               '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
               '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1700 800] '
               '/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
               '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /ToUnicode 6 0 R >>',
               stream(content), stream(cmap)]
    text = '%PDF-1.4\n'
    offsets = []
    for i, obj in enumerate(objects,1):
        offsets.append(len(text))
        text += f'{i} 0 obj\n{obj}\nendobj\n'
    start = len(text)
    text += 'xref\n0 7\n0000000000 65535 f \n'
    text += ''.join(f'{v:010d} 00000 n \n' for v in offsets)
    text += f'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n'
    return text.encode('ascii')

stdout.buffer.write(pdf() if argv[1]=='pdf' else spreadsheet(argv[1],argv[2]))

