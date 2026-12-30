// «Освободиться»: у шага apply с признаком escape жертва получает шёпот с кнопками навыков (Освобождение, pf2e: Атлетика / Акробатика / безоружная атака против СЛ).
// Механика как у «Избавиться от тошноты» (turn-conditions.mjs): бросок у владельца, снятие у ГМа (callGM). Кнопка не одноразовая: каждая попытка — действие жертвы.
import { MOD, L, queue, callGM, DEGREES } from "./util.mjs";
import { esc, whisperDC, cardButton } from "./builtin/lib.mjs";
import { settledDegree } from "./hold.mjs";
import { actGate, inOwnTurn, until } from "./turn-prompts.mjs";
import { askMap } from "./checks.mjs";
import { unchecked } from "./builtin/maneuver-gate.mjs";

/* ---------- Чистая часть (node-тесты) ---------- */

/** СЛ шага: готовая > СЛ автора (dcStat: "spell" — заклинательная, иначе навык; не вычислилась — null, жертва вводит сама).
 *  useDc (СЛ источника из use.dc) — только без dcStat и только для испытаний: у проверки это защита жертвы (КБ/Стойкость). */
export const escapeDC = (esc, { spellDc = null, statDc = null, useDc = null } = {}) =>
  esc.dc ?? (esc.dcStat === "spell" ? spellDc : esc.dcStat ? statDc : useDc) ?? null;

/** Название для шёпота: у состояния — локализованное, у эффекта — исходный предмет (заклинание/действие), иначе имя документа. */
export function escapeLabel(item, originItem) {
  const key = item?.type === "condition" && globalThis.CONFIG?.PF2E?.conditionTypes?.[item.slug];
  return (key && game.i18n.localize(key)) || (item?.type === "condition" ? item.name : originItem?.name ?? item?.name ?? "");
}

/** Степень (0..3) из записи результата действия pf2e {outcome, roll}; null — броска не было. */
export function escapeDegree(entry) {
  const i = DEGREES.indexOf(entry?.outcome);
  return i >= 0 ? i : entry?.roll?.degreeOfSuccess ?? entry?.roll?.options?.degreeOfSuccess ?? null;
}

/** Успех и крит. успех освобождают. */
export const frees = (degree) => degree >= 2;

/** Что удалить: созданные шагом документы и всё, что выдано ими через GrantItem (обёртка-срок «отцепляет» состояние, а не удаляет). items: [{id, grantedById}]. */
export const escapeIds = (rootIds, items) => items.filter((i) => rootIds.includes(i.id) || rootIds.includes(i.grantedById)).map((i) => i.id);

/* ---------- Foundry ---------- */

/** ГМ (applyOps): шёпот жертве и ведущему. item — созданный шагом документ (обёртка или состояние). */
export function offerEscape(actor, item, esc_, dc, originItem = null) {
  const field = dc == null ? `<input type="number" class="paf-dc-input" data-af-escape-dc placeholder="${L("turn.dc")}">` : "";
  const buttons = esc_.stats.map((s) => cardButton(`data-af-escape="${s}"`, L(`turn.escapeStat.${s}`))).join("") + field;
  return whisperDC(actor, "turn.escape", { name: esc(actor.name), what: esc(escapeLabel(item, originItem)) }, dc,
    "escape", { escape: { actor: actor.uuid, dc, items: [item.uuid] } }, buttons);
}

/** ГМ: степень освобождения -> снять документы шага. Повтор безвреден: уже снятое пропускается. */
export function applyEscape(actorUuid, itemUuids, degree) {
  if (!frees(degree)) return { ok: true, freed: false };
  return queue(`actor:${actorUuid}`, async () => {
    const actor = await fromUuid(actorUuid);
    if (!actor) return { ok: true, freed: false };
    const ids = escapeIds(itemUuids.map((u) => u.split(".").pop()).filter((id) => actor.items.has(id)),
      actor.items.map((i) => ({ id: i.id, grantedById: i.flags?.pf2e?.grantedBy?.id })));
    if (ids.length) await actor.deleteEmbeddedDocuments("Item", ids);
    return { ok: true, freed: true, gone: !ids.length };
  });
}

/** Метка броска из escapeAct: снятие по нему делает модуль — вкладка «Ход» переброс не предлагает (turn-model spent). */
export const ESCAPE_OPT = "pf2e-automato:escape";
const rolling = new Set();   // сообщения с броском в полёте: попыток может быть много, но не двойным кликом

/** Попытка освободиться: кнопка шёпота и вкладка «Ход». Исключения не ловит: по ним вкладка возвращает кнопку на карточку. */
export async function escapeAct(message, stat, { ev, dc: input } = {}) {
  const h = message.flags?.[MOD]?.escape;
  if (!h || rolling.has(message.id)) return;
  rolling.add(message.id);
  try {
    const actor = await fromUuid(h.actor), dc = h.dc ?? (Number.isFinite(input) ? input : null);
    if (!actor) return;
    const held = () => h.items.some((u) => actor.items.has(u.split(".").pop()));
    if (!held()) return void ui.notifications.info(L("turn.escapeGone", { name: actor.name }));   // уже снято: действие не тратим
    if (!actGate(actor, ev, { turn: true })) return;
    if (dc == null) return void ui.notifications.warn(L("turn.needEscapeDC"));
    // Освобождение — атака (черта attack), а pf2e штраф множественной атаки сам не считает: спрашиваем в свой ход, как у манёвров (checks.askMap)
    let map = 0;
    if (inOwnTurn(actor)) { map = await askMap(); if (map == null) return; }
    // unchecked: actGate уже решил по ev, а к броску после окна MAP клавишу Alt отпустят
    const res = await unchecked(() => game.pf2e.actions.get("escape").use({ actors: [actor], statistic: stat, difficultyClass: dc, rollOptions: [ESCAPE_OPT], ...(map && { multipleAttackPenalty: map }) }));
    const first = escapeDegree(res?.[0]);
    if (first == null) return;   // бросок отменён
    const degree = await settledDegree(res[0].message, first);   // удержан ради переброса (hold.mjs) — ждём итог
    const r = await callGM("applyEscape", h.actor, h.items, degree);
    if (r?.reason === "error") throw new Error(r.error);
    if (!r?.ok || r.result?.ok === false) return void ui.notifications.warn(L("chat.failed", { reason: r?.result?.error ?? r?.reason }));
    if (r.result?.gone) ui.notifications.info(L("turn.escapeGone", { name: actor.name }));   // снято, пока шёл бросок
    else if (r.result?.freed) { ui.notifications.info(L("turn.escaped", { name: actor.name })); await until(() => !held()); }
  } finally { rolling.delete(message.id); }
}

function bind(message, html) {
  const h = message.flags?.[MOD]?.escape, root = html instanceof HTMLElement ? html : html?.[0];
  if (!h || !root) return;
  for (const btn of root.querySelectorAll("[data-af-escape]")) {
    btn.addEventListener("click", async (ev) => {
      btn.disabled = true;
      try { await escapeAct(message, btn.dataset.afEscape, { ev, dc: root.querySelector("[data-af-escape-dc]")?.valueAsNumber }); }
      catch (e) { console.error(`${MOD} | escape`, e); ui.notifications.error(L("chat.failed", { reason: e.message })); }
      finally { btn.disabled = false; }
    });
  }
}

export function init() { Hooks.on("renderChatMessageHTML", bind); }
