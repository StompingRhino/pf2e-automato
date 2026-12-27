import { test } from "node:test";
import assert from "node:assert/strict";

const settings = { "mode.challenge": "auto", "mode.effect": "auto", "mode.apply": "button", "mode.zone": "auto", "mode.macro": "auto", "mode.damageGate": "auto", useToolbeltTargetHelper: false };
const docs = new Map();
const hooks = {};
const toolbelt = { active: true };
globalThis.game = {
  settings: { get: (_m, k) => settings[k] }, modules: new Map([["pf2e-toolbelt", toolbelt]]), toolbelt: { getToolSetting: () => true }, messages: { contents: [], get: () => null }, scenes: [],
  user: { isGM: true }, i18n: { localize: (k) => ({ "PF2E.DamageLabel": "Урон", "PF2E.TraitFire": "огонь", "PF2E_AUTOMATO.chat.kind.healing": "Лечение", "PF2E_AUTOMATO.chat.kind.both": "Урон/лечение", "PF2E_AUTOMATO.chat.rollAutomated": "Бросок автоматизирован" })[k] ?? k, format: (k, d) => `${k}:${d.damageType}` }
};
globalThis.Hooks = { on: (n, fn) => (hooks[n] ??= []).push(fn), once: () => {} };
globalThis.CONFIG = { PF2E: { damageRollFlavors: { fire: "PF2E.TraitFire" }, damageTypes: {} } };
globalThis.fromUuidSync = (u) => docs.get(u) ?? null;
globalThis.canvas = {};
globalThis.MutationObserver = class { observe() {} };
globalThis.document = { createElement: () => ({ style: {}, dataset: {}, listeners: {}, after() {}, addEventListener(n, fn) { this.listeners[n] = fn; } }), addEventListener: () => {} };

const m = await import("../scripts/damage-button.mjs");
const { automatedStats, checksToQuench, savesLater, quenchChecks, init } = m;

/* ---------- ссылка на проверку ---------- */

const item = (traits = [], actionType) => ({ system: { traits: { value: traits }, actionType: { value: actionType } } });
const rule = { onUse: { targets: "selected", challenge: { statistic: "will" } } };
const base = (over = {}) => ({ use: { rule, state: {} }, item: item(), targets: 1, ...over });
const withRule = (onUse, state = {}) => ({ rule: { onUse }, state });

test("automatedStats: бросает модуль и есть кому — статистика правила", () => {
  assert.deepEqual(automatedStats(base()), ["will"]);
  assert.deepEqual(automatedStats(base({ use: withRule({ targets: "selected", check: { statistic: ["athletics", "acrobatics"], rollerRole: "author" } }), toolbelt: true })), ["athletics", "acrobatics"]);   // проверку автора Toolbelt не ведёт
  assert.deepEqual(automatedStats(base({ mode: "button" })), ["will"]);
});

for (const [name, over] of [
  ["нет правила с испытанием", { use: withRule({ targets: "selected", apply: [] }) }],
  ["нет снимка", { use: undefined }],
  ["check.roll system", { use: withRule({ targets: "selected", check: { statistic: "will", rollerRole: "author", roll: "system" } }) }],
  ["испытания off", { mode: "off" }],
  ["уступка другому модулю", { use: { rule, state: { yielded: "pf2e-automations" } } }],
  ["черта aura", { item: item(["aura"]) }],
  ["пассивная способность", { item: item([], "passive") }],
  ["целей нет (все вне дальности)", { targets: 0 }],
  ["область не поставлена", { use: withRule({ targets: "area", challenge: { statistic: "will" } }) }],
  ["спасбросок бросает Toolbelt", { toolbelt: true }],
  ["контрзаклинание", { held: true }],
  ["число действий ещё не выбрано", { use: { rule, state: { awaitingActions: true } } }]
]) test(`automatedStats: ссылка живая — ${name}`, () => assert.deepEqual(automatedStats(base(over)), []));

test("automatedStats: область поставлена — гаснет", () => {
  assert.deepEqual(automatedStats(base({ use: withRule({ targets: "area", challenge: { statistic: "will" } }, { area: { keys: ["a"] } }) })), ["will"]);
});

const check = (stat) => ({ dataset: { pf2Check: stat } });

test("checksToQuench: другая статистика, две ссылки одной статистики и выбор из нескольких — живые", () => {
  const will = check("will"), fort = check("fortitude");
  assert.deepEqual(checksToQuench([will, fort], ["will"]), [will]);
  assert.deepEqual(checksToQuench([check("will"), check("will")], ["will"]), []);
  assert.deepEqual(checksToQuench([check("deception"), check("intimidation")], ["deception", "diplomacy", "intimidation"]), []);
  const one = check("athletics");
  assert.deepEqual(checksToQuench([one], ["athletics", "acrobatics"]), [one]);
});

const described = (text, over = {}) => ({ system: { description: { value: `<p>Save.</p><p>${text}</p>` }, traits: { value: [] }, ...over } });

test("savesLater: повторный бросок или другими существами — по всему описанию", () => {
  for (const text of [
    "A creature that ends its turn in the webs", "creatures that start their turn adjacent", "At the end of each of its turns", "a creature that enters the cloud", "entering the area",
    "each time it moves into one of these squares", "a creature that moves into the area", "any creature that comes within 40 feet", "the next time the foe attacks", "the first time you Sustain it", "You and one creature within 30 feet",
    "a creature that moves on the ice", "who moves adjacent to one", "the next creature who approaches", "when such creatures take an action", "If the animal attacks",
    "Существо, которое заканчивает свой ход в паутине", "начинают ход рядом", "кто входит в облако", "в следующий раз", "впервые", "Вы и одно существо", "в конце каждого своего хода"
  ]) assert.equal(savesLater(described(text), {}), true, text);
  assert.equal(savesLater(described("The target must attempt a save."), {}), false);
  assert.equal(savesLater(described(""), {}, "a creature that enters the square"), true);   // текст карточки: @Localize в описании раскрыт только там
  for (const slug of ["daydream-trance", "speak-to-inner-evils"]) assert.equal(savesLater({ slug, ...described("") }, {}), true);
  assert.equal(savesLater({ ...described("входящие в ауру или заканчивающие в ней ход"), flags: { babele: { originalPayload: { description: "or who later enters the aura" } } } }, {}), true);   // перевод фразу не поймал, оригинал — да
});

test("savesLater: область вместе с длительностью; мгновенная область и длительность без области — нет", () => {
  const area = { targets: "area" };
  assert.equal(savesLater(described("", { duration: { value: "1 minute" } }), area), true);
  assert.equal(savesLater(described("", { duration: { value: "", sustained: true } }), area), true);
  assert.equal(savesLater(described("", { duration: { value: "1 round" }, area: { type: "burst" } }), {}), true);
  for (const text of ["It lasts until dawn", "for 1 minute", "You can Sustain the cloud", "в течение часа", "до конца вашего хода"]) assert.equal(savesLater(described(text), area), true, text);
  assert.equal(savesLater(described("It lasts for 1 minute"), { zone: {} }), true);
  assert.equal(savesLater(described("A roaring blast of fire detonates, dealing 6d6 fire damage.", { duration: { value: "" }, area: { type: "burst" } }), area), false);
  assert.equal(savesLater(described("Fleeing for 1 round", { duration: { value: "varies" } }), {}), false);
});

/* ---------- проводка quenchChecks ---------- */

/** Отрисовать карточку и вернуть замену ссылки (null — ссылка жива). */
async function quenched({ use = {}, flags = {}, item: it = item(), inBlock = false, text = "", onClick } = {}) {
  let replaced = null;
  const a = { ...check("will"), innerHTML: "Воля", click: () => onClick?.(), replaceWith: (s) => { replaced = s; }, querySelector: () => null, closest: (sel) => (sel === ".pf2e-automato" && inBlock ? {} : null) };
  const snapshot = { kind: "use", rule, targets: [{ key: "t1", uuid: "T1" }], state: {}, ...use };
  await quenchChecks({ id: "x", flags: { "pf2e-automato": { use: snapshot, ...flags } }, item: it }, { querySelectorAll: () => [a], querySelector: (s) => (s === ".card-content" ? { textContent: text } : null) });
  return replaced;
}
docs.set("T1", { id: "t1", actor: { items: [] } });

test("quenchChecks: гаснет без зачёркивания с подсказкой; mode=off, Toolbelt, контрзаклинание, блок модуля, текст карточки — живая", async () => {
  const s = await quenched();
  assert.equal(s.dataset.tooltip, "Бросок автоматизирован");
  assert.doesNotMatch(s.style.cssText, /line-through/);
  settings["mode.challenge"] = "off";
  assert.equal(await quenched(), null);
  settings["mode.challenge"] = "auto";
  settings.useToolbeltTargetHelper = true;
  assert.equal(await quenched(), null);
  settings.useToolbeltTargetHelper = false;
  assert.equal(await quenched({ flags: { gate: { hold: "counter" } } }), null);
  assert.equal(await quenched({ inBlock: true }), null);
  assert.equal(await quenched({ text: "a creature that enters the area" }), null);
});

test("quenchChecks: Alt по погашенной ссылке бросает, обычный клик — нет", async () => {
  let rolled = 0;
  const s = await quenched({ onClick: () => rolled++ });
  s.listeners.click({ altKey: false });
  assert.equal(rolled, 0);
  s.listeners.click({ altKey: true });
  assert.equal(rolled, 1);
});

test("quenchChecks: без целей, вне дальности и при иммунной цели — живая", async () => {
  assert.equal(await quenched({ use: { targets: [] } }), null);
  assert.equal(await quenched({ use: { targets: [{ key: "t1", uuid: "T1", far: { d: 90, r: 30 } }] } }), null);
  const immune = { onUse: { targets: "selected", challenge: { statistic: "will", immunity: { slug: "x", scope: "slug" } } } };
  docs.set("T2", { id: "t2", actor: { items: [{ type: "effect", flags: { "pf2e-automato": { immunity: { slug: "x" } } } }] } });
  assert.equal(await quenched({ use: { rule: immune, targets: [{ key: "t2", uuid: "T2" }] } }), null);
  assert.notEqual(await quenched({ use: { rule: immune } }), null);
});

test("quenchChecks: цель Toolbelt без строки на карточке не считается", async () => {
  settings.useToolbeltTargetHelper = true;
  game.toolbelt.api = { targetHelper: { getMessageTargets: () => [docs.get("T1")] } };
  const ck = { onUse: { targets: "selected", check: { statistic: "will", rollerRole: "author" } } };
  assert.notEqual(await quenched({ use: { rule: ck } }), null);
  assert.equal(await quenched({ use: { rule: ck, targets: [] } }), null);
  delete game.toolbelt.api;
  settings.useToolbeltTargetHelper = false;
});

test("quenchChecks: сообщение активации без message.item — гаснет по общим правилам, предмет из снимка", async () => {
  const use = { activation: true, item: { uuid: "I1" } };
  assert.notEqual(await quenched({ item: null, use }), null);
  docs.set("I1", item(["aura"]));
  assert.equal(await quenched({ item: null, use }), null);
});

test("карточка: хук отрисовки гасит ссылку и у зрителя без владения, и у ГМа", async () => {
  delete hooks.renderChatMessageHTML;   // хуки других модулей из цепочки импортов
  init();
  const bind = hooks.renderChatMessageHTML.find((f) => f.name === "bind");
  for (const isOwner of [false, true]) {
    let replaced = null;
    const a = { ...check("will"), innerHTML: "Воля", replaceWith: (s) => { replaced = s; }, querySelector: () => null, closest: () => null };
    bind({ id: "x", flags: { "pf2e-automato": { use: { kind: "use", rule, targets: [{ key: "t1", uuid: "T1" }], state: {} } } }, item: item(), actor: { isOwner } },
      { querySelectorAll: (sel) => (sel.startsWith("a.inline-check") ? [a] : []), querySelector: () => null });
    await new Promise((r) => setImmediate(r));
    assert.ok(replaced, String(isOwner));
  }
});
