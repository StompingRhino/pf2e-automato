// Досягаемость Удара в ближнем бою. pf2e блокирует дальнюю атаку за пределом дальности («The target is out of range», pf2e.mjs ~20441/35991/24505),
// а ближнюю по цели вне досягаемости пропускает. Делаем так же, как система с дальним оружием: бросок не делается, предупреждение.
// Точка — подписчик check-hook.mjs (единая обёртка game.pf2e.Check.roll; хука «до броска» у pf2e нет). Только квадратная сетка и токены на текущей сцене (как range.mjs).
// Здесь же запрет атаки недееспособному (cant-act.mjs). Обход: Alt при клике (у всех; в т. ч. ручная прибавка досягаемости — Руки-щупальца до 20 фт) и unchecked() для бросков самого модуля
// (Реактивный удар — цель к нажатию уже ушла; Двойной взмах проверяет оба оружия заранее).
import { L, MOD } from "../util.mjs";
import { modeOf } from "../settings.mjs";
import * as checkHook from "./check-hook.mjs";
import { cantActBlocked } from "./cant-act.mjs";
import { isLive } from "./strikes.mjs";
import { fromCard } from "./maneuver-gate.mjs";

/** Чистая: предмет — Удар ближнего боя (оружие, атака NPC, Стихийный взрыв вблизи). Заклинания касания не трогаем — их дальность ведёт range.mjs. */
export const isMeleeStrike = (ctx) => ctx?.type === "attack-roll" && !!ctx.item?.isMelee && ["weapon", "melee", "action"].includes(ctx.item.type);

/** Чистая: {d, r}, если цель дальше досягаемости; иначе null. Нет чисел — не блокируем. */
export const outOfReach = (dist, reach) => (Number.isFinite(dist) && Number.isFinite(reach) && dist > reach ? { d: dist, r: reach } : null);

/** Чистая: токен атакующего. Нет в контексте (несвязанный NPC, бросок с листа мирового актёра) — выделенный токен этого актёра, если он ровно один. */
export function pickSource(ctxToken, controlled, actorId) {
  if (ctxToken) return ctxToken;
  const mine = (controlled ?? []).filter((t) => t.actor?.id === actorId);
  return mine.length === 1 ? mine[0] : null;
}

/** {d, r, name} — Удар item актёра actor с токена src по токену tgt вне досягаемости; иначе null. */
export function farFor(actor, item, src, tgt) {
  if (!src || !tgt || !globalThis.canvas?.grid?.isSquare || src.scene !== canvas.scene || tgt.scene !== canvas.scene) return null;
  if (actor?.isOfType?.("hazard")) return null;   // досягаемость опасности pf2e не ведёт: getReach всегда 0
  // как pf2e isFlankingAttack: weapon передаётся и для действия (Стихийный взрыв)
  // ponytail: у атаки NPC (melee) досягаемость pf2e берёт только из признака reach-*; увеличенный NPC (CreatureSize) получит ложный блок — Alt
  const reach = actor?.getReach?.({ action: "attack", weapon: item });
  const far = outOfReach(src.distanceTo(tgt, { reach }), reach);   // reach в distanceTo — исключение pf2e для диагонали при досягаемости 10 фт
  return far && { ...far, name: tgt.name };
}

function check(context) {
  if (!isMeleeStrike(context)) return null;
  const actor = context.actor ?? context.origin?.actor;
  const src = pickSource((context.token ?? context.origin?.token)?.object, globalThis.canvas?.tokens?.controlled, actor?.id);
  return farFor(actor, context.item, src, context.target?.token?.object);
}

let skip = 0;
/** Бросок модуля без проверки досягаемости (свои сценарии уже решили, что Удар законен). */
export async function unchecked(fn) {
  skip++;
  try { return await fn(); } finally { skip--; }
}

const altHeld = () => !!globalThis.game?.keyboard?.isModifierActive?.("Alt");

/** Подписчик check-hook: атака недееспособного или Удар вблизи вне досягаемости — предупреждение, броска нет (false), как pf2e с дальним оружием. */
export async function gate(_check, context) {
  let far = null;
  if (!skip && !altHeld() && modeOf("limits") !== "off") {
    // атаки сценария (метка strikes.mjs: Двойной взмах и т. п.) и броски с карточки запрет уже прошли
    const options = [...(context?.options ?? [])];
    if (context?.type?.endsWith("attack-roll") && !isLive(options) && !fromCard(options) && cantActBlocked(context.actor ?? context.origin?.actor, null, context.item?.system?.traits?.value ?? [])) return false;
    try { far = check(context); } catch (e) { console.warn(`${MOD} | melee-reach`, e); }
  }
  if (far) { ui.notifications.warn(L("builtin.reach.out", far)); return false; }
}

/** Идемпотентно; вызывать после ready (game.pf2e.Check есть). Одна обёртка Check.roll на модуль — check-hook.mjs. */
export function install() {
  checkHook.subscribe(gate, L("builtin.reachName"));
  checkHook.install();
}
