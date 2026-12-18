import { test } from "node:test";
import assert from "node:assert/strict";
import { hasReachSpell, maxRange, farFrom, itemRange, parseRangeText, inRange, TENTACLES } from "../scripts/range.mjs";

test("дальность: касание = досягаемость, число, нет дальности", () => {
  assert.equal(maxRange({ max: 5 }, true, []), 5);
  assert.equal(maxRange({ max: 10 }, true, []), 10);
  assert.equal(maxRange({ max: 30 }, false, []), 30);
  assert.equal(maxRange(null, false, []), null);   // planetary / varies
});

test("Дальнее заклинание: +30 фт, касание -> 30 фт", () => {
  const o = ["self:effect:reach-spell"];
  assert.ok(hasReachSpell(o)); assert.ok(!hasReachSpell(["origin:item:spell"]));
  assert.equal(maxRange({ max: 30 }, false, o), 60);
  assert.equal(maxRange({ max: 5 }, true, o), 30);
  assert.equal(maxRange(null, false, o), null);
});

test("farFrom и itemRange", () => {
  assert.deepEqual(farFrom(40, 30), { d: 40, r: 30 });
  assert.equal(farFrom(30, 30), null);
  assert.equal(farFrom(NaN, 30), null);
  assert.equal(farFrom(99, null), null);
  assert.equal(itemRange({ type: "feat" }, []), null);
  assert.equal(itemRange({ type: "spell", isMelee: true, range: { max: 5 } }, []), 5);
});

test("Руки-щупальца: касание — 10 фт, но не меньше собственной досягаемости; Дальнее заклинание сильнее", () => {
  assert.equal(maxRange({ max: 5 }, true, [TENTACLES]), 10);
  assert.equal(maxRange({ max: 15 }, true, [TENTACLES]), 15);
  assert.equal(maxRange(null, true, [TENTACLES]), 10);
  assert.equal(maxRange({ max: 5 }, true, [TENTACLES, "spellshape:reach-spell"]), 30);
  assert.equal(maxRange({ max: 30 }, false, [TENTACLES]), 30);
});

test("inRange: цели без far", () => {
  assert.deepEqual(inRange([{ key: "a" }, { key: "b", far: { d: 40, r: 30 } }]), [{ key: "a" }]);
  assert.deepEqual(inRange(undefined), []);
});

test("parseRangeText и itemRange: русские дальности заклинаний (перевод pf2ru)", () => {
  assert.deepEqual(parseRangeText("30 футов"), { max: 30 });
  assert.deepEqual(parseRangeText("60 футов"), { max: 60 });
  assert.deepEqual(parseRangeText("120 футов"), { max: 120 });
  assert.deepEqual(parseRangeText("5 фута"), { max: 5 });
  assert.deepEqual(parseRangeText("1 фут"), { max: 1 });
  assert.deepEqual(parseRangeText("30 фт."), { max: 30 });
  assert.deepEqual(parseRangeText("30 фт"), { max: 30 });
  assert.deepEqual(parseRangeText("30 feet"), { max: 30 });
  assert.deepEqual(parseRangeText("30-feet"), { max: 30 });
  assert.deepEqual(parseRangeText("30 ft."), { max: 30 });
  assert.deepEqual(parseRangeText("касание"), { touch: true });
  assert.deepEqual(parseRangeText("Касание"), { touch: true });
  assert.deepEqual(parseRangeText("touch"), { touch: true });
  for (const v of ["1 миля", "планетарная", "меняется", "0 футов", "", null, undefined]) {
    assert.equal(parseRangeText(v), null, String(v));
  }
  const sp = (value, actor) => ({ type: "spell", range: null, isMelee: false, system: { range: { value } }, actor });
  assert.equal(itemRange(sp("30 футов"), []), 30);
  assert.equal(itemRange(sp("60 футов"), ["self:effect:reach-spell"]), 90);
  assert.equal(itemRange(sp("касание"), []), 5);
  assert.equal(itemRange(sp("касание", { system: { attributes: { reach: { base: 10 } } } }), []), 10);
  assert.equal(itemRange(sp("касание"), [TENTACLES]), 10);
  assert.equal(itemRange(sp("касание"), ["self:effect:reach-spell"]), 30);
  // если pf2e уже разобрал item.range / isMelee — запасной разбор не перебивает
  assert.equal(itemRange({ type: "spell", range: { max: 60 }, isMelee: false, system: { range: { value: "30 футов" } } }, []), 60);
});
