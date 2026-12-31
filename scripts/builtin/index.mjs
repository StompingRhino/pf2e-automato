// Реестр встроенных обработчиков (ссылка в правиле: {phase, builtin:"<id>"}) и хуки обработчиков без правила.
// run(scope) — тот же scope, что у макросов (macros.mjs buildScope). timeoutMs — вместо общих 30 с, если обработчик ждёт диалога.
// player — бросать у автора сообщения, если это игрок онлайн и владелец актёра (macros.mjs); finish(result, scope) — затем у ГМа.
import { MOD, isActiveGM, whenSettled } from "../util.mjs";
import { sweepEffects } from "./lib.mjs";
import { modeOf } from "../settings.mjs";
import { isHeld, isCounterHold, replayers } from "../hold.mjs";
import * as bloodMagic from "./blood-magic.mjs";
import * as twinFeint from "./twin-feint.mjs";
import * as dirtyTrick from "./dirty-trick.mjs";
import * as reactiveStrike from "./reactive-strike.mjs";
import * as onyxDog from "./onyx-dog.mjs";
import * as doubleSlice from "./double-slice.mjs";
import * as fakeOut from "./fake-out.mjs";
import * as intimidatingStrike from "./intimidating-strike.mjs";
import * as bladeDance from "./blade-dance.mjs";
import { scenario } from "./strikes.mjs";
import * as oneShot from "./one-shot-one-kill.mjs";
import * as shieldBlock from "./shield-block.mjs";
import * as basicDamage from "./basic-damage.mjs";
import * as damaged from "./damaged.mjs";
import * as failed from "./failed.mjs";
import * as surprise from "./surprise-attack.mjs";
import * as tentacles from "./tentacular-limbs.mjs";
import * as spellshape from "./spellshape.mjs";
import * as variableCast from "./variable-cast.mjs";
import * as suffocation from "./suffocation.mjs";
import * as strikeEffects from "./strike-effects.mjs";
import * as rage from "./rage.mjs";
import * as meleeReach from "./melee-reach.mjs";
import * as maneuverGate from "./maneuver-gate.mjs";
import * as kineticAura from "./kinetic-aura.mjs";
import * as impulseGate from "./impulse-gate.mjs";
import * as tahInert from "./tah-inert.mjs";
import * as gear from "./gear.mjs";
import * as huntPrey from "./hunt-prey.mjs";
import * as oscillatingWave from "./oscillating-wave.mjs";
import * as shieldWard from "./shield-ward.mjs";
import * as damageLink from "./damage-link.mjs";
import * as guard from "./guard.mjs";
import * as apparitionSense from "./apparition-sense.mjs";
import * as preyShare from "./prey-share.mjs";
import * as smite from "./smite.mjs";
import * as neutralize from "./neutralize-rules.mjs";
import * as computed from "./computed-options.mjs";
import * as turnFlight from "./turn-flight.mjs";
import * as dualWield from "./dual-wield.mjs";
import * as npcInvest from "./npc-invest.mjs";
import * as restRecovery from "./rest-recovery.mjs";
import * as craftBonus from "./craft-bonus.mjs";
import * as animations from "./animations.mjs";
import * as maneuver from "./maneuver.mjs";
import * as spiritLink from "./spirit-link.mjs";
import * as aeonHeal from "./aeon-heal.mjs";
import * as formToken from "../form-token.mjs";
import * as whatif from "../whatif.mjs";
import * as whatifHover from "../whatif-hover.mjs";

const DIALOG_MS = 180000;

export const BUILTIN = {
  "twin-feint": { run: scenario(twinFeint.run), player: true, timeoutMs: DIALOG_MS },
  "dirty-trick": { run: dirtyTrick.run },
  "double-slice": { run: scenario(doubleSlice.run), player: true, timeoutMs: DIALOG_MS },
  "blade-dance": { run: scenario(bladeDance.run), timeoutMs: DIALOG_MS },
  "fake-out": { run: fakeOut.run, finish: fakeOut.finish, player: true, timeoutMs: DIALOG_MS },
  "intimidating-strike": { run: scenario(intimidatingStrike.run), finish: intimidatingStrike.finish, player: true, timeoutMs: DIALOG_MS },
  // окно «Магии крови» у игрока-заклинателя: ГМ шлёт сюда runPlayerBuiltin (blood-magic.mjs onMessage), выбор возвращается ГМу
  "blood-magic-pick": { run: bloodMagic.pick, player: true, timeoutMs: DIALOG_MS },
  // тот же обработчик, что и в хуке, но по правилу на заклинании (scope.message — карточка каста)
  "blood-magic-aberrant": { run: (scope) => scope.message && bloodMagic.onMessage(scope.message), timeoutMs: DIALOG_MS },
  // окно доли добычи (союзник) у игрока-владельца: ГМ шлёт сюда runPlayerBuiltin через askOwner (lib.mjs)
  "share-pick": { run: preyShare.pick, player: true, timeoutMs: DIALOG_MS },
  "gear-shield": { run: gear.pickShield, player: true, timeoutMs: DIALOG_MS },
  "form-token-pick": { run: formToken.pick, player: true, timeoutMs: DIALOG_MS },
  "onyx-pick": { run: onyxDog.pick, player: true, timeoutMs: DIALOG_MS }
};

// Обработчики по сообщениям чата без правила: кровь — тег заклинания, статуэтка — карточка предмета (kind "card" конвейер не исполняет).
const MESSAGE_HOOKS = [["blood-magic", bloodMagic.onMessage], ["onyx-dog", onyxDog.onMessage], ["one-shot-one-kill", oneShot.onMessage], ["surprise-attack", surprise.onMessage], ["spellshape", spellshape.onMessage], ["tentacular-limbs", tentacles.onMessage], ["strike-effects", strikeEffects.onMessage], ["hunt-prey", huntPrey.onMessage], ["oscillating-wave", oscillatingWave.onMessage], ["shield-ward", shieldWard.onMessage], ["damage-link", damageLink.onMessage], ["spirit-link", spiritLink.onMessage], ["apparition-sense", apparitionSense.onMessage], ["prey-share", preyShare.onMessage], ["smite", smite.onMessage], ["rage", rage.onMessage], ["kinetic-aura", kineticAura.onMessage], ["turn-flight", turnFlight.onMessage]];

// независимо: обработчик с окном (Магия крови ждёт ответа) не должен задерживать остальные; записи в актёра — через queue
// Цена сотворения тратится и при удержании контрзаклинания (и при срыве): метамагия расходуется сотворением (spend идемпотентен по id карточки — выпуск повторит его без вреда)
const PRICE_HOOKS = new Set(["spellshape"]);
export function dispatchBuiltin(message, hooks = MESSAGE_HOOKS) {
  const counter = isCounterHold(message);
  if (!isActiveGM() || modeOf("macro") === "off" || (isHeld(message) && !counter)) return false;   // удержанная атака (hold.mjs): replay вернётся сюда после выпуска
  for (const [id, fn] of hooks) if (!counter || PRICE_HOOKS.has(id)) Promise.resolve().then(() => fn(message)).catch((e) => console.error(`${MOD} | builtin ${id}`, e));
  return true;
}

export function initBuiltinHooks() {
  if (!globalThis.Hooks) return;   // node-тесты
  // число действий переменного заклинания спрашивает автор сообщения (игрок у себя, ГМ у себя), не ГМ-исполнитель
  Hooks.on("preCreateChatMessage", (message) => { if (modeOf("actions") !== "off") variableCast.snapTargets(message); if (modeOf("macro") !== "off") huntPrey.snapTargets(message); });
  Hooks.on("createChatMessage", (message) => {
    if (modeOf("actions") === "off") return;
    variableCast.onMessage(message).catch((e) => console.error(`${MOD} | builtin variable-cast`, e));
  });
  Hooks.on("renderChatMessageHTML", variableCast.bind);
  Hooks.on("pf2e-automato.actionsMode", (mode) => { variableCast.onActionsMode(mode).catch((e) => console.error(`${MOD} | builtin variable-cast mode`, e)); });
  Hooks.on("preUpdateChatMessage", (message, changes) => { variableCast.onPreUpdate(message, changes); });
  Hooks.on("updateChatMessage", variableCast.onUpdate);
  Hooks.on("deleteChatMessage", (message) => variableCast.closeWindow(message.id));
  Hooks.on("updateChatMessage", (message, changes) => {   // выпуск удержанного контрзаклинанием сотворения: автор доброшет отложенные снаряды
    if (modeOf("actions") !== "off") variableCast.released(message, changes).catch((e) => console.error(`${MOD} | builtin variable-cast release`, e));
  });
  Hooks.on("createChatMessage", (message) => { dispatchBuiltin(message); });
  replayers.add((message) => { dispatchBuiltin(message); });
  // подсказка Реактивного удара — под mode.reaction, не mode.macro; удержанное вернётся сюда после выпуска
  const strikeHint = (message) => { if (isActiveGM() && modeOf("reaction") !== "off" && !isHeld(message)) reactiveStrike.onMessage(message).catch((e) => console.error(`${MOD} | builtin reactive-strike`, e)); };
  Hooks.on("createChatMessage", strikeHint);
  replayers.add(strikeHint);
  Hooks.on("createChatMessage", (message) => {   // свой хук: не зависит от mode.macro (mode.shieldBlock проверяет onMessage)
    if (isActiveGM()) shieldBlock.onMessage(message).catch((e) => console.error(`${MOD} | builtin shield-block`, e));
  });
  Hooks.on("createChatMessage", (message) => {   // свой хук под mode.damage, не mode.macro (onMessage проверяет сам)
    if (isActiveGM()) basicDamage.onMessage(message).catch((e) => console.error(`${MOD} | builtin basic-damage`, e));
  });
  Hooks.on("updateChatMessage", (message) => basicDamage.onCardUpdate(message));
  Hooks.on("updateChatMessage", (message, changes) => { basicDamage.onUpdate(message, changes).catch((e) => console.error(`${MOD} | builtin basic-damage revert`, e)); });
  Hooks.on("renderChatMessageHTML", basicDamage.bind);
  Hooks.on("updateWorldTime", (t) => { if (isActiveGM()) onyxDog.expire(t).catch((e) => console.error(`${MOD} | onyx expire`, e)); });
  Hooks.on("deleteCombat", (combat) => {
    if (!isActiveGM() || modeOf("macro") === "off") return;
    oneShot.onCombatEnd(combat).catch((e) => console.error(`${MOD} | builtin one-shot-one-kill end`, e));
    surprise.onCombatEnd(combat).catch((e) => console.error(`${MOD} | builtin surprise-attack end`, e));
    rage.onCombatEnd(combat).catch((e) => console.error(`${MOD} | builtin rage end`, e));
    sweep();
  });
  Hooks.on("deleteCombatant", () => { if (isActiveGM() && modeOf("macro") !== "off") sweep(); });
  Hooks.on("updateCombat", (combat, changed) => {
    if (!isActiveGM() || modeOf("macro") === "off") return;
    surprise.onTurn(combat, changed).catch((e) => console.error(`${MOD} | builtin surprise-attack turn`, e));
  });
  const sweep = () => Promise.all([sweepEffects(oneShot.SLUG), sweepEffects(surprise.SLUG)]).catch((e) => console.error(`${MOD} | builtin sweep`, e));
  // метамагия отслеживает mode.macro сама: off возвращает переключатели черт, иначе снимает (spellshape.mjs); ГМу — исполнитель один
  const shapeSync = (fn) => async (...a) => { await whenSettled(); if (isActiveGM()) fn(...a).catch((e) => console.error(`${MOD} | builtin spellshape sync`, e)); };
  const off = () => modeOf("macro") === "off";
  Hooks.on("createChatMessage", (m) => { if (!off()) spellshape.warnNoGM(m); });
  Hooks.once("ready", shapeSync(() => spellshape.syncAll(off())));
  Hooks.on("pf2e-automato.macroMode", shapeSync(() => spellshape.syncAll(off())));
  Hooks.on("createItem", shapeSync((i) => spellshape.syncItem(i, off())));
  Hooks.on("createActor", shapeSync(async (a) => { if (!a.pack) await spellshape.syncActor(a, off()); }));
  Hooks.on("updateItem", shapeSync((i) => spellshape.syncItem(i, off())));
  const migrate = (fn) => async (...a) => { await whenSettled(); if (isActiveGM() && modeOf("macro") !== "off") fn(...a).catch((e) => console.error(`${MOD} | builtin migrate`, e)); };
  Hooks.once("ready", migrate(async () => { await oneShot.migrateAll(); await sweep(); }));
  Hooks.on("createItem", migrate(async (i) => { await oneShot.migrateItem(i); }));
  Hooks.on("createActor", migrate(async (a) => { if (!a.pack) await oneShot.migrateActor(a); }));
  Hooks.on("updateItem", migrate(async (i) => { await oneShot.migrateItem(i); }));
  Hooks.on("renderChatMessageHTML", onyxDog.bindDismiss);
  Hooks.on("renderChatMessageHTML", shieldBlock.trackApplyClicks);
  Hooks.on("createChatMessage", shieldBlock.onDamageTaken);
  Hooks.once("ready", guard.install);   // Древо-защитник: подписчик раньше shield-block (там Блок и связь жизни), после damaged (first)
  Hooks.once("ready", shieldBlock.wrapApplyDamage);
  Hooks.once("ready", damaged.wrapApplyDamage);   // удержание урона до решения о реакции; первый в цепочке подписчиков
  failed.init();   // переброс после провала: удержание проверки (hold.mjs, причина reroll), подсказка, срок
  Hooks.on("updateCombat", (combat, changes) => { damaged.onCombat(combat, changes).catch((e) => console.error(`${MOD} | builtin damaged combat`, e)); });
  Hooks.on("updateChatMessage", (message, changes) => { damaged.onUpdate(message, changes).catch((e) => console.error(`${MOD} | builtin damaged revert`, e)); });
  Hooks.on("preCreateChatMessage", impulseGate.preCreate);   // лимиты использования (таблица LIMITS): импульс без ауры, переполнение, наговор, реакция — карточки нет
  Hooks.on("preCreateChatMessage", turnFlight.preCreate);   // полёт на перемещение: строка про падение в карточке использования
  Hooks.on("deleteChatMessage", (m) => { impulseGate.onDelete(m).catch((e) => console.warn(`${MOD} | use-limits delete`, e)); });
  Hooks.once("ready", impulseGate.install);   // то же до списания слота/фокуса при сотворении с листа
  Hooks.once("ready", whatif.install);   // отметки задетых при размещении области и прицеливание до траты ячейки
  Hooks.once("ready", whatifHover.install);   // шансы над врагами в таргете при наведении на заклинание или Удар (лист, Token Action HUD)
  Hooks.once("ready", tahInert.init);   // Token Action HUD: «пустые» действия (Стихийный взрыв как действие) неактивны
  Hooks.once("init", () => { neutralize.init(); computed.init(); });   // до подготовки актёров: переключатели вычисляемых опций гасятся, опции подставляются в урон (CLAUDE.md §1.5)
  dualWield.init();   // «по одному в каждой руке»: пункт меню, значок, кость two-hand не растёт
  craftBonus.init();   // Ремесло: бонус Татуировщика к созданию татуировок (pf2e правила не даёт)
  restRecovery.init();   // отдых на ночь: «снижайте на 2 вместо 1» (Сонное чадо, Быстрое восстановление)
  npcInvest.init();   // кнопка «Вложено» на листе NPC: pf2e рисует её только персонажу, без вложения правила предмета не работают
  animations.init();   // Атака исподтишка и камни вечных (Sequencer + JB2A) при переводе: распознавание не по английскому тексту; jb2a-macros уступаем
  Hooks.once("ready", meleeReach.install);   // Удар вблизи по цели вне досягаемости — броска нет, как у pf2e с дальним оружием
  Hooks.once("ready", maneuverGate.install);   // требования Захвата/Подсечки/Толчка/…: рука, размер, досягаемость — броска нет
  // нехватка воздуха и конец ярости: хуки pf2e / документов, исполняет только активный ведущий
  const gmMacro = (id, fn) => (...a) => { if (isActiveGM() && modeOf("macro") !== "off") Promise.resolve().then(() => fn(...a)).catch((e) => console.error(`${MOD} | builtin ${id}`, e)); };
  Hooks.on("pf2e.endTurn", gmMacro("suffocation turn", suffocation.onEndTurn));
  Hooks.on("pf2e.startTurn", gmMacro("spirit-link turn", spiritLink.onStartTurn));   // перенос ПЗ в начале хода заклинателя (исполняет лидер ГМа)
  Hooks.on("updateWorldTime", (now, dt) => { if (isActiveGM() && modeOf("healTime") !== "off") aeonHeal.onTime(now, dt).catch((e) => console.error(`${MOD} | builtin aeon-heal`, e)); });   // камень вечных: 1 ПЗ в минуту
  Hooks.on("renderChatMessageHTML", maneuver.bind);   // кнопки манёвров атакой заклинания
  Hooks.on("deleteItem", gmMacro("suffocation", suffocation.onDelete));
  Hooks.on("deleteItem", (item, options, ...rest) => { if (!options?.[MOD]?.undo) return gmMacro("rage", rage.onDelete)(item, options, ...rest); });   // откат модулем — ярости не было, иммунитета нет
  Hooks.on("createItem", gmMacro("prey-share hunt", preyShare.onCreate));
  Hooks.on("createItem", gmMacro("rage unconscious", rage.onCreate));
  Hooks.on("createItem", gmMacro("kinetic-aura unconscious", kineticAura.onCreate));
  Hooks.on("preCreateItem", (item) => (modeOf("macro") === "off" || rage.preCreate(item) ? undefined : false));   // у создающего клиента: второй эффект ярости не создаётся
  Hooks.on("renderChatMessageHTML", rage.bind);
  gear.init();   // выдача и уборка временного снаряжения (уборка не зависит от режима макросов)
  Hooks.on("renderChatMessageHTML", strikeEffects.bind);
  Hooks.on("moveToken", (doc, movement) => {
    if (!isActiveGM()) return;
    if (modeOf("reaction") !== "off") reactiveStrike.onMove(doc, movement).catch((e) => console.error(`${MOD} | builtin reactive-strike move`, e));
    if (modeOf("macro") !== "off") turnFlight.onMove(doc, movement).catch((e) => console.error(`${MOD} | builtin turn-flight move`, e));
  });
}

export { onyxDog, bloodMagic };
