import test from "node:test";
import assert from "node:assert/strict";

test("check-hook: подписчики по порядку, false — броска нет, сбой подписчика бросок не срывает, повторная подписка игнорируется", async () => {
  const calls = [];
  globalThis.game = { pf2e: { Check: { roll: async (check, ctx) => { calls.push("roll"); return "rolled"; } } }, modules: { get: () => null }, user: { isGM: true } };
  globalThis.ui = { notifications: { warn: () => {} } };
  const hook = await import("../scripts/builtin/check-hook.mjs");
  let block = false;
  const a = async () => { calls.push("a"); };
  const b = async () => { calls.push("b"); throw new Error("x"); };
  const c = async (check) => { calls.push("c"); check.n = 1; if (block) return false; };
  hook.subscribe(a); hook.subscribe(b); hook.subscribe(c); hook.subscribe(a);
  hook.install(); hook.install();
  const check = {};
  assert.equal(await game.pf2e.Check.roll(check, {}), "rolled");
  assert.deepEqual(calls, ["a", "b", "c", "roll"]);
  assert.equal(check.n, 1);
  calls.length = 0; block = true;
  assert.equal(await game.pf2e.Check.roll({}, {}), null);
  assert.deepEqual(calls, ["a", "b", "c"]);
});

test("проба: ни подписчиков, ни настоящего броска, данные забраны; без обёртки roll не зовётся", async () => {
  const fresh = await import("../scripts/builtin/check-hook.mjs?probe");
  let called = 0;
  assert.equal(await fresh.probe(() => { called++; }), null);
  assert.equal(called, 0);

  let real = 0, seen = 0;
  globalThis.game = { pf2e: { Check: { roll: async () => { real++; return "rolled"; } } }, modules: { get: () => null }, user: { isGM: true } };
  fresh.subscribe(async () => { seen++; });
  fresh.install();
  const check = { totalModifier: 0, calculateTotal(options) { this.totalModifier = options.has("map:increases:1") ? 7 : 1; } };
  const data = await fresh.probe(async (mark) => {
    assert.equal(await game.pf2e.Check.roll(check, { options: new Set([mark]), dc: { value: 20 }, mapIncreases: 1, rollTwice: "keep-lower" }), null);
  });
  assert.equal(data.mod, 7);
  assert.equal(data.dc, 20);
  assert.equal(data.rollTwice, "keep-lower");
  // сбой чтения пробу в бросок не превращает
  assert.equal(await fresh.probe(async (mark) => { await game.pf2e.Check.roll({ calculateTotal() { throw new Error("x"); } }, { options: [mark] }); }), null);
  assert.equal(real, 0);
  assert.equal(seen, 0);
  // проба прошла мимо обёртки и вернула бросок: дальше не пробуем
  assert.equal(await fresh.probe(async () => "rolled"), null);
  assert.equal(await fresh.probe(async () => { called++; return null; }), null);
  assert.equal(called, 0);
});
