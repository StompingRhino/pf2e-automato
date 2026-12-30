// Одна заметная кнопка следующего шага: главный бросок, «Применить всё», путь, сводка, имена эффектов, предпросмотр урона.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildViewModel, buildReactionViewModel, pathSteps, stepText } from "../scripts/chat.mjs";
import { damagePreview, pickRows } from "../scripts/builtin/basic-damage.mjs";

const MOD = "pf2e-automato";
const modes = { zone: "auto", effect: "button", challenge: "auto", apply: "button", damage: "button" };
const mkEnv = (over = {}) => ({
  t: (k, d) => (d ? `${k}${JSON.stringify(d)}` : k),
  mode: (k) => over.modes?.[k] ?? modes[k],
  now: 1000, resumeMinutes: 30, groups: () => [], toolbelt: false,
  tokenName: (k) => k, isOwner: (k, u, user) => user.owns?.includes(k) ?? false,
  isActorOwner: () => false, statLabel: (s) => s, conditionLabel: (s) => s, uuidName: () => null, isPc: (k) => k === "b", ...over.env
});
const fright = { condition: { slug: "frightened", value: 1 } };
const ruleOf = (ch) => ({ v: 1, onUse: { targets: "selected", challenge: { statistic: "will", byDegree: { failure: [fright] }, basic: false, ...ch } } });
const targets = (n) => Array.from({ length: n }, (_, i) => ({ key: "abcdefg"[i], name: `T${i}` }));
const mk = (use = {}) => ({ id: "m", author: { id: "u" }, flags: { [MOD]: { use: { v: 1, kind: "use", confidence: "high", rule: ruleOf(), slug: "x", createdAt: 1000, dc: 20, item: { name: "Обморожение" }, targets: targets(2), state: {}, ...use } } } });
const gm = { id: "gm", isGM: true }, pl = { id: "u", isGM: false, owns: ["b"] };
const results = (n, degree = 1) => ({ results: Object.fromEntries(targets(n).map((x) => [x.key, { degree, total: 10 }])), applied: {} });
const vmOf = (use, user = gm, env) => buildViewModel(mk(use), user, mkEnv(env));

test("игрок с одной своей строкой — главная кнопка броска; ГМ и две строки — кнопки в строках", () => {
  const p = vmOf({}, pl).challenge;
  assert.match(p.rollMain.text, /chat\.rollMain.*will/);
  assert.equal(p.rollMain.key, "b");
  assert.ok(!p.rows[1].rollHere);
  const two = vmOf({}, { ...pl, owns: ["a", "b"] }, { modes: { challenge: "button" } }).challenge;
  assert.equal(two.rollMain, null);
  assert.deepEqual(two.rows.map((r) => r.rollHere), [true, true]);
  assert.equal(vmOf({}).challenge.rollMain, null);
});

test("Toolbelt прячем, только когда бросает модуль и есть цели", () => {
  assert.equal(vmOf({}).challenge.ownRolls, true);
  assert.equal(vmOf({ targets: [] }).challenge.ownRolls, false);
  assert.equal(vmOf({}, gm, { env: { toolbelt: true } }).challenge.ownRolls, false);
  assert.equal(vmOf({}, gm, { modes: { challenge: "off" } }).challenge.ownRolls, false);
});

test("Toolbelt остаётся, если у какой-то строки без итога нет пути или есть цель вне дальности", () => {
  const own = (use, env) => vmOf(use, gm, env).challenge.ownRolls;
  assert.equal(own({ state: { awaitingActions: true } }), false);
  assert.equal(own({}, { env: { activeGM: false } }), false);                                   // NPC без ведущего никто не бросит
  assert.equal(own({ targets: [{ key: "b", name: "PC" }] }, { env: { activeGM: false } }), true);   // PC бросает сам
  assert.equal(own({ dc: null }), false);                                                        // без СЛ модуль не бросает
  assert.equal(own({ targets: [...targets(2), { key: "z", name: "Z", far: { d: 60, r: 30 } }] }), false);
  assert.equal(own({ state: { challenge: results(2) } }, { env: { activeGM: false } }), true);     // все с итогом
  const tb = vmOf({ state: { challenge: { results: { a: { degree: 1, total: 3, src: "toolbelt" } } } } }, gm, { env: { tbTargets: true } }).challenge;
  assert.deepEqual([tb.keepTbRows, tb.keepTbAim], [true, true]);
  assert.deepEqual([vmOf({}).challenge.keepTbRows, vmOf({}).challenge.keepTbAim], [false, false]);
});

test("ведущий: два ждущих NPC по кнопке — «Бросить за всех», один — обычный главный бросок; заливка одна", () => {
  const button = { modes: { challenge: "button" }, env: { isPc: (k) => k === "c" } };
  const all = vmOf({ targets: targets(3) }, gm, button).challenge;
  assert.equal(all.rollMain.key, "all");
  assert.deepEqual(all.rows.map((r) => r.rollHere), [true, true, true]);
  const one = vmOf({ targets: targets(2) }, gm, { modes: { challenge: "button" } }).challenge;   // a — NPC, b — PC
  assert.equal(one.rollMain.key, "a");
  assert.deepEqual(one.rows.map((r) => r.rollHere), [false, true]);
  assert.equal(vmOf({ targets: targets(3) }, pl, button).challenge.rollMain?.key, "b");
  const mixed = vmOf({ targets: targets(3), state: { challenge: { results: { a: { degree: 1, total: 3 }, b: { degree: 1, total: 3 } } } } }, gm, button).challenge;
  assert.equal(mixed.bulkMain, true);   // c — PC: главного броска у ведущего нет
  const half = vmOf({ targets: targets(3), state: { challenge: { results: { a: { degree: 1, total: 3 } } } } }, gm, button).challenge;
  assert.ok(half.rollMain && !half.bulkMain && !half.rows[0].main);
});

test("строк нет, а цели или область есть — пути нет", () => {
  assert.equal(vmOf({}, gm, { env: { skipped: () => true } }).path, undefined);
  assert.equal(vmOf({ targets: [], rule: { v: 1, onUse: { ...ruleOf().onUse, targets: "area" } }, state: { area: { keys: [] } } }).path, undefined);
});

test("ожидание: с Toolbelt или без ведущего в сети — прежний текст", () => {
  assert.equal(vmOf({}, pl, { env: { toolbelt: true } }).waiting.text, "chat.waiting");
  assert.equal(vmOf({}, pl, { env: { activeGM: false } }).waiting.text, "chat.waiting");
});

test("одна применимая строка — без «всё», кнопка строки главная; две — общая", () => {
  let c = vmOf({ targets: targets(1), state: { challenge: results(1) } }).challenge;
  assert.equal(c.bulkApply, false);
  assert.equal(c.rows[0].main, true);
  c = vmOf({ state: { challenge: results(2) } }).challenge;
  assert.equal(c.bulkApply, true);
  assert.equal(c.rows[0].main, false);
  const applied = { results: results(2).results, applied: { a: { degree: 1, ops: [] } } };
  assert.equal(vmOf({ state: { challenge: applied } }).challenge.bulkUndo, false);
  applied.applied.b = { degree: 1, ops: [] };
  assert.equal(vmOf({ state: { challenge: applied } }).challenge.bulkUndo, true);
});

test("подпись называет результат: отдельный урон — «Наложить эффекты», иначе «Применить всё»", () => {
  const state = { challenge: results(2) };
  assert.equal(vmOf({ state }).challenge.applyAllText, "chat.applyAll");
  assert.equal(vmOf({ state, rule: ruleOf({ basic: true }) }).challenge.applyAllText, "chat.applyEffects");
  // один урон без эффектов — кнопки применения нет
  const bare = vmOf({ state, rule: ruleOf({ basic: true, byDegree: {} }) }).challenge;
  assert.ok(bare.rows.every((r) => !r.canApply));
  const onApply = (a) => vmOf({ rule: { v: 1, onUse: { targets: "selected", apply: [a] } }, state: { done: true } }).useApply.text;
  assert.equal(onApply(fright), "chat.applyEffects");
  assert.equal(onApply({ damage: { formula: "1d6", damageType: "fire" } }), "chat.applyUse");
});

test("ожидание: модуль бросает за NPC — не «ждём ведущего»", () => {
  assert.equal(vmOf({}).waiting.text, "chat.rolling");
  assert.equal(vmOf({}, pl).waiting.text, "chat.gmRolls");
  assert.equal(vmOf({ targets: [{ key: "b", name: "PC" }] }).waiting.text, "chat.waiting");
  assert.equal(vmOf({}, gm, { modes: { challenge: "button" } }).waiting.text, "chat.waiting");
});

test("pathSteps: только шаги способности, текущий — первый непройденный; всё пройдено — строки нет", () => {
  assert.deepEqual(pathSteps({ actions: null, target: true, roll: false, damage: false }),
    [{ id: "target", done: true }, { id: "roll", done: false, current: true }, { id: "damage", done: false }]);
  assert.equal(pathSteps({ target: true, roll: true, damage: true }), null);
  assert.equal(pathSteps({ target: true, roll: true }), null);
  assert.equal(pathSteps({ roll: false }), null);
});

test("путь на карточке: бросок -> урон -> ничего; без Toolbelt-ветки", () => {
  const rule = ruleOf({ basic: true });
  const now = (state, env) => vmOf({ rule, state }, gm, env).path?.find((s) => s.current)?.id;
  assert.equal(now({}), "roll");
  assert.equal(now({ challenge: results(2) }), "damage");
  assert.equal(now({ challenge: results(2), basicDamage: { msg: "d" } }), undefined);
  assert.equal(now({ awaitingActions: true }), "actions");
  assert.equal(now({}, { env: { toolbelt: true } }), undefined);
});

test("сводка по степеням — от 5 целей и только когда итоги видны", () => {
  const five = { targets: targets(5), state: { challenge: results(5) } };
  const c = vmOf(five).challenge;
  assert.match(c.tally, /chat\.tally\.failure\..*"n":5/);
  assert.equal(c.bulkTop, true);
  assert.equal(vmOf(five, pl, { env: { metagame: { dcs: true, results: false } } }).challenge.tally, null);
  assert.equal(vmOf({ targets: targets(4), state: { challenge: results(4) } }).challenge.tally, null);
});

test("непереведённый эффект называется по предмету", () => {
  const env = (name) => mkEnv({ env: { uuidName: () => name, itemName: "Обморожение" } });
  const step = { effect: { uuid: "u" } };
  assert.match(stepText(step, env("Spell Effect: Frostbite"), "target"), /chat\.stepEffectOf/);
  assert.match(stepText({ removeEffect: { uuid: "u" } }, env("Effect: Rage"), "target"), /chat\.stepEffectOf/);
  assert.doesNotMatch(stepText(step, env("Эффект: Ярость"), "target"), /stepEffectOf/);
});

test("предпросмотр урона: одна цель — число, несколько — счётчик", () => {
  const t = (k, d) => (d ? `${k}${JSON.stringify(d)}` : k), names = (k) => k.toUpperCase();
  const one = damagePreview({ total: 7 }, [{ key: "a", degree: 0, mult: 2 }], names, t);
  assert.match(one.button, /chat\.damage\.one.*14/);
  assert.match(one.lines[0], /"name":"A".*"total":7.*"mult":2.*"result":14/);
  const many = damagePreview({ total: 7 }, [{ key: "a", degree: 2, mult: 0.5 }, { key: "b", degree: 1, mult: 1 }], names, t);
  assert.match(many.button, /chat\.damage\.many.*"n":2/);
  assert.match(many.lines[0], /"mult":"½","result":3/);
});

test("разные непереведённые эффекты одного предмета называются по-разному", () => {
  const env = (name) => mkEnv({ env: { uuidName: () => name, itemName: "Обморожение", itemSlug: "frostbite" } });
  const say = (name) => stepText({ effect: { uuid: "u" } }, env(name), "target");
  assert.doesNotMatch(say("Spell Effect: Frostbite"), /Frostbite/);
  assert.match(say("Spell Effect: Frostbite (Weakness)"), /\(Weakness\)/);
  assert.notEqual(say("Effect: Chill"), say("Effect: Numbness"));
});

test("отбор урона: уже нанесённое вручную и отряд не считаются; нечего наносить — спокойная отметка", () => {
  const t = (k) => k, tok = (id, troop) => ({ id, flags: troop ? { pf2e: { troop: { id: troop } } } : {} });
  const tokens = { a: tok("a"), b: tok("b", "tr"), c: tok("c", "tr"), d: tok("d") };
  const dmg = { flags: { [MOD]: { shieldBlock: { done: { a: true, d: true } } } } };
  const rows = ["a", "b", "c", "d"].map((key) => ({ key, degree: 1, mult: 1 }));
  const pick = (done) => pickRows(dmg, done, rows, (k) => tokens[k]).map((r) => r.key);
  assert.deepEqual(pick({}), ["b"]);
  assert.deepEqual(pick({ d: { reverted: true } }), ["b", "d"]);   // откат нашего нанесения — повторить можно
  assert.equal(damagePreview({ total: 7 }, [], t, t), null);
  const none = damagePreview({ total: 7 }, [{ key: "a", degree: 3, mult: 0 }], t, t);
  assert.deepEqual([none.none, none.button], [true, "chat.damage.none"]);
});

test("окно реакции называет атакующего, только если игрок его видит", () => {
  const msg = { flags: { [MOD]: { reaction: { actorName: "В", item: "I", attackerName: "Огр", before: 2, after: 1 } } } };
  const popup = (user, seen) => buildReactionViewModel(msg, user, mkEnv({ env: { seesAttacker: () => seen } })).popup;
  assert.match(popup(pl, true), /"attacker":"Огр"/);
  assert.match(popup(pl, false), /"attacker":"chat\.reaction\.someone"/);
  assert.match(popup(gm, false), /"attacker":"Огр"/);
});

test("шаблон: summary всегда есть (иначе браузер пишет «Сведения»)", () => {
  assert.match(readFileSync(new URL("../templates/chat-block.hbs", import.meta.url), "utf8"), /^\s*<summary class="paf-summary">\{\{vm\.challenge\.summary\}\}<\/summary>/m);
});

test("мишень: у автора и ведущего; не у чужого, не до размещения области, не в oneRoll с итогом, не при целях Toolbelt", () => {
  const aim = (use, user = gm, env) => vmOf(use, user, env).challenge?.canAim;
  assert.equal(aim({}), true);
  assert.equal(aim({}, pl), true);
  assert.equal(aim({}, { id: "other", isGM: false }), false);
  assert.equal(aim({}, gm, { env: { tbTargets: true } }), false);
  assert.equal(aim({}, gm, { modes: { challenge: "off" } }), false);
  assert.equal(aim({ state: { awaitingActions: true } }), false);
  const area = { v: 1, onUse: { ...ruleOf().onUse, targets: "area" } };
  assert.equal(aim({ rule: area, state: {} }), false);
  assert.equal(aim({ rule: area, state: { area: { regionUuid: "Scene.s.Region.r", keys: ["a"] } } }), true);
  assert.equal(aim({ rule: ruleOf({ oneRoll: true }), state: { challenge: results(2) } }), false);
  const none = vmOf({ targets: [], needsTarget: true });
  assert.deepEqual([none.challenge.toolbelt, none.challenge.ownRolls, none.path.find((s) => s.current).id], ["chat.aimNone", true, "target"]);
});
