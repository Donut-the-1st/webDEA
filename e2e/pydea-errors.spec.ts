/**
 * The error cases of the reference set (tests/reference/cases/error_*.txt and
 * env_virtual_negative_two_phase_free, see isErrorCase in tests/reference.ts)
 * loaded in the page from their parameters file and data file, then run.
 *
 * pyDEA's CLI stops each of them with an error (tests/reference-models.test.ts
 * compares webDEA's core with those messages). Loaded in pyDEA's GUI, some
 * never reach that error, and the page mostly does what the GUI does:
 * - a value the option controls don't have is replaced by the default, with
 *   the GUI's warning (options_frame_gui.py: set_one_radio_btn,
 *   set_rts_check_btns, set_categorical_box), and the run then solves;
 * - categories that are not columns of the data are left out, with a warning
 *   (params_frame_gui.py: add_categories); the page's warning also names the
 *   marks that go to no input or output, which the GUI leaves out silently;
 * - weight restrictions that can't be used stay in the weights editor, with a
 *   warning, and the run stops;
 * - a column with a text, negative or non-finite value stays chosen, with a
 *   warning, and the run stops.
 * Every other case stops the run with the CLI's message (or webDEA's clearer
 * one, docs/differences.md).
 *
 * Five cases differ from the GUI: see E-03 in docs/parity.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { caseDataPath } from '../tests/io-reference.ts';
import { isErrorCase, REFERENCE_ROOT, referenceCases } from '../tests/reference.ts';

interface Expected {
  /** The warning shown when the parameters are loaded, besides the tolerance warning. */
  warning?: string;
  /** The error that stops the run; without one the run solves. */
  error?: string;
}

const radioDefault = (name: string) => `Parameter <${name}> does not have valid values. It will be set to default`;
const NO_CATEGORIES = 'Both input and output categories must be specified';
const missing = (name: string) => `The parameters name <${name}>, which is not in the data.`;
/** A restriction that can't be used: named when the parameters are loaded, and again when the run stops. */
const unusable = (kind: string, line: string, why: string) => ({
  warning: `The weight restriction <${line}> can't be used: ${why.replace(/\.$/, '')}. Run stops until it is corrected or deleted.`,
  error: `1 weight restriction can't be used. Correct or delete it, then run again.\n${kind} <${line}>: ${why}`,
});
/** A bad cell: shown when the parameters are loaded, and again when the run stops. */
const bad = (message: string) => ({ warning: message, error: message });

const EXPECTED: Record<string, Expected> = {
  env_virtual_negative_two_phase_free: {
    error: "Two phase can't be used with absolute or virtual weight restrictions, because its peers and targets would be wrong. Turn off two phase, or remove the restrictions.",
  },
  error_bad_form: { warning: radioDefault('DEA_FORM') },
  error_bad_model_type: { warning: radioDefault('MODEL_TYPE') },
  error_bad_orientation: { warning: radioDefault('ORIENTATION') },
  error_bad_rts: { warning: radioDefault('RETURN_TO_SCALE') },
  error_empty_rts: { warning: radioDefault('RETURN_TO_SCALE') },
  error_categorical_is_input: { warning: 'Category: <Nurses> cannot be chosen as a categorical variable' },
  error_categorical_unknown: { warning: 'Category: <Beds> cannot be chosen as a categorical variable' },
  error_constraint_category: unusable('Absolute', 'Beds <= 1', 'There is no column called Beds.'),
  error_constraint_syntax: unusable('Absolute', 'Doctors = 1', 'Unexpected constraint type, supported types >= and <='),
  error_price_ratio_category: unusable('Price ratio', 'Doctors/Beds <= 1', 'There is no column called Beds.'),
  error_unknown_category: { warning: missing('Beds') },
  error_weak_unknown: { warning: 'The parameters mark <Beds> as weakly disposable, but it is not one of their inputs or outputs.' },
  error_missing_bad_value: { warning: radioDefault('MISSING_VALUES') },
  error_missing_categorical: { error: 'DMU <F> has no value for category <L>. Dummy values for missing data cannot be used for this category' },
  error_missing_weak: { error: 'DMU <D> has no value for category <O2>. Dummy values for missing data cannot be used for this category' },
  error_missing_category: { error: 'Category <I2> has no values in the DMUs that can be evaluated' },
  error_missing_every_dmu: {
    error: 'Every DMU has a missing value for a category the model uses: A (no value for I2); B (no value for I1); C (no value for I2, O1)',
  },
  error_text_cell: bad('DMU <B> has <abc> for category <I1>, which is not a number. Correct it, or stop using I1.'),
  error_negative_value: bad('DMU <B> has the value -1.0 for category <I1>. Values must not be negative. Correct it, or stop using I1.'),
  error_no_outputs: { error: NO_CATEGORIES },
  error_category_both_sides: { error: 'Category: Nurses was previously added to input categories' },
  error_duplicate_names: { error: 'DMU <A> appears more than once, in rows 2 and 4.' },
  error_nan_cell: bad('DMU <B> has the value nan for category <I1>. Values must be finite numbers. Correct it, or stop using I1.'),
  error_nd_all_inputs: { error: 'Too many non-discretionary categories. At least one input must be discretionary' },
  error_nd_wrong_side: { error: 'For input-oriented model only input categories can be non-discretionary' },
  error_non_radial: { error: 'Orientation <non> (non-oriented) is only available with <MODEL_TYPE> SBM' },
  error_sbm_options: {
    error:
      'SBM cannot be combined with the multiplier form (SBM is solved in the envelopment form; its weights are reported from the duals), two phase (SBM already maximises the slacks), super efficiency, weight restrictions',
  },
  error_two_phase_multi: { error: "Two phase model doesn't work with multiplier model" },
};

const TOLERANCE_WARNING = 'Value: <> is not valid as a multiplier model tolerance';

test('every error case has an expected outcome', () => {
  expect(Object.keys(EXPECTED).sort()).toEqual(referenceCases().filter(isErrorCase).sort());
});

for (const [name, expected] of Object.entries(EXPECTED)) {
  test(`${name}: ${expected.error ? 'the run stops with the message' : 'the run solves, as in pyDEA\'s GUI'}`, async ({ page }) => {
    await page.goto('./');
    await expect(page.locator('#status')).toHaveText('Ready.', { timeout: 60_000 });
    const files = [path.join(REFERENCE_ROOT, 'cases', `${name}.txt`)];
    const data = caseDataPath(name);
    if (fs.existsSync(data)) files.push(data);
    await page.locator('#params-file').setInputFiles(files);
    await expect(page.locator('#status')).toHaveText(`Loaded parameters from ${name}.txt.`, { timeout: 60_000 });
    const alerts = page.getByRole('alert');
    const warnings = (await alerts.allTextContents()).filter((t) => t.trim() && !t.includes(TOLERANCE_WARNING));
    if (expected.warning) expect(warnings.join('\n')).toContain(expected.warning);
    else expect(warnings).toEqual([]);

    // the warning on loading can have the same text: only the box beside Run shows what the run said
    const runError = page.locator('#run-error');
    await expect(runError).toHaveText('');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    if (expected.error) {
      await expect(runError).toHaveText(`Error: ${expected.error}`);
      await expect(page.getByRole('tab', { name: 'Efficiency', exact: true })).toHaveCount(0);
    } else {
      await expect(page.locator('#status')).toHaveText(/^Solved \d+ models? in/, { timeout: 60_000 });
      await expect(page.getByRole('tab', { name: 'Efficiency', exact: true })).toBeVisible();
    }
  });
}
