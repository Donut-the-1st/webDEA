# Phase 6: webDEA against pyDEA, end to end

Reference: pyDEA `3fee3af` (branch `py3.14-update`), `PYTHONHASHSEED=0`.
Measured on 2026-12-20 on the user's Windows 11 machine (32 logical cores),
Node 22, Playwright's Chromium, Firefox and WebKit.

## Summary

- **Reference set, end to end.** All 52 solved reference cases, loaded in the
  page from their parameters file and data file, run and saved as xlsx and
  csv, give pyDEA's files in Chromium, Firefox and WebKit, both from the
  local production build and from the live site
  (`https://donut-the-1st.github.io/webDEA/`). The files are also identical
  to what webDEA's core writes in Node for the same run, so the page and
  WebAssembly in the browsers change nothing. The 23 error cases behave as
  in pyDEA's GUI. Tests: `e2e/pydea-parity.spec.ts`, `e2e/pydea-errors.spec.ts`.
- **Windows.** The reference set made again on Windows with the user's pyDEA
  environment (Python 3.14.7, PuLP 4.3.1, openpyxl 3.1.5) is identical to the
  Linux set (Python 3.12): every solution at full precision, every csv line
  and every xlsx cell. Only the text of two Python tracebacks differs.
- **Large data.** 1,500 DMUs (the size the page must handle) match pyDEA's
  files in all three browsers, and so do 3,000 (all three) and 5,000
  (Chromium). 10,000 DMUs solve in the page but can't be saved: the PeerCount
  sheet has 41 million cells (see "Limits").
- **A bug shared with pyDEA.** On large data whose values range from tens to
  millions, the envelopment form returns a score that is not optimal for 6
  of 6,000 results on 1,500 DMUs (up to 5.5e-4 too high, and one inefficient
  DMU shown as efficient). Filed as pyDEA fork issue 13. webDEA matches
  pyDEA until the user decides.

## How the comparison works

`e2e/compare-output.ts` compares the downloaded files with pyDEA's, and
`tests/compare-output.test.ts` checks that it reports changes. It accepts
only what `docs/differences.md` explains:

- Categories in another order (the page uses the parameters' order, pyDEA a
  Python set's order): the category columns of InputOutputWeights and
  WeightedData and the category rows of Targets are compared by name.
- Each DMU's peers on the Peers sheet are compared as a set.
- Numbers within 1e-9 (relative above 1). Targets within the rounding bound
  of a sum over the peers in another order (as `tests/io-output.test.ts`).
  In csv files, one unit in the sixth decimal.
- Weights and lambdas of the radial multiplier form are compared by layout
  (their values are judged by the validity checks). For the large envelopment
  runs too, because the categories are in another order than pyDEA's and a
  few LPs then have other optimal duals.
- The Parameters sheet: the run date and time are skipped, and parameters
  are compared as pyDEA's GUI holds them after loading the parameters file
  (from the GUI code: lists rewritten by the check boxes, `both` as CRS and
  VRS, an empty MODEL_TYPE as radial, an invalid DEA_FORM or ORIENTATION as
  the first choice, an invalid tolerance as 0). The reference files come
  from pyDEA's CLI, which writes the values unchanged.
- csv line ends (pyDEA writes `\r\n` on Windows).

## Category order

The page runs with the categories in the parameters' order, which no test
covered before this phase. Now every solved case also runs in that order in
Node (`tests/reference-models.test.ts`, `tests/validity.test.ts`): statuses,
scores, labels, ranks and warnings match pyDEA, and multiplier weights pass
the validity checks. Measured: envelopment and SBM scores differ from the
run in pyDEA's order in the last bits on 6 cases and lambdas on 5, all by
less than 1e-9. On 1,500 DMUs, webDEA in pyDEA's order is bit-identical to
pyDEA (6,000 results); in the parameters' order scores differ by at most
6.3e-11, lambdas by less than 1e-9, and 10 results have other optimal duals.

## Large data

Synthetic data from `tests/large-data.ts` (`scripts/make_large_data.ts`;
three inputs, two outputs, values from tens to millions). Envelopment:
CRS and VRS, input and output orientation (4 models). Multiplier: CRS and
VRS, input orientation (2 models). Page times are wall-clock from Run to the result. pyDEA ran on the
same machine at the same time as some of the browser runs, so the browser
times are a little high; the first 1,500-DMU Chromium run, alone, took 5.2 s.

| Case | pyDEA CLI (calculation time) | Page, Chromium | Page, Firefox | Page, WebKit |
| --- | --- | --- | --- | --- |
| Envelopment, 1,500 DMUs | 27 s | 5.2 to 8.1 s | 9.8 s | 7.9 s |
| Multiplier, 1,500 DMUs | 157 s | 10.2 s | 18.3 s | 11.8 s |
| Envelopment, 3,000 DMUs | 79 s | 19.7 to 30.5 s | 36.5 s | 31.3 s |
| Multiplier, 3,000 DMUs | 620 s | 40.7 s | not run | not run |
| Envelopment, 5,000 DMUs | 179 s | 60.3 s | not run | not run |
| Multiplier, 5,000 DMUs | still running when written | 111.9 s | not run | not run |
| Envelopment, 10,000 DMUs | still running when written | solves in about 4 min (Node: 221 s); saving fails | not run | not run |

Every page run above matched pyDEA's files where pyDEA's were there
(Multiplier 5,000: pyDEA had not finished). The 5,000-DMU xlsx files were
compared through their csv files: read-excel-file can't read a 46 MB file
in Node (a string limit of the test, not of the page).

Responsiveness: the worst delay of a 50 ms timer on the page's main thread
(`e2e/large.spec.ts`).

| Case | During the run | While saving xlsx and csv | Saving xlsx, csv |
| --- | --- | --- | --- |
| Envelopment, 1,500 DMUs | 0.2 to 0.5 s | 0.3 to 0.9 s | 4.2 to 8.8 s, 4.1 to 10.9 s |
| Multiplier, 1,500 DMUs | 0.1 to 0.2 s | 0.1 to 0.4 s | 3.3 to 4.4 s, 2.0 to 5.3 s |
| Envelopment, 3,000 DMUs | 0.6 to 1.3 s | 1.3 to 2.8 s | 11 to 24 s, 11 to 35 s |
| Envelopment, 5,000 DMUs (Chromium) | 2.4 s | not measured | 40 s, 45 s |

The pauses come when the whole solution is copied between the worker and
the page (after the run, and again for each save); the solution is drawn a
page at a time. File sizes for 1,500 DMUs: xlsx 8.5 MB (envelopment),
4.3 MB (multiplier); csv zip 1.0 MB and 0.5 MB.

### Limits

- **PeerCount grows with DMUs times efficient DMUs.** For 10,000 DMUs and 4
  models the sheet has 41 million cells. Building the solution sheets takes
  3.4 GB of JavaScript heap, and writing the xlsx file runs out of memory
  (in Node, and the page's save never finishes). 5,000 DMUs work. pyDEA
  writes the same sheet; whether it manages 10,000 was still running.
- **Pauses on the page** of about a second per 3,000 DMUs when the solution
  is copied, as above.
- Both could be fixed by keeping the solution in the worker (sending the
  page only the rows it shows, and saving from the worker) and storing
  sheets more compactly. Not done in this phase: it is beyond the 1,500 DMUs
  the page must handle.

## The envelopment bug (pyDEA fork issue 13)

On the 1,500-DMU data, the envelopment and multiplier forms disagree on 6
results, in pyDEA and in webDEA alike (webDEA reproduces pyDEA's numbers):

| Model | DMU | Envelopment | Multiplier |
| --- | --- | --- | --- |
| input orientation, CRS | D1484 | 0.9705466433 | 0.9699946870 |
| output orientation, CRS | D1484 | 0.9705466433 | 0.9699946870 |
| input orientation, VRS | D0384 | 1 | 0.9990630329 |
| input orientation, VRS | D1237 | 0.8008215817 | 0.8007516047 |
| input orientation, VRS | D1247 | 0.9505491399 | 0.9505296319 |
| output orientation, VRS | D0883 | 0.8856189777 | 0.8854813228 |

The multiplier's solutions are certified optimal in exact rational
arithmetic: their lambdas are feasible for the envelopment LP at the
multiplier's score, and their weights are feasible for the multiplier LP
with that objective. Each envelopment solution has a tiny negative dual
(about -3e-9) on an input row whose category has values up to 5e6, so the
dual carries up to 1.5% of the normalisation. The validity checks measured
a weight's sign on its own and passed these; they now measure it by the
weight's largest term (`src/core/checks.ts`) and flag exactly these six.
`tests/large.test.ts` lists them (`KNOWN_ISSUE_13`) so that a fix shows up.

## Checks to do by hand

These need a person: pyDEA's desktop GUI and real Safari.

1. In pyDEA's GUI (3fee3af), load `tests/reference/cases/env_abs_example2.txt`
   with `DEA_example2_data.csv`, run, save as xlsx. Load the same two files
   in the page, run, save as xlsx. The Parameters sheets should match (except
   the date and time), including `INPUT_CATEGORIES` written as `I1;I2;I3`,
   `MODEL_TYPE` as `radial` and the multiplier tolerance as `0`, and the
   EfficiencyScores sheets should match.
2. In pyDEA's GUI, load `error_bad_form.txt` (and its data file): it should
   warn "Parameter <DEA_FORM> does not have valid values. It will be set to
   default", and the run should solve, as the page does.
3. In Safari on a Mac, open the live site, load a reference case with its
   data file, run, and save as xlsx and csv. WebKit passes every test, but
   WebKit is not Safari.

## Reproducing

- Windows reference set: run `scripts/make_reference.py` on each case of
  `tests/reference/cases/` with pyDEA's environment into a temporary folder,
  then `python scripts/compare_reference.py tests/reference/pydea <folder>`.
- Large runs: `node scripts/make_large_data.ts <n> <folder>/large<n>.xlsx`,
  a parameters file per case in the folder (DATA_FILE naming the data file),
  `make_reference.py` into `<folder>/pydea/<case>` for pyDEA's files, then
  `E2E_LARGE_DIR=<folder> npx playwright test e2e/large.spec.ts`. Results go
  to `<folder>/browser-<browser>.json`.
