import { MOD } from "./util.mjs";
import { summonPacks } from "./summon-index.mjs";

const MODES = {
  "mode.zone": "auto", "mode.effect": "auto", "mode.challenge": "auto",
  "mode.apply": "button", "mode.damage": "same", "mode.target": "auto", "mode.actions": "auto", "mode.links": "auto",
  "mode.reaction": "auto", "mode.macro": "auto", "mode.limits": "auto", "mode.shieldBlock": "auto", "mode.damageGate": "auto", "mode.frightened": "auto", "mode.sickened": "auto", "mode.healTime": "auto", "mode.computed": "auto"
};
const TWO_STATE = new Set(["mode.reaction", "mode.macro", "mode.limits", "mode.damageGate", "mode.shieldBlock", "mode.frightened", "mode.sickened", "mode.healTime", "mode.links", "mode.computed"]);   // auto | off
// свои подписи значений там, где «Автоматически / По кнопке» непонятно; порядок — как в списке
const LABELS = {
  "mode.damage": { same: "sameAsApply", auto: "auto", button: "button", off: "off" },
  "mode.target": { auto: "forbid", button: "warn", off: "off" },
  "mode.actions": { auto: "window", button: "cardButton", off: "system" }
};
const ON_CHANGE = { "mode.macro": "macroMode", "mode.actions": "actionsMode" };

export const S = {
  get: (key) => game.settings.get(MOD, key),
  set: (key, val) => game.settings.set(MOD, key, val)
};

// Счётчик версии каталогов: кэши производных данных (значки) сверяются с ним.
export const rev = { n: 0 };

/** kind — ключ MODES без «mode.». Урон со значением same следует за «Состояниями по степеням». */
export function modeOf(kind) {
  const m = S.get(`mode.${kind}`);
  return m === "same" ? S.get("mode.apply") : m;
}

/** Режим вида с учётом уверенности: low при auto — только кнопкой. get — подмена источника режима (чистые вызывающие). */
export const effectiveMode = (kind, use, get = modeOf) => {
  const m = get(kind);
  return m === "auto" && use?.confidence === "low" ? "button" : m;
};

const SPLIT = [["macro", "actions"], ["macro", "healTime"], ["limits", "target"]];
/** Разово у ведущего: части, вынесенные из старых режимов, наследуют их «Выключено». Урону перенос не нужен (same). */
export async function splitModes() {
  if (S.get("modesSplit")) return;
  for (const [from, to] of SPLIT) if (modeOf(from) === "off") await S.set(`mode.${to}`, "off");
  await S.set("modesSplit", true);
}

// Подвкладки раздела модуля в окне настроек; порядок ключей — порядок строк. Чего нет в списке — в «Прочее».
export const TABS = {
  rolls: ["mode.challenge", "mode.apply", "mode.damage", "mode.damageGate", "mode.links", "challenge.messageMode"],
  use: ["mode.target", "mode.actions", "mode.limits", "mode.computed", "whatif.odds", "summon.packs"],
  effects: ["mode.effect", "mode.zone", "sustain.parse", "mode.frightened", "mode.sickened", "mode.healTime", "affliction.noteMode", "vision.marks", "formTokens"],
  reactions: ["mode.reaction", "reaction.showWindow", "mode.shieldBlock"],
  other: ["mode.macro", "yieldToAutomations", "resumeMinutes", "nexusTokens", "debug"]
};
const TAB_GROUP = "paf-settings";

/** renderSettingsConfig: строки раздела разложить по подвкладкам. Переключает и помнит вкладку сама Foundry (changeTab), сохранение и поиск — её же. */
function addTabs(app, html) {
  const root = html.querySelector(`section[data-category="${MOD}"]`);
  const rows = new Map([...(root?.querySelectorAll(":scope > .form-group") ?? [])].map((el) => [(el.querySelector("[name]")?.name ?? el.querySelector("[data-key]")?.dataset.key ?? "").slice(MOD.length + 1), el]));
  if (rows.size < 6) return;   // у игрока две настройки — делить нечего
  const known = new Set(Object.values(TABS).flat()), rest = [...rows.keys()].filter((k) => !known.has(k));
  const active = app.tabGroups[TAB_GROUP] ??= "paf-rolls";
  const nav = document.createElement("nav");
  nav.className = "tabs paf-settings-tabs";
  const sections = Object.entries(TABS).map(([id, keys]) => {
    const tab = `paf-${id}`, on = tab === active, sec = document.createElement("section");
    nav.insertAdjacentHTML("beforeend", `<button type="button" class="plain${on ? " active" : ""}" data-action="tab" data-group="${TAB_GROUP}" data-tab="${tab}" aria-pressed="${on}">${game.i18n.localize(`PF2E_AUTOMATO.settings.tabs.${id}`)}</button>`);
    sec.className = `tab paf-settings-tab${on ? " active" : ""}`;
    Object.assign(sec.dataset, { group: TAB_GROUP, tab });
    sec.append(...[...keys, ...(id === "other" ? rest : [])].map((k) => rows.get(k)).filter(Boolean));
    return sec;
  });
  root.prepend(nav, ...sections);
}

/** Меню выбора компендиумов-источников: флажки по всем Actor-компендиумам мира. Класс строится при init (ApplicationV2 есть только в Foundry). */
function summonPacksMenu() {
  const L = (k) => game.i18n.localize(k);
  const esc = (s) => foundry.utils.escapeHTML(String(s));
  return class SummonPacksMenu extends foundry.applications.api.ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: `${MOD}-summon-packs`, tag: "form", position: { width: 460 }, window: { title: "PF2E_AUTOMATO.settings.summon.packs.title", contentClasses: ["standard-form"] },
      form: { closeOnSubmit: true, handler: async (_ev, _form, data) => { const v = data.object.pack ?? []; await S.set("summon.packs", Array.isArray(v) ? v : [v]); } },
      actions: { reset: async function () { await S.set("summon.packs", []); this.close(); } }
    };
    async _renderHTML() {
      const cur = new Set(summonPacks());   // пусто в настройке — отмечены бестиарии по умолчанию
      const rows = game.packs.filter((p) => p.documentName === "Actor").sort((a, b) => a.title.localeCompare(b.title))
        .map((p) => `<label class="checkbox"><input type="checkbox" name="pack" value="${esc(p.collection)}"${cur.has(p.collection) ? " checked" : ""}> ${esc(p.title)} <small>${esc(p.metadata.packageName)}</small></label>`);
      return `<div class="form-group stacked" style="max-height:60vh;overflow:auto">${rows.join("") || esc(L("PF2E_AUTOMATO.settings.summon.packs.empty"))}</div>
        <footer class="form-footer"><button type="button" data-action="reset">${esc(L("PF2E_AUTOMATO.settings.summon.packs.default"))}</button><button type="submit">${esc(L("PF2E_AUTOMATO.settings.summon.packs.save"))}</button></footer>`;
    }
    _replaceHTML(html, content) { content.innerHTML = html; }
  };
}

export function init() {
  const name = (k) => `PF2E_AUTOMATO.settings.${k}.name`;
  const hint = (k) => `PF2E_AUTOMATO.settings.${k}.hint`;
  const reg = (key, data) => game.settings.register(MOD, key, { name: name(key), hint: hint(key), config: true, scope: "world", ...data });

  for (const [key, def] of Object.entries(MODES)) {
    const labels = LABELS[key] ?? { auto: "auto", ...(!TWO_STATE.has(key) && { button: "button" }), off: "off" };
    const choices = Object.fromEntries(Object.entries(labels).map(([v, l]) => [v, `PF2E_AUTOMATO.mode.${l}`]));
    reg(key, { type: String, default: def, choices, ...(ON_CHANGE[key] && { onChange: (v) => Hooks.callAll(`pf2e-automato.${ON_CHANGE[key]}`, v) }) });
  }
  game.settings.register(MOD, "modesSplit", { scope: "world", config: false, type: Boolean, default: false });
  // вкладка «Ход»: с какого момента сообщения становятся задачами (пишет ведущий на первом запуске); 0 — задач нет
  game.settings.register(MOD, "turnSince", { scope: "world", config: false, type: Number, default: 0, onChange: () => Hooks.callAll("pf2e-automato.turnSince") });
  reg("whatif.odds", {
    type: String, default: "vague",
    choices: { exact: "PF2E_AUTOMATO.settings.whatif.odds.exact", vague: "PF2E_AUTOMATO.settings.whatif.odds.vague", mark: "PF2E_AUTOMATO.settings.whatif.odds.mark" }
  });
  reg("sustain.parse", { type: Boolean, default: true });   // Sustain из чата pf2e засчитывается якорю автора
  reg("yieldToAutomations", { type: Boolean, default: true });
  reg("challenge.messageMode", {
    type: String, default: "gm",
    choices: { public: "PF2E_AUTOMATO.messageMode.public", gm: "PF2E_AUTOMATO.messageMode.gm" }
  });
  reg("affliction.noteMode", {
    type: String, default: "public",
    choices: { public: "PF2E_AUTOMATO.messageMode.public", gm: "PF2E_AUTOMATO.messageMode.gm" }
  });
  reg("reaction.showWindow", { type: Boolean, default: true, scope: "client" });
  reg("vision.marks", { type: Boolean, default: true, onChange: (on) => Hooks.callAll("pf2e-automato.visionMarks", on) });
  reg("resumeMinutes", { type: Number, default: 30, range: { min: 1, max: 1440, step: 1 } });
  game.settings.register(MOD, "summon.packs", { name: name("summon.packs"), hint: hint("summon.packs"), scope: "world", config: false, type: Array, default: [] });   // [] = бестиарии pf2e (summon-index.mjs)
  game.settings.registerMenu(MOD, "summon.packs", { name: name("summon.packs"), label: `PF2E_AUTOMATO.settings.summon.packs.menu`, hint: hint("summon.packs"), icon: "fa-solid fa-book-skull", type: summonPacksMenu(), restricted: true });
  game.settings.register(MOD, "catalog", { scope: "world", config: false, type: Object, default: { bySource: {}, bySlug: {} }, onChange: () => { rev.n++; } });
  game.settings.register(MOD, "debug", { name: name("debug"), hint: hint("debug"), scope: "client", config: true, type: Boolean, default: false });
  Hooks.on("renderSettingsConfig", addTabs);
}
