import fs from 'node:fs';
import * as XLSX from '@e965/xlsx';
import ExcelJS from 'exceljs';
import writeXlsxFile from 'write-excel-file/node';
import readExcel from 'read-excel-file/node';
import { execSync } from 'node:child_process';
const nums = [156.6423535874508, 8724710.964911133, 0.1 + 0.2, 1 / 3, 1e-7 / 3, 123456789.12345679, 1e15 + 0.5, 5e-324, 2 ** 53 + 2];
const sheet = 'Données 2024 (v1)';
const rows = [['DMU', 'x'], ...nums.map((n, i) => [i === 0 ? 'H 1' : String(i), n])];
// SheetJS
{ const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheet); fs.writeFileSync('w_sheetjs.xlsx', XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })); }
// ExcelJS
{ const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(sheet); rows.forEach((r) => ws.addRow(r)); await wb.xlsx.writeFile('w_exceljs.xlsx'); }
// write-excel-file
{ const data = rows.map((r) => r.map((v) => ({ value: v, type: typeof v === 'number' ? Number : String }))); await writeXlsxFile(data, { sheet }).toFile('w_wef.xlsx'); }
for (const f of ['w_sheetjs.xlsx', 'w_exceljs.xlsx', 'w_wef.xlsx']) {
  const xml = execSync(`unzip -p ${f} 'xl/worksheets/sheet1.xml'`).toString();
  const vs = [...xml.matchAll(/<v>([^<]*)<\/v>/g)].map((m) => m[1]).filter((v) => /[.e]|^\d{6,}/.test(v));
  const back = { sheetjs: XLSX.read(fs.readFileSync(f)), };
  const sj = XLSX.utils.sheet_to_json(back.sheetjs.Sheets[back.sheetjs.SheetNames[0]], { header: 1, raw: true }).slice(1).map((r) => r[1]);
  const ref = (await readExcel(fs.readFileSync(f)))[0];
  console.log(f, 'sheetName:', back.sheetjs.SheetNames[0] === sheet, '| XML values:', vs.join(' '), '| exact after reading (SheetJS / read-excel-file):', nums.every((n, i) => sj[i] === n), nums.every((n, i) => ref.data[i + 1][1] === n));
}
// csv: Papa Parse
import Papa from 'papaparse';
const csv = Papa.unparse(rows);
const parsed = Papa.parse(csv, { dynamicTyping: true }).data.slice(1).map((r) => r[1]);
console.log('papaparse csv round trip exact:', nums.every((n, i) => parsed[i] === n), csv.split('\n')[3]);
