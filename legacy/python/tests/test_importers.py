import io
import unittest
import zipfile
from unittest.mock import patch

import openpyxl
from importers import read_orders, read_wagons, fraction_key, owner_parts

HEAD = ["№ заявки","Действует до","№ наряда","Станция назначения","Дорога","Грузополучатель","Продукция","Соб","Кол-во ваг.","Отправка","Род ваг","Дата погрузки","Примечание"]
ROW = ["12345678","","0001","Пункт А","","","5-20","Оператор А + Оператор Б",12,"ГО","ПВ","",""]
ROWS=[HEAD,ROW,ROW,["Вагоны прибывшие в отстой берем в погрузку"]]


class ImportTests(unittest.TestCase):
    def test_xlsx_preserves_repeated_rows(self):
        wb=openpyxl.Workbook()
        for row in ROWS: wb.active.append(row)
        f=io.BytesIO();wb.save(f)
        r=read_orders(f.getvalue(),"test.xlsx")
        self.assertEqual(len(r["orders"]),2)
        self.assertNotEqual(r["orders"][0]["id"],r["orders"][1]["id"])
        self.assertEqual(r["orders"][0]["owners"],["Оператор А","Оператор Б"])
        self.assertTrue(r["outstay_allowed"])

    def test_ods(self):
        xml='<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Тест">'
        for r in ROWS:
            xml+='<table:table-row>'+''.join('<table:table-cell><text:p>'+str(v)+'</text:p></table:table-cell>' for v in r)+'</table:table-row>'
        xml+='</table:table></office:spreadsheet></office:body></office:document-content>'
        f=io.BytesIO()
        with zipfile.ZipFile(f,'w') as z:z.writestr('content.xml',xml)
        r=read_orders(f.getvalue(),"test.ods")
        self.assertEqual(len(r["orders"]),2)
        self.assertEqual(r["orders"][0]["quantity"],12)

    def test_fraction_variants(self):
        self.assertEqual(fraction_key("Щ5/20"),fraction_key("5–20"))
        self.assertEqual(fraction_key("БХ (0-20)"),fraction_key("0-20(БХ)"))
        self.assertEqual(fraction_key("0*63"),fraction_key("0-63"))

    def test_complex_field(self):
        owners,complex_field=owner_parts("5 ваг. оборудовано + 3: 2 Оператор А + 1 Оператор Б (подход)")
        self.assertTrue(complex_field)
        self.assertEqual(owners,["Оператор А","Оператор Б"])

    def test_pdf_table_preserves_direction_and_location(self):
        header=["Владелец\nвагона","№\nвагона"]+[""]*14
        row=["Оператор А","12345678","ПВ","20","Исправный","01.01.2030","12:00","10","0","Щ5/20","Пункт А(1)","Станция","Путь 7","Клиент","1","2"]
        class Page:
            page_number=1
            def extract_text(self):return "Простой вагонов на 1 января 22 час 00 мин"
            def extract_tables(self):return [[header,row]]
        class Doc:
            pages=[Page()]
            def __enter__(self):return self
            def __exit__(self,*args):pass
        with patch("importers.pdfplumber.open",return_value=Doc()):
            out=read_wagons(b"mock")
        self.assertEqual(out["wagons"][0]["direction"],"Пункт А(1)")
        self.assertEqual(out["wagons"][0]["path"],"7")


if __name__=="__main__":
    unittest.main()
