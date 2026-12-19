# Reference set

pyDEA's results for webDEA's tests. Reference: pyDEA `3fee3af` (branch
`py3.14-update`), `PYTHONHASHSEED=0`, Linux, Python 3.12, PuLP 4.3.1,
highspy 1.16.1, openpyxl 3.1.5.

Cross-checked on Windows (Python 3.14.7, same pyDEA commit and package
versions) on 2026-12-19: all 75 cases gave the same results, and all
123,812 numbers were bit-identical. The csv files matched apart from the
run date and calculation time. The only difference was the underline
markers in the two crash tracebacks (`error_empty_cell`, `error_text_cell`),
which differ between Python versions and are not compared.

- `cases/<case>.txt`: one pyDEA parameter file per case. `DATA_FILE` is
  either `<pyDEA>/tests/...` (data from pyDEA's own tests) or a path relative
  to the case file (`data/`).
- `data/`: small data files for cases pyDEA's test data doesn't cover.
- `pydea/<case>/reference.json`: every solution at full precision, with the
  parameters as parsed from the case file, the two the run replaced
  (`overrides`: DATA_FILE becomes the bare file name, and OUTPUT_FILE
  `result.xlsx` then `result.csv`, so the files written don't depend on
  paths), the data, pyDEA's category order, peel-the-onion ranks,
  returns-to-scale classification, numerical warnings, the error pyDEA
  reported (`errors`) and any Python exception that escaped its CLI
  (`crash`).
- `pydea/<case>/result.xlsx` and `pydea/<case>/result/`: the xlsx file and
  the folder of csv files pyDEA's CLI writes. The run date and calculation
  time on the Parameters sheet differ on every run.
- DMU names and categories keep pyDEA's type (int, float or string). As
  object keys (lambdas, duals) they are spelled the way JavaScript's
  `String()` spells the value, so a float name `1.0` is the key `"1"`.
- `*.json` in this folder: the phase 1 fixtures, written by
  `scripts/make_fixtures.py` in the older format.

Case names start with the form or measure (`env`, `multi`, `sbm`) or with
`error`, then the options, then the data set. `docs/parity.md` lists which
cases cover each behaviour.

To regenerate one case, with pyDEA's environment, from this repository:

```
PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=<pyDEA> \
    python scripts/make_reference.py <pyDEA> tests/reference/cases/<case>.txt tests/reference/pydea/<case>
```

The script runs in a temporary directory, so nothing is written inside the
pyDEA folder (`PYTHONDONTWRITEBYTECODE=1` stops Python writing `__pycache__`
there).
