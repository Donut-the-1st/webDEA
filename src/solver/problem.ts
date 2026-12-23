/**
 * A linear program in the shape pyDEA builds it with PuLP: named variables
 * and constraints, each in creation order, an objective, and edits between
 * solves. pyDEA's models are ported on top of this class, so that webDEA's
 * LPs have the same columns, rows and edit sequence as pyDEA's, which decides
 * which of several optimal solutions HiGHS returns.
 *
 * - Column j is the variable created j-th, row i the constraint created i-th
 *   (PuLP 4's HiGHS interface does the same).
 * - The HiGHS model is built at the first solve, from the problem as it is
 *   then. Later edits of coefficients, right-hand sides, variable bounds and
 *   objective coefficients are passed on, so a resolve starts from the last
 *   basis (see ReusableLp). Adding variables or constraints, or changing the
 *   sense after the first solve, makes the next solve build the model again;
 *   pyDEA's models never do this.
 * - solve() mirrors pyDEA's dea_utils.solve_lp: with options, the LP is
 *   solved once in a model of its own with those options added (PuLP builds
 *   a new model for a solver it did not build the current one with), and the
 *   next default solve builds the model again.
 *
 * After a solve, variables hold their values and constraints their duals
 * (pi, in PuLP's sign convention: for a maximisation problem the sign is
 * flipped, as pyDEA's _DEASolver does), as PuLP keeps them on its objects.
 */
import type { Highs } from './highs.ts';
import { ReusableLp } from './lp.ts';
import type { HighsOptions, LpStatus, RowInput, Sense } from './lp.ts';

export type ConstraintSense = 'LE' | 'GE' | 'EQ';

export interface Variable {
  readonly id: number;
  readonly name: string;
  /** -Infinity for no bound (PuLP's None). */
  lowBound: number;
  /** Infinity for no bound (PuLP's None). */
  upBound: number;
  /** Value of the last optimal solve, undefined otherwise. */
  value: number | undefined;
}

export interface Constraint {
  readonly id: number;
  readonly name: string;
  /** Coefficients by variable id, in insertion order (as PuLP keeps them). */
  readonly entries: Map<number, number>;
  readonly sense: ConstraintSense;
  /** Right-hand side: the row is sum(entries) {<=, >=, =} rhs. */
  rhs: number;
  /** Dual value of the last optimal solve, undefined otherwise. */
  pi: number | undefined;
}

export class LpProblem {
  readonly highs: Highs;
  readonly name: string;
  private _sense: Sense;
  readonly variables: Variable[] = [];
  readonly constraints: Constraint[] = [];
  private readonly constraintsByName = new Map<string, Constraint>();
  private readonly variablesByName = new Map<string, Variable>();
  /** Objective coefficients by variable id, in insertion order. */
  private _objective = new Map<number, number>();
  /** Status of the last solve. */
  status: LpStatus | 'notSolved' = 'notSolved';
  /** The HiGHS model with the default options, kept between solves. */
  private lp: ReusableLp | undefined;

  constructor(highs: Highs, name: string, sense: Sense) {
    this.highs = highs;
    this.name = name;
    this._sense = sense;
  }

  get sense(): Sense {
    return this._sense;
  }

  set sense(sense: Sense) {
    if (sense !== this._sense) this.invalidate();
    this._sense = sense;
  }

  addVariable(name: string, lowBound: number | null, upBound: number | null): Variable {
    if (this.variablesByName.has(name)) throw new Error(`Duplicate variable name: ${name}`);
    const variable: Variable = {
      id: this.variables.length,
      name,
      lowBound: lowBound ?? -Infinity,
      upBound: upBound ?? Infinity,
      value: undefined,
    };
    this.variables.push(variable);
    this.variablesByName.set(name, variable);
    this.invalidate();
    return variable;
  }

  /**
   * PuLP's add_variable_dicts: one variable per key, named
   * `${prefix}_${key}` with the characters PuLP does not allow in names
   * replaced by '_', created in the order of the keys.
   */
  addVariables<K extends string>(prefix: string, keys: readonly K[], lowBound: number | null, upBound: number | null): Map<K, Variable> {
    const result = new Map<K, Variable>();
    for (const key of keys) result.set(key, this.addVariable(pulpName(`${prefix}_${key}`), lowBound, upBound));
    return result;
  }

  variable(name: string): Variable {
    const variable = this.variablesByName.get(name);
    if (!variable) throw new Error(`No variable named ${name}`);
    return variable;
  }

  setBounds(variable: Variable, lowBound: number | null, upBound: number | null): void {
    variable.lowBound = lowBound ?? -Infinity;
    variable.upBound = upBound ?? Infinity;
    this.lp?.setColBounds(variable.id, variable.lowBound, variable.upBound);
  }

  addConstraint(
    name: string,
    entries: Iterable<readonly [Variable, number]>,
    sense: ConstraintSense,
    rhs: number,
  ): Constraint {
    if (this.constraintsByName.has(name)) throw new Error(`Duplicate constraint name: ${name}`);
    const map = new Map<number, number>();
    for (const [variable, value] of entries) map.set(variable.id, (map.get(variable.id) ?? 0) + value);
    const constraint: Constraint = { id: this.constraints.length, name, entries: map, sense, rhs, pi: undefined };
    this.constraints.push(constraint);
    this.constraintsByName.set(name, constraint);
    this.invalidate();
    return constraint;
  }

  constraint(name: string): Constraint {
    const constraint = this.constraintsByName.get(name);
    if (!constraint) throw new Error(`No constraint named ${name}`);
    return constraint;
  }

  hasConstraint(name: string): boolean {
    return this.constraintsByName.has(name);
  }

  /**
   * pyDEA's set_constraint_coefficient (constraint[variable] = value). PuLP
   * removes the entry when the value is 0, so a value set later goes to the
   * end of the row.
   */
  setCoefficient(constraint: Constraint, variable: Variable, value: number): void {
    if (value === 0) constraint.entries.delete(variable.id);
    else constraint.entries.set(variable.id, value);
    this.lp?.setCoefficient(constraint.id, variable.id, value);
  }

  /** pyDEA's add_to_constraint with one term (constraint.addInPlace(value * variable)). */
  addToConstraint(constraint: Constraint, variable: Variable, value: number): void {
    this.setCoefficient(constraint, variable, (constraint.entries.get(variable.id) ?? 0) + value);
  }

  /** pyDEA's remove_from_constraint (del constraint[variable]). */
  removeFromConstraint(constraint: Constraint, variable: Variable): void {
    constraint.entries.delete(variable.id);
    this.lp?.setCoefficient(constraint.id, variable.id, 0);
  }

  /** PuLP's changeRHS. */
  setRhs(constraint: Constraint, rhs: number): void {
    constraint.rhs = rhs;
    if (this.lp) {
      const [lower, upper] = rowBounds(constraint);
      this.lp.setRowBounds(constraint.id, lower, upper);
    }
  }

  get objective(): ReadonlyMap<number, number> {
    return this._objective;
  }

  /**
   * Replaces the whole objective (PuLP's lp.objective = expression). Terms
   * with coefficient 0 are left out, as PuLP 4 drops 0 * x from an
   * expression; a coefficient set later puts the variable at the end of the
   * objective, which decides the order pulp.value(objective) sums in.
   */
  setObjective(terms: Iterable<readonly [Variable, number]>): void {
    this._objective = new Map();
    for (const [variable, value] of terms) {
      if (value === 0) continue;
      this._objective.set(variable.id, (this._objective.get(variable.id) ?? 0) + value);
    }
    this.lp?.replaceObjective(this.costs());
  }

  /**
   * pyDEA's set_objective_coefficient (lp_utils.set_expression_coefficient);
   * like every objective edit in PuLP, it replaces the objective. PuLP 4 sets
   * an expression's coefficient by adding the difference to the old one, so
   * pyDEA sets it to 0 first (exact) and then to the value, which is stored
   * exactly; a variable not yet in the objective goes to its end. A value that
   * is not finite is refused, as pyDEA refuses it.
   */
  setObjectiveCoefficient(variable: Variable, value: number): void {
    if (!Number.isFinite(value)) {
      const text = Number.isNaN(value) ? 'nan' : value > 0 ? 'inf' : '-inf';
      throw new Error(`Cannot set the coefficient of ${variable.name} to ${text}`);
    }
    this._objective.set(variable.id, 0);
    this._objective.set(variable.id, value + 0);
    this.lp?.replaceObjective(this.costs());
  }

  private costs(): number[] {
    const cost = new Array<number>(this.variables.length).fill(0);
    for (const [id, value] of this._objective) cost[id] = value;
    return cost;
  }

  /** lp.objective += value * variable. */
  addToObjective(variable: Variable, value: number): void {
    this._objective.set(variable.id, (this._objective.get(variable.id) ?? 0) + value);
    this.lp?.replaceObjective(this.costs());
  }

  /** pulp.value(lp.objective): the objective at the variables' values, summed in the objective's order. */
  objectiveValue(): number | undefined {
    let total = 0;
    for (const [id, coefficient] of this._objective) {
      const value = this.variables[id]!.value;
      if (value === undefined) return undefined;
      total += coefficient * value;
    }
    return total;
  }

  /**
   * A copy without the solver state, with the variables' values (PuLP's
   * deepcopy). Its variables and constraints are new objects with the same
   * names and ids.
   */
  copy(name = this.name): LpProblem {
    const copy = new LpProblem(this.highs, name, this._sense);
    for (const v of this.variables) copy.addVariable(v.name, v.lowBound, v.upBound).value = v.value;
    for (const c of this.constraints) {
      const constraint = copy.addConstraint(
        c.name,
        [...c.entries].map(([id, value]) => [copy.variables[id]!, value] as const),
        c.sense,
        c.rhs,
      );
      constraint.pi = c.pi;
    }
    copy._objective = new Map(this._objective);
    copy.status = this.status;
    return copy;
  }

  /** Replaces a constraint's sense (only before the first solve). */
  setSense(constraint: Constraint, sense: ConstraintSense): void {
    (constraint as { sense: ConstraintSense }).sense = sense;
    this.invalidate();
  }

  /**
   * Solves the LP, like pyDEA's dea_utils.solve_lp(lp, options, reuse).
   * With reuse, the HiGHS model of the last default solve is updated and
   * solved from its last basis; otherwise it is built again. With options,
   * the LP is solved in a model of its own (see the class comment).
   */
  solve(options?: HighsOptions, reuse = false): LpStatus {
    const extra = options && Object.keys(options).length ? options : undefined;
    let solution;
    if (extra) {
      this.disposeModel();
      const lp = new ReusableLp(this.highs, this.toInput(), extra);
      try {
        solution = lp.solve();
      } finally {
        lp.dispose();
      }
    } else {
      if (!reuse) this.disposeModel();
      this.lp ??= new ReusableLp(this.highs, this.toInput());
      solution = this.lp.solve();
    }
    this.status = solution.status;
    const optimal = solution.status === 'optimal';
    this.variables.forEach((v, j) => (v.value = optimal ? solution.colValue[j]! : undefined));
    this.constraints.forEach((c, i) => (c.pi = optimal ? solution.rowDual[i]! : undefined));
    return solution.status;
  }

  /** Diagnostic counts of the kept HiGHS model, if any. */
  get counts(): ReusableLp['counts'] | undefined {
    return this.lp?.counts;
  }

  dispose(): void {
    this.disposeModel();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  private invalidate(): void {
    this.disposeModel();
  }

  private disposeModel(): void {
    const lp = this.lp;
    this.lp = undefined;
    lp?.dispose();
  }

  private toInput() {
    const cost = this.costs();
    const rows: RowInput[] = this.constraints.map((c) => {
      const [lower, upper] = rowBounds(c);
      return { lower, upper, cols: [...c.entries.keys()], values: [...c.entries.values()] };
    });
    return {
      sense: this._sense,
      cost,
      colLower: this.variables.map((v) => v.lowBound),
      colUpper: this.variables.map((v) => v.upBound),
      rows,
    };
  }
}

function rowBounds(c: Constraint): [number, number] {
  return c.sense === 'LE' ? [-Infinity, c.rhs] : c.sense === 'GE' ? [c.rhs, Infinity] : [c.rhs, c.rhs];
}

/** Characters that PuLP replaces by '_' in variable names (pyDEA's _ILLEGAL_NAME_CHARS). */
const ILLEGAL_NAME_CHARS = /[-+[\] >/]/g;

/** A variable name as PuLP makes it. */
export function pulpName(name: string): string {
  return name.replace(ILLEGAL_NAME_CHARS, '_');
}
