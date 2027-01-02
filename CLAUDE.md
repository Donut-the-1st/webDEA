# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

webDEA is a browser version of pyDEA, a tool for data envelopment analysis (DEA). It is written in TypeScript, solves its LPs with highs-js (the HiGHS solver compiled to WebAssembly, npm package `highs`) and is hosted as a static site on GitHub Pages. There is no server. The user's data is read, solved and written entirely in the browser, and must never be sent anywhere. Don't add analytics, telemetry or third-party requests at runtime.

The UI may differ from pyDEA's. The functionality must match it (see "Parity").

## Status

Phase 1 (checking highs-js and setting up the toolchain) is done and approved. Phase 2 (parity checklist in `docs/parity.md`, reference set in `tests/reference/`) is done. Phase 3 (core models) is done: every model option is ported and matches the reference set. Phase 4 (I/O) is done: data files, the parameters file and every output sheet in xlsx and csv, matching pyDEA's files for every reference case. Phase 5 (the page) is done: every function of pyDEA's GUI, the worker, a safe csv style, and browser tests in Chromium, Firefox and WebKit. Phase 6 (hardening) is done: the page's files compared with pyDEA's for every reference case in three browsers and on the live site, the reference set cross-checked on Windows, and runs of 1,500 DMUs and more (`docs/research/phase6/`). The reference has since moved to pyDEA master `b3d7870`, whose fixes (issues 5 to 13, including issue 13's non-optimal envelopment scores on wide-ranging data, csv quoting, new messages) are ported. Phase 7 (pyDEA's missing-values option: MISSING_VALUES "leave out" and "dummy values", in the models, the output files and the page) is done. Later work is in batches of stacked pull requests, and those not merged yet are in review. Batch D is the newest: the results on screen, basic and advanced options, paste, copy and print, the warning before leaving, accessibility, the pages `help.html` and `legal.html`, and the version at the foot of the page. The reference files now come from a later pyDEA commit than `b3d7870`, `PYDEA_COMMIT` in `src/version.ts`, which is not in pyDEA's `master` yet. The decision records are `docs/decisions/0001-highs-js-and-toolchain.md`, `docs/decisions/0002-io.md` and `docs/decisions/0003-results-on-screen.md`. The commands and architecture below describe the existing code. Parts marked "planned" don't exist yet. Update this file when a decision changes them.

Planned phases, each done in its own worktree and session:
1. Check highs-js and set up the toolchain (Vite, Vitest, Web Worker, GitHub Pages deploy).
2. Parity checklist and reference test set generated from pyDEA.
3. Core models: envelopment and multiplier, one option family at a time, each passing the reference tests before the next.
4. I/O: xlsx/csv input, output files, parameters file.
5. UI and Web Worker integration, with manual browser checks.
6. Hardening: end-to-end comparison of the deployed site with desktop pyDEA.
7. Missing values: pyDEA's MISSING_VALUES option.

## Reference implementation: pyDEA

pyDEA lives at `C:\Users\mack\PycharmProjects\pyDEA`. Reference commit: `b3d7870` (branch `master`). Change this line only when the user moves the reference.

- **A change that affects both programs is made in both, in parallel, so that they stay aligned.** Make it in pyDEA first, then here, and compare the two. pyDEA's pull request is merged first, because the reference set is generated from it.
- Change pyDEA only for such shared work. Do it in a git worktree of its own, following pyDEA's `CLAUDE.md`, and never in the user's checkout. Otherwise don't write inside that folder: put its outputs (e.g. the reference test set) into this repo or a temp directory.
- Before every push to pyDEA, run a code review on the branch. Use small stacked pull requests there too. Its commits, issues and pull requests don't mention webDEA.
- Read its `CLAUDE.md` before working on models or the solver path. It documents the architecture (run pipeline, decorator order, SBM, peel the onion, returns-to-scale labels) and the numerical pitfalls this project inherits.
- pyDEA is the source of truth for behaviour. Any intentional difference must be recorded in `docs/differences.md` with the reason.
- Its GitHub repository is the fork `Donut-the-1st/pyDEA` (upstream `araith/pyDEA`). When you find a problem in pyDEA (a bug, a crash, an unclear message), file an issue on the fork so it can be fixed later: how to reproduce it on the reference commit, where in the code it happens, and what is expected. Don't mention what webDEA does.
- pyDEA uses its project `.venv` Python. Run its CLI with `PYTHONHASHSEED` set, e.g. `python -m pyDEA.main params.txt xlsx <output_dir>`.

## Commands

```
npm ci              # install exact locked versions (Node >= 22)
npm run dev         # Vite dev server
npm run build       # typecheck + production build into dist/
npm test            # Vitest (core, I/O and the page's model, in Node); ~30 s, mostly the 1000-DMU Book1 data
npm run e2e         # Playwright: the production build under /webDEA/ in Chromium, Firefox and WebKit
E2E_BASE_URL=https://donut-the-1st.github.io/webDEA/ npx playwright test   # the same tests against the live site
E2E_LARGE_DIR=<folder> npx playwright test e2e/large.spec.ts --project=chromium   # time large runs in the page
node scripts/make_large_data.ts 1500 large1500.xlsx   # synthetic data of any size (tests/large-data.ts)
npx playwright test --project=webkit   # one browser
npx vitest run tests/lp.test.ts -t "statuses"   # one file / one test
npm run typecheck   # tsc --noEmit
npm run guide       # build, then make the guide's pictures again (public/guide/) from the page
node scripts/bench.ts env_book1 3               # timing on Book1
```

- Browser tests need Playwright's browsers once: `npx playwright install chromium firefox webkit`. On the user's Windows machine Playwright's Firefox can't start from `%LOCALAPPDATA%\ms-playwright` (spawn UNKNOWN); install and run it from the project with `PLAYWRIGHT_BROWSERS_PATH=0` set for both commands. WebKit is Safari's engine, not Safari: check Safari itself on a Mac before calling Safari verified. Playwright reuses a server already on port 4173, so stop any `vite preview` there first or the tests run an old build.
- In Git Bash, set `MSYS_NO_PATHCONV=1` with `BASE_PATH=/webDEA/`, or Git Bash turns the path into `C:/Program Files/Git/webDEA/`.
- Production build as GitHub Pages serves it: `BASE_PATH=/webDEA/ npm run build && npx vite preview`, then open `http://localhost:4173/webDEA/`. The deploy workflow sets `BASE_PATH=/<repo>/`.
- Node runs `.ts` files directly (type stripping), so code must use erasable TypeScript only (`erasableSyntaxOnly`: no enums, namespaces or parameter properties).
- `tests/io-output.test.ts` compares webDEA's xlsx and csv files with pyDEA's for every reference case. The cases' data files from pyDEA's tests are copied in `tests/reference/data/pydea-tests/` (pyDEA 3fee3af), so the tests don't need pyDEA.
- The reference set (`tests/reference/`, described in its README) comes from pyDEA through `scripts/make_reference.py`, which runs pyDEA's own CLI routine on each parameter file in `tests/reference/cases/` and keeps every solution at full precision (the CLI's csv output has 6 decimals) plus the xlsx and csv files the CLI writes. Run it with pyDEA's environment, `PYTHONHASHSEED=0` and `PYTHONDONTWRITEBYTECODE=1`, with pyDEA on `PYTHONPATH`; it works in a temp directory, so nothing is written inside the pyDEA folder. Each `reference.json` records the pyDEA commit in `source`. The phase 1 fixtures (`tests/reference/*.json`) were written by `scripts/make_fixtures.py` from `docs/research/phase1/cases/`.
- `scripts/compare_reference.py` compares two copies of the reference set (for example one made on Windows with the user's pyDEA environment) value by value; on pyDEA 3fee3af the Windows and Linux sets are identical (phase 6).
- `docs/research/phase1/capture.py` and `replay.mjs` record every HiGHS call pyDEA makes and replay it in highs-js. Use them to find out why a result differs from pyDEA.

## Architecture

- `src/core/`: DEA models, validation checks and results. Pure TypeScript with **no DOM or browser APIs**, so it runs and is tested in Node.
  - `run.ts`: `runDea(highs, data, parameters)`, pyDEA's run routine: validation with pyDEA's messages, the models for each returns to scale and orientation, peel the onion, returns-to-scale labels. Returns one `ModelOutcome` per model (and second phase).
  - `models.ts`: the envelopment, multiplier and SBM LPs with every option (ND, weak disposability, RTS, weight restrictions, super efficiency, two phase, categorical). Each LP has the same columns, rows and edit sequence as pyDEA's (see "Numerical results").
  - `missing-values.ts`: `prepareData`, the step before validation that leaves DMUs with a missing value (`null` in `SourceData`) out or replaces it by a dummy value (Kuosmanen 2009), with pyDEA's warnings. The outcome's `data` and DMU codes are those of the DMUs kept, not of the file. `missing-inputs.ts`: `MissingInputs`, pyDEA's treatment of missing inputs in the LPs (the limit of a very large number, so no large number reaches the solver).
  - `multiplier-check.ts`: pyDEA's multiplier solution check and strict re-solve. `params.ts`, `restrictions.ts`, `pyformat.ts`: parameters, weight restriction parsing, Python number formatting for messages.
  - `scaling.ts`: the powers of 2 that inputs and outputs are divided by, as in pyDEA, because HiGHS works with absolute tolerances. `createLp` (`models.ts`) takes the scales as an argument; it converts the bounds and tolerance, and the models convert the weights back, so nothing outside `models.ts` sees scaled numbers. Messages read the user's data.
  - `bad-cells.ts`: which values a run can't use (`isBadValue`) and pyDEA's message about them (`describeBadCells`). Both `runDea` and the page use it; `src/io/read-data.ts` exports it.
  - `radial.ts`: `solveEnvelopment`/`solveMultiplier`, the option-free radial models that `scripts/bench.ts` and some tests use (wrappers over `models.ts`). The worker uses `runDea`.
  - `checks.ts`: `checkRadialResult` and `checkMultiplierWeights`, solver-independent validity checks of weights and lambdas.
  - `data.ts`: data and result types, pyDEA's DMU-code order and name order, score normalisation.
- `src/solver/`: the only code that talks to highs-js (see "Solver"). `highs.ts` loads the runtime, `lp.ts` has `ReusableLp`, `problem.ts` has `LpProblem` (a PuLP-like LP with named variables and constraints, on which the models are written), and `browser.ts` makes it in the worker from the module that the page compiled.
- `src/io/`: files, pure TypeScript with no DOM (it runs in Node, the worker and the page).
  - `read-data.ts`: `readDataFile` (xlsx with read-excel-file, csv), pyDEA's read_data rules for headers, DMU names and values, and `tableToData` (clear messages for bad cells). It asks nothing itself: the table it returns says what has to be asked, a first row that looks like a title (`titleGuess`) and a semicolon file whose decimal mark isn't clear (`decimalQuestion`). The page asks and reads the file again with the answers (`readDataFile` in `main.ts`). The page also takes from here pyDEA's messages about headings, titles and DMU names. `text.ts`: decoding (UTF-8, else Windows-1252) and `readPythonCsv`, a port of Python's csv reader (not a csv library: malformed quoting must read as in pyDEA).
  - `params-file.ts`: pyDEA's parameters text file, and DATA_FILE as a file name to ask for.
  - `solution-sheets.ts`: `solutionSheets`, pyDEA's FileWriter. A sheet is the sequence of pyDEA's write calls, because the csv writer depends on their order. Its `sections` say which rows each model has; only the screen uses them.
  - `output-files.ts`: xlsx (write-excel-file, numbers rounded to 16 significant digits as openpyxl writes them), csv (pyDEA's '%.6f' text writer) in one zip file (fflate), and output file names.
  - `data-file.ts`: saving the edited data table (pyDEA's save_data_to_file): xlsx keeping the loaded workbook's other sheets as values, or csv.
- `src/version.ts`: the versions the page shows at its foot. webDEA's is the build date (UTC) and commit, which `vite.config.ts` fills in from `GITHUB_SHA` or git. `PYDEA_COMMIT` is the pyDEA commit the reference files were made from, kept only there (`tests/reference-set.test.ts` imports it): change it when they are made again.
- `legal.html`: the second page of the site, with the privacy text, webDEA's licence, pyDEA's and the libraries'. It has no script: `vite.config.ts` puts every file of `licenses/` into it (`scripts/licences.ts`), in the build and in `npm run dev`. Keep its privacy text true of the code.
- `help.html`: the guide, for people who analyse data and may have no technical knowledge. It has no script, and shares the style `text-page` with `legal.html`. When the page or its behaviour changes, keep the guide true: `e2e/help.spec.ts` checks the numbers of the Hospitals example (elements with `data-result`) against a run, the names in `<strong>` against the page, and the words for a missing score against `STATUS_MEANINGS`, but no other statement. Its pictures, `public/guide/*.png`, come from `npm run guide` (`scripts/guide_screenshots.ts`): run it again when the page looks different, and update the sizes in `help.html`. What users need to know goes in the guide, and rare details in `docs/differences.md` or `docs/parity.md`: `README.md` stays short.
- `src/worker/`: the Web Worker. It answers requests by id (`protocol.ts`): sheet names, reading a data file, a run (runDea and its solution sheets, with progress), and writing solution and data files, so no long work runs on the page. Cancel terminates the worker (see "Browser and deployment").
- `src/ui/`: the page, pyDEA's GUI. It talks to the worker by messages only (`solver-client.ts`) and calls no solver; it uses the pure helpers of `core` and `io` (parameters, names, formatting).
  - `grid.ts` and `settings.ts` have no DOM and are tested in Node (`tests/ui-model.test.ts`): the data table with pyDEA's rules (zero and invalid cells, usable columns, automatic names), and each option as a change to the parameters (input/output exclusivity, SBM and multiplier rules, loading a parameters file, the weights editor's check).
    - The names that columns hold: `Grid.names` has the category name of each column, which can differ from its heading. A chosen column keeps its name while its heading is empty, repeated or not a name, and a run then stops. `claimNames` gives names out after every change and returns the renamed categories, which `renameEverywhere` in `main.ts` follows in the parameters and the weights editor, all at once, so that headings can be swapped. A restriction already on a name that a chosen column takes is left out, with a warning (`namesTaken`, `leaveOutRestrictions`).
    - Messages and labels name a column by its letter in the loaded file (`letterOf`), and a row by `tableRow`.
  - `screen-tables.ts` makes the tables of the Solution tab from the sheets: the scores of all models side by side, and one model at a time for the other tabs. It is the only module that reads the sheets for the screen (decision 0003), has no DOM, and is tested in Node on every reference case (`tests/screen-tables.test.ts`). It matches rows to DMUs by position, never by name.
  - `run-state.ts` says whether the results on screen still match the data and the settings. It makes a key of each (`dataKey`, `settingsKey`) and compares them with those of the run, so undoing a change makes them match again. It has no DOM and is tested in Node (`tests/run-state.test.ts`). After any change of the grid, the chosen columns, the parameters or the restriction texts, `main.ts` has to call `renderChanges`, which also updates the heading of Advanced options (`advancedOptions`). Both count restrictions as typed, before they are validated. Only the user opens or closes that section, so a message about a control in it has to say where it is (`withPlace`).
  - `clipboard.ts` (no DOM) reads the text of cells copied from a spreadsheet, and writes the text that Copy table copies (`textFromCells`), which must come back unchanged through `cellsFromText`. `pasteCells` and `gridFromCells` in `grid.ts` put them in the table, and `paste` in `main.ts` draws it once and keeps a copy of the state for Undo. A new kind of change to the data, choices, settings or saved state must call `dropUndo` (`markDataModified` and `renderChanges` do).
  - Printing: on `beforeprint`, `main.ts` fills `#print-view` with a copy of the open table with all its rows (`printedSolution`, `DataTable.printed`), and the print styles hide everything else. The page itself isn't changed. Chrome cuts off what is wider than 1.5 pages, so a table with many columns is printed in blocks of 8 columns below each other, each with the DMUs (`columnBlocks` in `dom.ts`). Only the scores stay in one table: the most models a run has, 16, fit (the widths are tested in `e2e/app.spec.ts`).
  - `main.ts` is the controller. The parameters are the single source of truth for the options, as in pyDEA. `useGrid` replaces the data, and keeps the choices for columns with the same headings when a data file is loaded. Leaving the page warns about unsaved options (`optionsUnsaved`) and about unsaved choices of columns and weight restrictions (`choicesUnsaved`). Each has its own record (`state.savedOptions`, `state.savedChoices`), and whatever saves or loads settings marks only what it replaces (`markOptionsSaved`, `markChoicesSaved`): `useGrid` never marks the options, and marks the choices only if nothing unsaved is kept. `data-table.ts` draws the paged table, `solution-view.ts` the result tabs with the choice of a model, `dom.ts` has the helpers (tabs, dialogs, messages, downloads). An error that stops a run is shown in the box beside the Run button (`showRunError`), other messages above the page (`showMessage`). The checks before a run (`nameProblems`, `chosenColumnProblem`, `badChosenCells`) come before the weight restrictions are checked.
- `e2e/`: Playwright browser tests of the page (`npm run e2e`). `accessibility.spec.ts` checks keyboard use, where the focus goes, contrast and the width at 320 pixels; `page.ts` has the helpers that the files share. `help.spec.ts` checks the guide. `pydea-parity.spec.ts` loads every solved reference case in the page from its parameters and data files, runs it and compares the downloaded xlsx and csv files with pyDEA's (rules in `compare-output.ts`, itself tested by `tests/compare-output.test.ts`) and with what the core writes in Node, which must be identical. `pydea-errors.spec.ts` checks the error cases, where the page does what pyDEA's GUI does, except in five that `docs/parity.md` names (E-03). `large.spec.ts` measures large runs (only with `E2E_LARGE_DIR`).
- `tests/`: Vitest tests. `tests/reference/` holds the reference results generated from pyDEA. `tests/fixtures.ts` loads them.
- `docs/decisions/`: decision records. `docs/research/`: scripts and raw results behind them. `docs/differences.md`: intentional differences from pyDEA.

Keep the core free of UI concerns. Long-running work must never run on the main thread.

## Solver

- **Every solve goes through one wrapper in `src/solver/`**: `ReusableLp` in `lp.ts`, the equivalent of pyDEA's `dea_utils.solve_lp()`. Nothing else imports `highs` (`src/ui/solver-client.ts` imports only the address of its `.wasm` file).
- `highs` is pinned to **1.16.1**, which embeds the same HiGHS build as pyDEA's highspy 1.16.1 (git hash ae2dc9e). Replaying pyDEA's HiGHS calls in it gives bit-identical results (decision 0001). A solver update can change which of several optimal solutions (weights, lambdas, duals) is returned. Change the pin only together with pyDEA's highspy pin, after rerunning the replay and the reference comparison. Dependabot is told to ignore `highs`.
- The wrapper is responsible for:
  - converting maximisation to minimisation so dual signs are consistent (as pyDEA's `_DEASolver` does)
  - mapping HiGHS statuses to the project's status codes, including infeasible-or-unbounded and unknown
  - fixed options: `solver=simplex` (dual simplex) and `random_seed=0`, so results are repeatable
  - keeping the HiGHS model between DMUs and editing it in place (hot start, pyDEA's `LP_REUSE='hot'`), and checking every hot-started solution with `certificateMeasures` (primal and dual feasibility and the duality gap, recomputed from the model), rebuilding and solving from scratch if it fails; a fresh optimal solution that fails the check is solved again with `STRICT_SOLVER_OPTIONS` (tighter tolerances, then presolve off, then scaling off), keeping the first that passes or else the original (pyDEA b3d7870)
  - retrying with primal simplex when HiGHS returns status "unknown" (done), and with stricter options (feasibility tolerances, presolve off, scaling off) when a multiplier result fails the consistency checks (in `models.ts` through `LpProblem.solve(options)`, as pyDEA does)
  - passing edits on as PuLP 4's `applyChanges` does: every edit even when it changes nothing, coefficients in (row, column) order, then row bounds, then column bounds (`setBounds` edits the kept model), then the objective offset and the cost of every column when the objective was replaced (always on a maximisation resolve, because `_DEASolver` flips the objective). Skipping a no-op edit changes the last bits of the results
  - treating HiGHS failures as PuLP does: a refused `addCols`, `addRows` or coefficient change throws `LpBuildError` (runDea turns it into a clear DeaError), and a failed `run` is the status `error` (pyDEA's "Not solved: solver error")
  - building the model through the persistent API with typed arrays (`addCols` without entries, then one CSR `addRows`, as PuLP does). **Don't build LP-format text.** Names with a space, `[` or `:` abort the Wasm module, and `1x` or `x-1` are silently mis-parsed. The API needs no names.
- Every `highs.createModel()` must be disposed. Models are not garbage-collected (about 150 KB each leaks otherwise). `ReusableLp` disposes in `finally` and supports `using`.
- Don't set the `threads` option: the build is single-threaded and highs-js throws.
- `getSolution()` throws for some non-optimal statuses. Read solutions only for optimal LPs.
- After a Wasm `RuntimeError` (abort), load a new HiGHS runtime instead of reusing the old one.
- Multiplier LPs can have unbounded optimal faces, and badly scaled data can produce slightly infeasible "optimal" points. Port pyDEA's multiplier solution check (`check_primal`, `certified_dual_bound`, `select_bounded_solution`) rather than trusting raw solver output.
- Solve DMUs in sorted order and create variables in name order, as pyDEA does, so results are repeatable. Note pyDEA's DMU codes: `InputData.add_coefficient` gives the DMU at file position d the code `dmu_{d*K+1}`, where K is the number of categories in the file (dmu_1, dmu_5, dmu_9, ... for K = 4), and sorts codes as strings. `pyDeaCodeOrder` in `src/core/data.ts` reproduces this.

## Parity

"Same functions as pyDEA" means at least:
- Every parameter in pyDEA's `VALID_PARAM_NAMES`: `DATA_FILE`, `INPUT_CATEGORIES`, `OUTPUT_CATEGORIES`, `DEA_FORM`, `MODEL_TYPE` (radial/SBM), `ORIENTATION`, `RETURN_TO_SCALE` (CRS/VRS/NIRS/NDRS, and the old value `both`), `NON_DISCRETIONARY_CATEGORIES`, `WEAKLY_DISPOSAL_CATEGORIES`, `ABS_WEIGHT_RESTRICTIONS`, `VIRTUAL_WEIGHT_RESTRICTIONS`, `PRICE_RATIO_RESTRICTIONS`, `MISSING_VALUES`, `MAXIMIZE_SLACKS`, `PEEL_THE_ONION`, `CATEGORICAL_CATEGORY`, `USE_SUPER_EFFICIENCY`, `MULTIPLIER_MODEL_TOLERANCE`, `OUTPUT_FILE`.
- The same validation and the same rules about which option combinations are allowed (e.g. pyDEA's `check_sbm_options`), with equivalent error messages.
- Reading and writing pyDEA's parameters text file, so files move between the two programs.
- xlsx and csv input, and every output sheet: efficiency, peers, peer count, targets/slacks, weights, onion rank, returns-to-scale labels, parameters.

The parity checklist (phase 2) lives in `docs/parity.md`. Keep it current as features land.

## Numerical results

- Efficiency scores must match the reference test set to a tolerance. A score difference is a bug until shown otherwise.
- Weights, lambdas and duals can legitimately differ where the LP has several optimal solutions. Judge them by validity checks (feasibility, objective value, complementary slackness, normalisation), not by exact match. Never loosen a tolerance to make a mismatch pass.
- When the reference set is regenerated, record the pyDEA commit and `PYTHONHASHSEED` used next to it.
- Which optimal vertex HiGHS returns depends on column order, row order, the edit sequence (see "Solver") and the starting basis. With pyDEA's layout, webDEA's envelopment and SBM lambdas and duals are bit-identical to pyDEA's on every reference case (`tests/reference-models.test.ts`, `tests/pydea-match.test.ts`). Keep that layout when changing the models.
- PuLP 4 details that change results in the last bit, reproduced by `LpProblem`: setting an expression coefficient stores `old + (value - old)` (pyDEA sets an objective coefficient to 0 first, so it is exact); `0 * x` terms are dropped from a new expression, so a coefficient set later goes to the end and `pulp.value(objective)` sums in that order. Setting a constraint's coefficient to 0 removes the entry in the same way.
- pyDEA keeps categories and multiplier DMU rows in Python sets, so some of its orders follow `PYTHONHASHSEED`. Don't try to reproduce hash order (see `docs/differences.md`). Fixtures store pyDEA's seed-0 category order (`pyDEACategoryOrder`) for the exact tests. Multiplier weights are judged by `checkMultiplierWeights` (`tests/validity.test.ts`).
- pyDEA normalises scores within 1e-7 of 1 to 1 (`SCORE_ROUNDOFF_TOLERANCE`), see `normalizeScore`.

## Browser and deployment

- The site must work under the GitHub Pages base path (`/<repo>/`), including the worker and the `.wasm` file.
- Large runs must stay responsive: progress updates from the worker, and a working Cancel button. HiGHS solves synchronously, so a busy worker can't read a cancel message, and `SharedArrayBuffer` needs COOP/COEP headers that GitHub Pages can't send. Cancel therefore terminates the worker and starts a new one (`src/ui/solver-client.ts`). The page downloads the worker's script and `highs.wasm` once and keeps them in memory (a Blob URL and the compiled module), and every worker starts from those copies, so saving and running work after Cancel without a connection or after the site was updated. A failed download isn't kept: the next request tries again. Requests wait for the download, and Cancel rejects those too.
- The page gets the address of `highs.wasm` from `import wasmUrl from 'highs/runtime?url'`, which Vite emits as a hashed asset under the base path, and sends the compiled module to each worker in its first message (`init`). The worker makes HiGHS from it with `instantiateWasm` (`src/solver/browser.ts`; highs-js 1.16.1 ignores `wasmBinary` and `wasmModule`), and again after a Wasm abort. The worker runs from a Blob, so it must not download anything, use relative addresses or import other chunks. In development it starts from its own address, because a Blob can't import Vite's modules.
- Supported browsers: current Chrome, Edge, Firefox and Safari, unless the decision record says otherwise. The user requires at least Firefox and Chrome. `e2e/` runs in Chromium, Firefox and WebKit.
- Accessibility: follow the Web Accessibility Standard 1.2 and Web Usability Standard 1.4 where possible (the user's answer in the project plan): labels on every control, keyboard use (ARIA tabs, dialogs), messages announced, and colour never the only cue.
- csv output has two styles: pyDEA's text (`pyDeaCsvField`: quoted, with a formula guard), and "safe for spreadsheets" (`safeCsvText`), which also guards formulas after spaces or in full-width characters and which the page offers first. xlsx stores text as text, so it is safe as it is.

## Licensing

pyDEA is MIT licensed (© 2016 Andrea Raith, Fariza Fauzi, Olga Perederieieva). This project is derived from it, so keep that copyright notice in `LICENSE` next to the project's own. Keep the licence texts of bundled dependencies (HiGHS, highs-js, read-excel-file with its copy of saxen, write-excel-file, fflate) in `licenses/` and update them when pinned versions change. The site shows each file under a heading made from its name (`<library>-LICENSE.txt`).

## Working rules

### Git and GitHub
- Work locally on the user's machine, in Windows or WSL, rather than in a cloud environment whenever possible. Use a cloud environment only when local work can't be done (for example, the machine is unreachable or can't reach GitHub).
- From a Claude project or cloud session, do local work through a Remote Control session on the user's machine, which uses the user's own git and GitHub login. Don't use the desktop app's sandboxed shell for git: it has no GitHub login and can't delete files in the folder.
- Do each piece of work in its own git worktree, on a branch with a descriptive name based on the work (e.g. `check-highs-js`), never a random or generated name.
- Every change reaches `main` through a pull request, so the user can review it by hand. Use small stacked pull requests (the `gh-stack` skill), so that a person can review them easily: one concern per layer, generated files in a commit of their own, each layer passing the tests on its own, with the layers planned before the code is written. Never push to `main` directly.
- Make one commit per logical change, so each can be reviewed and reverted on its own. Commit only after the relevant tests pass. If something is left failing or unverified, say so in the commit message.
- Before every push, and before asking for review, run `code-review` on the branch's changes and fix what it finds.
- When the work is ready, push the branch and open a pull request. Its description says what changed and why, how it was verified (the tests run and their results, and any browser checks), anything left failing or unverified, and lists the commits (hash and subject).
- Don't force-push or rewrite history that has been pushed, unless asked.
- A pull request is merged only after the user has approved it. The project coordinator does the merging. Don't approve your own pull requests.
- Claude may post comments, reviews and pull requests on this repository (`Donut-the-1st/webDEA`), such as replying to review comments or reviewing another branch's pull request. Issues about pyDEA problems go on the fork `Donut-the-1st/pyDEA` (see "Reference implementation"). Don't post anything else to GitHub, and don't change repo settings, branch protection, Pages configuration or Actions secrets. Tell the user what to set up instead.

### Approach
- For bugs, find the root cause with evidence before fixing: reproduce the problem, measure it, recompute values. Don't settle on the first plausible hypothesis.
- Use subagents for broad read-only work, such as mapping pyDEA's code, searching, reviewing by area, or researching libraries. Verify their findings yourself before relying on them. Make the edits in the main session, especially when several items touch the same files.
- Keep to the agreed scope. List other bugs or improvements you notice as optional extras, and don't fold them in silently.
- When research uses outside sources (papers, manuals, other programs' code), add each one to the user's Zotero library when applicable: the collection `pyDEA`, with `zotero-cli`. Check first that it isn't there, and check its details (authors, title, DOI) against the source. Leave out sources that were found but not opened.
- Plans should name the files to change, the risks, and how each change will be verified. Don't include time estimates.
- Start each session in plan mode.

### Testing and verification
- Record a baseline of the test suite before editing. Compare against it afterwards, and report the results honestly, including failures.
- A failing test is a finding. Don't delete, skip or weaken tests, and don't loosen tolerances, to make it pass. Propose a fix or a changed expectation with the reasoning, and get the user's approval for the changed expectation.
- Label claims you didn't check against code or a run as UNVERIFIED.
- UI behaviour (progress, cancel, file pickers, downloads) and the deployed site only show up in a real browser. When a change could affect them, check them in the browser if you can, and give the user steps to check them by hand.

### Environment
- Use TypeScript strict mode. Pin exact dependency versions and commit the lockfile. Install with `npm ci`.
- Don't install global npm packages or change pyDEA's `.venv` without asking.
