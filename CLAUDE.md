# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

webDEA is a browser version of pyDEA, a tool for data envelopment analysis (DEA). It is written in TypeScript, solves its LPs with highs-js (the HiGHS solver compiled to WebAssembly, npm package `highs`) and is hosted as a static site on GitHub Pages. There is no server. The user's data is read, solved and written entirely in the browser, and must never be sent anywhere. Don't add analytics, telemetry or third-party requests at runtime.

The UI may differ from pyDEA's. The functionality must match it (see "Parity").

## Status

Phase 1 (checking highs-js and setting up the toolchain) is in progress or not yet started. Its decision record will be `docs/decisions/0001-highs-js-and-toolchain.md`. Until it is approved, treat the architecture and commands below as the intended design, not as a description of existing code. Update this file when a decision changes them.

Planned phases, each done in its own worktree and session:
1. Check highs-js and set up the toolchain (Vite, Vitest, Web Worker, GitHub Pages deploy).
2. Parity checklist and reference test set generated from pyDEA.
3. Core models: envelopment and multiplier, one option family at a time, each passing the reference tests before the next.
4. I/O: xlsx/csv input, output files, parameters file.
5. UI and Web Worker integration, with manual browser checks.
6. Hardening: end-to-end comparison of the deployed site with desktop pyDEA.

## Reference implementation: pyDEA

pyDEA lives at `C:\Users\mack\PycharmProjects\pyDEA`. Reference commit: `3fee3af` (branch `py3.14-update`). Change this line only when the user moves the reference.

- It is **read-only**. Never modify, commit to, or run anything that writes inside that folder. Write its outputs (e.g. the reference test set) into this repo or a temp directory.
- Read its `CLAUDE.md` before working on models or the solver path. It documents the architecture (run pipeline, decorator order, SBM, peel the onion, returns-to-scale labels) and the numerical pitfalls this project inherits.
- pyDEA is the source of truth for behaviour. Any intentional difference must be recorded in `docs/differences.md` with the reason.
- pyDEA uses its project `.venv` Python. Run its CLI with `PYTHONHASHSEED` set, e.g. `python -m pyDEA.main params.txt xlsx <output_dir>`.

## Commands

To be filled in by phase 1. Expected:

```
npm ci              # install exact locked versions
npm run dev         # Vite dev server
npm run build       # production build for GitHub Pages
npm test            # Vitest (core library, in Node)
npm run typecheck   # tsc --noEmit
```

## Architecture (intended)

- `src/core/`: DEA models, parameters, validation and solutions. Pure TypeScript with **no DOM or browser APIs**, so it runs and is tested in Node.
- `src/solver/`: the only code that talks to highs-js (see "Solver").
- `src/io/`: xlsx/csv reading and writing, and the pyDEA parameters text format.
- `src/worker/`: the Web Worker that runs the core. It reports progress and supports cancel.
- `src/ui/`: the page. It talks to the worker by messages only and never calls the core or solver directly.
- `tests/`: Vitest tests. `tests/reference/` holds the reference test set generated from pyDEA.

Keep the core free of UI concerns. Long-running work must never run on the main thread.

## Solver

- **Every solve goes through one wrapper in `src/solver/`** (the equivalent of pyDEA's `dea_utils.solve_lp()`). Nothing else imports `highs`.
- Pin `highs` to an exact version. A solver update can change which of several optimal solutions (weights, lambdas, duals) is returned. Change the pin only after rerunning the reference comparison.
- The wrapper is responsible for:
  - converting maximisation to minimisation so dual signs are consistent (as pyDEA's `_DEASolver` does)
  - mapping HiGHS statuses to the project's status codes, including infeasible-or-unbounded and unknown
  - fixed options: dual simplex and a fixed random seed, so results are repeatable
  - retrying with stricter options (feasibility tolerances, presolve off, scaling off) or primal simplex when a result fails the consistency checks, as pyDEA does
  - building the model text with full number precision and valid, unique variable and constraint names
- Multiplier LPs can have unbounded optimal faces, and badly scaled data can produce slightly infeasible "optimal" points. Port pyDEA's multiplier solution check (`check_primal`, `certified_dual_bound`, `select_bounded_solution`) rather than trusting raw solver output.
- Solve DMUs in sorted order and create variables in name order, as pyDEA does, so results are repeatable.

## Parity

"Same functions as pyDEA" means at least:
- Every parameter in pyDEA's `VALID_PARAM_NAMES`: `DATA_FILE`, `INPUT_CATEGORIES`, `OUTPUT_CATEGORIES`, `DEA_FORM`, `MODEL_TYPE` (radial/SBM), `ORIENTATION`, `RETURN_TO_SCALE` (CRS/VRS/NIRS/NDRS, and the old value `both`), `NON_DISCRETIONARY_CATEGORIES`, `WEAKLY_DISPOSAL_CATEGORIES`, `ABS_WEIGHT_RESTRICTIONS`, `VIRTUAL_WEIGHT_RESTRICTIONS`, `PRICE_RATIO_RESTRICTIONS`, `MAXIMIZE_SLACKS`, `PEEL_THE_ONION`, `CATEGORICAL_CATEGORY`, `USE_SUPER_EFFICIENCY`, `MULTIPLIER_MODEL_TOLERANCE`, `OUTPUT_FILE`.
- The same validation and the same rules about which option combinations are allowed (e.g. pyDEA's `check_sbm_options`), with equivalent error messages.
- Reading and writing pyDEA's parameters text file, so files move between the two programs.
- xlsx and csv input, and every output sheet: efficiency, peers, peer count, targets/slacks, weights, onion rank, returns-to-scale labels, parameters.

The parity checklist (phase 2) lives in `docs/parity.md`. Keep it current as features land.

## Numerical results

- Efficiency scores must match the reference test set to a tolerance. A score difference is a bug until shown otherwise.
- Weights, lambdas and duals can legitimately differ where the LP has several optimal solutions. Judge them by validity checks (feasibility, objective value, complementary slackness, normalisation), not by exact match. Never loosen a tolerance to make a mismatch pass.
- When the reference set is regenerated, record the pyDEA commit and `PYTHONHASHSEED` used next to it.

## Browser and deployment

- The site must work under the GitHub Pages base path (`/<repo>/`), including loading the `.wasm` file from the worker.
- Large runs must stay responsive: progress updates from the worker, and a working Cancel button.
- Supported browsers: current Chrome, Edge, Firefox and Safari, unless the decision record says otherwise.

## Licensing

pyDEA is MIT licensed (© 2016 Andrea Raith, Fariza Fauzi, Olga Perederieieva). This project is derived from it, so keep that copyright notice in `LICENSE` next to the project's own. Keep the licence texts of bundled dependencies (HiGHS, highs-js, any xlsx library) in `licenses/` and update them when pinned versions change.

## Working rules

### Git and GitHub
- Do each piece of work in its own git worktree, on a branch with a descriptive name based on the work (e.g. `check-highs-js`), never a random or generated name. (The repo has not been initialised yet. The first session may run `git init` in this folder.)
- Never push, force-push, or rewrite published history unless asked.
- Make one commit per logical change, so each can be reviewed and reverted on its own. Commit only after the relevant tests pass. If something is left failing or unverified, say so in the commit message.
- When you're done, list the commits you made (hash and subject) so the user can review them before pushing.
- Don't post anything to GitHub (comments, reviews, issues, PRs) and don't change repo settings, Pages configuration or Actions secrets. Tell the user what to set up instead.

### Approach
- For bugs, find the root cause with evidence before fixing: reproduce the problem, measure it, recompute values. Don't settle on the first plausible hypothesis.
- Use subagents for broad read-only work, such as mapping pyDEA's code, searching, reviewing by area, or researching libraries. Verify their findings yourself before relying on them. Make the edits in the main session, especially when several items touch the same files.
- Keep to the agreed scope. List other bugs or improvements you notice as optional extras, and don't fold them in silently.
- Plans should name the files to change, the risks, and how each change will be verified. Don't include time estimates.

### Testing and verification
- Record a baseline of the test suite before editing. Compare against it afterwards, and report the results honestly, including failures.
- A failing test is a finding. Don't delete, skip or weaken tests, and don't loosen tolerances, to make it pass. Propose a fix or a changed expectation with the reasoning, and get the user's approval for the changed expectation.
- Label claims you didn't check against code or a run as UNVERIFIED.
- UI behaviour (progress, cancel, file pickers, downloads) and the deployed site only show up in a real browser. When a change could affect them, check them in the browser if you can, and give the user steps to check them by hand.

### Environment
- Use TypeScript strict mode. Pin exact dependency versions and commit the lockfile. Install with `npm ci`.
- Don't install global npm packages or change pyDEA's `.venv` without asking.
