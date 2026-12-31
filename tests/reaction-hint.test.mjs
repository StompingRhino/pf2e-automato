// Общая подсказка реакции: пара кнопок, окно, гашение, захват Реактивного удара.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as ui_ from "../scripts/reaction-hint.mjs";
import { claimStrike, releaseStrike, onMessage as onTrigger } from "../scripts/builtin/reactive-strike.mjs";
import { markApplied } from "../scripts/builtin/shield-block.mjs";
import { useReaction, onAttackMessage } from "../scripts/reactions.mjs";
import { setSocket } from "../scripts/util.mjs";

const MOD = "pf2e-automato";

function world() {
  const msgs = [], docs = new Map(), flags = {}, calls = { spent: 0 };
  const setPath = (o, path, v) => { const k = path.split("."); let x = o; for (const p of k.slice(0, -1)) x = x[p] ??= {}; x[k.at(-1)] = v; };
  const message = (data) => {
    const m = { id: `m${msgs.length}`, whisper: ["gm", "p"], flags: {}, content: "data-af-reaction", ...data };
    m.update = async (ch) => { await null; for (const [k, v] of Object.entries(ch)) setPath(m, k, v); };
    msgs.push(m); return m;
  };
  const combatants = [];
  const combat = { id: "c", round: 1, turn: 0, started: true, active: true, scene: "s", combatants };
  const actor = (id) => {
    const a = { id, uuid: `Actor.${id}`, name: id, type: "character", isOwner: true, items: [], itemTypes: { effect: [], action: [] }, unsetFlag: async (_m, k) => { delete flags[`${id}.${k}`]; }, getFlag: (_m, k) => flags[`${id}.${k}`] ?? null,
      setFlag: async (_m, k, v) => { calls.spent++; flags[`${id}.${k}`] = v; }, testUserPermission: () => true, hasCondition: () => false };
    docs.set(a.uuid, a); combatants.push({ actorId: id, actor: a }); return a;
  };
  globalThis.game = {
    user: { id: "gm", isGM: true, isActiveGM: true }, users: [{ id: "gm", isGM: true, active: true }, { id: "p", isGM: false, active: true }],
    messages: { contents: msgs, get: (id) => msgs.find((m) => m.id === id) }, combats: [combat],
    settings: { get: (_m, k) => (k === "debug" ? false : k === "catalog" ? {} : "auto") },
    i18n: { localize: (k) => k, format: (k, d) => `${k}:${Object.values(d).join("|")}` }, modules: { get: () => null }
  };
  globalThis.fromUuid = async (u) => docs.get(u) ?? null;
  globalThis.ChatMessage = { create: async (d) => message(d), getSpeaker: () => ({}) };
  const sent = [], warns = [];
  const handlers = { claimStrike, releaseStrike, skipHint: ui_.skipHint, useShieldBlock: async () => ({ ok: false, reason: "applied", error: "x" }) };
  setSocket({ executeAsUser: async (name, _uid, ...args) => { sent.push([name, ...args]); return { ok: true, result: await handlers[name](...args) }; } });
  game.users.activeGM = game.users[0];
  globalThis.ui = { notifications: { warn: (t) => warns.push(t), error: (t) => warns.push(t) } };
  return { msgs, docs, flags, calls, message, actor, combat, sent, warns };
}

/* ---------- DOM и окно ---------- */

const hooks = {}, apps = [];
globalThis.HTMLElement = class {};
globalThis.innerWidth = 1600; globalThis.innerHeight = 900;
let blurred = 0, dialogAnswer = null, dialogs = 0;
const body = {};
globalThis.document = { body, activeElement: body, createElement: () => ({}) };
globalThis.foundry = { applications: { api: { DialogV2: class {
  constructor(o) { this.options = o; apps.push(this); }
  async render() { document.activeElement = { blur: () => { blurred++; document.activeElement = body; } }; }
  async close() { this.closed = true; }
  static async wait() { dialogs++; return dialogAnswer; }
} } } };
globalThis.Hooks = { on: (name, fn) => { (hooks[name] ??= []).push(fn); }, once() {}, off() {} };
ui_.init();
const fire = async (name, ...args) => { for (const fn of hooks[name] ?? []) fn(...args); await tick(); };
const tick = () => new Promise((r) => setTimeout(r, 5));

const card = (specs) => {
  const after = [], box = { hidden: false, after: (p) => after.push(p) };
  const btns = specs.map(([verb, arg, old]) => ({ old, dataset: { afReaction: verb, ...(arg && { afArg: arg }) }, disabled: false, closest: () => box, addEventListener(_e, fn) { this.click = fn; } }));
  const root = Object.assign(new HTMLElement(), { querySelectorAll: (sel) => btns.filter((b) => (sel === "[data-af-reaction]" ? !b.old : b.old)) });
  return { root, btns, box, after };
};

const strike = (w, a, over = {}) => w.message({ flags: { [MOD]: { builtin: "reactive-strike", strike: { actor: a.uuid, item: "Внеочередная атака", itemName: "Внеочередная атака", actorName: a.name, targetName: "Орк", ...over } } } });
const shield = (w, a, over = {}) => w.message({ flags: { [MOD]: { builtin: "shield-block", shieldBlock: { message: "dmg", token: "T", actor: a.uuid, itemName: "Блок щитом", used: false, ...over } } } });
const state = (m) => ui_.hintIn(m).state;

test("пара кнопок: название с листа, по кнопке на вариант траты и «Пропустить»", () => {
  world();
  const one = ui_.hintButtons({ itemName: "Щитоносец" });
  assert.match(one, /data-af-reaction="use">PF2E_AUTOMATO\.reactions\.use:Щитоносец</);
  assert.match(one, /data-af-reaction="skip">PF2E_AUTOMATO\.reactions\.skip</);
  const two = ui_.hintButtons({ choices: [{ name: "Блок" }, { name: "Блок (Лечение)", arg: "e:s:1:0" }] });
  assert.equal(two.match(/data-af-reaction="use"/g).length, 2);
  assert.match(two, /data-af-arg="e:s:1:0">PF2E_AUTOMATO\.reactions\.use:Блок \(Лечение\)</);
});

test("окно: только получателю и пока подсказка ждёт; «Пропустить» ГМа не решает за игрока онлайн", () => {
  const w = world(), a = w.actor("a"), m = strike(w, a);
  assert.match(ui_.reactionWindowText(m, { id: "p" }), /reactive\.popup:Внеочередная атака\|a\|Орк/);
  assert.equal(ui_.reactionWindowText(m, { id: "x" }), null);
  m.flags[MOD].strike.state = "skipped";
  assert.equal(ui_.reactionWindowText(m, { id: "p" }), null);
  const gm = { id: "gm", isGM: true };
  assert.equal(ui_.skipDecides(m, gm), false);
  assert.equal(ui_.skipDecides(m, { id: "p", isGM: false }), true);
  assert.equal(ui_.skipDecides({ whisper: ["gm"] }, gm), true, "подсказка только ГМу");
  game.users[1].active = false;
  assert.equal(ui_.skipDecides(m, gm), true, "игрока нет онлайн");
});

test("«эффект Удара» с тем же флагом strike — не подсказка реакции", () => {
  const w = world();
  assert.equal(ui_.hintIn(w.message({ flags: { [MOD]: { builtin: "follow-up", strike: { actor: "Actor.a" } } } })), null);
});

test("«Пропустить»: состояние в сообщении, захват после него отклонён, реакция цела", async () => {
  const w = world(), a = w.actor("a"), m = strike(w, a);
  await ui_.skipHint(m.id);
  assert.equal(state(m), "skipped");
  assert.equal((await claimStrike(m.id)).ok, false);
  assert.equal(w.calls.spent, 0);
});

test("Реактивный удар: два нажатия наперегонки — выполняется один, реакция тратится один раз", async () => {
  const w = world(), a = w.actor("a"), m = strike(w, a), other = strike(w, a);
  const res = await Promise.all([claimStrike(m.id), claimStrike(m.id), claimStrike(other.id)]);
  assert.deepEqual(res.map((r) => r.ok), [true, false, false]);
  assert.equal(w.calls.spent, 1);
  assert.equal(state(m), "used");
});

test("атака: пропущенную подсказку не использовать; переброс атаки открывает решение заново", async () => {
  const w = world(), a = w.actor("a");
  const { initCatalog } = await import("../scripts/rules.mjs");
  initCatalog([{ bySource: {}, bySlug: { dodge: { v: 1, onAttacked: { trigger: "attack-on-self", bonus: { stat: "ac", type: "circumstance", value: 2 }, cost: "reaction" } } } }], {});
  a.items = [{ uuid: "Item.dodge", name: "Уклонение", type: "feat", system: { slug: "dodge" } }];
  w.docs.set("Item.dodge", a.items[0]);
  globalThis.ChatMessage = { create: async (d) => w.message(d) };
  const attack = (isReroll) => w.message({ speaker: { actor: "orc" }, rolls: [{ total: 15, options: { degreeOfSuccess: 2 }, dice: [] }], flags: { pf2e: { context: { type: "attack-roll", isReroll, target: { actor: a.uuid }, dc: { slug: "ac", value: 15 } } } } });
  await onAttackMessage(attack(false));
  const hint = w.msgs.at(-1);
  assert.match(hint.content, /reactions\.use:Уклонение/);
  await ui_.skipHint(hint.id);
  assert.equal((await useReaction(hint.id)).skipped, true);
  assert.equal(w.calls.spent, 0);
  await onAttackMessage(attack(true));
  assert.equal(state(hint), "pending");
});

/* ---------- нажатия ---------- */

const spentFlag = (w, a) => w.flags[`${a.id}.reactionSpent`] ?? null;

test("чат: вариант ячейки уходит обработчику, отказ возвращает кнопки, «Пропустить» пишет состояние", async () => {
  const w = world(), a = w.actor("a"), m = shield(w, a), c = card([["use"], ["use", "e:s:1:0"], ["skip"]]);
  ui_.bind(m, c.root);
  await c.btns[1].click();
  assert.deepEqual(w.sent.at(-1), ["useShieldBlock", m.id, "e:s:1:0"]);
  assert.equal(w.warns.length, 1);
  assert.deepEqual(c.btns.map((b) => b.disabled), [false, false, false]);
  await c.btns[2].click();
  assert.deepEqual(w.sent.at(-1), ["skipHint", m.id]);
  assert.equal(state(m), "skipped");
  const again = card([["use"], ["skip"]]);
  ui_.bind(m, again.root);
  assert.equal(again.box.hidden, true);
  assert.equal(again.btns[0].click, undefined);
});

test("чат: кнопки прежней версии прячутся", () => {
  const w = world(), a = w.actor("a"), c = card([["use", null, true]]);
  ui_.bind(shield(w, a, { used: true }), c.root);
  assert.equal(c.box.hidden, true);
  assert.equal(c.after.length, 1);
});

test("окно: кнопка на вариант, «Пропустить» ГМа при игроке онлайн не решает, фокус снят с кнопки", async () => {
  const w = world(), a = w.actor("a"), before = blurred;
  const m = shield(w, a, { choices: [{ name: "Блок" }, { name: "Блок (Вред)", arg: "e:s:1:0" }] });
  await fire("createChatMessage", m);
  const [first, second, skip] = apps.at(-1).options.buttons;
  assert.deepEqual([first.class, second.class, apps.at(-1).options.classes], ["", "", ["paf-dialog", "paf-stack"]], "равноправные: без выделенного, столбцом");
  assert.equal(blurred, before + 1);
  second.callback(); await tick();
  assert.deepEqual(w.sent.at(-1), ["useShieldBlock", m.id, "e:s:1:0"]);
  const n = w.sent.length;
  skip.callback(); await tick();
  assert.equal(w.sent.length, n);
  game.users[1].active = false;
  skip.callback(); await tick();
  assert.equal(state(m), "skipped");
  await fire("updateChatMessage", m);
  assert.equal(apps.at(-1).closed, true);
});

test("переброс атаки вернул решённую подсказку — окно открывается снова; у прочих видов нет", async () => {
  const w = world(), a = w.actor("a");
  const m = w.message({ flags: { [MOD]: { reaction: { actor: a.uuid, attack: "a1", before: 2, after: 1, used: false, state: "pending" } } } });
  m.flags[MOD].reaction.state = "skipped";
  await fire("updateChatMessage", m);
  const n = apps.length;
  Object.assign(m.flags[MOD].reaction, { state: "pending", attack: "a2" });
  await fire("updateChatMessage", m);
  assert.equal(apps.length, n + 1);
  const s = strike(w, a, { state: "skipped" });
  await fire("updateChatMessage", s);
  s.flags[MOD].strike.state = "pending";
  await fire("updateChatMessage", s);
  assert.equal(apps.length, n + 1);
});

test("конец хода: окно закрыто; реакция на атаку и Реактивный удар гаснут, «Блок щитом» живёт (урон ещё не нанесён)", async () => {
  const w = world(), a = w.actor("a");
  const hints = [shield(w, a), strike(w, a), w.message({ flags: { [MOD]: { reaction: { actor: a.uuid, used: false } } } })];
  await fire("createChatMessage", hints[0]);
  await fire("updateCombat", w.combat, { turn: 1 });
  assert.equal(apps.at(-1).closed, true);
  assert.deepEqual(hints.map(state), ["pending", "expired", "expired"]);
});

test("вкладка «Ход» на экране: у игрока окно реакции не открывается, у ведущего открывается", async () => {
  const w = world(), a = w.actor("a"), before = apps.length;
  document.body.classList = { contains: (c) => c === "paf-turn-on" };
  try {
    game.user.isGM = false;
    await fire("createChatMessage", strike(w, a));
    assert.equal(apps.length, before);
    game.user.isGM = true;
    await fire("createChatMessage", strike(w, a));
    assert.equal(apps.length, before + 1);
  } finally { delete document.body.classList; }
});

test("урон нанесён — гаснут «Блок» и прикрытие этой пары, другие остаются", async () => {
  const w = world(), a = w.actor("a"), b = w.actor("b");
  w.docs.set("T", { id: "t" });
  const own = shield(w, a), guard = shield(w, a, { guard: b.uuid }), otherToken = shield(w, a, { token: "T2" }), otherDamage = shield(w, a, { message: "dmg2" });
  w.message({ id: "dmg", flags: {} });
  await markApplied("dmg", "T");
  assert.deepEqual([own, guard, otherToken, otherDamage].map(state), ["expired", "expired", "pending", "pending"]);
});

test("возврат реакции подсказки не гасит; старые сообщения без новых кнопок не переписываются", async () => {
  const w = world(), a = w.actor("a"), m = strike(w, a);
  const old = w.message({ content: "data-af-react-strike", flags: { [MOD]: { builtin: "reactive-strike", strike: { actor: a.uuid } } } });
  await ui_.onSpent(a, { flags: { [MOD]: { reactionSpent: {} } } });   // флага на актёре нет: это снятие (ForcedDeletion)
  assert.equal(state(m), "pending");
  w.flags["a.reactionSpent"] = { combat: "c", round: 1 };
  await ui_.onSpent(a, { flags: { [MOD]: { reactionSpent: w.flags["a.reactionSpent"] } } });
  assert.equal(state(m), "expired");
  assert.equal(state(old), "pending");
});

/* ---------- Реактивный удар ---------- */

test("захват персонажа: «уходит» тратит реакцию, вторая подсказка — отказ; Alt обходит; release возвращает", async () => {
  const w = world(), a = w.actor("a"), leave = strike(w, a, { leave: true }), other = strike(w, a);
  assert.deepEqual((await Promise.all([claimStrike(leave.id), claimStrike(other.id)])).map((r) => r.ok), [true, false]);
  assert.deepEqual(spentFlag(w, a), { combat: "c", round: 1 });
  assert.equal((await claimStrike(other.id, true)).ok, true);
  await releaseStrike(other.id);
  assert.deepEqual(spentFlag(w, a), { combat: "c", round: 1 }, "чужая трата цела");
  await releaseStrike(leave.id);
  assert.equal(spentFlag(w, a), null);
  assert.equal(state(leave), "pending");
});

test("NPC: реакций несколько — обе подсказки проходят, флаг не ставится, повтор по одной — отказ", async () => {
  const w = world(), a = w.actor("a"), one = strike(w, a, { npc: true }), two = strike(w, a, { npc: true });
  a.type = "npc";
  w.flags["a.reactionSpent"] = { combat: "c", round: 1 };
  assert.equal((await claimStrike(one.id)).ok, true);
  assert.equal((await claimStrike(one.id)).ok, false);
  assert.equal((await claimStrike(two.id)).ok, true);
  assert.equal(w.calls.spent, 0);
  const three = strike(w, a, { npc: true });
  await ui_.onSpent(a, { flags: { [MOD]: { reactionSpent: {} } } });
  assert.equal(state(three), "pending");
});

function fighter(w, rolls) {
  const a = w.actor("a"), done = { rolls: 0, damage: 0 };
  a.system = { actions: [{ item: { id: "s", name: "Меч", isMelee: true }, ready: true, damage: async () => { done.damage++; },
    variants: [{ label: "+9", roll: async () => { done.rolls++; const r = rolls(); if (r instanceof Error) throw r; return r; } }] }] };
  w.docs.set("Scene.S.Token.orc", { actor: {} });
  return { a, done, m: strike(w, a, { target: "Scene.S.Token.orc" }) };
}
const HIT = { options: { degreeOfSuccess: 2 } };

test("useStrike: отмена выбора оружия и окна броска, ошибка броска — реакция цела, подсказка ждёт", async () => {
  const w = world();
  let next = null;
  const { a, m, done } = fighter(w, () => next);
  dialogAnswer = null;
  assert.equal(await ui_.decide(m, "use"), false);
  assert.equal(w.sent.length, 0);
  dialogAnswer = { action: "ok", form: { map: "0" } };
  assert.equal(await ui_.decide(m, "use"), false);
  assert.deepEqual([spentFlag(w, a), state(m), done.damage], [null, "pending", 0]);
  next = new Error("boom");
  const error = console.error; console.error = () => {};
  try { assert.equal(await ui_.decide(m, "use"), false); } finally { console.error = error; }
  assert.deepEqual([spentFlag(w, a), state(m)], [null, "pending"]);
  next = HIT;
  assert.equal(await ui_.decide(m, "use"), true);
  assert.deepEqual([spentFlag(w, a), state(m), done.rolls, done.damage], [{ combat: "c", round: 1 }, "used", 3, 1]);
});

test("useStrike: реакция потрачена — отказ до выбора оружия; NPC бьёт по второй подсказке", async () => {
  const w = world(), { a, m, done } = fighter(w, () => HIT);
  dialogAnswer = { action: "ok", form: { map: "0" } };
  w.flags["a.reactionSpent"] = { combat: "c", round: 1 };
  const before = dialogs;
  assert.equal(await ui_.decide(m, "use"), false);
  assert.deepEqual([dialogs - before, done.rolls], [0, 0]);
  a.type = "npc";
  assert.equal(await ui_.decide(m, "use"), true);
  assert.equal(await ui_.decide(strike(w, a, { target: "Scene.S.Token.orc", npc: true }), "use"), true);
  assert.equal(done.rolls, 2);
});

test("«уходит»: карточка через useOnce после захвата; карточки нет — реакция вернулась", async () => {
  const w = world(), a = w.actor("a");
  let post = false;
  const item = { uuid: "Item.follow", name: "Преследование", type: "feat", slug: "no-escape", system: { traits: { value: [] } }, toMessage: async () => { if (post) w.message({ content: "card" }); } };
  w.docs.set(item.uuid, item);
  const m = strike(w, a, { leave: true, item: item.uuid });
  assert.equal(await ui_.decide(m, "use"), false);
  assert.deepEqual([spentFlag(w, a), state(m)], [null, "pending"]);
  post = true;
  assert.equal(await ui_.decide(m, "use"), true);
  assert.deepEqual([spentFlag(w, a), state(m)], [{ combat: "c", round: 1 }, "used"]);
});

test("персонажу с потраченной реакцией подсказка удара не создаётся, NPC — создаётся", async () => {
  const w = world(), a = w.actor("a");
  const token = (actor, disposition, uuid) => ({ actor, name: uuid, document: { uuid, disposition }, distanceTo: () => 5 });
  const holder = token(a, 1, "H"), src = token({ hitPoints: { value: 5 } }, -1, "S1");
  a.hitPoints = { value: 5 };
  a.items = [{ uuid: "Item.rs", slug: "reactive-strike", type: "action", name: "Удар" }];
  globalThis.canvas = { ready: true, scene: { id: "S" }, tokens: { placeables: [holder], get: () => src } };
  const move = { speaker: { scene: "S", token: "orc" }, flags: { pf2e: { origin: { rollOptions: ["origin:item:trait:move"] } } } };
  w.flags["a.reactionSpent"] = { combat: "c", round: 1 };
  await onTrigger(move);
  assert.equal(w.msgs.length, 0);
  a.type = "npc";
  await onTrigger(move);
  assert.equal(w.msgs.length, 1);
  assert.equal(w.msgs[0].flags[MOD].strike.npc, true);
  delete globalThis.canvas;
});

test("решённый вопрос уходит с карточки, остаётся «название — итог»", () => {
  const w = world(), a = w.actor("a"), c = card([["use"], ["skip"]]), note = {};
  c.box.closest = () => ({ querySelector: () => note });
  ui_.defineHint("asked", { asks: true, actor: (h) => h.actor });
  game.i18n.localize = () => "Использовано";
  ui_.bind(w.message({ flags: { [MOD]: { asked: { actor: a.uuid, itemName: "Щит", used: true } } } }), c.root);
  assert.equal(note.hidden, true);
  assert.equal(c.after[0].textContent, "Щит — Использовано");
});

test("переброс: проверяет сам реагирующий — имя не повторяется", async () => {
  await import("../scripts/builtin/failed.mjs");
  const w = world(), a = w.actor("a");
  const popup = (roller) => ui_.reactionWindowText(w.message({ flags: { [MOD]: { failed: { actor: a.uuid, roller, itemName: "И", actorName: "a", targetName: "b", state: "pending" } } } }), { id: "p" });
  assert.match(popup(a.uuid), /failed\.popupSelf/);
  assert.match(popup("Actor.z"), /failed\.popup:/);
});

test("скрытое имя второго участника прячется у игрока в окне и на карточке, ГМ видит настоящее", () => {
  const w = world(), a = w.actor("a"), note = { innerHTML: "Тайный получит урон" };
  game.pf2e = { settings: { tokens: { nameVisibility: true } } };
  globalThis.fromUuidSync = () => ({ playersCanSeeName: false, actor: {} });
  ui_.defineHint("hidden", { actor: (h) => h.actor, other: (h) => h.token, popup: (m) => `урон по ${m.flags[MOD].hidden.targetName}` });
  const m = w.message({ flags: { [MOD]: { hidden: { actor: a.uuid, token: "T", targetName: "Тайный" } } } });
  assert.equal(ui_.reactionWindowText(m, { id: "p", isGM: false }), "урон по PF2E_AUTOMATO.reactions.unknown");
  assert.equal(ui_.reactionWindowText(m, { id: "gm", isGM: true }), "урон по Тайный");
  const c = card([["skip"]]);
  c.root.querySelector = () => note;
  game.user = { id: "p", isGM: false };
  ui_.bind(m, c.root);
  assert.equal(note.innerHTML, "PF2E_AUTOMATO.reactions.unknown получит урон");
  delete globalThis.fromUuidSync;
});

test("урон по самому реагирующему: имя щита в окне не повторяется", async () => {
  await import("../scripts/builtin/shield-block.mjs");
  const w = world(), a = w.actor("a");
  assert.match(ui_.reactionWindowText(shield(w, a), { id: "p" }), /damaged\.popupSelf/);
  assert.match(ui_.reactionWindowText(shield(w, a, { guard: "Actor.g" }), { id: "p" }), /damaged\.popup:/);
});

test("реакция на атаку: скрытое имя атакующего прячется в шёпоте у игрока и видно ведущему", async () => {
  const { bind, defineHint } = await import("../scripts/reaction-hint.mjs");
  const saved = { game: globalThis.game, uuid: globalThis.fromUuidSync, El: globalThis.HTMLElement };
  try {
    defineHint("reactionNameTest", { other: () => "Scene.s.Token.t" });
    globalThis.fromUuidSync = () => ({ name: "Тайный & враг", playersCanSeeName: false, actor: { hasPlayerOwner: false } });
    globalThis.HTMLElement = class {};
    for (const isGM of [false, true]) {
      globalThis.game = { ...saved.game, user: { isGM }, i18n: { localize: (k) => k, format: (k) => k }, pf2e: { settings: { tokens: { nameVisibility: true } } } };
      const note = { innerHTML: "Тайный &amp; враг атакует" };
      bind({ flags: { "pf2e-automato": { reactionNameTest: { attackerName: "Тайный & враг", state: "used" } } } }, [{ querySelector: () => note, querySelectorAll: () => [] }]);
      assert.equal(note.innerHTML.includes("Тайный"), isGM);
    }
  } finally { globalThis.game = saved.game; globalThis.fromUuidSync = saved.uuid; globalThis.HTMLElement = saved.El; }
});
