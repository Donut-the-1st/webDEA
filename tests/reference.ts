/** The reference set (tests/reference/pydea, written by scripts/make_reference.py) for webDEA's tests. */
import fs from 'node:fs';
import path from 'node:path';
import type { DeaData, Parameters, SourceData } from '../src/core/index.ts';
import type { DmuStatus } from '../src/core/models.ts';

export const REFERENCE_ROOT = path.join(import.meta.dirname, 'reference');

export type Num = number | 'inf' | '-inf' | 'nan';
type Name = string | number;

export interface ReferenceDmu {
  name: Name;
  status: number;
  efficiency?: Num;
  lambdas?: Record<string, Num>;
  inputDuals?: Record<string, Num>;
  outputDuals?: Record<string, Num>;
  vrsDual?: Num;
  efficient?: boolean;
  rtsClassification?: 'CRS' | 'IRS' | 'DRS';
  warnings?: string[];
  onionRank?: number | string;
  superEfficiencyWithinTier?: Num | string;
}

export interface ReferenceModel {
  model: string;
  measure: 'radial' | 'SBM';
  orientation: 'input' | 'output' | 'non';
  returnsToScale: 'CRS' | 'VRS' | 'NIRS' | 'NDRS';
  phase: 1 | 2;
  solutionType: string;
  rtsLabel?: string;
  dmus: ReferenceDmu[];
}

export interface Reference {
  case: string;
  parameters: Parameters;
  errors: string[];
  /** Warnings pyDEA showed before going on (DMUs left out because of missing values, dummy values). */
  warnings: string[];
  crash: { type: string; message: string } | null;
  /** The DMUs pyDEA left out because of missing values, each with the categories it has no value for. */
  leftOutDmus?: [Name, Name[]][];
  /** The (DMU, category) pairs whose value is missing; `data` holds dummy values for them. */
  missingValues?: [Name, Name][];
  data?: { dmus: Name[]; categories: Name[]; values: Num[][] };
  pyDEACategoryOrder?: { inputs: Name[]; outputs: Name[] };
  models?: ReferenceModel[];
}

export const num = (v: Num): number => (v === 'inf' ? Infinity : v === '-inf' ? -Infinity : v === 'nan' ? Number.NaN : v);

/** pyDEA's LP status codes (pyDEA/core/utils/lp_utils.py) as webDEA's statuses. */
export const STATUS: Record<number, DmuStatus> = {
  0: 'notSolved',
  1: 'optimal',
  [-1]: 'infeasible',
  [-2]: 'unbounded',
  [-3]: 'error',
  [-100]: 'infeasibleOrUnbounded',
  [-101]: 'negativeScore',
};

export function referenceCases(): string[] {
  return fs
    .readdirSync(path.join(REFERENCE_ROOT, 'cases'))
    .filter((file) => file.endsWith('.txt'))
    .map((file) => file.slice(0, -'.txt'.length))
    .sort();
}

/** A case pyDEA stops with a message and no results. One has no `error_` name. */
export const isErrorCase = (name: string): boolean => name.startsWith('error_') || name === 'env_virtual_negative_two_phase_free';

export function loadReference(name: string): Reference {
  return JSON.parse(fs.readFileSync(path.join(REFERENCE_ROOT, 'pydea', name, 'reference.json'), 'utf8'));
}

/**
 * The data pyDEA's models used, as webDEA's data: names as String() spells
 * them (as the reference's keys do). With missing values, DMUs are left out
 * and dummy values filled in already; a run needs the file's own data then.
 */
export function referenceData(reference: Reference): DeaData {
  const data = reference.data!;
  const dmus = data.dmus.map(String);
  return {
    dmus,
    categories: data.categories.map(String),
    values: data.values.map((row) => row.map(num)),
    ...(reference.missingValues ? { missing: reference.missingValues.map(([d, c]) => [dmus.indexOf(String(d)), String(c)] as const) } : {}),
  };
}

/** Whether a case's data file has missing values, so that it must be run from the file. */
export const hasMissingValues = (name: string): boolean => name.includes('_missing_');

export function categoryOrder(reference: Reference): { inputs: string[]; outputs: string[] } {
  const order = reference.pyDEACategoryOrder!;
  return { inputs: order.inputs.map(String), outputs: order.outputs.map(String) };
}

/** A case's parameter file's DATA_FILE, for error cases (they have no data in reference.json). */
export function caseDataFile(name: string): string {
  const text = fs.readFileSync(path.join(REFERENCE_ROOT, 'cases', `${name}.txt`), 'utf8');
  return /<DATA_FILE>\s*\{([^}]*)\}/.exec(text)![1]!;
}

/**
 * Reads one of the small csv files in tests/reference/data (no quoting,
 * comma separated, first row the categories; an empty cell is null). Only
 * for the error cases, whose names and values webDEA's reader would refuse.
 */
export function readSmallCsv(file: string): SourceData {
  const lines = fs.readFileSync(path.join(REFERENCE_ROOT, 'cases', file), 'utf8').trim().split(/\r?\n/);
  const header = lines[0]!.split(',');
  const rows = lines.slice(1).map((line) => line.split(','));
  return {
    dmus: rows.map((r) => r[0]!),
    categories: header.slice(1),
    values: rows.map((r) => r.slice(1).map((v) => (v.trim() === '' ? null : Number(v)))),
  };
}
