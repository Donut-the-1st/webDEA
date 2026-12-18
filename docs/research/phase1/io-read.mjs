import fs from 'node:fs';
import * as XLSX from '@e965/xlsx';
import ExcelJS from 'exceljs';
import readExcel from 'read-excel-file/node';
const expected = [156.6423535874508, 8724710.964911133, 0.1 + 0.2, 1 / 3, 1e-7 / 3, 123456789.12345679, 1e15 + 0.5, 5e-324];
const buf = fs.readFileSync('t.xlsx');
const check = (name, sheets, cells) => console.log(name, JSON.stringify(sheets), 'numbersExact:', expected.every((v) => cells.includes(v)), JSON.stringify(cells.filter((c) => typeof c === 'number' && !expected.includes(c))));
{ const wb = XLSX.read(buf); const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true }); check('sheetjs', wb.SheetNames, rows.flat()); console.log('  dmu names', rows.slice(1).map(r=>r[0])); }
{ const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); const cells = []; const ws = wb.worksheets[0]; ws.eachRow((r) => r.values.forEach((v) => cells.push(v))); check('exceljs', wb.worksheets.map((w) => w.name), cells); }
{ const sheets = await readExcel(buf); const rows = sheets[0].data; check('read-excel-file', sheets.map(s=>s.sheet), rows.flat()); console.log('  dmu names', rows.slice(1).map(r=>r[0])); }
