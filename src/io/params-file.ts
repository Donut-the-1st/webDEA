/**
 * pyDEA's parameters text file (pyDEA/core/data_processing/parameters.py):
 * one `<NAME> {value}` per line, `#` starts a comment.
 *
 * In the browser a parameters file names its data file but webDEA cannot
 * open a path: DATA_FILE is kept as it is, and dataFileName() gives the file
 * name the user is asked for. When webDEA writes a parameters file,
 * DATA_FILE holds the name of the data file that was loaded, with no folder.
 */
import { DeaError, emptyParameters, PARAMETER_NAMES } from '../core/params.ts';
import type { ParameterName, Parameters } from '../core/params.ts';
import { decodeText, pyLines, universalNewlines } from './text.ts';

/**
 * pyDEA's pattern `<(\w[\w ]*)>\s*{((?imsux:\S.*|))}`: the value runs to the
 * last `}` on the line (`.` matches any character), so a line holds one
 * parameter. Python's `\w` is a Unicode letter, digit or underscore.
 */
const PARAMETER = /<([\p{L}\p{N}_][\p{L}\p{N}_ ]*)>\s*\{(\S[\s\S]*|)\}/gu;

const NAMES = new Set<string>(PARAMETER_NAMES);

/**
 * pyDEA's parse_parameters_from_file on the file's text. Unknown names are
 * ignored, a repeated name keeps its last value, and every name not in the
 * file is an empty string. `fileName` is used in the message for a file
 * with no valid parameter.
 */
export function parseParameters(text: string, fileName = ''): Parameters {
  const params = emptyParameters();
  let parsed = 0;
  // Python reads the file with universal newlines: '\r' and '\r\n' end a line too
  for (const rawLine of pyLines(universalNewlines(text))) {
    // extract_comment: everything from the first '#' is dropped
    const hash = rawLine.indexOf('#');
    const line = hash === -1 ? rawLine : rawLine.slice(0, hash);
    for (const match of line.matchAll(PARAMETER)) {
      const name = match[1]!;
      if (NAMES.has(name)) {
        params[name as ParameterName] = match[2]!;
        parsed++;
      }
    }
  }
  if (parsed === 0) throw new DeaError(`File ${fileName} does not contain any valid parameter values`);
  return params;
}

/** Reads a parameters file's bytes (UTF-8, or Windows-1252 if not valid UTF-8; see src/io/text.ts). */
export function readParametersFile(fileName: string, bytes: Uint8Array | ArrayBuffer): Parameters {
  return parseParameters(decodeText(bytes), fileName);
}

/** pyDEA's write_parameters_to_file: one `<name> {value}` line per parameter, in pyDEA's order. */
export function formatParameters(params: Parameters): string {
  return PARAMETER_NAMES.map((name) => `<${name}> {${params[name]}}\n`).join('');
}

/**
 * The parameters whose value a parameters file can't hold: read back, it is
 * cut or empty. The format, pyDEA's, has no way to write a `#` (a comment)
 * or a line break in a value (docs/differences.md).
 */
export function unsavableParameters(params: Parameters): ParameterName[] {
  const back = parseParameters(formatParameters(params));
  return PARAMETER_NAMES.filter((name) => back[name] !== params[name]);
}

/** The last part of a path, splitting on both '/' and '\' (a parameters file may come from Windows or Linux). */
export function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/** The name of the data file a parameters file asks for: DATA_FILE without its folder ('' if not set). */
export function dataFileName(params: Parameters): string {
  return baseName(params.DATA_FILE.trim());
}

/**
 * Picks the data file a parameters file names from the files the user
 * chose: the one whose name equals DATA_FILE's file name, or failing that
 * the one that equals it ignoring case. Returns undefined if none does.
 */
export function matchDataFile<T extends { name: string }>(params: Parameters, files: readonly T[]): T | undefined {
  const wanted = dataFileName(params);
  if (!wanted) return undefined;
  return files.find((f) => f.name === wanted) ?? files.find((f) => f.name.toLowerCase() === wanted.toLowerCase());
}
