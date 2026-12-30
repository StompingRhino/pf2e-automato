// Долги вкладки «Ход»: отметка хода, «Результат», мёртвое напоминание Поддержания, подсказка вне боя, скрытое имя.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) } };
globalThis.CONFIG = { PF2E: {} };
const { turnKeyOf, lastResult, sustainEnded, tasksOf, stale } = await import("../scripts/turn-model.mjs");
const { buildReactionViewModel } = await import("../scripts/chat.mjs");
const { masked } = await import("../scripts/reaction-hint.mjs");
await import("../scripts/builtin/shield-block.mjs");

const MOD = "pf2e-automato", me = { id: "p", isGM: false };
const docs = {
  "Scene.s.Token.hero": { name: "Амири", playersCanSeeName: true, actor: { uuid: "Actor.me" } },
  "Scene.s.Token.gob": { name: "Гоблин", playersCanSeeName: true, actor: { uuid: "Actor.gob" } }
};
globalThis.fromUuidSync = (u) => docs[u] ?? null;
globalThis.game = { user: me, i18n: { localize: (k) => k, format: (k) => k }, settings: { get: () => false }, users: [], modules: { get: () => null }, messages: { has: () => true, contents: [] }, combats: [] };

let feed = [];
const env = (over = {}) => ({ t: (k, d) => (d ? `${k}${JSON.stringify(d)}` : k), feed: () => feed, metagame: { results: true }, statLabel: (s) => s, uuidName: (u) => u,
  isActorOwner: (u) => u === "Actor.me", isOwner: () => false, tbList: () => null, turnSince: 1, pos: () => ({ combat: null }), actorDoc: () => null, ...over });
const roll = (options, target, type = "saving-throw") => ({ id: "r", author: me, actor: { uuid: "Actor.me" }, rolls: [{ total: 12 }],
  flags: { pf2e: { context: { type, options, outcome: "success", target } } } });
const result = (...messages) => { feed = messages; return lastResult(me, env()); };

test("отметка хода — только участнику боя", () => {
  game.combats = [{ id: "c", started: true, active: true, scene: {}, round: 1, turn: 0, combatants: [{ actor: { uuid: "Actor.other" } }] }];
  assert.equal(turnKeyOf({ actor: { uuid: "Actor.me" } }), null);
  assert.equal(turnKeyOf({ actor: { uuid: "Actor.other" } }), "c:1:0");
  game.combats = [];
});

test("«Результат»: сам бросающий — не цель", () => {
  assert.equal(result(roll([], { actor: "Actor.me", token: "Scene.s.Token.hero" })).target, null);
  assert.equal(result(roll([], { actor: "Actor.gob", token: "Scene.s.Token.gob" })).target, "Гоблин");
});

test("«Результат»: итог, уже применённый модулем, не перебросить", () => {
  assert.equal(result(roll([])).rollId, "r");
  for (const o of ["action:retch", "suffocating", "action:dirty-trick"]) assert.equal(result(roll([o])).rollId, null, o);
  const whisper = { id: "w", flags: { [MOD]: { escape: { actor: "Actor.me" } } }, author: { id: "gm" }, isContentVisible: false };
  assert.equal(result(whisper, roll(["action:escape"], undefined, "skill-check")).rollId, "r", "Освобождение с листа при живом шёпоте");
  assert.equal(result(whisper, roll(["action:escape", "pf2e-automato:escape"], undefined, "skill-check")).rollId, null, "бросок escapeAct");
  assert.equal(result(roll(["pf2e-automato:fake-out"])).rollId, null, "бросок Притворного выпада модуля");
});

test("«Результат» нескольких целей: тон только при одной степени у всех", () => {
  const card = (degrees) => ({ id: "c", author: me, item: { type: "spell", name: "Шар" }, content: '<div class="chat-card"></div>',
    flags: { [MOD]: { use: { rule: { onUse: { challenge: {} } }, targets: [{ key: "a", name: "А" }, { key: "b", name: "Б" }],
      state: { challenge: { results: Object.fromEntries(degrees.map((degree, i) => [["a", "b"][i], { degree }])) } } } } } });
  assert.equal(result(card([1, 1])).degree, "failure");
  assert.equal(result(card([1, 2])).degree, null);
  assert.equal(result(card([1])).degree, null, "не все бросили");
});

test("напоминание Поддержания мертво, когда якоря нет", () => {
  const message = { flags: { [MOD]: { sustain: { actor: "Actor.me", key: "k" } } } };
  const anchor = { flags: { [MOD]: { meta: { source: "sustain", key: "k" } } } };
  assert.equal(sustainEnded(message, env({ actorDoc: () => ({ items: [anchor] }) })), false);
  assert.equal(sustainEnded(message, env({ actorDoc: () => ({ items: [] }) })), true);
  assert.equal(sustainEnded(message, env()), false, "актёра не нашли");
});

test("подсказка вне боя: уходит после следующего своего действия и перезагрузки; в бою остаётся", () => {
  const hint = { id: "h", timestamp: 5, whisper: ["p"], content: "<button data-af-reaction></button>", flags: { [MOD]: { shieldBlock: { actor: "Actor.me", itemName: "Блок", state: "pending" } } } };
  const attack = { id: "a", actor: { uuid: "Actor.me" }, flags: { pf2e: { context: { type: "attack-roll" } } } };
  const count = (e) => tasksOf(hint, me, env({ seesAttacker: () => true, ...e })).length;
  feed = [hint];
  assert.equal(count(), 1);
  feed = [hint, attack];
  assert.equal(count(), 0);
  assert.equal(count({ pos: () => ({ combat: "c" }) }), 1);
  feed = [hint];
  stale.add("h");
  assert.equal(count(), 0);
  stale.delete("h");
});

test("скрытое имя меняется только целым словом", () => {
  game.pf2e = { settings: { tokens: { nameVisibility: true } } };
  docs.foe = { playersCanSeeName: false };
  const x = { h: { targetName: "Кот (1)" }, spec: { other: () => "foe" } };
  assert.equal(masked(x, me, "Кот (1) бьёт, Котёл и Кот (1)а целы"), "PF2E_AUTOMATO.reactions.unknown бьёт, Котёл и Кот (1)а целы");
  delete game.pf2e;
});

test("реакция на атаку: одинаковые степени «было → станет» не пишутся", () => {
  const vm = (before, after) => buildReactionViewModel({ flags: { [MOD]: { reaction: { before, after, actor: "Actor.me" } } } }, me, env({ uuidName: (u) => u }));
  assert.equal(vm(1, 1).text, null);
  assert.match(vm(1, 1).popup, /popupHidden/);
  assert.match(vm(2, 1).text, /chat\.reaction\.hint/);
});

test("«Результат» проверки действия pf2e: название действия и характеристика из доменов, не тип броска", () => {
  const m = roll(["action:escape", "action:escape:athletics"], undefined, "skill-check");
  m.flags.pf2e.context.domains = ["athletics", "str-based", "skill-check", "all"];
  m.actor.getStatistic = (s) => (s === "athletics" ? { label: "Атлетика" } : null);
  game.pf2e = { actions: { get: (s) => (s === "escape" ? { name: "PF2E.Actions.Escape.Title" } : null) } };
  try {
    const r = result(m);
    assert.equal(r.name, "PF2E.Actions.Escape.Title");
    assert.match(r.kind, /Атлетика/);
  } finally { delete game.pf2e; }
});
