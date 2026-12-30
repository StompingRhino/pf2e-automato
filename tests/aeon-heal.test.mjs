import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let wb = null;   // значение настройки Workbench; null — модуля нет
globalThis.game = {
  modules: { get: (id) => (id === "xdy-pf2e-workbench" && wb != null ? { active: true } : undefined) },
  settings: { get: (_, k) => (k === "autoRemoveDyingAtGreaterThanZeroHP" ? wb : undefined) },
  pf2e: { ConditionManager: { getCondition: (slug) => ({ toObject: () => ({ type: "condition", system: { slug, value: { value: 1 } } }) }) } },
  i18n: { localize: (k) => k, format: (k) => k }
};
globalThis.foundry = { utils: { mergeObject: (a, b) => ({ ...a, ...b }), deepClone: structuredClone, getProperty: () => undefined, setProperty: () => {} } };
const { SLUG, minutesPassed, onTime } = await import("../scripts/builtin/aeon-heal.mjs");
const { queue } = await import("../scripts/util.mjs");

const later = () => new Promise((r) => setTimeout(r, 5));
const mk = (value, { max = 51, invested = true, slug = SLUG, isDead = false, unrecoverable = 0, conditions = [] } = {}) => {
  const a = { uuid: `Actor.${Math.random()}`, type: "character", hitPoints: { value, max, unrecoverable }, isDead, opts: [], removed: [], items: [] };
  a.itemTypes = { equipment: [{ slug, isInvested: invested }], effect: [], condition: conditions.map((s, i) => ({ id: `c${i}`, slug: s, active: true, isLocked: false, _source: { system: { value: { value: s === "dying" ? 1 : null } } }, system: { value: { value: s === "dying" ? 1 : null } } })) };
  a.update = async (d, o) => { await later(); a.opts.push(o); a.hitPoints.value = d["system.attributes.hp.value"]; };
  a.decreaseCondition = async (c) => { a.removed.push(c.slug); a.itemTypes.condition = a.itemTypes.condition.filter((x) => x !== c); };
  a.createEmbeddedDocuments = async (_, docs) => docs.map((d) => { const c = { id: `n${Math.random()}`, slug: d.system.slug, system: d.system, _source: d }; a.itemTypes.condition.push(c); return c; });
  return a;
};
const slugs = (a) => a.itemTypes.condition.map((c) => c.slug);

test("minutesPassed: границы минут; мелкие шаги дают столько же, сколько один большой; назад — 0", () => {
  assert.equal(minutesPassed(600, 600), 10);
  let n = 0;
  for (let t = 6; t <= 600; t += 6) n += minutesPassed(t, 6);
  assert.equal(n, 10);
  assert.equal(minutesPassed(59, 6), 0);
  assert.equal(minutesPassed(0, -600), 0);
  assert.equal(minutesPassed(-30, 60), 1);   // мировое время бывает отрицательным: floor, не trunc
});

test("onTime: 1 ПЗ за минуту до максимума без невосстановимых; не вложен, другой камень, мёртв — ничего", async () => {
  const leo = mk(46), full = mk(51), lost = mk(40, { unrecoverable: 10 }), off = mk(10, { invested: false }), other = mk(10, { slug: "aeon-stone-dusty-rose-prism" }), dead = mk(0, { isDead: true });
  const all = [leo, full, lost, off, other, dead];
  await onTime(180, 180, all);
  assert.deepEqual(all.map((a) => a.hitPoints.value), [49, 51, 41, 10, 10, 0]);
  assert.deepEqual(leo.opts, [{ damageTaken: -3 }]);
  await onTime(3780, 3600, all);
  assert.equal(leo.hitPoints.value, 51);
  assert.equal(full.opts.length, 0);
});

test("onTime: одна очередь с остальными записями модуля — ни тики, ни параллельный урон не теряются", async () => {
  const a = mk(40);
  await Promise.all([
    onTime(60, 60, [a]),
    queue(`actor:${a.uuid}`, async () => { const v = a.hitPoints.value; await a.update({ "system.attributes.hp.value": v - 10 }); }),
    onTime(120, 60, [a])
  ]);
  assert.equal(a.hitPoints.value, 32);
});

test("onTime с 0 ПЗ: снимает «При смерти» и «Без сознания», даёт «Ранен»; Workbench делает это сам — уступаем", async () => {
  wb = null;
  const dying = mk(0, { conditions: ["dying", "unconscious"] }), stable = mk(0, { conditions: ["unconscious"] }), asleep = mk(20, { conditions: ["unconscious"] });
  await onTime(60, 60, [dying, stable, asleep]);
  assert.deepEqual([dying, stable, asleep].map((a) => a.hitPoints.value), [1, 1, 21]);
  assert.deepEqual(slugs(dying), ["wounded"]);
  assert.deepEqual(slugs(stable), []);
  assert.deepEqual(slugs(asleep), ["unconscious"]);   // спит не из-за 0 ПЗ
  for (const [v, removed] of [["removeForCharacters", []], ["no", ["dying", "unconscious"]]]) {
    wb = v;
    const a = mk(0, { conditions: ["dying", "unconscious"] });
    await onTime(60, 60, [a]);
    assert.deepEqual(a.removed, removed, v);
  }
  wb = null;
});

test("хук часов подключён", () => {
  assert.match(readFileSync(new URL("../scripts/builtin/index.mjs", import.meta.url), "utf8"), /Hooks\.on\("updateWorldTime", \(now, dt\) => \{ if \(isActiveGM\(\) && modeOf\("healTime"\) !== "off"\) aeonHeal\.onTime\(now, dt\)/);
});
