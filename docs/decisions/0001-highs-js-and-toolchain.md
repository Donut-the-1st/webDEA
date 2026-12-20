# 0001: Use highs-js for the LPs, and the TypeScript/Vite toolchain

- Status: proposed (phase 1), awaiting approval
- Date: 2026-12-19
- Reference: pyDEA `py3.14-update` at `3fee3af` ("Address review findings on the ND changes"), which includes the non-discretionary (ND) changes. Its dependencies: PuLP 4.3.1, highspy 1.16.1, numpy 2.5.5, openpyxl 3.1.5.

## Decision

1. Solve DEA LPs with **highs-js 1.16.1** (npm `highs`, pinned exactly), through its persistent `Model` API with typed arrays. Do not pass models as LP-format text.
2. Keep one HiGHS model per DEA model and edit it in place between DMUs (hot start), as pyDEA does. Port pyDEA's guard rails with it: max problems solved as min, certificate check of every hot-started solution, primal simplex retry on status "unknown".
3. Build the LPs with **the same columns, rows and edit sequence as pyDEA**. Then HiGHS returns the same optimal vertex, and webDEA reproduces pyDEA's lambdas and duals bit for bit (shown for the envelopment form below).
4. Toolchain: TypeScript 7, a browser-independent core (`src/core`) tested with Vitest 5 in Node, a Vite 8 page that solves in a module Web Worker, and a GitHub Actions workflow that tests, builds and deploys to GitHub Pages.
5. For file I/O in phase 2: **read-excel-file + write-excel-file** for xlsx and **Papa Parse** for csv (section 6). Phase 4 kept the xlsx libraries and replaced Papa Parse with a port of Python's csv reader (decision 0002).

Nothing found blocks highs-js. The workarounds needed are listed in section 7.

## 1. What highs-js provides

| Need (from pyDEA) | highs-js 1.16.1 | Evidence |
| --- | --- | --- |
| Primal values, row and column duals | `model.getSolution()` gives `colValue`, `rowValue`, `colDual`, `rowDual` as `Float64Array`s | replay below |
| Basis | `getBasis()`, `setBasis()` | replay compares bases |
| Statuses | `getModelStatus()` codes, same as highspy: optimal 7, infeasible 8, infeasible-or-unbounded 9, unbounded 10, unknown 15 | replay reproduces 7, 8, 10 and 15. Code 9 exists, but I could not make HiGHS return it on a small LP. pyDEA's tests also only simulate it. |
| `solver: 'simplex'`, `random_seed: 0` | supported | `probe.mjs` |
| Dual / primal simplex (`simplex_strategy` 1 / 4) | supported | `probe.mjs` |
| `primal_feasibility_tolerance`, `dual_feasibility_tolerance` = 1e-10 | supported | `probe.mjs` |
| `presolve: 'off'`, `simplex_scale_strategy: 0` | supported | `probe.mjs` |
| `threads` | **refused** (`HighsUnsupportedOptionError`: the build is single-threaded) | `probe.mjs`. Harmless: pyDEA sets 1 thread anyway. Don't pass it. |
| Hot start: edit a model and re-solve from the last basis | supported: `changeCoefficient`, `changeRowsBounds`, `changeColsCost`, ... on a persistent model | replay below |

pyDEA's concern that "highs-js may not allow" reusing a hot-started model was true of older highs-js (one-shot `solve(lpText)` only). Since the 1.15/1.16 releases, highs-js has a persistent API that maps to the HiGHS C API.

## 2. HiGHS version and which optimal solution it returns

highs-js versions follow HiGHS (`major.minor` = embedded HiGHS). `highs@1.16.1` reports `HiGHS 1.16.1, git hash ae2dc9e`, which is **the same build as highspy 1.16.1** (`githash() == 'ae2dc9e'`).

To test this directly, `docs/research/phase1/capture.py` runs pyDEA's CLI in-process and records every highspy call PuLP makes (model building, edits, options, runs), with full-precision arguments and every solution. `replay.mjs` makes the same calls in highs-js and compares the results:

| Case (pyDEA CLI run, `PYTHONHASHSEED=0`) | LP solves | Status differences | Basis differences | Largest difference in primal values, duals, objective |
| --- | ---: | ---: | ---: | ---: |
| page181 (hospitals, outputs about 1e5), envelopment, CRS+VRS, input+output | 57 | 0 | 0 | 0 |
| page181, multiplier | 56 | 0 | 0 | 0 |
| page181, envelopment, super efficiency | 113 | 0 | 0 | 0 |
| page181, multiplier, super efficiency | 112 | 0 | 0 | 0 |
| issue #2 data (unbounded optimal face), multiplier | 20 | 0 | 0 | 0 |
| issue #2 data, multiplier, output VRS, weakly disposable output | 5 | 0 | 0 | 0 |
| DEA_example_data, envelopment, ND input, two phase | 44 | 0 | 0 | 0 |
| Book1 (1000 DMUs, output about 1e7), envelopment | 4000 | 0 | 0 | 0 |
| Book1, multiplier | 4000 | 0 | 0 | 0 |
| **Total** | **8407** | **0** | **0** | **0** |

All results are **bit-identical**, including the hot-start path, the status "unknown" that pyDEA documents for dmu_53 in page181 (reproduced in highs-js, followed by pyDEA's rebuild), and the infeasible and unbounded super efficiency LPs. Simplex iteration counts are also identical.

So highs-js 1.16.1 returns the same optimal solution as pyDEA whenever it receives the same model and edit sequence. Differences can only come from how webDEA builds the LP. When HiGHS is upgraded, pyDEA and webDEA should move together, because a new HiGHS can pick different optimal vertices (pyDEA's CLAUDE.md).

## 3. Building the LP

**Use the persistent API with typed arrays, not LP text.**

- Typed arrays (`addCols`, `addRows`, CSC or CSR) pass IEEE doubles straight to HiGHS, with no conversion.
- LP-format text also kept full precision in tests (`0.30000000000000004`, `1/3`, `8724710.964911133`, `1e-7/3`, and `exportModel('lp')` round-trips them exactly). But the text needs number formatting, a parser round trip and names.
- **LP-format names are fragile.** Names with a space, `[`, or `:` make the Wasm module **abort** (`RuntimeError: Aborted`). `1x` and `x-1` are silently parsed as an expression with a different variable `x`. DMU and category names come from users (e.g. "Doctors (FTE)", "H 1"), so LP text would need its own escaping. PuLP already does this (`_ILLEGAL_NAME_CHARS`).
- The persistent API needs no names. `passColName` accepts any non-empty string (spaces, brackets, Unicode) and allows duplicates. Names are only needed for debugging.
- After an abort, the module kept solving in tests. But Emscripten does not guarantee this, so webDEA should discard the runtime after any `RuntimeError` and load a new one (~20–30 ms).

How pyDEA's LP is laid out, which webDEA must follow to get the same vertex:

- PuLP calls `addCols` (costs and bounds, no entries), then one `addRows` in CSR form, then per DMU `changeCoeff` edits, then `changeRowsBounds`, then `changeColsCost`.
- A maximisation problem is passed as min of the negated objective, and the duals are negated back (pyDEA's `_DEASolver`).
- Columns are created in name order (`in_name_order`), and DMUs are solved in sorted code order.
- **pyDEA quirk found:** `InputData.add_coefficient` calls `dict.setdefault(name, self._generate_next_DMU_code())`, which generates a new code for every value read. So the DMU in file position *d* gets the code `dmu_{d·K+1}`, where *K* is the number of categories in the file: dmu_1, dmu_5, dmu_9, ... for page181. The lambda column order and the solve order follow these codes sorted as strings. webDEA mirrors this (`pyDeaCodeOrder`). The quirk is harmless in pyDEA, but changing it there would change which optimal vertex is returned.
- **Hash order:** pyDEA stores input and output categories in Python `set`s. So the envelopment row order and the multiplier column order within a group depend on `PYTHONHASHSEED`, and so do the multiplier's per-DMU rows, which iterate the `DMU_codes` set. webDEA cannot reproduce hash order and should not try. It uses the user's category order and sorted DMU order. The tests feed pyDEA's seed-0 category order (stored in each fixture) to show that the envelopment LPs are otherwise identical.

## 4. Results against pyDEA (TypeScript core)

`src/core` and `src/solver` implement the radial envelopment and multiplier models (CRS/VRS × input/output) and the solve path above. The fixtures in `tests/reference` hold pyDEA's results at full precision, written by `scripts/make_fixtures.py`. It runs the same pipeline as the CLI, because the CLI's csv output has only 6 decimals. `tests/pydea-match.test.ts` checks:

- **Efficiency scores and LP statuses**: all DMUs of all 20 models (page181 env and multi, Book1 env and multi, issue #2 multi) match pyDEA to 1e-9.
- **Envelopment form, lambdas and duals**: **identical to pyDEA, bit for bit**, for all 4 page181 models and all 4 Book1 models (4,056 LPs), when given pyDEA's category order. This includes pyDEA's score normalisation (`SCORE_ROUNDOFF_TOLERANCE` 1e-7).
- **Weights and lambdas, validity checks** (`src/core/checks.ts`), relative tolerance 1e-8, for both pyDEA's category order and the user's order:
  - weights ≥ 0, and every DMU on or below the supporting hyperplane (primal feasibility of the multiplier LP and dual feasibility of the envelopment LP);
  - normalisation, and objective = score (strong duality);
  - lambdas ≥ 0 and feasible for the DMU's envelopment LP, with convexity for VRS;
  - complementary slackness: every peer with λ > 0 lies on the hyperplane.
  These checks also pass on pyDEA's own results, which validates the checks.
- **Multiplier form** on issue #2 (the unbounded-optimal-face case): HiGHS returns bounded weights (largest 1.5). These pass the checks, and the scores match ([0.5, 1, 1, 1, 1] for output VRS).
- **Badly scaled data** (page181 at 1e5, Book1 at 1e7): the scores match, and the checks pass at 1e-8. In the captured pyDEA runs, HiGHS never needed pyDEA's strict-tolerance re-solve (`_resolve_if_inaccurate`). That path was written for CBC. The options it needs work in highs-js, so phase 2 can port it unchanged.

Not covered in phase 1: weakly disposable categories, ND categories, two phase, super efficiency, peel the onion, categorical DMUs, weight restrictions, SBM, NIRS/NDRS, and pyDEA's multiplier solution check and bounded-weight re-selection. The replay above shows HiGHS behaves identically for several of these. Porting the model code is phase 2.

**Caveat:** pyDEA ran in a Linux container with the same pinned versions as your Windows `.venv` (Python 3.12 instead of 3.14). The 445 non-GUI tests passed there. HiGHS results should not depend on the OS, but this was not checked against a run on your Windows machine.

## 5. Many solves, memory and speed

`docs/research/phase1/memtest.mjs`, Node 22, 20-row DEA-like LP:

| Pattern | Time per solve | Wasm memory |
| --- | ---: | ---: |
| 20,000 one-shot `highs.solve(lpText)` | 0.34 ms | flat at 20.4 MiB |
| 20,000 × `createModel` + run + `dispose` | 0.34 ms | flat |
| 50,000 solves on one model with edits (hot) | **0.022 ms** | flat |
| 2,000 models created and **not disposed** | — | grows to 317 MiB, about 150 KB each |

- No crashes or memory growth over 92,000 solves. `tests/lp.test.ts` asserts flat Wasm memory over 4,200 DEA solves.
- Models are not garbage-collected. Every model must be disposed (`ReusableLp` does it in `finally` and supports `using`).
- Re-creating a model costs about 15× a hot solve. Re-loading the whole module costs about 20–30 ms in Node (`loadHighs`). The browser caches the compiled `.wasm`, but it is 4.1 MB (1.4 MB gzipped) to download on first visit.

Speed on Book1 (1000 DMUs, 4 models each, same container):

| | pyDEA CLI | of which HiGHS | webDEA (Node) | webDEA (headless Chrome, worker) |
| --- | ---: | ---: | ---: | ---: |
| Envelopment, CRS+VRS × input+output (4,000 LPs) | 17.1 s | 1.47 s | **2.2 s** | — |
| Multiplier, same (4,000 LPs) | 152 s | 3.13 s | **4.4 s** | 4.3 s |

The HiGHS solves themselves take about the same time in Wasm as natively (1.38 s vs 1.47 s envelopment, 3.64 s vs 3.13 s multiplier, from the replay). pyDEA's extra time is Python-side model handling and solution checks. webDEA's multiplier time doesn't yet include pyDEA's multiplier solution check.

## 6. Spreadsheet and csv libraries (for phase 2)

Tested by writing and reading full-precision doubles (`0.1+0.2`, `1/3`, `8724710.964911133`, `1e15+0.5`, `5e-324`, `2^53+2`) and the sheet name `Données 2024 (v1)` (`io-roundtrip.mjs`, `io-read.mjs`). Sizes are a minified Vite bundle with read and write imported.

| Library | Licence | Latest release | Bundle (min / gzip) | Numbers exact | Sheet names | Notes |
| --- | --- | --- | ---: | --- | --- | --- |
| **read-excel-file** 9.3 + **write-excel-file** 4.1 | MIT | Dec 2026 (frequent) | 121 / 33 KB | yes, both ways | yes | Browser and Node entry points. One maintainer, with breaking API changes between majors, so pin them. Reads xlsx only. |
| SheetJS CE (`xlsx`) 0.20.3 | Apache-2.0 | 0.20.3 is on cdn.sheetjs.com only; **npm has 0.18.5 from 2022**, with published CVEs | 467 / 150 KB | yes | yes | Widest format support (xls, ods). Must be installed from SheetJS's CDN tarball, which this environment's network blocks; it was tested through the `@e965/xlsx` republish of 0.20.3. |
| ExcelJS 4.4.0 | MIT | Oct 2023 (a 2024 prerelease only) | 906 / 248 KB | yes | yes | Large; `npm audit` reports high (unzipper Zip Slip) and moderate issues in its dependencies. Styling features webDEA doesn't need. |
| **Papa Parse** 5.7.2 (csv) | MIT | Dec 2026 | 19 / 7 KB | yes as text; with `dynamicTyping` it leaves numbers above 2^53 as strings | n/a | Parse cells as strings and convert them with the same rules as pyDEA (`float()`), rather than `dynamicTyping`. |

Recommendation: **read-excel-file + write-excel-file** for xlsx, and **Papa Parse** for csv. They are small, maintained and MIT-licensed, keep numbers and sheet names intact, and cover what pyDEA reads and writes (xlsx and csv). Take SheetJS only if older formats (xls, ods) become a requirement.

Side finding: pyDEA writes xlsx with openpyxl, which stores floats with 16 significant digits (`0.30000000000000004` is stored as `0.3`). So pyDEA's xlsx output, and anything compared with it, is exact to about 1e-16 relative, not bit for bit. The JS writers store the shortest round-trip form.

## 7. What blocks highs-js, and workarounds

Nothing blocks it. Points to handle:

1. **`threads` option refused.** Don't set it; the build is single-threaded.
2. **Solves are synchronous** and block their thread. Run them in a Web Worker (done). A busy worker cannot read a cancel message, and `SharedArrayBuffer` (a shared cancel flag) needs COOP/COEP headers, which GitHub Pages cannot set. So **cancel terminates the worker** and starts a fresh one, which reloads HiGHS from the cache. Progress messages still flow, because `postMessage` from a busy worker works. A finer cancel could split runs into chunks of DMUs, yielding to the event loop between chunks.
3. **Models leak if not disposed**: always `dispose()` (enforced in `ReusableLp`).
4. **`getSolution()` throws for infeasible models**: only read solutions for optimal LPs (handled).
5. **LP-format names can abort the module**: don't use LP text (section 3).
6. **First-visit download** of the 4.1 MB `.wasm` (1.4 MB gzipped, served compressed by Pages).
7. **Wasm loading under the Pages base path**: import `highs/runtime?url` in the worker and pass it to `locateFile`. Vite emits a hashed asset under `BASE_PATH`. This was tested with `vite preview` at `/webDEA/` in headless Chrome: `highs.wasm` is served as `application/wasm`, and run, progress, cancel and re-run all work.
8. **Reproducing pyDEA's vertex**: this requires pyDEA's column order, DMU-code quirk and edit sequence (section 3). The multiplier per-DMU row order follows Python hash order in pyDEA and cannot be reproduced. Weights there are judged by validity checks, as planned.

## 8. Toolchain

- **TypeScript 7.1** (`tsc --noEmit`, strict, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`, so Node can run `.ts` scripts directly).
- **Vitest 5.1** for the core in Node (`npm test`, ~23 s, mostly Book1).
- **Vite 8.4** builds the page. `base` comes from `BASE_PATH` (the deploy workflow sets `/<repository>/`). The worker is an ES module worker.
- **GitHub Actions** (`.github/workflows/deploy.yml`): typecheck and test on every push and PR, then build and deploy to Pages from the default branch (`actions/upload-pages-artifact@v5`, `actions/deploy-pages@v4`). Pages must be set to "GitHub Actions" as its source. Dependabot updates actions and npm packages, but not `highs` (an update must be compared with pyDEA first).
- `src/core` imports nothing from the DOM. It uses only `DOMException` for cancellation, which Node also provides.

## 9. Next phases (for approval, not started)

Following the plan in CLAUDE.md:

2. Parity checklist (`docs/parity.md`) and the full reference set from pyDEA. `scripts/make_fixtures.py` already writes full-precision results through pyDEA's CLI pipeline, and `docs/research/phase1/capture.py` can record pyDEA's HiGHS calls for any parameter file.
3. Core models, one option family at a time, with the same LP layout as pyDEA: weak disposability, ND categories, two phase, super efficiency, NIRS/NDRS, weight restrictions, categorical DMUs, peel the onion, SBM. Also pyDEA's multiplier solution check and its strict re-solve. Port pyDEA's tests where they apply.
4. I/O with read-excel-file, write-excel-file and Papa Parse, matching pyDEA's sheets and parameters file.
5. UI and worker integration. 6. Hardening against desktop pyDEA.

## Sources

- highs-js README and `types.d.ts` in the npm package `highs@1.16.1` (persistent API, model lifetime, Wasm loading, versioning).
- npm registry metadata for `xlsx`, `exceljs`, `read-excel-file`, `write-excel-file`, `papaparse` (versions, dates, licences), 2026-12-18.
- GitHub releases of [actions/upload-pages-artifact](https://github.com/actions/upload-pages-artifact/releases) and the [actions/deploy-pages](https://github.com/actions/deploy-pages) README.
- Scripts and raw results: `docs/research/phase1/`.
