/**
 * The treatment of missing inputs coded by dummy values, a port of pyDEA's
 * models/missing_inputs.py.
 *
 * The LP of a DMU k leaves out every input that DMU k has no value for, and
 * compares DMU k only with DMUs that have every input it has. MissingInputs
 * builds this into the LP of each DMU k:
 *
 * - a DMU that has no value for an input that DMU k has cannot be a peer of
 *   DMU k (in the envelopment form its lambda is fixed at 0, in the
 *   multiplier form its row is relaxed);
 * - the row of an input that DMU k has no value for is empty. In the
 *   multiplier form the column of its weight is empty, and the weight is
 *   fixed at 0, also if weights have a lower bound above 0. DMU k's own value
 *   is 0 there (see ModelValues.ownValue in scaling.ts).
 *
 * Kuosmanen ("Data envelopment analysis with missing data", JORS 60, 2009)
 * codes a missing input by a "sufficiently large" number M instead. When only
 * one DMU has no value for an input, that gives the same score if M is large
 * enough and weights have no lower bound above 0. When two DMUs have no value
 * for the same input, both have M in its row, so the input still counts when
 * one of them is scored, and the score depends on the other. That is why the
 * scores differ from the article's Table 2 (Example 2): DMU E gets 0.25 here,
 * not 0.44.
 *
 * The dummy value never counts, so it is only a placeholder of a sensible
 * size. With no missing inputs nothing is changed, so the LPs of complete
 * data get no further edits. Create a new instance with each new LP.
 */
import type { Constraint, LpProblem, Variable } from '../solver/problem.ts';
import type { DeaContext } from './models.ts';

/** A coefficient that holds a value of a category. */
interface Entry {
  row: Constraint;
  variable: Variable;
}

export class MissingInputs {
  /** The DMUs with no value for each input that has missing values. */
  private readonly byCategory = new Map<string, Set<number>>();
  /** The DMUs with at least one missing input. */
  private readonly dmus = new Set<number>();
  /** Coefficients of a category, while they are 0. */
  private readonly saved = new Map<string, (Entry & { value: number })[]>();
  /** Bounds of the weight of each category with missing values, as they are when the LP is finished. */
  private readonly weightBounds = new Map<string, { low: number; up: number }>();
  private readonly problem: LpProblem;

  constructor(ctx: DeaContext, inputs: readonly string[], problem: LpProblem) {
    this.problem = problem;
    for (const [dmu, category] of ctx.data.missing ?? []) {
      if (!inputs.includes(category)) continue;
      const dmus = this.byCategory.get(category);
      if (dmus) dmus.add(dmu);
      else this.byCategory.set(category, new Set([dmu]));
      this.dmus.add(dmu);
    }
  }

  /** The DMUs that cannot be peers of the given DMU: those with no value for an input that it has. */
  private excluded(dmu: number): Set<number> {
    const excluded = new Set<number>();
    for (const missing of this.byCategory.values()) {
      if (!missing.has(dmu)) for (const d of missing) excluded.add(d);
    }
    return excluded;
  }

  /** Sets the coefficients of the category to 0 if the DMU has no value for it, and back to their values otherwise. */
  private updateCoefficients(dmu: number, category: string, entries: () => Entry[]): void {
    const saved = this.saved.get(category);
    if (this.byCategory.get(category)!.has(dmu) === (saved !== undefined)) return;
    if (saved) {
      for (const { row, variable, value } of saved) this.problem.setCoefficient(row, variable, value);
      this.saved.delete(category);
      return;
    }
    const coefficients = entries().map((e) => ({ ...e, value: e.row.entries.get(e.variable.id) ?? 0 }));
    for (const { row, variable } of coefficients) this.problem.setCoefficient(row, variable, 0);
    this.saved.set(category, coefficients);
  }

  /**
   * Fixes the weight of the category at 0 if the DMU has no value for it, and
   * gives it back its bounds otherwise. Both bounds are set for every DMU,
   * whether they change or not, as in pyDEA.
   */
  private updateWeightBounds(dmu: number, category: string, variable: Variable): void {
    let bounds = this.weightBounds.get(category);
    // the first update comes when the LP is finished
    if (!bounds) this.weightBounds.set(category, (bounds = { low: variable.lowBound, up: variable.upBound }));
    if (this.byCategory.get(category)!.has(dmu)) this.problem.setBounds(variable, 0, 0);
    else this.problem.setBounds(variable, bounds.low, bounds.up);
  }

  /** Changes an envelopment or SBM LP for the given DMU. */
  updateEnvelopment(dmu: number, lambdas: ReadonlyMap<number, Variable>, rowOf: ReadonlyMap<string, Constraint>): void {
    if (!this.byCategory.size) return;
    const excluded = this.excluded(dmu);
    for (const d of this.dmus) {
      const variable = lambdas.get(d);
      if (variable) this.problem.setBounds(variable, variable.lowBound, excluded.has(d) ? 0 : null);
    }
    for (const category of this.byCategory.keys()) {
      const row = rowOf.get(category)!;
      this.updateCoefficients(dmu, category, () => [...lambdas.values()].map((variable) => ({ row, variable })));
    }
  }

  /**
   * Adds to the row (output sum - input sum <= 0) of each DMU with a missing
   * input a variable that relaxes it, fixed at 0 until updateMultiplier frees
   * it. The rows are in the order of their names, as in pyDEA.
   */
  addRelaxationVariables(codes: readonly string[], dmuRows: ReadonlyMap<number, Constraint>): Map<number, Variable> {
    const variables = new Map<number, Variable>();
    for (const [dmu, row] of [...dmuRows].sort(([, a], [, b]) => (a.name < b.name ? -1 : 1))) {
      if (!this.dmus.has(dmu)) continue;
      const variable = this.problem.addVariable(`Missing_input_relaxation_${codes[dmu]}`, 0, 0);
      this.problem.addToConstraint(row, variable, -1);
      variables.set(dmu, variable);
    }
    return variables;
  }

  /** Changes a multiplier LP for the given DMU. */
  updateMultiplier(
    dmu: number,
    inputWeights: ReadonlyMap<string, Variable>,
    dmuRows: ReadonlyMap<number, Constraint>,
    relaxation: ReadonlyMap<number, Variable>,
  ): void {
    if (!this.byCategory.size) return;
    const excluded = this.excluded(dmu);
    for (const [d, variable] of relaxation) this.problem.setBounds(variable, 0, excluded.has(d) ? null : 0);
    for (const category of this.byCategory.keys()) {
      const variable = inputWeights.get(category)!;
      this.updateWeightBounds(dmu, category, variable);
      this.updateCoefficients(dmu, category, () => [...dmuRows.values()].map((row) => ({ row, variable })));
    }
  }
}
