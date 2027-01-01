// «А что, если?»: шансы над врагами в таргете, пока курсор на заклинании или Ударе — на листе pf2e и в Token Action HUD.
import { L, MOD } from "./util.mjs";
import * as checkHook from "./builtin/check-hook.mjs";
import { farFor } from "./builtin/melee-reach.mjs";
import { farFrom, itemRange } from "./range.mjs";
import { actionRef, blastRef, loadMacros, macroRef, noteWorkbench, textRef, workbenchRef } from "./whatif-checks.mjs";
import { canAim, chance, flatOf, inItem, layer, levelOf, markOf, modeFor, onUseOf, prober, unseenBy } from "./whatif.mjs";
import { CARD_STEPS } from "./turn-model.mjs";
import { EXTERNAL } from "./compat.mjs";

const DELAY = 150, WATCH = 250;   // мс: курсор задержался; сверка с тем, что под курсором сейчас
const USAGE = { melee: "isMelee", ranged: "isRanged", thrown: "isThrown" };

/* Источник: key — та же ли это кнопка после перерисовки листа; сам Удар или заклинание берётся заново: подготовка актёра их пересоздаёт. */
const strikeRef = (actor, id, n, find) => ({
  actor, n, key: `${actor.uuid}|strike|${id}|${n}`,
  strike() { const a = find(actor.system.actions ?? []); return a?.type === "strike" && a.ready && a.variants?.[n] ? a : null; }   // area-fire и auto-fire бросок создал бы карточку
});
/** Проверка есть только у вариантов (Касание пустоты: ранит или лечит) — берём такой вариант. Спасброски у вариантов разные (Жгучий рой) — не угадываем. */
function withCheck(spell, castRank) {
  const base = spell.loadVariant?.({ castRank }) ?? spell;
  if (base.system.defense?.save || base.isAttack || !spell.overlays?.size) return base;
  const saves = [...spell.overlays.keys()].map((id) => spell.loadVariant({ castRank, overlayIds: [id] })).filter((v) => v?.system.defense?.save && !v.system.area);
  return new Set(saves.map((v) => v.system.defense.save.statistic)).size === 1 ? saves[0] : base;
}
const spellRef = (actor, entry, id, castRank) => ({
  actor, key: `${actor.uuid}|spell|${entry}|${id}|${castRank}`,
  spell() { const s = actor.spellcasting?.collections?.get(entry)?.get(id); return s ? withCheck(s, castRank || s.rank) : null; }
});

const ATTACK_BUTTON = "button[data-action^='strike-attack'], button[data-action='strike'], button[data-action^='spell-attack']";

/** Кнопка атаки на карточке чата (лог, окно, всплывающая) или шаг атаки заклинанием во вкладке «Ход»; кнопки урона сюда не входят. */
function cardSource(el) {
  const step = el?.closest?.(`button[data-turn='step'][data-arg^='${CARD_STEPS.indexOf(EXTERNAL.selectors.spellAttack)}:']`);
  const button = step ?? el?.closest?.(ATTACK_BUTTON);
  const id = step ? step.dataset.id.split(":")[0] : button?.closest("[data-message-id]")?.dataset.messageId;
  const message = id && game.messages.get(id);
  if (!message) return null;
  const action = step ? "spell-attack" : button.dataset.action;
  // номер атаки в серии: шаг вкладки «i:n», кнопки strike-attack, strike-attack2, spell-attack-3, у свёрнутой карточки — data-variant-index
  const n = step ? Number(step.dataset.arg.split(":")[1]) : action === "strike" ? Number(button.dataset.variantIndex) : (Number(action.match(/\d$/)?.[0]) || 1) - 1;
  if (action === "strike") {
    const { itemUuid, attackSlug } = button.closest("[data-attack-slug]")?.dataset ?? {}, actor = itemUuid && fromUuidSync(itemUuid)?.actor;
    return actor?.isOwner ? strikeRef(actor, `card|${id}|${attackSlug}`, n, (all) => all.find((s) => s.slug === attackSlug && s.item.uuid === itemUuid)) : null;
  }
  const actor = message.actor;
  if (!actor?.isOwner) return null;
  if (action.startsWith("strike")) return strikeRef(actor, `card|${id}`, n, () => message._attack);   // тот же Удар, что бросит кнопка pf2e
  return {
    actor, n, key: `${actor.uuid}|card|${id}|${n}`,
    penalty: n ? Number(button.textContent.replace("−", "-").match(/-\d+/)?.[0] ?? -5 * n) : 0,   // подпись кнопки pf2e уже с учётом agile
    spell() { const i = message.item; return i?.type === "consumable" ? i.embeddedSpell : i?.type === "spell" ? i : null; }
  };
}

/** Действие или черта на листе: действие pf2e по slug, иначе проверка из описания. */
const ownRef = (actor, item) => actionRef(actor, item.slug) ?? textRef(actor, item);

/** Свиток, жезл, самоцвет — кнопка указывает на предмет; без записи-сотворителя (Trick Magic Item) шансов не узнать. */
const itemRef = (actor, id) => (actor.items?.get(id)?.system?.spell && (game.user.isGM || actor.items.get(id).isIdentified !== false) ? {   // неопознанный предмет своим заклинанием не выдаём (как badge.mjs)
  actor, key: `${actor.uuid}|item|${id}`,
  spell() { const held = inItem(actor, actor.items.get(id)); return held?.entry ? withCheck(held.spell, held.spell.rank) : null; }
} : null);

/** Заклинание, предмет с заклинанием или Удар под курсором; null — не они или актёр чужой. */
export function sourceOf(el) {
  const button = el?.closest?.("#token-action-hud button[data-action-id]");
  if (button) {   // value TAH: strike|<предмет>><slug>><0..2|damage|critical>><usage>, spell|<запись>><круг или cantrips>><заклинание>
    const [kind, raw = ""] = String(button.value).split("|"), actor = game.tokenActionHud?.hudManager?.actor;
    if (!actor?.isOwner) return null;
    if (kind === "item") return itemRef(actor, decodeURIComponent(raw));
    if (kind === "action" || kind === "feat") { const owned = actor.items?.get(decodeURIComponent(raw)); return owned ? ownRef(actor, owned) : null; }
    if (kind === "compendiumMacro") return raw === "pf2e.action-macros" ? macroRef(actor, String(button.value).split("|")[2]) : null;
    if (kind !== "strike" && kind !== "spell" && kind !== "elementalBlast") return null;
    const [a, b, c, usage] = decodeURIComponent(raw).split(">");
    if (kind === "elementalBlast") return /^\d$/.test(c) && (usage === "melee" || usage === "ranged") ? blastRef(actor, b, null, usage === "melee", Number(c)) : null;   // <предмет>><стихия>><0..2|damage|critical>><melee|ranged>
    if (kind === "spell") return spellRef(actor, a, c, Number(b));
    if (!/^\d$/.test(c)) return null;
    return strikeRef(actor, `${a}|${b}|${usage}`, Number(c), (all) => {
      const main = all.find((s) => s.type === "strike" && s.item.id === a && s.slug === b), is = USAGE[usage];
      return main?.altUsages?.length && is && !main.item[is] ? main.altUsages.find((s) => s.item[is]) : main;   // выбор как у TAH
    });
  }
  const wb = el?.closest?.(`#${EXTERNAL.workbenchActions} button[data-action]`);
  if (wb) return workbenchRef(wb);
  const card = cardSource(el);
  if (card) return card;
  const row = el?.closest?.("[data-strike][data-action-index], li[data-item-id][data-entry-id][data-cast-rank], li[data-element][data-damage-type], li[data-item-id]");
  const actor = row && ui.windows[row.closest(".app[data-appid]")?.dataset.appid]?.actor;
  if (!actor?.isOwner) return null;
  const { entryId, itemId, castRank, actionIndex, element, damageType } = row.dataset;
  if (element) {   // взрыв: только сами кнопки атаки — строка не говорит, ближний он или дальний
    const b = el.closest("[data-action=roll-attack]")?.dataset;
    return b ? blastRef(actor, element, damageType, b.melee === "true", Number(b.mapIncreases ?? 0)) : null;
  }
  if (entryId) return castRank === undefined ? null : spellRef(actor, entryId, itemId, Number(castRank));
  if (actionIndex === undefined) {   // строка предмета: действие или черта (узнаётся по slug), свиток или жезл
    const owned = actor.items?.get(itemId);
    return owned?.type === "action" || owned?.type === "feat" ? ownRef(actor, owned) : itemRef(actor, itemId);
  }
  if (el.closest("[data-action=strike-damage], [data-action=strike-critical]")) return null;
  const { altUsage: alt, variantIndex = 0 } = el.closest("[data-action=strike-attack]")?.dataset ?? {};   // строка мимо кнопок — первая атака
  const { item, slug } = actor.system.actions?.[actionIndex] ?? {};
  return strikeRef(actor, `${actionIndex}|${item?.id}|${slug}|${alt}`, Number(variantIndex), (all) => (alt === undefined ? all[actionIndex] : all[actionIndex]?.altUsages?.at(Number(alt))));
}

let casterOptions = () => [], maneuversOf = () => [];   // use.mjs и maneuver.mjs тянут весь конвейер — подгружаются при установке

/** Токен атакующего — тот же, что возьмёт pf2e (RollContext). */
const sourceToken = (actor) => { const all = actor.getActiveTokens(true, true); return all.find((t) => t.object?.controlled) ?? all[0]; };

function farOf(ref, src, doc, spell) {
  if (ref.own) return ref.own.far(doc);
  if (!src?.object) return null;
  const strike = ref.strike?.();
  if (strike?.item.isRanged) return farFrom(src.object.distanceTo(doc.object), strike.item.range?.max ?? 10);   // порог pf2e; за ним Удара нет на любой сетке
  if (strike) return farFor(ref.actor, strike.item, src.object, doc.object);
  if (!spell || spell.system.area || !canvas.grid?.isSquare) return null;   // у области дальность — до её точки, а не до цели
  const max = itemRange(spell, casterOptions(ref.actor));
  return farFrom(src.object.distanceTo(doc.object, { reach: max }), max);
}

/** Игроку не показываем и того, кого не обнаруживает его персонаж по pf2e-vision (состояния уже отсёк markOf). */
const unseen = (d, actor) => !game.user.isGM && !d.isOwner && !d.actor.hasPlayerOwner && levelOf(actor, sourceToken(actor), d) === "undetected";

/** Цели: враги, которых этот пользователь видит. */
const foes = (ref) => [...game.user.targets].map((t) => t.document)
  .filter((d) => d.actor && d.object && (!ref.spell || d.actor.isOfType("creature", "hazard")) && (!ref.own || d.actor.isOfType(...ref.own.targets)) && markOf(d, game.user.isGM, ref.actor) === "hit" && !unseen(d, ref.actor));   // по другим целям pf2e посчитал бы атаку заклинанием от первой подходящей

async function rollerOf(ref) {
  const spell = ref.spell?.(), src = sourceToken(ref.actor);
  // чистая проверка — у всего нацеленного; области её не бросают
  const flat = (found, doc) => found && !spell?.system.area ? { ...found, flat: flatOf(ref.actor, src, doc, !spell || spell.isAttack) } : found;
  if (ref.own) return async (doc) => { const mode = modeFor(doc.actor), found = mode === "mark" ? null : await ref.own.odds(doc, mode); return ref.own.aimed ? flat(found, doc) : found; };
  if (spell && !spell.isAttack) {
    const save = await prober({ item: spell, onUse: onUseOf(spell), origin: spell.uuid, caster: { token: src?.uuid, actor: ref.actor.uuid } });
    return save && (async (doc) => flat(await save(doc), doc));
  }
  const maneuvers = spell ? maneuversOf(spell) : [];   // манёвр атакой заклинания: бросает действие против защиты, а не атака по КБ
  if (maneuvers.length) {
    const own = maneuvers.length === 1 ? actionRef(ref.actor, maneuvers[0])?.own : null;   // из нескольких выбирают на карточке, СЛ у них разные
    return async (doc) => (own && modeFor(doc.actor) !== "mark" ? flat(await own.spell(doc, modeFor(doc.actor)), doc) : null);
  }
  return async (doc) => {
    const mode = modeFor(doc.actor), strike = ref.strike?.();
    if (mode === "mark" || !(spell ?? strike)) return null;
    if (strike?.item.isRanged && farOf(ref, src, doc)) return null;   // pf2e отказал бы с предупреждением
    // createMessage: false обязателен: pf2e-vision иначе бросит чистую проверку
    const found = await chance((mark) => (spell
      ? spell.rollAttack(null, (ref.n ?? 0) + 1, { target: doc.actor, extraRollOptions: [mark], skipDialog: true, createMessage: false })
      : strike.variants[ref.n].roll({ target: doc.object, options: [mark], consumeAmmo: false, createMessage: false })), mode, unseenBy(src, doc));
    return found && flat({ ...found, attack: true, penalty: strike?.variants[ref.n].penalty ?? ref.penalty ?? 0 }, doc);
  };
}

/* ---------- курсор ---------- */

let now = null, muted = null, at = null;   // источник под курсором; ключ нажатой кнопки — молчим, пока курсор не уйдёт; место курсора

function leave() {
  if (!now) return;
  clearTimeout(now.timer);
  clearInterval(now.watch);
  if (now.hook != null) Hooks.off("targetToken", now.hook);
  now.plates?.end();
  now = null;
}

function start(ref, mine) {
  if (!canvas?.ready || canvas.regions?._placementContext) return;
  const spell = ref.spell?.();
  if (ref.own ? !ref.own.ready() : ref.spell ? !spell || spell.system.ritual || (!spell.isAttack && canAim(ref.actor, spell)) : !ref.strike()) return;   // у прицеливания шансы покажет выбор места
  mine.plates = layer({
    actor: ref.actor,
    marks: () => {
      const src = sourceToken(ref.actor), spell = ref.spell?.();   // один раз на перерисовку: вариант pf2e собирает новый предмет
      return foes(ref).map((t) => { const far = farOf(ref, src, t, spell); return { t, label: far && L("whatif.far", far), red: true }; });
    },
    roller: () => rollerOf(ref)
  });
  mine.hook = Hooks.on("targetToken", (user) => { if (user === game.user) mine.plates.later(); });
  mine.plates.draw();
  // узел могли убрать или заменить без события мыши: закрылся лист, перерисовался TAH
  mine.watch = setInterval(() => enter(canvas.regions?._placementContext ? null : find(document.elementFromPoint(at.x, at.y))), WATCH);
}

const find = (el) => { try { return sourceOf(el); } catch (e) { console.warn(`${MOD} | whatif hover`, e); return null; } };

function enter(ref) {
  if (ref?.key !== muted) muted = null;
  if (ref?.key === now?.key) return;
  leave();
  if (!ref || muted) return;
  const mine = now = { key: ref.key };
  mine.timer = setTimeout(() => { try { start(ref, mine); } catch (e) { console.warn(`${MOD} | whatif hover`, e); } }, DELAY);
}

let installed = false;
/** Идемпотентно; после ready. */
export async function install() {
  if (installed) return;
  installed = true;
  checkHook.install();
  document.addEventListener("pointerover", (ev) => { at = { x: ev.clientX, y: ev.clientY }; enter(find(ev.target)); }, true);
  document.addEventListener("pointerdown", () => { muted = now?.key ?? muted; leave(); }, true);
  document.documentElement.addEventListener("pointerleave", () => enter(null));
  Hooks.on("canvasTearDown", leave);
  Hooks.on("renderApplicationV2", noteWorkbench);
  loadMacros();
  ({ casterOptions } = await import("./use.mjs"));
  ({ maneuversOf } = await import("./builtin/maneuver.mjs"));
}
