import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.game ??= {};
const warns = [];
globalThis.ui = { notifications: { warn: (t) => warns.push(t) } };
game.i18n = { localize: (k) => k, format: (k) => k };
const { mindOnly, cantActBlocked } = await import("../scripts/builtin/cant-act.mjs");

const actor = (...states) => ({ name: "X", canAct: !states.length, hasCondition: (...s) => s.some((x) => states.includes(x)) });

test("mindOnly: вспомнить и concentrate без движения, рук и голоса", () => {
  assert.equal(mindOnly("recall-knowledge", []), true);
  assert.equal(mindOnly("x", ["concentrate"]), true);
  for (const t of ["manipulate", "move", "attack", "auditory", "linguistic"]) assert.equal(mindOnly("x", ["concentrate", t]), false, t);
  assert.equal(mindOnly("seek", ["concentrate", "secret"]), false);   // настоящие черты Поиска
});

test("cantActBlocked: паралич пропускает только разум («Прекратить» тоже), без сознания — ничего", () => {
  assert.equal(cantActBlocked(actor(), "trip", ["attack"]), false);
  assert.equal(cantActBlocked(actor("paralyzed"), "recall-knowledge", []), false);
  assert.equal(cantActBlocked(actor("unconscious"), "recall-knowledge", []), true);
  assert.equal(cantActBlocked(actor("paralyzed"), "dismiss", ["concentrate"]), false);
  assert.equal(cantActBlocked(actor("unconscious"), "dismiss", ["concentrate"]), true);
  assert.equal(cantActBlocked(actor("stunned"), "dismiss", ["concentrate"]), true);
  assert.equal(cantActBlocked(actor("paralyzed"), null, ["attack"]), true);
  assert.equal(warns.length, 4);
});

const { gate: maneuver, DECIDED } = await import("../scripts/builtin/maneuver-gate.mjs");
const { gate: reach } = await import("../scripts/builtin/melee-reach.mjs");
game.settings = { get: () => "auto" };

test("гейты бросков: недееспособному нет; бросок с карточки и атака сценария не перепроверяются", async () => {
  const down = actor("unconscious"), skill = (options) => maneuver(null, { type: "skill-check", actor: down, options: new Set(options), item: { slug: "other" } });
  const strike = (options) => reach(null, { type: "attack-roll", actor: down, options: new Set(options) });
  assert.equal(await skill(["action:seek"]), false);
  assert.equal(await strike([]), false);
  assert.equal(await skill(["action:seek", "pf2e-automato:m1:t"]), undefined);
  assert.equal(await skill(["action:dirty-trick", DECIDED]), undefined);
  assert.equal(await strike(["pf2e-automato:m1:t"]), undefined);
  assert.equal(await maneuver(null, { type: "saving-throw", actor: down, options: new Set(["action:retch"]) }), undefined);
  const { scenario, rollStrike } = await import("../scripts/builtin/strikes.mjs");
  let run;
  const s = { item: { id: "w" }, variants: [{ roll: async ({ options }) => { run = options; return null; } }] };
  await scenario(async () => {
    await rollStrike({ system: { actions: [s] } }, s, 0, {});
    assert.equal(await strike(run), undefined);   // атака сценария
    assert.equal(await strike([]), false);   // посторонняя атака во время сценария
  })();
});
