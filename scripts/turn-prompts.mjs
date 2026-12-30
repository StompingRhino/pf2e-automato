// Общее для «необязательных действий» своего хода (тошнота, Освобождение, Поддержание): запрет недееспособным,
// «не ваш ход», и какой шёпот из повторяющихся ещё живой. Сами действия — в turn-conditions / escape / sustain.
import { MOD, L } from "./util.mjs";
import { combatOf } from "./builtin/lib.mjs";

const combatFor = (actor) => (actor && globalThis.game?.combats ? combatOf(game.combats, actor) : null);

/** Сейчас ход самого актёра в идущем бою. */
export const inOwnTurn = (actor) => { const c = combatFor(actor); return !!c?.started && c.combatant?.actor?.uuid === actor.uuid; };

/** Недееспособность: штатный canAct pf2e и окаменение. mind — действие только разумом: паралич ему не мешает. */
export function cantAct(actor, { mind = false } = {}) {
  if (!actor) return false;
  if (actor.hasCondition?.("petrified")) return true;
  if (actor.canAct !== false) return false;
  return !(mind && actor.hasCondition?.("paralyzed") && !actor.hasCondition("stunned", "unconscious") && !actor.isDead);
}

/** Можно ли начинать действие; нет — предупреждение. Alt у всех обходит. turn — только в свой ход, пока идёт бой. */
export function actGate(actor, ev, { mind = false, turn = false } = {}) {
  if (ev?.altKey || !actor) return true;
  if (cantAct(actor, { mind })) {
    const slug = ["petrified", "unconscious", "stunned", "paralyzed"].find((s) => actor.hasCondition?.(s));
    const what = game.i18n.localize(slug ? `PF2E.ConditionType${slug[0].toUpperCase()}${slug.slice(1)}` : "PF2E.Actor.Dead");
    ui.notifications.warn(L("turn.cantAct", { name: actor.name, what }));
    return false;
  }
  if (turn && combatFor(actor)?.started && !inOwnTurn(actor)) {
    ui.notifications.warn(L("turn.notYourTurn", { name: actor.name }));
    return false;
  }
  return true;
}

/** Ждать, пока клиент увидит изменение: пока не пришло, кнопка действия занята. */
export async function until(seen, ms = 5000) {
  for (let t = 0; t < ms && !seen(); t += 100) await new Promise((r) => setTimeout(r, 100));
}

/** Шёпот с кнопками необязательного действия -> { kind, actor, key } | null. */
export function promptOf(message) {
  const f = message?.flags?.[MOD];
  if (f?.retch) return { kind: "retch", actor: f.retch.actor, key: "retch" };
  if (f?.escape) return { kind: "escape", actor: f.escape.actor, key: `escape:${f.escape.items?.[0]}` };
  if (f?.sustain?.key) return { kind: "sustain", actor: f.sustain.actor, key: `sustain:${f.sustain.key}` };
  return null;
}

/** Есть более новый шёпот того же действия для тех же глаз: кнопки этого мертвы. Не получателю (ГМ у копии игроков) — по общим получателям. */
export function superseded(message, user, feed) {
  const p = promptOf(message);
  if (!p) return false;
  const i = feed.findIndex((m) => m.id === message.id), mine = message.whisper?.includes(user.id);
  return i >= 0 && feed.slice(i + 1).some((m) => {
    const q = promptOf(m);
    return q?.key === p.key && q.actor === p.actor && (mine ? m.whisper?.includes(user.id) : m.whisper?.some((id) => message.whisper?.includes(id)));
  });
}
