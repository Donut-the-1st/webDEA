# Intentional differences from pyDEA

Reference: pyDEA `3fee3af` (branch `py3.14-update`).

| Area | pyDEA | webDEA | Why | Effect |
| --- | --- | --- | --- | --- |
| Category order in the LP | Input and output categories are kept in Python `set`s, so envelopment rows and multiplier weight columns within a group follow string-hash order (`PYTHONHASHSEED`). | The user's category order. | Hash order can't be reproduced in JavaScript and changes between pyDEA runs. | Scores are the same. For degenerate LPs, weights, duals and lambdas can be a different optimal solution, judged by validity checks. With pyDEA's seed-0 order, webDEA's envelopment results are bit-identical (tests). |
| Multiplier DMU rows | One row per DMU, in `set` order of DMU codes. | One row per DMU, in sorted DMU-code order. | As above. | As above. |
