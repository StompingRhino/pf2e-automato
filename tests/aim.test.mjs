// Мишень на карточке и переброс после «уже действует»: saves.aimable, runChallenge({ keys }), recordResult.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.foundry ??= { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) }, utils: { getProperty: (o, p) => p.split(".").reduce((a, k) => a?.[k], o), mergeObject: Object.assign, deepClone: structuredClone } };
const { MOD } = await import("../scripts/util.mjs");
const { aimable, recordResult, runChallenge } = await import("../scripts/saves.mjs");
const SET = { "mode.macro": "off", "mode.apply": "auto", "mode.challenge": "auto", "mode.effect": "auto", "mode.damage": "off", "mode.reaction": "off", useToolbeltTargetHelper: false, resumeMinutes: 30 };
const setDeep = (o, p, v) => { const k = p.split("."), l = k.pop(), at = k.reduce((a, x) => (a[x] ??= {}), o); if (l.startsWith("-=")) delete at[l.slice(2)]; else at[l] = v; };

function world(uu, m) {
  const cm = { getCondition: () => ({ toObject: () => ({ name: "frightened", type: "condition", system: { slug: "frightened", value: { isValued: true, value: 1 } } }) }), updateConditionValue: async (id, a, v) => { a.items.find((i) => i.id === id).system.value.value = v; } };
  const whispers = [];
  Object.assign(globalThis, {
    game: { user: { isActiveGM: true, isGM: true, id: "gm", can: () => true }, users: { activeGM: { id: "gm" } }, scenes: { contents: [] }, combats: [], settings: { get: (_, k) => SET[k] }, i18n: { localize: (k) => k, format: (k) => k }, modules: { get: () => null }, messages: { get: (id) => (id === "M" ? m : undefined), has: (id) => id === "M", contents: [m] }, pf2e: { ConditionManager: cm } },
    ui: { notifications: { warn() {}, info() {} } }, ChatMessage: { create: async () => whispers.push(1), getWhisperRecipients: () => [{ id: "gm" }] },
    fromUuid: async (u) => uu.get(u) ?? null, fromUuidSync: (u) => uu.get(u) ?? null, Hooks: { on() {}, callAll() {} }
  });
  return whispers;
}
const by = (value) => [{ to: "target", condition: { slug: "frightened", value, policy: "max" } }];
const msg = (targets) => { const m = { id: "M", flags: { [MOD]: { use: { kind: "use", dc: 20, item: null, actor: "A", createdAt: Date.now(), targets, rule: { onUse: { targets: "selected", challenge: { statistic: "will", dc: { value: 20 }, byDegree: { failure: by(1), criticalFailure: by(3) } } } }, state: {} } } }, async update(d) { for (const [k, v] of Object.entries(d)) setDeep(m, k, v); } }; return m; };

test("aimable: не на зонах, служебных карточках, проверках автора и после общего броска", () => {
  const use = (o = {}, s = {}, ch = {}) => ({ kind: "use", rule: { onUse: { targets: "selected", challenge: ch, ...o } }, state: s });
  assert.equal(aimable(use(), "auto"), true);
  assert.equal(aimable(use(), "off"), false);
  for (const s of [{ event: "x" }, { counter: {} }, { awaitingActions: true }, { yielded: "m" }]) assert.equal(aimable(use({}, s), "auto"), false, JSON.stringify(s));
  assert.equal(aimable(use({ zone: {} }), "auto"), false);
  assert.equal(aimable(use({ check: {} }), "auto"), false);
  assert.equal(aimable(use({ targets: "area" }), "auto"), false);
  assert.equal(aimable(use({ targets: "area" }, { area: { keys: [] } }), "auto"), true);
  assert.equal(aimable(use({}, { challenge: { results: { a: {} } } }, { oneRoll: true }), "auto"), false);
});

test("переброс после «уже действует» применяет новую степень без предупреждения", async () => {
  const items = [], a = { uuid: "Act", name: "n", items, get itemTypes() { return { condition: items, effect: [] }; }, getActiveTokens: () => [], createEmbeddedDocuments: async () => [] };
  items.push({ id: "c", uuid: "C", type: "condition", slug: "frightened", isLocked: false, system: { value: { value: 1, isValued: true } }, flags: {} });
  const m = msg([{ key: "t1", uuid: "T1" }]), ch = () => m.flags[MOD].use.state.challenge;
  const whispers = world(new Map([["T1", { id: "t1", name: "t", uuid: "T1", actor: a }], ["A", { uuid: "A", name: "o", items: [] }]]), m);
  await recordResult("M", "t1", { degree: 1, total: 15, rollMessageId: "r1" });
  assert.deepEqual(ch().applied.t1.ops.map((o) => o.op), ["kept"]);
  await recordResult("M", "t1", { degree: 0, total: 3, rollMessageId: "r2", isReroll: true });
  assert.deepEqual([items[0].system.value.value, ch().results.t1.changedAfterApply, ch().applied.t1.ops.map((o) => o.op), whispers.length], [3, false, ["raised"], 0]);
});

test("мишень бросает только за добавленных: удержанный бросок прежней цели не повторяется", async () => {
  const rolled = [], npc = (id) => ({ id, name: id, uuid: id, actor: { uuid: `A.${id}`, name: id, items: [], hasPlayerOwner: false, getActiveTokens: () => [], getStatistic: () => ({ check: { roll: async (p) => { rolled.push(id); p.callback(null, null, { id: "held", flags: { [MOD]: { gate: { hold: "reroll" } } } }); return { degreeOfSuccess: 1, total: 9, dice: [] }; } } }) } });
  const m = msg([{ key: "t1", uuid: "t1" }, { key: "t2", uuid: "t2" }]);
  world(new Map([["t1", npc("t1")], ["t2", npc("t2")]]), m);
  await runChallenge(m, { keys: ["t1"] });
  await runChallenge(m, { keys: ["t2"] });
  assert.deepEqual(rolled, ["t1", "t2"]);
});
