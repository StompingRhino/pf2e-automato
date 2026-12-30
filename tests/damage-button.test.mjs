import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.game ??= {};
const { damageButtons, ruleFormulas, normFormula, coveredByRule, hidesSpellDamage, isVariableTime, coreFormula, rolledCore, spellDamageDone, isDamageLink } = await import("../scripts/damage-button.mjs");
const link = (formula, text, damageRoll = formula) => ({ dataset: { formula, damageRoll }, textContent: text });
const U = () => "Урон";

test("damageButtons: одинаковая формула в разных абзацах — одна кнопка со всеми ссылками", () => {
  const [b] = damageButtons([link("{3d6[persistent,fire]}", "3d6"), link("{3d6[persistent,fire]}", "3d6")], U);
  assert.equal(b.links.length, 2);
});

test("damageButtons: подпись даёт label(a); повтор формулы — одна кнопка", () => {
  assert.deepEqual(damageButtons([link("1d6[fire]", "1d6 огонь")], U).map((b) => b.label), ["Урон"]);
  assert.deepEqual(damageButtons([link("1d6[fire]", "1d6 огонь"), link("1[fire]", " 1 огонь "), link("1d6[fire]", "1d6 огонь")], (a) => `Урон: ${a.textContent.trim()}`).map((b) => b.label), ["Урон: 1d6 огонь", "Урон: 1 огонь"]);
  assert.deepEqual(damageButtons([], U), []);
});

test("Пылающая колонна: урон опасной местности наносит зона правила — кнопка только основного урона, без подписи", () => {
  const rule = { onUse: { zone: { triggers: [{ on: "enter", apply: [{ to: "target", damage: { formula: "(2*floor((@actor.level-1)/3)+1)", damageType: "fire" } }] }] } } };
  const links = [link("{1d8[fire]}", "1d8 огонь", "(floor((@actor.level -1)/3)+1)d6[fire]"), link("{1[fire]}", "1 огонь", "(2*floor((@actor.level -1)/3)+1)[fire]")];
  assert.deepEqual(damageButtons(links, U, ruleFormulas(rule)).map((b) => b.label), ["Урон"]);
  assert.equal(ruleFormulas(undefined).size, 0);
  assert.equal(normFormula(" 2d6 + 1 [fire]"), "2d6+1");
});

const { persistentOf, degreeOfLabel, planPersistent } = await import("../scripts/damage-button.mjs");
const TYPES = new Set(["bleed", "fire", "mental"]);

test("persistentOf: только чистый продолжительный урон; смешанный и обычный — null", () => {
  assert.deepEqual(persistentOf("{1d4[persistent,bleed]}", TYPES), { formula: "1d4", damageType: "bleed" });
  assert.deepEqual(persistentOf("{(2d6)[persistent,mental]}", TYPES), { formula: "2d6", damageType: "mental" });
  assert.deepEqual(persistentOf("{1d6[bleed,persistent]}", TYPES), { formula: "1d6", damageType: "bleed" });
  assert.equal(persistentOf("{1d8[fire]}", TYPES), null);
  assert.equal(persistentOf("{2d6[fire],1d4[persistent,fire]}", TYPES), null);
  assert.equal(persistentOf("{1d4[persistent,banana]}", TYPES), null);
});

test("degreeOfLabel: метка абзаца ru/en; не метка — null", () => {
  const names = [["Критический провал", "critical Failure"], ["Провал", "failure"], ["Успех", "success"], ["Критический успех", "critical Success"]];
  assert.equal(degreeOfLabel("Критический провал", names), 0);
  assert.equal(degreeOfLabel(" Провал: ", names), 1);
  assert.equal(degreeOfLabel("Critical Failure", names), 0);
  assert.equal(degreeOfLabel("Эффект", names), null);
});

test("planPersistent: по степени абзаца — только цели с этим итогом, без итога — ждут; без степени или испытания — всем", () => {
  const list = [{ key: "a", r: { degree: 1 } }, { key: "b", r: { degree: 2 } }, { key: "c" }];
  const keys = (p) => [p.apply.map((t) => t.key), p.waiting.map((t) => t.key)];
  assert.deepEqual(keys(planPersistent(list, [1], true)), [["a"], ["c"]]);
  assert.deepEqual(keys(planPersistent(list, [1, 2], true)), [["a", "b"], ["c"]]);   // одна формула в двух абзацах
  assert.deepEqual(keys(planPersistent(list, null, true)), [["a", "b", "c"], []]);
  assert.deepEqual(keys(planPersistent(list, [1], false)), [["a", "b", "c"], []]);
});

test("attackStage: до попадания урона нет; после урона или атаки по единственной цели — атак нет; multiTarget", async () => {
  const { attackStage, multiTarget } = await import("../scripts/damage-button.mjs");
  assert.deepEqual(attackStage({ attacks: 0, hits: 0, damages: 0, multi: false }), { hideDamage: true, hideAttack: false });
  assert.deepEqual(attackStage({ attacks: 1, hits: 0, damages: 0, multi: false }), { hideDamage: true, hideAttack: true });
  assert.deepEqual(attackStage({ attacks: 1, hits: 1, damages: 0, multi: true }), { hideDamage: false, hideAttack: false });
  assert.deepEqual(attackStage({ attacks: 2, hits: 1, damages: 1, multi: true }), { hideDamage: false, hideAttack: true });
  assert.equal(attackStage({ attacks: 1, hits: 0, damages: 0, multi: false, unknown: 1 }).hideDamage, false);   // цель или КБ неизвестны
  assert.equal(multiTarget("1 or 2 creatures"), true);
  assert.equal(multiTarget("1 или 2 существа"), true);
  assert.equal(multiTarget("1 creature"), false);
  assert.equal(multiTarget(""), false);
});

test("шаг урона: перезарядка не кнопка урона; формулы сравниваются без типов; повторный урон у поддерживаемых и атак по нескольким целям", () => {
  const rech = { dataset: { damageRoll: "", formula: "1d4", flavor: "Recharge Spirit Breath" }, textContent: "1d4" };
  assert.deepEqual(damageButtons([link("{9d8[spirit]}", "9d8"), rech], U).map((b) => b.label), ["Урон"]);
  assert.equal(coreFormula("{6d8[fire]}"), "6d8");
  assert.equal(coreFormula("{(2d6 + 4)[slashing]}"), "2d6+4");
  // бросок pf2e: formula переведена («6d8 огонь + 2d6 холод»), части — в instances; сравниваем множества частей
  const roll = (...heads) => ({ formula: "6d8 огонь + 2d6 холод", instances: heads.map((h) => ({ head: { expression: h } })) });
  assert.equal(rolledCore(roll("6d8", "2d6")), coreFormula("{6d8[fire],2d6[cold]}"));
  assert.equal(rolledCore(roll("(2d6 + 4)")), coreFormula("{(2d6+4)[slashing]}"));
  assert.notEqual(rolledCore(roll("6d8")), coreFormula("{3d8[fire]}"));
  assert.equal(rolledCore(roll("9d8")), coreFormula("{9d8[spirit]}"));
  assert.equal(rolledCore(roll("2d6")), coreFormula("{2d6[precision,fire]}"));   // запятая внутри типов — не граница частей
  assert.notEqual(coreFormula("{6d8[fire]}"), coreFormula("3d8[fire]"));
  assert.equal(spellDamageDone({ damages: 1, sustained: false, multiAttack: false }), true);
  assert.equal(spellDamageDone({ damages: 0, sustained: false, multiAttack: false }), false);
  assert.equal(spellDamageDone({ damages: 2, sustained: true, multiAttack: false }), false);
  assert.equal(spellDamageDone({ damages: 1, sustained: false, multiAttack: true }), false);
});

test("isDamageLink: @Damage и [[/r]] с типом — урон; голый [[/r 1d4]] (длительность, раунды, перезарядка) — нет", () => {
  const r = (formula, flavor) => ({ dataset: { damageRoll: "", formula, ...(flavor && { flavor }) } });
  assert.equal(isDamageLink({ dataset: { damageRoll: "1d8[healing]", formula: "{1d8[healing]}" } }), true);
  assert.equal(isDamageLink(r("2d6[fire]")), true);
  assert.equal(isDamageLink(r("{1d4}[persistent,bleed]")), true);
  assert.equal(isDamageLink(r("1d4", "hours")), false);            // Летаргический яд: «1d4 часа»
  assert.equal(isDamageLink(r("1d4", "Recharge Spirit Breath")), false);
  assert.deepEqual(damageButtons([r("1d4", "Lethargy Poison Duration")], U), []);
});

test("normFormula (А3): снимает внешние парные скобки; не ломает непарные (1d6)+(1d4) и (floor(...))d6", () => {
  assert.equal(normFormula("(1d8+2)[bludgeoning]"), "1d8+2");
  assert.equal(normFormula("((1d8 + 2))[bludgeoning]"), "1d8+2");
  assert.equal(normFormula("(1d6)+(1d4)[fire]"), "(1d6)+(1d4)");
  assert.equal(normFormula("(floor((@actor.level-1)/3)+1)d6[fire]"), "(floor((@actor.level-1)/3)+1)d6");
  // Обрушить нары: @Damage[(1d8+2)[bludgeoning]] совпадает с formula: "1d8+2" в правиле
  const rule = { onUse: { challenge: { byDegree: { failure: [{ to: "target", damage: { formula: "1d8+2", damageType: "bludgeoning", basic: true } }] } } } };
  const skip = ruleFormulas(rule);
  assert.equal(coveredByRule("(1d8+2)[bludgeoning]", skip), true);
  assert.deepEqual(damageButtons([link("{(1d8+2)[bludgeoning]}", "1d8+2", "(1d8+2)[bludgeoning]")], U, skip), []);
});

test("hidesSpellDamage (А4): скрывает кнопку pf2e только когда модуль сам наносит этот урон/лечение", () => {
  const mkSpell = (slug, kinds) => ({ type: "spell", slug, damageKinds: new Set(kinds) });
  // Сад исцеления: onUse.apply с healing
  const gardenRule = { onUse: { targets: "area", apply: [{ to: "target", damage: { formula: "(@item.rank)d4", damageType: "healing" } }] } };
  const gardenSpell = mkSpell("garden-of-healing", ["healing"]);
  assert.equal(hidesSpellDamage({ rule: gardenRule }, gardenSpell), true);
  assert.equal(hidesSpellDamage({ rule: gardenRule }, gardenSpell, { effect: "manual" }), true);
  assert.equal(hidesSpellDamage({ rule: gardenRule }, gardenSpell, { effect: "off" }), false);
  assert.equal(hidesSpellDamage({ rule: gardenRule, state: { yielded: true } }, gardenSpell), false);

  // Возложение рук: вариант Vs. Undead (damage) скрывает, вариант лечения (healing) НЕ скрывает
  const lohRule = { onUse: { targets: "selected", challenge: { byDegree: { failure: [{ to: "target", damage: { formula: "(@item.rank)d6", damageType: "vitality", basic: true } }] } }, apply: [{ to: "target", effect: { uuid: "x" } }] } };
  assert.equal(hidesSpellDamage({ rule: lohRule }, mkSpell("lay-on-hands", ["damage"])), true);
  assert.equal(hidesSpellDamage({ rule: lohRule }, mkSpell("lay-on-hands", ["damage"]), { challenge: "off" }), false);
  assert.equal(hidesSpellDamage({ rule: lohRule }, mkSpell("lay-on-hands", ["damage"]), { apply: "off" }), false);
  assert.equal(hidesSpellDamage({ rule: lohRule }, mkSpell("lay-on-hands", ["healing"])), false);

  // Духовные узы (spirit-link): переносит ПЗ сам в builtin/spirit-link.mjs
  const sl = mkSpell("spirit-link", ["healing"]);
  assert.equal(hidesSpellDamage(null, sl), true);
  assert.equal(hidesSpellDamage(null, sl, { macro: "off" }), false);
  assert.equal(hidesSpellDamage(null, sl, {}, { spiritYielded: true }), false);
  assert.equal(hidesSpellDamage(null, sl, {}, { cast: false }), false);

  // Зона с уроном только на enter (Пылающая колонна / стена огня): начальный урон НЕ скрываем
  const zoneRule = { onUse: { targets: "area", zone: { triggers: [{ on: "enter", apply: [{ to: "target", damage: { formula: "2d6", damageType: "fire" } }] }] } } };
  assert.equal(hidesSpellDamage({ rule: zoneRule }, mkSpell("wall-of-fire", ["damage"])), false);
  // Весь урон — спасбросок зоны (Corrosive Muck): кнопка лишняя; есть испытание при сотворении — начальный урон остаётся
  const trig = { on: "enter", challenge: { statistic: "reflex", basic: true, damage: { formula: "8d6", damageType: "acid" } } };
  const muck = (extra) => ({ rule: { onUse: { targets: "area", zone: { triggers: [trig] }, ...extra } } });
  assert.equal(hidesSpellDamage(muck(), mkSpell("corrosive-muck", ["damage"])), true);
  assert.equal(hidesSpellDamage(muck(), mkSpell("corrosive-muck", ["damage"]), { zone: "off" }), false);
  assert.equal(hidesSpellDamage(muck({ challenge: { byDegree: {} } }), mkSpell("x", ["damage"])), false);

  // Только продолжительный урон (Grim Tendrils / Slashing Gust): основной урон НЕ скрываем
  const persRule = { onUse: { targets: "area", challenge: { byDegree: { failure: [{ to: "target", persistent: { formula: "1", damageType: "bleed" } }] } } } };
  assert.equal(hidesSpellDamage({ rule: persRule }, mkSpell("grim-tendrils", ["damage"])), false);

  // Обычные заклинания (Огненный шар / Излечение): кнопка pf2e остаётся
  assert.equal(hidesSpellDamage({ rule: { onUse: { targets: "area", challenge: { byDegree: {} } } } }, mkSpell("fireball", ["damage"])), false);
  assert.equal(hidesSpellDamage(null, mkSpell("heal", ["healing"])), false);
});

test("isVariableTime (А8): пробелы и дефисы в переменном времени сотворения", () => {
  for (const v of ["1 to 3", "1-to-3", "1–to–3", "1—to—3", "1 or 2", "1-or-2", "2 to 3", "1 - 3", "1–3", "1 до 3", "1 или 2"]) {
    assert.equal(isVariableTime(v), true, v);
  }
  for (const v of ["1", "2", "3", "10 minutes", "1 hour", "free", "reaction", "", null, undefined]) {
    assert.equal(isVariableTime(v), false, String(v));
  }
});
