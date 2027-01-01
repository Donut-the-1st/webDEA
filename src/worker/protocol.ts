/** Messages between the page and the worker that reads files, runs models and writes files. */
import type { Parameters } from '../core/params.ts';
import type { CsvStyle, DataTable, DecimalMark, DataTableToSave, InputData, OutputFormat, OutputSheet, SolutionFile } from '../io/index.ts';

/** What the page asks for, and what each request answers with. */
export interface Requests {
  /** The sheet names of an xlsx file. */
  sheetNames: { request: { bytes: ArrayBuffer }; response: string[] };
  /** A data file read as pyDEA reads it. */
  readData: { request: { fileName: string; bytes: ArrayBuffer; sheet: string; decimalMark?: DecimalMark; headingRow?: number }; response: DataTable };
  /** A run of every model the parameters ask for, and its solution sheets. */
  run: { request: { input: InputData; params: Parameters }; response: RunResult };
  /** A solution file: xlsx, or a zip file of csv files. */
  solutionFile: { request: { sheets: OutputSheet[]; params: Parameters; format: OutputFormat; csvStyle: CsvStyle }; response: SolutionFile };
  /** The edited data as an xlsx or csv file. */
  dataFile: { request: { fileName: string; table: DataTableToSave; sheet: string; existing?: Uint8Array }; response: Uint8Array };
}

export type RequestType = keyof Requests;

export interface RunResult {
  sheets: OutputSheet[];
  /** pyDEA's warnings about missing values: the DMUs left out and the dummy values used. */
  warnings: string[];
  /** Errors pyDEA reports after the results (peel the onion stopped early). */
  errors: string[];
  milliseconds: number;
  /** Number of models solved (with second phases). */
  models: number;
}

export type WorkerRequest = { [T in RequestType]: { id: number; type: T } & Requests[T]['request'] }[RequestType];

/** What the page sends every worker before the first run: HiGHS's compiled module. It has no answer but `ready` or `loadError`. */
export interface WorkerInit {
  type: 'init';
  module: WebAssembly.Module;
}

export type WorkerMessage =
  | { type: 'ready'; highsVersion: string }
  | { type: 'loadError'; message: string }
  | { type: 'progress'; id: number; done: number; total: number }
  | { type: 'done'; id: number; response: unknown }
  /** `user`: an error pyDEA reports to the user (a DeaError), not a bug. */
  | { type: 'failed'; id: number; message: string; user: boolean };
