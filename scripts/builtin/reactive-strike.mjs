// X4. Реакции-Удары: Реагирующий удар (и «Возможность для атаки» NPC — то же правило), «Старая выучка» (Курмул). Триггер ловится
// по сообщениям чата — владельцу и ГМу шёпот с кнопкой «Ударить»: тратить ли реакцию, решает он; кнопка бросает Удар ближнего боя
// по спровоцировавшему (Удар входит в реакцию по правилам). Перемещение ловится хуком moveToken (v14): путь прошёл через досягаемость.
import { L, MOD, callGM } from "../util.mjs";
import { noReactions } from "../inline-effect.mjs";
import { gapFeet } from "../aura.mjs";
import { esc, whisper, ownerQueue, useOnce } from "./lib.mjs";
import { defineHint, hintButtons } from "../reaction-hint.mjs";
import { isHit, meleeCandidates, askStrikes, rollStrike, rollDamage, scenario } from "./strikes.mjs";
import { unchecked } from "./melee-reach.mjs";
import { whyNot } from "./impulse-gate.mjs";
import { preyUuids } from "./prey-share.mjs";
import { raging } from "./limit-text.mjs";

export const SLUG = "reactive-strike";
// Реакции «враг уходит из досягаемости»: вид (follow — Шаг вслед, check — проверка Атлетики, grab — захват), prey — только по добыче, adj — враг смежный, hand — нужна свободная рука.
export const LEAVE = {
  "no-escape": { kind: "follow" }, "deadly-pursuit": { kind: "follow" }, "reactive-pursuit": { kind: "follow", adj: true },
  "keep-pace": { kind: "follow", prey: true }, "assassins-pursuit": { kind: "follow", prey: true }, "relentless-stalker": { kind: "follow", prey: true, adj: true },
  "interrupt-charge": { kind: "check", hand: true }, "graveknight-clutching-armor": { kind: "grab" }
};
const STRIKE_SLUGS = new Set([SLUG, "attack-of-opportunity"]);
const OLD_TRAINING = "Старая выучка";   // ponytail: у способности Курмул нет slug и источника — узнаём по имени (или флагу builtin)

/** Чистая: что сработало — "manipulate" | "move" | "ranged" | null. options — origin-опции и опции контекста сообщения. */
export function reactiveTrigger(options = []) {
  const has = (...k) => k.some((x) => options.includes(x));
  if (has("origin:item:trait:manipulate", "item:trait:manipulate")) return "manipulate";
  if (has("origin:item:trait:move", "item:trait:move")) return "move";
  if (has("origin:item:ranged", "item:ranged")) return "ranged";
  return null;
}

/** Чистая: враждебность по disposition токенов (дружелюбный против враждебного/секретного; нейтральные не в счёт). */
export const opposed = (a, b) => !!a && !!b && (a > 0) !== (b > 0);

/** Чистая: реакция предмета — "strike" (Реагирующий удар/Возможность для атаки) | "oldTraining" | null. */
export function reactionOf(item) {
  if (!item || item.type === "effect") return null;
  if (STRIKE_SLUGS.has(item.slug)) return "strike";
  if (LEAVE[item.slug]) return LEAVE[item.slug].kind;
  if (item.name === OLD_TRAINING || item.flags?.[MOD]?.builtin === "old-training") return "oldTraining";
  return null;
}

const canReact = (holder, src) => holder !== src && holder.actor?.hitPoints?.value > 0 && !noReactions(holder.actor) && opposed(holder.document.disposition, src.document.disposition)
  && holder.distanceTo(src) <= (holder.actor.getReach?.({ action: "attack" }) ?? 5);

// У NPC реакций бывает несколько (как в impulse-gate): проверяем и тратим только у персонажа.
const isPc = (actor) => actor?.type === "character";

async function hint(holder, src, item, trigger, message) {
  if (isPc(holder.actor) && !(await import("../reactions.mjs")).reactionAvailable(holder.actor)) return;
  const data = { actor: holder.actor.uuid, target: src.document.uuid, item: item.name, reaction: item.uuid, itemName: item.name, actorName: holder.actor.name, targetName: src.name, message, ...(!isPc(holder.actor) && { npc: true }) };
  return whisper(holder.actor, L("builtin.reactive.hint", { holder: esc(holder.actor.name), source: esc(src.name), trigger: esc(trigger), item: item.uuid }),
    "reactive-strike", { strike: data }, hintButtons(data));
}

/** Чистая: расстояние в футах между прямоугольниками токенов (в клетках) по правилу pf2e — каждая 2-я диагональ 10 фт; соседние — 5. */
export { gapFeet };   // общая с аурами владельца (scripts/aura.mjs)

/** Чистая: клетки, которые существо покинуло за перемещение (начало и промежуточные точки; конечная — нет). */
export const leftSquares = (origin, waypoints) => [origin, ...waypoints.slice(0, -1)].filter(Boolean);

/** Чистая: существо ушло из досягаемости — какая-то покинутая клетка в досягаемости (adj — смежная, ≤ unit), конечная нет. Шаг на 5 фт считается. */
export function leaveTrigger(holder, squares, dest, reach, unit, adj = false) {
  return gapFeet(holder, dest, unit) > reach && squares.some((s) => gapFeet(holder, s, unit) <= (adj ? Math.min(reach, unit) : reach));
}

/** Чистая: что мешает подсказке «уходит» по предмету (нет добычи, нет руки, ярость), иначе null. */
export function leaveBlock(item, spec, { rage, prey, handsFree }) {
  if (item.system?.traits?.value?.includes("rage") && !rage) return "rage";
  if (spec.prey && !prey) return "prey";
  if (spec.hand && handsFree === 0) return "hand";
  return null;
}

function leaveHint(holder, src, item) {
  const data = { actor: holder.actor.uuid, item: item.uuid, target: src.document.uuid, leave: true, itemName: item.name, actorName: holder.actor.name, targetName: src.name, ...(!isPc(holder.actor) && { npc: true }) };
  return whisper(holder.actor, L("reactions.leave.hint", { holder: esc(holder.actor.name), source: esc(src.name), item: item.uuid }),
    "reactive-strike", { strike: data }, hintButtons(data));
}

/** Держатели реакций «уходит»: враг покинул досягаемость — подсказка с кнопкой карточки реакции. Перемещение игрок делает сам. */
async function onLeave(doc, mover, movement, squares, rect) {
  const unit = canvas.grid.distance, g = canvas.grid.size;
  const last = (movement.passed?.waypoints ?? []).at(-1) ?? doc;
  const dest = rect(last);
  for (const holder of canvas.tokens.placeables) {
    const actor = holder.actor;
    if (!actor || holder === mover || !(actor.hitPoints?.value > 0) || noReactions(actor) || !opposed(holder.document.disposition, doc.disposition)) continue;
    const reach = actor.getReach?.({ action: "attack" }) ?? unit;
    const h = { x: holder.document.x / g, y: holder.document.y / g, w: holder.document.width, h: holder.document.height };
    for (const item of actor.items) {
      const spec = LEAVE[item.slug];
      if (!spec || item.type === "effect" || !leaveTrigger(h, squares, dest, reach, unit, spec.adj)) continue;
      const ctx = { rage: raging(actor), prey: preyUuids(actor.itemTypes.effect).includes(doc.uuid), handsFree: actor.system?.hands?.free?.value };
      if (leaveBlock(item, spec, ctx) || whyNot(actor, item)) continue;
      const key = `${movement.id}:${holder.id}:${item.id}`;
      if (seenMoves.has(key)) continue;
      seenMoves.add(key); setTimeout(() => seenMoves.delete(key), 60000);
      await leaveHint(holder, mover, item);
    }
  }
}

const MOVE_METHODS = new Set(["dragging", "keyboard", "api"]);   // config/paste/undo — правка ГМа, не перемещение существа
const seenMoves = new Set();

/** ГМ, в бою: существо в досягаемости совершает перемещение / выходит из клетки в досягаемости — подсказка держателю. */
export async function onMove(doc, movement) {
  const mover = doc.object;
  if (!mover || !game.combat?.started || doc.parent !== canvas.scene || !MOVE_METHODS.has(movement?.method)) return;
  const g = canvas.grid.size, unit = canvas.grid.distance;
  const rect = (p) => ({ x: p.x / g, y: p.y / g, w: p.width ?? doc.width, h: p.height ?? doc.height });
  const passed = movement.passed?.waypoints ?? [];
  if (passed.length && passed.every((w) => CONFIG.Token.movement.actions[w.action]?.teleport)) return;   // принудительное перемещение (displace: шаг move, откат) и телепорт (blink) реакций не вызывают
  if (movement.method === "api" && movement.constrainOptions?.ignoreWalls) return;   // скриптовый перенос сквозь стены (пресет «Телепортация» A-A) — не Перемещение
  const squares = leftSquares(movement.origin, movement.passed?.waypoints ?? []).map(rect);
  const step = (movement.passed?.distance ?? 99) <= unit;   // Шаг реакций не вызывает — по одному сдвигу его не отличить
  for (const holder of canvas.tokens.placeables) {
    const item = holder.actor?.items.find((i) => reactionOf(i) === "strike");
    if (!item || holder === mover || !(holder.actor?.hitPoints?.value > 0) || noReactions(holder.actor) || !opposed(holder.document.disposition, doc.disposition)) continue;
    const reach = holder.actor.getReach?.({ action: "attack" }) ?? unit;
    const h = { x: holder.document.x / g, y: holder.document.y / g, w: holder.document.width, h: holder.document.height };
    if (!squares.some((s) => gapFeet(h, s, unit) <= reach)) continue;
    const key = `${movement.id}:${holder.id}`;
    if (seenMoves.has(key)) continue;
    seenMoves.add(key); setTimeout(() => seenMoves.delete(key), 60000);
    await hint(holder, mover, item, L(step ? "builtin.reactive.moveStep" : "builtin.reactive.move"));
  }
  await onLeave(doc, mover, movement, squares, rect);
}

export async function onMessage(message) {
  const pf = message.flags?.pf2e, ctx = pf?.context?.type;
  if (!canvas?.ready || !pf) return;
  const sp = message.speaker ?? {};
  const src = sp.scene === canvas.scene?.id && sp.token ? canvas.tokens.get(sp.token) : null;
  if (!src) return;

  // Старая выучка: враг в досягаемости наносит урон союзнику держателя (бросок урона по цели-союзнику)
  if (ctx === "damage-roll") {
    const victim = pf.context?.target?.token ? canvas.tokens.get(pf.context.target.token.split(".").pop()) : null;
    if (!victim) return;
    for (const holder of canvas.tokens.placeables) {
      const item = holder.actor?.items.find((i) => reactionOf(i) === "oldTraining");
      if (!item || victim === holder || opposed(holder.document.disposition, victim.document.disposition) || !canReact(holder, src)) continue;
      await hint(holder, src, item, L("builtin.reactive.damage", { ally: victim.name }), message.id);
    }
    return;
  }

  if (!pf.origin || (ctx && !["spell-cast", "attack-roll"].includes(ctx))) return;
  if (pf.origin.type === "spell" && ctx !== "attack-roll" && !pf.origin.rollOptions?.includes("origin:action:slug:cast-a-spell")) return;   // карточка «в чат» — не сотворение, Реактивный удар не провоцирует
  const trigger = reactiveTrigger([...(pf.origin.rollOptions ?? []), ...(pf.context?.options ?? [])]);
  // бросок атаки заклинания несёт те же manipulate-опции, что и его каст: по атаке — только «дальняя атака»
  if (!trigger || (ctx === "attack-roll" && trigger !== "ranged")) return;
  for (const holder of canvas.tokens.placeables) {
    const item = holder.actor?.items.find((i) => reactionOf(i) === "strike");
    if (!item || !canReact(holder, src)) continue;
    await hint(holder, src, item, L(`builtin.reactive.${trigger}`), message.id);
  }
}

const dataOf = (m) => m?.flags?.[MOD]?.strike;

/**
 * ГМ: захват реакции перед действием — второе нажатие по подсказке (вкладка, окно и чат) получает отказ. У персонажа реакция
 * тратится здесь же, поэтому из двух его подсказок проходит одна; alt — дополнительная реакция от черты (Tactical Reflexes).
 */
export function claimStrike(messageId, alt = false) {
  return ownerQueue(dataOf(game.messages.get(messageId))?.actor, async () => {
    const msg = game.messages.get(messageId), data = dataOf(msg);
    if (!data) return { ok: false, reason: "no-hint" };
    const actor = await fromUuid(data.actor);
    const { reactionAvailable, spendReaction } = await import("../reactions.mjs");
    if (data.used || (data.state ?? "pending") !== "pending" || !actor || noReactions(actor) || (isPc(actor) && !alt && !reactionAvailable(actor))) return { ok: false, reason: "spent", error: L("reactions.spent") };
    await msg.update({ [`flags.${MOD}.strike.used`]: true });
    // «уходит»: карточку реакции пускает нажавший (useOnce), вторая карточка трекеру не нужна
    const spent = isPc(actor) ? await spendReaction(actor, data.leave ? null : await fromUuid(data.reaction)) : null;
    if (spent) await msg.update({ [`flags.${MOD}.strike.spent`]: spent });
    return { ok: true };
  });
}

/** ГМ: действие после захвата не состоялось — вернуть реакцию и подсказку. */
export function releaseStrike(messageId) {
  return ownerQueue(dataOf(game.messages.get(messageId))?.actor, async () => {
    const msg = game.messages.get(messageId), data = dataOf(msg);
    if (!data?.used) return { ok: true, skipped: true };
    if (data.spent) {
      const { undoSpent } = await import("../apply.mjs");
      await undoSpent({ op: "reactionSpent", actor: data.actor, ...data.spent });
    }
    await msg.update({ [`flags.${MOD}.strike.used`]: false, [`flags.${MOD}.strike.spent`]: null });
    return { ok: true };
  });
}

const gm = async (name, ...args) => {
  const res = await callGM(name, ...args);
  return res?.result ?? res;
};
/** Действие после захвата: ничего не сделано (false) или ошибка — захват отпускается. */
async function claimed(message, alt, action) {
  const taken = await gm("claimStrike", message.id, alt);
  if (taken?.ok === false) return taken;
  let done = false;
  try { done = await action(); } finally { if (!done) await gm("releaseStrike", message.id); }
  return done ? taken : { ok: false, reason: "cancelled" };
}
const refuse = (text) => { ui.notifications.warn(text); return { ok: false, reason: "cancelled" }; };

/** «Использовать» у нажавшего: «уходит» — карточка реакции штатным путём; иначе Удар ближнего боя по спровоцировавшему, при попадании — урон. */
const useStrike = scenario(async (message) => {
  const alt = !!game.keyboard?.isModifierActive?.("Alt");   // в момент нажатия, не после окна оружия
  const data = dataOf(message), actor = await fromUuid(data.actor);
  if (data.leave) {
    const item = await fromUuid(data.item);
    if (!actor?.isOwner || !item) return refuse(L("reactions.leave.cannot"));
    if (!alt && whyNot(actor, item)) return refuse(L("reactions.leave.blocked", { name: item.name }));
    return claimed(message, alt, async () => !!await useOnce(actor, item, data.target ? await fromUuid(data.target) : null));
  }
  const target = await fromUuid(data.target);
  if (!actor?.isOwner || !target?.actor) return refuse(L("builtin.reactive.cannot"));
  const { reactionAvailable } = await import("../reactions.mjs");
  if (isPc(actor) && !alt && !reactionAvailable(actor)) return refuse(L("reactions.spent"));
  const cands = meleeCandidates(actor.system?.actions ?? []);
  if (!cands.length) return refuse(L("builtin.strike.noMelee", { name: data.item }));
  const setup = await askStrikes(cands, 1, { title: data.item, picks: [L("builtin.strike.weapon")], map: L("builtin.strike.map") });
  if (!setup) return { ok: false, reason: "cancelled" };
  const s = cands[setup.picks[0]];
  let degree = null;
  const res = await claimed(message, alt, async () => {
    const r = await unchecked(() => rollStrike(actor, s, setup.map, target));   // к нажатию цель уже ушла из досягаемости — реакция законна по её пути
    degree = r.degree;
    return !!r.roll;   // окно броска закрыли — Удара не было
  });
  if (res?.ok !== false && degree != null && isHit(degree)) await rollDamage(actor, s, setup.map, target, degree === 3);   // Удар уже был: сбой урона реакцию не возвращает
  return res;
});

defineHint("strike", {
  other: (h) => h.target,
  accepts: (m) => m.flags?.[MOD]?.builtin === "reactive-strike",   // тот же флаг у «эффекта Удара» (strike-effects.mjs)
  popup: (m) => { const d = dataOf(m); return L(d.leave ? "reactions.leave.popup" : "builtin.reactive.popup", { item: d.itemName, actor: d.actorName, target: d.targetName }); },
  use: useStrike,
  costs: (d) => !d.npc
});
