// Эффекты попавшего Удара NPC: Хватка, Нокдаун, Отталкивание (и «Улучшенные»). Признак — attackEffects самого Удара (system.attackEffects.value),
// а не имя существа: подходят все Удары компендия. Улучшенные — бесплатное действие: проводим само (Захват / Сбивание с ног / Толчок по цели
// Удара, без штрафа за серию атак). Обычные тратят действие существа, а потратит ли его ведущий, модуль не знает — шёпот с кнопкой.
import { L, MOD, DEGREES, callGM } from "../util.mjs";
import { isHeldReroll } from "../hold.mjs";
import { esc, findFeat, whisper, cardButton, paHas, turnActor } from "./lib.mjs";
import { unchecked } from "./maneuver-gate.mjs";
import { actGate } from "../turn-prompts.mjs";
import { posOfActor, sameTurn } from "../sustain.mjs";

// База (CONFIG.PF2E.attackEffects pf2e): grab / knockdown / push / trip, «improved-» — бесплатное действие. Варианты с расстоянием и «или притянуть»
// (push-10-feet, push-or-pull, improved-push-20-feet) — те же. Группа pf2e-automations, которой уступаем, у improved-push и trip её нет.
const BASE = { grab: ["grapple", "grab"], knockdown: ["trip", "knockdown"], push: ["shove", "push"], trip: ["trip", null] };
const ACT = /\[\[\/act (grapple|trip|shove)\b/;
const SHAPE = /^(improved-)?(grab|knockdown|push|trip)(?:-or-pull)?(?:-\d+-feet)?$/;

/** Чистая: attackEffect -> { action, free, pa } | null. own(slug) — текст способности актёра с этим slug (свои «tongue-grab», «throat-grab»): берём действие из [[/act …]]. */
export function effectInfo(effect, own = () => null) {
  const m = SHAPE.exec(effect);
  if (m) { const [action, pa] = BASE[m[2]]; return { action, free: !!m[1], pa }; }
  const act = ACT.exec(own(effect) ?? "")?.[1];
  return act ? { action: act, free: false, pa: null } : null;
}

/** Чистая: attackEffects Удара и степень атаки -> [{effect, action, free, pa}], по одному на действие (улучшенное вытесняет обычное). Промах — пусто. */
export function followUps(attackEffects, degree, own) {
  if (!(degree >= 2)) return [];
  const by = new Map();
  for (const effect of attackEffects ?? []) {
    const e = effectInfo(effect, own);
    if (e && (!by.has(e.action) || (e.free && !by.get(e.action).free))) by.set(e.action, { effect, ...e });
  }
  return [...by.values()];
}

/** Выполнить действие pf2e от лица актёра по цели (токен-документ). */
export const perform = (actor, action, targetDoc) =>   // Удар уже попал: Захват/Сбивание/Толчок законны — гейт требований манёвров (maneuver-gate) не нужен
  unchecked(() => game.pf2e.actions.get(action)?.use({ actors: [actor], target: targetDoc?.object ?? targetDoc?.actor }));

export async function onMessage(message) {
  const ctx = message.flags?.pf2e?.context;
  if (ctx?.type !== "attack-roll" || (ctx.isReroll && !isHeldReroll(message))) return;   // переброс удержанного (hold.mjs): прежний бросок не обрабатывался
  const item = message.item, actor = message.actor;
  if (!actor || item?.type !== "melee") return;
  const degree = message.rolls?.[0]?.degreeOfSuccess ?? DEGREES.indexOf(ctx.outcome);
  const target = ctx.target?.token ? await fromUuid(ctx.target.token) : null;
  if (!target) return;
  const own = (slug) => findFeat(actor, slug)?.system?.description?.value ?? null;
  for (const f of followUps(item.system?.attackEffects?.value, degree, own)) {
    if (f.pa && paHas(f.pa)) continue;
    if (f.free) await perform(actor, f.action, target);
    else await whisper(actor, L("builtin.follow.hint", { name: esc(actor.name), strike: esc(item.name), act: L(`builtin.follow.act.${f.action}`), target: esc(target.name) }),
      "follow-up", { strike: { actor: actor.uuid, target: target.uuid, action: f.action, item: item.name, turn: posOfActor(turnActor(actor)) } }, cardButton("data-af-follow", L(`builtin.follow.act.${f.action}`)));
  }
}

/** Сообщение — следующее действие атаковавшего после шёпота. Урон того же Удара идёт между попаданием и манёвром; спасбросок и полученный урон — не действия. */
function actedAfter(m, h) {
  const pf = m.flags?.pf2e, type = pf?.context?.type;
  if (m.flags?.[MOD]?.builtin || !(pf?.context || pf?.origin) || type === "saving-throw" || type === "damage-taken") return false;
  return (m.actor?.uuid ?? pf.origin?.actor) === h.actor && !(type === "damage-roll" && m.item?.name === h.item);
}

/** Манёвр по Удару ещё уместен: тот же ход (pos) и после шёпота у актёра не было другого действия. */
export function followOpen(message, h, feed, pos) {
  const i = feed.findIndex((m) => m.id === message.id);
  return i >= 0 && (!h.turn?.combat || sameTurn(h.turn, pos)) && !feed.slice(i + 1).some((m) => actedAfter(m, h));
}

const following = new Set();
const markUsed = (message, used) => (game.user.isGM ? message.setFlag(MOD, "strike.used", used) : callGM("markStrikeUsed", message.id, used));

/** Кнопка шёпота и вкладки «Ход» (ведущий или владелец актёра): действие по цели; второго нажатия нет. Исключения не ловит. */
export async function followAct(message, { ev } = {}) {
  const data = message.flags?.[MOD]?.strike;
  if (!data || data.used || following.has(message.id)) return;
  following.add(message.id);
  try {
    const actor = await fromUuid(data.actor), target = await fromUuid(data.target);
    if (!actor?.isOwner || !target) return void ui.notifications.warn(L("builtin.reactive.cannot"));
    if (!actGate(actor, ev, { turn: true })) return;
    if (!ev?.altKey && !followOpen(message, data, game.messages.contents, posOfActor(turnActor(actor)))) return void ui.notifications.warn(L("turn.followLate", { name: actor.name }));
    await markUsed(message, true);
    try { await perform(actor, data.action, target); }
    catch (e) { await markUsed(message, false); throw e; }   // сбой: кнопка возвращается
  } finally { following.delete(message.id); }
}

export function bind(message, html) {
  const data = message.flags?.[MOD]?.strike, root = html instanceof HTMLElement ? html : html?.[0];
  const btn = root?.querySelector?.("[data-af-follow]");
  if (!data || !btn) return;
  if (data.used) { btn.disabled = true; return; }
  btn.addEventListener("click", async (ev) => {
    btn.disabled = true;
    try { await followAct(message, { ev }); }
    catch (e) { console.error(`${MOD} | follow`, e); ui.notifications.error(L("chat.failed", { reason: e.message })); }
    finally { btn.disabled = false; }
  });
}
