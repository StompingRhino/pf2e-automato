import test from "node:test";
import assert from "node:assert/strict";
import { frightenedPlan, retchDelta, retchValue, retchPlan, retchPossible, sourceDC } from "../scripts/turn-conditions.mjs";

test("испуг: каждый экземпляр -1, ноль снимается, нулевые пропускаются", () => {
  assert.deepEqual(frightenedPlan([{ id: "a", value: 2 }, { id: "b", value: 1 }]), [{ id: "a", to: 1 }, { id: "b", to: 0 }]);
  assert.deepEqual(frightenedPlan([{ id: "a", value: 0 }]), []);
  assert.deepEqual(frightenedPlan([]), []);
});

test("испуг: Workbench уже уменьшает — уступаем", () => {
  assert.deepEqual(frightenedPlan([{ id: "a", value: 2 }], true), []);
});

test("тошнота: изменение по степени", () => {
  assert.deepEqual([0, 1, 2, 3].map(retchDelta), [0, 0, 1, 2]);
  assert.equal(retchValue(3, 3), 1);
  assert.equal(retchValue(1, 3), 0);
  assert.equal(retchValue(2, 2), 1);
  assert.equal(retchValue(2, 1), 2);
});

test("тошнота: СЛ из meta.message -> use.dc, в т.ч. через обёртку", () => {
  const msgs = { m1: { flags: { "pf2e-automato": { use: { dc: 22 } } } }, m2: { flags: { "pf2e-automato": { use: {} } } } };
  const get = (id) => msgs[id] ?? null;
  const meta = (message) => ({ flags: { "pf2e-automato": { meta: { message } } } });
  assert.equal(sourceDC([{ flags: {} }, meta("m1")], get), 22);
  assert.equal(sourceDC([undefined, meta("m2")], get), null);
  assert.equal(sourceDC([meta("zz")], get), null);
  assert.equal(sourceDC([], get), null);
});

test("испуг: запертые экземпляры пропускаются", () => {
  assert.deepEqual(frightenedPlan([{ id: "a", value: 2, locked: true }, { id: "b", value: 1 }]), [{ id: "b", to: 0 }]);
});

test("тошнота: понижаются все экземпляры выше нового значения; запертые копии (эффект-пол Сглаза) задают минимальный floor", () => {
  assert.deepEqual(retchPlan([{ id: "a", value: 2 }, { id: "b", value: 2 }], 2), [{ id: "a", to: 1 }, { id: "b", to: 1 }]);
  assert.deepEqual(retchPlan([{ id: "a", value: 3 }, { id: "b", value: 1 }], 2), [{ id: "a", to: 2 }]);
  assert.deepEqual(retchPlan([{ id: "a", value: 2 }, { id: "b", value: 2 }], 1), []);
  // Сглаз (провал): свободная sickened 1 + запертая sickened 1 -> Retch не предлагается и не снимает свободную копию
  const evilEyeFail = [{ id: "lock", value: 1, locked: true }, { id: "free", value: 1, locked: false }];
  assert.equal(retchPossible(evilEyeFail), false);
  assert.deepEqual(retchPlan(evilEyeFail, 2), []);
  assert.deepEqual(retchPlan(evilEyeFail, 3), []);
  // Сглаз (крит. провал): свободная sickened 2 + запертая sickened 1 -> Retch возможен, но не опускает ниже 1 (даже на крит. успехе)
  const evilEyeCrit = [{ id: "lock", value: 1, locked: true }, { id: "free", value: 2, locked: false }];
  assert.equal(retchPossible(evilEyeCrit), true);
  assert.deepEqual(retchPlan(evilEyeCrit, 2), [{ id: "free", to: 1 }]);
  assert.deepEqual(retchPlan(evilEyeCrit, 3), [{ id: "free", to: 1 }]);
  assert.deepEqual(retchPlan(evilEyeCrit, 1), []);
  // Выше порога: sickened 3 + запертая 1 -> успех до 2, крит. успех до 1
  const high = [{ id: "lock", value: 1, locked: true }, { id: "free", value: 3, locked: false }];
  assert.deepEqual(retchPlan(high, 2), [{ id: "free", to: 2 }]);
  assert.deepEqual(retchPlan(high, 3), [{ id: "free", to: 1 }]);
  // Запертая выше свободной или только запертая -> Retch невозможен и ничего не трогает
  assert.equal(retchPossible([{ id: "a", value: 2, locked: true }, { id: "b", value: 1 }]), false);
  assert.deepEqual(retchPlan([{ id: "a", value: 2, locked: true }, { id: "b", value: 1 }], 2), []);
  assert.equal(retchPossible([{ id: "a", value: 1, locked: true }]), false);
  assert.deepEqual(retchPlan([{ id: "a", value: 1, locked: true }], 3), []);
});
