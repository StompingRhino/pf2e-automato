// Испуг и тошнота по ходам. pf2e 8.6 сам испуг не уменьшает (Combatant#onEndTurn трогает только продолжительный урон), поэтому:
// - pf2e.endTurn: испуг -1 (одно значение «испуг» = максимум экземпляров, значит уменьшаем КАЖДЫЙ; на 0 снимается);
// - pf2e.startTurn: шёпот про тошноту с кнопкой «Избавиться» (Стойкость против СЛ источника: успех -1, крит. успех -2, провал — ничего).
// Хуки pf2e вызывает только клиент активного ГМа (Combat#_manageTurnEvents) — исполняем на нём, если он лидер.
import { MOD, L, queue, callGM, isActiveGM, degreeFromTotal } from "./util.mjs";
import { modeOf } from "./settings.mjs";
import { esc, whisperDC, cardButton } from "./builtin/lib.mjs";
import { settledDegree } from "./hold.mjs";
import { floorOf } from "./condition-hold.mjs";
import { actGate, until } from "./turn-prompts.mjs";

const WB = "xdy-pf2e-workbench", WB_KEY = "decreaseFrightenedConditionEachTurn", PA = "pf2e-automations";

/* ---------- Чистая часть (node-тесты) ---------- */

/** instances: [{id, value, locked, floor?}] — все экземпляры испуга; yielded — другой модуль (workbench/pf2e-automations) уже уменьшает. Запертые (grantee: restrict) не трогаем.
 * floor — удержание недугом (condition-hold): ниже него не опускаем. -> [{id, to}] (to 0 = снять). */
export function frightenedPlan(instances, yielded = false) {
  if (yielded) return [];
  return instances.filter((i) => i.value > 0 && !i.locked && Math.max(i.value - 1, i.floor ?? 0) < i.value)
    .map((i) => ({ id: i.id, to: Math.max(i.value - 1, i.floor ?? 0) }));
}

/** Степень Стойкости (0..3) -> на сколько падает тошнота: успех 1, крит. успех 2; провал и крит. провал — без изменений (pf2e Retch). */
export const retchDelta = (degree) => (degree === 3 ? 2 : degree === 2 ? 1 : 0);

/** Новое значение тошноты (0 = снять). */
export const retchValue = (value, degree) => Math.max(0, value - retchDelta(degree));

/** Минимальный порог тошноты от запертых копий (GrantItem restrict, например эффект-пол Сглаза EvilEyeFloorEf01). */
const lockedFloorOf = (instances) => Math.max(0, ...instances.filter((i) => i.locked).map((i) => i.value ?? 1));

/** Экземпляры тошноты [{id, value, locked, floor?}] -> [{id, to}]: все незапертые со значением выше нового (видимое значение реально падает); не ниже floor (удержание недугом и порог запертых копий). */
export function retchPlan(instances, degree) {
  const lockedFloor = lockedFloorOf(instances);
  const top = Math.max(0, ...instances.filter((i) => !i.locked).map((i) => i.value ?? 0)), to = retchValue(top, degree);
  return instances.filter((i) => !i.locked && i.value > Math.max(to, i.floor ?? 0, lockedFloor))
    .map((i) => ({ id: i.id, to: Math.max(to, i.floor ?? 0, lockedFloor) }));
}

/** Есть ли смысл предлагать «Избавиться»: хоть один незапертый экземпляр выше своего floor и порога запертых копий. При keep (floor = значение) или при sickened <= lockedFloor шёпот не выкладывается. */
export function retchPossible(instances) {
  const lockedFloor = lockedFloorOf(instances);
  return instances.some((i) => !i.locked && (i.value ?? 1) > Math.max(i.floor ?? 0, lockedFloor));
}

/** СЛ источника тошноты: items — состояние и его обёртка (flags[MOD].meta.message -> снимок use.dc). getMsg(id) -> сообщение | null. */
export function sourceDC(items, getMsg) {
  for (const it of items) {
    const id = it?.flags?.[MOD]?.meta?.message, dc = getMsg(id)?.flags?.[MOD]?.use?.dc;
    if (id && Number.isFinite(dc)) return dc;
  }
  return null;
}

/* ---------- Foundry ---------- */

const decreaserOn = () => {
  try {
    return (game.modules.get(WB)?.active && game.settings.get(WB, WB_KEY) === true)
      || (game.modules.get(PA)?.active && game.settings.get(PA, "decreaseFrightened") === true);
  } catch { return false; }
};

async function onEndTurn(combatant) {
  const actor = combatant?.actor;
  if (!isActiveGM() || !actor || modeOf("frightened") === "off") return;
  await queue(`actor:${actor.uuid}`, async () => {
    const inst = actor.itemTypes.condition.filter((c) => c.slug === "frightened").map((c) => ({ id: c.id, value: c.value ?? 0, locked: !!c.isLocked, floor: floorOf(actor, "frightened", c.id) ?? 0 }));   // floor — только у удержанной копии
    for (const { id, to } of frightenedPlan(inst, decreaserOn())) {
      try { await game.pf2e.ConditionManager.updateConditionValue(id, actor, to); }
      catch (e) { console.error(`${MOD} | frightened`, e); }
    }
  });
}

async function onStartTurn(combatant) {
  const actor = combatant?.actor;
  if (!isActiveGM() || !actor || modeOf("sickened") === "off") return;
  const c = actor.getCondition?.("sickened");
  if (!c) return;
  if (!retchPossible(actor.itemTypes.condition.filter((x) => x.slug === "sickened").map((x) => ({ value: x.value ?? 1, locked: !!x.isLocked, floor: floorOf(actor, "sickened", x.id) ?? 0 })))) return;   // удержана недугом или эффектом-полом: «Избавиться» не поможет
  const dc = sourceDC([c, actor.items.get(c.flags?.pf2e?.grantedBy?.id)], (id) => game.messages.get(id));
  const field = dc == null ? `<input type="number" class="paf-dc-input" data-af-retch-dc placeholder="${L("turn.dc")}">` : "";
  await whisperDC(actor, "turn.sickened", { name: esc(actor.name), value: c.value }, dc,
    "retch", { retch: { actor: actor.uuid, dc } }, cardButton("data-af-retch", L("turn.retch")) + field);
}

/** ГМ: применить результат Стойкости к тошноте. Идемпотентности нет намеренно: каждая «Избавиться» — отдельное действие. */
export function applyRetch(actorUuid, degree) {
  return queue(`actor:${actorUuid}`, async () => {
    const actor = await fromUuid(actorUuid);
    const inst = actor?.itemTypes.condition.filter((c) => c.slug === "sickened").map((c) => ({ id: c.id, value: c.value ?? 1, locked: !!c.isLocked, floor: floorOf(actor, "sickened", c.id) ?? 0 })) ?? [];
    if (!inst.length) return { ok: true, skipped: true };
    const plan = retchPlan(inst, degree);
    for (const { id, to } of plan) await game.pf2e.ConditionManager.updateConditionValue(id, actor, to);
    return { ok: true, changed: !!plan.length };
  });
}

const retching = new Set();   // id сообщений с броском в полёте: избавляться можно несколько раз за ход, но не двойным кликом

/** «Избавиться»: кнопка шёпота и вкладка «Ход». Бросок у владельца, применение — у ГМа.
 * Исключения не ловит: по ним вкладка возвращает кнопку на карточку. */
export async function retchAct(message, { ev, dc: input } = {}) {
  const h = message.flags?.[MOD]?.retch;
  if (!h || retching.has(message.id)) return;
  retching.add(message.id);
  try {
    const actor = await fromUuid(h.actor), dc = h.dc ?? (Number.isFinite(input) ? input : null);
    if (!actor?.saves?.fortitude || !actGate(actor, ev, { turn: true })) return;
    const value = () => actor.getCondition?.("sickened")?.value ?? 0, before = value();
    if (!before) return void ui.notifications.info(L("turn.escapeGone", { name: actor.name }));
    if (dc == null) return void ui.notifications.warn(L("turn.needDC"));
    let msg = null;
    const r = await actor.saves.fortitude.roll({ dc: { value: dc }, extraRollOptions: ["action:retch"], skipDialog: false, callback: (_r, _o, m) => { msg = m; } });
    const first = r?.degreeOfSuccess ?? r?.options?.degreeOfSuccess ?? (r ? degreeFromTotal(r.total, dc, r.dice?.[0]?.total ?? null) : null);
    if (first == null) return;   // бросок отменён
    const degree = await settledDegree(msg, first);   // удержан ради переброса (hold.mjs) — ждём итог
    const res = await callGM("applyRetch", h.actor, degree);
    if (res?.reason === "error") throw new Error(res.error);
    if (!res?.ok || res.result?.ok === false) return void ui.notifications.warn(L("chat.failed", { reason: res?.result?.error ?? res?.reason }));
    if (res.result?.changed) await until(() => value() !== before);
  } finally { retching.delete(message.id); }
}

function bind(message, html) {
  const h = message.flags?.[MOD]?.retch, root = html instanceof HTMLElement ? html : html?.[0];
  const btn = root?.querySelector?.("[data-af-retch]");
  if (!h || !btn) return;
  btn.addEventListener("click", async (ev) => {
    btn.disabled = true;
    try { await retchAct(message, { ev, dc: root.querySelector("[data-af-retch-dc]")?.valueAsNumber }); }
    catch (e) { console.error(`${MOD} | retch`, e); ui.notifications.error(L("chat.failed", { reason: e.message })); }
    finally {   // сообщение могло перерисоваться (всплывающий чат) — включаем все копии кнопки
      document.querySelectorAll(`[data-message-id="${message.id}"] [data-af-retch]`).forEach((b) => { b.disabled = false; });
      btn.disabled = false;
    }
  });
}

export function init() {
  Hooks.on("pf2e.endTurn", onEndTurn);
  Hooks.on("pf2e.startTurn", onStartTurn);
  Hooks.on("renderChatMessageHTML", bind);
}
