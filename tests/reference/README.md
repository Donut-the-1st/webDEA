# Reference set

pyDEA's results for webDEA's tests. Generated from pyDEA `f4657dd`
(`b3d7870` with names written as typed, text files read and written as UTF-8,
missing or repeated DMU names reported with their rows, a run stopped by
a chosen category that can't be used, a price ratio that leaves no valid
score reported as such, a bound of 0 used, the stricter of repeated
bounds used, a run stopped by a weight restriction that can't be
used, two phase refused with absolute or virtual weight restrictions,
a run stopped by a categorical variable that is also an input or output,
every bound on a price ratio with a weakly disposable denominator used,
a missing input left out of the model of the DMU that lacks it, the DMUs
with dummy values marked on the EfficiencyScores sheet, each input and
output scaled before solving, each DMU scaled by itself when sizes differ
greatly, price ratio bounds kept between very different units, a DMU with a
gap left out if its only other discretionary inputs or outputs are 0, each
peer count written under its DMU, and every peer listed on the PeerCount
sheet, also one that is not efficient,
not yet in `master`), `PYTHONHASHSEED=0`, Windows, Python 3.14.7,
PuLP 4.3.1, highspy 1.16.1, openpyxl 3.1.5. pyDEA writes `\r\n` line ends
on Windows; the csv and json files here have them changed to `\n`, as webDEA
writes. The csv files start with the UTF-8 byte order mark.

- `cases/<case>.txt`: one pyDEA parameter file per case. `DATA_FILE` is
  either `<pyDEA>/tests/...` (data from pyDEA's own tests) or a path relative
  to the case file (`data/`).
- `data/`: small data files for cases pyDEA's test data doesn't cover, and
  `data/pydea-tests/`, a copy of the pyDEA test data files the cases use
  (from pyDEA 3fee3af, unchanged in b3d7870, MIT licence), so webDEA's tests can read them
  without pyDEA (`tests/io-reference.ts` maps `<pyDEA>/tests/` there).
- `pydea/<case>/reference.json`: every solution at full precision, with the
  parameters as parsed from the case file, the two the run replaced
  (`overrides`: DATA_FILE becomes the bare file name, and OUTPUT_FILE
  `result.xlsx` then `result.csv`, so the files written don't depend on
  paths), the data, pyDEA's category order, peel-the-onion ranks,
  returns-to-scale classification, numerical warnings, the error pyDEA
  reported (`errors`), the warnings it showed before going on (`warnings`,
  DMUs left out because of missing values, also listed in `leftOutDmus`)
  the missing values a "dummy values" run coded (`missingValues`, only when
  there are any) and any Python exception that escaped its CLI (`crash`). This is format 3;
  format 2 had no `warnings` or `leftOutDmus`.
- `pydea/<case>/result.xlsx` and `pydea/<case>/result/`: the xlsx file and
  the folder of csv files pyDEA's CLI writes. The run date and calculation
  time on the Parameters sheet differ on every run.
- DMU names and categories keep pyDEA's type (int, float or string). As
  object keys (lambdas, duals) they are spelled the way JavaScript's
  `String()` spells the value, so a float name `1.0` is the key `"1"`.
- `*.json` in this folder: the phase 1 fixtures, written by
  `scripts/make_fixtures.py` in the older format, from pyDEA `d043db9`. `f4657dd` doesn't
  change their results.

Case names start with the form or measure (`env`, `multi`, `sbm`) or with
`error`, then the options, then the data set. One case without `error` in
its name stops with a message too: `env_virtual_negative_two_phase_free`.
The `*_missing_*` cases have data with empty cells (`data/missing*`) and cover both values of
MISSING_VALUES. `docs/parity.md` lists which cases cover each behaviour.

To regenerate one case, with pyDEA's environment, from this repository:

```
PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=<pyDEA> \
    python scripts/make_reference.py <pyDEA> tests/reference/cases/<case>.txt tests/reference/pydea/<case>
```

The script runs in a temporary directory, so nothing is written inside the
pyDEA folder (`PYTHONDONTWRITEBYTECODE=1` stops Python writing `__pycache__`
there).
