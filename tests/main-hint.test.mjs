// main.mjs: сокет подсказки события закрыт для чужого; новый активный ведущий (второй уже в сети) гасит потерянные подсказки.
import { test } from "node:test";
import assert from "node:assert/strict";

const MOD = "pf2e-automato";
const setPath = (o, path, v) => { const k = path.split("."); let x = o; for (const p of k.slice(0, -1)) x = x[p] ??= {}; x[k.at(-1)] = v; };
const msgs = new Map();
const hint = { id: "h", content: "data-af-reaction", flags: { [MOD]: { eventHint: { actor: "Actor.o", state: "pending", ms: 30_000 } } }, async update(ch) { for (const [k, v] of Object.entries(ch)) setPath(hint, k, v); } };
msgs.set("h", hint);
const users = [{ id: "gm", isGM: true, active: true }, { id: "x", isGM: false, active: true }, { id: "p", isGM: false, active: true }];
const once = {}, registered = {};
globalThis.Hooks = { on() {}, once: (name, fn) => { (once[name] ??= []).push(fn); }, off() {} };
globalThis.socketlib = { registerModule: () => ({ register: (n, fn) => { registered[n] = fn; }, executeForOtherGMs: async () => {} }) };
globalThis.game = {
  user: { id: "gm", isGM: true, isActiveGM: false },
  users: Object.assign([...users], { activeGM: users[0], get: (id) => users.find((u) => u.id === id) }),
  messages: { get: (id) => msgs.get(id), get contents() { return [...msgs.values()]; } },
  settings: { get: () => "off" }, i18n: { localize: (k) => k, format: (k) => k }, modules: { get: () => ({}) }, scenes: { contents: [] }, combats: []
};
globalThis.document = { addEventListener() {}, visibilityState: "visible" };
globalThis.addEventListener = () => {};
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.ui = { notifications: { warn() {}, info() {}, error() {} } };
globalThis.fromUuid = async () => ({ testUserPermission: (u) => u.id === "p" });
globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) }, utils: { setProperty: setPath, getRoute: (p) => p, debounce: (fn) => fn }, applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (c) => c, DialogV2: class {} }, handlebars: { getTemplate: async () => null } } };
globalThis.CONFIG = { PF2E: {}, Item: {}, Actor: { documentClass: class { spellcasting = new (class { get() {} })(); } } };
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
game.packs = { get: () => null };
game.actors = [];

await import("../scripts/main.mjs");
for (const fn of once["socketlib.ready"]) fn();

test("rollSaveFor «all»: игрок не может, даже владея всеми целями", async () => {
  game.user.isActiveGM = true;
  msgs.set("card", { id: "card", flags: { [MOD]: { use: { rule: { onUse: { targets: "selected", challenge: { statistic: "will" } } }, targets: [{ key: "t", uuid: "tok" }] } } } });
  globalThis.fromUuidSync = () => ({ id: "t", actor: { testUserPermission: () => true } });
  assert.deepEqual(await registered.rollSaveFor.call({ socketdata: { userId: "p" } }, "card", "all"), { ok: false, reason: "forbidden" });
  delete globalThis.fromUuidSync;
  msgs.delete("card");
});

test("useEventHint: чужому — forbidden, подсказка не тронута", async () => {
  game.user.isActiveGM = true;
  const r = await registered.useEventHint.call({ socketdata: { userId: "x" } }, "h");
  assert.deepEqual(r, { ok: false, reason: "forbidden" });
  assert.equal(hint.flags[MOD].eventHint.state, "pending");
  Object.assign(hint, { timestamp: Date.now(), author: { id: "gm2", isGM: true, active: true } });   // ответ ждёт другой ведущий
  assert.deepEqual(await registered.useEventHint.call({ socketdata: { userId: "p" } }, "h"), { ok: true, result: { ok: true } });
  assert.equal(hint.flags[MOD].eventHint.state, "used");
  Object.assign(hint, { author: null });
  hint.flags[MOD].eventHint.state = "pending";
  game.user.isActiveGM = false;
});

test("onLead: второй ведущий не лидер, пока активен первый; первый ушёл — потерянная подсказка гаснет", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
  const leader = await import("../scripts/leader.mjs");
  await once.ready.at(-1)();   // ready самого main.mjs
  t.mock.timers.tick(leader.BEAT); await settle();
  assert.equal(hint.flags[MOD].eventHint.state, "pending", "пока активен другой ведущий — не трогаем");
  game.user.isActiveGM = true;
  t.mock.timers.tick(leader.BEAT); await settle();
  assert.equal(hint.flags[MOD].eventHint.state, "expired");
});
