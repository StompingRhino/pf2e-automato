// Вкладка «Ход», подэтап 2а: задача урона после своего Удара, скрытие кнопок pf2e, сопоставление урона с атакой, переброс.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) } };
globalThis.CONFIG = { PF2E: {} };
globalThis.fromUuidSync = () => null;
globalThis.HTMLElement = class {};
const moved = [];
globalThis.document = { createElement: () => ({ addEventListener() {} }) };
globalThis.game = { user: { id: "p", isGM: false }, i18n: { localize: (k) => k, format: (k) => k }, messages: { get: () => null, contents: [] }, settings: { get: () => false }, users: [], modules: { get: () => null } };

const { tasksOf, collectTasks, strikeState, strikeResult, strikeCardOpen, damagedAttack, rerollPoints, broken, STRIKE_BUTTONS } = await import("../scripts/turn-model.mjs");
const turnTab = await import("../scripts/turn-tab.mjs");
const { onRender } = turnTab;
const { attackOf } = await import("../scripts/events.mjs");
const { rollStrike, scenario, AUTO_DAMAGE } = await import("../scripts/builtin/strikes.mjs");
const { workbenchAutoDamage } = await import("../scripts/compat.mjs");

const MOD = "pf2e-automato";
const me = game.user, gm = { id: "gm", isGM: true };
let n = 0, feed = [];
const actor = { uuid: "Actor.a", name: "Амири", type: "character", getResource: () => ({ value: 2 }) };
const mkEnv = (over = {}) => ({
  t: (k, d) => (d ? `${k}${JSON.stringify(d)}` : k), turnSince: 100, metagame: { results: true },
  feed: () => feed, turnKey: () => null, workbench: () => false, ...over
});
const attack = ({ outcome = "success", item = "sword", target = "T1", mod, ctx, ...over } = {}) => {
  const m = {
    id: `a${++n}`, author: { id: "p" }, timestamp: 500, actor, item: { name: item, uuid: `Actor.a.Item.${item}` }, isRerollable: true,
    rolls: [{ total: 24, options: { damaging: true, identifier: `${item}.x.melee`, action: "strike" } }],
    flags: { pf2e: { context: { type: "attack-roll", outcome, target: { token: target }, options: [], ...ctx }, origin: { actor: actor.uuid, uuid: `Actor.a.Item.${item}` } }, ...(mod && { [MOD]: mod }) }, ...over
  };
  feed.push(m);
  return m;
};
const damage = ({ outcome = "success", item = "sword", target = "T1" } = {}) => {
  const m = { id: `d${++n}`, actor, flags: { pf2e: { context: { type: "damage-roll", outcome, target: { token: target } }, origin: { actor: actor.uuid, uuid: `Actor.a.Item.${item}` } } } };
  feed.push(m);
  return m;
};
const mark = (m) => { if (m) (m.flags[MOD] ??= {}).damaged = true; return m; };
const reset = () => { feed = []; broken.clear(); };
const buttons = (m, env = mkEnv()) => tasksOf(m, me, env)[0]?.buttons.map((b) => b.outcome) ?? null;
const hidden = (m, env = mkEnv()) => { const s = strikeState(m, me, env); return !!s && !s.miss; };

test("своя атака: попадание, крит, скрытый исход — набор кнопок; промах — ни задачи, ни скрытия", () => {
  reset();
  assert.deepEqual(buttons(attack()), ["success"]);
  assert.deepEqual(buttons(attack({ outcome: "criticalSuccess" })), ["critical-success"]);
  reset();
  assert.deepEqual(buttons(attack({ outcome: null })), ["success", "critical-success"]);
  reset();
  assert.deepEqual(buttons(attack({ outcome: "failure" }), mkEnv({ metagame: { results: false } })), ["success", "critical-success"]);
  reset();
  const miss = attack({ outcome: "failure" });
  assert.equal(buttons(miss), null);
  assert.equal(hidden(miss), false);
  assert.equal(strikeResult(miss, me, mkEnv()).degree, "failure");
});

test("чей и какой бросок даёт задачу: чужой, ГМ, заклинание, удержанный, составной Удар — нет", () => {
  reset();
  for (const m of [attack({ author: { id: "x" } }), attack({ ctx: { type: "spell-attack-roll" } }), attack({ mod: { gate: { hold: true } } })]) {
    feed = [m];
    assert.deepEqual([buttons(m), hidden(m)], [null, false]);
  }
  reset();
  const own = attack();
  assert.deepEqual(tasksOf(own, gm, mkEnv()), []);
  assert.equal(strikeState(own, gm, mkEnv()), null);
  reset();
  const auto = attack({ ctx: { options: [AUTO_DAMAGE] } });
  assert.equal(buttons(auto), null);
});

test("отметка damaged: задачи нет, кнопки скрыты и после смены хода", () => {
  reset();
  const m = mark(attack({ mod: { act: { turn: "c1:1:0" } } }));
  const env = mkEnv({ turnKey: () => "c1:5:0" });
  assert.deepEqual([buttons(m, env), hidden(m, env)], [null, true]);
});

test("смена хода, удалённый бой, broken, Workbench — задачи нет, кнопки видны", () => {
  reset();
  const m = attack({ mod: { act: { turn: "c1:1:0" } } });
  assert.deepEqual(buttons(m, mkEnv({ turnKey: () => "c1:1:0" })), ["success"]);
  for (const env of [mkEnv({ turnKey: () => "c1:1:1" }), mkEnv(), mkEnv({ turnKey: () => "c1:1:0", workbench: () => true })]) assert.deepEqual([buttons(m, env), hidden(m, env)], [null, false]);
  broken.add(m.id);
  assert.equal(hidden(m, mkEnv({ turnKey: () => "c1:1:0" })), false);
});

test("вне боя — только последняя атака актёра; старше turnSince и без штампа в бою — нет; в бою обе, новые раньше", () => {
  reset();
  const first = attack(), second = attack({ timestamp: 600 });
  assert.equal(hidden(first), false);
  assert.equal(hidden(second), true);
  assert.equal(hidden(second, mkEnv({ turnSince: 700 })), false);
  assert.equal(hidden(second, mkEnv({ turnKey: () => "c1:1:0" })), false);
  reset();
  const act = { act: { turn: "c1:1:0" } }, a = attack({ mod: act }), b = attack({ mod: act, timestamp: 600 });
  const got = collectTasks(feed, me, mkEnv({ turnKey: () => "c1:1:0" }));
  assert.deepEqual([got.now.messageId, got.later.map((t) => t.messageId)], [b.id, [a.id]]);
});

test("сопоставление урона: закрывает позднюю; другой предмет или цель — нет", () => {
  reset();
  const first = attack(), second = attack();
  assert.equal(damagedAttack(feed, damage(), attackOf), second);
  assert.equal(damagedAttack(feed, damage({ item: "bow" }), attackOf), null);
  assert.equal(damagedAttack(feed, damage({ target: "T2" }), attackOf), null);
  mark(second);
  assert.equal(damagedAttack(feed, damage(), attackOf), first, "занятая помнится флагом");
});

test("два Удара по одной цели — попадание и крит, урон с более раннего: крит остаётся задачей", () => {
  reset();
  const act = { act: { turn: "c1:1:0" } }, hit = attack({ mod: { ...act } }), crit = attack({ outcome: "criticalSuccess", mod: { ...act } });
  const found = damagedAttack(feed, damage(), attackOf);
  assert.equal(found, hit);
  mark(found);
  const env = mkEnv({ turnKey: () => "c1:1:0" });
  assert.deepEqual([buttons(hit, env), buttons(crit, env)], [null, ["critical-success"]]);
});

test("составной Удар не закрывает более ранний ручной", () => {
  reset();
  const manual = attack(), auto = attack({ ctx: { options: [AUTO_DAMAGE] } });
  assert.equal(damagedAttack(feed, damage(), attackOf), auto);
  assert.ok(!manual.flags[MOD]?.damaged);
});

// кнопки pf2e на карточке: onRender прячет их по общему списку
const card = () => {
  const list = [{ classList: { add: (c) => (btn.cls = c) }, parentElement: { after: (x) => moved.push(x) } }], btn = list[0];
  const root = Object.assign(new HTMLElement(), { querySelector: () => null, querySelectorAll: (sel) => (assert.equal(sel, STRIKE_BUTTONS.join(",")), list), classList: { add() {} } });
  return { btn, root };
};

test("карточка Удара с листа: кнопки скрыты при открытой задаче и вернулись после смены хода", () => {
  reset();
  attack({ mod: { act: { turn: "c1:1:0" } } });
  const sheet = { id: "s1", actor, content: '<div data-identifier="sword.sword.melee"><button data-action="strike-damage"></button></div>', flags: {} };
  const open = mkEnv({ turnKey: () => "c1:1:0" }), next = mkEnv({ turnKey: () => "c1:1:1" });
  assert.equal(strikeCardOpen(sheet, me, open), true);
  assert.equal(strikeCardOpen(sheet, me, next), false);
  assert.equal(strikeCardOpen({ ...sheet, content: sheet.content.replace("sword.", "bow.") }, me, open), false);
  const a = card(); onRender(sheet, a.root, open);
  assert.equal(a.btn.cls, "paf-turn-hidden");
  const b = card(); onRender(sheet, b.root, next);
  assert.equal(b.btn.cls, undefined);
});

test("переброс: очки героя, уже переброшенный, не персонаж; фамильяр — очки мастера", () => {
  const msg = (a, isRerollable = true) => ({ actor: a, isRerollable });
  assert.equal(rerollPoints(msg(actor)), 2);
  assert.equal(rerollPoints(msg(actor, false)), 0);
  assert.equal(rerollPoints(msg({ ...actor, getResource: () => ({ value: 0 }) })), 0);
  assert.equal(rerollPoints(msg({ ...actor, type: "npc" })), 0);
  assert.equal(rerollPoints(msg({ type: "familiar", master: actor })), 2);
});

test("rollStrike помечает бросок и не теряет переданные опции", async () => {
  let seen;
  const strike = { item: { id: "i" }, variants: [{ roll: async (o) => { seen = o.options; return { options: {} }; } }] };
  await rollStrike({ system: { actions: [] } }, strike, 0, {}, ["x"]);
  assert.deepEqual(seen, ["x", AUTO_DAMAGE]);
});

test("Workbench: \"none\" — не автоброс, хотя строка истинна", () => {
  const before = { modules: game.modules, settings: game.settings };
  let allow = "none";
  game.modules = { get: () => ({ active: true }) };
  game.settings = { get: (_s, k) => (k === "autoRollDamageAllow" ? allow : true) };
  assert.equal(workbenchAutoDamage(), false);
  allow = "players";
  assert.equal(workbenchAutoDamage(), true);
  Object.assign(game, before);
});

// ---- доработка после критика ----

/** Атака сценария: настоящий rollStrike, бросок кладётся в ленту с переданными опциями. */
const autoStrike = (over = {}) => ({ item: { id: "sword" }, variants: [{ roll: async ({ options }) => { autoStrike.last = attack({ ...over, ctx: { options } }); return { options: {} }; } }] });
const roll = (over) => rollStrike({ system: { actions: [] } }, autoStrike(over), 0, {});

test("оборванный сценарий: кнопки скрыты, пока он идёт, и на месте после сбоя; после урона держит damaged", async () => {
  reset();
  let m;
  await assert.rejects(scenario(async () => {
    await roll(); m = autoStrike.last;
    assert.deepEqual([buttons(m), hidden(m)], [null, true]);
    throw new Error("сбой");
  })(), /сбой/);
  assert.deepEqual([buttons(m), strikeState(m, me, mkEnv())], [null, null]);
  mark(m);
  assert.equal(hidden(m), true);
  const b = card(); onRender(m, b.root, mkEnv());
  assert.equal(b.btn.cls, "paf-turn-hidden");
});

test("промах составного Удара: строки итога с перебросом нет ни в сценарии, ни после", async () => {
  reset();
  await scenario(async () => { await roll({ outcome: "failure" }); assert.equal(strikeResult(autoStrike.last, me, mkEnv()), null); })();
  assert.equal(strikeResult(autoStrike.last, me, mkEnv()), null);
});

test("урон идущего сценария не закрывает ручной Удар (общий бросок Двойного среза: исход не совпал)", async () => {
  reset();
  const manual = attack({ outcome: "criticalSuccess" });
  await scenario(async () => {
    await roll();
    assert.equal(damagedAttack(feed, damage({ outcome: "criticalSuccess" }), attackOf), null);
  })();
  assert.ok(!manual.flags[MOD]?.damaged);
});

test("переброс составной атаки вне сценария — обычный Удар с задачей", () => {
  reset();
  const m = attack({ ctx: { options: [AUTO_DAMAGE, "check:reroll"], isReroll: true } });
  assert.deepEqual(buttons(m), ["success"]);
  assert.equal(hidden(m), true);
});

test("damaged сильнее broken: урон, брошенный после сбоя вкладки, прячет кнопки", () => {
  reset();
  const m = attack();
  broken.add(m.id);
  assert.equal(hidden(m), false);
  mark(m);
  assert.equal(hidden(m), true);
});

test("сбой разбора задачи кнопки не прячет", () => {
  reset();
  const m = attack({ isRerollable: true, actor: { ...actor, getResource: () => { throw new Error("сбой"); } } });
  const c = card(), err = console.error;
  console.error = () => {};
  try { onRender(m, c.root, mkEnv()); } finally { console.error = err; }
  assert.equal(c.btn.cls, undefined);
});

// ---- turn-tab: окружение клиента игрока ----
const hooks = new Map(), warns = [];
globalThis.Hooks = {
  on: (name, fn) => { (hooks.get(name) ?? hooks.set(name, []).get(name)).push(fn); return fn; },
  off: (name, fn) => hooks.set(name, (hooks.get(name) ?? []).filter((f) => f !== fn)),
  callAll: (name, ...args) => (hooks.get(name) ?? []).forEach((f) => f(...args))
};
const redrawn = [];
let button = null, renders = 0;
const logNode = (id) => ({ querySelector: () => (button?.id === id ? button : null) });
const client = () => {
  const messages = { get contents() { return feed; }, get: (id) => feed.find((m) => m.id === id) };
  Object.assign(game, { messages, users: { activeGM: null }, combats: [], settings: { get: (_s, k) => (k === "turnSince" ? 100 : false) }, i18n: { lang: "ru", localize: (k) => k, format: (k) => k } });
  globalThis.ui = {
    notifications: { warn: (w) => warns.push(w) }, sidebar: { expanded: false },
    pafTurn: { render: () => renders++ },
    chat: { element: { querySelector: (sel) => logNode(sel.match(/data-message-id="([^"]+)"/)[1]) }, updateMessage: (m) => redrawn.push(m.id) }
  };
};

test("задача Удара без ведущего в сети не выключена", async () => {
  reset(); client();
  const Tabs = { TABS: { chat: {} } };
  foundry.applications = { api: { HandlebarsApplicationMixin: (C) => C }, sidebar: { AbstractSidebarTab: class {}, Sidebar: Tabs } };
  globalThis.CONFIG.ui = {};
  turnTab.init({ attackOf });
  const m = attack();
  const ctx = await new CONFIG.ui.pafTurn()._prepareContext();
  assert.deepEqual([ctx.now.messageId, ctx.now.off], [m.id, false]);
});

test("окно урона: пока открыто — не сбой; отмена тихо возвращает задачу", async (t) => {
  reset(); client(); warns.length = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const m = attack();
  button = { id: m.id, querySelector: null, click: () => Hooks.callAll("renderDamageModifierDialog") };
  button.querySelector = () => button;
  const press = turnTab.damage({ messageId: m.id }, "success");
  t.mock.timers.tick(60_000);
  assert.equal(broken.has(m.id), false);
  Hooks.callAll("closeDamageModifierDialog", { isRolled: false });
  await press;
  assert.deepEqual([broken.has(m.id), warns.length, buttons(m)], [false, 0, ["success"]]);
  // без окна и без броска — сбой через 15 с
  button.click = () => {};
  const lost = turnTab.damage({ messageId: m.id }, "success");
  t.mock.timers.tick(15_000);
  await lost;
  assert.deepEqual([broken.has(m.id), warns.length], [true, 1]);
  button = null;
});

test("damaged не пишется на атаку ведущего", async () => {
  reset(); client();
  foundry.utils = { debounce: (fn) => fn };
  turnTab.ready();
  const flags = [];
  const own = { canUserModify: () => true, setFlag: async () => flags.push("x") };
  attack({ ...own, author: { id: "gm", isGM: true } });
  const d = damage();
  Hooks.callAll("createChatMessage", { ...d, isAuthor: true });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(flags, []);
});

test("вход актёра в бой и выход из него перерисовывают его карточки атаки", () => {
  reset(); client();
  const m = attack();
  for (const h of ["createCombatant", "deleteCombatant"]) {
    redrawn.length = 0; renders = 0;
    Hooks.callAll(h, { actor });
    assert.deepEqual([redrawn, renders > 0], [[m.id], true], h);
  }
});
