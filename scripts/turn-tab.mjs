// Вкладка «Ход» боковой панели игрока и всё, что из-за неё уходит с карточек и из всплывающих уведомлений.
import { MOD, L } from "./util.mjs";
import { S } from "./settings.mjs";
import { rollTask } from "./chat.mjs";
import { decide } from "./reaction-hint.mjs";
import { parseMarker, rollOfRow } from "./saves.mjs";
import { toolbeltMessageTargets } from "./compat.mjs";
import { collectTasks, tasksOf, turnEnv, rolledKeys, ownResultKey, resultLine, tbRowOf, tbBroken } from "./turn-model.mjs";

export const TAB = "pafTurn";
const busy = new Set();   // id задач, чьё действие ещё идёт
const muted = new Set();   // id сообщений, чьи уведомления заглушены: после решения они не всплывают при перерисовке
const started = new Set();   // бои, начало которых уже было
let picked = null, last = null;   // выбор из «Потом»; последний свой итог: {messageId, key, seen: задачи на тот момент}
let shown = new Set();   // задачи последней отрисовки

/** Вкладка на экране: открыта в раскрытой панели или вынесена в окно. */
function toggleOn() {
  const tab = ui[TAB];
  document.body.classList.toggle("paf-turn-on", !!(tab && ((ui.sidebar?.expanded && tab.active) || tab.popout?.rendered)));
}

function badge() {
  const n = shown.size;
  for (const host of [ui.sidebar?.element?.querySelector(`nav.tabs [data-tab="${TAB}"]`)?.parentElement, ui[TAB]?.popout?.element?.querySelector(".window-title")]) {
    if (!host) continue;
    let el = host.querySelector(".paf-turn-badge");
    if (!el) { el = document.createElement("span"); el.className = "paf-turn-badge"; host.append(el); }
    el.textContent = n || "";
    el.hidden = !n;
  }
}

/** Контекст шаблона вкладки. */
function context() {
  const env = turnEnv(), { now, later, others, named } = collectTasks(game.messages.contents, game.user, env, picked);
  const all = now ? [now, ...later] : [];
  shown = new Set(all.map((t) => t.id));
  if (last && all.some((t) => !last.seen.has(t.id))) last = null;   // появилась следующая задача
  const noGm = !game.users.activeGM;
  if (now?.type === "save") {
    const mod = now.statistic && now.statistic !== "flat" ? fromUuidSync(now.actorUuid)?.getStatistic?.(now.statistic)?.check?.mod : null;
    now.mod = Number.isFinite(mod) ? (mod < 0 ? String(mod) : `+${mod}`) : null;
    const own = ["fortitude", "reflex", "will"].includes(now.statistic) ? `turn.tab.rollSave.${now.statistic}` : null;   // винительный падеж: подпись pf2e — именительный
    now.roll = own ? L(own) : L("turn.tab.roll", { stat: now.statLabel });
    now.broken = tbBroken.has(now.messageId);
  }
  if (now) Object.assign(now, { isSave: now.type === "save", off: noGm || busy.has(now.id), single: now.choices?.length === 1, choices: now.choices?.map((c) => ({ arg: c.arg, label: now.choices.length === 1 ? L(`turn.tab.verb.${now.verb}`) : c.name })) });
  // «Кто — что»: имя выделяем
  const waiting = others.map((s) => { const i = s.indexOf(" — "); return i < 0 ? { who: s } : { who: s.slice(0, i), what: s.slice(i) }; });
  return { noGm, now, later, waiting, named, empty: !now && !others.length, result: last && resultLine(game.messages.get(last.messageId), last.key, env) };
}

/** Бросок: при спасбросках Toolbelt жмём кнопку его строки (он пишет результат, перебрасывает и считает урон), иначе обычный путь карточки. */
async function roll(task) {
  const message = game.messages.get(task.messageId);
  const row = turnEnv().toolbelt && !message?.flags?.[MOD]?.use?.rule?.onUse?.check && tbRowOf(toolbeltMessageTargets(message), task.key);
  if (!row) return rollTask(task.messageId, task.key, task.tokenUuid);
  const sel = `.message[data-message-id="${message.id}"]`;
  const find = (root) => [...root.querySelectorAll(".pf2e-toolbelt-target-targetRows:not(.pf2e-toolbelt-target-damage) .target-row")]
    .filter((el) => el.querySelector(".name")?.textContent.trim() === row.name)[row.nth]?.querySelector('a.roll[data-action="roll-save"]');
  let root = ui.chat.element?.querySelector(sel), link = root && find(root);
  if (!link) {
    root = await message.renderHTML();   // сообщения нет в логе: Toolbelt дорисовывает строки асинхронно
    for (let i = 0; i < 30 && !(link = find(root)); i++) await new Promise((r) => setTimeout(r, 100));
  }
  if (!link) {
    tbBroken.add(message.id);
    ui.notifications.warn(L("turn.tab.tbMissing"));
    return redraw(message);
  }
  // у click() нет промиса: держим кнопку до результата Toolbelt
  let done, hook, timer;
  const wait = new Promise((r) => { done = r; });
  hook = Hooks.on("pf2e-toolbelt.rollSave", (p) => { if (p.message?.id === message.id && p.target?.id === task.key) done(); });
  timer = setTimeout(done, 15_000);
  link.click();
  try { await wait; } finally { clearTimeout(timer); Hooks.off("pf2e-toolbelt.rollSave", hook); }
}

function showInLog(id) {
  ui.sidebar.changeTab("chat", "primary");
  ui.sidebar.expand();
  ui.chat.element?.querySelector(`.message[data-message-id="${id}"]`)?.scrollIntoView({ block: "center" });
}

async function act(target) {
  const { turn, id, arg } = target.dataset;
  if (turn === "log") return showInLog(id);
  if (turn === "pick") { picked = id; return void ui[TAB].render(); }
  if (busy.has(id)) return;
  const task = game.messages.get(id.split(":")[0]) && collectTasks(game.messages.contents, game.user, null, id).now;
  if (task?.id !== id) return;
  busy.add(id);
  ui[TAB].render();
  try {
    if (turn === "roll") {
      const res = await roll(task);
      if (res?.ok === false && res.reason !== "no-gm") ui.notifications.warn(L("chat.failed", { reason: res.error ?? res.reason }));
    } else await decide(game.messages.get(task.messageId), turn, arg);
  } catch (e) {
    console.error(`${MOD} | turn ${turn}`, e);
    ui.notifications.error(L("chat.failed", { reason: e.message }));
  } finally { busy.delete(id); ui[TAB].render(); }
}

/** Ссылка на месте кнопок: куда они переехали. */
export function movedLink() {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "paf-ghost paf-turn-link";
  b.textContent = L("turn.tab.moved");
  b.addEventListener("click", () => ui[TAB]?.activate());
  return b;
}

/** renderChatMessageHTML (после reaction-hint.bind): кнопки своей подсказки — во вкладке; уведомление о задаче и своём броске глушим (CSS). */
export function onRender(message, html, env = null) {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || !game.user || game.user.isGM) return;
  const tasks = tasksOf(message, game.user, env);
  if (tasks[0]?.type === "hint") {
    const box = root.querySelector(".paf-card-actions");
    if (box) { box.classList.add("paf-turn-moved"); box.after(movedLink()); }
  }
  const marker = message.isAuthor && parseMarker(message.flags?.pf2e?.context?.options);
  if (tasks.length || marker) muted.add(message.id);
  if (muted.has(message.id)) root.classList.add("paf-turn-task");
}

/** Перерисовать карточку, только если она уже в логе: updateMessage отсутствующей вставил бы старую карточку в чат. Popout сайдбар обновляет сам. */
export function redraw(message) {
  const sel = `.message[data-message-id="${message.id}"]`;
  const chat = [ui.chat, ui.chat?.popout].find((c) => c?.element?.querySelector(sel));
  chat?.updateMessage(message);
}

/** Перерисовать карточки модуля в чате (кнопки возвращаются или уходят без изменения сообщения). */
function rerender(test = () => true) {
  for (const m of game.messages.contents) if (m.flags?.[MOD]?.use && test(m.flags[MOD].use)) redraw(m);
}

export function init() {
  Hooks.on("pf2e-automato.turnSince", () => { rerender(); ui[TAB]?.render(); });
  const { HandlebarsApplicationMixin } = foundry.applications.api, { AbstractSidebarTab, Sidebar } = foundry.applications.sidebar;
  CONFIG.ui[TAB] = class TurnTab extends HandlebarsApplicationMixin(AbstractSidebarTab) {
    static tabName = TAB;
    static DEFAULT_OPTIONS = { window: { title: "PF2E_AUTOMATO.turn.tab.title" } };
    static PARTS = { turn: { template: `modules/${MOD}/templates/turn-tab.hbs`, scrollable: [""] } };
    _canRender() { return game.user.isGM ? false : undefined; }   // вкладка ведущего — позже
    async _prepareContext() { return context(); }
    async _onRender(ctx, options) {
      await super._onRender(ctx, options);
      this.element.onclick = (ev) => { const t = ev.target.closest("[data-turn]"); if (t && !t.disabled) act(t).catch((e) => console.error(`${MOD} | turn`, e)); };
      badge();
    }
  };
  Sidebar.TABS = Object.fromEntries(Object.entries(Sidebar.TABS).flatMap(([k, v]) =>
    (k === "chat" ? [[k, v], [TAB, { tooltip: "PF2E_AUTOMATO.turn.tab.title", icon: "fa-solid fa-hourglass-half" }]] : [[k, v]])));

  Hooks.on("renderChatMessageHTML", (m, html) => { try { onRender(m, html); } catch (e) { console.error(`${MOD} | turn render`, e); } });
  // бросок удержан или отпущен (hold.mjs): сама карточка не менялась — перерисовать, чтобы «Бросить» ушла и вернулась
  const held = (m) => {
    if (!m.flags?.[MOD]?.gate) return;
    const key = parseMarker(m.flags.pf2e?.context?.options)?.tokenKey ?? m.speaker?.token;
    for (const card of game.messages.contents) if (card.flags?.[MOD]?.use && rollOfRow(m, card, key)) redraw(card);
  };
  for (const h of ["createChatMessage", "updateChatMessage", "deleteChatMessage"]) Hooks.on(h, held);
  Hooks.on("renderSidebar", () => { badge(); toggleOn(); });
  for (const h of ["changeSidebarTab", "collapseSidebar", "renderTurnTab", "closeTurnTab"]) Hooks.on(h, () => setTimeout(toggleOn));   // после смены состояния
}

export function ready() {
  if (game.user.isActiveGM && !S.get("turnSince")) S.set("turnSince", Date.now());
  if (game.user.isGM) return;
  for (const c of game.combats) if (c.started) started.add(c.id);
  const refresh = foundry.utils.debounce(() => ui[TAB]?.render(), 100);
  for (const h of ["createChatMessage", "deleteChatMessage", "updateActor", "userConnected"]) Hooks.on(h, refresh);
  Hooks.on("updateChatMessage", (m, ch) => {
    const keys = rolledKeys(ch);
    const key = keys.length ? ownResultKey(m, keys, game.user) : null;
    if (key) last = { messageId: m.id, key, seen: shown };
    refresh();
  });
  Hooks.on("updateCombat", (c, ch) => {
    if ("turn" in ch || "round" in ch) last = null;
    // сама вкладка открывается только при начале боя и только в раскрытой панели
    if (c.started && !started.has(c.id)) { started.add(c.id); if (ui.sidebar.expanded) ui.sidebar.changeTab(TAB, "primary"); }
    refresh();
  });
  Hooks.on("deleteCombat", (c) => { rerender((use) => use.at?.combat === c.id); refresh(); });
  ui[TAB]?.render();
}
