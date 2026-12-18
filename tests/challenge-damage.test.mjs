import test from "node:test";
import assert from "node:assert/strict";
globalThis.foundry ??= { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) } };
const { validateRule, challengeSteps, allChallengeSteps } = await import("../scripts/rules.mjs");
const { ruleToForm, formToRule } = await import("../scripts/sheet.mjs");
const { fieldKit } = await import("../scripts/workshop/fields.mjs");
const { summaries, story, basicDegDamage } = await import("../scripts/workshop/automation.mjs");
const { ruleDamageSteps, hidesSpellDamage } = await import("../scripts/damage-button.mjs");
const { ruleDealsDamage } = await import("../scripts/builtin/basic-damage.mjs");
const { areaSettled } = await import("../scripts/area-cleanup.mjs");
const { ruleParts } = await import("../scripts/badge.mjs");

const barrelRule = {
  v: 1,
  label: "Огненная бочка",
  onUse: {
    targets: "area",
    challenge: {
      statistic: "reflex",
      dc: { value: 16 },
      basic: true,
      damage: { formula: "2d6", damageType: "fire" },
      byDegree: {
        criticalFailure: [{ to: "target", persistent: { formula: "1d4", damageType: "fire" } }]
      }
    },
    apply: []
  }
};

test("validateRule: challenge.damage валиден при basic:true и отклоняется при basic:false или healing", () => {
  const ok = validateRule(barrelRule);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual(ok.rule.onUse.challenge.damage, { formula: "2d6", damageType: "fire" });

  // пробелы в формуле нормализуются
  const spaced = validateRule({ ...barrelRule, onUse: { ...barrelRule.onUse, challenge: { ...barrelRule.onUse.challenge, damage: { formula: " 2d6 + 3 ", damageType: "fire" } } } });
  assert.equal(spaced.ok, true);
  assert.equal(spaced.rule.onUse.challenge.damage.formula, "2d6+3");

  // при basic:false — ошибка
  const nonBasic = validateRule({ ...barrelRule, onUse: { ...barrelRule.onUse, challenge: { ...barrelRule.onUse.challenge, basic: false } } });
  assert.equal(nonBasic.ok, false);

  // healing не допускается как базовый урон спасброска
  const heal = validateRule({ ...barrelRule, onUse: { ...barrelRule.onUse, challenge: { ...barrelRule.onUse.challenge, damage: { formula: "2d6", damageType: "healing" } } } });
  assert.equal(heal.ok, false);
});

test("challengeSteps / allChallengeSteps: разворачивает базовый урон в success, failure, criticalFailure, но не в criticalSuccess", () => {
  const ch = validateRule(barrelRule).rule.onUse.challenge;
  assert.deepEqual(challengeSteps(ch, "criticalSuccess"), []);
  assert.deepEqual(challengeSteps(ch, "success"), [{ to: "target", damage: { formula: "2d6", damageType: "fire", basic: true } }]);
  assert.deepEqual(challengeSteps(ch, "failure"), [{ to: "target", damage: { formula: "2d6", damageType: "fire", basic: true } }]);
  assert.deepEqual(challengeSteps(ch, "criticalFailure"), [
    { to: "target", damage: { formula: "2d6", damageType: "fire", basic: true } },
    { to: "target", persistent: { formula: "1d4", damageType: "fire" } }
  ]);
  assert.equal(allChallengeSteps(ch).length, 2);
});

test("sheet ruleToForm <-> formToRule: challenge.damage сохраняется без потерь и сбрасывается при basic:false", () => {
  const f = ruleToForm(validateRule(barrelRule).rule);
  assert.equal(f.ch.basic, true);
  assert.equal(f.ch.dmgFormula, "2d6");
  assert.equal(f.ch.dmgType, "fire");
  const back = formToRule(f);
  const v = validateRule(back);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.deepEqual(v.rule.onUse.challenge.damage, { formula: "2d6", damageType: "fire" });
  assert.deepEqual(v.rule.onUse.challenge.byDegree.success, undefined);
  assert.deepEqual(v.rule.onUse.challenge.byDegree.failure, undefined);

  // Снятие basic не оставляет невалидный damage в правиле
  f.ch.basic = false;
  const off = validateRule(formToRule(f));
  assert.equal(off.ok, true, JSON.stringify(off.errors));
  assert.equal(off.rule.onUse.challenge.damage, undefined);
});

test("workshop rollFieldsOf + basicDegDamage + summaries + story: урон расписан по степеням", () => {
  const { rollFieldsOf } = fieldKit((k) => k, { damageLabel: (v) => v });
  const f = ruleToForm(validateRule(barrelRule).rule);
  const fieldsOn = rollFieldsOf("f", f, { mode: "save" });
  assert.ok(fieldsOn.some((x) => x.path === "f.ch.dmgFormula"));
  assert.ok(fieldsOn.some((x) => x.path === "f.ch.dmgType"));

  const fieldsOff = rollFieldsOf("f", { ...f, ch: { ...f.ch, basic: false } }, { mode: "save" });
  assert.equal(fieldsOff.some((x) => x.path === "f.ch.dmgFormula"), false);

  const env = {
    t: (k) => k,
    statLabel: (s) => s,
    damageLabel: (d) => d,
    conditionLabel: (s) => s,
    uuidName: () => "",
    area: { shape: "burst", size: 10 }
  };
  assert.equal(basicDegDamage(f.ch, "criticalSuccess", env), null);
  assert.equal(basicDegDamage(f.ch, "success", env), "2d6 · fire (×½)");
  assert.equal(basicDegDamage(f.ch, "failure", env), "2d6 · fire");
  assert.equal(basicDegDamage(f.ch, "criticalFailure", env), "2d6 · fire (×2)");

  const sum = summaries(f, env);
  assert.ok(sum.roll.includes("2d6 · fire"));
  const st = story(f, env);
  const byDeg = Object.fromEntries(st.degrees.map((d) => [d.deg, d.text]));
  assert.equal(byDeg.criticalSuccess, undefined);
  assert.equal(byDeg.success, "2d6 · fire (×½)");
  assert.equal(byDeg.failure, "2d6 · fire");
  assert.equal(byDeg.criticalFailure, "2d6 · fire (×2), 1d4 · fire");
});

test("damage-button, basic-damage, area-cleanup, badge: распознают challenge.damage", () => {
  const rule = validateRule(barrelRule).rule;
  assert.equal(ruleDealsDamage(rule), true);
  assert.ok(ruleDamageSteps(rule).some((s) => s.formula === "2d6" && s.type === "fire"));
  assert.equal(ruleDamageSteps(rule, { challenge: "off" }).some((s) => s.formula === "2d6"), false);
  assert.equal(hidesSpellDamage({ rule, state: {} }, { system: { damage: { a: { kinds: new Set(["damage"]) } } } }), true);
  assert.ok(ruleParts(rule, (k) => k).includes("sheet.badge.states"));

  // areaSettled ждёт применения базового урона на успехе (degree=2), даже если byDegree.success пуст
  const use = {
    rule,
    state: { area: { keys: ["t1"] }, challenge: { results: { t1: { degree: 2 } }, applied: {} } }
  };
  assert.equal(areaSettled(use, { targets: ["t1"], resolved: true }), false);
  use.state.challenge.applied.t1 = { degree: 2 };
  assert.equal(areaSettled(use, { targets: ["t1"], resolved: true }), true);
});
