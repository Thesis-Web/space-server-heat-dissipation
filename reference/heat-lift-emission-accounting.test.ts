/**
 * heat-lift-emission-accounting.test.ts
 * Reference cases for heat-lift emission accounting in the run-packet runner.
 *
 * Governing spec: engineering-spec-v0.1.0 §12.8, §12.9, §14.3, §14.4, §27.8–§27.9,
 *                 §29.1–§29.3, §46.
 * Issue log:      docs/heat-lift-emission-accounting-issue-log-v0.1.0.md
 *                 (HOLE-HL-001, HOLE-HL-002).
 * Tolerance:      ±0.5% per §42 for reference values; exact for energy balance.
 *
 * §29.3: "If lifted heat remains on-node, the radiator rejection requirement
 *         must increase to include the added work input."
 */

import { executeRunPacket, type RunPacketInput, type BranchInput } from '../runtime/runner/run-packet';
import { accountHeatLiftEmission } from '../runtime/formulas/heat-pump';
import { HEAT_LIFT_WORK_MISMATCH_TOLERANCE_FRACTION, STEFAN_BOLTZMANN } from '../runtime/constants/constants';

// HOLE-002 pattern (extension-4 issue log): state-compiler.js is a UI ESM file.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — state-compiler.js is a UI JS file with no .d.ts.
import { compileStateToPayloads } from '../ui/app/state-compiler.js';

const TOL = 0.005;
const EPS = 0.9;

function within(actual: number, expected: number): void {
  expect(Math.abs(actual - expected) / expected).toBeLessThanOrEqual(TOL);
}

function areaFor(q_w: number, t_k: number, t_sink_k = 0): number {
  return q_w / (EPS * STEFAN_BOLTZMANN * (Math.pow(t_k, 4) - Math.pow(t_sink_k, 4)));
}

function packet(q_w: number, t_rad_k: number, branches: BranchInput[]): RunPacketInput {
  return {
    packet_id: 'pkt-heat-lift-ref',
    scenario_id: 'sc-heat-lift-ref',
    aggregation: {
      device_powers: { power_idle_w: 0, power_light_w: 0, power_medium_w: 0, power_full_w: q_w },
      device_count: 1,
      target_load_state: 'full',
      w_dot_memory_w: 0,
      w_dot_storage_w: 0,
      w_dot_network_w: 0,
      w_dot_power_conversion_w: 0,
      w_dot_control_w: 0,
      w_dot_non_compute_total_w: 0,
      w_dot_conversion_losses_w: 0,
      w_dot_control_losses_w: 0,
      q_dot_external_w: 0,
      q_dot_branch_losses_w: 0,
      w_dot_exported_equivalent_w: 0,
    },
    radiator: {
      q_dot_w: q_w,
      emissivity: EPS,
      view_factor: 1.0,
      t_radiator_target_k: t_rad_k,
      t_sink_k: 0,
      reserve_margin_fraction: 0,
    },
    branches,
    research_required_items: [],
    has_speculative_device: false,
    has_speculative_material: false,
    has_solar_polish_without_source: false,
    has_per_subsystem_duty_simplification: false,
  };
}

function lift(overrides: Partial<BranchInput> = {}): BranchInput {
  return {
    branch_id: 'reverse_brayton_base_00',
    mode_label: 'heat_lift',
    t_hot_source_k: 500,   // heat_lift: delivery temperature
    t_cold_sink_k: 330,    // heat_lift: cold-source temperature
    efficiency_or_cop: 2.0,
    requires_carnot_check: true,
    work_input_w: 0,
    external_heat_input_w: 0,
    storage_drawdown_w: 0,
    research_required: true,
    ...overrides,
  };
}

function codes(list: Array<{ code: string }>): string[] {
  return list.map((i) => i.code);
}

describe('Heat-lift emission accounting — run-packet runner (§29.3, HOLE-HL-001)', () => {

  // ── Baseline shape must not move ─────────────────────────────────────────
  describe('no heat_lift branch: baseline output unchanged', () => {
    it('§14.3 anchor: 50 kW at 1200 K → 0.4725 m², no heat_lift_accounting block', () => {
      const out = executeRunPacket(packet(50_000, 1200, []));
      expect(Math.round(out.radiator_result.a_radiator_effective_m2 * 10_000) / 10_000).toBe(0.4725);
      expect(out.heat_lift_accounting).toBeUndefined();
      expect('heat_lift_accounting' in out).toBe(false);
    });

    it('non-heat-lift branches do not create an accounting block', () => {
      const out = executeRunPacket(packet(50_000, 800, [
        lift({ branch_id: 'teg_00', mode_label: 'scavenging', efficiency_or_cop: 0.05, requires_carnot_check: false }),
      ]));
      expect(out.heat_lift_accounting).toBeUndefined();
      within(out.radiator_result.a_radiator_effective_m2, areaFor(50_000, 800));
    });
  });

  // ── §12.9 / §29.3 core case ──────────────────────────────────────────────
  describe('single heat_lift branch lifts the full rejection requirement', () => {
    const out = executeRunPacket(packet(120_000, 500, [lift()]));
    const hl = out.heat_lift_accounting!;

    it('W_dot_input = Q_dot_cold / (COP − 1) (§12.9)', () => {
      expect(hl.branches).toHaveLength(1);
      expect(hl.branches[0].q_dot_cold_w).toBe(120_000);
      expect(hl.branches[0].q_dot_cold_basis).toBe('defaulted_full_reject_load');
      expect(hl.branches[0].w_dot_input_w).toBeCloseTo(120_000, 6);
      expect(hl.branches[0].q_dot_hot_w).toBeCloseTo(240_000, 6);
    });

    it('radiator requirement includes the work input (§29.3)', () => {
      expect(hl.q_dot_reject_baseline_w).toBe(120_000);
      expect(hl.w_dot_heat_lift_total_w).toBeCloseTo(120_000, 6);
      expect(hl.q_dot_reject_with_heat_lift_w).toBeCloseTo(240_000, 6);
      within(out.radiator_result.a_radiator_effective_m2, areaFor(240_000, 500));
      expect(out.radiator_result.q_dot_check_w).toBeCloseTo(240_000, 3);
    });

    it('radiator area is strictly larger than the unlifted figure at the same temperature', () => {
      expect(out.radiator_result.a_radiator_effective_m2).toBeGreaterThan(areaFor(120_000, 500));
    });

    it('aggregation_result is not mutated by heat-lift accounting', () => {
      expect(out.aggregation_result.q_dot_total_reject_w).toBe(120_000);
    });

    it('branch passes validation and export stays allowed', () => {
      expect(out.branch_validations).toEqual([{ branch_id: 'reverse_brayton_base_00', valid: true, message: undefined }]);
      expect(out.validation.blocking).toHaveLength(0);
      expect(out.validation.export_allowed).toBe(true);
    });

    it('accounting is written to the transform trace and the tolerance is surfaced (§46)', () => {
      expect(out.transform_trace.some((t) => t.startsWith('heat-lift §12.9'))).toBe(true);
      expect(out.transform_trace.some((t) => t.startsWith('heat-lift §29.3'))).toBe(true);
      expect(hl.work_mismatch_tolerance_fraction).toBe(HEAT_LIFT_WORK_MISMATCH_TOLERANCE_FRACTION);
    });

    it('margin still applies on top of the lifted requirement (§32.3)', () => {
      const p = packet(120_000, 500, [lift()]);
      p.radiator.reserve_margin_fraction = 0.15;
      const o = executeRunPacket(p);
      within(o.radiator_result.a_with_margin_m2, areaFor(240_000, 500) * 1.15);
    });
  });

  // ── §14.4 reference temperatures ─────────────────────────────────────────
  describe('§14.4 reference lifts at the Carnot bound', () => {
    it('330 K → 800 K at COP_carnot: W = Q·(T_hot − T_cold)/T_cold', () => {
      const cop = 800 / (800 - 330);
      const out = executeRunPacket(packet(50_000, 800, [lift({ t_hot_source_k: 800, efficiency_or_cop: cop })]));
      const hl = out.heat_lift_accounting!;
      within(hl.branches[0].cop_heating_carnot, 1.702);
      within(hl.w_dot_heat_lift_total_w, 50_000 * (800 - 330) / 330);
      within(out.radiator_result.a_radiator_effective_m2, areaFor(50_000 * 800 / 330, 800));
      expect(out.validation.export_allowed).toBe(true);
    });

    it('cryogenic cold side 1.8 K → 300 K at COP_carnot costs ≈165.7 W per W lifted', () => {
      const cop = 300 / (300 - 1.8);
      const out = executeRunPacket(packet(120_000, 300, [
        lift({ t_hot_source_k: 300, t_cold_sink_k: 1.8, efficiency_or_cop: cop }),
      ]));
      const hl = out.heat_lift_accounting!;
      within(hl.w_dot_heat_lift_total_w / 120_000, 298.2 / 1.8);
      within(out.radiator_result.a_radiator_effective_m2, areaFor(120_000 * 300 / 1.8, 300));
    });
  });

  // ── §29.1 declared Q_dot_cold ────────────────────────────────────────────
  describe('declared Q_dot_cold (schema q_dot_input_w)', () => {
    it('declared value is used and reported as declared', () => {
      const out = executeRunPacket(packet(120_000, 500, [lift({ q_dot_input_w: 60_000 })]));
      const hl = out.heat_lift_accounting!;
      expect(hl.branches[0].q_dot_cold_basis).toBe('declared');
      expect(hl.branches[0].q_dot_cold_w).toBe(60_000);
      expect(hl.w_dot_heat_lift_total_w).toBeCloseTo(60_000, 6);
      expect(hl.q_dot_reject_with_heat_lift_w).toBeCloseTo(180_000, 6);
    });

    it('null and zero mean "not declared"', () => {
      for (const q of [null, 0, undefined]) {
        const out = executeRunPacket(packet(120_000, 500, [lift({ q_dot_input_w: q })]));
        expect(out.heat_lift_accounting!.branches[0].q_dot_cold_basis).toBe('defaulted_full_reject_load');
      }
    });

    it('two-stage cascade with declared duties sums the work of both stages', () => {
      const out = executeRunPacket(packet(100_000, 700, [
        lift({ branch_id: 'stage_1', t_cold_sink_k: 300, t_hot_source_k: 450, efficiency_or_cop: 2.0, q_dot_input_w: 100_000 }),
        lift({ branch_id: 'stage_2', t_cold_sink_k: 450, t_hot_source_k: 700, efficiency_or_cop: 2.0, q_dot_input_w: 200_000 }),
      ]));
      const hl = out.heat_lift_accounting!;
      expect(hl.branches.map((b) => b.w_dot_input_w)).toEqual([100_000, 200_000]);
      expect(hl.q_dot_reject_with_heat_lift_w).toBeCloseTo(400_000, 6);
      within(out.radiator_result.a_radiator_effective_m2, areaFor(400_000, 700));
      expect(out.validation.export_allowed).toBe(true);
    });

    it('more than one heat_lift branch without declared Q_dot_cold is blocking', () => {
      const out = executeRunPacket(packet(100_000, 700, [
        lift({ branch_id: 'stage_1', t_cold_sink_k: 300, t_hot_source_k: 450 }),
        lift({ branch_id: 'stage_2', t_cold_sink_k: 450, t_hot_source_k: 700 }),
      ]));
      expect(codes(out.validation.blocking)).toEqual(['HEAT_LIFT_Q_COLD_UNDECLARED', 'HEAT_LIFT_Q_COLD_UNDECLARED']);
      expect(out.validation.export_allowed).toBe(false);
      expect(out.heat_lift_accounting!.w_dot_heat_lift_total_w).toBe(0);
    });
  });

  // ── §46 prohibitions ─────────────────────────────────────────────────────
  describe('§46: prohibited declarations block export (HOLE-HL-002)', () => {
    it('COP above the Carnot bound is blocking, not silently accepted', () => {
      const out = executeRunPacket(packet(50_000, 800, [lift({ t_hot_source_k: 800, efficiency_or_cop: 2.5 })]));
      expect(out.branch_validations[0].valid).toBe(false);
      expect(codes(out.validation.blocking)).toContain('HEAT_LIFT_COP_INVALID');
      expect(out.validation.export_allowed).toBe(false);
      expect(out.heat_lift_accounting!.branches).toHaveLength(0);
    });

    it('COP ≤ 1 is blocking', () => {
      const out = executeRunPacket(packet(50_000, 500, [lift({ efficiency_or_cop: 1.0 })]));
      expect(codes(out.validation.blocking)).toContain('HEAT_LIFT_COP_INVALID');
      expect(out.validation.export_allowed).toBe(false);
    });

    it('Carnot bound is enforced even when requires_carnot_check=false', () => {
      const out = executeRunPacket(packet(50_000, 800, [
        lift({ t_hot_source_k: 800, efficiency_or_cop: 2.5, requires_carnot_check: false }),
      ]));
      expect(codes(out.validation.blocking)).toContain('HEAT_LIFT_COP_INVALID');
    });

    it('undeclared temperatures return a blocking issue instead of throwing', () => {
      let out: ReturnType<typeof executeRunPacket> | undefined;
      expect(() => {
        out = executeRunPacket(packet(50_000, 800, [lift({ t_hot_source_k: 0, t_cold_sink_k: 0 })]));
      }).not.toThrow();
      expect(out!.branch_validations[0].valid).toBe(false);
      expect(codes(out!.validation.blocking)).toContain('HEAT_LIFT_TEMPERATURES_INVALID');
      expect(out!.validation.export_allowed).toBe(false);
    });

    it('null, missing or non-numeric COP and temperatures (raw JSON) block without throwing', () => {
      const bad: Array<Record<string, unknown>> = [
        { efficiency_or_cop: null },
        { efficiency_or_cop: undefined },
        { efficiency_or_cop: '2.0' },
        { t_hot_source_k: '500', t_cold_sink_k: '330' },
        { t_hot_source_k: null },
        { requires_carnot_check: false, efficiency_or_cop: null },
      ];
      for (const o of bad) {
        let out: ReturnType<typeof executeRunPacket> | undefined;
        expect(() => {
          out = executeRunPacket(packet(50_000, 400, [lift(o as unknown as Partial<BranchInput>)]));
        }).not.toThrow();
        expect(out!.branch_validations[0].valid).toBe(false);
        expect(out!.validation.export_allowed).toBe(false);
        expect(out!.heat_lift_accounting!.w_dot_heat_lift_total_w).toBe(0);
      }
    });

    it('T_hot ≤ T_cold is blocking', () => {
      const out = executeRunPacket(packet(50_000, 800, [lift({ t_hot_source_k: 300, t_cold_sink_k: 330 })]));
      expect(codes(out.validation.blocking)).toContain('HEAT_LIFT_TEMPERATURES_INVALID');
    });

    it('a blocked branch contributes no work: radiator stays on the baseline requirement', () => {
      const out = executeRunPacket(packet(50_000, 800, [lift({ t_hot_source_k: 800, efficiency_or_cop: 2.5 })]));
      within(out.radiator_result.a_radiator_effective_m2, areaFor(50_000, 800));
    });
  });

  // ── Warnings ─────────────────────────────────────────────────────────────
  describe('non-blocking warnings', () => {
    it('declared work that disagrees with §12.9 warns; runtime value is used', () => {
      const out = executeRunPacket(packet(120_000, 500, [lift({ work_input_w: 10_000, research_required: false })]));
      expect(codes(out.validation.warnings)).toContain('HEAT_LIFT_WORK_MISMATCH');
      expect(out.validation.export_allowed).toBe(true);
      expect(out.heat_lift_accounting!.w_dot_heat_lift_total_w).toBeCloseTo(120_000, 6);
      expect(out.heat_lift_accounting!.branches[0].work_input_declared_w).toBe(10_000);
    });

    it('declared work inside the tolerance does not warn', () => {
      const out = executeRunPacket(packet(120_000, 500, [lift({ work_input_w: 120_500, research_required: false })]));
      expect(codes(out.validation.warnings)).not.toContain('HEAT_LIFT_WORK_MISMATCH');
    });

    it('radiator target above the delivery temperature warns', () => {
      const out = executeRunPacket(packet(120_000, 800, [lift()]));
      expect(codes(out.validation.warnings)).toContain('HEAT_LIFT_DELIVERY_BELOW_RADIATOR_TARGET');
    });

    it('declared Q_dot_cold above the heat available on-node warns; declared value still used', () => {
      const out = executeRunPacket(packet(50_000, 400, [lift({ q_dot_input_w: 80_000 })]));
      expect(codes(out.validation.warnings)).toContain('HEAT_LIFT_Q_COLD_EXCEEDS_AVAILABLE');
      expect(out.validation.export_allowed).toBe(true);
      expect(out.heat_lift_accounting!.w_dot_heat_lift_total_w).toBe(80_000);
    });

    it('declared Q_dot_cold at the baseline, and a cascade lifting stage-1 Q_hot, do not warn', () => {
      const one = executeRunPacket(packet(50_000, 400, [lift({ q_dot_input_w: 50_000 })]));
      expect(codes(one.validation.warnings)).not.toContain('HEAT_LIFT_Q_COLD_EXCEEDS_AVAILABLE');
      // stage 1: 330→400 K, COP 3 → W=25 kW, Q_hot=75 kW; stage 2 lifts that 75 kW 400→500 K
      const two = executeRunPacket(packet(50_000, 500, [
        lift({ branch_id: 's1', t_hot_source_k: 400, t_cold_sink_k: 330, efficiency_or_cop: 3, q_dot_input_w: 50_000 }),
        lift({ branch_id: 's2', t_hot_source_k: 500, t_cold_sink_k: 400, efficiency_or_cop: 3, q_dot_input_w: 75_000 }),
      ]));
      expect(codes(two.validation.warnings)).not.toContain('HEAT_LIFT_Q_COLD_EXCEEDS_AVAILABLE');
      expect(two.validation.export_allowed).toBe(true);
    });

    it('radiator target at or below the delivery temperature does not warn', () => {
      const out = executeRunPacket(packet(120_000, 500, [lift()]));
      expect(codes(out.validation.warnings)).not.toContain('HEAT_LIFT_DELIVERY_BELOW_RADIATOR_TARGET');
    });
  });

  // ── Formula-level energy balance ─────────────────────────────────────────
  describe('accountHeatLiftEmission energy balance', () => {
    it('Q_reject_with_lift = Q_baseline + Σ W_dot_input, and Q_hot = Q_cold + W per branch', () => {
      const r = accountHeatLiftEmission({
        q_dot_reject_baseline_w: 75_000,
        t_radiator_target_k: 600,
        branches: [{
          branch_id: 'b',
          cop_heating_actual: 1.8,
          t_cold_source_k: 330,
          t_hot_delivery_k: 600,
          q_dot_cold_declared_w: null,
          work_input_declared_w: 0,
        }],
      });
      const b = r.branches[0];
      expect(b.q_dot_hot_w).toBeCloseTo(b.q_dot_cold_w + b.w_dot_input_w, 9);
      expect(b.q_dot_hot_w / b.w_dot_input_w).toBeCloseTo(1.8, 9);
      expect(r.q_dot_reject_with_heat_lift_w).toBeCloseTo(75_000 + b.w_dot_input_w, 9);
      expect(r.issues).toHaveLength(0);
    });

    it('no branches → requirement unchanged', () => {
      const r = accountHeatLiftEmission({ q_dot_reject_baseline_w: 50_000, t_radiator_target_k: 800, branches: [] });
      expect(r.q_dot_reject_with_heat_lift_w).toBe(50_000);
      expect(r.w_dot_heat_lift_total_w).toBe(0);
    });
  });

  // ── UI state compilation passes Q_dot_cold through ───────────────────────
  describe('state-compiler passes q_dot_input_w to the run packet', () => {
    function compiledBranches(branch_block: Record<string, unknown>): Array<Record<string, unknown>> {
      const { files } = compileStateToPayloads({ branch_blocks: [branch_block] }, {});
      const f = files.find((x: { name: string; content: string }) => x.name === 'run-packet.json');
      if (!f) throw new Error('run-packet.json not found in compiled output');
      return (JSON.parse(f.content) as { branches: Array<Record<string, unknown>> }).branches;
    }

    it('positive declared value is preserved', () => {
      const b = compiledBranches({ branch_block_id: 'rb', mode_label: 'heat_lift', q_dot_input_w: 60_000 });
      expect(b[0]['q_dot_input_w']).toBe(60_000);
    });

    it('zero or missing compiles to null (not declared)', () => {
      expect(compiledBranches({ branch_block_id: 'rb', mode_label: 'heat_lift', q_dot_input_w: 0 })[0]['q_dot_input_w']).toBeNull();
      expect(compiledBranches({ branch_block_id: 'rb', mode_label: 'heat_lift' })[0]['q_dot_input_w']).toBeNull();
    });
  });
});
