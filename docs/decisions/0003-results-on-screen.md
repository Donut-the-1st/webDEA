# 0003: Results on screen come from the saved sheets

Status: proposed, in review.

## Context

The worker returns pyDEA's sheets, with the models stacked. The saved files are made from them, and so was the Solution tab. The page now shows scores side by side and other results one model at a time.

## Decision

Each sheet also records, for each model, its orientation, returns to scale and phase, and its first, heading and last rows. The page uses this to pick out a model's rows or to line up the scores. The file writers ignore it.

## Why

The screen and the files can't show different numbers, because there is one copy. Large runs need almost no extra memory. File tests against pyDEA aren't affected.

## Not chosen

Separate results for the screen, built from `RunOutcome`. They would allow anything the solver knows, but the same results would be written in two places, and stored about twice.

## Limits

The page can only show what pyDEA's sheets contain.

## When to change it

- The page needs something the sheets don't hold, such as charts of other values or reasons for each DMU.
- The tidy format (N9) is built. It needs results by DMU and model anyway, and the screen could then use the same tables.
- pyDEA's sheet layout changes often, or its files are no longer needed.

## How to change it

1. Build the new tables in `src/io/`, beside `solution-sheets.ts`, from `RunOutcome`.
2. Send them with the sheets in the `run` answer (`src/worker/protocol.ts`).
3. Change only the one module that turns sheets into screen tables. The rest of the Solution tab must use that module's tables and never read the sheets itself, so that this stays a small change.
4. Keep the test that compares the screen with the saved sheets for every reference case. It is what stops the two copies drifting apart.
5. Measure memory with 5,000 DMUs: results would be held about twice.
