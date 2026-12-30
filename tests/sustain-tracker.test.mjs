// Напоминание pf2e-auto-action-tracker о поддерживаемом заклинании не дублирует наше «Поддержать / Прекратить».
import test from "node:test";
import assert from "node:assert/strict";
import { trackerDuplicate } from "../scripts/sustain.mjs";

const items = new Map([
  ["spell", { type: "spell", system: { duration: { sustained: true } } }],
  ["instant", { type: "spell", system: { duration: { sustained: false } } }],
  ["effect", { type: "effect", system: { duration: { sustained: true } } }]
]);
const card = (id) => `<div class="pf2e-auto-action-tracker-sustain-card"><button data-action="sustain-yes" data-actor-id="a1" data-item-id="${id}">Sustain</button></div>`;
const msg = (content, actor = { items }) => ({ content, actor });
const modes = { "mode.effect": "auto", "mode.challenge": "auto" };
globalThis.game = { users: { activeGM: {} }, settings: { get: (_, k) => modes[k] } };

test("заклинание гасится, в том числе по id актёра из кнопки", () => {
  assert.equal(trackerDuplicate(msg(card("spell"))), true);
  game.actors = new Map([["a1", { items }]]);
  assert.equal(trackerDuplicate(msg(card("spell"), null)), true);
});
test("эффект, обычное заклинание, неизвестный предмет и чужие сообщения не трогаем", () => {
  for (const id of ["effect", "instant", "нет"]) assert.equal(trackerDuplicate(msg(card(id))), false);
  assert.equal(trackerDuplicate(msg('<button data-item-id="spell">Sustain</button>')), false);
  assert.equal(trackerDuplicate({}), false);
});
test("карточку «Sustaining X», оба режима «Выкл.» и отсутствие ГМа не трогаем", () => {
  const container = `<div class="pf2e-auto-action-tracker-sustain-card-container"><div data-actor-id="a1" data-item-id="spell"></div></div>`;
  assert.equal(trackerDuplicate(msg(container)), false);
  modes["mode.effect"] = modes["mode.challenge"] = "off";
  assert.equal(trackerDuplicate(msg(card("spell"))), false);
  modes["mode.effect"] = "auto";
  const gm = game.users.activeGM; game.users.activeGM = null;
  assert.equal(trackerDuplicate(msg(card("spell"))), false);
  game.users.activeGM = gm;
  assert.equal(trackerDuplicate(msg(card("spell"))), true);
});
