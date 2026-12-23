/** Helpers for the I/O tests: the reference cases' data files and pyDEA's output files. */
import fs from 'node:fs';
import path from 'node:path';
import readXlsxFile from 'read-excel-file/universal-single-thread';
import { makeParameters } from '../src/core/index.ts';
import { readDataFile, tableToData } from '../src/io/index.ts';
import type { InputData } from '../src/io/index.ts';
import type { Parameters } from '../src/core/index.ts';
import { REFERENCE_ROOT, caseDataFile } from './reference.ts';
import type { Reference } from './reference.ts';

/**
 * The path of a case's data file. `<pyDEA>/tests/` (pyDEA's own test data)
 * is tests/reference/data/pydea-tests/, a copy of those files from pyDEA
 * 3fee3af; other paths are relative to tests/reference/cases.
 */
export function caseDataPath(name: string): string {
  const file = caseDataFile(name);
  if (file.startsWith('<pyDEA>/tests/')) return path.join(REFERENCE_ROOT, 'data', 'pydea-tests', file.slice('<pyDEA>/tests/'.length));
  return path.join(REFERENCE_ROOT, 'cases', file);
}

/** A case's data file as webDEA reads it. */
export async function caseInput(name: string): Promise<InputData> {
  const file = caseDataPath(name);
  return tableToData(await readDataFile(file, fs.readFileSync(file)));
}

/** The parameters pyDEA wrote on the Parameters sheet of the given output file ('xlsx' or 'csv'). */
export function writtenParameters(reference: Reference & { overrides?: { DATA_FILE: string; OUTPUT_FILE: string[] } }, format: 'xlsx' | 'csv'): Parameters {
  const overrides = reference.overrides!;
  return makeParameters({
    ...reference.parameters,
    DATA_FILE: overrides.DATA_FILE,
    OUTPUT_FILE: overrides.OUTPUT_FILE[format === 'xlsx' ? 0 : 1],
  });
}

export function pydeaCsvFiles(name: string): Map<string, string> {
  const dir = path.join(REFERENCE_ROOT, 'pydea', name, 'result');
  return new Map(fs.readdirSync(dir).map((f) => [f.slice(0, -'.csv'.length), fs.readFileSync(path.join(dir, f), 'utf8')]));
}

export type XlsxCell = string | number | boolean | Date | null;

/** pyDEA's result.xlsx, sheet by sheet, in workbook order. */
export async function pydeaXlsx(name: string): Promise<{ sheet: string; data: XlsxCell[][] }[]> {
  return readXlsxFile(new Uint8Array(fs.readFileSync(path.join(REFERENCE_ROOT, 'pydea', name, 'result.xlsx'))), { trim: false });
}
