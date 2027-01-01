// Требования базовых действий (Requirements в описании, CLAUDE.md §1.1): Захват/Подсечка/Толчок/Разоружение — свободная рука и цель не больше чем на размер крупнее;
// Перемещение — рука или удержание цели, размер; Финт — досягаемость ближнего боя; Грязный приём — рука и досягаемость; Деморализация и Остроумная фраза — 30 фт.
// pf2e этого не проверяет (в pf2e.mjs нет проверок руки/размера у действий). Форма — как melee-reach.mjs: подписчик check-hook.mjs (единая обёртка game.pf2e.Check.roll), броска нет, предупреждение, Alt обходит.
// Рука — handsReallyFree: щит занимает руку (текст правил); pf2e handsFree щит намеренно не считает. Предметы с чертой free-hand руку не занимают. Оружие манёвра — готовый Удар с чертой trip/shove/disarm/grapple (TraitDescription*: «даже без свободной руки, досягаемость оружия»).
// Способности со своей проверкой против защиты цели в тексте («Сковать», «Саботаж», «Бросок в портал») — та же таблица: требования выписаны из descEn, в игре описание переведено и на ходу не разбирается. Простую дальность берём из rules/ranges.json (itemRange).
// Ловим только «голое» действие: бросок с context.item другого предмета (Slam Down, Ты следующий) и атака заклинанием пропускаются — у них свои условия.
import { L, MOD } from "../util.mjs";
import { modeOf } from "../settings.mjs";
import { pickSource } from "./melee-reach.mjs";
import * as checkHook from "./check-hook.mjs";
import { cantActBlocked } from "./cant-act.mjs";
import { parseMarker } from "../saves.mjs";
import { itemRange } from "../range.mjs";
import { slugOf } from "../rules.mjs";

const MAN = { hand: true, size: true, reach: true };
/** Действия группы: hand — нужна свободная рука; hold — рука не нужна, если цель уже схвачена; size — не больше +1 размера; reach — досягаемость ближнего боя; range — дальность, фт; adjacent — цель рядом (5 фт); held — цель схвачена или обездвижена; trait — оружие с чертой. */
export const ACTS = {
  grapple: { ...MAN, hold: true, trait: "grapple" }, trip: { ...MAN, trait: "trip" }, shove: { ...MAN, trait: "shove" }, disarm: { ...MAN, trait: "disarm" },
  reposition: { ...MAN, hold: true }, feint: { reach: true, anyStrike: true }, "dirty-trick": { hand: true, reach: true, anyStrike: true }, demoralize: { range: 30 }, "bon-mot": { range: 30 },
  sabotage: { hand: true, reach: true }, tamper: { hand: true, reach: true }, "lassoing-lash": { size: true, reach: true, anyStrike: true }
};
/* Группы с одним требованием. Не вошли: одноимённые способности с разным текстом (vine-lash, wing-buffet, envelop, fling…), «или согласное существо» (drink-blood), реакция на уход из досягаемости (kneecapper);
   рука у blasting-beams — одно из пробуждений её снимает, а выбрано ли оно, не узнать. */
for (const [req, slugs] of [
  [{ reach: true, anyStrike: true }, "stay-down surgical-shock daring-act daring-gambit entombing-grasp shield-rip-and-chew"],
  [{ adjacent: true }, "dance-of-the-tiger catfolk-dance freeze-it log-roll leading-dance swift-elusion opportune-trickster efficient-capture swift-capture instinctual-tinker uncanny-tinker false-foe imperious-retreat"],
  [{ held: true }, "explosive-death-drop explosive-deathdrop hurling-toss bury-beneath-stone portal-throw launch tail-drag encase cage-prey thrashing-chomp retract-tongue chain-up"],
  // дальность, которой нет в rules/ranges.json (там — только когда все тёзки согласны)
  [{ range: 30 }, "do-you-know-who-i-am declare-anathema grudging-compliment convincing-illusion denounce-tyranny blasting-beams primadonna crushing-insult distracting-drone corrupt-speech want-to-try-me"],
  [{ range: 20 }, "riptide-undersea-privateer hurl-net"], [{ range: 120 }, "dramatic-entrance hundred-dimension-grasp"]
]) for (const s of slugs.split(" ")) ACTS[s] = req;
const KEY = { "dirty-trick": "DirtyTrick", "bon-mot": "BonMot" };
const RANK = { tiny: 0, sm: 1, med: 2, lg: 3, huge: 4, grg: 5 };
const MANEUVERS = ["disarm", "grapple", "reposition", "shove", "trip"];

/**
 * Снятия требований пассивами (slug предмета актёра). size — на сколько размеров больше можно цель (сверх одного), hand — рука не нужна.
 * Из descEn (tools/out/items.json). При незнакомом снятии блок лучше пропустить: берём максимум (Titan Wrestler: legendary Athletics — ещё +1; Bullying Staff — master посоха).
 * Не закодированы: Deadweight Mutagen (эффект потребляемого, без slug предмета), Four-Armed Aspect включён без проверки срока эффекта.
 * ponytail: Disarming Stance, Larger Than Life, Four-Armed Aspect, Staff Acrobat — по наличию черты, без проверки стойки/доспеха/посоха; Alt и так обходит, ложный пропуск лучше ложного блока.
 */
export const RELIEF = {
  "titan-wrestler": { size: (a) => (a?.skills?.athletics?.rank >= 4 ? 2 : 1), acts: [...MANEUVERS, "lassoing-lash"] },
  "skybearers-belt": { size: () => 1, acts: ["disarm", "grapple", "shove", "trip"] },
  "bullying-staff": { size: () => 2, acts: ["shove", "trip"] },
  "disarming-stance": { size: () => 1, acts: ["disarm"] },
  "larger-than-life-guardian": { size: () => 1, acts: ["disarm", "grapple", "reposition", "shove", "trip"] },
  "legs-of-stone": { hand: true, acts: ["shove"] },
  "staff-acrobat-dedication": { hand: true, acts: ["shove", "trip"] },
  "powerful-tail": { hand: true, acts: ["trip"] },
  "climbing-tail": { hand: true, acts: ["trip"] },
  "four-armed-aspect": { hand: true, acts: ["disarm", "grapple", "shove", "trip"] },
  "cheaters-always-prosper": { hand: true, acts: ["dirty-trick"] }
};

/** Чистая: сводка снятий для действия по slug'ам предметов актёра -> { size, hand }. */
export function reliefFor(slug, itemSlugs, actor) {
  let size = 0, hand = false;
  for (const s of itemSlugs) {
    const r = RELIEF[s];
    if (!r?.acts.includes(slug)) continue;
    if (r.size) size = Math.max(size, r.size(actor));
    if (r.hand) hand = true;
  }
  return { size, hand };
}

/** Чистая: slug базового действия по опциям броска (`action:<slug>`, ровно один сегмент); не из группы — null. */
export function actionOf(options) {
  for (const o of options ?? []) { const m = /^action:([a-z0-9-]+)$/.exec(o); if (m && ACTS[m[1]]) return m[1]; }
  return null;
}

/** Чистая: бросок не «голый» — предмет другого действия или атака заклинанием. */
export const isOtherItem = (slug, ctx) => (ctx?.item && ctx.item.slug !== slug) || (ctx?.domains ?? []).includes("spell-attack");

/**
 * Чистая: нарушение требований или null. f: { hands, strikes:[{traits, reach}], base, holding, hasTarget, size, tSize, dist, relief:{size,hand} }.
 * Нет числа (нет цели, нет токенов, гексы) — соответствующую проверку пропускаем.
 */
export function violation(slug, f) {
  const a = ACTS[slug];
  if (!a) return null;
  if (a.held && f.hasTarget && !f.holding) return { key: "held" };
  const free = f.hands > 0 || f.relief?.hand || (a.hold && f.holding);
  const weapon = a.trait ? (f.strikes ?? []).find((s) => s.traits?.includes(a.trait)) : null;
  if (a.hand && !free && !weapon) return { key: a.trait ? "noHandTrait" : "noHand", trait: a.trait };
  if (a.size && Number.isFinite(f.size) && Number.isFinite(f.tSize) && f.tSize - f.size > 1 + (f.relief?.size ?? 0)) return { key: "size" };
  if (a.reach && Number.isFinite(f.dist)) {
    const c = [];
    if (!a.hand || free) c.push(f.base);   // голая рука: у Финта руки не требуется
    if (weapon) c.push(weapon.reach);
    if (a.anyStrike) c.push(...(f.strikes ?? []).map((s) => s.reach));
    const rs = c.filter(Number.isFinite), r = Math.max(...rs), d = (x) => f.distFor?.(x) ?? f.dist;   // distFor: диагональная поправка pf2e зависит от досягаемости кандидата
    if (rs.length && rs.every((x) => d(x) > x)) return { key: "reach", d: d(r), r };
  }
  if (a.adjacent) return beyond("adjacent", 5, f);
  return a.range ? beyond("range30", a.range, f) : null;
}

const beyond = (key, r, f) => { const d = f.distFor?.(r) ?? f.dist; return Number.isFinite(d) && d > r ? { key, d, r } : null; };

const SAVES = ["fortitude", "reflex", "will"];
/** Единственная проверка против защиты цели в тексте способности: `@Check[thievery|defense:reflex]` -> параметры | null (нет или их несколько). */
export function textCheck(html) {
  const found = new Map();
  for (const [, raw] of String(html ?? "").matchAll(/@Check\[([^\]]+)\]/g)) {
    const p = Object.fromEntries(raw.split("|").map((s, i) => { const [k, ...v] = s.trim().split(":"); return v.length ? [k, v.join(":").trim()] : [i ? k : "type", i ? true : k]; }));
    const against = p.against ?? p.defense;
    p.type = p.type?.toLowerCase();   // pf2e приводит к slug («Athletics»)
    if (p.type && p.rollerRole !== "target" && !p.type.includes(",") && !SAVES.includes(p.type) && against && !p.dc) found.set(`${p.type}|${against}`, { ...p, against });
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

/** Нарушение требований действия или способности item; у способности с одной проверкой в тексте — и дальность из таблицы (rules/ranges.json). */
function violated(slug, item, f, card = false) {
  const v = violation(slug, f), a = ACTS[slug];
  if (v || card || a?.range || a?.adjacent || !textCheck(item?._source?.system?.description?.value)) return v;
  const r = itemRange(item);
  return r == null ? null : beyond("range30", r, f);
}

const titleOf = (slug, actor, item) => {
  if (item?.name) return item.name;
  const k = `PF2E.Actions.${KEY[slug] ?? slug[0].toUpperCase() + slug.slice(1)}.Title`;
  if (game.i18n.has?.(k)) return game.i18n.localize(k);
  return actor?.items?.find((i) => i.slug === slug)?.name ?? slug.replace(/-/g, " ");
};

/** Чистая: свободные руки — щит занимает руку (pf2e `really`), кроме предметов с чертой free-hand (Nimble Shield Hand, Juggle). У NPC system.hands нет — handsFree, иначе 1. */
export function freeHands(actor) {
  const really = actor?.handsReallyFree;
  if (!Number.isFinite(really)) return actor?.handsFree ?? 1;
  const light = (actor.inventory ?? []).filter((i) => i.system?.traits?.value?.includes("free-hand")).reduce((n, i) => n + (i.handsHeld ?? 0), 0);
  return Math.min(really + light, actor.system?.hands?.max?.value ?? 2);
}

/** Факты с листа и сцены -> violation. Только квадратная сетка и токены текущей сцены (как melee-reach). */
function gather(slug, ctx, item = null) {
  const actor = ctx.actor ?? ctx.origin?.actor;
  if (!actor) return null;
  const t = ctx.target?.token?.object, tActor = ctx.target?.actor ?? t?.actor;
  const strikes = (actor.system?.actions ?? []).filter((s) => s.ready !== false && s.item?.isMelee !== false).map((s) => ({
    traits: s.item?.system?.traits?.value ?? [], /* s.traits — черты действия (attack), черты оружия — у предмета */ reach: actor.getReach?.({ action: "attack", weapon: s.item })
  }));
  const holding = !!tActor?.itemTypes?.condition?.some((c) => ["grabbed", "restrained"].includes(c.slug));
  const grid = globalThis.canvas?.grid?.isSquare;
  const src = grid ? pickSource((ctx.token ?? ctx.origin?.token)?.object, canvas.tokens?.controlled, actor.id) : null;
  const onScene = src && t && src.scene === canvas.scene && t.scene === canvas.scene;
  const base = actor.attributes?.reach?.base;
  return {
    hands: freeHands(actor), strikes, base, holding, hasTarget: !!tActor, relief: reliefFor(slug, actor.items.map((i) => i.slug), actor),
    // блок по размеру/досягаемости — только при сетке; рука проверяется всегда
    size: grid ? RANK[actor.size] : NaN, tSize: grid ? RANK[tActor?.size] : NaN,
    dist: onScene ? src.distanceTo(t, { reach: base }) : NaN, distFor: onScene ? (r) => src.distanceTo(t, { reach: r }) : undefined, name: titleOf(slug, actor, item), target: t?.name ?? tActor?.name
  };
}

/** Что бросают: базовое действие или способность по ссылке из её же текста (pf2e пишет `action:<slug предмета>`) -> [slug, item, с карточки модуля] | null. */
function subjectOf(ctx) {
  const options = [...(ctx?.options ?? [])], slug = actionOf(options), item = ctx?.item;
  if (slug && !isOtherItem(slug, ctx)) return [slug, item];
  if (!["feat", "action"].includes(item?.type)) return null;
  // карточка модуля: проверка автора (не спасбросок цели) — те же требования, что по ссылке; дальность из таблицы уже учтена (вышедшие за неё цели не бросаются)
  if (fromCard(options)) return ctx.type !== "saving-throw" && item.actor && item.actor.uuid === (ctx.actor ?? ctx.origin?.actor)?.uuid ? [slugOf(null, item), item, true] : null;
  return options.includes(`action:${item.slug ?? game.pf2e.system.sluggify(item.name)}`) ? [slugOf(null, item), item] : null;
}

function check(ctx) {
  const [slug, item, card] = subjectOf(ctx) ?? [];
  if ((!slug && !item) || Date.now() < fromText) return null;
  const f = gather(slug, ctx, item);
  const v = f && violated(slug, item, f, card);
  return v && { ...v, name: f.name, target: f.target ?? "", trait: v.trait ? game.i18n.localize(`PF2E.Trait${v.trait[0].toUpperCase()}${v.trait.slice(1)}`) : "" };
}

/** То же без броска и предупреждения (шансы при наведении): src, tgt — TokenDocument; item — способность со своей проверкой в тексте. */
export function violationFor(slug, actor, src, tgt, item = null) {
  if ((!ACTS[slug] && !item) || modeOf("limits") === "off") return null;
  const f = gather(slug, { actor, token: src, target: { token: tgt, actor: tgt?.actor } }, item);
  return f && violated(slug, item, f);
}

/** Любое действие с проверкой (не только из ACTS) недееспособному; спасброски и инициатива — не действия, атаки — melee-reach. */
function incapable(ctx) {
  if (!["skill-check", "perception-check"].includes(ctx?.type) || fromCard(ctx.options)) return false;
  const slug = [...(ctx.options ?? [])].map((o) => /^action:([a-z0-9-]+)$/.exec(o)?.[1]).find(Boolean);
  return !!slug && cantActBlocked(ctx.actor ?? ctx.origin?.actor, slug, (ctx.traits ?? []).map((t) => t?.name ?? t));
}

let skip = 0, fromText = 0;
/** Метка броска, по которому запрет уже решён на карточке (свой сценарий после карточки черты). */
export const DECIDED = "pf2e-automato:decided";
/** Бросок с карточки модуля: кнопка броска проверки (маркер saves) или DECIDED. */
export const fromCard = (options) => { const list = [...(options ?? [])]; return !!parseMarker(list) || list.includes(DECIDED); };
/** Бросок модуля без проверки требований (свои сценарии уже решили, что действие законно). */
export async function unchecked(fn) {
  skip++;
  try { return await fn(); } finally { skip--; }
}

const altHeld = () => !!globalThis.game?.keyboard?.isModifierActive?.("Alt");

/** Клик по `[data-pf2-action]` / `[[/act]]` внутри описания другого предмета — действие из его текста, не «голое»: ближайший бросок не проверяется. */
export function onTextClick(ev) {
  const el = ev.target?.closest?.("[data-pf2-action]");
  if (!el) return;
  const slug = el.dataset.pf2Action, host = el.closest("[data-message-id]"), win = el.closest(".application, .app");
  const app = win && (globalThis.ui?.windows?.[win.dataset.appid] ?? globalThis.foundry?.applications?.instances?.get(win.id));
  const other = host ? globalThis.game?.messages?.get(host.dataset.messageId)?.item : (app?.item ?? app?.document);   // нет чужого предмета (журнал, лист самой Подсечки) — бросок «голый»
  if (other?.slug && other.slug !== slug) fromText = Date.now() + 2000;   // ponytail: окно 2 с, pf2e бросает до диалога; бросок другого актёра в это окно проскочит
}

/** Подписчик check-hook: нарушено требование — предупреждение, броска нет (false). */
export async function gate(_check, context) {
  let v = null;
  if (!skip && !altHeld() && modeOf("limits") !== "off") {
    if (incapable(context)) return false;
    try { v = check(context); } catch (e) { console.warn(`${MOD} | maneuver-gate`, e); }
  }
  if (v) { ui.notifications.warn(L(`builtin.maneuverGate.${v.key}`, { ...v, d: Math.round(v.d ?? 0) })); return false; }
}

/** gate вокруг orig (для тестов и прямого вызова). */
export async function wrap(orig, ...args) { return (await gate(args[0], args[1])) === false ? null : orig(...args); }

let installed = false;
/** Идемпотентно; вызывать после ready (game.pf2e.Check есть). */
export function install() {
  if (installed || !globalThis.game?.pf2e?.Check?.roll) return;
  document.addEventListener("click", onTextClick, true);
  checkHook.subscribe(gate, L("builtin.maneuverGate.name"));   // одна обёртка Check.roll на модуль — check-hook.mjs
  checkHook.install();
  installed = true;
}
