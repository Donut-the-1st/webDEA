# Parity checklist

Reference: pyDEA `b3d7870` (branch `master`; rows read at `3fee3af` and checked again against the changes since, section 9). Every row is something
pyDEA does that webDEA must match, unless `docs/differences.md` lists it as an
intentional difference.

Columns:

- **Source**: the pyDEA code that defines the behaviour. Paths are relative to
  `pyDEA/core/` unless they start with `tests/` or `pyDEA/`.
- **pyDEA tests**: the pyDEA test files that cover it.
- **Status**: `done` (implemented and tested in webDEA), `partial`, or
  `not started`.
- **Reference**: the reference cases that cover it. A case name such as
  `env_rts_page181` is a parameter file in `tests/reference/cases/`, and
  pyDEA's results for it are in `tests/reference/pydea/<case>/`
  (`reference.json` at full precision, plus the `result.xlsx` and `result/`
  csv folder pyDEA's CLI writes). `*` matches any part of a name. Names
  ending in `.ts` are webDEA test files. `none yet` means no case covers it.
  The phase 1 fixtures (`tests/reference/*.json`) are the older format.

Rows marked OPEN depend on a question in the project plan that has not been
answered. They record what pyDEA does; whether and how webDEA matches it is
not decided.

## 1. Parameters

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| P-01 | The 18 parameter names in `VALID_PARAM_NAMES`: DATA_FILE, INPUT_CATEGORIES, OUTPUT_CATEGORIES, DEA_FORM, RETURN_TO_SCALE, ORIENTATION, NON_DISCRETIONARY_CATEGORIES, WEAKLY_DISPOSAL_CATEGORIES, USE_SUPER_EFFICIENCY, ABS_WEIGHT_RESTRICTIONS, VIRTUAL_WEIGHT_RESTRICTIONS, PRICE_RATIO_RESTRICTIONS, MAXIMIZE_SLACKS, MULTIPLIER_MODEL_TOLERANCE, OUTPUT_FILE, CATEGORICAL_CATEGORY, PEEL_THE_ONION, MODEL_TYPE. Every name starts as an empty string. | `data_processing/parameters.py` | `test_parameters.py` | done (`params.ts`; read and written by `src/io/params-file.ts`) | every case (`parameters` in each `reference.json`, `tests/io-params.test.ts`) |
| P-02 | File syntax: `<NAME> {value}` matched by the regex `<(\w[\w ]*)>\s*{(\S.*|)}`; `#` starts a comment to the end of the line (also inside a value); unknown names are ignored; a file with no valid parameter raises "File {filename} does not contain any valid parameter values". A value must be empty or start with a non-space character. The greedy `.*` runs to the last `}` on the line, so a line holds one parameter: `<DEA_FORM> {env} <ORIENTATION> {input}` sets DEA_FORM to `env} <ORIENTATION> {input` and leaves ORIENTATION empty. | `data_processing/parameters.py: parse_parameters_from_file, extract_comment, VALID_PARAM_VALUE` | `test_parameters.py` | done (`parseParameters`) | every case file, `tests/io-params.test.ts` |
| P-03 | A repeated name keeps the last value (the docstring says repeats raise, the code does not). | `parameters.py: parse_parameters_from_file` | none found | done | `tests/io-params.test.ts` |
| P-04 | Writing: one `<name> {value}` line per parameter, in `VALID_PARAM_NAMES` order. | `parameters.py: write_parameters_to_file` | `test_parameters.py` | done (`formatParameters`) | `tests/io-params.test.ts`; every case (Parameters sheet, `tests/io-output.test.ts`) |
| P-05 | List values are split on `;`, stripped, empties dropped, and returned as a Python `set` (order not kept). | `parameters.py: get_set_of_parameters` | `test_parameters.py` | done (`parameterList`; keeps first-seen order, see `docs/differences.md`) | none yet |
| P-06 | Renaming a category updates every list parameter that names it, including inside weight restrictions and price ratios. | `parameters.py: change_category_name` | `test_parameters.py` | done (`renameCategory`, used when a column header changes; list order kept, see `docs/differences.md`) | `tests/io-data-file.test.ts`, `e2e/app.spec.ts` |
| P-07 | Boolean options (USE_SUPER_EFFICIENCY, MAXIMIZE_SLACKS, PEEL_THE_ONION) are true when the value is any non-empty string. | `utils/model_factory.py`, `utils/run_routine.py` | `test_model_factory.py` | done (`isOn`) | `env_two_phase_*`, `env_super_*`, `*_peel_*` (value `yes`) |
| P-08 | DATA_FILE and OUTPUT_FILE are file paths. In the browser (the user's decision, phase 4): DATA_FILE is a file name the user is asked for, OUTPUT_FILE names the download. | `utils/run_routine.py`, `utils/dea_utils.py: auto_name_if_needed` | `test_main.py` | done: DATA_FILE names the file the user is asked for (`dataFileName`, `matchDataFile`), OUTPUT_FILE the download (`outputFileName`); see `docs/differences.md` | `tests/io-params.test.ts`, `tests/io-files.test.ts` |

## 2. Input data

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| D-01 | xlsx and csv, chosen by the extension (case ignored), or for a name with no extension by the content (a zip holding `xl/workbook.xml` is xlsx, anything else csv); any other extension raises ".{ext} format is not supported". | `data_processing/file_format.py: detect_file_format`, `read_data.py: read_data` | `test_read_data_from_xlsx.py`, `test_file_format.py` | done (`detectFileFormat`, `readDataFile`) | `*_example2` (csv), `*_page181` (xlsx), `tests/io-read.test.ts` |
| D-02 | xlsx: openpyxl with `data_only=True` (cached formula results); the named sheet, or the first sheet. Error cells count as empty. | `read_data.py: XLSXReader` | `test_read_data_from_xlsx.py` | done (`readXlsxData` with read-excel-file) | `*_page181`, `*_library`, `env_abs_harish`, `tests/io-read.test.ts` |
| D-03 | csv: Python `csv.reader` default dialect (comma delimiter, `"` quoting), file read as UTF-8 (with or without a byte order mark), or as Windows-1252 if not valid UTF-8. Numbers go through Python `float()`, so a decimal comma is not a number. | `read_data.py: CSVReader, extract_coefficients` | `test_read_data_from_xlsx.py`, `test_main.py` | done (`readCsvData`, a port of Python's csv reader; UTF-8 or Windows-1252; semicolon files with decimal commas or points, asking when the mark is unclear, are an addition, see `docs/differences.md`) | `*_example2`, `*_lbnl`, `env_csv_header_example2`, `tests/io-read.test.ts` |
| D-04 | A cell with only spaces, or with an xlsx error, is empty. The first non-empty row holds the categories. A column right of the DMU names with no heading (or one of only spaces) that has a value in a row with two or more filled cells is read too, with an empty heading. A cell alone in its row right of the names, in a column with no heading and no such value, is a note and is skipped. The DMU names are in the leftmost column with anything in it, counting the heading row and every row below, but not a cell that is alone in its row (if no row has two filled cells, every cell counts). A heading in that column names it and is not a category. | `read_data.py: read_data_table, find_dmu_col, extract_categories, without_blank_headings, describe_blank_headings` | `test_read_data_from_xlsx.py` | done (`dmuColumnOf`, `readRows`, `describeBlankHeadings`, `columnLetter`; the window's message "Column C has values but no heading. Type a heading to use it."; no command line) | `env_csv_header_example2`, `*_lbnl`, `*_zeros`, `tests/io-read.test.ts`, `tests/ui-model.test.ts`, `e2e/app.spec.ts` |
| D-05 | In each later non-empty row the name is in the DMU column (a cell left of it that is alone in its row is the name of a DMU without values) and the values stay in their own columns; text is stripped; numeric names stay numbers. Text coefficients that parse as floats become numbers; empty cells become `''`. A row with no name and no values is ignored. For a run, only values under a heading count: a row with no name whose only values are in columns without one is not a DMU. | `read_data.py: read_data_table, extract_coefficients` | `test_read_data_from_xlsx.py` | done (xlsx numbers keep their type as DMU names) | `env_numeric_names`, `*_lbnl`, `tests/io-read.test.ts` |
| D-06 | A DMU without a name or with a repeated name stops the run, before the values are checked: "Row 5 has no DMU name." ("Rows 5, 9, 12 and 4 more have no DMU name."), "DMU <A> appears more than once, in rows 2 and 5." (at most three names, then "; and 4 more"). Names are compared as text. Rows that are not DMUs (D-05) are not checked, marked or counted; typing a heading over their values makes them DMUs. The rows are the file's when a file is read and the table's (headings are row 1) in the window, which also marks an empty name. A TRUE cell and the number 1 (FALSE and 0) then still stop it with "Some DMUs have the same name". | `read_data.py: describe_name_problems, convert_to_dictionary`, `utils/run_routine.py` | `test_data_errors.py`, `test_gui_data_tab_frame.py` | done (`describeNameProblems`, `describeSameKeys`, `nameProblems`; the core keeps `checkUniqueDmuNames` for data given to it directly) | `error_duplicate_names`, `tests/io-read.test.ts`, `tests/ui-model.test.ts`, `e2e/app.spec.ts` |
| D-07 | Coefficients go through Python `float()` in `convert_to_dictionary` before validation, outside the error handling: an empty or text cell stops the CLI with Python's uncaught `ValueError: could not convert string to float: ...`. A text `nan` becomes NaN and passes validation (`nan < 0` and `nan == 0` are both false); the run then stops when PuLP builds the LP, with "Cannot multiply variables with NaN/inf values". After that, data is invalid if there are no categories, no DMUs, a row with the wrong number of values, or a negative value, and the run stops with "Some of the input data is not correct". Zero is allowed. An xlsx file with only a header row crashes in `get_cell_value(row, -1)`. The GUI reads coefficients its own way (G-03). webDEA reports the crashes as messages (the user's decision). | `read_data.py: convert_to_dictionary, validate_data`, `utils/dea_utils.py: is_valid_coeff`, `utils/run_routine.py: RunMethodBase.run` | `test_read_data_from_xlsx.py`, `test_dea_utils.py` | done (b3d7870 names the DMU and category of a text cell and describes the invalid data, "Some of the input data is not correct: ..." (`findDataError`); webDEA adds the row. An empty cell is a missing value, see U-12) | `error_negative_value`, `error_text_cell`, `error_nan_cell`, `tests/io-read.test.ts` |
| D-08 | DMU codes: the DMU at file position d gets `dmu_{d*K+1}`, K = number of categories in the file; codes in `DMU_codes_in_added_order` keep file order. | `data_processing/input_data.py: add_coefficient` | `test_input_data.py` | done (`pyDeaCodeOrder`) | `env_*`, `multi_*` |
| D-09 | Both input and output categories must be given: "Both input and output categories must be specified". | `utils/model_factory.py: add_input_and_output_categories` | `test_model_factory.py` | done | `error_no_outputs` |
| D-11 | A category in INPUT_CATEGORIES or OUTPUT_CATEGORIES that is not in the data raises KeyError "{category} is not present in categories list"; the CLI prints it with quotes around it, as Python prints a KeyError. | `data_processing/input_data.py: add_input_category, add_output_category` | `test_input_data.py` | done | `error_unknown_category` |
| D-12 | A category named as both input and output raises "Category: {category} was previously added to output categories" (or "... to input categories", depending on which side is added second). | `input_data.py: add_input_category, add_output_category` | `test_input_data.py` | done | `error_category_both_sides` |
| D-10 | Category names are invalid if they parse as a number, contain `;`, or repeat (GUI). | `utils/dea_utils.py: validate_category_name` | `test_dea_utils.py` | done (`categoryNameProblem`; an invalid header makes the column unusable in the page) | `tests/io-data-file.test.ts`, `tests/ui-model.test.ts`, `e2e/app.spec.ts` |

## 3. Models

### 3.1 Model choice and splitting

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| M-01 | DEA_FORM is `env` or `multi`; anything else raises "Invalid value of parameter <DEA_FORM>". With MODEL_TYPE SBM, DEA_FORM is not checked: only `multi` is rejected (M-62), and any other value, including empty, runs. | `utils/model_factory.py: create_model, create_sbm_model` | `test_model_factory.py` | done | `error_bad_form`, `sbm_empty_form_page181` |
| M-02 | MODEL_TYPE empty or `radial` means radial, `SBM` means SBM, anything else raises the "Invalid value of parameter <MODEL_TYPE>" message. | `model_factory.py: get_model_type` | `test_model_factory.py`, `test_sbm.py` | done | `error_bad_model_type`, `sbm_*` |
| M-03 | RETURN_TO_SCALE: one or more of CRS, VRS, NIRS, NDRS separated by `;`, case ignored; `both` means CRS;VRS; duplicates dropped; empty or unknown values raise. | `utils/dea_utils.py: parse_returns_to_scale` | `test_dea_utils.py`, `test_nirs_ndrs.py` | done | `*_rts_*`, `env_old_both_page181`, `error_bad_rts`, `error_empty_rts` |
| M-04 | ORIENTATION: `input`, `output`, `both` (input then output), or `non` (SBM only, otherwise "Orientation <non> (non-oriented) is only available with <MODEL_TYPE> SBM"). | `model_factory.py`, `utils/model_builder.py` | `test_model_builder.py`, `test_model_factory.py` | done | `*_rts_*`, `sbm_non_*`, `error_non_radial`, `error_bad_orientation` |
| M-05 | One model per returns to scale and orientation, ordered CRS, VRS, NIRS, NDRS, and input before output within each. | `utils/model_builder.py: build_models` | `test_model_builder.py` | done | `*_rts_*` |
| M-06 | Model description string: "{orientation} orientation, {RTS}", or "SBM {orientation} orientation, {RTS}", or "SBM non-oriented, {RTS}"; the second phase adds " second phase". | `utils/dea_utils.py: create_params_str`, `run_routine.py` | `test_dea_utils.py` | done | every case (`model` of each solution) |
| M-07 | Decorator order: base model, weak disposability and ND extras, RTS, absolute, virtual, price ratio restrictions, super efficiency, two phase, categorical. | `model_factory.py: ModelFactoryBase.create_model` | `test_model_factory.py`, `test_option_combinations.py` | done | `env_all_weights_categorical_peel_example2`, `env_super_two_phase_example2` |

### 3.2 Radial envelopment and multiplier

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| M-10 | CRS envelopment, input and output orientation. | `models/envelopment_model.py`, `models/envelopment_model_base.py` | `test_CRS_env_*` | done | `env_rts_*` |
| M-11 | VRS envelopment, input and output orientation. | `models/envelopment_model_decorators.py: EnvelopmentModelVRSDecorator` | `test_VRS_env_*` | done | `env_rts_*` |
| M-12 | NIRS and NDRS envelopment. | `envelopment_model_decorators.py` | `test_nirs_ndrs.py` | done | `env_rts_*` |
| M-13 | CRS and VRS multiplier, input and output orientation. | `models/multiplier_model.py`, `models/multiplier_model_base.py`, `models/multiplier_model_decorators.py` | `test_CRS_multi_*`, `test_VRS_multi_*` | done (scores, and weights by validity checks) | `multi_rts_*`, `multi_crs_vrs_book1` |
| M-14 | NIRS and NDRS multiplier. | `multiplier_model_decorators.py: MultiplierModelVRSDecorator` | `test_nirs_ndrs.py` | done (scores, and weights by validity checks) | `multi_rts_*` |
| M-15 | MULTIPLIER_MODEL_TOLERANCE is read as a float. | `model_factory.py: MultiplierModelFactory.get_basic_model` | `test_model_factory.py` | done (`multiplierTolerance` = b3d7870's `parse_multiplier_model_tolerance`: empty, not a number, not finite or negative are refused) | `multi_tolerance_page181` |
| M-16 | Multiplier solution check: certified dual bound, primal check, bounded-solution selection, strict re-solve. | `models/multiplier_solution_check.py` | `test_multiplier_solution_validity.py`, `test_multiplier_numerical_robustness.py` | done (`multiplier-check.ts`) | `multi_*` (pyDEA applies the check on every multiplier solve) |
| M-17 | Multiplier and envelopment scores agree. | — | `test_multiplier_envelopment_agreement.py` | done (both match the reference set) | `env_rts_*` with `multi_rts_*` |
| M-18 | Efficiency scores within 1e-7 of 1 become 1, and scores in [-1e-7, 0) become 0. Without super efficiency a score outside [0, 1] then raises "Efficiency score must be within [0, 1]"; with super efficiency only a negative score raises ("Efficiency score must be >= 0"). The bound generators set the LP bounds of theta and phi. | `data_processing/solution.py: add_efficiency_score`, `models/bound_generators.py` | `test_solution.py` | done | `env_super_*`, `multi_super_page181`, every radial case |
| M-19 | LP statuses and their texts: Not Solved, Optimal, Infeasible, Unbounded, "Not solved: solver error", "Infeasible or unbounded", and the PuLP limit statuses -4 to -12. | `utils/lp_utils.py: _LP_STATUS_TEXT` | `test_lp_solver.py` | done (`lpStatusText`; the limit statuses -4 to -12 cannot occur, as pyDEA sets no limits) | Infeasible: `env_super_page181`, `env_peel_super_example2`, `multi_zeros`; Unbounded: `env_zeros`, `multi_super_page181`. No case gives "Infeasible or unbounded" yet; `tests/lp.test.ts` covers that status in the solver |
| M-20 | LP reuse: hot reuse with certificate check, rebuild on reject, primal simplex retry on unknown status. | `utils/dea_utils.py: solve_lp, is_certified_optimal` | `test_lp_reuse.py`, `test_lp_solver.py` | done | `tests/lp.test.ts` |

### 3.3 Category options

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| M-30 | Non-discretionary categories, envelopment and multiplier. Input orientation accepts only input categories, output only output ("For input-oriented model only input categories can be non-discretionary" and the output version). | `model_factory.py`, `envelopment_model.py`, `multiplier_model_decorators.py` | `test_non_discretionary_reference.py`, `test_model_factory.py` | done | `*_nd_input_example`, `*_nd_output_example2` |
| M-31 | At least one category on the oriented side must be discretionary: "Too many non-discretionary categories. At least one {side} must be discretionary". | `utils/dea_utils.py: check_some_categories_discretionary` | `test_model_factory.py`, `test_dea_utils.py` | done | `error_nd_all_inputs`, `error_nd_wrong_side` |
| M-32 | Weakly disposable categories, envelopment and multiplier; each must exist ("Category <{0}> is not present in categories: {1}", where {1} is a Python set, so its order depends on PYTHONHASHSEED). | `envelopment_model_decorators.py: DisposableVarsConstraintCreator`, `multiplier_model_decorators.py: MultiplierModelWithDisposableCategories` | `test_model_factory.py`, `test_option_combinations.py` | done (message lists the same categories, in data order) | `*_weak_page181`, `*_nd_weak_example2`, `error_weak_unknown` |
| M-33 | Categorical variable: values truncated to integers with Python `int()` (toward zero); levels are taken in increasing order, and the DMUs of each level are compared with the DMUs of that level and all lower levels (lowest level = least favourable). Output sheets show the truncated value. The category must exist ("Category <{category}> does not exist"). | `models/categorical_dmus.py` | `test_categorical_dmus.py` | done | `*_categorical_library`, `env_categorical_zeros`, `error_categorical_unknown` |

### 3.4 Model options

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| M-40 | Two phase (MAXIMIZE_SLACKS): envelopment only ("Two phase model doesn't work with multiplier model"); produces a second solution written as "... second phase". | `models/maximize_slacks.py` | `test_maximize_slacks.py`, `test_maximize_slacks_two_phase.py` | done | `env_two_phase_*`, `env_super_two_phase_example2`, `env_peel_two_phase_lbnl`, `error_two_phase_multi` |
| M-41 | Super efficiency: the evaluated DMU leaves its own reference set; scores can exceed 1. | `models/super_efficiency_model.py`, `bound_generators.py` | `test_super_efficiency.py` | done | `env_super_page181`, `multi_super_page181`, `env_super_two_phase_example2` |
| M-42 | Peel the onion: tiers decided by a standard model (super efficiency and two phase switched off when they are on); super efficiency within each tier when super efficiency is on; "Peel the onion stopped early because an LP has no optimal solution in: ..." when an LP fails. | `models/peel_the_onion.py`, `utils/run_routine.py: build_tier_model, build_within_tier_super_efficiency_model` | `test_peel_the_onion.py` | done | `env_peel_page181`, `multi_peel_example2`, `env_peel_super_example2`, `env_peel_two_phase_lbnl`, `sbm_peel_page181` |
| M-43 | Returns-to-scale classification when CRS and VRS are both run (radial only): CRS if the scores agree within 1e-10, else IRS if the CRS lambda sum is below 1, else DRS. With super efficiency, separate standard CRS and VRS models are solved for it. | `utils/run_routine.py: classify_returns_to_scale, needs_standard_models_for_rts` | `test_returns_to_scale.py` | done | `*_rts_*`, `env_super_page181` (standard models solved for it) |

### 3.5 Weight restrictions

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| M-50 | Constraint syntax: `Cat <= v`, `Cat >= v`, `v <= Cat`, `v >= Cat`, and price ratios `A/B <= v` etc.; parse errors raise "Cannot parse constraint: ...", "Incorrect constraint, category does not exist: ...", "Unexpected constraint type, supported types >= and <=". | `utils/dea_utils.py: create_bounds, parse_constraint, parse_price_ratio` | `test_dea_utils.py`, `test_weight_restrictions.py` | done (`restrictions.ts`) | `error_constraint_syntax`, `error_constraint_category`, `error_price_ratio_category` |
| M-51 | Absolute weight restrictions, envelopment and multiplier. | `envelopment_model_decorators.py`, `multiplier_model_decorators.py` | `test_weight_restrictions.py` | done | `*_abs_example2`, `env_abs_harish`, `*_all_weights_*` |
| M-52 | Virtual weight restrictions, envelopment and multiplier. | as M-51 | `test_weight_restrictions.py` | done (b3d7870: the coefficient is the DMU's value and the bound goes in the objective, so a zero value makes the restriction impossible for that DMU, with a warning, in both forms) | `*_virtual_example2`, `*_all_weights_*` |
| M-53 | Price ratio restrictions, envelopment and multiplier. | as M-51 | `test_weight_restrictions.py` | done | `*_price_ratio_example2`, `*_all_weights_*` |

### 3.6 SBM

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| M-60 | SBM (Tone 2001) in envelopment form with the Charnes-Cooper transformation; input, output and non-oriented; CRS, VRS, NIRS, NDRS. | `models/sbm_model.py` | `test_sbm.py` | done | `sbm_rts_page181`, `sbm_non_rts_*` |
| M-61 | SBM with ND and weakly disposable categories; ND checks per orientation, with "input or output" for non-oriented. | `model_factory.py: create_sbm_model` | `test_sbm.py` | done | `sbm_nd_weak_example2`, `sbm_nd_input_example` |
| M-62 | SBM rejects multiplier form, two phase, super efficiency and weight restrictions in one message: "SBM cannot be combined with ...". | `model_factory.py: check_sbm_options` | `test_sbm.py`, `test_model_factory.py` | done | `error_sbm_options` |
| M-63 | SBM with a categorical variable. | `model_factory.py: create_sbm_model` | `test_sbm.py` | done | `sbm_categorical_library` |
| M-64 | SBM numerical warnings per DMU, written on the Targets sheet. | `sbm_model.py`, `data_processing/write_data.py: create_sheet_targets` | `test_sbm.py` | done | `sbm_zeros` (the only case with warnings; Targets sheet in `tests/io-output.test.ts`) |
| M-65 | SBM runs get no returns-to-scale classification. | `run_routine.py` | `test_sbm.py` | done | `sbm_rts_page181` |

## 4. Output

All sheets are written once per model, stacked down the sheet with one blank
row between models, in the order of M-05.

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| O-01 | Sheet order: EfficiencyScores, Peers, PeerCount, InputOutputWeights, WeightedData, Targets, then OnionRank (peel the onion only), then Parameters. SBM leaves out WeightedData. | `data_processing/write_data.py: FileWriter` | `test_write_data_to_xlsx.py` | done (`solutionSheets`) | every case (`tests/io-output.test.ts`) |
| O-02 | EfficiencyScores: model string; DMU, Efficiency, optional "Categorical: {name}" (integer value); status text when not optimal. | `write_data.py: create_sheet_efficiency_scores` | `test_write_data_to_xlsx.py` | done (`solutionSheets`) | every case (`tests/io-output.test.ts`) |
| O-03 | Peers: DMU, Peer, Lambda for each non-zero lambda; Classification column (CRS, IRS, DRS, or "n/a") when M-43 applies. | `write_data.py: create_sheet_peers` | `test_write_data_to_xlsx.py`, `test_returns_to_scale.py` | done (`solutionSheets`) | every case (`tests/io-output.test.ts`) |
| O-04 | PeerCount: "Efficient Peers" row listing efficient DMUs, then one row per DMU with a lambda or `-` for each efficient DMU, then a "Peer count" row. The Peer count row writes a value only for DMUs that are a peer at least once, packed from column 1, so after an efficient DMU with no peers the counts shift left and no longer line up with the "Efficient Peers" header. Efficiency is `Solution.is_efficient`: score 1, or the DMU's own lambda above 1e-10, or score above 1; with super efficiency, any score of at least 1. In the matrix rows, the candidate's lambda is taken from the row DMU's lambdas, not its own. | `write_data.py: create_sheet_peer_count`, `data_processing/solution.py: is_efficient`, `utils/dea_utils.py: is_efficient` | `test_write_data_to_xlsx.py` | done (`solutionSheets`) | every case (`tests/io-output.test.ts`) |
| O-05 | InputOutputWeights: one column per input then output category (in Python set order), plus the VRS dual column labelled by the RTS label. | `write_data.py: create_sheet_input_output_data_base` | `test_write_data_to_xlsx.py` | done (`solutionSheets`) | every case (`tests/io-output.test.ts`) |
| O-06 | WeightedData: as O-05, each weight times the DMU's data value. | `write_data.py: create_sheet_weighted_data` | `test_write_data_to_xlsx.py` | done (`solutionSheets`) | every case (`tests/io-output.test.ts`) |
| O-07 | Targets: DMU, Category, Original, Target, Radial, Non-radial, optional Categorical; efficiency score under the DMU name; non-radial values below 1e-10 written as 0; SBM radial is 0; the super efficiency note line when super efficiency is on. | `write_data.py: create_sheet_targets`, `data_processing/targets_and_slacks.py` | `test_targets_and_slacks.py` | done (`solutionSheets`) | every case (`tests/io-output.test.ts`) |
| O-08 | OnionRank: explanation line, DMU, Efficiency, "Tier / Rank", optional "Super efficiency within tier". | `write_data.py: SheetOnionRank`, `models/peel_the_onion.py` | `test_peel_the_onion.py` | done (`solutionSheets`) | every case (`tests/io-output.test.ts`) |
| O-09 | Parameters: "Run date and time:" (Python `strftime('%c')`, locale-dependent), "Calculation time:" ("{seconds} seconds"), then every parameter. They are not compared (the user's decision). | `write_data.py: SheetWithParameters` | `test_write_data_to_xlsx.py` | done (run date in the C locale's `%c` format; the user agreed the date and time may differ) | every case (`tests/io-output.test.ts`) |
| O-10 | xlsx: openpyxl, numbers written as numbers with `'%.16g'` (16 significant digits; nan and inf as an empty number cell). | `data_processing/xlsx_workbook.py` | `test_write_data_to_xlsx.py` | done (`sheetsToXlsx` with write-excel-file; numbers rounded to 16 significant digits as openpyxl writes them) | every case (`result.xlsx`, `tests/io-output.test.ts`) |
| O-11 | csv: a folder named after the output file (without extension), one `{sheet}.csv` per sheet. Numbers are written with `'%.6f'`. Text is written as it is, also when it reads as a number (a DMU named `001`), and a DMU name from a number cell is its plain number (`2019`). Text that doesn't read as a number gets `'` before a formula character (`=`, `+`, `-`, `@`, tab, carriage return) when longer than one character, and is quoted with doubled quotes when it holds a comma, `"` or a line break (b3d7870). Comma delimiter. The file is UTF-8 with the byte order mark (U+FEFF) Excel looks for. Each new row starts with a newline, so the file starts with an empty line. Within a row, skipped columns get no padding; a new row that starts at a column above 0 gets one leading delimiter. The browser saves the folder as one zip file (the user's decision). | `data_processing/solution_text_writer.py: SolutionTextWriter.write, TxtWriter`, `utils/dea_utils.py: format_data`, `write_data.py: _write_dmu_name` | `test_solution_text_writer.py` | done (`sheetToCsv`, `pyDeaCsvField`; the folder comes as one zip file, the user's choice) | every case (`result/`, `tests/io-output.test.ts`) |
| O-12 | If writing xlsx raises ValueError, pyDEA falls back to the csv writer. This happens for text with control characters (checked with pyDEA's CLI). | `utils/run_routine.py: RunMethodTerminal.post_process_solutions` | none found | not needed: write-excel-file escapes control characters, so webDEA writes the xlsx file (see `docs/differences.md`) | none yet |
| O-13 | Automatic output name when OUTPUT_FILE is empty or `auto`: `{data file base}_result.{xlsx|csv}`, with `_1`, `_2`... added if that file exists. For csv the check is on `X_result.csv`, which is never created, so a second run reuses the folder `X_result/` and its sheet files are renamed instead (`EfficiencyScores_1.csv` and so on). | `utils/dea_utils.py: auto_name_if_needed, change_to_unique_name_if_needed`, `solution_text_writer.py: TxtWriter.add_sheet, save` | `test_dea_utils.py`, `test_main.py` | done (`outputFileName`; no `_1` suffix, see `docs/differences.md`) | `tests/io-files.test.ts` |
| O-14 | Saving the edited data table to xlsx (sheet "Data" by default, other sheets kept) or csv (UTF-8 with the byte order mark). | `data_processing/save_data_to_file.py` | `test_save_data_to_file.py` | done (`dataFileBytes`; an unedited date or TRUE/FALSE cell keeps its type in xlsx, and columns without a heading are saved with an empty one; the other sheets are kept as values, and csv keeps full precision, see `docs/differences.md`) | `tests/io-data-file.test.ts`, `e2e/app.spec.ts` |

## 5. Command line

| ID | Behaviour | Source | pyDEA tests | Status | Reference |
| --- | --- | --- | --- | --- | --- |
| C-01 | `python -m pyDEA.main params [format] [dir] [sheet]`. Not planned (project plan). | `pyDEA/main.py` | `test_main.py` | not planned: the user does not need a command line tool (project plan) | none yet |

## 6. GUI

The user's answer in the project plan: data table editing and zero highlighting are in scope for phase 5; column colours are not, for now.

| ID | Behaviour | Source | pyDEA tests | Status | webDEA tests |
| --- | --- | --- | --- | --- | --- |
| G-01 | Load xlsx or csv, choose a sheet. | `gui_modules/load_xlsx_gui.py`, `params_frame_gui.py` | `test_gui_load_xlsx_gui.py`, `test_gui_params_frame.py` | done (Load data…; a dialog asks for the sheet of a workbook with several) | `e2e/app.spec.ts` (several sheets) |
| G-02 | Data table: paging, editing cells, adding and removing rows and columns, clearing all, renaming categories. | `gui_modules/table_gui.py`, `table_modifier_gui.py`, `data_tab_frame_gui.py` | `test_gui_table.py`, `test_gui_table_modifier.py`, `test_gui_data_tab_frame.py` | done (`src/ui/grid.ts`, `data-table.ts`: pages of 25 to 200 rows, add or remove rows and columns, clear all, rename by editing the header; Up, Down and Enter move between rows) | `tests/ui-model.test.ts`, `e2e/app.spec.ts` |
| G-03 | Cell colours: invalid (negative or text) and zero values highlighted; columns with an invalid value or no value at all can't be chosen (b3d7870: empty cells are missing values). | `table_gui.py`, `categories_checkbox_gui.py` | `test_gui_table.py`, `test_gui_categories_checkbox.py` | done (zero cells shaded with a dashed outline, invalid cells red, both also announced; an unusable column's Use as list is disabled, with the reason in words under it) | `tests/ui-model.test.ts`, `e2e/app.spec.ts` |
| G-04 | Input and output checkboxes per category. | `categories_checkbox_gui.py`, `table_gui.py: ObserverCheckbutton` | `test_gui_categories_checkbox.py`, `test_gui_observer_check_btn.py` | done (a "Use column as" list above each column, Not used, Input or Output, in place of pyDEA's In and Out boxes, so a category is never both; a disabled column keeps its choice and is used again once valid, as in pyDEA) | `tests/ui-model.test.ts`, `e2e/app.spec.ts` |
| G-05 | Options: RTS checkboxes, orientation, form, tolerance, two phase, super efficiency, peel the onion, measure, categorical box; warnings "Parameter <{0}> does not have valid values. It will be set to default", "Category: <{0}> cannot be chosen as a categorical variable", "Value: <{0}> is not valid as a multiplier model tolerance". | `gui_modules/options_frame_gui.py` | `test_gui_options_frame.py` | done (`src/ui/settings.ts`; pyDEA's rules for SBM, the multiplier form and non-oriented; the three warnings when a parameters file is loaded; the categorical variable is chosen in a column's Use column as list in the data table, which like pyDEA's list offers only columns that are not inputs or outputs) | `tests/ui-model.test.ts`, `e2e/app.spec.ts` |
| G-06 | Weights editor with validation of each constraint, and the price-ratio checks. | `gui_modules/weight_frame_gui.py`, `text_for_weights_gui.py` | `test_gui_weight_frame.py`, `test_gui_text_for_weights.py` | done (checked on the button and before every run; each bad line is listed with its line number, and the run bar shows pyDEA's warning) | `tests/ui-model.test.ts`, `e2e/app.spec.ts` |
| G-07 | Save and load parameters; "Cannot load data file: ..." warning. | `gui_modules/params_frame_gui.py` | `test_gui_params_frame.py` | done (a parameters file is loaded with its data when both are selected together, or when the data file is the one already loaded; otherwise the warning, and the parameters are loaded without data; "Load without data" as in pyDEA) | `tests/ui-model.test.ts`, `e2e/app.spec.ts` |
| G-08 | Run with a progress bar and current-DMU display. | `utils/run_routine.py: RunMethodGUI`, `models/model_progress_bar_decorator.py` | — | done (progress bar and "Solving: n of N LPs", Cancel stops the worker) | `e2e/app.spec.ts` (Book1, progress and cancel) |
| G-09 | Solution tabs showing each sheet, and saving the solution as xlsx or csv. | `gui_modules/solution_frame_gui.py`, `solution_tab_frame_gui.py` | `test_gui_solution_frame.py`, `test_gui_solution_tab_frame.py` | done (a tab per sheet, numbers with six decimals and text as typed, as pyDEA shows them; save as xlsx or a zip of csv files, pyDEA format or safe for spreadsheets) | `e2e/app.spec.ts` |
| G-10 | Navigation between pages of the data and solution tables. | `gui_modules/navigation_frame_gui.py` | `test_gui_navigation_frame.py` | done (data table pages; solution sheets of more than 200 rows in pages) | `e2e/app.spec.ts` |

## 7. End to end (phase 6)

Whole runs compared with pyDEA, from loading the files to the saved output.
Evidence and timings: `docs/research/phase6/README.md`.

| ID | Behaviour | Status | webDEA tests |
| --- | --- | --- | --- |
| E-01 | Every solved reference case (except two with a category named by a number, which pyDEA's GUI and the page refuse; compared in Node), loaded in the page from its parameters file and data file, run in the worker and saved as xlsx and csv, gives pyDEA's files (with the differences `docs/differences.md` lists), and the files webDEA's core writes in Node for the same run. | done, in Chromium, Firefox and WebKit, on the local production build and the live site | `e2e/pydea-parity.spec.ts`, `tests/compare-output.test.ts` |
| E-02 | The Parameters sheet holds the parameters as pyDEA's GUI sets them on loading a parameters file: lists rewritten by the check boxes, `both` as CRS and VRS, an empty MODEL_TYPE as radial, an invalid DEA_FORM or ORIENTATION as the first choice, an empty or invalid MISSING_VALUES as `leave out`, an invalid tolerance as 0. | done (read from the GUI code, `compare-output.ts: guiParameter`; not run in pyDEA's GUI) | `e2e/pydea-parity.spec.ts` |
| E-03 | Error cases loaded in the page behave as in pyDEA's GUI: invalid option values replaced by the default with the GUI's warning; unknown or unusable categories and unparsable weight restrictions left out; other cases stop with the CLI's message. | done | `e2e/pydea-errors.spec.ts` |
| E-04 | pyDEA's results don't depend on the platform: the reference set made again on Windows (Python 3.14, the user's pyDEA environment) is identical to the Linux set, value by value and file by file. | done (`scripts/compare_reference.py`; only two Python traceback texts differ) | none (needs pyDEA) |
| E-05 | Runs of 1,500 DMUs (the size the page must handle) and more. | done: 1,500 DMUs match pyDEA's files; see the research notes for 3,000 to 10,000 | `tests/large.test.ts`, `e2e/large.spec.ts` |
| E-06 | With the categories in the parameters' order (as the page runs), scores, labels, ranks and warnings match pyDEA's, and multiplier weights pass the validity checks. | done | `tests/reference-models.test.ts`, `tests/validity.test.ts` |
| E-07 | On large data with values of very different sizes, the envelopment form could return a non-optimal score that HiGHS calls optimal (6 of 6,000 results on 1,500 DMUs, up to 5.5e-4; pyDEA fork issue 13). | done: fixed in pyDEA b3d7870 (every optimal solution certified, strict re-solve) and ported; every result passes | `tests/large.test.ts` |

## 9. pyDEA master since 3fee3af (b3d7870)

| # | Change | pyDEA commit | Status | Covered by |
| --- | --- | --- | --- | --- |
| U-01 | Objective coefficients set exactly under PuLP 4 (set to 0, then the value). | 3d40e17 | done (`LpProblem.setObjectiveCoefficient`) | reference set (SBM last bits) |
| U-02 | Virtual weight restrictions use the DMU's value as the coefficient; a value that is 0 or negligible (1e-9 of the largest) for a DMU whose LP is not optimal gets a warning. | 4006f08 | done | `*_virtual_example2`, `tests/run-errors.test.ts` |
| U-03 | SBM leaves values that act as zero out of the averages, with a warning. | e409789 | done | `sbm_zeros`, `tests/run-errors.test.ts` |
| U-04 | Restriction bounds and the multiplier tolerance are checked before solving, with pyDEA's messages. | eabb00a | done | `tests/run-errors.test.ts` |
| U-05 | Data errors name the DMU and category; "Some of the input data is not correct: ..." says what is wrong. | 986d6a5 | done (webDEA also gives the row) | `error_*`, `tests/io-read.test.ts` |
| U-06 | Duplicate category names refused; numeric headers matched by text. | dcbb40c | done | `tests/io-read.test.ts` |
| U-07 | Solution csv fields quoted, with a formula guard; one character written as it is. | e3a8256, 4d4cec2 | done | every case (`result/`), `tests/io-files.test.ts` |
| U-08 | Every fresh optimal LP certified, strict re-solve when it fails; wrong-sign duals measured per column. | 06390c5, fa240c5 | done (`ReusableLp`) | `tests/large.test.ts`, reference set |
| U-09 | Negative scores under weight restrictions: status "No valid score", and peel the onion stops with a message naming the cause. | cd55eca, bb8be0d, 2f57745, b595719 | done | `*_virtual_negative_*_free` (data of pyDEA's test_negative_scores_with_weight_restrictions.py) |
| U-10 | Data and solution files without an extension. | 610b807 | done (`detectFileFormat`) | `tests/io-read.test.ts`, `tests/io-files.test.ts`, `tests/io-data-file.test.ts` |
| U-11 | csv data saved in full precision with quoting. | f75fd83 | done (webDEA already did) | `tests/io-data-file.test.ts` |
| U-12 | Missing values: MISSING_VALUES ("leave out", "dummy values"), left-out DMUs and dummy values on the Parameters sheet, "missing" on the weights and Targets sheets, the GUI option. | d814a80, 3dc1216, a96a024, d3f0e2d | done (`src/core/missing-values.ts`, `src/core/missing-inputs.ts`, `models.ts`, `solution-sheets.ts`, the page's Missing values option) | `*_missing_*`, `tests/missing-values.test.ts`, `tests/io-params.test.ts`, `tests/ui-model.test.ts`, `e2e/app.spec.ts` |
| U-13 | Desktop only: unique automatic output names for parallel runs, a temporary folder per process for pickled lambdas. | 25430f1, 4064c50 | not needed (no files or processes in the browser) | none |

## 8. Not yet read

Nothing: every part of pyDEA in this checklist has been read in full (the GUI modules in phase 5).
