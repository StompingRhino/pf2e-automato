// Режимы настроек: у каждого есть подписи, урон по умолчанию следует за «Состояниями по степеням», прежние значения мира сохраняют смысл.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const values = {}, regs = {}, fired = [];
globalThis.game = {
  settings: { get: (_m, k) => values[k] ?? regs[k]?.default, set: async (_m, k, v) => { values[k] = v; }, register: (_m, k, d) => { regs[k] = d; }, registerMenu() {} },
  modules: { get: () => null }, i18n: { localize: (k) => k }
};
globalThis.foundry = { applications: { api: { ApplicationV2: class {} } } };
globalThis.Hooks = { callAll: (...a) => fired.push(a), on() {}, once() {} };
const { init, modeOf, splitModes, TABS } = await import("../scripts/settings.mjs");
init();
const modes = Object.entries(regs).filter(([k]) => k.startsWith("mode."));

test("урон: same следует за apply, своё значение — нет", () => {
  assert.equal(modeOf("damage"), "button");
  values["mode.apply"] = "auto"; assert.equal(modeOf("damage"), "auto");
  values["mode.apply"] = "off"; assert.equal(modeOf("damage"), "off");
  values["mode.damage"] = "button"; assert.equal(modeOf("damage"), "button");
  assert.equal(modeOf("apply"), "off");
});

test("у каждого режима умолчание есть среди значений, есть off, name/hint и подписи на обоих языках", () => {
  assert.equal(modes.length, 17);
  for (const lang of ["ru", "en"]) {
    const read = (f) => JSON.parse(readFileSync(new URL(`../lang/${lang}/${f}.json`, import.meta.url), "utf8")).PF2E_AUTOMATO;
    const labels = read("common").mode, texts = read("settings").settings.mode;
    for (const [key, d] of modes) {
      assert.ok(d.default in d.choices && "off" in d.choices, key);
      for (const l of Object.values(d.choices)) assert.ok(labels[l.split(".").at(-1)], `${lang} ${l}`);
      const t = texts[key.slice(5)];
      assert.ok(t?.name && t?.hint, `${lang} ${key}`);
    }
  }
});

test("смена числа действий и макросов сообщает подписчикам", () => {
  regs["mode.actions"].onChange("off"); regs["mode.macro"].onChange("auto");
  assert.deepEqual(fired, [["pf2e-automato.actionsMode", "off"], ["pf2e-automato.macroMode", "auto"]]);
});

test("splitModes: выключенные прежние режимы разово переходят на вынесенные части", async () => {
  for (const k of Object.keys(values)) delete values[k];
  await splitModes();
  assert.deepEqual(values, { modesSplit: true });
  delete values.modesSplit; values["mode.macro"] = "off"; values["mode.limits"] = "off";
  await splitModes();
  assert.deepEqual(["actions", "healTime", "target"].map(modeOf), ["off", "off", "off"]);
  values["mode.actions"] = "auto";
  await splitModes();
  assert.equal(modeOf("actions"), "auto");
});

test("подвкладки: каждая видимая настройка ровно в одной, лишних ключей нет, названия на обоих языках", () => {
  const listed = Object.values(TABS).flat();
  assert.equal(new Set(listed).size, listed.length);
  const elsewhere = ["formTokens", "nexusTokens"];   // form-token.mjs, nexus-tokens.mjs
  const shown = [...Object.keys(regs).filter((k) => regs[k].config), "summon.packs", ...elsewhere];
  assert.deepEqual([...listed].sort(), shown.sort());
  for (const lang of ["ru", "en"]) {
    const tabs = JSON.parse(readFileSync(new URL(`../lang/${lang}/settings.json`, import.meta.url), "utf8")).PF2E_AUTOMATO.settings.tabs;
    assert.deepEqual(Object.keys(tabs), Object.keys(TABS));
  }
});
