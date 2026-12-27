import { test } from "node:test";
import assert from "node:assert/strict";

const settings = { "mode.challenge": "auto", "mode.effect": "auto", "mode.apply": "button", "mode.zone": "auto", "mode.macro": "auto", "mode.damageGate": "auto", useToolbeltTargetHelper: false };
const hooks = {};
globalThis.game = {
  settings: { get: (_m, k) => settings[k] }, modules: new Map(), messages: { contents: [], get: () => null }, scenes: [],
  user: { isGM: true }, i18n: { localize: (k) => ({ "PF2E.DamageLabel": "Урон", "PF2E.TraitFire": "огонь", "PF2E_AUTOMATO.chat.kind.healing": "Лечение", "PF2E_AUTOMATO.chat.kind.both": "Урон или лечение" })[k] ?? k, format: (k, d) => `${k}:${d.damageType}` }
};
globalThis.Hooks = { on: (n, fn) => (hooks[n] ??= []).push(fn), once: () => {} };
globalThis.CONFIG = { PF2E: { damageRollFlavors: { fire: "PF2E.TraitFire" }, damageTypes: {} } };
globalThis.canvas = {};
globalThis.MutationObserver = class { observe() {} };
globalThis.document = { createElement: () => ({ style: {}, dataset: {} }), addEventListener: () => {} };

const m = await import("../scripts/damage-button.mjs");
const { damageSummary, damageCaption, linkCaption, setText, labelSpellDamage, init } = m;

/* ---------- подпись урона ---------- */

const inst = (expression, type, kinds = ["damage"], persistent = false) => ({ head: { expression }, type, persistent, kinds: new Set(kinds) });
const typeText = (t, p) => (p ? `продолжительный ${t}` : t);

test("подпись: урон с видом, несколько через « + », лечение без вида, оба вида, без формулы", () => {
  assert.equal(damageCaption(damageSummary([inst("2d6", "fire")], typeText)), "Урон: 2d6 fire");
  assert.equal(damageCaption(damageSummary([inst("(2d6 + 4)", "cold"), inst("1d4", "fire", ["damage"], true)], typeText)), "Урон: (2d6 + 4) cold + 1d4 продолжительный fire");
  assert.equal(damageCaption(damageSummary([inst("(2d6 + 4)", "cold")], typeText)), "Урон: 2d6 + 4 cold");
  assert.equal(damageCaption(damageSummary([inst("2d6 + 4", "cold"), inst("1d4", "fire")], typeText)), "Урон: (2d6 + 4) cold + 1d4 fire");
  assert.equal(damageCaption(damageSummary([inst("2d4", "vitality", ["healing"])], typeText)), "Лечение: 2d4");
  assert.equal(damageCaption(damageSummary([inst("1d8", "vitality", ["damage", "healing"])], typeText)), "Урон или лечение: 1d8 vitality");
  assert.equal(damageCaption({ kind: "damage", text: "" }), "Урон");
  assert.equal(damageCaption({ kind: "healing", text: "" }), "Лечение");
});

test("linkCaption: формула ссылки через DamageRoll; непосчитанная — без формулы", () => {
  CONFIG.Dice = { rolls: [class DamageRoll { constructor(f) { if (f === "bad") throw new Error("x"); this.instances = [inst("3d6", "fire")]; } }] };
  const warn = console.warn; console.warn = () => {};
  assert.equal(linkCaption({ dataset: { formula: "{3d6[fire]}" } }), "Урон: 3d6 огонь");
  assert.equal(linkCaption({ dataset: { formula: "{(@item.rank)d4[healing]}" } }), "Лечение");
  assert.equal(linkCaption({ dataset: { formula: "bad" } }), "Урон");
  console.warn = warn;
});

const button = () => {
  const text = { nodeType: 3, textContent: "Бросить урон" }, icon = { nodeType: 1, textContent: "" };
  return { childNodes: [icon, text], append: () => assert.fail("текст есть"), icon, text };
};

test("setText: меняется только текст, вложенный значок остаётся", () => {
  const b = button();
  setText(b, "Урон: 2d6 огонь");
  assert.deepEqual(b.childNodes, [b.icon, b.text]);
  assert.equal(b.text.textContent, "Урон: 2d6 огонь");
});

test("кнопка заклинания: формула из getDamage; не посчитать — «Урон»/«Лечение»; чужому не подписываем", async () => {
  const render = async (getDamage, { isOwner = true, kinds = ["damage"] } = {}) => {
    const b = button();
    await labelSpellDamage({ item: { type: "spell", damageKinds: new Set(kinds), getDamage }, actor: { isOwner } }, { querySelectorAll: () => [b] });
    return b.text.textContent;
  };
  const roll = async () => ({ template: { damage: { roll: { instances: [inst("6d6", "fire")] } } } });
  assert.equal(await render(roll), "Урон: 6d6 огонь");
  assert.equal(await render(async () => null), "Урон");
  assert.equal(await render(async () => null, { kinds: ["healing"] }), "Лечение");
  assert.equal(await render(roll, { isOwner: false }), "Бросить урон");
});

test("кнопки модуля под карточкой: «Урон: формула» и «Наложить продолжительный урон: {формула}»", () => {
  CONFIG.Dice = { rolls: [class DamageRoll { constructor() { this.instances = [inst("3d6", "fire")]; } }] };
  CONFIG.PF2E.damageTypes = { fire: "PF2E.TraitFire" };
  delete hooks.renderChatMessageHTML;
  init();
  let box = null;
  const format = game.i18n.format;
  game.i18n.format = (k, d) => (k.endsWith("persistent.button") ? `Наложить продолжительный урон: ${d.formula}` : format(k, d));
  document.createElement = () => ({ style: {}, dataset: {}, children: [], append(b) { this.children.push(b); }, addEventListener() {} });
  const link = (formula) => ({ dataset: { formula, damageRoll: formula }, textContent: "x", closest: () => null, replaceWith() {}, after() {} });
  const card = { querySelectorAll: () => [link("{3d6[fire]}"), link("{1d4[persistent,fire]}")], querySelector: () => null, after: (b) => { box = b; } };
  const html = { querySelector: (s) => (s === ".chat-card" ? card : null), querySelectorAll: () => [], contains: () => false };
  hooks.renderChatMessageHTML.find((f) => f.name === "bind")({ id: "y", flags: {}, item: { type: "action", system: {} }, actor: { isOwner: true } }, html);
  assert.deepEqual(box.children.map((b) => b.textContent), ["Урон: 3d6 огонь", "Наложить продолжительный урон: 1d4 огонь"]);
  game.i18n.format = format;
});

test("lang: подпись продолжительного урона несёт формулу в обеих локалях", async () => {
  const { readFileSync } = await import("node:fs");
  for (const lang of ["ru", "en"]) assert.match(readFileSync(new URL(`../lang/${lang}/chat.json`, import.meta.url), "utf8"), /"button": "[^"]*\{formula\}"/);
});

test("карточка заклинания: системная кнопка переподписана при отрисовке", async () => {
  delete hooks.renderChatMessageHTML;
  init();
  const b = button();
  const html = { querySelector: (s) => (s.includes(".paf-damage-box") ? {} : null), querySelectorAll: (s) => (s === "button[data-action='spell-damage']" ? [b] : []), contains: () => false };
  const item = { type: "spell", system: {}, damageKinds: new Set(["damage"]), getDamage: async () => ({ template: { damage: { roll: { instances: [inst("6d6", "fire")] } } } }) };
  hooks.renderChatMessageHTML.find((f) => f.name === "bind")({ id: "z", flags: {}, item, actor: { isOwner: true } }, html);
  await new Promise((r) => setImmediate(r));
  assert.equal(b.text.textContent, "Урон: 6d6 огонь");
});

const spellButton = (instances, over = {}) => {
  const b = button();
  const item = { type: "spell", damageKinds: new Set(["damage"]), getDamage: async () => ({ template: { damage: { roll: { instances } } } }), ...over };
  return labelSpellDamage({ item, actor: { isOwner: true } }, { querySelectorAll: () => [b] }).then(() => b);
};

test("кнопка заклинания: берётся вариант сообщения, а не original", async () => {
  const original = { getDamage: async () => ({ template: { damage: { roll: { instances: [inst("1d8", "fire")] } } } }) };
  assert.equal((await spellButton([inst("3d8", "fire")], { original })).text.textContent, "Урон: 3d8 огонь");
});

test("кнопка заклинания: продолжительный урон называется системной строкой, untyped — без вида, bleed — без «продолжительный»", async () => {
  CONFIG.PF2E.damageRollFlavors.bleed = "кровотечение";
  const b = await spellButton([inst("2d6", "untyped"), inst("1d4", "fire", ["damage"], true), inst("1d6", "bleed", ["damage"], true)]);
  assert.equal(b.text.textContent, "Урон: 2d6 + 1d4 PF2E.Damage.RollFlavor.persistent:огонь + 1d6 кровотечение");
});

test("кнопка заклинания: скрытые кнопки не считаются; вложенный значок остаётся на месте", async () => {
  let calls = 0;
  const b = button();
  const item = { type: "spell", getDamage: async () => { calls++; return null; } };
  const shown = labelSpellDamage({ item, actor: { isOwner: true } }, { querySelectorAll: () => [b] });
  b.hidden = true;   // bind прячет после вызова
  await shown;
  assert.equal(calls, 0);
  assert.equal(b.text.textContent, "Бросить урон");
  const visible = await spellButton([inst("6d6", "fire")]);
  assert.deepEqual(visible.childNodes, [visible.icon, visible.text]);
  assert.equal(visible.icon.textContent, "");
});
