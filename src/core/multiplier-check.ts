/**
 * Checks of a solved multiplier LP, and the selection of another optimal
 * solution when the solver's is numerically unreliable. A port of pyDEA's
 * pyDEA/core/models/multiplier_solution_check.py; see its module docstring
 * for why this is needed (unbounded optimal faces, badly scaled data).
 */
import type { LpProblem } from '../solver/problem.ts';
import type { HighsOptions, LpStatus } from '../solver/lp.ts';

/** Relative tolerance for objective gap and constraint violations. */
export const FEASIBILITY_TOLERANCE = 1e-5;
/** Maximum ratio between the sum of absolute terms of a row and its value. */
export const MAX_CANCELLATION_RATIO = 1e6;
/** Relative tolerance used when checking signs of dual values. */
export const DUAL_SIGN_TOLERANCE = 1e-6;
/** Relative tolerances of the objective bound in the second stage. */
export const SECOND_STAGE_TOLERANCES = [1e-9, 1e-7, 1e-5] as const;

const STRICT_TOLERANCES = { primal_feasibility_tolerance: 1e-10, dual_feasibility_tolerance: 1e-10 };
/** HiGHS options tried, in this order, when a solution is inconsistent (pyDEA's STRICT_SOLVER_OPTIONS). */
export const STRICT_SOLVER_OPTIONS: readonly HighsOptions[] = [
  STRICT_TOLERANCES,
  { ...STRICT_TOLERANCES, presolve: 'off' },
  { ...STRICT_TOLERANCES, presolve: 'off', simplex_scale_strategy: 0 },
];

const finite = (bound: number) => (Number.isFinite(bound) ? bound : null);

/** Ids of the variables in the objective or any constraint, in id order. */
function usedVariables(lp: LpProblem): number[] {
  const used = new Set<number>(lp.objective.keys());
  for (const c of lp.constraints) for (const id of c.entries.keys()) used.add(id);
  return [...used].sort((a, b) => a - b);
}

/**
 * pyDEA's certified_dual_bound: the objective value of the dual solution,
 * the sum of absolute values of its terms (at least 1) and whether the dual
 * solution is feasible. Reduced costs are recomputed from the duals.
 */
export function certifiedDualBound(lp: LpProblem): { zStar: number; scale: number; ok: boolean } {
  const sign = lp.sense === 'minimize' ? 1 : -1;
  let maxPi = 1;
  for (const c of lp.constraints) if (c.pi !== undefined) maxPi = Math.max(maxPi, Math.abs(c.pi));
  const signTolerance = DUAL_SIGN_TOLERANCE * maxPi;
  let ok = true;
  const terms: number[] = [];
  const columnSums = new Map<number, number>();
  const columnAbsSums = new Map<number, number>();
  for (const c of lp.constraints) {
    const pi = c.pi ?? 0;
    if (c.sense === 'LE' && sign * pi > signTolerance) ok = false;
    if (c.sense === 'GE' && sign * pi < -signTolerance) ok = false;
    terms.push(pi * c.rhs);
    for (const [id, coefficient] of c.entries) {
      columnSums.set(id, (columnSums.get(id) ?? 0) + pi * coefficient);
      columnAbsSums.set(id, (columnAbsSums.get(id) ?? 0) + Math.abs(pi * coefficient));
    }
  }
  const ids = new Set<number>([...columnSums.keys(), ...lp.objective.keys()]);
  for (const id of [...ids].sort((a, b) => a - b)) {
    const v = lp.variables[id]!;
    const cost = lp.objective.get(id) ?? 0;
    const reducedCost = cost - (columnSums.get(id) ?? 0);
    const costTolerance = DUAL_SIGN_TOLERANCE * Math.max(1, Math.abs(cost) + (columnAbsSums.get(id) ?? 0));
    const signedCost = sign * reducedCost;
    const low = finite(v.lowBound);
    const up = finite(v.upBound);
    let bound: number;
    if (low !== null && up !== null) bound = signedCost >= 0 ? low : up;
    else if (low !== null) {
      if (signedCost < -costTolerance) ok = false;
      bound = low;
    } else if (up !== null) {
      if (signedCost > costTolerance) ok = false;
      bound = up;
    } else {
      if (Math.abs(reducedCost) > costTolerance) ok = false;
      bound = 0;
    }
    terms.push(reducedCost * bound);
  }
  const zStar = terms.reduce((a, t) => a + t, 0);
  const scale = Math.max(1, terms.reduce((a, t) => a + Math.abs(t), 0));
  return { zStar, scale, ok };
}

export interface PrimalInfo {
  objective: number | null;
  gap: number;
  violation: number;
  cancellation: number;
}

/**
 * pyDEA's check_primal: feasibility of all rows and bounds, agreement of the
 * objective value with zStar (if given), and no large cancellations.
 */
export function checkPrimal(lp: LpProblem, zStar?: number): { ok: boolean; info: PrimalInfo } {
  const info: PrimalInfo = { objective: null, gap: 0, violation: 0, cancellation: 0 };
  const used = usedVariables(lp);
  if (used.some((id) => lp.variables[id]!.value === undefined)) return { ok: false, info };
  const value = (id: number) => lp.variables[id]!.value!;
  let worstViolation = 0;
  let worstCancellation = 0;
  for (const c of lp.constraints) {
    let activity = 0;
    let absTerms = 0;
    for (const [id, coefficient] of c.entries) {
      activity += coefficient * value(id);
      absTerms += Math.abs(coefficient * value(id));
    }
    const residual = activity - c.rhs;
    const violation = c.sense === 'LE' ? Math.max(0, residual) : c.sense === 'GE' ? Math.max(0, -residual) : Math.abs(residual);
    worstViolation = Math.max(worstViolation, violation / Math.max(1, Math.abs(c.rhs)));
    worstCancellation = Math.max(worstCancellation, absTerms / Math.max(1, Math.abs(activity), Math.abs(c.rhs)));
  }
  // a bound violation is scaled by the variable's largest coefficient
  const columnScales = new Map<number, number>();
  for (const expression of [lp.objective, ...lp.constraints.map((c) => c.entries)]) {
    for (const [id, coefficient] of expression) columnScales.set(id, Math.max(columnScales.get(id) ?? 1, Math.abs(coefficient)));
  }
  for (const id of used) {
    const v = lp.variables[id]!;
    const low = finite(v.lowBound);
    const up = finite(v.upBound);
    const scale = columnScales.get(id) ?? 1;
    if (low !== null && v.value! < low) {
      worstViolation = Math.max(worstViolation, ((low - v.value!) * scale) / Math.max(1, Math.abs(low)));
    }
    if (up !== null && v.value! > up) {
      worstViolation = Math.max(worstViolation, ((v.value! - up) * scale) / Math.max(1, Math.abs(up)));
    }
  }
  let objective = 0;
  let absObjective = 0;
  for (const [id, coefficient] of lp.objective) {
    objective += coefficient * value(id);
    absObjective += Math.abs(coefficient * value(id));
  }
  worstCancellation = Math.max(worstCancellation, absObjective / Math.max(1, Math.abs(objective)));
  info.objective = objective;
  info.violation = worstViolation;
  info.cancellation = worstCancellation;
  let ok = worstViolation <= FEASIBILITY_TOLERANCE && worstCancellation <= MAX_CANCELLATION_RATIO;
  if (zStar !== undefined) {
    info.gap = Math.abs(objective - zStar) / Math.max(1, Math.abs(zStar));
    ok = ok && info.gap <= FEASIBILITY_TOLERANCE;
  }
  return { ok, info };
}

/** pyDEA's is_solution_consistent. */
export function isSolutionConsistent(lp: LpProblem): boolean {
  const { zStar, ok } = certifiedDualBound(lp);
  return ok && checkPrimal(lp, zStar).ok;
}

export interface SavedSolution {
  values: (number | undefined)[];
  pis: (number | undefined)[];
  status: LpStatus | 'notSolved';
}

export function saveSolution(lp: LpProblem): SavedSolution {
  return { values: lp.variables.map((v) => v.value), pis: lp.constraints.map((c) => c.pi), status: lp.status };
}

export function restoreSolution(lp: LpProblem, saved: SavedSolution): void {
  lp.variables.forEach((v, j) => (v.value = saved.values[j]));
  lp.constraints.forEach((c, i) => (c.pi = saved.pis[i]));
  lp.status = saved.status;
}

/**
 * pyDEA's select_bounded_solution: among the optimal solutions of a solved
 * LP, selects one with the smallest sum of scaled absolute variable values,
 * by solving a copy with the objective bounded by zStar (within a tolerance
 * that grows if the copy cannot be solved). The selected values are written
 * into the LP's variables. Returns false, with the values restored, if no
 * tolerance gives a solution that passes checkPrimal.
 */
export function selectBoundedSolution(lp: LpProblem, zStar: number, scale: number, variableScales: ReadonlyMap<number, number>): boolean {
  const variables = usedVariables(lp)
    .map((id) => lp.variables[id]!)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const original = variables.map((v) => v.value);
  for (const relative of SECOND_STAGE_TOLERANCES) {
    const tolerance = relative * scale;
    const second = lp.copy('Multiplier_model_weight_selection');
    try {
      const objective = [...second.objective].map(([id, c]) => [second.variables[id]!, c] as const);
      if (lp.sense === 'minimize') second.addConstraint('stage_two_objective', objective, 'LE', zStar + tolerance);
      else second.addConstraint('stage_two_objective', objective, 'GE', zStar - tolerance);
      second.sense = 'minimize';
      const penaltyTerms: (readonly [ReturnType<LpProblem['variable']>, number])[] = [];
      for (const v of variables) {
        const copy = second.variable(v.name);
        let penalty = variableScales.get(v.id) ?? 1;
        if (penalty <= 0) penalty = 1;
        const low = finite(v.lowBound);
        if (low !== null && low >= 0) penaltyTerms.push([copy, penalty]);
        else {
          const absolute = second.addVariable(`abs_value_${v.name}`, 0, null);
          second.addConstraint(`abs_pos_${v.name}`, [[absolute, 1], [copy, -1]], 'GE', 0);
          second.addConstraint(`abs_neg_${v.name}`, [[absolute, 1], [copy, 1]], 'GE', 0);
          penaltyTerms.push([absolute, penalty]);
        }
      }
      second.setObjective(penaltyTerms);
      if (second.solve() === 'optimal') {
        for (const v of variables) v.value = second.variable(v.name).value;
        if (checkPrimal(lp, zStar).ok) return true;
      }
    } finally {
      second.dispose();
    }
  }
  variables.forEach((v, k) => (v.value = original[k]));
  return false;
}
