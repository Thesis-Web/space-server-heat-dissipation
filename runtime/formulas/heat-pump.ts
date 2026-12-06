/**
 * heat-pump.ts
 * Heat-lift (heat pump) governing equations and Carnot bound enforcement.
 * Governing equations: §12.7, §12.8, §12.9.
 * Validation rules: §29.2, §46 (COP > Carnot prohibited).
 * Emission accounting: §29.3 (radiator requirement includes heat-lift work). HOLE-HL-001.
 */

import { HEAT_LIFT_WORK_MISMATCH_TOLERANCE_FRACTION } from '../constants/constants';

export interface CarnotHeatPumpInput {
  /** Cold-side source temperature (K). */
  t_cold_k: number;
  /** Hot-side delivery temperature (K). Must be > t_cold_k. */
  t_hot_k: number;
}

export interface CarnotHeatPumpResult {
  /** COP_heating_carnot = T_hot / (T_hot - T_cold). §12.8 */
  cop_heating_carnot: number;
  t_cold_k: number;
  t_hot_k: number;
}

export interface HeatLiftInput {
  /** Cold-side heat removal rate (W). Q_dot_cold. */
  q_dot_cold_w: number;
  /** Actual heating COP declared by scenario. Must not exceed Carnot bound. */
  cop_heating_actual: number;
  /** Cold-side temperature (K) for Carnot bound check. */
  t_cold_source_k: number;
  /** Hot-side delivery temperature (K) for Carnot bound check. */
  t_hot_delivery_k: number;
}

export interface HeatLiftResult {
  /** Work input rate (W). W_dot_input = Q_dot_cold / (COP - 1). §12.9 */
  w_dot_input_w: number;
  /** Hot-side heat delivery rate (W). Q_dot_hot = Q_dot_cold + W_dot_input. §12.9 */
  q_dot_hot_w: number;
  /** Carnot bound for reference. */
  cop_heating_carnot: number;
  /** Whether declared COP obeys Carnot bound. */
  carnot_compliant: boolean;
  cop_heating_actual: number;
  q_dot_cold_w: number;
  t_cold_source_k: number;
  t_hot_delivery_k: number;
}

/**
 * COP_heating_carnot = T_hot / (T_hot - T_cold)  §12.8
 */
export function computeCarnotHeatPumpBound(input: CarnotHeatPumpInput): CarnotHeatPumpResult {
  if (input.t_hot_k <= input.t_cold_k) {
    throw new RangeError(
      `t_hot_k (${input.t_hot_k} K) must be > t_cold_k (${input.t_cold_k} K)`
    );
  }
  if (input.t_cold_k <= 0) {
    throw new RangeError(`t_cold_k must be > 0 K. Got ${input.t_cold_k}`);
  }

  const cop = input.t_hot_k / (input.t_hot_k - input.t_cold_k);
  return {
    cop_heating_carnot: cop,
    t_cold_k: input.t_cold_k,
    t_hot_k: input.t_hot_k,
  };
}

/**
 * Heat-lift energy balance. §12.9
 * Q_dot_hot = Q_dot_cold + W_dot_input
 * W_dot_input = Q_dot_cold / (COP_actual - 1)
 *
 * Enforces §29.2 and §46 prohibition: COP_actual must not exceed Carnot bound.
 * Throws RangeError if Carnot violation detected (per §46).
 */
export function computeHeatLift(input: HeatLiftInput): HeatLiftResult {
  if (input.q_dot_cold_w < 0) {
    throw new RangeError(`q_dot_cold_w must be >= 0. Got ${input.q_dot_cold_w}`);
  }
  if (input.cop_heating_actual <= 1) {
    throw new RangeError(
      `cop_heating_actual must be > 1 for net heat delivery. Got ${input.cop_heating_actual}`
    );
  }
  if (input.t_hot_delivery_k <= input.t_cold_source_k) {
    throw new RangeError(
      `t_hot_delivery_k (${input.t_hot_delivery_k} K) must be > t_cold_source_k (${input.t_cold_source_k} K)`
    );
  }

  const carnot = computeCarnotHeatPumpBound({
    t_cold_k: input.t_cold_source_k,
    t_hot_k: input.t_hot_delivery_k,
  });

  // §46 prohibition — runtime must reject COP > Carnot
  if (input.cop_heating_actual > carnot.cop_heating_carnot) {
    throw new RangeError(
      `PROHIBITED (§46): cop_heating_actual (${input.cop_heating_actual.toFixed(4)}) ` +
      `exceeds Carnot bound (${carnot.cop_heating_carnot.toFixed(4)}) ` +
      `for T_cold=${input.t_cold_source_k} K, T_hot=${input.t_hot_delivery_k} K`
    );
  }

  const w_dot_input_w = input.q_dot_cold_w / (input.cop_heating_actual - 1);
  const q_dot_hot_w = input.q_dot_cold_w + w_dot_input_w;

  return {
    w_dot_input_w,
    q_dot_hot_w,
    cop_heating_carnot: carnot.cop_heating_carnot,
    carnot_compliant: true,
    cop_heating_actual: input.cop_heating_actual,
    q_dot_cold_w: input.q_dot_cold_w,
    t_cold_source_k: input.t_cold_source_k,
    t_hot_delivery_k: input.t_hot_delivery_k,
  };
}


// =============================================================================
// §29.3 Emission accounting — HOLE-HL-001
// Governing law: engineering-spec-v0.1.0 §12.9, §29.1–§29.3, §46.
//
// §12.9: "the hot side is what the radiator must ultimately see if the lifted
//         heat remains on-node"
// §29.3: "If lifted heat remains on-node, the radiator rejection requirement
//         must increase to include the added work input."
//
// This function is the single runtime authority for booking heat-lift work into
// the radiator rejection requirement. It never throws on operator input: every
// rejected declaration is returned as a structured blocking issue so the runner
// can refuse export (§46) instead of failing the request.
// =============================================================================

export type HeatLiftQColdBasis = 'declared' | 'defaulted_full_reject_load';

export interface HeatLiftBranchDeclaration {
  branch_id: string;
  /** COP_heating_actual declared by the operator (branch efficiency_or_cop). */
  cop_heating_actual: number;
  /** Cold-side source temperature (K). §29.1 T_cold_source_k. */
  t_cold_source_k: number;
  /** Hot-side delivery temperature (K). §29.1 T_hot_delivery_k. */
  t_hot_delivery_k: number;
  /**
   * Cold-side heat removal rate (W). §29.1 Q_dot_cold_w, carried on the
   * conversion-branch schema as q_dot_input_w. null / undefined / <= 0 means
   * "not declared".
   */
  q_dot_cold_declared_w?: number | null;
  /** Operator-declared work input (W). Cross-check only; §12.9 result is authoritative. */
  work_input_declared_w: number;
}

export interface HeatLiftAccountingIssue {
  severity: 'blocking' | 'warning';
  code: string;
  message: string;
  field?: string;
}

export interface HeatLiftBranchAccounting {
  branch_id: string;
  q_dot_cold_w: number;
  q_dot_cold_basis: HeatLiftQColdBasis;
  cop_heating_actual: number;
  cop_heating_carnot: number;
  /** W_dot_input = Q_dot_cold / (COP_heating_actual - 1). §12.9 */
  w_dot_input_w: number;
  /** Q_dot_hot = Q_dot_cold + W_dot_input. §12.9 */
  q_dot_hot_w: number;
  t_cold_source_k: number;
  t_hot_delivery_k: number;
  work_input_declared_w: number;
}

export interface HeatLiftEmissionAccountingInput {
  /** Radiator rejection requirement before heat-lift work is booked (W). */
  q_dot_reject_baseline_w: number;
  /** Radiator target surface temperature (K), for the delivery-temperature check. */
  t_radiator_target_k: number;
  branches: HeatLiftBranchDeclaration[];
}

export interface HeatLiftEmissionAccountingResult {
  q_dot_reject_baseline_w: number;
  /** Sum of §12.9 work input over all accepted heat-lift branches (W). */
  w_dot_heat_lift_total_w: number;
  /** §29.3: baseline + heat-lift work. This is what the radiator is sized on. */
  q_dot_reject_with_heat_lift_w: number;
  work_mismatch_tolerance_fraction: number;
  branches: HeatLiftBranchAccounting[];
  issues: HeatLiftAccountingIssue[];
  trace: string[];
}

function isFinitePositive(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x > 0;
}

/**
 * Book heat-lift work into the radiator rejection requirement. §29.3.
 *
 * Rules (all pinned to engineering-spec-v0.1.0):
 *  1. Temperatures must satisfy 0 < T_cold < T_hot (§29.2)        → else blocking.
 *  2. 1 < COP_heating_actual <= COP_heating_carnot (§12.8, §46)    → else blocking.
 *  3. Q_dot_cold is the declared value (§29.1). When it is not declared and the
 *     packet has exactly one heat-lift branch, the branch lifts the full baseline
 *     rejection requirement; the default is surfaced as q_dot_cold_basis and in
 *     the trace (§4.3 no hidden assumptions). With more than one heat-lift
 *     branch every branch must declare Q_dot_cold                  → else blocking.
 *  4. W_dot_input = Q_dot_cold / (COP - 1); Q_dot_hot = Q_dot_cold + W (§12.9).
 *  5. Q_reject = Q_baseline + sum(W_dot_input) (§29.3).
 *  6. Declared work_input_w > 0 that disagrees with rule 4 beyond tolerance
 *     → warning; the computed value is used (§4.6 runtime authority).
 *  7. Radiator target above every accepted delivery temperature    → warning.
 *  8. A branch's declared Q_dot_cold above the heat available on-node (baseline
 *     plus the work of every other accepted branch, which covers a cascade)
 *     → warning; the declared value is still used.
 */
export function accountHeatLiftEmission(
  input: HeatLiftEmissionAccountingInput
): HeatLiftEmissionAccountingResult {
  const issues: HeatLiftAccountingIssue[] = [];
  const trace: string[] = [];
  const accepted: HeatLiftBranchAccounting[] = [];
  const q_base = input.q_dot_reject_baseline_w;
  const sole_branch = input.branches.length === 1;

  for (const b of input.branches) {
    // Rule 1 — §29.2 temperature ordering
    if (!isFinitePositive(b.t_cold_source_k) || !isFinitePositive(b.t_hot_delivery_k) ||
        b.t_hot_delivery_k <= b.t_cold_source_k) {
      issues.push({
        severity: 'blocking',
        code: 'HEAT_LIFT_TEMPERATURES_INVALID',
        message:
          `heat_lift branch '${b.branch_id}': requires 0 < T_cold < T_hot (§29.2). ` +
          `Got T_cold=${b.t_cold_source_k} K, T_hot=${b.t_hot_delivery_k} K. ` +
          `Heat-lift work cannot be computed; radiator sizing excludes this branch.`,
        field: 'branches',
      });
      continue;
    }

    // Rule 2 — §12.8 / §46 Carnot bound
    const carnot = computeCarnotHeatPumpBound({
      t_cold_k: b.t_cold_source_k,
      t_hot_k: b.t_hot_delivery_k,
    }).cop_heating_carnot;
    if (!Number.isFinite(b.cop_heating_actual) || b.cop_heating_actual <= 1 ||
        b.cop_heating_actual > carnot) {
      issues.push({
        severity: 'blocking',
        code: 'HEAT_LIFT_COP_INVALID',
        message:
          `PROHIBITED (§46): heat_lift branch '${b.branch_id}' COP_heating_actual=` +
          `${Number.isFinite(b.cop_heating_actual) ? b.cop_heating_actual.toFixed(4) : String(b.cop_heating_actual)} violates 1 < COP <= COP_heating_carnot=` +
          `${carnot.toFixed(4)} for T_cold=${b.t_cold_source_k} K, T_hot=${b.t_hot_delivery_k} K. ` +
          `Heat-lift work cannot be computed; radiator sizing excludes this branch.`,
        field: 'branches',
      });
      continue;
    }

    // Rule 3 — §29.1 Q_dot_cold
    let q_cold: number;
    let basis: HeatLiftQColdBasis;
    if (isFinitePositive(b.q_dot_cold_declared_w)) {
      q_cold = b.q_dot_cold_declared_w;
      basis = 'declared';
    } else if (sole_branch) {
      q_cold = q_base;
      basis = 'defaulted_full_reject_load';
    } else {
      issues.push({
        severity: 'blocking',
        code: 'HEAT_LIFT_Q_COLD_UNDECLARED',
        message:
          `heat_lift branch '${b.branch_id}': Q_dot_cold (q_dot_input_w) must be declared ` +
          `when more than one heat_lift branch is present (§29.1). ` +
          `Heat-lift work cannot be computed; radiator sizing excludes this branch.`,
        field: 'branches',
      });
      continue;
    }

    // Rule 4 — §12.9
    const lift = computeHeatLift({
      q_dot_cold_w: q_cold,
      cop_heating_actual: b.cop_heating_actual,
      t_cold_source_k: b.t_cold_source_k,
      t_hot_delivery_k: b.t_hot_delivery_k,
    });

    // Rule 6 — declared-work cross-check
    const declared = Number.isFinite(b.work_input_declared_w) ? b.work_input_declared_w : 0;
    if (declared > 0 && lift.w_dot_input_w > 0) {
      const rel = Math.abs(declared - lift.w_dot_input_w) / lift.w_dot_input_w;
      if (rel > HEAT_LIFT_WORK_MISMATCH_TOLERANCE_FRACTION) {
        issues.push({
          severity: 'warning',
          code: 'HEAT_LIFT_WORK_MISMATCH',
          message:
            `heat_lift branch '${b.branch_id}': declared work_input_w=${declared.toFixed(1)} W ` +
            `differs from §12.9 W_dot_input=Q_dot_cold/(COP-1)=${lift.w_dot_input_w.toFixed(1)} W ` +
            `by ${(rel * 100).toFixed(1)}%. Runtime value used for radiator sizing.`,
          field: 'work_input_w',
        });
      }
    }

    accepted.push({
      branch_id: b.branch_id,
      q_dot_cold_w: q_cold,
      q_dot_cold_basis: basis,
      cop_heating_actual: b.cop_heating_actual,
      cop_heating_carnot: lift.cop_heating_carnot,
      w_dot_input_w: lift.w_dot_input_w,
      q_dot_hot_w: lift.q_dot_hot_w,
      t_cold_source_k: b.t_cold_source_k,
      t_hot_delivery_k: b.t_hot_delivery_k,
      work_input_declared_w: declared,
    });
    trace.push(
      `heat-lift §12.9: branch=${b.branch_id} Q_cold=${q_cold} W (${basis}) ` +
      `COP=${b.cop_heating_actual} (Carnot ${lift.cop_heating_carnot.toFixed(4)}) ` +
      `W_in=${lift.w_dot_input_w.toFixed(1)} W Q_hot=${lift.q_dot_hot_w.toFixed(1)} W`
    );
  }

  // Rule 5 — §29.3
  const w_total = accepted.reduce((s, a) => s + a.w_dot_input_w, 0);
  const q_with_lift = q_base + w_total;
  trace.push(
    `heat-lift §29.3: Q_reject=${q_base} W + W_lift=${w_total.toFixed(1)} W = ${q_with_lift.toFixed(1)} W`
  );

  // Rule 8 — a branch cannot lift more heat than exists on-node
  for (const a of accepted) {
    const q_available = q_base + (w_total - a.w_dot_input_w);
    if (a.q_dot_cold_basis === 'declared' && a.q_dot_cold_w > q_available * (1 + HEAT_LIFT_WORK_MISMATCH_TOLERANCE_FRACTION)) {
      issues.push({
        severity: 'warning',
        code: 'HEAT_LIFT_Q_COLD_EXCEEDS_AVAILABLE',
        message:
          `heat_lift branch '${a.branch_id}': declared Q_dot_cold=${a.q_dot_cold_w.toFixed(1)} W exceeds ` +
          `the heat available on-node (${q_available.toFixed(1)} W = baseline reject load plus the work of ` +
          `the other heat-lift branches). Heat-lift work and radiator area are overstated.`,
        field: 'q_dot_input_w',
      });
    }
  }

  // Rule 7 — delivery temperature must reach the radiator target
  if (accepted.length > 0) {
    const t_hot_max = accepted.reduce((m, a) => Math.max(m, a.t_hot_delivery_k), 0);
    if (input.t_radiator_target_k > t_hot_max) {
      issues.push({
        severity: 'warning',
        code: 'HEAT_LIFT_DELIVERY_BELOW_RADIATOR_TARGET',
        message:
          `radiator target ${input.t_radiator_target_k} K exceeds the highest heat-lift ` +
          `delivery temperature ${t_hot_max} K. Lifted heat cannot reach the radiator ` +
          `surface at the target temperature; radiator area is understated.`,
        field: 't_radiator_target_k',
      });
    }
  }

  return {
    q_dot_reject_baseline_w: q_base,
    w_dot_heat_lift_total_w: w_total,
    q_dot_reject_with_heat_lift_w: q_with_lift,
    work_mismatch_tolerance_fraction: HEAT_LIFT_WORK_MISMATCH_TOLERANCE_FRACTION,
    branches: accepted,
    issues,
    trace,
  };
}
