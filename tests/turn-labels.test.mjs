// Вкладка «Ход»: ярлыки последствий по степеням вместо абзаца текста.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) } };
globalThis.CONFIG = { PF2E: {} };
const { tasksOf } = await import("../scripts/turn-model.mjs");
const { afflictionChallenge } = await import("../scripts/affliction.mjs");

const me = { id: "p", isGM: false };
globalThis.fromUuidSync = () => null;
globalThis.game = { user: me, i18n: { localize: (k) => k, format: (k) => k }, settings: { get: () => false }, users: [], modules: { get: () => null }, messages: { contents: [] } };

const dir = new URL("../lang/ru/", import.meta.url), flat = {};
const walk = (o, p) => { for (const [k, v] of Object.entries(o)) typeof v === "string" ? (flat[p + k] = v) : walk(v, `${p}${k}.`); };
for (const f of readdirSync(dir)) walk(JSON.parse(readFileSync(new URL(f, dir), "utf8")), "");
const t = (k, d = {}) => (flat[`PF2E_AUTOMATO.${k}`] ?? k).replace(/\{(\w+)\}/g, (m, x) => d[x] ?? m);

const env = {
  t, mode: (k) => ({ challenge: "auto", apply: "button", damage: "auto", effect: "auto" })[k], now: 1e6, resumeMinutes: 30, groups: () => [], toolbelt: false,
  turnSince: 100, activeGM: true, metagame: { dcs: true, results: true }, tokenName: (k) => k, isOwner: () => true, isActorOwner: (u) => u === "Actor.me",
  isPc: () => true, isActorPc: (u) => u === "Actor.me", actorOf: (k) => `Actor.${k}`, sourceName: () => "Азоми", checkDc: () => 18, hasCombat: () => true, currentCombat: () => null,
  tbList: () => null, statLabel: (s) => s, conditionLabel: (s) => ({ clumsy: "Неуклюжесть", frightened: "Испуг" })[s] ?? s, damageLabel: (s) => ({ mental: "ментальный", fire: "огонь" })[s] ?? s,
  uuidName: (u) => (u === "fx.power" ? "Эффект: Украденная сила (Азоми)" : null), immune: () => false
};

let n = 0;
const task = (challenge, over = {}, rule = null) => tasksOf({ id: `m${++n}`, author: { id: "gm" }, timestamp: 500, flags: { "pf2e-automato": { use: {
  v: 1, kind: "use", confidence: "high", rule: rule ?? { v: 1, onUse: { targets: "selected", challenge } }, createdAt: 500, dc: 19, actor: "Actor.caster",
  item: { name: "Желчь зависти" }, targets: [{ key: "a", name: "Амири" }], state: {}, ...over } } } }, me, env)[0];
const will = (byDegree, more = {}) => ({ statistic: "will", dc: { value: 19 }, byDegree, ...more });
const rows = (x) => x.notes.map((o) => [o.label, o.text]);
const attacks = (value) => ({ to: "target", effect: { mods: [{ bonus: { target: "attack-roll", type: "status", value } }] } });
const dmg = (formula = "1d6", basic = true) => ({ to: "target", damage: { formula, damageType: "mental", basic } });
const power = { to: "self", effect: { uuid: "fx.power" } };

test("«Желчь зависти»: урон — в шкале, шаг на источник скрыт, по строке на степень", () => {
  const x = task(will({ criticalFailure: [dmg(), attacks(-2), power], failure: [dmg(), attacks(-1), power], success: [dmg()] }, { basic: true }));
  assert.deepEqual(rows(x), [["Крит. провал", "−2 к атакам"], ["Провал", "−1 к атакам"]]);
  assert.deepEqual(x.bar.map((b) => b.text), ["×2", "×1", "×½", "—"]);
  assert.ok(x.notes.every((o) => !o.more));
});

test("одинаковый набор — одной строкой; состояния, продолжительный урон и эффект короткими ярлыками", () => {
  const steps = [{ to: "target", condition: { slug: "clumsy", value: 2 } }, { to: "target", persistent: { formula: "1d6", damageType: "fire" } }, { to: "target", effect: { uuid: "fx.power" } }];
  assert.deepEqual(rows(task(will({ criticalFailure: steps, failure: steps }))), [["Провал и хуже", "Неуклюжесть 2, 1d6 продолж. (огонь), Украденная сила (Азоми)"]]);
});

test("урон, не сводимый к множителю, — формулой в сегменте шкалы, а не в строке", () => {
  const x = task(will({ failure: [dmg("2d6", false)], criticalFailure: [dmg("4d6", false)] }));
  assert.deepEqual(x.bar.map((b) => b.text), ["4d6", "2d6", "успех", "крит. успех"]);
  assert.deepEqual(x.notes, []);
  assert.deepEqual(task(will({}, { damageByDegree: { success: 0.5, failure: 1, criticalFailure: 2, criticalSuccess: 0 } })).bar.map((b) => b.text), ["×2", "×1", "×½", "—"]);
});

test("степень с заметкой или выбором — целиком отдельной строкой, соседняя сокращаемая — коротко", () => {
  const note = { to: "target", note: "Длинная заметка" }, scared = { to: "target", condition: { slug: "frightened" } };
  const x = task(will({ criticalFailure: [scared, note], failure: [scared], success: [scared] }));
  assert.deepEqual(x.notes.map((o) => [o.label, o.full, o.row]), [["Крит. провал", true, true], ["Провал", false, true], ["Успех", false, true]]);
  assert.match(x.notes[0].text, /Испуг.*Длинная заметка/);
  assert.equal(x.notes[1].text, "Испуг");
  // одинаковые полные тексты не сливаются
  assert.equal(task(will({ criticalFailure: [note], failure: [note] })).notes.length, 2);
  assert.equal(task(will({ failure: [{ to: "target", effect: { uuid: "fx.power" }, choice: { x: 1 } }] })).notes[0].full, true);
  const [low] = task(will({ failure: [attacks(-1)] }), { confidence: "low" }).notes;
  assert.equal(low.full, true);
  assert.match(low.text, /−1/);
});

test("проверка автора: шаг на себя — его последствие, с пометкой", () => {
  const x = task(null, { actor: "Actor.me", targets: [{ key: "x", name: "Орк" }] }, { v: 1, onUse: { targets: "selected", check: { statistic: "athletics", vs: { defense: "fortitude" },
    byDegree: { criticalFailure: [{ to: "self", condition: { slug: "clumsy", value: 1 } }] } } } });
  assert.deepEqual(rows(x), [["Крит. провал", "Неуклюжесть 1 на себя"]]);
});

const lasts = (value, over = {}) => ({ ...attacks(value), duration: { value: 1, unit: "rounds", expiry: "turn-end", of: "origin", ...over } });

test("«Желчь зависти»: срок — часть ярлыка, чужой ход — с именем автора", () => {
  const x = task(will({ criticalFailure: [dmg(), lasts(-2), power], failure: [dmg(), lasts(-1, { of: "target" }), power] }, { basic: true }));
  assert.deepEqual(rows(x), [["Крит. провал", "−2 к атакам до конца след. хода (Азоми)"], ["Провал", "−1 к атакам до конца след. хода"]]);
});

test("сроки: общий — один раз в конце, разные — у каждого, без срока — ничего, Поддержание; нераспознанный — целиком", () => {
  const c = (slug, duration, over = {}) => ({ to: "target", condition: { slug, value: 1 }, ...(duration && { duration }), ...over });
  const min = { value: 1, unit: "minutes" }, three = { value: 3, unit: "rounds" };
  const one = (...steps) => task(will({ failure: steps })).notes[0];
  assert.equal(one(c("frightened", min), c("clumsy", min)).text, "Испуг 1, Неуклюжесть 1 на 1 мин");
  assert.equal(one(c("frightened", three), c("clumsy")).text, "Испуг 1 на 3 раунда, Неуклюжесть 1");
  assert.equal(one(c("frightened", { value: 1, unit: "rounds", expiry: "turn-start", of: "target" }), c("clumsy", { value: "1d4", unit: "rounds" })).text, "Испуг 1 до начала след. хода, Неуклюжесть 1 на 1d4 раунда");
  assert.equal(one(c("frightened", min, { sustain: true })).text, "Испуг 1 пока поддерживается");
  assert.equal(one(c("frightened", { value: 1, unit: "weeks" })).full, true);
});

test("карточка стадии недуга: «стадия ±N» по степени; вирулентность — из данных шага", () => {
  const card = (virulent, streak = 0) => rows(task(afflictionChallenge({ slug: "x", statistic: "fortitude", dc: 19, def: { virulent }, streak })));
  assert.deepEqual(card(false), [["Крит. провал", "стадия +2"], ["Провал", "стадия +1"], ["Успех", "стадия −1"], ["Крит. успех", "стадия −2"]]);
  assert.deepEqual(card(true).slice(2), [["Успех", "стадия без изменений"], ["Крит. успех", "стадия −1"]]);
  assert.deepEqual(card(true, 1).slice(2), [["Успех", "стадия −1"], ["Крит. успех", "стадия −1"]]);
});

test("who: враг — шаги без пометки, союзник — шагов нет, неизвестно — «если цель — враг»", () => {
  const prone = (distance) => [{ to: "target", who: "enemy", move: { mode: "push", distance } }, { to: "target", who: "enemy", condition: { slug: "prone" } }];
  const nary = (hostile) => { env.hostile = () => hostile; try { return rows(task(will({ criticalFailure: prone(10), failure: prone(5) }))); } finally { delete env.hostile; } };
  assert.deepEqual(nary(true), [["Крит. провал", "оттолкнуть на 10 фт, prone"], ["Провал", "оттолкнуть на 5 фт, prone"]]);
  assert.deepEqual(nary(false), []);
  assert.equal(nary(null)[0][1], "оттолкнуть на 10 фт (если цель — враг), prone (если цель — враг)");
});

test("нерешённое when — словами: черта цели и сделанный выбор", () => {
  const step = { to: "target", when: ["choice:clumsy"], condition: { slug: "clumsy", value: 1 } };
  const rule = { v: 1, onUse: { targets: "selected", apply: [{ to: "self", choose: { from: "options", options: [{ value: "clumsy", label: "Неуклюжесть" }] } }], challenge: will({ failure: [step] }) } };
  assert.equal(task(null, {}, rule).notes[0].text, "Неуклюжесть 1 (если выбрано «Неуклюжесть»)");
  assert.equal(task(will({ failure: [{ ...step, when: ["origin:item:cast:actions:2"] }] })).notes[0].text, "Неуклюжесть 1 (если потрачено действий: 2)");
  env.stepOptions = () => ({ set: new Set(), target: true });
  try { assert.equal(task(null, { state: { apply: { self: { ops: [{ op: "chose", value: "clumsy" }] } } } }, rule).notes[0].text, "Неуклюжесть 1"); }
  finally { delete env.stepOptions; }
});

const ck = (byDegree) => task(null, { actor: "Actor.me", targets: [{ key: "x", name: "Тайный дракон", uuid: "Token.x" }] }, { v: 1, onUse: { targets: "selected", check: { statistic: "athletics", vs: { defense: "fortitude" }, byDegree } } });
const only = (step) => task(will({ failure: [step] })).notes[0];
const hit = (damageType, formula = "1d6", to = "target") => ({ to, damage: { formula, damageType } });
const clumsy = { to: "target", condition: { slug: "clumsy", value: 1 } };

test("1: у проверки получатель шага назван — группа, союзники, выбранный", () => {
  const to = (step) => ck({ success: [{ ...clumsy, ...step }] }).notes[0].text;
  assert.equal(to({ to: "party" }), "Неуклюжесть 1 на участников группы");
  assert.equal(to({ to: "allies", range: 30 }), "Неуклюжесть 1 на союзников в 30 фт");
  assert.equal(to({ to: "chosen" }), "Неуклюжесть 1 на выбранного");
});

test("2 и 8: в шкале только урон по цели; урон себе и лечение — ярлыком; «— +1d6» и «++» не бывает", () => {
  const x = ck({ criticalFailure: [hit("fire", "1d6", "self")], criticalSuccess: [hit("fire", "2d6")] });
  assert.deepEqual(x.bar.map((b) => b.text), ["крит. провал", "провал", "успех", "2d6"]);
  assert.match(x.notes[0].text, /1d6.*на себя/);
  const heal = task(will({ failure: [dmg("2d6"), hit("healing", "1d8")] }, { basic: true }));
  assert.equal(heal.bar[1].text, "×1");
  assert.equal(heal.notes[0].text, "лечение 1d8");
  assert.equal(task(will({ criticalSuccess: [dmg("1d6", false)] }, { basic: true })).bar[3].text, "1d6");
});

test("3: в сроке проверки имя цели замаскировано, как в «против»", () => {
  const was = globalThis.fromUuidSync;
  globalThis.fromUuidSync = (u) => (u === "Token.x" ? { name: "Тайный дракон", playersCanSeeName: false, actor: {} } : null);
  globalThis.game.pf2e = { settings: { tokens: { nameVisibility: true } } };
  try {
    const x = ck({ success: [{ ...lasts(-2, { of: "target" }) }] });
    assert.ok(!x.notes[0].text.includes("Тайный"), x.notes[0].text);
    assert.ok(x.notes[0].text.includes(x.source), x.notes[0].text);
  } finally { globalThis.fromUuidSync = was; delete globalThis.game.pf2e; }
});

test("4: у видимости есть срок; без PF2e Vision — полный текст с пометкой", () => {
  const vis = { to: "target", visibility: { level: "hidden", until: ["next-turn-end"] } };
  assert.equal(only(vis).text, "спрятан до конца следующего хода");
  env.vision = () => false;
  try { const o = only(vis); assert.equal(o.full, true); assert.match(o.text, /вручную/); } finally { delete env.vision; }
});

test("5: ярлык без срока — в конце, хвост строки означает общий срок", () => {
  assert.equal(task(will({ failure: [clumsy, { to: "target", condition: { slug: "frightened", value: 1 }, duration: { value: 1, unit: "minutes" } }] })).notes[0].text, "Испуг 1 на 1 мин, Неуклюжесть 1");
});

test("6: степень вне damageByDegree — без урона, как в apply", () => {
  assert.deepEqual(task(will({}, { damageByDegree: { failure: 1, criticalFailure: 2 } })).bar.map((b) => b.text), ["×2", "×1", "—", "—"]);
});

test("7 и мелочь: значок эффекта дописан; непереведённый эффект — без слова «эффект»", () => {
  const fx = (over) => only({ to: "target", effect: { uuid: "fx.power", ...over } }).text;
  assert.equal(fx({ badge: "increment", by: 2 }), "Украденная сила (Азоми) +2");
  assert.equal(fx({ badge: "decrement" }), "Украденная сила (Азоми) −1");
  const was = env.uuidName;
  env.uuidName = () => "Spell Effect: Bile";
  try { assert.ok(!/эффект/i.test(fx({}))); } finally { env.uuidName = was; }
});

test("9: своя СЛ продолжительного урона — полный текст; предел и фиксация стадии", () => {
  assert.equal(only({ to: "target", persistent: { formula: "1d6", damageType: "fire", dc: 10 } }).full, true);
  const card = (over) => task(afflictionChallenge({ slug: "x", statistic: "fortitude", dc: 19, def: { stages: [{}, {}, {}] }, streak: 0, ...over })).notes;
  const at = (notes, label) => notes.find((o) => o.label === label);
  assert.equal(at(card({ locked: true, stage: 1 }), "Успех").text, "стадия без изменений");
  assert.equal(at(card({ stage: 3 }), "Провал").full, true);
  assert.equal(at(card({ locked: true }), "Успех").full, true);
});

test("10: старая карточка стадии без вирулентности — стадию не угадываем", () => {
  assert.equal(only({ to: "target", stageDelta: { slug: "x" } }).full, true);
});
