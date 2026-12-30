// Окно «Призвать собаку?»: у игрока, использовавшего статуэтку (и владеющего хозяином), иначе у ведущего; всегда одно.
import { test } from "node:test";
import assert from "node:assert/strict";

let shown = [];
globalThis.foundry = { utils: { escapeHTML: (s) => s }, applications: { api: { DialogV2: class { static async wait() { shown.push("gm"); return null; } } } } };
const owner = { id: "p1", isGM: false, active: true }, other = { id: "p2", isGM: false, active: true }, gm = { id: "gm", isGM: true, active: true };
const hero = { name: "Герой", testUserPermission: (u) => u === owner };
const item = { slug: "wondrous-figurine-onyx-dog", uuid: "Item.dog", actor: hero, getFlag: () => null };
globalThis.fromUuid = async () => item;
globalThis.game = { user: gm, users: [gm, other, owner], time: { worldTime: 0 }, i18n: { localize: (k) => k, format: (k) => k, has: () => true } };
const { setSocket } = await import("../scripts/util.mjs");
const onyx = await import("../scripts/builtin/onyx-dog.mjs");
setSocket({ executeAsUser: async (_n, id, bid) => { shown.push(`${id}:${bid}`); return "no"; } });

const use = async (author) => {
  shown = [];
  await onyx.onMessage({ author, flags: { pf2e: { origin: { type: "equipment", uuid: "Item.dog" } } } });
  return shown;
};

test("окно — у использовавшего владельца; чужому, ушедшему и ведущему — окно ведущего", async () => {
  assert.deepEqual(await use(owner), ["p1:onyx-pick"]);
  assert.deepEqual(await use(other), ["gm"], "не владелец хозяина");
  assert.deepEqual(await use({ ...owner, active: false }), ["gm"]);
  assert.deepEqual(await use(gm), ["gm"], "использовал ведущий — игроку не уходит");
});

test("«once per week»: «Призвать» до перезарядки — отказ с предупреждением, Alt обходит", () => {
  const warns = [];
  globalThis.ui = { notifications: { warn: (m) => warns.push(m) } };
  let alt = false;
  game.keyboard = { isModifierActive: (m) => m === "Alt" && alt };
  const fresh = { getFlag: () => null }, recent = { getFlag: () => 0 };
  game.time.worldTime = 3600;
  assert.equal(onyx.recharged("yes", fresh), "yes");
  assert.equal(onyx.recharged("no", recent), "no");
  assert.equal(onyx.recharged("yes", recent), "no");
  assert.equal(warns.length, 1);
  alt = true;
  assert.equal(onyx.recharged("yes", recent), "yes", "Alt");
  alt = false;
  game.time.worldTime = 8 * 24 * 3600;
  assert.equal(onyx.recharged("yes", recent), "yes", "неделя прошла");
});
