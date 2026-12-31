// «А что, если?»: шансы над врагами в таргете, пока курсор на заклинании или Ударе — на листе pf2e и в Token Action HUD.
import { L, MOD } from "./util.mjs";
import * as checkHook from "./builtin/check-hook.mjs";
import { farFor } from "./builtin/melee-reach.mjs";
import { farFrom, itemRange } from "./range.mjs";
import { canAim, chance, layer, markOf, modeFor, onUseOf, prober } from "./whatif.mjs";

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

/** Заклинание или Удар под курсором; null — не они или актёр чужой. */
export function sourceOf(el) {
  const button = el?.closest?.("#token-action-hud button[data-action-id]");
  if (button) {   // value TAH: strike|<предмет>><slug>><0..2|damage|critical>><usage>, spell|<запись>><круг или cantrips>><заклинание>
    const [kind, raw = ""] = String(button.value).split("|"), actor = game.tokenActionHud?.hudManager?.actor;
    if (!actor?.isOwner || (kind !== "strike" && kind !== "spell")) return null;
    const [a, b, c, usage] = decodeURIComponent(raw).split(">");
    if (kind === "spell") return spellRef(actor, a, c, Number(b));
    if (!/^\d$/.test(c)) return null;
    return strikeRef(actor, `${a}|${b}|${usage}`, Number(c), (all) => {
      const main = all.find((s) => s.type === "strike" && s.item.id === a && s.slug === b), is = USAGE[usage];
      return main?.altUsages?.length && is && !main.item[is] ? main.altUsages.find((s) => s.item[is]) : main;   // выбор как у TAH
    });
  }
  const row = el?.closest?.("[data-strike][data-action-index], li[data-item-id][data-entry-id][data-cast-rank]");
  const actor = row && ui.windows[row.closest(".app[data-appid]")?.dataset.appid]?.actor;
  if (!actor?.isOwner) return null;
  const { entryId, itemId, castRank, actionIndex } = row.dataset;
  if (entryId) return spellRef(actor, entryId, itemId, Number(castRank));
  if (el.closest("[data-action=strike-damage], [data-action=strike-critical]")) return null;
  const { altUsage: alt, variantIndex = 0 } = el.closest("[data-action=strike-attack]")?.dataset ?? {};   // строка мимо кнопок — первая атака
  const { item, slug } = actor.system.actions?.[actionIndex] ?? {};
  return strikeRef(actor, `${actionIndex}|${item?.id}|${slug}|${alt}`, Number(variantIndex), (all) => (alt === undefined ? all[actionIndex] : all[actionIndex]?.altUsages?.at(Number(alt))));
}

let casterOptions = () => [];   // use.mjs тянет весь конвейер — подгружается при установке

/** Токен атакующего — тот же, что возьмёт pf2e (RollContext). */
const sourceToken = (actor) => { const all = actor.getActiveTokens(true, true); return all.find((t) => t.object?.controlled) ?? all[0]; };

function farOf(ref, src, doc, spell) {
  if (!src?.object) return null;
  const strike = ref.strike?.();
  if (strike?.item.isRanged) return farFrom(src.object.distanceTo(doc.object), strike.item.range?.max ?? 10);   // порог pf2e; за ним Удара нет на любой сетке
  if (strike) return farFor(ref.actor, strike.item, src.object, doc.object);
  if (!spell || spell.system.area || !canvas.grid?.isSquare) return null;   // у области дальность — до её точки, а не до цели
  const max = itemRange(spell, casterOptions(ref.actor));
  return farFrom(src.object.distanceTo(doc.object, { reach: max }), max);
}

/** Цели: враги, которых этот пользователь видит. */
const foes = (ref) => [...game.user.targets].map((t) => t.document)
  .filter((d) => d.actor && d.object && (!ref.spell || d.actor.isOfType("creature", "hazard")) && markOf(d, game.user.isGM, ref.actor) === "hit");   // по другим целям pf2e посчитал бы атаку заклинанием от первой подходящей

async function rollerOf(ref) {
  const spell = ref.spell?.(), src = sourceToken(ref.actor);
  if (spell && !spell.isAttack) return prober({ item: spell, onUse: onUseOf(spell), origin: spell.uuid, caster: { token: src?.uuid, actor: ref.actor.uuid } });
  return async (doc) => {
    const mode = modeFor(doc.actor), strike = ref.strike?.();
    if (mode === "mark" || !(spell ?? strike)) return null;
    if (strike?.item.isRanged && farOf(ref, src, doc)) return null;   // pf2e отказал бы с предупреждением
    // createMessage: false обязателен: pf2e-vision иначе бросит чистую проверку
    const found = await chance((mark) => (spell
      ? spell.rollAttack(null, 1, { target: doc.actor, extraRollOptions: [mark], skipDialog: true, createMessage: false })
      : strike.variants[ref.n].roll({ target: doc.object, options: [mark], consumeAmmo: false, createMessage: false })), mode);
    return found && { ...found, attack: true, penalty: strike?.variants[ref.n].penalty ?? 0 };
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
  if (ref.spell ? !spell || spell.system.ritual || (!spell.isAttack && canAim(ref.actor, spell)) : !ref.strike()) return;   // у прицеливания шансы покажет выбор места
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
  ({ casterOptions } = await import("./use.mjs"));
}
