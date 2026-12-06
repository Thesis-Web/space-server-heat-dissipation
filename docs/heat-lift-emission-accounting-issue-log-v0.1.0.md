# Heat-Lift Emission Accounting Issue Log v0.1.0

| Field | Value |
|---|---|
| Document | Heat-Lift Emission Accounting Issue Log |
| Version | v0.1.0 |
| Status | APPLIED 2026-12-06 at owner request, with review fixes (see Review addendum). HOLE-HL-004 to -006 remain OPEN. |
| Governing spec | `docs/engineering-specs/orbital-thermal-trade-system-engineering-spec-v0.1.0.md` |
| Governing UI spec | `docs/engineering-specs/orbital-thermal-trade-system-ui-expansion-engineering-spec-v0.1.5.md` |
| Governing blueprint | `docs/blueprints/orbital-thermal-trade-system-blueprint-v0.1.1.md` |
| Priority rule | Blueprint wins over spec on any conflict |
| Branch | `fix/heat-lift-emission-accounting` (from `main` @ `d171ec8`) |
| Delivery | Patch file reviewed, applied and pushed to `main` 2026-12-06. Not deployed. |

No spec or blueprint text is changed by this patch. HOLE-HL-001 and HOLE-HL-002 bring the
production runner into conformance with law that already exists. HOLE-HL-003 is a UI-side
flag pinned to existing UI-spec law. HOLE-HL-004 through HOLE-HL-006 are logged only; they
need new fields or an extension audit and are not implemented here.

---

## Pre-build audit — evidence

Audit run against `main` @ `d171ec8` through `executeRunPacket` (the function behind
`POST /api/run-packet`). ε = 0.9, F = 1.0.

| Case | Runtime result before patch | Physically required |
|---|---|---|
| 120 kW, radiator 500 K, heat-lift 330 K → 500 K, COP 1.971 (half of Carnot), work declared | 37.62 m², reject load 120 kW | 76.38 m², reject load 243.6 kW |
| 120 kW, radiator 300 K, heat-lift 1.8 K → 300 K at Carnot COP | 290.30 m², reject load 120 kW | ≈ 48,380 m², reject load ≈ 20.0 MW |
| 50 kW, radiator 800 K, reverse-Brayton preset COP 2.5, lift 330 K → 800 K (Carnot bound 1.702) | `branch_validations.valid=false`, but `blocking=[]`, `export_allowed=true`, area 2.39 m² | Export refused (§46) |
| 50 kW, reverse-Brayton preset with temperatures left at 0 | Runner throws `Temperatures must be > 0 K` → HTTP 500 | Structured blocking issue |
| 50 kW, radiator 1200 K, no branch (shipped baseline, UI default target temp) | 0.4725 m², no flag | Flag: a 1200 K radiator cannot be fed passively from a ~318 K cold plate |

`runtime/formulas/heat-pump.ts::computeHeatLift` (the §12.9 formula) existed and was tested
but was not called by any runner.

---

## DIFF / HOLE / CONTRA / DRIFT Log

### HOLE-HL-001 — Heat-lift work is not booked into the radiator rejection requirement
| Field | Value |
|---|---|
| Type | HOLE (runtime does not implement existing spec law) |
| Problem | `executeRunPacket` sized the radiator on `input.radiator.q_dot_w` alone. A `heat_lift` branch was Carnot-checked and checked for a declared source term, but its work input never reached the radiator load. |
| Why a problem | Spec §29.3: "If lifted heat remains on-node, the radiator rejection requirement must increase to include the added work input." Spec §12.9: "the hot side is what the radiator must ultimately see if the lifted heat remains on-node." The operator guide (`ui/app/guide.html`, Reverse Brayton card) already tells operators the work increases the radiator burden. Every heat-lift trade the tool reported understated radiator area, by 2× in the first audit case above. |
| Best solve | New pure function `accountHeatLiftEmission` in `runtime/formulas/heat-pump.ts` (reuses `computeHeatLift`). For each accepted `heat_lift` branch: `W_dot_input = Q_dot_cold / (COP_heating_actual − 1)`, `Q_dot_hot = Q_dot_cold + W_dot_input` (§12.9). Radiator is sized on `Q_baseline + Σ W_dot_input` (§29.3). Runner order corrected to branch execution (§27.8) before radiator sizing (§27.9). Result is emitted as an additive `heat_lift_accounting` block, present only when a `heat_lift` branch exists. |
| Q_dot_cold source | §29.1 requires `Q_dot_cold_w` to be declared. The run-packet branch input did not carry it. The existing conversion-branch schema field `q_dot_input_w` is now passed through (`state-compiler.js`, new UI input on the branch block). When it is not declared and the packet has exactly one `heat_lift` branch, the branch lifts the full baseline rejection requirement; this default is surfaced as `q_dot_cold_basis = "defaulted_full_reject_load"` and in the transform trace (§4.3). With more than one `heat_lift` branch each must declare it, else blocking `HEAT_LIFT_Q_COLD_UNDECLARED`. |
| Declared work | `work_input_w` remains an operator declaration and still satisfies UI-spec §18.9. It is now cross-checked: if declared > 0 and it differs from the §12.9 value by more than `HEAT_LIFT_WORK_MISMATCH_TOLERANCE_FRACTION` (0.01, in `constants.ts`, echoed in output per §46 "no hidden solver constants"), warning `HEAT_LIFT_WORK_MISMATCH`; the runtime value is used (§4.6). |
| Added warning | `HEAT_LIFT_DELIVERY_BELOW_RADIATOR_TARGET` when the radiator target temperature is above every accepted delivery temperature. |
| Upstream/downstream | `radiator_result` now reflects §29.3 when a `heat_lift` branch is present; unchanged otherwise. `aggregation_result` is not mutated. Extension 3B receives the updated `radiator_result` through its existing context. Tab 7 and the formatted report show the accounting. All §14 reference anchors unchanged. |
| **Status** | **PROPOSED — pending owner approval** |
| Spec pin | §12.9, §27.8–§27.9, §29.1, §29.3, §4.3, §4.6, §46 |
| Blueprint pin | Owner to confirm |

---

### HOLE-HL-002 — Prohibited heat-lift declarations are accepted or crash the runner
| Field | Value |
|---|---|
| Type | HOLE (runtime does not implement existing spec law) |
| Problem | (a) A heat-lift COP above the Carnot bound set `branch_validations[].valid=false` but raised no blocking issue; `export_allowed` stayed `true`. (b) The Carnot check ran only when `requires_carnot_check=true`. (c) A `heat_lift` branch with undeclared temperatures (0 K, the UI default after choosing a preset) made `carnotCopHeatLift` throw, returning HTTP 500. |
| Why a problem | Spec §46 prohibits "runtime acceptance of a heat-lift COP greater than Carnot bound". §12.8: "no heat-lift branch may declare actual `COP_heating_actual` greater than `COP_heating_carnot`" — no exemption flag. §29.2 requires `T_hot_delivery_k > T_cold_source_k`. A thrown error gives the operator no usable report. |
| Best solve | `accountHeatLiftEmission` returns structured issues instead of throwing: `HEAT_LIFT_TEMPERATURES_INVALID` and `HEAT_LIFT_COP_INVALID`, both blocking. The runner merges them into `validation` and recomputes `export_allowed`. The Carnot bound is applied to every `heat_lift` branch. A blocked branch contributes no work; the radiator stays on the baseline requirement and the report carries the blocking issue. |
| Behavior change | `heat_lift` branches with `requires_carnot_check=false` are now Carnot-checked. Packets that previously returned HTTP 500 now return 200 with `export_allowed=false`. |
| Note for owner | The `reverse_brayton_base` preset default COP 2.5 is only Carnot-valid when `T_hot/T_cold ≤ 5/3` (for a 330 K source, delivery ≤ 550 K). `reverse_brayton_with_regen` at 3.0 needs `T_hot/T_cold ≤ 1.5`. With this patch a larger lift at preset COP is blocked until the operator lowers the COP. Catalog values not changed. |
| **Status** | **PROPOSED — pending owner approval** |
| Spec pin | §12.8, §14.4, §29.2, §46; UI spec §18.8 |
| Blueprint pin | Owner to confirm |

---

### HOLE-HL-003 — Radiator hotter than the heat source with no lift branch is not flagged
| Field | Value |
|---|---|
| Type | HOLE |
| Problem | A scenario can set the radiator target above the compute cold-plate limit with no `heat_lift` branch. The UI default target is 1200 K and the shipped 50 kW baseline reports 0.4725 m² with no flag. |
| Why a problem | UI spec §18.9: "If a branch or topology implies temperature lift or hot-side service improvement, then at least one of the following shall be declared positive or flagged unresolved." Base spec §46 prohibits "narratives that imply free temperature amplification without work input". The §14.3 value is a correct radiator-equation anchor, but as a system result it omits the lift. For 50 kW from 318 K to 1200 K at half of Carnot the lift work is ≈ 277 kW and the radiator requirement ≈ 327 kW (≈ 3.1 m²). |
| Best solve (implemented, UI only) | Client-side non-blocking warning in `renderValidationPanel` when `target_surface_temp_k > allowable_coldplate_temp_max_k` and no `heat_lift` branch is declared. No numeric output changes; §14 anchors untouched. |
| Not implemented | A runtime-side flag needs the source temperature in the run packet, which is a new runtime input field (§4.1). Proposed: optional `t_source_max_k` on the run-packet radiator block, warning code `UNRESOLVED_TEMPERATURE_LIFT`. Needs a spec patch and owner approval. |
| **Status** | **PROPOSED — pending owner approval** (UI warning); **OPEN** (runtime flag) |
| Spec pin | UI spec §18.9, §21.2; base spec §46 |
| Blueprint pin | Owner to confirm |

---

### HOLE-HL-004 — No power-system cost for heat-lift work (logged only)
| Field | Value |
|---|---|
| Type | HOLE |
| Problem | Heat-lift work is electrical demand. The runtime has no solar-array or power-system sizing, so the trade "radiator area saved vs array area added" cannot be read from one report. |
| Why a problem | For 120 kW lifted 330 K → 500 K at half of Carnot, radiator area falls from 198 m² (direct at 330 K, one face) to 76 m², at a cost of 124 kW of additional electrical power. The second half of that trade is invisible. |
| Best solve (proposed, not implemented) | Optional input `array_specific_power_w_per_m2` (no default) and outputs `w_dot_electrical_added_w`, `array_area_added_m2 = w_dot_heat_lift_total_w / array_specific_power_w_per_m2`. New fields → spec patch required (§4.1). `heat_lift_accounting.w_dot_heat_lift_total_w` already exposes the numerator. |
| **Status** | **OPEN — owner decision required** |
| Spec pin | §4.1, §12.9 |

---

### HOLE-HL-005 — Extension burdens do not include heat-lift work (logged only)
| Field | Value |
|---|---|
| Type | HOLE |
| Problem | Extension 3B derives its reject basis from `aggregation_result.q_dot_total_reject_w`; Extensions 3A and 4 resolve their own radiator bases. None of these paths were audited or changed here, so extension results do not include heat-lift work. |
| Best solve (proposed, not implemented) | Audit each extension's burden source against §29.3 and route `heat_lift_accounting.q_dot_reject_with_heat_lift_w` in where the extension spec permits. |
| **Status** | **OPEN — owner decision required** |
| Spec pin | §29.3; 3A, 3B and Extension 4 specs |

---

### HOLE-HL-006 — ANCHOR runner (`run-scenario.ts`) branch-loss term (logged only)
| Field | Value |
|---|---|
| Type | HOLE |
| Problem | `run-scenario.ts` computes `q_branch_losses = Σ q_dot_input_w × (1 − cop_or_eta)`. For a heat-lift branch `cop_or_eta > 1`, so the term is negative and reduces the rejection requirement. It does not book heat-lift work either. |
| Why a problem | Contradicts §29.3 on the ANCHOR path. Not reachable from `POST /api/run-packet`, which uses `executeRunPacket`. |
| Best solve (proposed, not implemented) | Apply `accountHeatLiftEmission` in the ANCHOR runner and restrict the `(1 − η)` loss term to power-cycle and conversion branches. |
| **Status** | **OPEN — owner decision required** |
| Spec pin | §12.1, §29.3 |

---

## Files changed

| File | Change |
|---|---|
| `runtime/formulas/heat-pump.ts` | `accountHeatLiftEmission` and types (HOLE-HL-001, -002) |
| `runtime/constants/constants.ts` | `HEAT_LIFT_WORK_MISMATCH_TOLERANCE_FRACTION` |
| `runtime/runner/run-packet.ts` | Branch execution before radiator sizing; §29.3 accounting; issues merged into `validation`; optional `BranchInput.q_dot_input_w`; optional output `heat_lift_accounting` |
| `ui/app/state-compiler.js` | Pass `q_dot_input_w` to run-packet branches |
| `ui/app/app.js` | Branch block `Heat Input Q` field; Tab 7 heat-lift accounting and runtime validation; formatted-report rows; HOLE-HL-003 warning |
| `ui/app/index.html` | Two runtime-only containers in the radiator card |
| `ui/app/guide.html`, `docs/operator-guides/packet-builder-operator-guide-v0.1.5.md` | Operator text for heat-lift accounting |
| `reference/heat-lift-emission-accounting.test.ts` | 32 reference tests (29 in the patch, 3 from review) |

No schema file changed. `q_dot_input_w` already exists on `conversion-branch.schema.json`.

## Gate results

| Gate | Before (`main` @ `d171ec8`) | After |
|---|---|---|
| Schema lint (`npm run lint:schemas`) | 59/59 | 59/59 |
| Typecheck (`npm run typecheck`) | clean | clean |
| Jest (`npm test`) | 21 suites, 231 tests | 22 suites, 263 tests |
| ESLint (`npm run lint`) | clean | clean |
| Build (`npm run build`) | clean | clean |

Run on Node v22.23.5.

---

## Review addendum (2026-12-06)

Found while reviewing the patch before it was applied; fixed in a follow-up commit.

| ID | Finding | Fix |
|---|---|---|
| REVIEW-HL-A | A `heat_lift` branch with `efficiency_or_cop: null` threw `TypeError` in the runner (HTTP 500), contrary to HOLE-HL-002. A missing or string COP, or string temperatures, were blocked by the accounting but still reported `valid: true` in `branch_validations`. | `run-packet.ts` requires finite numeric COP and temperatures before calling `validateHeatLiftCop`; otherwise the branch is reported invalid. The blocking issue from `accountHeatLiftEmission` is unchanged. |
| REVIEW-HL-B | A declared `Q_dot_cold` larger than the heat that exists on-node was accepted silently, overstating work and radiator area. | Rule 8 in `accountHeatLiftEmission`: warning `HEAT_LIFT_Q_COLD_EXCEEDS_AVAILABLE` when a branch's declared `Q_dot_cold` exceeds baseline plus the work of the other accepted branches (so a cascade does not warn). Non-blocking; the declared value is still used. Same tolerance constant as the work cross-check. |

