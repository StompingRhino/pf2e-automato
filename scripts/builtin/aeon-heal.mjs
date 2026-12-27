// Камень вечных (жемчужно-белая игла): вложенный камень лечит владельца на 1 ПЗ за минуту игрового времени.
// Группа (корпус tools/out/items.json): из постоянных предметов такой один. Healing Vapor (расходник-облако) лечит по минутам
// тех, кто в нём стоит, — другая механика, не автоматизирован (known-limitations.md).
// Счётчика нет: лечим за каждую границу минуты, пройденную часами (в бою — раз в 10 раундов); время назад — ничего.
import { queue } from "../util.mjs";
import { removeCondition } from "../apply.mjs";
import { worldActors } from "./lib.mjs";

export const SLUG = "aeon-stone-pearly-white-spindle";
const WB = "xdy-pf2e-workbench";

/** Чистая: сколько границ минут прошло при сдвиге часов на dt секунд до момента now. */
export const minutesPassed = (now, dt) => (dt > 0 ? Math.floor(now / 60) - Math.floor((now - dt) / 60) : 0);

/** Workbench сам снимает «При смерти» при лечении с 0 ПЗ — тогда уступаем, иначе «Ранен» добавился бы дважды. */
function workbenchWakes(actor) {
  if (!game.modules?.get(WB)?.active) return false;
  let v = "no";
  try { v = String(game.settings.get(WB, "autoRemoveDyingAtGreaterThanZeroHP") || "no"); } catch { /* настройки нет */ }
  return !v.startsWith("no") && (!v.endsWith("ForCharacters") || ["character", "familiar"].includes(actor.type));
}

/** Без карточки в чате: идущие часы слали бы её каждую минуту. Всплывающее число у фишки рисует pf2e (damageTaken). -> подняли ли с 0 ПЗ. */
async function heal(actor, minutes) {
  const { value, max, unrecoverable = 0 } = actor.hitPoints ?? {};
  const n = Math.min(minutes, max - unrecoverable - value);
  if (!(n > 0) || actor.isDead) return false;
  await actor.update({ "system.attributes.hp.value": value + n }, { damageTaken: -n });
  return value === 0;
}

async function tick(actor, minutes) {
  // общий ключ записей в актёра: значение абсолютное, параллельный урон модуля иначе потерялся бы
  const woke = await queue(`actor:${actor.uuid}`, () => heal(actor, minutes));
  if (!woke || workbenchWakes(actor)) return;
  await removeCondition(actor, "dying");   // своя очередь actor: — поэтому снаружи; «Ранен» добавляет сам
  await removeCondition(actor, "unconscious");   // стабилизирован: без «При смерти»
}

export async function onTime(now, dt, actors = null) {
  const minutes = minutesPassed(now, dt);
  if (!minutes) return;
  const owners = (actors ?? worldActors()).filter((a) => a.itemTypes?.equipment?.some((i) => i.slug === SLUG && i.isInvested));
  await Promise.all(owners.map((a) => tick(a, minutes)));
}
