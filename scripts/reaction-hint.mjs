// Подсказка о реакции — одна на все виды: шёпот с кнопками «Использовать: {название}» / «Пропустить» и такое же окно.
// Вид регистрируется defineHint(flag, spec); данные подсказки — message.flags[MOD][flag], решение пишется туда же, поэтому
// его видят все получатели и вкладки. Очереди у видов свои (spec.queue), общей нет.
//   spec.popup(message, user, env) -> текст окна | null (не показывать)
//   spec.use / spec.skip — имя обработчика сокета (получает id сообщения и arg варианта) или функция клиента (message);
//                          skip по умолчанию "skipHint" (ставит state = "skipped")
//   spec.actor(h) — uuid того, чья реакция (h.actor); spec.state(h) — "pending" | иное (h.used / h.state)
//   spec.queue(h) — ключ очереди close (reaction-owner:<uuid>); spec.close(message, state) — своё гашение (ГМ)
//   spec.costs(h): false — трата реакции подсказку не гасит; spec.reopen — вернулась из решённой в pending: окно снова
//   spec.accepts(message) — флаг общий с другими сообщениями
//   spec.asks — текст карточки это вопрос: после решения он уходит, остаётся строка итога
//   spec.notAction(h): true — нажатие не действие (пассивный переброс): недееспособность его не запрещает
//   spec.other(h) — uuid второго участника (h.targetName — его имя): у игрока скрытое имя заменяется при показе
// По концу хода здесь закрываются окна и гаснут reaction и strike; damaged и failed гасят свои подсказки сами.
// Данные: itemName (название с листа) или choices: [{ name, arg }] — по кнопке на каждый вариант.
import { MOD, L, queue, callGM, isActiveGM } from "./util.mjs";
import { S } from "./settings.mjs";
import { cardButton } from "./card.mjs";
import { actGate, cantAct } from "./turn-prompts.mjs";

export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/** Имя токена с учётом скрытых имён pf2e; masked — текст увидят игроки. */
export const seenName = (doc, masked = !game.user.isGM) => (masked && game.pf2e?.settings?.tokens?.nameVisibility && doc?.playersCanSeeName === false && !doc.actor?.hasPlayerOwner
  ? L("reactions.unknown") : doc?.name ?? "");

/** Скрытое от этого пользователя имя второго участника в готовом тексте (сообщение общее с ГМом — прячем на клиенте). html — текст внутри разметки. */
export function masked(x, user, text, html = false) {
  const name = x.h.targetName ?? x.h.attackerName, doc = name && x.spec.other && globalThis.fromUuidSync?.(x.spec.other(x.h));
  const shown = doc ? seenName({ name, playersCanSeeName: doc.playersCanSeeName, actor: doc.actor }, !user.isGM) : name;
  if (shown === name) return text;
  const seek = html ? name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") : name;
  // только имя целиком: «Кот» не должен менять «Котёл»
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${seek.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu"), () => shown);
}

const kinds = new Map();
export const defineHint = (flag, spec) => kinds.set(flag, spec);

/** Сообщение, вызвавшее подсказку (атака, урон, бросок, сотворение). */
const triggerOf = (h) => h.attack ?? h.message ?? h.cast;
const triggerGone = (h) => !!triggerOf(h) && globalThis.game?.messages?.has?.(triggerOf(h)) === false;

/** -> { flag, spec, h, state, actor } | null */
export function hintIn(message) {
  for (const [flag, spec] of kinds) {
    const h = message?.flags?.[MOD]?.[flag];
    if (!h || (spec.accepts && !spec.accepts(message))) continue;
    const raw = spec.state?.(h) ?? (h.used ? "used" : h.state ?? "pending");   // raw — что записано; state — с учётом удалённого триггера
    let state = raw;
    if (state === "pending" && triggerGone(h)) state = "expired";
    return { flag, spec, h, state, raw, actor: spec.actor?.(h) ?? h.actor };
  }
  return null;
}

export const choicesOf = (h) => h.choices ?? [{ name: h.itemName }];
const useLabel = (c) => L("reactions.use", { name: c.name });
const useClass = (h) => (choicesOf(h).length > 1 ? "" : "paf-primary");   // равноправные варианты не выделяются (DESIGN.md)

/** Пара кнопок карточки: «Использовать: …» на каждый вариант и «Пропустить». */
export const hintButtons = (h) => choicesOf(h).map((c) => cardButton(`data-af-reaction="use"${c.arg ? ` data-af-arg="${esc(c.arg)}"` : ""}`, esc(useLabel(c)), useClass(h))).join("")
  + cardButton('data-af-reaction="skip"', L("reactions.skip"), "paf-ghost");

/** Нажатие из чата или окна. -> true: решение принято. */
export async function decide(message, verb, arg, ev) {
  const x = hintIn(message);
  if (!x) return false;
  if (verb === "use" && !x.spec.notAction?.(x.h) && !actGate(globalThis.fromUuidSync?.(x.actor), ev)) return false;
  const h = x.spec[verb] ?? "skipHint";
  try {
    const res = typeof h === "function" ? await h(message) : await callGM(h, message.id, ...(arg ? [arg] : []));
    const r = res?.result ?? res;
    if (!res || (res.ok !== false && r?.ok !== false)) return true;
    if (!["no-gm", "cancelled"].includes(r?.reason ?? res.reason)) ui.notifications.warn(L("chat.failed", { reason: r?.error ?? res.error ?? r?.reason ?? res.reason }));
  } catch (e) {
    console.error(`${MOD} | reaction ${verb}`, e);
    ui.notifications.error(L("chat.failed", { reason: e.message }));
  }
  return false;
}

/** ГМ: погасить подсказку в ожидании (state), в очереди вида; повторная проверка внутри очереди. */
export function closePrompt(message, state) {
  const x = hintIn(message);
  if (!x) return Promise.resolve({ ok: true, skipped: true });
  if (x.spec.close) return x.spec.close(message, state);
  return queue(x.spec.queue?.(x.h) ?? `reaction-owner:${x.actor}`, async () => {
    const fresh = game.messages.get(message.id), now = hintIn(fresh);
    if (now?.raw !== "pending") return { ok: true, skipped: true };
    await fresh.update({ [`flags.${MOD}.${now.flag}.state`]: state });
    return { ok: true };
  });
}

export const skipHint = (messageId) => closePrompt(game.messages.get(messageId), "skipped");

/** ГМ: погасить ждущие подсказки, подходящие под test. Сообщения без кнопок этой версии не переписываем: их в старом чате сотни. */
export async function expire(test) {
  for (const m of [...game.messages.contents]) {
    if (!String(m.content ?? "").includes("data-af-reaction")) continue;
    const x = hintIn(m);
    if (x?.raw === "pending" && test(x, m)) await closePrompt(m, "expired");
  }
}

const itemOf = (h) => h.itemName ?? choicesOf(h).map((c) => c.name).join();

/** ГМ: реакция за раунд одна — новая подсказка гасит прежние того же актёра и предмета. Один триггер (урон по области двум союзникам) — это выбор, остаются все. */
const SUPERSEDES = new Set(["reaction", "strike", "shieldBlock"]);
export async function supersede(message) {
  const x = hintIn(message);
  if (x?.state !== "pending" || x.spec.costs?.(x.h) === false) return;   // бесплатные и NPC без трекера не ограничены одной
  if (!SUPERSEDES.has(x.flag)) return;   // damaged/failed/eventHint держат урон, бросок или сотворение: гашение отпустило бы прежнее без решения игрока
  await expire((o, m) => o.actor === x.actor && itemOf(o.h) === itemOf(x.h) && (!triggerOf(x.h) || triggerOf(o.h) !== triggerOf(x.h)) && m.timestamp < message.timestamp);
}

/** Реакция актёра потрачена (чем угодно, в т. ч. с листа) — его подсказки гаснут. Возврат реакции (снятие флага) — нет. */
export async function onSpent(actor, changes) {
  if (!actor || !isActiveGM() || !changes?.flags?.[MOD]?.reactionSpent) return;
  const { reactionAvailable } = await import("./reactions.mjs");
  if (reactionAvailable(actor)) return;
  await expire((x) => x.actor === actor.uuid && x.spec.costs?.(x.h) !== false);
}

/* ---------- чат ---------- */

/** Решённая подсказка: кнопок решения больше нет — на их месте строка итога. asked — карточка-вопрос: убрать и его ({ name } — о чём был). */
export function settleButtons(btns, state, asked = null) {
  const box = btns[0].closest(".paf-card-actions") ?? btns[0].parentElement;
  if (!box) return;
  const p = document.createElement("p");
  p.className = "paf-hint-state";
  p.textContent = game.i18n.localize(`PF2E_AUTOMATO.builtin.hintState.${["used", "skipped", "expired"].includes(state) ? state : "used"}`);
  box.hidden = true;
  const note = asked && box.closest?.(".paf-sheet")?.querySelector(".paf-note");
  if (note) { note.hidden = true; if (asked.name) p.textContent = `${asked.name} — ${p.textContent}`; }
  box.after(p);
}

const OLD_BUTTONS = "[data-af-damaged],[data-af-failed],[data-af-shield-block],[data-af-react-strike],[data-af-react-leave]";

/** renderChatMessageHTML. */
export function bind(message, html) {
  const x = hintIn(message), root = html instanceof HTMLElement ? html : html?.[0];
  const btns = [...(root?.querySelectorAll?.("[data-af-reaction]") ?? [])];
  if (!x) return;
  const note = root.querySelector?.(".paf-note");
  if (note) { const was = note.innerHTML, now = masked(x, game.user, was, true); if (now !== was) note.innerHTML = now; }
  if (!btns.length) {   // подсказка прежней версии: её кнопки уже никто не слушает
    const old = [...(root?.querySelectorAll?.(OLD_BUTTONS) ?? [])];
    if (old.length) settleButtons(old, x.state === "pending" ? "expired" : x.state);
    return;
  }
  if (x.state !== "pending") return void settleButtons(btns, x.state, x.spec.asks ? { name: x.h.itemName } : null);
  for (const btn of btns) btn.addEventListener("click", async (ev) => {
    btns.forEach((b) => { b.disabled = true; });
    if (!(await decide(message, btn.dataset.afReaction, btn.dataset.afArg, ev))) btns.forEach((b) => { b.disabled = false; });
  });
}

/* ---------- окно ---------- */

/** Чистая: текст окна для этого пользователя или null (не показывать). Получатель — из whisper, как и шёпот. */
export function reactionWindowText(message, user, env = null) {
  const x = hintIn(message);
  const text = x?.state === "pending" && message.whisper?.includes(user.id) ? x.spec.popup(message, user, env) : null;
  return text == null ? null : masked(x, user, text);
}

/** «Пропустить» в окне ГМа не решает за игрока, которому пришла та же подсказка и который онлайн: окно только закрывается. */
export const skipDecides = (message, user) => !user?.isGM || !game.users.some((u) => !u.isGM && u.active && message.whisper?.includes(u.id));

const WINDOW_TTL = 30_000;   // подсказка живёт в чате как запасной путь; окно — чтобы не пропустить в бою; конец хода/раунда закрывает раньше
const windows = new Map();   // id шёпота -> {app, timer, actor, sig}
const sigOf = (h) => `${h.attack}|${h.before}>${h.after}`;
const resolved = new Set();   // id подсказок, которые эта вкладка видела решёнными

export function showWindow(message) {
  const text = reactionWindowText(message, game.user);
  if (!text || windows.has(message.id)) return;
  if (!game.user.isGM && document.body?.classList?.contains("paf-turn-on")) return;   // вкладка «Ход» игрока на экране — решение уже там (у ведущего его там нет)
  const id = message.id, x = hintIn(message);
  // недееспособному окна нет: Alt из DialogV2 не доходит (SubmitEvent) — обход только кнопкой карточки
  if (!x.spec.notAction?.(x.h) && cantAct(globalThis.fromUuidSync?.(x.actor))) return;
  const { DialogV2 } = foundry.applications.api;
  const app = new DialogV2({
    window: { title: L("reactions.windowTitle"), minimizable: false },
    classes: ["paf-dialog", "paf-stack"],
    position: { width: 340, left: Math.max(0, innerWidth - 340 - 320), top: Math.max(0, innerHeight - 190 - 120 * windows.size) },   // не накладывать друг на друга
    modal: false,
    content: `<p>${esc(text)}</p><p class="hint">${esc(L(game.user.isGM ? "reactions.windowNote" : "reactions.windowNoteTab"))}</p>`,
    buttons: [
      ...choicesOf(x.h).map((c, i) => ({ action: `use-${i}`, label: useLabel(c), class: useClass(x.h), callback: () => { decide(message, "use", c.arg); } })),
      { action: "skip", label: L("reactions.skip"), class: "paf-ghost", default: true, callback: () => { if (skipDecides(message, game.user)) decide(message, "skip"); } }
    ]
  });
  windows.set(id, { app, trigger: triggerOf(x.h), actor: x.actor, sig: sigOf(x.h), timer: setTimeout(() => closeWindow(id), WINDOW_TTL) });
  const origClose = app.close.bind(app);
  app.close = (opts) => { const w = windows.get(id); if (w) { clearTimeout(w.timer); windows.delete(id); } return origClose(opts); };
  // окно не должно красть фокус (Enter в чате иначе нажмёт кнопку): возвращаем его туда, где он был
  const prevFocus = document.activeElement;
  app.render({ force: true }).then(() => {
    // фокуса не было (body): .focus() на body ничего не делает — снимаем с кнопки, иначе пробел или Enter нажмут «Пропустить»
    if (!prevFocus || prevFocus === document.body) document.activeElement?.blur?.();
    else if (prevFocus.isConnected) prevFocus.focus?.();
  });
}

function closeWindow(id) {
  windows.get(id)?.app.close();
}

// решено -> закрыть (использована — и остальные окна этого актёра: реакция одна на раунд); переброс (before/after сменились) -> перерисовать
function onUpdate(m) {
  const x = hintIn(m);
  if (!x) return;
  if (x.state !== "pending") {
    resolved.add(m.id);
    for (const [id, w] of [...windows]) if (id === m.id || (x.state === "used" && x.spec.costs?.(x.h) !== false && w.actor === x.actor)) closeWindow(id);
    return;
  }
  const w = windows.get(m.id), again = resolved.delete(m.id) && x.spec.reopen;
  if (w && w.sig === sigOf(x.h)) return;
  if (w) closeWindow(m.id);
  if ((w || again) && S.get("reaction.showWindow")) showWindow(m);
}

export function init() {
  const run = (p) => p.catch((e) => console.error(`${MOD} | reaction hint`, e));
  // createChatMessage срабатывает только на свежесозданное сообщение (F5/прокрутка чата его не повторяют)
  Hooks.on("createChatMessage", (m) => {
    if (game.user && S.get("reaction.showWindow")) showWindow(m);
    if (isActiveGM()) run(supersede(m));
  });
  Hooks.on("renderChatMessageHTML", bind);
  Hooks.on("updateChatMessage", onUpdate);
  // окно закрывается и по удалению того, что его вызвало
  Hooks.on("deleteChatMessage", (m) => { for (const [id, w] of [...windows]) if (id === m.id || w.trigger === m.id) closeWindow(id);
    if (isActiveGM()) run(expire((x) => triggerOf(x.h) === m.id));   // пишем в флаг: карточка подсказки перерисуется сама
  });
  Hooks.on("updateCombat", (_c, ch) => {
    if (!("turn" in ch || "round" in ch)) return;
    for (const id of [...windows.keys()]) closeWindow(id);
    // реакция на атаку и Реактивный удар законны только в момент триггера (damaged и failed гаснут сами)
    if (isActiveGM()) run(expire((x) => x.flag === "reaction" || x.flag === "strike"));
  });
  Hooks.on("updateActor", (a, ch) => run(onSpent(a, ch)));
}
