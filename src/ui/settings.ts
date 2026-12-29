/**
 * The options of pyDEA's GUI as changes to the parameters
 * (gui_modules/options_frame_gui.py, categories_checkbox_gui.py,
 * params_frame_gui.py, text_for_weights_gui.py). The parameters are the one
 * source of truth: the page shows them and every control changes them, as
 * in pyDEA. No DOM, so it is tested in Node.
 */
import { CATEGORY_AND_DATA_PARAMETERS, DeaError, emptyParameters, isPyFloat, parameterList, parseMissingValues, parseReturnsToScale, pyFloat, pyStrip, restrictionCategories, RETURNS_TO_SCALE } from '../core/params.ts';
import type { Parameters, ReturnsToScale } from '../core/params.ts';
import { createBounds } from '../core/restrictions.ts';
import { categoryNames, letterOf } from './grid.ts';
import type { Grid } from './grid.ts';

/** The parameters pyDEA's GUI starts with. */
export function defaultParameters(): Parameters {
  return {
    ...emptyParameters(),
    RETURN_TO_SCALE: 'VRS',
    ORIENTATION: 'input',
    DEA_FORM: 'env',
    MODEL_TYPE: 'radial',
    MULTIPLIER_MODEL_TOLERANCE: '0',
    MISSING_VALUES: 'leave out',
  };
}

export type Role = 'input' | 'output';
/** What a column is used as in the data table's "Use column as" list: an input, an output or the categorical variable (one column at most). */
export type ColumnUse = Role | 'categorical';
const ROLE_PARAMETER = { input: 'INPUT_CATEGORIES', output: 'OUTPUT_CATEGORIES' } as const;

export function roleOf(params: Parameters, category: string): Role | null {
  if (parameterList(params.INPUT_CATEGORIES).includes(category)) return 'input';
  if (parameterList(params.OUTPUT_CATEGORIES).includes(category)) return 'output';
  return null;
}

const without = (value: string, category: string, separator: string) =>
  parameterList(value)
    .filter((c) => c !== category)
    .join(separator);

/**
 * Ticks a column's Input or Output box, or unticks both (role null). As in
 * pyDEA, a category is never both; a category that stops being an input or
 * output loses its non-discretionary and weakly disposable marks, and is no
 * longer the categorical variable once it is an input or output.
 */
export function setRole(params: Parameters, category: string, role: Role | null): Parameters {
  const p = { ...params };
  p.INPUT_CATEGORIES = without(p.INPUT_CATEGORIES, category, ';');
  p.OUTPUT_CATEGORIES = without(p.OUTPUT_CATEGORIES, category, ';');
  if (role) {
    const name = ROLE_PARAMETER[role];
    p[name] = [...parameterList(p[name]), category].join(';');
    if (p.CATEGORICAL_CATEGORY === category) p.CATEGORICAL_CATEGORY = '';
  } else {
    p.NON_DISCRETIONARY_CATEGORIES = without(p.NON_DISCRETIONARY_CATEGORIES, category, '; ');
    p.WEAKLY_DISPOSAL_CATEGORIES = without(p.WEAKLY_DISPOSAL_CATEGORIES, category, '; ');
  }
  return p;
}

export type CategoryFlag = 'NON_DISCRETIONARY_CATEGORIES' | 'WEAKLY_DISPOSAL_CATEGORIES';

export function hasFlag(params: Parameters, flag: CategoryFlag, category: string): boolean {
  return parameterList(params[flag]).includes(category);
}

/** The Non-discretionary and Weakly disposable boxes (pyDEA joins them with '; '). */
export function setFlag(params: Parameters, flag: CategoryFlag, category: string, on: boolean): Parameters {
  const list = parameterList(params[flag]).filter((c) => c !== category);
  if (on) list.push(category);
  return { ...params, [flag]: list.join('; ') };
}

/** The returns-to-scale boxes that are ticked; an unreadable value shows as pyDEA's default, VRS. */
export function returnsToScale(params: Parameters): ReturnsToScale[] {
  try {
    return parseReturnsToScale(params.RETURN_TO_SCALE);
  } catch (error) {
    if (error instanceof DeaError) return ['VRS'];
    throw error;
  }
}

/** Ticks or unticks a returns-to-scale box. At least one stays ticked, as in pyDEA. */
export function setReturnsToScale(params: Parameters, rts: ReturnsToScale, on: boolean): Parameters {
  const chosen = new Set(returnsToScale(params));
  if (on) chosen.add(rts);
  else if (chosen.size > 1) chosen.delete(rts);
  return { ...params, RETURN_TO_SCALE: RETURNS_TO_SCALE.filter((r) => chosen.has(r)).join(';') };
}

export const isSbm = (params: Parameters) => pyStrip(params.MODEL_TYPE) === 'SBM';

/** The measure radios: SBM switches to the envelopment form and clears two phase and super efficiency; radial leaves non-oriented. */
export function setMeasure(params: Parameters, measure: 'radial' | 'SBM'): Parameters {
  const p = { ...params, MODEL_TYPE: measure };
  if (measure === 'SBM') {
    p.DEA_FORM = 'env';
    p.MAXIMIZE_SLACKS = '';
    p.USE_SUPER_EFFICIENCY = '';
  } else if (p.ORIENTATION === 'non') p.ORIENTATION = 'input';
  return p;
}

/** The form radios: the multiplier form has no two phase. */
export function setForm(params: Parameters, form: 'env' | 'multi'): Parameters {
  const p = { ...params, DEA_FORM: form };
  if (form === 'multi') p.MAXIMIZE_SLACKS = '';
  return p;
}

/**
 * Which controls are unavailable (pyDEA disables them): two phase with the
 * multiplier form or SBM, super efficiency and the multiplier form with
 * SBM, and non-oriented without SBM. A box that is still ticked stays
 * available, so it can be unticked (a loaded parameters file can tick it).
 */
export function unavailable(params: Parameters) {
  const sbm = isSbm(params);
  return {
    twoPhase: (sbm || params.DEA_FORM === 'multi') && !params.MAXIMIZE_SLACKS,
    superEfficiency: sbm && !params.USE_SUPER_EFFICIENCY,
    multiplier: sbm && params.DEA_FORM !== 'multi',
    nonOriented: !sbm && params.ORIENTATION !== 'non',
  };
}

/** The categorical variable's choices: usable categories that are neither inputs nor outputs. */
export function categoricalChoices(params: Parameters, usable: readonly string[]): string[] {
  return usable.filter((c) => roleOf(params, c) === null);
}

/**
 * Takes out of the parameters the categories that no column has any more: such
 * a category stops being an input, output or the categorical variable.
 * `categories` are the names that columns hold (categoryNames), so a chosen
 * column stays, whether or not it can be used. Restrictions are left to the
 * weights editor.
 */
export function dropUnusable(params: Parameters, categories: readonly string[]): Parameters {
  let p = params;
  for (const c of [...parameterList(p.INPUT_CATEGORIES), ...parameterList(p.OUTPUT_CATEGORIES)]) {
    if (!categories.includes(c)) p = setRole(p, c, null);
  }
  if (p.CATEGORICAL_CATEGORY && !categories.includes(p.CATEGORICAL_CATEGORY)) p = { ...p, CATEGORICAL_CATEGORY: '' };
  return p;
}

const WARNING = (name: string) => `Parameter <${name}> does not have valid values. It will be set to default`;

/**
 * pyDEA's OptionsFrame.set_params_values after loading a parameters file:
 * values the options can't show are set to the default, with pyDEA's
 * warnings. Returns the parameters and the warnings.
 */
export function normalizeLoaded(params: Parameters, usable: readonly string[]): { params: Parameters; warnings: string[] } {
  const p = { ...params };
  const warnings: string[] = [];
  try {
    p.RETURN_TO_SCALE = parseReturnsToScale(p.RETURN_TO_SCALE).join(';');
  } catch (error) {
    if (!(error instanceof DeaError)) throw error;
    warnings.push(WARNING('RETURN_TO_SCALE'));
    p.RETURN_TO_SCALE = 'VRS';
  }
  if (!['input', 'output', 'both', 'non'].includes(p.ORIENTATION)) {
    warnings.push(WARNING('ORIENTATION'));
    p.ORIENTATION = 'input';
  }
  if (!['env', 'multi'].includes(p.DEA_FORM)) {
    warnings.push(WARNING('DEA_FORM'));
    p.DEA_FORM = 'env';
  }
  const measure = pyStrip(p.MODEL_TYPE);
  if (measure === '') p.MODEL_TYPE = 'radial';
  else if (measure !== 'radial' && measure !== 'SBM') {
    warnings.push(WARNING('MODEL_TYPE'));
    p.MODEL_TYPE = 'radial';
  }
  // parameter files written before MISSING_VALUES existed leave it empty,
  // which selects 'leave out' without a warning
  try {
    p.MISSING_VALUES = parseMissingValues(p.MISSING_VALUES);
  } catch (error) {
    if (!(error instanceof DeaError)) throw error;
    warnings.push(WARNING('MISSING_VALUES'));
    p.MISSING_VALUES = 'leave out';
  }
  if (p.CATEGORICAL_CATEGORY && !categoricalChoices(p, usable).includes(p.CATEGORICAL_CATEGORY)) {
    warnings.push(`Category: <${p.CATEGORICAL_CATEGORY}> cannot be chosen as a categorical variable`);
    p.CATEGORICAL_CATEGORY = '';
  }
  const tolerance = p.MULTIPLIER_MODEL_TOLERANCE;
  if (!isPyFloat(tolerance) || pyFloat(tolerance) < 0) {
    warnings.push(`Value: <${tolerance}> is not valid as a multiplier model tolerance`);
    p.MULTIPLIER_MODEL_TOLERANCE = '0';
  }
  return { params: p, warnings };
}

/**
 * Loading a parameters file without its data (pyDEA's "Load without data"):
 * the file's options with the current data's categories, restrictions and
 * file names.
 */
export function keepDataFields(loaded: Parameters, current: Parameters): Parameters {
  const p = { ...loaded };
  for (const name of CATEGORY_AND_DATA_PARAMETERS) p[name] = current[name];
  return p;
}

/** The inputs and then the outputs the parameters name that no column has, each sorted, as pyDEA lists them. */
export function missingFromData(params: Parameters, categories: readonly string[]): string[] {
  return [params.INPUT_CATEGORIES, params.OUTPUT_CATEGORIES].flatMap((value) => parameterList(value).filter((c) => !categories.includes(c)).sort());
}

/**
 * Loading a parameters file with data: inputs and outputs that the data
 * doesn't have are dropped, as pyDEA's load_data_file_and_related_params
 * does, and so are their non-discretionary and weakly disposable marks.
 */
export function fitToData(params: Parameters, usable: readonly string[]): Parameters {
  const p = { ...params };
  const keep = (name: 'INPUT_CATEGORIES' | 'OUTPUT_CATEGORIES', separator: string) =>
    (p[name] = parameterList(p[name])
      .filter((c) => usable.includes(c))
      .join(separator));
  keep('INPUT_CATEGORIES', ';');
  keep('OUTPUT_CATEGORIES', ';');
  const chosen = [...parameterList(p.INPUT_CATEGORIES), ...parameterList(p.OUTPUT_CATEGORIES)];
  for (const flag of ['NON_DISCRETIONARY_CATEGORIES', 'WEAKLY_DISPOSAL_CATEGORIES'] as const) {
    p[flag] = parameterList(p[flag])
      .filter((c) => chosen.includes(c))
      .join('; ');
  }
  return p;
}

/**
 * The categories `loaded` marks as non-discretionary or weakly disposable
 * whose marks `fitted` (fitToData) left out, as messages. Not those already
 * reported as `missing`.
 */
export function unusedMarks(loaded: Parameters, fitted: Parameters, missing: readonly string[]): string[] {
  const flags = [
    ['NON_DISCRETIONARY_CATEGORIES', 'non-discretionary'],
    ['WEAKLY_DISPOSAL_CATEGORIES', 'weakly disposable'],
  ] as const;
  return flags.flatMap(([flag, mark]) => {
    const kept = parameterList(fitted[flag]);
    return [...new Set(parameterList(loaded[flag]))]
      .filter((c) => !kept.includes(c) && !missing.includes(c))
      .map((c) => `The parameters mark <${c}> as ${mark}, but it is not one of their inputs or outputs.`);
  });
}

export type RestrictionKind = 'ABS_WEIGHT_RESTRICTIONS' | 'VIRTUAL_WEIGHT_RESTRICTIONS' | 'PRICE_RATIO_RESTRICTIONS';

export const RESTRICTION_KINDS: readonly { name: RestrictionKind; label: string; example: string }[] = [
  { name: 'ABS_WEIGHT_RESTRICTIONS', label: 'absolute', example: 'Input1 <= 0.02' },
  { name: 'VIRTUAL_WEIGHT_RESTRICTIONS', label: 'virtual', example: 'Input1 >= 0.34' },
  { name: 'PRICE_RATIO_RESTRICTIONS', label: 'price ratio', example: 'Input1/Input2 <= 5' },
];

export interface CheckedLine {
  text: string;
  /** The reason the line is not a valid restriction of this kind. */
  error?: string;
}

/**
 * pyDEA's TextForWeights.validate_weights: each non-empty line is parsed on
 * its own against the usable categories, and must be a price ratio in the
 * price ratio box and not one in the others. The parameter gets the valid
 * lines, joined by '; '.
 */
export function checkRestrictions(text: string, kind: RestrictionKind, usable: readonly string[]): { lines: CheckedLine[]; value: string } {
  const categories = new Set(usable);
  const lines: CheckedLine[] = text.split(/\r\n|\r|\n/).map((line) => {
    const constraint = pyStrip(line);
    if (!constraint) return { text: line };
    let isRatio: boolean;
    try {
      const bounds = createBounds([constraint], categories);
      isRatio = bounds.some((b) => b.key.kind === 'ratio');
    } catch (error) {
      if (error instanceof DeaError) return { text: line, error: error.message };
      throw error;
    }
    if (kind === 'PRICE_RATIO_RESTRICTIONS' && !isRatio) return { text: line, error: `Constraint ${constraint} is not a price ratio constraint` };
    if (kind !== 'PRICE_RATIO_RESTRICTIONS' && isRatio) {
      const type = kind === 'ABS_WEIGHT_RESTRICTIONS' ? 'absolute' : 'virtual';
      return { text: line, error: `Constraint ${constraint} is a price ratio constraint. Use ${type} weight restriction type constraint instead.` };
    }
    return { text: line };
  });
  const value = lines
    .filter((l) => !l.error && pyStrip(l.text))
    .map((l) => pyStrip(l.text))
    .join('; ');
  return { lines, value };
}

/** The restrictions: in the parameters, and in the weights editor as text and as the lines last checked. */
export interface Restrictions {
  params: Parameters;
  texts: Record<RestrictionKind, string>;
  lines: Record<RestrictionKind, CheckedLine[]> | null;
}

/**
 * Leaves out the restrictions on categories whose names chosen columns take
 * (namesTaken), before the renames: they were not written for these columns,
 * and would come to apply to them. A price ratio with such a category is left
 * out as a whole. Returns what is left, and a message for each column whose
 * new name had any; `grid` has the new names.
 */
export function leaveOutRestrictions(restrictions: Restrictions, taken: readonly string[], grid: Grid): Restrictions & { messages: string[] } {
  const params = { ...restrictions.params };
  const texts = { ...restrictions.texts };
  const lines = restrictions.lines && { ...restrictions.lines };
  const leftOut = new Map<string, string[]>();
  const categories = categoryNames(grid);
  for (const { name: kind } of taken.length ? RESTRICTION_KINDS : []) {
    const nameTaken = (restriction: string) => restrictionCategories(kind, restriction, categories).find((c) => taken.includes(c));
    const items = parameterList(params[kind]);
    const kept = items.filter((item) => nameTaken(item) === undefined);
    if (kept.length < items.length) params[kind] = kept.join('; ');
    // the parameters have the lines of the editor that were valid when last checked, so its lines are the ones to report
    const all = texts[kind].split('\n');
    const stays = all.map((line) => {
      const name = nameTaken(line);
      if (name !== undefined) leftOut.set(name, [...(leftOut.get(name) ?? []), `<${pyStrip(line)}>`]);
      return name === undefined;
    });
    texts[kind] = all.filter((_, i) => stays[i]).join('\n');
    if (lines) lines[kind] = lines[kind].filter((_, i) => stays[i] ?? true);
  }
  const messages = [...leftOut].map(([name, list]) => {
    const now = `column ${letterOf(grid, (grid.names ?? []).findIndex((n) => n?.held && n.name === name))} is now called ${name}`;
    return list.length === 1
      ? `The weight restriction ${list[0]} was left out, because ${now}. Write it again if it is meant for this column.`
      : `The weight restrictions ${list.join(', ')} were left out, because ${now}. Write them again if they are meant for this column.`;
  });
  return { params, texts, lines, messages };
}

/** The text of a restrictions box for a parameter value: one restriction per line. */
export function restrictionsText(value: string): string {
  return parameterList(value).join('\n');
}
