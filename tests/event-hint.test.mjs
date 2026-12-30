// Реакции на событие и контрзаклинание — общая подсказка (reaction-hint.mjs): состояния, срок, перезагрузка ведущего, гонки, несколько ячеек.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const MOD = "pf2e-automato";
let msgs, seq, warns;
const setPath = (o, path, v) => { const k = path.split("."); let x = o; for (const p of k.slice(0, -1)) x = x[p] ??= {}; x[k.at(-1)] = v; };
const mk = (data) => {
  const m = { id: `m${++seq}`, flags: {}, ...data };
  m.update = async (ch) => { await null; for (const [k, v] of Object.entries(ch)) setPath(m, k, v); fire("updateChatMessage", m, { flags: m.flags }); };
  m.delete = async () => { msgs.delete(m.id); fire("deleteChatMessage", m); };
  msgs.set(m.id, m); return m;
};
const users = [{ id: "gm", isGM: true, active: true }, { id: "p", isGM: false, active: true }, { id: "x", isGM: false, active: true }];
globalThis.game = {
  user: { id: "gm", isGM: true, isActiveGM: true }, users: Object.assign(users, { activeGM: users[0] }),
  messages: { get: (id) => msgs.get(id), get contents() { return [...msgs.values()]; } },
  settings: { get: (_m, k) => (k === "debug" ? false : "auto") },
  i18n: { localize: (k) => k, format: (k, d) => `${k}:${Object.values(d).join("|")}` }, modules: { get: () => null }, scenes: { contents: [] }
};
globalThis.ui = { notifications: { warn: (t) => warns.push(t), error: (t) => warns.push(t) } };
globalThis.ChatMessage = { create: async (d) => mk(d), getSpeaker: () => ({}) };
globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) }, utils: { setProperty: setPath, escapeHTML: String } };
globalThis.CONFIG = { PF2E: {} };

const ev = await import("../scripts/events.mjs");
const cs = await import("../scripts/counterspell.mjs");
const hold = await import("../scripts/hold.mjs");
const ui_ = await import("../scripts/reaction-hint.mjs");
const hooks = {};
globalThis.Hooks = { on: (name, fn) => { (hooks[name] ??= []).push(fn); }, once() {}, off() {} };
const fire = (name, ...args) => { for (const fn of hooks[name] ?? []) fn(...args); };
ev.init();   // хуки, будящие askHint

beforeEach(() => { msgs = new Map(); seq = 0; warns = []; hold.replayers.clear(); });

const owner = { uuid: "Actor.o", name: "o", testUserPermission: (u) => u.id === "p" };
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const hintOf = () => [...msgs.values()].find((m) => m.flags[MOD]?.eventHint);
const flag = (m) => m.flags[MOD].eventHint;
const open = async (extra = {}, ms) => {
  const res = ev.askHint(owner, { itemName: "Реакция", popup: "Текст <b>", ...extra }, ms);
  await wait(5);
  return { res, m: hintOf() };
};

test("карточка: ведущему и владельцу, текст экранирован, кнопки «Использовать: {название}» / «Пропустить», окно получателям", async () => {
  const { res, m } = await open();
  assert.deepEqual(m.whisper, ["gm", "p"]);
  assert.match(m.content, /Текст &lt;b&gt;/);
  assert.match(m.content, /data-af-reaction="use">PF2E_AUTOMATO\.reactions\.use:Реакция</);
  assert.match(m.content, /data-af-reaction="skip"/);
  assert.equal(ui_.reactionWindowText(m, { id: "p" }), "Текст <b>");
  assert.equal(ui_.reactionWindowText(m, { id: "x" }), null);
  assert.equal(ui_.skipDecides(m, game.user), false, "«Пропустить» в окне ГМа не решает за игрока онлайн");
  await ev.useHint(m.id);
  assert.equal(await res, "yes");
  assert.equal(ui_.hintIn(m).state, "used");
  assert.equal(ui_.reactionWindowText(m, { id: "p" }), null);
});

test("«Пропустить», гашение, удаление — null; повторное нажатие после решения ничего не меняет", async () => {
  let h = await open();
  await ui_.skipHint(h.m.id);
  assert.equal(await h.res, null);
  assert.deepEqual(await ev.useHint(h.m.id), { ok: true, skipped: true });
  assert.equal(flag(h.m).state, "skipped");
  msgs.clear();
  h = await open();
  await ui_.expire((x) => x.actor === owner.uuid);
  assert.equal(await h.res, null);
  assert.equal(flag(h.m).state, "expired");
  msgs.clear();
  h = await open();
  await h.m.delete();
  assert.equal(await h.res, null);
});

test("срок: без ответа — expired и null", async () => {
  const { res, m } = await open({}, 30);
  assert.equal(await res, null);
  assert.equal(flag(m).state, "expired");
});

test("одновременные ответы: побеждает первый, второй не переписывает", async () => {
  let h = await open();
  await Promise.all([ev.useHint(h.m.id), ui_.skipHint(h.m.id), ev.useHint(h.m.id)]);
  assert.equal(await h.res, "yes");
  assert.equal(flag(h.m).state, "used");
  msgs.clear();
  h = await open();
  await Promise.all([ui_.skipHint(h.m.id), ev.useHint(h.m.id)]);
  assert.equal(await h.res, null);
  assert.equal(flag(h.m).state, "skipped");
});

test("несколько ячеек: кнопка на каждую; ответ — выбранный вариант, чужой arg отклонён", async () => {
  const { res, m } = await open({ choices: [{ name: "К (3-й)", arg: "a:3" }, { name: "К (5-й)", arg: "a:5" }] });
  assert.equal(m.content.match(/data-af-reaction="use"/g).length, 2);
  assert.match(m.content, /data-af-arg="a:5">PF2E_AUTOMATO\.reactions\.use:К \(5-й\)</);
  assert.equal((await ev.useHint(m.id, "a:9")).ok, false);
  assert.equal(flag(m).state, "pending");
  await ev.useHint(m.id, "a:5");
  assert.equal(await res, "a:5");
});

const cast = (age = 0) => mk({ timestamp: Date.now() - age, flags: { [MOD]: { gate: { hold: "counter" } } } });
const orphan = (c, extra = {}) => mk({ ...extra, content: "data-af-reaction", flags: { [MOD]: { eventHint: { actor: owner.uuid, state: "pending", ms: 30_000, cast: c?.id } } } });

test("перезагрузка ведущего: потерянная подсказка гаснет, удержание выпускается; ждущая в этой вкладке не трогается", async () => {
  const c = cast(), lost = orphan(c);
  let replayed = 0;
  hold.replayers.add(async () => { replayed++; });
  const res = ev.askHint(owner, { itemName: "Р", popup: "т" });
  await wait(5);
  const live = [...msgs.values()].at(-1);
  await ev.sweepHints();
  assert.equal(flag(lost).state, "expired");
  assert.equal(flag(live).state, "pending");
  assert.deepEqual([hold.isHeld(c), replayed], [false, 1]);
  await ev.useHint(live.id);
  assert.equal(await res, "yes");
});

test("сотворение решено мимо подсказки (ГМ, страховка, удаление) — подсказка гаснет; пока удержано — нет", async () => {
  const c = cast(), h = orphan(c), other = orphan(cast());
  await cs.onCastSettled(c);
  assert.equal(flag(h).state, "pending");
  c.flags[MOD].gate = { hold: false };
  await cs.onCastSettled(c);
  assert.deepEqual([flag(h).state, flag(other).state], ["expired", "pending"]);
  await cs.onCastSettled(game.messages.get(flag(other).cast), true);
  assert.equal(flag(other).state, "expired");
});

test("реакция потрачена: подсказка гаснет, свободная (free) — нет", async () => {
  const paid = orphan(), free = orphan();
  flag(free).free = true;
  const actor = { uuid: owner.uuid, getFlag: () => ({ combat: "c", round: 1 }) };
  game.combats = [{ id: "c", round: 1, started: true, active: true, combatants: [{ actorId: undefined, actor }] }];
  await ui_.onSpent(actor, { flags: { [MOD]: { reactionSpent: {} } } });
  assert.deepEqual([flag(paid).state, flag(free).state], ["expired", "pending"]);
});

test("сроки: подсказка события живёт 120 с, не меньше и не больше", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const settle = () => new Promise((r) => setImmediate(r));
  const res = ev.askHint(owner, { itemName: "Р", popup: "т" });
  await settle(); t.mock.timers.tick(119_000); await settle();
  assert.equal(flag(hintOf()).state, "pending");
  t.mock.timers.tick(1_100); await settle(); await settle();
  assert.equal(await res, null);
  assert.equal(flag(hintOf()).state, "expired");
});

test("кнопка: уходит в сокет useEventHint с вариантом, повтор не предупреждает и не переписывает", async () => {
  const { setSocket } = await import("../scripts/util.mjs");
  const sent = [];
  setSocket({ executeAsUser: async (name, _uid, ...args) => { sent.push([name, ...args]); return { ok: true, result: await ev.useHint(...args) }; } });
  const { res, m } = await open({ choices: [{ name: "a", arg: "a:1" }, { name: "b", arg: "b:1" }] });
  assert.equal(await ui_.decide(m, "use", "b:1"), true);
  assert.equal(await ui_.decide(m, "use", "a:1"), true);
  assert.deepEqual(sent[0], ["useEventHint", m.id, "b:1"]);
  assert.equal(await res, "b:1");
  assert.deepEqual(warns, []);
  setSocket(null);
});

test("подсказка другого ведущего в сети, срок не вышел — не гасится и принимает ответ; вышел, не в сети или своя — потеряна", async () => {
  const gm2 = (extra = {}) => ({ timestamp: Date.now(), author: { id: "gm2", isGM: true, active: true }, ...extra });
  const live = orphan(null, gm2()), old = orphan(null, gm2({ timestamp: Date.now() - 31_000 })), gone = orphan(null, gm2({ author: { id: "gm2", isGM: true, active: false } }));
  const own = orphan(null, gm2({ author: { id: "gm", isGM: true, active: true } }));
  await ev.sweepHints();
  assert.deepEqual([live, old, gone, own].map((m) => flag(m).state), ["pending", "expired", "expired", "expired"]);
  assert.deepEqual(await ev.useHint(live.id), { ok: true });
  assert.equal(flag(live).state, "used");
});

test("ответ, которого никто не ждёт: expired, удержанное выпущено, отказ с сообщением", async () => {
  const c = cast(), lost = orphan(c);
  let replayed = 0;
  hold.replayers.add(async () => { replayed++; });
  const r = await ev.useHint(lost.id);
  assert.deepEqual([r.ok, r.reason, r.error], [false, "lost", "PF2E_AUTOMATO.events.reaction.lost"]);
  assert.deepEqual([flag(lost).state, hold.isHeld(c), replayed], ["expired", false, 1]);
});

test("трата не вышла после ответа — не «Использовано»; refuseHint чужое состояние не трогает", async () => {
  const hint = { itemName: "Р", popup: "т" };
  const res = ev.askHint(owner, hint);
  await wait(5);
  await ev.useHint(hint.id);
  await res;
  await ev.refuseHint(hint.id);
  assert.equal(flag(hintOf()).state, "expired");
  flag(hintOf()).state = "skipped";
  await ev.refuseHint(hint.id);
  assert.equal(flag(hintOf()).state, "skipped");
});

test("хуки контрзаклинания: выпуск сотворения и удаление карточки гасят его подсказку; окно короче страховки", async () => {
  cs.init();
  const a = cast(), b = cast(), ha = orphan(a), hb = orphan(b);
  await a.update({ [`flags.${MOD}.gate`]: { hold: false } });
  await wait();
  assert.deepEqual([flag(ha).state, flag(hb).state], ["expired", "pending"]);
  await b.delete();
  await wait();
  assert.equal(flag(hb).state, "expired");
  assert.ok(cs.WINDOW_MS < hold.COUNTER_STUCK_MS);
});

test("два варианта одновременно: записан первый, второй получает skipped (очередь useHint)", async () => {
  const { res, m } = await open({ choices: [{ name: "a", arg: "a:1" }, { name: "b", arg: "b:1" }] });
  assert.deepEqual(await Promise.all([ev.useHint(m.id, "a:1"), ev.useHint(m.id, "b:1")]), [{ ok: true }, { ok: true, skipped: true }]);
  assert.equal(await res, "a:1");
});

test("текст реакции: кто реагирует, чем и на что; на себя — без второго имени", () => {
  const who = { uuid: "Actor.o", name: "Вор" }, item = { name: "Ты следующий" };
  assert.equal(ev.reactionPrompt(who, item, { on: "hp0" }, { name: "Гоблин" }),
    "PF2E_AUTOMATO.events.reaction.prompt:Вор|Ты следующий|PF2E_AUTOMATO.events.reaction.trigger:PF2E_AUTOMATO.workshop.au.ev.on.hp0|Гоблин");
  assert.match(ev.reactionPrompt(who, item, { on: ["turn-start", "turn-end"] }, null, true),
    /promptFree:.*triggerAlone:PF2E_AUTOMATO\.workshop\.au\.ev\.on\.turn-start \/ PF2E_AUTOMATO\.workshop\.au\.ev\.on\.turn-end/);
});

test("повод по условию damage-taken:hp0 — «ПЗ упали до 0»", () => {
  assert.match(ev.reactionPrompt({ name: "Вор" }, { name: "Р" }, { on: "damage-taken", when: ["damage-taken:hp0"] }, null), /workshop\.au\.ev\.on\.hp0/);
});
