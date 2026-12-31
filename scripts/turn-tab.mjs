// Вкладка «Ход» боковой панели игрока и всё, что из-за неё уходит с карточек и из всплывающих уведомлений.
import { MOD, L } from "./util.mjs";
import { S } from "./settings.mjs";
import { rollTask } from "./chat.mjs";
import { decide, hintIn, settleButtons } from "./reaction-hint.mjs";
import { promptOf, superseded } from "./turn-prompts.mjs";
import { retchAct } from "./turn-conditions.mjs";
import { escapeAct } from "./escape.mjs";
import { sustainAct, reshapeAct } from "./sustain.mjs";
import { rageAct } from "./builtin/rage.mjs";
import { followAct } from "./builtin/strike-effects.mjs";
import { parseMarker, rollOfRow } from "./saves.mjs";
import { toolbeltMessageTargets } from "./compat.mjs";
import { isCard } from "./damage-button.mjs";
import { collectTasks, tableModel, tasksOf, turnEnv, lastResult, tbRowOf, tbBroken, strikeState, strikeCardOpen, damagedAttack, rerollPoints, isAttack, isStrikeCard, broken, STRIKE_BUTTONS,
  cardOpen, cardCss, consumed, isStepCard, logEl, turnKeyOf, CARD_STEPS, stale, summoning, sustainEnded } from "./turn-model.mjs";

export const TAB = "pafTurn";
const busy = new Set();   // id задач, чьё действие ещё идёт
const muted = new Set();   // id сообщений, чьи уведомления заглушены: после решения они не всплывают при перерисовке
const started = new Set();   // бои, начало которых уже было
let picked = null, last = null;   // выбор из «Потом»; строка итога последней отрисовки (для переброса по ней)
let pressing = null, marking = null;   // атака, чей «Урон» нажат из вкладки; запись её отметки damaged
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
export function context() {
  if (game.user.isGM) {
    const table = tableModel(game.messages.contents, game.user, turnEnv(), picked);
    shown = new Set(table.badge);
    return { table };
  }
  const env = turnEnv(), { now, later, optional = [], others, named } = collectTasks(game.messages.contents, game.user, env, picked);
  const all = now ? [now, ...later] : [];
  shown = new Set(all.map((t) => t.id));
  const noGm = !game.users.activeGM;
  if (now?.type === "save") {
    const mod = now.statistic && now.statistic !== "flat" ? fromUuidSync(now.actorUuid)?.getStatistic?.(now.statistic)?.check?.mod : null;
    now.mod = Number.isFinite(mod) ? (mod < 0 ? String(mod) : `+${mod}`) : null;
    const own = ["fortitude", "reflex", "will"].includes(now.statistic) ? `turn.tab.rollSave.${now.statistic}` : null;   // винительный падеж: подпись pf2e — именительный
    now.roll = own ? L(own) : L("turn.tab.roll", { stat: now.statLabel });
    now.broken = tbBroken.has(now.messageId);
  }
  if (now?.type === "strike") Object.assign(now, { isStrike: true, off: busy.has(now.id), single: now.buttons.length === 1, inLog: !!logEl(now.messageId), rerollLabel: now.reroll ? L("turn.tab.reroll", { n: now.reroll }) : null });
  if (now?.type === "card") Object.assign(now, { isCard: true, off: busy.has(now.id), inLog: !!now.steps, rerollLabel: now.reroll ? L("turn.tab.reroll", { n: now.reroll }) : null,
    steps: (now.steps ?? []).map((s, _i, list) => ({ label: s.label, arg: stepArg(s), single: list.length === 1, off: busy.has(now.id) || (noGm && s.sel === "[data-af-summon]") })) });   // призыв создаёт ведущий
  if (now?.type === "prompt") Object.assign(now, { isPrompt: true, off: busy.has(now.id), single: now.buttons.length === 1 });   // в «Сейчас» — только Вспыльчивость, ведущий ей не нужен
  if (now && !now.isStrike && !now.isCard && !now.isPrompt) Object.assign(now, { isSave: now.type === "save", off: noGm || busy.has(now.id), single: now.choices?.length === 1, choices: now.choices?.map((c) => ({ arg: c.arg, label: now.choices.length === 1 ? L(`turn.tab.verb.${now.verb}`) : c.name })) });
  // «Кто — что»: имя выделяем
  const waiting = others.map((s) => { const i = s.indexOf(" — "); return i < 0 ? { who: s } : { who: s.slice(0, i), what: s.slice(i) }; });
  for (const t of optional) t.off = (noGm && t.kind !== "rage") || busy.has(t.id);   // Вспыльчивость — действие самого игрока
  return { noGm, now, later, optional, waiting, named, empty: !now && !optional.length && !others.length, result: resultContext(env, now) };
}

/** Блок своего итога и переброс по нему. */
function resultContext(env, now) {
  env.attackOf = attackOf;
  last = lastResult(game.user, env);
  // эту атаку или итоги целей этой карточки уже показывает задача — не дублируем
  if (!last || (now && ((!last.key && now.messageId === last.messageId && now.waiting?.length) || (last.attackId && [now.messageId, now.rerollId].includes(last.attackId))))) return null;
  let n = 0;
  if (last.rollId) n = now?.rerollId === last.rollId ? 0 : rerollPoints(game.messages.get(last.rollId));
  // спасбросок Toolbelt: сообщения броска нет — можно ли перебросить, знает только его строка
  else if (last.key) {
    const message = game.messages.get(last.messageId);
    if (tbLink(message, last.key, "a.reroll")) n = fromUuidSync(message.flags[MOD].use.targets?.find((t) => t.key === last.key)?.uuid)?.actor?.getResource?.("hero-points")?.value ?? 0;
  }
  return { ...last, rerollLabel: n ? L("turn.tab.reroll", { n }) : null, off: busy.has("result") };
}

const stepArg = (s) => `${CARD_STEPS.indexOf(s.sel)}:${s.n}`;

const openWindows = () => [...(foundry.applications?.instances?.values() ?? []), ...Object.values(globalThis.ui?.windows ?? {})];
// настоящие диалоги (окно числа действий, окна бросков pf2e), не постоянные приложения ядра и не листы
const isDialog = (w) => /Dialog/.test(w?.constructor?.name ?? "") && (w.rendered ?? true);

/** Лог рисуется раньше ready: «старые» карточки (были в логе при загрузке) отмечаются при первом же рендере. */
let staleReady = false;
const markStale = () => { if (staleReady) return; staleReady = true; for (const m of game.messages?.contents ?? []) stale.add(m.id); };

const empty = new Set();   // карточки, нажатие по которым один раз прошло впустую

/** Нажать кнопку шага на карточке в логе и ждать следа. Предупреждение (законный отказ) или окно без следа — отмена, задача остаётся.
 *  Сбой (кнопки возвращаются на карточку): кнопки нет или два нажатия подряд без следа, окна и предупреждения. */
export async function press(task, step, ev = {}) {
  if (pressing) return;   // одно нажатие за раз: подмена warn/error и pressing — общие
  const message = game.messages.get(task.messageId);
  const button = step && logEl(message.id)?.querySelectorAll(step.sel)[step.n];
  if (button && (button.dataset.action ?? null) === step.action) {
    let seen = false, refused = false;
    // законный отказ (нет цели, не хватает зарядов, check-hook) виден только по предупреждению
    const notes = ui.notifications, original = ["warn", "error"].map((k) => [k, notes[k]]);
    for (const [k, fn] of original) notes[k] = (...args) => { refused = true; return fn?.apply(notes, args); };
    const before = new Set(openWindows());
    let result;
    const done = () => { result = true; };
    const hooks = Object.entries({
      createChatMessage: (m) => { if (m.isAuthor) done(); },
      updateChatMessage: (m) => { if (m.id === message.id) done(); },
      createRegion: (r) => { if (r.flags?.pf2e?.messageId === message.id) done(); }
    }).map(([name, fn]) => [name, Hooks.on(name, fn)]);
    pressing = message.id;
    try {
      const { altKey, shiftKey, ctrlKey, metaKey } = ev;   // обход Alt и пр. работают и из вкладки
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, altKey, shiftKey, ctrlKey, metaKey }));
      // не меньше 500 мс: pf2e молча глотает клики по кнопкам карточек чаще этого
      for (let idle = 0, placed = false; ; ) {
        await new Promise((r) => setTimeout(r, 500));
        // идёт выбор клетки призыва: долгий выбор и отмена — не сбой; при нескольких существах ждём все клетки
        if (summoning.active(message.id)) { placed = seen = true; idle = 0; continue; }
        if (result || placed) break;
        if (openWindows().some((w) => !before.has(w)) || globalThis.canvas?.regions?.preview?.children?.length) { seen = true; idle = 0; }
        else if ((idle += 500) >= (seen || refused ? 5000 : 15_000)) break;
      }
      await marking;
    } finally { pressing = null; for (const [name, id] of hooks) Hooks.off(name, id); for (const [k, fn] of original) notes[k] = fn; }
    // любое открытое окно (в т. ч. открытое до нажатия окно числа действий) — не сбой
    if (!summoning.failed(message.id)) {   // упавший призыв — сбой сразу, какие бы следы ни были
      if (result || refused || seen || openWindows().some(isDialog)) return void empty.delete(message.id);
      if (!empty.delete(message.id)) return void empty.add(message.id);
    }
  }
  broken.add(message.id);
  ui.notifications.warn(L("turn.tab.stepBroken"));
  redraw(message);
}

/** Кнопка selector в строке цели key у Toolbelt (в root или в логе) | null. */
function tbLink(message, key, selector, root = logEl(message.id)) {
  const row = root && tbRowOf(toolbeltMessageTargets(message), key);
  if (!row) return null;
  return [...root.querySelectorAll(".pf2e-toolbelt-target-targetRows:not(.pf2e-toolbelt-target-damage) .target-row")]
    .filter((el) => el.querySelector(".name")?.textContent.trim() === row.name)[row.nth]?.querySelector(selector) ?? null;
}

/** «Урон» нажимает кнопку pf2e на карточке атаки в логе и ждёт бросок; нет кнопки или броска — кнопки возвращаются на карточку. */
export async function damage(task, outcome) {
  const message = game.messages.get(task.messageId), origin = message.flags.pf2e.origin?.uuid;
  const button = logEl(message.id)?.querySelector(STRIKE_BUTTONS.map((s) => `${s}[data-outcome="${outcome}"]`).join(","));
  let ok = false;
  if (button) {
    let done, timer;
    const wait = new Promise((r) => { done = r; });
    const arm = () => { clearTimeout(timer); timer = setTimeout(done, 15_000, false); };
    // пока открыто окно урона pf2e, срок не идёт; закрыли без броска — это отмена (null), а не сбой
    const hooks = Object.entries({
      createChatMessage: (m) => { if (m.isAuthor && m.flags?.pf2e?.context?.type === "damage-roll" && m.flags.pf2e.origin?.uuid === origin) done(true); },
      renderDamageModifierDialog: () => clearTimeout(timer),
      closeDamageModifierDialog: (app) => (app.isRolled ? arm() : done(null))
    }).map(([name, fn]) => [name, Hooks.on(name, fn)]);
    arm();
    pressing = message.id;
    try { button.click(); ok = await wait; await marking; }
    finally { pressing = null; clearTimeout(timer); for (const [name, id] of hooks) Hooks.off(name, id); }
  }
  if (ok !== false) return;
  broken.add(message.id);
  ui.notifications.warn(L("turn.tab.broken"));
  rerenderStrikes(message.actor?.uuid);
}

/** Бросок урона автора отмечает свою атаку (и у ведущего: урон по атаке игрока тоже закрывает задачу). */
async function markDamaged(message) {
  const uuid = message.flags.pf2e.origin?.uuid, own = pressing && game.messages.get(pressing);
  const mine = own && own.flags.pf2e.origin?.uuid === uuid ? own : null;
  const attack = mine && isAttack(mine) ? mine : damagedAttack(game.messages.contents, message, attackOf);
  // карточка сотворения тоже: отметка переживает объединение урона Toolbelt
  const card = mine && !isAttack(mine) ? mine : uuid && game.messages.contents.findLast((m) => m.author?.id === message.author?.id && m.flags?.pf2e?.origin?.uuid === uuid && isStepCard(m));
  for (const m of [attack, card]) if (m && !m.author?.isGM && m.canUserModify(game.user, "update") && !m.flags?.[MOD]?.damaged) await m.setFlag(MOD, "damaged", true);
}

async function reroll(id) {
  const message = game.messages.get(id), key = `reroll:${id}`;   // одна атака — один переброс, откуда бы ни нажали
  if (busy.has(key) || !rerollPoints(message)) return;
  busy.add(key);
  try { await game.pf2e.Check.rerollFromMessage(message, { resource: "hero-points" }); }
  finally { busy.delete(key); }
}

async function rerollResult() {
  if (last?.rollId) return reroll(last.rollId);
  if (last?.key) tbLink(game.messages.get(last.messageId), last.key, "a.reroll")?.click();   // окно выбора переброса — у Toolbelt, результат за игрока не выбираем
}

/** Бросок: при спасбросках Toolbelt жмём кнопку его строки (он пишет результат, перебрасывает и считает урон), иначе обычный путь карточки. */
async function roll(task) {
  const message = game.messages.get(task.messageId);
  const row = turnEnv().toolbelt && !message?.flags?.[MOD]?.use?.rule?.onUse?.check && tbRowOf(toolbeltMessageTargets(message), task.key);
  if (!row) return rollTask(task.messageId, task.key, task.tokenUuid);
  const find = (root) => tbLink(message, task.key, 'a.roll[data-action="roll-save"]', root);
  let root = logEl(message.id), link = root && find(root);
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

/** Кнопка необязательного действия. Сбой — задачи больше нет, кнопка вернулась на карточку. */
export async function runPrompt(task, arg, ev) {
  const message = game.messages.get(task.messageId);
  if (!message) return;
  try {
    if (task.kind === "escape") await escapeAct(message, arg, { ev });
    else if (task.kind === "sustain") await sustainAct(message, arg, { ev });
    else await { retch: retchAct, reshape: reshapeAct, rage: rageAct, follow: followAct }[task.kind](message, { ev });
  } catch (e) {
    console.error(`${MOD} | turn ${task.kind}`, e);
    ui.notifications.error(L("chat.failed", { reason: e.message }));
    broken.add(message.id);
    redraw(message);
  }
}

function showInLog(id) {
  ui.sidebar.changeTab("chat", "primary");
  ui.sidebar.expand();
  ui.chat.element?.querySelector(`.message[data-message-id="${id}"]`)?.scrollIntoView({ block: "center" });
}

async function act(target, ev) {
  const { turn, id, arg } = target.dataset;
  if (turn === "log") return showInLog(id);
  if (turn === "pick") { picked = id; return void ui[TAB].render(); }
  if (busy.has(id)) return;
  if (turn === "reresult") {
    busy.add(id);
    ui[TAB].render();
    try { await rerollResult(); }
    catch (e) { console.error(`${MOD} | turn reroll`, e); ui.notifications.error(L("chat.failed", { reason: e.message })); }
    finally { busy.delete(id); ui[TAB].render(); }
    return;
  }
  const found = game.messages.get(id.split(":")[0]) && collectTasks(game.messages.contents, game.user, null, id);
  const task = found && [found.now, ...(found.optional ?? [])].find((t) => t?.id === id);
  if (!task) return;
  busy.add(id);
  ui[TAB].render();
  try {
    if (turn === "roll") {
      const res = await roll(task);
      if (res?.ok === false && res.reason !== "no-gm") ui.notifications.warn(L("chat.failed", { reason: res.error ?? res.reason }));
    } else if (turn === "prompt") await runPrompt(task, arg, ev);
    else if (turn === "damage") await damage(task, arg);
    else if (turn === "reroll") await reroll(task.rerollId ?? task.messageId);
    else if (turn === "step") { const step = task.steps?.find((s) => stepArg(s) === arg); if (step) await press(task, step, ev); }   // шага уже нет — не сбой, вкладка перерисуется
    else await decide(game.messages.get(task.messageId), turn, arg, ev);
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
  if (!root || !game.user) return;
  // прежний шёпот того же действия и напоминание о кончившемся Поддержании: кнопок нет (у всех, и у ведущего)
  if (promptOf(message) && (superseded(message, game.user, game.messages.contents) || sustainEnded(message, env ?? turnEnv()))) {
    const buttons = [...root.querySelectorAll(".paf-card-actions button")];
    if (buttons.length) settleButtons(buttons, "expired");
    return;
  }
  if (game.user.isGM) return;
  markStale();
  const tasks = tasksOf(message, game.user, env);
  if (tasks[0]?.type === "hint" || tasks[0]?.type === "prompt") {
    const box = root.querySelector(".paf-card-actions");
    if (box) { box.classList.add("paf-turn-moved"); box.after(movedLink()); }
  }
  if (isAttack(message) || isStrikeCard(message)) {
    env ??= turnEnv();
    const state = isAttack(message) && strikeState(message, game.user, env);
    // без задачи прячем только по известной причине: сбой разбора кнопки не отнимает
    if (isAttack(message) ? tasks.length || state?.damaged || (state?.auto && !state.miss) : strikeCardOpen(message, game.user, env)) {
      const buttons = [...root.querySelectorAll(STRIKE_BUTTONS.join(","))];
      for (const b of buttons) b.classList.add("paf-turn-hidden");
      // ссылка на вкладку — только где есть задача: у брошенного и модульного урона переезжать нечему
      if (buttons.length && (tasks.length || !isAttack(message))) buttons.at(-1).parentElement.after(movedLink());
    }
  }
  if (message.author?.id === game.user.id && isStepCard(message)) {
    env ??= turnEnv();
    const content = root.querySelector(".message-content");
    if (content && cardOpen(message, game.user, env)) {
      content.classList.add("paf-turn-card");
      if (consumed(message, env)) content.classList.add("paf-turn-consumed");
      const card = content.querySelector(".chat-card");
      if (card) card.after(movedLink()); else content.append(movedLink());
    }
  }
  const marker = message.isAuthor && parseMarker(message.flags?.pf2e?.context?.options);
  if (tasks.some((t) => t.type !== "card") || marker) muted.add(message.id);   // свою карточку не глушим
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

/** Новейшие шёпоты необязательных действий и ждущие подсказки актёра: их кнопки уходят во вкладку и возвращаются без изменения сообщения. */
function rerenderPrompts(actorUuid = null) {
  const seen = new Set();
  for (const m of game.messages.contents.toReversed()) {
    const p = promptOf(m), x = p ? null : hintIn(m), actor = p?.actor ?? (x?.state === "pending" ? x.actor : null);
    if (!actor || (actorUuid && actor !== actorUuid)) continue;
    if (p) {
      const id = `${p.actor}|${p.key}|${m.whisper?.includes(game.user.id)}`;
      if (seen.has(id)) continue;
      seen.add(id);
    }
    redraw(m);
  }
}

/** Кнопки урона на карточках атаки и Удара уходят и возвращаются без изменения самих сообщений. */
function rerenderStrikes(actorUuid = null) {
  for (const m of game.messages.contents) if ((isAttack(m) || isStrikeCard(m)) && (!actorUuid || m.actor?.uuid === actorUuid)) redraw(m);
}

/** Карточки, где в логе стоит скрытие (предмет могли удалить с листа), и те, где ему пора появиться. except — изменённую карточку ядро рисует само. */
function rerenderCards(actorUuid = null, except = null) {
  const env = turnEnv();
  const hidden = new Set([ui.chat?.element, ui.chat?.popout?.element].flatMap((e) => [...(e?.querySelectorAll?.(".message-content.paf-turn-card") ?? [])])
    .map((el) => el.closest("[data-message-id]")?.dataset.messageId));
  for (const m of game.messages.contents) {
    if (m.id !== except && (hidden.has(m.id) || (m.author?.id === game.user.id && (!actorUuid || m.actor?.uuid === actorUuid) && cardOpen(m, game.user, env)))) redraw(m);
  }
}

let attackOf = null;   // events.attackOf
export function init(deps) {
  attackOf = deps.attackOf;
  Object.assign(summoning, deps.summon);
  Hooks.on("pf2e-automato.turnSince", () => { rerender(); rerenderStrikes(); rerenderCards(); rerenderPrompts(); ui[TAB]?.render(); });
  const { HandlebarsApplicationMixin } = foundry.applications.api, { AbstractSidebarTab, Sidebar } = foundry.applications.sidebar;
  CONFIG.ui[TAB] = class TurnTab extends HandlebarsApplicationMixin(AbstractSidebarTab) {
    static tabName = TAB;
    static DEFAULT_OPTIONS = { window: { title: "PF2E_AUTOMATO.turn.tab.title" } };
    static PARTS = { turn: { template: `modules/${MOD}/templates/turn-tab.hbs`, scrollable: [""] } };
    async _prepareContext() { return context(); }
    async _onRender(ctx, options) {
      await super._onRender(ctx, options);
      this.element.onclick = (ev) => { const t = ev.target.closest("[data-turn]"); if (t && !t.disabled) act(t, ev).catch((e) => console.error(`${MOD} | turn`, e)); };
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
  // новый шёпот гасит кнопки прежних, удалённый — оживляет; это видят все, и ведущий
  for (const h of ["createChatMessage", "deleteChatMessage"]) {
    Hooks.on(h, (m) => {
      const p = promptOf(m);
      if (!p) return;
      for (const o of game.messages.contents) { const q = promptOf(o); if (o.id !== m.id && q?.key === p.key && q.actor === p.actor) redraw(o); }
    });
  }
  // якорь Поддержания кончился или вернулся — кнопки его напоминания тоже (и у ведущего)
  for (const h of ["createItem", "deleteItem"]) {
    Hooks.on(h, (item) => {
      const meta = item.flags?.[MOD]?.meta;
      if (meta?.source !== "sustain") return;
      for (const m of game.messages.contents) if (m.flags?.[MOD]?.sustain?.key === meta.key) redraw(m);
    });
  }
  Hooks.on("createChatMessage", (m) => {
    if (m.isAuthor && m.flags?.pf2e?.context?.type === "damage-roll") marking = markDamaged(m).catch((e) => console.error(`${MOD} | turn damaged`, e));
  });
  markStale();
  const refresh = foundry.utils.debounce(() => ui[TAB]?.render(), 100);
  if (game.user.isGM) {
    // вкладка ведущего только читает: любое изменение карточек, боя, игроков и настроек модуля — перерисовать
    for (const h of ["createChatMessage", "updateChatMessage", "deleteChatMessage", "updateCombat", "deleteCombat", "userConnected", "updateActor", "createItem", "deleteItem", "createToken", "deleteToken"]) Hooks.on(h, refresh);
    Hooks.on("updateSetting", (s) => { if (s.key?.startsWith(`${MOD}.`)) refresh(); });
    ui[TAB]?.render();
    return;
  }
  const style = document.createElement("style");
  style.textContent = cardCss();
  document.head?.append(style);
  // штамп хода на свою карточку: act есть не у всех (расходники), а начало хода клиент игрока не знает
  Hooks.on("preCreateChatMessage", (m) => { const turn = isCard(m) && turnKeyOf(m); if (turn) m.updateSource({ [`flags.${MOD}.turnAt`]: turn }); });
  for (const h of ["createChatMessage", "updateChatMessage", "deleteChatMessage"]) {
    Hooks.on(h, (m) => { if (m.actor?.uuid) rerenderCards(m.actor.uuid, h === "updateChatMessage" ? m.id : null); });
  }
  // необязательные действия и ответные: состояние меняют предметы актёра (состояния, якорь), ОЗ и ход
  for (const h of ["createItem", "updateItem", "deleteItem"]) Hooks.on(h, (item) => { if (item.actor?.uuid) { rerenderPrompts(item.actor.uuid); refresh(); } });
  Hooks.on("updateActor", (a) => rerenderPrompts(a.uuid));
  const strikes = (m) => { if (["attack-roll", "damage-roll"].includes(m.flags?.pf2e?.context?.type)) rerenderStrikes(m.actor?.uuid); };
  for (const h of ["createChatMessage", "updateChatMessage", "deleteChatMessage"]) Hooks.on(h, strikes);
  // следующее действие гасит манёвр после Удара, карточка «Вспыльчивости» меняет её задачу
  for (const h of ["createChatMessage", "deleteChatMessage"]) Hooks.on(h, (m) => { if (m.actor?.uuid && (m.flags?.pf2e?.context || m.flags?.pf2e?.origin)) rerenderPrompts(m.actor.uuid); });
  Hooks.on("updateCombatant", (c) => { rerenderPrompts(c.actor?.uuid); refresh(); });   // начало хода (roundOfLastTurn) пишется позже смены хода
  for (const c of game.combats) if (c.started) started.add(c.id);
  for (const h of ["createChatMessage", "deleteChatMessage", "updateActor", "userConnected", "changeSidebarTab"]) Hooks.on(h, refresh);
  Hooks.on("renderChatMessageHTML", (m) => { if (isAttack(m) || (m.author?.id === game.user.id && isStepCard(m))) refresh(); });   // сообщение появилось в логе — кнопки вместо «Показать в чате»
  Hooks.on("updateChatMessage", refresh);
  Hooks.on("updateCombat", (c, ch) => {
    if ("turn" in ch || "round" in ch) { rerenderStrikes(); rerenderCards(); rerenderPrompts(); }
    // сама вкладка открывается только при начале боя и только в раскрытой панели
    if (c.started && !started.has(c.id)) { started.add(c.id); if (ui.sidebar.expanded) ui.sidebar.changeTab(TAB, "primary"); }
    refresh();
  });
  Hooks.on("deleteCombat", (c) => { rerender((use) => use.at?.combat === c.id); rerenderStrikes(); rerenderCards(); rerenderPrompts(); refresh(); });
  // актёр вошёл в бой или вышел из него: его атаки без штампа хода меняют состояние
  for (const h of ["createCombatant", "deleteCombatant"]) Hooks.on(h, (c) => { rerenderStrikes(c.actor?.uuid); rerenderCards(c.actor?.uuid); rerenderPrompts(c.actor?.uuid); refresh(); });
  Hooks.on("pf2e-automato.strikesDone", () => { rerenderStrikes(); refresh(); });
  ui[TAB]?.render();
}
