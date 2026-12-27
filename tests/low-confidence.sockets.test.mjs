// Права сокета «Применить (распознано)»: автору-игроку — только когда все неприменённые шаги на него самого.
import { test } from "node:test";
import assert from "node:assert/strict";

test("applyDerived: чужие шаги игрок-автор не применяет", async () => {
  const any = () => new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : any()), apply: () => any(), construct: () => any() });
  for (const k of ["foundry", "document", "CONFIG", "window", "ui", "game", "canvas", "Roll", "CONST", "PIXI", "MutationObserver", "ResizeObserver", "HTMLElement"]) globalThis[k] = any();
  const once = {}, registered = new Map();
  globalThis.Hooks = { on() {}, once: (name, fn) => { once[name] = fn; } };
  globalThis.socketlib = { registerModule: () => ({ register: (name, fn) => registered.set(name, fn) }) };
  await import("../scripts/main.mjs");
  once["socketlib.ready"]();
  const card = (to) => ({ author: { id: "pl" }, flags: { "pf2e-automato": { use: { rule: { onUse: { apply: [{ to }] } }, state: { derived: { pending: ["u0"], applied: [] } } } } } });
  const messages = new Map([["self", card("self")], ["other", card("target")]]);
  globalThis.game = { user: { id: "gm", isGM: true, isActiveGM: true }, users: new Map([["pl", { id: "pl", isGM: false }]]), messages, settings: { get: () => "off" }, modules: new Map() };
  const call = (id) => registered.get("applyDerived").call({ socketdata: { userId: "pl" } }, id, "u0");
  assert.equal((await call("other")).reason, "forbidden");
  assert.notEqual((await call("self")).reason, "forbidden");   // права пройдены, дальше — сам шаг
});
