# Intentional differences from pyDEA

Reference: pyDEA `3fee3af` (branch `py3.14-update`).

| Area | pyDEA | webDEA | Why | Effect |
| --- | --- | --- | --- | --- |
| Category order in the LP | Input and output categories are kept in Python `set`s, so envelopment rows and multiplier weight columns within a group follow string-hash order (`PYTHONHASHSEED`). | The user's category order. | Hash order can't be reproduced in JavaScript and changes between pyDEA runs. | Scores are the same. For degenerate LPs, weights, duals and lambdas can be a different optimal solution, judged by validity checks. With pyDEA's seed-0 order, webDEA's envelopment results are bit-identical (tests). |
| Multiplier DMU rows | One row per DMU, in `set` order of DMU codes. | One row per DMU, in sorted DMU-code order. | As above. | As above. Multiplier weights and lambdas are judged by `checkMultiplierWeights` (`tests/validity.test.ts`); envelopment and SBM results are bit-identical with pyDEA's seed-0 category order (`tests/reference-models.test.ts`). |
| List parameters | `get_set_of_parameters` returns a Python `set`, so the order of the categories in INPUT_CATEGORIES, ND or weakly disposable lists is lost. | The order of the parameter value, duplicates dropped (first kept). | Same as the category order above. | None beyond the category order. |
| Messages that print a set | "Category <X> is not present in categories: {...}" prints a Python set of categories in hash order. | The same message with the categories in data order. | Hash order can't be reproduced. | Same categories, different order. The tests compare the set items ignoring order. |
| Bad data cells | An empty or text cell stops the command line with an uncaught Python `ValueError`; the text `nan` is read as a number and the run then fails inside PuLP. | A clear message naming the cell. | The user asked for a clear message (project plan). | Same data rejected, different message. Not implemented yet (phase 4). |
| Parameters sheet | The run date (Python `%c`, locale-dependent) and calculation time. | webDEA's own date and time. | They differ on every run; the user agreed they may differ. | Not compared in tests. |
