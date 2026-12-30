// Права сокета dismissDog: отозвать собаку может ведущий и владелец актёра-хозяина статуэтки.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) }, applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (c) => c, DialogV2: class {} } } };
globalThis.CONFIG = { PF2E: {} };
await import("../scripts/macros.mjs");   // до Hooks: иначе реестр builtin вешает хуки с DOM
globalThis.Hooks = { once() {}, on() {} };
const { HANDLERS } = await import("../scripts/main.mjs");

const gm = { id: "gm", isGM: true }, owner = { id: "p1", isGM: false }, other = { id: "p2", isGM: false };
let deleted = 0;
const dog = { getFlag: () => ({ owner: "Actor.hero" }), delete: async () => { deleted++; } };
const hero = { testUserPermission: (u) => u === owner };
globalThis.fromUuid = async (u) => (u === "Actor.hero" ? hero : null);
globalThis.game = { user: { id: "gm", isGM: true, isActiveGM: true }, users: Object.assign([gm, owner, other], { get: (id) => [gm, owner, other].find((u) => u.id === id), activeGM: { id: "gm" } }), actors: { get: (id) => (id === "dog" ? dog : null) }, scenes: [] };

test("dismissDog: владелец и ведущий — да, посторонний и чужой id — нет", async () => {
  const call = (user, id = "dog") => HANDLERS.dismissDog.call({ socketdata: { userId: user.id } }, id);
  assert.deepEqual(await call(other), { ok: false, reason: "forbidden" });
  assert.deepEqual(await call(owner, "nope"), { ok: false, reason: "forbidden" });
  assert.equal(deleted, 0);
  assert.deepEqual(await call(owner), { ok: true, result: true });
  assert.deepEqual(await call(gm), { ok: true, result: true });
  assert.equal(deleted, 2);
});
