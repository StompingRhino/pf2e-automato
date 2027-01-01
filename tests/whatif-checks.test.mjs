// «А что, если?»: Стихийный взрыв и действия против СЛ цели — холостой бросок без побочных эффектов.
import { test } from "node:test";
import assert from "node:assert/strict";

const warns = [], real = [], uses = [];
let limits = "on";
globalThis.ui = { windows: {}, notifications: { warn: (m) => warns.push(m), error: (m) => warns.push(m), info() {} } };
const user = { isGM: true, targets: new Set() };
const attackRule = async (mark, mod) => game.pf2e.Check.roll({ totalModifier: mod, modifiers: [] }, { options: new Set([mark]), dc: { value: 20 } });
const actions = new Map(), mkAction = (slug, difficultyClass, more = {}) => actions.set(slug, {
  slug, difficultyClass, statistic: "athletics", ...more,
  use: async (o) => { uses.push({ slug, ...o }); return (await game.pf2e.Check.roll({ totalModifier: 9 }, { options: new Set(o.rollOptions), dc: { value: 19 } })) == null ? [] : [{}]; }
});
mkAction("grapple", "fortitude"); mkAction("demoralize", "will", { statistic: "intimidation" });
mkAction("make-an-impression", "will", { statistic: "diplomacy" });
mkAction("escape", "athletics"); mkAction("climb", undefined); mkAction("aid", { value: 15 });
mkAction("create-a-diversion", "perception", { variants: new Map([["trick", 1], ["gesture", 1]]) });

const blastLog = [];
class Blast {
  constructor(actor) {
    this.actor = actor;
    this.item = { system: { traits: { value: [] } } };
    this.infusion = null;
    const stat = { label: "Impulse", check: {}, extend: () => ({ roll: (p) => { blastLog.push(p); return attackRule(p.extraRollOptions.at(-1), 12); } }) };
    this.statistic = stat;
    this.configs = [{ element: "fire", range: { max: 30 }, damageTypes: [{ value: "fire", selected: true }], maps: { melee: { map1: "+7 (МШАА −4)" }, ranged: { map1: "+7 (MAP -5)" } } }];
  }
  async attack(e) {
    if (this.actor.getActiveTokens(true, false).length) throw new Error("pf2e измерил бы дальность сам");
    return this.statistic.extend({}).roll({ target: null, token: null, extraRollOptions: ["action:elemental-blast"], mapIncreases: e.mapIncreases, melee: e.melee });
  }
}
globalThis.game = {
  user, settings: { get: (_m, k) => (k === "whatif.odds" ? "vague" : limits) }, i18n: { localize: (k) => k, format: (k) => k, has: () => false },
  modules: new Map(), keyboard: { isModifierActive: () => false },
  pf2e: { actions, ElementalBlast: Blast, Check: { roll: async (_c, ctx) => { real.push(ctx); return {}; } } }
};
globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} } }, abstract: { TypeDataModel: class {} }, canvas: {} };
globalThis.CONFIG = {};
globalThis.canvas = { ready: true, scene: {}, grid: { isSquare: true }, tokens: { controlled: [] } };

const checkHook = await import("../scripts/builtin/check-hook.mjs");
checkHook.install();
const { actionRef, blastRef, noteWorkbench, parseMacro, textRef, workbenchRef } = await import("../scripts/whatif-checks.mjs");
const { textCheck } = await import("../scripts/builtin/maneuver-gate.mjs");

const mkDoc = (actor, dist, size = "med") => ({ name: "враг", actor: { size, ...actor }, object: { dist, scene: canvas.scene } });
const mkActor = (hands = 1) => {
  const token = { object: { scene: canvas.scene, distanceTo: (t) => t.dist } };
  const actor = { id: "h", uuid: "A.h", size: "med", handsFree: hands, items: [], system: { actions: [] }, attributes: { reach: { base: 5 } }, getReach: () => 5,
    rollOptions: { all: { "self:effect:kinetic-aura": true } }, getStatistic: () => ({}), getActiveTokens: () => [token] };
  return actor;
};

test("группа действий: только СЛ у цели; escape, навык без СЛ цели и несколько вариантов без выбора — нет", () => {
  const actor = mkActor();
  for (const slug of ["grapple", "demoralize"]) assert.ok(actionRef(actor, slug), slug);
  for (const slug of ["escape", "climb", "aid", "create-a-diversion", "nothing"]) assert.equal(actionRef(actor, slug), null, slug);
  assert.ok(actionRef(actor, "create-a-diversion", "trick"));
  assert.deepEqual(parseMacro("game.pf2e.actions.createADiversion({ event: event, variant: 'gesture' });"), ["create-a-diversion", "gesture"]);
  assert.deepEqual(parseMacro("game.pf2e.actions.grapple({ event });"), ["grapple", undefined]);
});

test("проба действия: без сообщения и настоящего броска, подпись — проверка", async () => {
  uses.length = 0;
  const found = await actionRef(mkActor(), "grapple").own.odds(mkDoc({}, 5), "exact");
  assert.equal(found.check, true);
  assert.ok(found.percents);
  assert.deepEqual(uses.map((u) => [u.message.create, u.rollOptions.length]), [[false, 1]]);
  assert.equal(real.length, 0);
  assert.equal(warns.length, 0);
});

test("требования: размер и руки — тишина, досягаемость и 30 фт — «Далеко»; ограничения выключены — шансы есть", async () => {
  const grab = actionRef(mkActor(), "grapple").own, scare = actionRef(mkActor(0), "demoralize").own;
  uses.length = 0;
  assert.equal(await grab.odds(mkDoc({}, 5, "huge"), "exact"), null);
  assert.equal(grab.far(mkDoc({}, 5, "huge")), null);
  assert.equal(await actionRef(mkActor(0), "grapple").own.odds(mkDoc({}, 5), "exact"), null);
  assert.deepEqual(grab.far(mkDoc({}, 10)), { d: 10, r: 5 });
  assert.deepEqual(scare.far(mkDoc({}, 35)), { d: 35, r: 30 });
  assert.equal(await scare.odds(mkDoc({}, 35), "exact"), null);
  assert.equal(uses.length, 0);
  limits = "off";
  assert.ok(await grab.odds(mkDoc({}, 5, "huge"), "exact"));
  assert.ok(await grab.spell(mkDoc({}, 5), "exact"));
  assert.equal(uses.at(-1).statistic, "spell-attack");
  limits = "on";
  assert.equal(warns.length, 0);
});

test("взрыв: цель и токен — наши, без сообщения и диалога; штраф из подписи pf2e; вне дальности и без ауры — не зовётся", async () => {
  const actor = mkActor(), near = mkDoc({ id: "foe" }, 5);
  const found = await blastRef(actor, "fire", "fire", true, 1).own.odds(near, "exact");
  assert.equal(found.attack, true);
  assert.equal(found.penalty, -4);
  const [p] = blastLog;
  assert.deepEqual([p.target, p.createMessage, p.skipDialog, p.mapIncreases], [near.actor, false, true, 1]);
  assert.equal((await blastRef(actor, "fire", null, false, 1).own.odds(near, "exact")).penalty, -5);
  blastLog.length = 0;
  const thrown = blastRef(actor, "fire", "fire", false, 0).own;
  assert.deepEqual(thrown.far(mkDoc({}, 35)), { d: 35, r: 30 });
  assert.equal(await thrown.odds(mkDoc({}, 35), "exact"), null);
  actor.rollOptions.all = {};
  assert.equal(thrown.ready(), false);
  assert.equal(await thrown.odds(near, "exact"), null);
  assert.equal(blastLog.length, 0);
  assert.equal(real.length, 0);
  assert.equal(warns.length, 0);
});

test("проверка из описания (Грязный приём): навык против защиты цели; спасброски, несколько разных и своя СЛ — нет", async () => {
  assert.deepEqual(textCheck("Attempt a @Check[thievery|defense:reflex] check"), { type: "thievery", defense: "reflex", against: "reflex" });
  for (const t of ["@Check[reflex|against:class-spell|basic]", "@Check[athletics|dc:20]", "@Check[athletics|defense:fortitude|rollerRole:target]", "@Check[athletics|defense:reflex] @Check[athletics|defense:fortitude]", "", null]) assert.equal(textCheck(t), null, t);
  assert.equal(textCheck("@Check[type:Athletics|defense:fortitude]").type, "athletics");
  const calls = [], actor = { ...mkActor(), uuid: "A.t", getStatistic: (s) => (s === "thievery" ? { roll: async (p) => { calls.push(p); return attackRule(p.extraRollOptions.at(-1), 7); } } : null) };
  const item = { id: "dt", slug: "dirty-trick", actionCost: { type: "action", value: 1 }, _source: { system: { description: { value: "@Check[thievery|defense:reflex]" } } }, system: { traits: { value: ["attack"] } } };
  const { own } = textRef(actor, item), near = mkDoc({ getStatistic: () => ({}) }, 5), foe = near.actor;
  assert.ok(own.ready() && own.aimed);
  assert.ok((await own.odds(near, "exact")).check);
  assert.deepEqual([calls.length, calls[0].createMessage, calls[0].target === foe, calls[0].dc.slug], [1, false, true, "reflex"]);
  for (const o of ["item:trait:attack", "action:dirty-trick", "self:action:cost:1", "self:action:trait:attack", "target:action:slug:dirty-trick"]) assert.ok(calls[0].extraRollOptions.includes(o), o);
  // требования — те же, что у броска: далеко — «Далеко», нет руки — тишина
  const away = mkDoc({ getStatistic: () => ({}) }, 10), armed = textRef({ ...actor, handsFree: 0 }, item).own;
  assert.deepEqual(own.far(away), { d: 10, r: 5 });
  assert.deepEqual([await own.odds(away, "exact"), armed.far(near), await armed.odds(near, "exact"), calls.length], [null, null, null, 1]);
  assert.equal(textRef(actor, { ...item, _source: {} }), null);
});

test("окно Basic Action Macros: действие по номеру, штраф с кнопки — в бросок и в подпись; свой навык кнопки; варианты, обёртка и чужое", async () => {
  const actor = { ...mkActor(), type: "character", name: "Искрик", isOwner: true }, diversion = actions.get("create-a-diversion");
  const trick = { slug: "trick" }, was = diversion.variants;
  diversion.variants = new Map([["trick", trick]]);
  const enc = [actions.get("grapple"), { slug: "xdy-do_not_import-demoralize" }, actions.get("escape"), trick, undefined, () => {}].map((action, idx) => ({ idx, action: { action } }));
  enc.push({ idx: 6, action: { action: actions.get("make-an-impression") } }, { idx: 7, action: { action: actions.get("make-an-impression"), options: { statistic: "performance" } } });
  const app = { id: "xdy-pf2e-workbench-BAM-app", title: "Действия (Искрик)", _prepareContext: async () => ({ encounter: enc, exploration: [], downtime: [] }) };
  const btn = (action, map) => ({ dataset: { action: String(action), ...(map != null && { map: String(map) }) } });
  canvas.tokens.controlled = [{ actor }];
  await noteWorkbench(app);
  canvas.tokens.controlled = [];   // окно помнит, для кого открыто
  await noteWorkbench(app);
  for (const [map, sent, shown] of [[0, undefined, 0], [-5, 1, -5], [-10, 2, -10], [-4, 0.8, -4], [-8, 1.6, -8]]) {
    uses.length = 0;
    const found = await workbenchRef(btn(0, map), app).own.odds(mkDoc({}, 5), "exact");
    assert.deepEqual([uses[0].multipleAttackPenalty, found.penalty, found.check], [sent, shown, true], String(map));
  }
  const [plain, perform] = [6, 7].map((n) => workbenchRef(btn(n), app));
  assert.notEqual(plain.key, perform.key, "переход с кнопки на кнопку обновляет полосу");
  for (const [ref, stat] of [[plain, undefined], [perform, "performance"]]) { uses.length = 0; await ref.own.odds(mkDoc({}, 5), "exact"); assert.equal(uses[0].statistic, stat); }
  actor.getStatistic = (s) => (s === "performance" ? null : {});
  assert.deepEqual([plain.own.ready(), perform.own.ready()], [true, false]);
  assert.match(workbenchRef(btn(3), app).key, /\|create-a-diversion\|trick\|/);
  for (const n of [1, 2, 4, 5, "cancel"]) assert.equal(workbenchRef(btn(n), app), null, String(n));
  assert.equal(workbenchRef(btn(0), {}), null);
  actor.isOwner = false;
  assert.equal(workbenchRef(btn(0), app), null);
  actor.isOwner = true;
  canvas.tokens.controlled = [{ actor }];
  const other = { ...app, title: "Действия (Марена)" }, broken = { ...app, _prepareContext: async () => { throw new Error("другая версия"); } }, { warn } = console;
  console.warn = () => {};
  try { for (const w of [other, broken]) { await noteWorkbench(w); assert.equal(workbenchRef(btn(0), w), null, w.title); } } finally { console.warn = warn; canvas.tokens.controlled = []; }
  diversion.variants = was;
});
