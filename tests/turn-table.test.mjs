// «Ход стола» ведущего (этап 4а): состояния строк, шаги карточек, урон базового спасброска, значок, граница списка.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) }, utils: { debounce: (fn) => fn, getProperty: () => undefined } };
globalThis.CONFIG = { PF2E: {}, ui: {} };
globalThis.fromUuidSync = () => null;
globalThis.game = { user: { id: "gm", isGM: true }, i18n: { lang: "ru", localize: (k) => k, format: (k) => k }, messages: { get: () => null, contents: [] }, settings: { get: () => false }, users: [], modules: { get: () => null }, combats: [] };
const { tableModel, tasksOf, turnEnv } = await import("../scripts/turn-model.mjs");

const MOD = "pf2e-automato";
const gm = game.user;
let n = 0;
const player = { id: "p", isGM: false, active: true };

const env = (over = {}) => {
  const e = {
    t: (k, d) => (d ? `${k}${JSON.stringify(d)}` : k), lang: "ru", turnSince: 100, now: 1000, resumeMinutes: 30, metagame: { results: true, dcs: true },
    feed: () => e.messages, message: (id) => e.messages.find((m) => m.id === id), messages: [], mode: (k) => ({ challenge: "auto", damage: "button", apply: "button", effect: "button", zone: "button" })[k] ?? "off",
    groups: () => [], toolbelt: false, activeGM: true, tbList: () => null, tokenName: (k) => `tok-${k}`, isOwner: () => true, isActorOwner: () => true,
    isPc: (k) => k.startsWith("pc"), isActorPc: (u) => u === "Actor.pc", actorOf: (k) => `Actor.${k}`, sourceName: () => "Меллик", uuidName: () => null,
    statLabel: (s) => s, conditionLabel: (s) => s, online: () => true, combatStarted: (id) => id === "on", tokenDoc: (k) => ({ id: k, flags: {} }),
    rollHeld: () => false, immune: () => false, checkDc: () => 15, castInfo: () => ({}), ...over
  };
  return e;
};

const challenge = (over = {}) => ({ statistic: "reflex", dc: { value: 20 }, byDegree: {}, ...over });
const card = ({ keys = ["npc"], on, state = {}, use = {}, author = player, at = 500 } = {}) => ({
  id: `c${++n}`, author, timestamp: at,
  flags: { [MOD]: { use: {
    v: 1, kind: "use", confidence: "high", createdAt: at, dc: 20, actor: "Actor.pc", item: { name: "Шар" },
    rule: { v: 1, onUse: on ?? { targets: "selected", challenge: challenge() } },
    targets: keys.map((k) => ({ key: k, uuid: `Token.${k}`, name: k })), state, ...use
  } } }
});
const model = (m, over = {}, picked = null) => { const e = env(over); e.messages = [m].flat(); return tableModel(e.messages, gm, e, picked); };
const only = (m, over) => model(m, over).now;
const kinds = (m, over) => only(m, over).rows.map((r) => r.kind);
const step = (m, over) => { const c = only(m, over); return c && [c.step.replace("turn.tab.gm.", "").replace(/\{.*/, ""), c.badge]; };
const results = (map) => ({ challenge: { results: Object.fromEntries(Object.entries(map).map(([k, degree]) => [k, { degree, total: 10 + degree }])) } });

test("состояния строки: порядок — итог, иммунитет, удержан, игрок, СЛ, Toolbelt, модуль, ваш бросок", () => {
  const state = { challenge: { results: { done: { degree: 2, total: 22 } }, applied: { done: { degree: 2 } } } };
  const on = { targets: "selected", challenge: challenge({ immunity: { slug: "x" } }) };
  const c = only(card({ keys: ["done", "imm", "held", "pc1", "npc"], on, state }), { immune: (k) => k === "imm", rollHeld: (_m, k) => k === "held" });
  assert.deepEqual(c.rows.map((r) => r.kind), ["result", "immune", "held", "player", "module"]);
  assert.equal(c.rows[0].degree, "success");
  assert.match(c.rows[0].state, /^Chat\.degree\.success · 22 · turn\.tab\.gm\.row\.applied$/i);
  assert.equal(c.badge, false, "игрок, модуль и удержанный — не ведущий");
});

test("PC: владелец в сети — «бросает игрок» (хоть ведущий и мог бы бросить); не в сети — «ваш бросок»", () => {
  assert.deepEqual(kinds(card({ keys: ["pc1"] })), ["player"]);
  assert.deepEqual(kinds(card({ keys: ["pc1"] }), { online: () => false }), ["yours"]);
  assert.deepEqual(step(card({ keys: ["pc1"] }), { online: () => false }), ["yourRoll", true]);
  assert.deepEqual(step(card({ keys: ["pc1"] })), ["waitRolls.one", false]);
});

test("NPC: auto без ведущего в сети, после попытки и в режиме button — «ваш бросок»; off — ни строки, ни карточки", () => {
  assert.deepEqual(kinds(card()), ["module"]);
  assert.deepEqual(kinds(card(), { activeGM: false }), ["yours"]);
  assert.deepEqual(kinds(card({ state: { challenge: { rollTried: { npc: true } } } })), ["yours"]);
  assert.deepEqual(kinds(card(), { mode: (k) => (k === "challenge" ? "button" : "off") }), ["yours"]);
  assert.equal(only(card(), { mode: () => "off" }), null);
});

test("СЛ не вычислилась (dcFailed) — «задайте СЛ» в значке, и у PC в сети; СЛ введена — отметка не действует", () => {
  const failed = { challenge: { dcFailed: true } };
  const pc = card({ keys: ["pc1"], state: failed, use: { dc: null } });
  assert.deepEqual(kinds(pc), ["setDC"]);
  assert.deepEqual(step(pc), ["setDC", true]);
  for (const dc of [{ source: "spell" }, { against: "class" }, { expr: "markup" }]) {
    assert.deepEqual(kinds(card({ on: { targets: "selected", challenge: challenge({ dc }) }, state: failed, use: { dc: null } })), ["setDC"]);
    assert.deepEqual(kinds(card({ on: { targets: "selected", challenge: challenge({ dc }) }, use: { dc: null } })), ["module"]);   // ещё не пробовал
  }
  assert.deepEqual(kinds(card({ state: failed, use: { dc: 20 } })), ["module"]);
  const check = card({ on: { targets: "selected", check: { statistic: "athletics", vs: { dc: 15 } } }, use: { actor: "Actor.npc" } });
  assert.deepEqual(kinds(check, { mode: (k) => (k === "challenge" ? "button" : "off") }), ["yours"]);
});

test("Toolbelt: спасбросок NPC — строкой и в значке; проверка автора мимо Toolbelt", () => {
  assert.deepEqual(kinds(card(), { toolbelt: true }), ["toolbelt"]);
  assert.deepEqual(step(card(), { toolbelt: true }), ["yourRoll", true]);
  const check = card({ on: { targets: "selected", check: { statistic: "athletics", vs: { dc: 15 } } }, use: { actor: "Actor.npc" } });
  assert.deepEqual(kinds(check, { toolbelt: true }), ["module"]);
});

test("oneRoll: один бросок на все цели", () => {
  const m = card({ keys: ["a", "b"], on: { targets: "selected", check: { statistic: "athletics", vs: { defense: "fortitude" }, oneRoll: true } }, use: { actor: "Actor.npc" } });
  assert.equal(only(m, { activeGM: false }).step, 'turn.tab.gm.yourRoll{"n":1}');
});

test("шаги до бросков: число действий, область; карточка без строк целей закрывается", () => {
  const actions = card({ state: { awaitingActions: true } });
  assert.deepEqual(step(actions), ["waitActions", false]);
  assert.deepEqual(kinds(actions), [null]);
  const area = card({ keys: [], on: { targets: "area", challenge: challenge() } });
  assert.deepEqual(step(area), ["waitArea", false]);
  assert.deepEqual(step(card({ keys: [], on: { targets: "area", apply: [{ condition: { slug: "prone" }, to: "target" }] }, state: { awaitingRegion: true } })), ["waitArea", false]);
  assert.equal(only(card({ keys: [] })), null);
  assert.equal(only(card({ keys: [], on: { targets: "area", challenge: challenge() }, state: { area: { keys: [] } } })), null);
});

const basic = (state, keys = ["npc"]) => card({ keys, on: { targets: "selected", challenge: challenge({ basic: true }) }, state });
const dmgMsg = (done = {}) => ({ id: "d1", author: player, timestamp: 600, flags: { pf2e: {}, [MOD]: { basicDamage: { card: "x", done } } } });
const linked = (map, extra = {}) => basic({ ...results(map), basicDamage: { msg: "d1" }, ...extra }, Object.keys(map));

test("урон не брошен: PC в сети — ждём, не в значке; NPC и PC не в сети — «дальше урон» в значке", () => {
  const m = basic(results({ npc: 1 }));
  assert.deepEqual(step(m), ["waitDamage", false]);
  assert.deepEqual(step(m, { online: () => false }), ["nextDamage", true]);
  assert.deepEqual(step(basic(results({ npc: 1 })), { isActorPc: () => false }), ["nextDamage", true]);
});

test("урон по базовому: не нанесён, нанесён, переброс, откат pf2e, пропуск, отряд, сообщение удалено, режим off", () => {
  const at = (done, over) => step([linked({ npc: 1 }), dmgMsg(done)], over);
  assert.deepEqual(at({}), ["applyDamage", true]);
  assert.equal(at({ npc: { degree: 1, mult: 1 } }), null);
  assert.deepEqual(at({ npc: { degree: 2, mult: 0.5 } }), ["applyDamage", true], "переброс сменил множитель");
  assert.deepEqual(at({ npc: { degree: 1, mult: 1, reverted: true } }), ["applyDamage", true]);
  assert.equal(at({ npc: { degree: 1, mult: 1, skipped: true } }), null);
  assert.equal(step([linked({ a: 1, b: 1 }), dmgMsg({ a: { degree: 1, mult: 1, troop: "t" } })], { tokenDoc: (k) => ({ id: k, flags: { pf2e: { troop: { id: "t" } } } }) }), null, "отряд уже получил");
  assert.deepEqual(step(linked({ npc: 1 }), { online: () => false }), ["nextDamage", true], "сообщения урона нет");
  assert.equal(at({}, { mode: (k) => (k === "challenge" ? "auto" : "off") }), null);
});

test("эффекты: canApply строки; useApply у игрока в сети не в значке; derived только на автора; без испытаний", () => {
  const onFail = { targets: "selected", challenge: challenge({ byDegree: { failure: [{ condition: { slug: "prone" } }] } }) };
  assert.deepEqual(step(card({ on: onFail, state: results({ npc: 1 }) })), ["effects", true]);
  const apply = (over) => card({ on: { targets: "selected", apply: [{ condition: { slug: "prone" }, to: "self" }] }, ...over });
  assert.deepEqual(step(apply()), ["effects", false]);
  assert.deepEqual(step(apply({ author: { ...player, active: false } })), ["effects", true]);
  assert.deepEqual(only(apply()).rows, []);
  assert.equal(only(apply({ state: { apply: { self: { ops: [] } } } })), null);
  const derived = (to, author = player) => card({ keys: [], on: { targets: "self", apply: [{ condition: { slug: "prone" }, to }] }, use: { confidence: "low" }, state: { derived: { pending: ["u0"] } }, author });
  assert.deepEqual(step(derived("self")), ["effects", false], "игрок в сети нажмёт сам — строка без значка");
  assert.deepEqual(step(derived("self", { ...player, active: false })), ["effects", true]);
  assert.deepEqual(step(derived("target")), ["effects", true]);
});

test("карточки без долга: уступленная и отменённая контрзаклинанием", () => {
  assert.equal(only(card({ state: { yielded: true } })), null);
  assert.equal(only(card({ state: { counter: { reverted: true } } })), null);
});

test("настоящие turnEnv: в сети — только активный игрок-владелец; combatStarted — по .started", () => {
  const actor = { testUserPermission: (u, level) => level === "OWNER" && u.owner };
  const was = { users: game.users, combats: game.combats, from: globalThis.fromUuidSync };
  globalThis.fromUuidSync = (u) => (u === "Actor.a" ? actor : null);
  game.combats = new Map([["on", { started: true }], ["off", { started: false }]]);
  const online = (user) => { game.users = [user]; return turnEnv().online("Actor.a"); };
  assert.equal(online({ isGM: false, active: true, owner: true }), true);
  assert.equal(online({ isGM: true, active: true, owner: true }), false);
  assert.equal(online({ isGM: false, active: false, owner: true }), false);
  assert.equal(online({ isGM: false, active: true, owner: false }), false);
  assert.deepEqual(["on", "off", "gone"].map((id) => turnEnv().combatStarted(id)), [true, false, false]);
  Object.assign(game, { users: was.users, combats: was.combats });
  globalThis.fromUuidSync = was.from;
});

test("граница: начатый бой есть, не начатый и удалённый — нет; вне боя — после turnSince", () => {
  assert.ok(only(card({ use: { at: { combat: "on" }, createdAt: 1 } })));
  assert.equal(only(card({ use: { at: { combat: "off" } } })), null);
  assert.ok(only(card({ at: 500 })));
  assert.equal(only(card({ at: 50 })), null);
});

test("порядок и значок: новейшая карточка сверху, выбранная поднимается; значок — только ждущие ведущего", () => {
  const old = card({ at: 200, use: { dc: null }, state: { challenge: { dcFailed: true } } }), fresh = card({ at: 900 });
  const m = model([old, fresh]);
  assert.deepEqual([m.now.id, m.later.map((c) => c.id), m.badge], [fresh.id, [old.id], [old.id]]);
  assert.equal(m.now.dcValue, 20);
  assert.equal(model([old, fresh], {}, old.id).now.id, old.id);
  assert.deepEqual(model([]), { now: null, later: [], badge: [] });
});

test("задач игрока у ведущего нет", () => {
  assert.deepEqual(tasksOf(card(), gm, env()), []);
});

test("замер: 60 карточек", (t) => {
  const list = Array.from({ length: 60 }, (_x, i) => (i % 2 ? linked({ npc: 1, pc1: 2 }) : card({ keys: ["npc", "pc1", "a", "b", "c"] })));
  const e = env();
  e.messages = [...list, dmgMsg(), ...Array.from({ length: 500 }, (_x, i) => ({ id: `x${i}`, flags: {} }))];
  tableModel(e.messages, gm, e);   // прогрев
  const from = performance.now();
  const m = tableModel(e.messages, gm, e);
  const ms = performance.now() - from;
  t.diagnostic(`tableModel, 60 карточек: ${ms.toFixed(1)} мс`);
  assert.equal(m.later.length, 59);
});
