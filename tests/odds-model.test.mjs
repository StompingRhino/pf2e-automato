import { test } from "node:test";
import assert from "node:assert/strict";
import { odds, view } from "../scripts/odds-model.mjs";

const pred = (fn) => ({ test: (set) => fn(set) });
const near = (got, want) => { assert.equal(got.length, 4); got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-9, `${got} != ${want}`)); };
const adj = (adjustments, predicate) => ({ adjustments, ...(predicate && { predicate }) });
const step = (amount) => ({ label: "x", amount });

test("границы СЛ±10 и натуральные 1/20 на краях", () => {
  // +10 против 21: 1 — крит. провал (итог 11 = СЛ-10), 2..10 провал, 11..19 успех, 20 — крит. успех
  near(odds({ mod: 10, dc: 21 }), [0.05, 0.45, 0.45, 0.05]);
  near(odds({ mod: 40, dc: 10 }), [0, 0, 0.05, 0.95]);   // нат. 1 снижает крит. успех до успеха
  near(odds({ mod: -40, dc: 10 }), [0.95, 0.05, 0, 0]);
});

test("сдвиги степеней: «успех считается крит. успехом», incapacitation, предикат по натуральному", () => {
  near(odds({ mod: 10, dc: 21, adjustments: [adj({ success: step("criticalSuccess") })] }), [0.05, 0.45, 0, 0.5]);
  near(odds({ mod: 10, dc: 21, adjustments: [adj({ all: step(1) })] }), [0, 0.05, 0.45, 0.5]);
  near(odds({ mod: 10, dc: 21, adjustments: [adj({ failure: step(1) }, pred((s) => s.has("check:total:natural:10")))] }), [0.05, 0.4, 0.5, 0.05]);
  near(odds({ mod: 10, dc: 21, adjustments: [{ ...adj({ all: step(1) }, pred((s) => s.has("mine"))), options: ["mine"] }] }), [0, 0.05, 0.45, 0.5]);
  near(odds({ mod: 10, dc: 21, adjustments: [adj({ all: step(1) }, pred(() => false))] }), [0.05, 0.45, 0.45, 0.05]);
});

test("две кости, подмена, удача с неудачей гасятся, сумма = 1", () => {
  const high = odds({ mod: 10, dc: 21, rollTwice: "keep-higher" }), low = odds({ mod: 10, dc: 21, rollTwice: "keep-lower" });
  near(high, [1 / 400, 99 / 400, 261 / 400, 39 / 400]);
  near(low, [39 / 400, 261 / 400, 99 / 400, 1 / 400]);
  for (const p of [high, low]) assert.ok(Math.abs(p.reduce((a, b) => a + b) - 1) < 1e-9);
  const sub = { value: 10, selected: true, effectType: "fortune" };
  near(odds({ mod: 10, dc: 21, substitutions: [sub] }), [0, 1, 0, 0]);
  near(odds({ mod: 10, dc: 21, substitutions: [{ ...sub, selected: false }] }), [0.05, 0.45, 0.45, 0.05]);
  near(odds({ mod: 10, dc: 21, substitutions: [sub], rollTwice: "keep-lower" }), [0.05, 0.45, 0.45, 0.05]);
});

test("плашка: невозможная не рисуется, редкая видна, слова, проценты только в точном виде", () => {
  const vague = view([0, 0.01, 0.51, 0.48], false);
  assert.deepEqual(vague.shares, [0, 1, 4, 4]);
  assert.deepEqual(vague.words, [2, 3]);
  assert.equal(vague.percents, null);
  assert.ok(!vague.stripe.includes(0xb00000), "крит. провала нет");
  assert.ok(vague.stripe.includes(0xc8590f));
  assert.equal(vague.stripe.length, 130);
  const exact = view([0.0025, 0.6, 0.3975, 0], true);
  assert.deepEqual(exact.words, [1]);
  assert.deepEqual(exact.percents, ["<1%", "60%", "40%", null]);
  assert.ok(exact.stripe.includes(0xb00000));
});
