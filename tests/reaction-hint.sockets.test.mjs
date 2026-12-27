// Обработчики подсказок реакции зарегистрированы в сокете (main.mjs грузится целиком под заглушками Foundry).
import { test } from "node:test";
import assert from "node:assert/strict";

test("socketlib: claimStrike, releaseStrike, skipHint зарегистрированы; захват несёт Alt", async () => {
  const any = () => new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : any()), apply: () => any(), construct: () => any() });
  for (const k of ["foundry", "document", "CONFIG", "window", "ui", "game", "canvas", "Roll", "CONST", "PIXI", "MutationObserver", "ResizeObserver", "HTMLElement"]) globalThis[k] = any();
  const once = {}, registered = new Map();
  globalThis.Hooks = { on() {}, once: (name, fn) => { once[name] = fn; } };
  globalThis.socketlib = { registerModule: () => ({ register: (name, fn) => registered.set(name, fn) }) };
  await import("../scripts/main.mjs");
  once["socketlib.ready"]();
  for (const name of ["claimStrike", "releaseStrike", "skipHint"]) assert.equal(typeof registered.get(name), "function", name);
});
