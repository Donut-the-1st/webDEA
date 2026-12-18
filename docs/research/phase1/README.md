# Phase 1 research scripts

The evidence for docs/decisions/0001-highs-js-and-toolchain.md.

- `capture.py`: runs a pyDEA CLI job in-process and records every highspy call PuLP makes, with full-precision arguments and every solution. Run it from a pyDEA checkout with pyDEA's environment:
  `PYTHONHASHSEED=0 PYTHONPATH=. python capture.py cases/env_page181.txt out.json csv outdir`
  (replace `<pyDEA>` and `<webDEA>` in `cases/*.txt` with real paths first).
- `replay.mjs`: makes the same calls in highs-js and compares statuses, bases, primal and dual values: `node replay.mjs out.json hot`. `replay_results.jsonl` holds the results for all cases.
- `probe.mjs`, `probe2.mjs`: options, statuses, dual signs, LP-text precision and names, recovery after an abort.
- `memtest.mjs`: memory and time over many solves.
- `io-read.mjs`, `io-roundtrip.mjs`: spreadsheet and csv library checks (need the libraries installed: `@e965/xlsx`, `exceljs`, `read-excel-file`, `write-excel-file`, `papaparse`).
- `issue2.csv`: the small data set of Donut-the-1st/pyDEA issue #2.
