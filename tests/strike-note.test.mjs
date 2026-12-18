import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.game ??= {};
const { linkedNoteChecks } = await import("../scripts/strike-link.mjs");
const { markNoteChecks } = await import("../scripts/damage-gate.mjs");

const mk = (name, slug) => ({ name, system: { slug }, type: "action" });
const items = [mk("Paralysis", "paralysis"), mk("Grab", "grab"), mk("Other", "other")];
const strike = { actor: { items }, system: { attackEffects: { value: ["paralysis", "grab"] } } };
const linked = (i) => (i.name === "Paralysis" ? { rule: { onEvent: [{ challenge: { statistic: "fortitude" } }] } } : null);

test("linkedNoteChecks: только способности из attackEffects, которые модуль ведёт сам, с их статистикой", () => {
  assert.deepEqual(linkedNoteChecks(strike, linked), [{ name: "Paralysis", statistic: "fortitude" }]);
  assert.deepEqual(linkedNoteChecks(strike, () => null), []);   // режим off / уступка: strikeLinked = null — ничего не прячем
  assert.deepEqual(linkedNoteChecks({ actor: { items }, system: {} }, linked), []);
});

const a = (stat) => { const cls = new Set(); return { dataset: { stat }, cls, classList: { add: (c) => cls.add(c) } }; };
const li = (name, anchors) => ({ querySelector: () => ({ textContent: ` ${name} ` }), querySelectorAll: (sel) => anchors.filter((x) => sel.includes(`"${x.dataset.stat}"`)) });

test("markNoteChecks: по названию в strong и статистике; чужие проверки заметки и чужие заметки не трогаются", () => {
  const fort = a("fortitude"), med = a("medicine"), other = a("fortitude");
  const html = { querySelectorAll: () => [li("Paralysis", [fort, med]), li("Grab", [other])] };
  markNoteChecks(html, [{ name: "Paralysis", statistic: "fortitude" }]);
  assert.deepEqual([fort.cls.has("paf-check-text"), med.cls.has("paf-check-text"), other.cls.has("paf-check-text")], [true, false, false]);
});

test("markNoteChecks: без пар (режим off/уступка) класса нет", () => {
  const fort = a("fortitude");
  markNoteChecks({ querySelectorAll: () => [li("Paralysis", [fort])] }, linkedNoteChecks(strike, () => null));
  assert.equal(fort.cls.size, 0);
});

test("А15 linkedNoteChecks: явный onEvent (attack-roll / damage-roll с challenge) на способности или на самом Ударе гасит дубль @Check", async (t) => {
  const settings = { "mode.challenge": "auto", "mode.effect": "auto", yieldToAutomations: false };
  const prev = globalThis.game;
  t.after(() => { globalThis.game = prev; });
  globalThis.game = { settings: { get: (_m, k) => settings[k] }, modules: { get: () => null } };
  const { MOD } = await import("../scripts/util.mjs");
  const { validateRule } = await import("../scripts/rules.mjs");

  const mkItem = (name, slug, rule, type = "action") => ({
    name, slug, type, system: { slug, actionType: { value: "passive" }, frequency: null, description: { value: "" } },
    flags: rule ? { [MOD]: { rule: validateRule(rule).rule } } : {}
  });
  const bite = mkItem("Греховный укус", "sinful-bite", {
    v: 1, onEvent: [{ on: "attack-roll", side: "self", when: ["target", "item:attack-effect:sinful-bite", { or: ["outcome:success", "outcome:criticalSuccess"] }], challenge: { statistic: "will", dc: { value: 22 }, byDegree: { failure: [{ to: "target", condition: { slug: "stupefied", value: 1 } }] } } }]
  });
  const creep = mkItem("Rust Creep", "rust-creep", {
    v: 1, onEvent: [{ on: "damage-roll", side: "self", when: ["target", "item:attack-effect:rust-creep"], challenge: { statistic: "fortitude", dc: { value: 20 }, byDegree: { failure: [{ to: "target", condition: { slug: "sickened", value: 1 } }] } } }]
  });
  const turnOnly = mkItem("Turn Aura", "turn-aura", {
    v: 1, onEvent: [{ on: "turn-end", side: "self", challenge: { statistic: "reflex", dc: { value: 18 }, byDegree: { failure: [{ to: "target", condition: { slug: "clumsy", value: 1 } }] } } }]
  });
  const poison = mkItem("Lethargy Poison", "lethargy-poison", null);
  const crossbow = {
    name: "Hand Crossbow", slug: "hand-crossbow", type: "melee",
    system: { attackEffects: { value: ["sinful-bite", "rust-creep", "turn-aura", "lethargy-poison"] } },
    flags: { [MOD]: { rule: validateRule({ v: 1, onEvent: [{ on: "damage-roll", side: "self", when: ["target", "item:attack-effect:lethargy-poison"], challenge: { statistic: "fortitude", dc: { value: 18 }, byDegree: { failure: [{ to: "target", condition: { slug: "slowed", value: 1 } }] } } }] }).rule } }
  };
  const actor = { items: [bite, creep, turnOnly, poison, crossbow], itemTypes: { melee: [crossbow] } };
  for (const it of actor.items) it.actor = actor;

  assert.deepEqual(linkedNoteChecks(crossbow), [
    { name: "Греховный укус", statistic: "will" },
    { name: "Rust Creep", statistic: "fortitude" },
    { name: "Lethargy Poison", statistic: "fortitude" }
  ]);
  settings["mode.challenge"] = "off";
  assert.deepEqual(linkedNoteChecks(crossbow), [], "при выключенном mode.challenge дублирующую кнопку не гасим");
});
