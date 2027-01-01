// Лимиты использования, о которых pf2e знает только из описаний: таблица LIMITS «признак -> требование/лимит», следующий лимит — одна строка.
//   импульс — только при активной кинетической ауре; переполнение — одно за раунд; Проведение стихийной энергии — только без активной ауры;
//   наговор (hex) — один за ход; реакция с листа — одна за раунд (флаг reactionSpent, его же ставят реакции и Блок щитом модуля);
//   частота (system.frequency) исчерпана — pf2e сам её списывает (createUseActionMessage), но на нуле действие не запрещает;
//   перезарядка — встроенный бросок «#Recharge» в описании: модуль бросает N раундов (rc_<id> на авторе) и до их конца не пускает; в бою;
//   flourish — одно действие с этой чертой за раунд; ярость — действие с «концентрацией» (и импульс) без черты rage нельзя, черта rage — только в ярости;
//   частота из текста (rules/use-limits.json, ключ freq) — счётчик на флаге актёра fq_<id>, сброс — отдых; Исцеляющий фамильяр — только в вашем пространстве;
//   Рубящий шквал — две цели только при двух свободных руках;
//   требования к автору (rules/use-limits.json): прошлое действие — успешный Удар (штамп act на сообщениях), держит существо, свободная рука.
// Делаем как досягаемость (melee-reach.mjs): действия нет, предупреждение; Alt при клике обходит (у всех); unchecked() — свои сценарии модуля.
// Точки: (1) SpellcastingEntry#cast до списания слота/фокуса, (2) preCreateChatMessage — карточка использования любого пути (лист, cast.mjs).
// Атаку Стихийным взрывом без ауры pf2e не даёт сам («No kinetic gate», pf2e.mjs:24492).
// Файл по-прежнему зовётся impulse-gate: roundKey импортирует kinetic-aura.mjs (не наш файл).
import { L, MOD, guardActiveGM, useTargetOverride } from "../util.mjs";
import { modeOf } from "../settings.mjs";
import { combatOf, recipients, whisper, paHas } from "./lib.mjs";
import { slugOf, limitEntry, freqEntry, resolveRule } from "../rules.mjs";
import { strikeLinked } from "../strike-link.mjs";
import { canAim, inItem, aim, dropWait } from "../whatif.mjs";
import { actionChoices, castRows, pickRow, setChoice } from "./variable-cast.mjs";
import { targetsCreature } from "./lib.mjs";
export { targetsCreature };
import { usesLeft, withUse, tracksFor, clock } from "../cast.mjs";
import { familiarsOf, familiarToken } from "../familiar.mjs";
import { AURA_SLUG } from "./kinetic-aura.mjs";
import { cantActBlocked } from "./cant-act.mjs";
import { mechOf, rechargeEntry, isUseItem, USE_ITEMS } from "../mech.mjs";
import { critRecharges, isBreath, rollDice, rollData, rechargeLeft, hitOf, lastAct, reqFails, holdsFrom, breaksRage, raging, instinctElements, cellsOverlap, STARTERS, quickTempered } from "./limit-text.mjs";

const traitsOf = (item) => item?.system?.traits?.value ?? [];
export const TORCH_EFFECT = "Compendium.pf2e.feat-effects.Item.61qS86bjxg8HCJBY";
const USE_TYPES = new Set([undefined, "self-effect", "spell-cast"]);
const CAST = "origin:action:slug:cast-a-spell";   // как use.mjs: карточка заклинания «в чат» без сотворения (context.type "spell-cast", pf2e.mjs:53345) — не использование

/** Раунд начатого боя; вне боя — null (ограничения «за раунд» нет). */
export const roundKey = (combat) => (combat?.started ? `${combat.id}:${combat.round}` : null);
/** Ход начатого боя (текущий ход любого участника); вне боя — null. */
export const turnKey = (combat) => (combat?.started ? `${combat.id}:${combat.round}:${combat.turn}` : null);

/**
 * Таблица. applies(c) — лимит касается этого предмета; fails(c) — требование нарушено; mark(c) — [флаг актёра, значение] после законного использования.
 * Порядок важен: первая сработавшая строка — причина (ключ builtin.limit.<reason>). c.kinetic === false — у актёра нет Channel Elements (строки импульса молчат).
 */
/** Начало ярости: действие Rage / Quick-Tempered (не одноимённое классовое умение — его выкладка в чат ярость не начинает); при уступке pf2e-automations не ведём. */
const starts = (c) => STARTERS.has(c.slug) && c.itemType === "action" && !c.paRage;
/** Ключ окна частоты turn/round в текущем бою (иначе null) и число использований в этом окне по флагу fr_<id>. */
const freqKey = (c) => (c.frequency?.per === "turn" ? c.turn : c.frequency?.per === "round" ? c.round : null);
const freqUsed = (c) => { const k = freqKey(c); return k && c.freqRound?.at === k ? c.freqRound.n : 0; };
/** Заклинание сосуда анимиста: фокальное заклинание с чертой animist (или apparition). */
const isVesselSpell = (c) => c.itemType === "spell" && c.traits.includes("focus") && (c.traits.includes("animist") || c.traits.includes("apparition"));
export const LIMITS = [
  { reason: "noAura", applies: (c) => c.kinetic !== false && c.traits.includes("impulse"), fails: (c) => !c.aura, vars: (c) => ({ channel: c.channelName }) },
  { reason: "noHand", applies: (c) => c.kinetic !== false && c.traits.includes("impulse"), fails: (c) => Number.isFinite(c.handsFree) && c.handsFree <= 0 },   // описание черты impulse: «only if you have a hand free»; handsFreeOf учитывает удерживаемые щиты (кроме баклера) и free-hand
  // ярость: pf2e черту rage не принуждает (TraitDescriptionRage — только текст); при уступке pf2e-automations (paRage) ярость не ведём, как rage.mjs
  { reason: "rage", applies: (c) => c.raging && !c.paRage, fails: (c) => breaksRage({ traits: c.traits, slug: c.slug, instinctEls: c.instinctEls, clarity: c.clarity, rageSlugs: c.rageSlugs, repertoire: c.repertoire, sustainTraits: c.sustainTraits }), vars: () => ({ concentrate: traitName("concentrate"), rage: traitName("rage") }) },
  { reason: "clarity", applies: (c) => c.slug === "moment-of-clarity", fails: () => false, mark: (c) => ["clarityUntil", c.turn ?? c.now.time + 6] },   // не блок: метка «концентрация разрешена до конца хода»
  // только персонажи: у NPC ярость бывает без эффекта effect-rage; начало ярости (Rage, Quick Tempered) черту rage может нести — ярости не требует
  { reason: "rageTrait", applies: (c) => c.traits.includes("rage") && c.actorType === "character" && !c.paRage && !STARTERS.has(c.slug), fails: (c) => !c.raging, vars: () => ({ rage: traitName("rage") }) },
  { reason: "overflow", applies: (c) => c.kinetic !== false && c.traits.includes("impulse") && c.traits.includes("overflow"), fails: (c) => !!c.round && c.overflowRound === c.round, mark: (c) => c.round && ["overflowRound", c.round] },
  { reason: "flourish", applies: (c) => c.traits.includes("flourish"), fails: (c) => !!c.round && c.flourishRound === c.round, mark: (c) => c.round && ["flourishRound", c.round], vars: () => ({ trait: traitName("flourish") }) },   // TraitDescriptionFlourish: одно действие с чертой за раунд
  { reason: "auraActive", applies: (c) => c.slug === "channel-elements", fails: (c) => c.auraEffect },   // «Your kinetic gate isn't active»
  // Rage: «Requirements You aren't Fatigued or raging»; Quick-Tempered — «You Rage», те же требования и свои (не нагружен, без тяжёлой брони). Эффект кладёт кнопка pf2e на карточке
  { reason: "raging", applies: (c) => starts(c), fails: (c) => c.raging },
  { reason: "fatigued", applies: (c) => starts(c), fails: (c) => c.fatigued },
  { reason: "quickTempered", applies: (c) => starts(c) && c.slug === "quick-tempered", fails: (c) => !quickTempered(c.qt ?? {}) },   // состояние неизвестно — не блок
  { reason: "torches", applies: (c) => c.slug === "eternal-torch", fails: (c) => c.torches >= c.conMod, vars: (c) => ({ n: c.conMod }) },   // «maximum number of Eternal Torches equal to your Constitution modifier»; единственный предмет с таким лимитом (группы нет)
  { reason: "hex", applies: (c) => c.traits.includes("hex"), fails: (c) => !!c.turn && c.hexTurn === c.turn, mark: (c) => c.turn && ["hexTurn", c.turn] },
  // Заклинания сосуда анимиста (Animist & Apparition Spellcasting): конкретное заклинание сосуда — не чаще раза за раунд (сотворение или Поддержание)
  { reason: "vessel", applies: isVesselSpell, fails: (c) => !!c.round && c.vesselRound === c.round, mark: (c) => c.round && (c.slug || c.itemId) && [`vs_${c.slug || c.itemId}`, c.round] },
  { reason: "inSpace", applies: (c) => c.slug === "restorative-familiar" && c.actorType === "familiar", fails: (c) => c.inSpace === false },   // «It must be in your space»; единственная такая способность (группы нет)
  { reason: "oneHand", applies: (c) => c.slug === "slashing-gust", fails: (c) => Number.isFinite(c.handsFree) && c.handsFree <= 0 },   // Requirements: «You have at least one hand free»
  { reason: "twoHands", applies: (c) => c.slug === "slashing-gust", fails: (c) => c.targetCount > 1 && Number.isFinite(c.handsFree) && c.handsFree < 2 },   // две цели — при двух свободных руках; у NPC system.hands нет — не блок
  // «за ход/раунд» pf2e восстанавливает только в бою (в начале хода): вне боя такого ограничения нет, как у roundKey
  // перезарядка: только в бою, у NPC и персонажей; срок бросает модуль (число на флаге), «ещё N» — раундов до нового использования. mode.limits=off — не бросаем и не ставим
  { reason: "recharge", applies: (c) => (!!c.rc || !!c.rcLock) && c.inCombat && c.limitsOn, fails: (c) => rechargeLeft(c.rcLock, c.combatId, c.roundNum) > 0, vars: (c) => ({ n: rechargeLeft(c.rcLock, c.combatId, c.roundNum), until: c.rcLock.until }), mark: (c) => c.rc?.ids.map((id) => [`rc_${id}`, rcNew(c, id)]) },
  // требования к автору (оверлей use-limits.json): «любое из» клауз; ложный блок хуже пропуска — неизвестное состояние клаузы не блокирует
  { reason: "req", applies: (c) => !!c.req, fails: (c) => reqFails(c.req, c), vars: (c) => ({ need: c.req.any.map((cl) => needText(cl, c.actor)).join(L("builtin.limit.or")) }) },
  // pf2e списывает частоту только через createUseActionMessage (кнопка «Использовать»): законное использование приходит в preCreate уже с 0 (justSpent).
  // При вызове через item.toMessage() (вкладка Черт, TAH, макрос) pf2e frequency.value не уменьшает — для turn/round дополнительно считаем на флаге fr_<id>.
  { reason: "frequency", applies: (c) => !!c.frequency && (c.inCombat || !["turn", "round"].includes(c.frequency.per)), fails: (c) => (c.frequency.value <= 0 && !c.justSpent) || (!!freqKey(c) && Number.isFinite(c.frequency.max) && freqUsed(c) >= c.frequency.max), mark: (c) => { const k = freqKey(c); return k && c.itemId ? [`fr_${c.itemId}`, { at: k, n: freqUsed(c) + 1 }] : null; } },
  // частота только в тексте (system.frequency пуст — pf2e не считает): счётчик модуля на флаге актёра fq_<id>, сброс — отдых; «раз в день» у NPC не блокируем (tracks)
  { reason: "freqText", applies: (c) => !!c.freqText && c.tracks && (c.inCombat || c.freqText.unit !== "rounds"), fails: (c) => usesLeft(c.freqSlot, c.freqText, c.now) === 0, vars: (c) => ({ uses: c.freqText.uses ?? 1, n: c.freqText.value, unit: unitText(c.freqText) }), mark: (c) => [`fq_${c.itemId}`, withUse(c.freqSlot, c.freqText, c.now, rid())] },
  { reason: "reaction", applies: (c) => c.reaction && c.actorType === "character", fails: (c) => c.reactionSpent, mark: (c) => c.round && c.inCombat && ["reactionSpent", c.reactionFlag] }   // NPC: реакций бывает несколько
];

/** Чистая: ключ причины блока или null. */
export function reasonOf(c) {
  return LIMITS.find((l) => l.applies(c) && l.fails(c))?.reason ?? null;
}

/** Чистая: сколько из эффектов — действующие Вечные факелы этого автора. */
export const countTorches = (effects, authorUuid) => effects.filter((e) => e._stats?.compendiumSource === TORCH_EFFECT && !e.isExpired && e.system?.context?.origin?.actor === authorUuid).length;

/** Чистая: по ленте (новые в конце) — свежая карточка Channel Elements этого актёра без последующего переполнения. */
export function channelPending(messages, actorId) {
  for (const m of [...messages].reverse()) {
    if (m.speaker?.actor !== actorId) continue;
    if (m.item?.slug === "channel-elements") return true;
    if (USE_TYPES.has(m.flags?.pf2e?.context?.type) && traitsOf(m.item).includes("overflow")) return false;
  }
  return false;
}

const isReaction = (item) => item?.system?.time?.value === "reaction" || item?.system?.actionType?.value === "reaction";

/** Подпись клаузы требования для предупреждения. */
export function needText(cl, actor) {
  if (cl.k === "holds") return L("builtin.limit.needHolds");
  if (cl.k === "hand") return L("builtin.limit.needHand");
  if (!cl.fx) return L("builtin.limit.needStrike");
  // имя эффекта Удара: предмет актёра с этим slug (перевод уже применён), иначе подпись pf2e (PF2E.AttackEffect*), иначе без имени — сырой slug игроку не показываем
  const label = globalThis.CONFIG?.PF2E?.attackEffects?.[cl.fx];
  const fx = actor?.items?.find((i) => slugOf(null, i) === cl.fx)?.name ?? (label && game.i18n.localize(label));
  return fx ? L("builtin.limit.needStrikeFx", { fx }) : L("builtin.limit.needStrikeSpecial");
}

/** Имя Удара: slug или оригинальное имя (у 11362 из 13060 Ударов NPC slug пуст); кириллица (перевод) — неизвестно. «melee»/«ranged» — тип, не имя. */
const strikeSlug = (item) => { const s = slugOf(null, item); return s && !/[Ѐ-ӿ]/.test(s) ? s : null; };

/** Сцена автора: сцена его токена, не canvas.scene (на неё мог переключиться другой экран). */
const sceneOf = (actor) => actor.token?.parent ?? actor.getActiveTokens?.()[0]?.document?.parent ?? null;

/** Состояния grabbed/restrained у других актёров сцены автора: [{uuid, origin}] (кто выдал — origin.actor эффекта-источника, null — не знаем). */
function heldStates(actor) {
  const out = [];
  for (const t of sceneOf(actor)?.tokens ?? []) {
    const a = t.actor;
    if (!a || a === actor) continue;
    for (const cond of a.itemTypes?.condition ?? []) {
      if (!["grabbed", "restrained"].includes(cond.slug) || cond.active === false || cond.isActive === false) continue;
      out.push({ uuid: a.uuid, origin: (cond.grantedBy ?? cond).system?.context?.origin?.actor ?? cond.system?.context?.origin?.actor ?? null });
    }
  }
  return out;
}

const rid = () => globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2, 10);
/** Название черты как в pf2e (PF2E.Trait*), иначе сам slug. */
const traitName = (t) => { const k = globalThis.CONFIG?.PF2E?.actionTraits?.[t]; return k ? game.i18n.localize(k) : t; };

/** Стихии Elemental Instinct актёра: опции броска, иначе выбор ChoiceSet самого предмета. */
const instinctOf = (actor) => instinctElements(actor.getRollOptions?.(["all"]), Object.values(actor.items.find((i) => i.slug === "elemental-instinct")?.flags?.pf2e?.rulesSelections ?? {}));
/** Raging Intimidation: в ярости Demoralize и Scare to Death получают черту rage. */
const rageSlugsOf = (actor) => (actor.items.some((i) => i.slug === "raging-intimidation") ? ["demoralize", "scare-to-death"] : []);
/** Moment of Clarity: метка — ключ хода (в бою) или срок worldTime (вне боя); концентрация разрешена до конца хода. */
const clarityOf = (f, turn, time) => (typeof f.clarityUntil === "string" ? !!turn && f.clarityUntil === turn : typeof f.clarityUntil === "number" && f.clarityUntil > time);
/** Чистая: свободные руки с учётом удерживаемых щитов (кроме баклера и предметов с чертой free-hand). У NPC system.hands нет — undefined. */
export function handsFreeOf(actor) {
  const h = actor?.system?.hands, max = h?.max?.value;
  const inv = actor?.inventory ? [...actor.inventory] : null;
  if (Number.isFinite(max) && inv) {
    const used = inv.reduce((n, i) => {
      const held = i.handsHeld ?? (i.system?.equipped?.carryType === "held" ? i.system.equipped.handsHeld ?? 1 : 0);
      if (!held || i.system?.traits?.value?.includes("free-hand")) return n;
      if (i.type === "shield" && (i.isBuckler || i.system?.baseItem === "buckler")) return n;
      return n + held;
    }, 0);
    return Math.max(0, max - used);
  }
  const really = actor?.handsReallyFree ?? h?.free?.really;
  return Number.isFinite(really) ? really : h?.free?.value;
}

/** Чистая: черты источников активных поддерживаемых эффектов/якорей актёра (для Sustain в ярости: импульс стихии инстинкта или черта rage). */
export function sustainTraitsOf(actor) {
  const out = [];
  for (const e of actor?.itemTypes?.effect ?? []) {
    if (e.isExpired) continue;
    const m = e.flags?.[MOD]?.meta, s = e.flags?.[MOD]?.sustain;
    if (m?.source !== "sustain" && !e.system?.duration?.sustained) continue;
    const srcUuid = s?.src ?? m?.origin ?? e.system?.context?.origin?.item;
    const slug = e.slug ?? e.system?.slug;
    const src = (srcUuid && (globalThis.fromUuidSync?.(srcUuid) ?? actor.items?.find?.((i) => i.uuid === srcUuid)))
      ?? (slug?.startsWith("sustain-") ? actor.items?.find?.((i) => i.slug === slug.slice(8)) : null);
    if (src) out.push(traitsOf(src));
  }
  return out;
}

/** Раунд текущего боя, если якорь этого заклинания сосуда уже поддерживали/сотворяли в этом раунде. */
function vesselAnchorRound(actor, item, combat) {
  if (!combat?.started) return null;
  const slug = `sustain-${item.slug || "spell"}`;
  const hit = actor.itemTypes?.effect?.some((e) => {
    if (e.isExpired) return false;
    const m = e.flags?.[MOD]?.meta, s = e.flags?.[MOD]?.sustain;
    if (m?.source !== "sustain" || s?.last?.combat !== combat.id || s?.last?.round !== combat.round) return false;
    return (s.src && s.src === item.uuid) || e.slug === slug || e.system?.slug === slug;
  });
  return hit ? roundKey(combat) : null;
}

/** Поля ярости для breaksRage: instinctEls, clarity, rageSlugs, sustainTraits (для rage.mjs — путь без карточки). */
export function rageExtras(actor) {
  return { instinctEls: instinctOf(actor), clarity: clarityOf(actor.flags?.[MOD] ?? {}, turnKey(combatOf(game.combats, actor)), game.time.worldTime), rageSlugs: rageSlugsOf(actor), sustainTraits: sustainTraitsOf(actor) };
}

/** Токен фамильяра и токен мастера делят клетку: true/false; нет сцены/токена/мастера — null (не блок). */
function inSpaceOf(actor) {
  const scene = sceneOf(actor), master = actor.master, ft = scene && familiarToken(actor, scene);
  const mt = scene && master && [...scene.tokens].find((t) => t.actorId === master.id);
  if (!ft || !mt) return null;
  const size = scene.grid?.size ?? 100, cells = (t) => ({ x: t.x / size, y: t.y / size, w: t.width, h: t.height });
  return cellsOverlap(cells(ft), cells(mt));
}

/** Подпись единицы окна частоты (раунд/минута/час/день), склонение по правилам языка. */
const unitText = (fq) => {
  const cat = new Intl.PluralRules(game.i18n.lang).select(fq.value), key = `builtin.limit.freqUnit.${fq.unit}`;
  return L(game.i18n.has(`PF2E_AUTOMATO.${key}.${cat}`) ? `${key}.${cat}` : `${key}.other`);
};

const rnd = () => globalThis.CONFIG?.Dice?.randomUniform?.() ?? Math.random();

/** Контекст для таблицы; тяжёлое (аура, лента) — лениво. */
function ctxOf(actor, item) {
  const combat = combatOf(game.combats, actor), f = withPending(actor.flags?.[MOD], pendingOf(actor)), rs = f.reactionSpent, round = roundKey(combat);
  const inCombat = !!round;
  let rcRolled = null;
  return {
    traits: traitsOf(item), slug: item.slug, itemType: item.type, actorType: actor.type, reaction: isReaction(item), round, turn: turnKey(combat), inCombat,
    kinetic: actor.type === "character" && actor.itemTypes.action.some((a) => a.slug === "channel-elements"),
    handsFree: handsFreeOf(actor), overflowRound: f.overflowRound, hexTurn: f.hexTurn, flourishRound: f.flourishRound, freqRound: f[`fr_${item.id}`],
    raging: raging(actor), paRage: paHas("rage"), get fatigued() { return !!actor.hasCondition?.("fatigued"); },
    get qt() { return { encumbered: !!actor.hasCondition?.("encumbered"), heavy: actor.wornArmor?.category === "heavy", invulnerable: actor.items.some((i) => i.slug === "invulnerable-rager") }; }, targetCount: game.user?.targets?.size ?? 0, freqSlot: f[`fq_${item.id}`],
    get now() { return clock(actor); },
    get instinctEls() { return instinctOf(actor); },
    get clarity() { return clarityOf(f, turnKey(combat), game.time.worldTime); },
    get rageSlugs() { return rageSlugsOf(actor); },
    get sustainTraits() { return sustainTraitsOf(actor); },
    get vesselRound() { const k = `vs_${item.slug || item.id}`; return f[k] === round ? round : vesselAnchorRound(actor, item, combat) ?? f[k]; },
    get repertoire() { return item.type === "spell" && item.spellcasting?.category === "spontaneous" && actor.items.some((i) => i.slug === "bloodrager-dedication"); },
    get inSpace() { return inSpaceOf(actor); },
    get freqText() { return item.system?.frequency ? null : freqEntry(item); },
    get tracks() { return tracksFor(actor.master?.type ?? actor.type, this.freqText); },
    reactionSpent: !!rs && inCombat && rs.combat === combat.id && rs.round === combat.round,
    reactionFlag: inCombat ? { combat: combat.id, round: combat.round } : null,
    conMod: actor.abilities?.con?.mod ?? 0,
    frequency: item.system?.frequency ?? null, justSpent: spent.get(item.uuid) > Date.now(),
    actor, itemId: item.id, combatId: combat?.id, roundNum: combat?.round, limitsOn: modeOf("limits") !== "off", rcLock: mechOf(item).recharge === false ? null : f[`rc_${item.id}`], rcLocks: f,
    channelName: actor.itemTypes.action.find((a) => a.slug === "channel-elements")?.name,
    get rc() { return rechargeEntry(item); },
    // бросок один на контекст: число на флаге — то, что видит ГМ в шёпоте
    get rcMark() {
      if (!rcRolled) { const dice = this.rc.dice, r = rollDice(dice, rnd); rcRolled = { c: combat.id, until: combat.round + r.n, n: r.n, dice, r: r.r, mod: r.mod }; }
      return rcRolled;
    },
    get req() { return mechOf(item).req === false ? null : limitEntry(item)?.req ?? null; },
    get act() { return inCombat ? lastAct(game.messages.contents.slice(-60), actor.uuid, MOD) : null; },
    get holds() { return holdsFrom(heldStates(actor), actor.uuid); },
    // действующие факелы автора: эффект может висеть на ком угодно в сцене (на союзнике) — смотрим его самого и токены сцены
    get torches() {
      const holders = new Set([actor, ...(globalThis.canvas?.scene?.tokens ?? []).map((t) => t.actor).filter(Boolean)]);
      return countTorches([...holders].flatMap((h) => h.itemTypes.effect), actor.uuid);
    },
    get auraEffect() { return actor.itemTypes.effect.some((e) => e.slug === AURA_SLUG); },
    // ponytail: эффект ауры вешается кнопкой карточки Channel Elements; пока не нажали, ауру даёт сама карточка среди 10 последних сообщений
    // (Стихийный взрыв «как часть этого действия»). Аура, снятая «Отпустить» без сообщения, в эти 10 сообщений проскочит.
    get aura() { return this.auraEffect || channelPending(game.messages.contents.slice(-10), actor.id); }
  };
}

/** {reason, vars} первой сработавшей строки или null; vars — переменные строки для текста предупреждения. */
function check(actor, item) {
  const c = ctxOf(actor, item), l = LIMITS.find((x) => x.applies(c) && x.fails(c));
  if (!l) return null;
  let vars = {};
  try { vars = l.vars?.(c) ?? {}; } catch (e) { console.warn(`${MOD} | use-limits vars`, e); }   // текст не вышел — блок остаётся
  return { reason: l.reason, vars };
}

export function whyNot(actor, item) {
  return actor && item ? check(actor, item)?.reason ?? null : null;
}

export const altHeld = () => !!globalThis.game?.keyboard?.isModifierActive?.("Alt");

// Пропуски привязаны к вызову (актёр + slug предмета), не глобальные: чужое сотворение в тот же момент проверяется.
const key = (actor, item) => `${actor?.uuid}|${item?.slug}`;
const skips = new Map(), passes = new Map();
/** Действие модуля без проверки лимитов и без отметки (его сценарий уже решил, что оно законно: карточка трекера реакции и т. п.). Только для этого актёра и предмета. */
export async function unchecked(actor, item, fn) {
  const k = key(actor, item);
  skips.set(k, (skips.get(k) ?? 0) + 1);
  try { return await fn(); } finally { skips.set(k, skips.get(k) - 1); }
}

const PASS_MS = 15000;
const spent = new Map();   // uuid предмета -> срок: pf2e только что списал частоту, карточка этого использования законна
export const MOD_OPT = "pf2eAutomato";
/** Блок по другой строке LIMITS: pf2e уже списал частоту (до preCreate) — вернуть и погасить отметку. Синхронно: обновление уходит без ожидания, возврат отметку не открывает. */
export function refundSpent(item) {
  if (!(spent.get(item.uuid) > Date.now())) return;
  spent.delete(item.uuid);
  const f = item.system?.frequency;
  if (f && f.value < f.max) item.update({ "system.frequency.value": f.value + 1 }, { [MOD_OPT]: true }).catch((e) => console.warn(`${MOD} | use-limits refund`, e));
}
/** preUpdateItem: частота уменьшается — отметка «только что списано». */
export function onPreUpdateItem(item, changes, options) {
  if (options?.[MOD_OPT]) return;   // свои списания/возвраты модуля — не использование
  const v = foundry.utils.getProperty(changes, "system.frequency.value"), cur = item.system?.frequency?.value;
  if (typeof v === "number" && typeof cur === "number" && v < cur) spent.set(item.uuid, Date.now() + PASS_MS);
}
/** Разовый пропуск: wrapCast уже решил (проверка или Alt), preCreate после списания фокуса не проверяет второй раз. Короткий срок — на случай, если карточки не будет. */
export const grantPass = (actor, item, until = Date.now() + PASS_MS) => passes.set(key(actor, item), until);
const takePass = (actor, item) => { const k = key(actor, item), t = passes.get(k); passes.delete(k); return t > Date.now(); };

// «сотворить на себя» по тексту предмета: предложение со ссылкой на это заклинание
const SELF = /\bon (yourself|you(?![’'\w]))|\bgains? the (effects|benefits) of\b|\btarget(ing)? only yourself\b|на (себя|вас)(?![а-яё])|получаете (эффект|преимуществ)/i;
/** Чистая: активация предмета творит это заклинание на самого владельца. */
export function selfCast(item, spellUuid) {
  const html = String(item?.flags?.babele?.originalPayload?.description ?? item?.system?.description?.value ?? "");
  return !!spellUuid && html.split(/(?<=[.!?])\s+|<\/p>|<br\s*\/?>|<hr\s*\/?>/).some((t) => t.includes(spellUuid) && SELF.test(t));
}

// Правила каталога, где цель по тексту берётся не выбором до использования. slug -> причина
const NOT_SELECTED = new Set([
  "lose-the-path", "blood-vendetta", "anathematic-reprisal",   // цель — существо из триггера реакции
  "safeguard-secret",   // союзники необязательны: тайну получают те, кто знает
  "raise-slabs", "submit-to-shadow", "exaltation-overwhelming",   // «все смежные / все, кто видит вас» — область, не выбор
  "wiles-on-the-wind",   // иллюзия звука из клетки
  "escape",   // цель — то, что вас держит: может быть предметом, эффектом или опасностью
  "eternal-torch", "conductive-sphere",   // создаётся в клетке, союзники необязательны
  "frogskin-tincture",   // эликсир пьют сами, яд — тому, кто укусит
  "irritating-seedpod", "amphisbaena-spittle",   // катализатор при сотворении другого заклинания
  "demortification-oil", "oil-of-corpse-restoration"   // наносят на труп или кости
]);
// расходник ставят (ловушка) или наносят/подмешивают (яд) — цели в этот момент нет
const NO_TARGET_USE = ["snare", "injury", "contact", "ingested", "inhaled"];
/** Чистая: без выбранной цели предмет использовать нельзя. onUse — из правила предмета (или записи активации), source — откуда правило (resolveRule). */
export function needsTarget(item, onUse, { linked = false, source } = {}) {
  if (!item || linked || onUse?.targets !== "selected") return false;
  if (!(onUse.challenge || (onUse.check && onUse.check.roll !== "system") || onUse.apply?.some((a) => a.to === "target"))) return false;
  const s = item.system ?? {};
  if (s.actionType?.value === "passive" || s.deathNote || s.selfEffect) return false;   // selfEffect модуль не ведёт (use.mjs)
  if (item.type === "spell") {
    // пустая цель — стены и плащи (спасбросок позже); атаку и число действий выбирают уже на карточке
    if (s.ritual || traitsOf(item).includes("attack") || actionChoices(s.time?.value) || !targetsCreature(item.flags?.babele?.originalPayload?.target ?? s.target?.value)) return false;   // оригинал перевода надёжнее: русские формулировки цели разнятся
  } else if (source === "markup") return false;   // вывод из разметки слишком неточен, чтобы запрещать
  if (item.type === "consumable" && NO_TARGET_USE.some((t) => traitsOf(item).includes(t))) return false;
  return !NOT_SELECTED.has(item.slug);
}

/** Нужна цель, а её нет, и это не свой запуск модуля (unchecked / подмена целей). */
function noTarget(actor, item, onUse) {
  if (!item || globalThis.game?.user?.targets?.size || useTargetOverride.has(actor?.uuid) || skips.get(key(actor, item))) return false;
  const res = resolveRule(item);
  return needsTarget(item, onUse ?? res?.rule?.onUse, { linked: !!(item.actor && strikeLinked(item)), source: res?.source });
}

let warned = {};   // последнее предупреждение «без цели»: одно сотворение проходит через несколько проверок
/** true — нет нужной цели, использовать нельзя (предупреждение показано). Alt и mode.target=off пропускают, button — только предупреждает. name — как на листе. */
export function targetBlocked(actor, item, onUse, name = item?.name) {
  const mode = modeOf("target");
  if (altHeld() || mode === "off") return false;
  try { if (!noTarget(actor, item, onUse)) return false; } catch (e) { console.warn(`${MOD} | target-gate`, e); return false; }
  if (mode === "button") {
    const k = key(actor, item), now = Date.now();
    if (warned.k !== k || now - warned.at > 2000) ui.notifications.warn(L("builtin.limit.noTargetWarn", { name }));
    warned = { k, at: now };
    return false;
  }
  ui.notifications.warn(L("builtin.limit.noTarget", { name }));
  return true;
}

/** true — действие блокировано (предупреждение показано). */
export function blocked(actor, item, name = item?.name) {
  if (skips.get(key(actor, item)) || altHeld()) return false;
  // пассивку «в чат» отправляют и без сознания — это не действие
  if (modeOf("limits") !== "off" && item?.system?.actionType?.value !== "passive" && cantActBlocked(actor, item?.slug, traitsOf(item))) return true;
  let why = null;
  if (modeOf("limits") !== "off") try { why = check(actor, item); } catch (e) { console.warn(`${MOD} | use-limits`, e); }
  if (why) ui.notifications.warn(L(`builtin.limit.${why.reason}`, { name, ...why.vars }));   // названия — как на листе (перевод)
  return !!why || targetBlocked(actor, item, undefined, name);
}

export const PENDING_MS = 5000;
const pending = new Map();   // uuid актёра -> {marks, until}: отметка между preCreate и записью на актёра (createChatMessage); только клиент автора
/** Чистая: флаги актёра с ещё не записанными отметками. */
export const withPending = (flags, p, now = Date.now()) => (p && p.until > now ? { ...flags, ...p.marks } : flags ?? {});
const pendingOf = (actor) => pending.get(actor?.uuid);

/** Чистая: действующий замок rc_<id> другого использования (тот же бой, срок не вышел) или null. */
const rcPrev = (c, id) => { const old = c.rcLocks?.[`rc_${id}`]; return rechargeLeft(old, c.combatId, c.roundNum) > 0 ? old : null; };
/** Чистая: новый замок на id; уже стоящий более долгий замок не укорачиваем (until = max). */
const rcNew = (c, id) => { const old = rcPrev(c, id); return old && old.until > c.rcMark.until ? { ...c.rcMark, until: old.until } : c.rcMark; };
/** Чистая: замки, которые отметки перезапишут, — прежнее значение едет с карточкой в limitClear (удаление карточки возвращает его). */
export const clearFor = (c, marks) => Object.fromEntries(Object.keys(marks).filter((k) => /^(rc|fq|fr)_/.test(k)).map((k) => [k, k.startsWith("rc_") ? rcPrev(c, k.slice(3)) : c.rcLocks?.[k]]).filter(([, v]) => v));   // fq_/fr_: прежний счётчик — удаление карточки возвращает его, а не стирает весь учёт

/** Чистая: счётчики fq_* флагов, которые снимает отдых: все, кроме «раз в N дней» (их закрывает время мира). multi(id) — окно предмета больше суток. */
export const fqStale = (flags, multi) => Object.keys(flags ?? {}).filter((k) => k.startsWith("fq_") && !multi(k.slice(3)));

/** pf2e.restForTheNight: счётчики «в день» актёра и его фамильяров обнуляются. */
async function resetFq(actor) {
  for (const a of [actor, ...familiarsOf(actor)]) {
    const multi = (id) => { const it = a.items.get(id), f = it && freqEntry(it); return f?.unit === "days" && f.value > 1; };
    const keys = fqStale(a.flags?.[MOD], multi);
    if (keys.length) await a.update(Object.fromEntries(keys.map((k) => [`flags.${MOD}.-=${k}`, null]))).catch((e) => console.warn(`${MOD} | use-limits rest`, e));
  }
}

/** Чистая по ctx: отметки законного использования {флаг: значение} (и по Alt тоже: действие совершено). */
export const marksFor = (c) => {
  const marks = {};
  for (const l of LIMITS) { const m = l.applies(c) && l.mark?.(c); for (const [k, v] of Array.isArray(m?.[0]) ? m : m ? [m] : []) marks[k] = v; }   // mark — пара или список пар (перезарядка: замок и на другой способности)
  return marks;
};

/** Чистая: какие отметки с карточки ещё стоят на актёре в том же значении (их и откатываем при удалении карточки). */
export const staleMarks = (marks, flags) => Object.keys(marks ?? {}).filter((k) => JSON.stringify(flags?.[k]) === JSON.stringify(marks[k]));

const STRIKE_TYPES = new Set(["attack-roll", "spell-attack-roll"]);
/** Тратит ли предмет действие: свободные действия, реакции и пассивки «последнее действие» не сбивают (решение ГМа). */
const spendsAction = (item) => (item.type === "spell" ? !/^(free|reaction)$/.test(item.system?.time?.value) : item.system?.actionType?.value === "action");

/** Штамп действия на сообщении (журнал для требований «последнее действие»): едет с самим сообщением, удаление карточки откатывает его. Только в бою. */
function stamp(message, actor, act) {
  const turn = turnKey(combatOf(game.combats, actor));
  if (turn) message.updateSource({ [`flags.${MOD}.act`]: { who: actor.uuid, turn, ...act } });
}

/** Чистая: тип Удара по опциям броска (item.isMelee = !system.range ошибается на метаемом кинжале): true/false или null — не известно, не блокируем. */
export const meleeOf = (options) => {
  const o = new Set(options ?? []);
  if (o.has("item:ranged") || o.has("ranged")) return false;
  return (o.has("item:melee") || o.has("melee")) && !o.has("item:thrown-melee") ? true : null;
};

/** Бросок атаки: Удар (attack-roll) штампуется с итогом, именем и эффектами; атака заклинанием — как использование заклинания, не Удар. */
function stampAttack(message) {
  const actor = message.actor, item = message.item;
  if (!actor || !item) return;
  if (message.flags.pf2e.context.type === "spell-attack-roll") return void stamp(message, actor, { kind: "use" });
  stamp(message, actor, { kind: "strike", hit: hitOf(message.flags.pf2e.context.outcome), fx: (item.system?.attackEffects?.value ?? []).filter((e) => typeof e === "string"), slug: strikeSlug(item), melee: meleeOf(message.flags.pf2e.context.options) });
  if (message.flags.pf2e.context.outcome === "criticalSuccess") critClear(message, actor);
}

/** Критический Удар у актёра с «Драконьим импульсом» и подобным: перезарядка Дыхания снимается (замок rc_* едет с сообщением в limitClear; onCreate снимает, onDelete возвращает). */
function critClear(message, actor) {
  const f = actor.flags?.[MOD] ?? {};
  if (!actor.items.some((i) => ["action", "feat", "effect"].includes(i.type) && critRecharges(slugOf(null, i), i.system?.description?.value))) return;
  const clear = Object.fromEntries(actor.items.filter((i) => f[`rc_${i.id}`] && isBreath(traitsOf(i), slugOf(null, i))).map((i) => [`rc_${i.id}`, f[`rc_${i.id}`]]));
  if (Object.keys(clear).length) message.updateSource({ [`flags.${MOD}.limitClear`]: clear });
}

/** Карточка использования способности/заклинания (не бросок; заклинание — только сотворение, «в чат» без него не в счёт): её проверяет preCreate, на ней стоит кнопка «Перезарядка». */
export function isUseCard(message) {
  if (!USE_TYPES.has(message.flags?.pf2e?.context?.type)) return false;
  const o = message.flags?.pf2e?.origin;   // дешёвые отсечки до message.item (у заклинаний он создаёт вариант)
  if (o?.type && !USE_ITEMS.has(o.type)) return false;
  if (o?.type === "spell" && !o.rollOptions?.includes(CAST)) return false;
  const actor = message.actor, item = message.item;
  if (!actor || !item || !isUseItem(item)) return false;
  return item.type !== "spell" || !!o?.rollOptions?.includes(CAST);
}

/** preCreateChatMessage: карточка использования. false — сообщения нет. */
export function preCreate(message, data, options, userId) {
  if (userId !== game.user.id) return;
  const type = message.flags?.pf2e?.context?.type;
  if (STRIKE_TYPES.has(type)) { try { stampAttack(message); } catch (e) { console.warn(`${MOD} | use-limits stamp`, e); } return; }
  if (!isUseCard(message)) return;
  const actor = message.actor, item = message.item;
  if (skips.get(key(actor, item))) return;
  try { wrapEphemeral([actor]); } catch { /* лимит всё равно проверит preCreate */ }
  if (!takePass(actor, item) && blocked(actor, item)) { refundSpent(item); return false; }
  spent.delete(item.uuid);   // одно списание pf2e — одна законная карточка: следующее использование на нуле уже блокируется
  try {
    if (spendsAction(item)) stamp(message, actor, { kind: "use" });
    const c = ctxOf(actor, item), marks = marksFor(c), prev = clearFor(c, marks);
    if (Object.keys(marks).length) {
      message.updateSource({ [`flags.${MOD}.limitMarks`]: marks, ...(Object.keys(prev).length && { [`flags.${MOD}.limitClear`]: prev }) });   // на актёра пишет onCreate, когда карточка создана; откат при удалении карточки
      pending.set(actor.uuid, { marks, until: Date.now() + PENDING_MS });   // до записи второе использование уже видит отметку
    }
  } catch (e) { console.warn(`${MOD} | use-limits`, e); }
}

/** createChatMessage у автора: карточка создана — отметки записываются на актёра. Чужой preCreate отменил карточку — отметки нет (pending истечёт сам). */
export async function onCreate(message) {
  const marks = message?.flags?.[MOD]?.limitMarks, clear = message?.flags?.[MOD]?.limitClear, actor = message?.actor;
  if (clear && actor && message.isAuthor) await actor.update(Object.fromEntries(Object.keys(clear).filter((k) => !(marks && k in marks)).map((k) => [`flags.${MOD}.-=${k}`, null]))).catch((e) => console.warn(`${MOD} | use-limits crit recharge`, e));
  if (!marks || !actor || !message.isAuthor) return;
  try { await actor.update(Object.fromEntries(Object.entries(marks).map(([k, v]) => [`flags.${MOD}.${k}`, v]))); }
  catch (e) { console.warn(`${MOD} | use-limits mark`, e); }
  finally { if (JSON.stringify(pending.get(actor.uuid)?.marks) === JSON.stringify(marks)) pending.delete(actor.uuid); }
  if (modeOf("limits") === "off") return;
  const rc = Object.entries(marks).filter(([k]) => k.startsWith("rc_"));   // один бросок на все замки использования: показываем один раз
  if (rc.length) await showRecharge(actor, rc.map(([k]) => actor.items?.get?.(k.slice(3))?.name).filter(Boolean).join(" / ") || message.item?.name, rc[0][1], message.id);
}

/** Шёпот перезарядки с готовым броском (грани уже выпали в preCreate — второго броска нет): ГМ и владельцы персонажа; у NPC — только ГМ. */
async function showRecharge(actor, name, m, cardId) {
  const flavor = L("builtin.limit.rechargeRoll", { name: name ?? "", dice: m.dice, n: m.n, until: m.until });
  try {
    const roll = Roll.fromData(rollData(m.dice, m.r, m.mod));
    await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), flavor, rolls: [roll], content: String(roll.total), whisper: recipients(actor, actor.type === "character" ? ["gm", "owner"] : ["gm"]), sound: CONFIG.sounds?.dice, flags: { [MOD]: { builtin: "recharge", rechargeFor: cardId } } });   // rechargeFor: удаление карточки убирает и этот шёпот
  } catch (e) {
    console.warn(`${MOD} | use-limits recharge roll`, e);
    await whisper(actor, flavor, "recharge", { rechargeFor: cardId }, "", actor.type === "character" ? null : "gm");
  }
}

/**
 * Кнопка «Перезарядка» карточки: бросок и замок на все spec.ids — тот же путь, что у автозамка (метки на карточке: удаление карточки откатывает замок и шёпот).
 * Вызывающий уже проверил состояние кнопки (rcButtonState). false — не в бою.
 */
export async function startRecharge(message, actor, spec) {
  const combat = combatOf(game.combats, actor);
  if (!combat?.started) return false;
  const r = rollDice(spec.dice, rnd), mark = { c: combat.id, until: combat.round + r.n, n: r.n, dice: spec.dice, r: r.r, mod: r.mod };
  const marks = Object.fromEntries(spec.ids.map((id) => [`rc_${id}`, mark]));
  // метка карточки — первой: карточку удалили до записи — update падает, замка-сироты нет; актёр не записался — метку убираем
  await message.update({ [`flags.${MOD}.limitMarks`]: { ...message.flags?.[MOD]?.limitMarks, ...marks } });
  const lockOff = () => actor.update(Object.fromEntries(Object.keys(marks).map((k) => [`flags.${MOD}.-=${k}`, null]))).catch((e) => console.warn(`${MOD} | recharge rollback`, e));
  try { await actor.update(Object.fromEntries(Object.entries(marks).map(([k, v]) => [`flags.${MOD}.${k}`, v]))); }
  catch (e) {
    console.warn(`${MOD} | recharge button`, e);
    ui.notifications.warn(L("builtin.limit.rcFailed"));
    if (game.messages.has(message.id)) await message.update(Object.fromEntries(Object.keys(marks).map((k) => [`flags.${MOD}.limitMarks.-=${k}`, null]))).catch(() => {});
    return false;
  }
  if (!game.messages.has(message.id)) { await lockOff(); return false; }   // карточку удалили между двумя записями: onDelete замка ещё не видел
  await showRecharge(actor, spec.ids.map((id) => actor.items.get(id)?.name).filter(Boolean).join(" / ") || message.item?.name, mark, message.id);
  return true;
}

/** deleteChatMessage (активный ГМ): карточка использования удалена — вернуть поставленные ею отметки, если флаг всё ещё тот же. */
export async function onDelete(message) {
  const marks = message?.flags?.[MOD]?.limitMarks, clear = message?.flags?.[MOD]?.limitClear, actor = message?.actor;
  if (!(marks || clear) || !actor || !guardActiveGM()) return;
  const stale = staleMarks(marks, actor.flags?.[MOD]);
  // крит-перезарядка откатывается вместе с карточкой: замок возвращается, если его не поставили заново
  const back = Object.entries(clear ?? {}).filter(([k]) => actor.flags?.[MOD]?.[k] === undefined || stale.includes(k));   // stale: замок, перезаписанный этой карточкой, возвращается прежним
  const upd = { ...Object.fromEntries(stale.filter((k) => !back.some(([b]) => b === k)).map((k) => [`flags.${MOD}.-=${k}`, null])), ...Object.fromEntries(back.map(([k, v]) => [`flags.${MOD}.${k}`, v])) };
  if (Object.keys(upd).length) await actor.update(upd);
  const notes = (game.messages?.contents ?? []).filter((m) => m.flags?.[MOD]?.rechargeFor === message.id).map((m) => m.id);   // шёпот «снова доступно с раунда N»
  if (notes.length) await ChatMessage.deleteDocuments(notes);
}

// SpellcastingEntry#cast: слот/фокус списывает consume ДО карточки (pf2e.mjs:53700) — блокируем раньше, иначе заклинание потрачено зря.
// Свиток/жезл/самоцвет с пропуском уже проверен в wrapConsume (до списания предмета); повтор отказал бы после окна Trick Magic Item, когда Alt отпущен.
// Без пропуска (PF2e Toolbelt зовёт castEmbeddedSpell() мимо consume) — обычная проверка.
const heldRow = new Map();   // uuid заклинания из предмета -> {item, row}: выбрано в wrapConsume, а творит pf2e сам — embeddedSpell
/** Окно вариантов до траты — только при «окно само»; «кнопкой на карточке» и «выключено» идут прежним порядком. */
const choiceRows = (spell, rank, opts) => (modeOf("actions") === "auto" && opts?.message !== false && !spell.appliedOverlays?.size ? castRows(spell, rank) : null);
/** Заклинание выбранной строки; null — варианта больше нет. */
const rowItem = (spell, row, rank) => {
  const item = row.overlayId ? (spell.original ?? spell).loadVariant({ overlayIds: [row.overlayId], castRank: rank }) : spell;
  if (!item) ui.notifications.warn(L("builtin.cast.noVariant", { name: spell.name }));
  // свиток, жезл: pf2e кладёт в карточку toObject() творимого и по нему снова ищет вариант — у варианта списка вариантов нет, ChatMessage#item падает
  else if (item !== spell && item.parentItem) item.toObject = (...a) => (spell.original ?? spell).toObject(...a);
  return item ?? null;
};

export async function wrapCast(orig, spell, ...rest) {
  const actor = this.actor;
  if (!(spell.parentItem?.type === "consumable" && passes.get(key(actor, spell)) > Date.now()) && blocked(actor, spell)) return;
  const cast = async (item = spell, row = null) => {
    grantPass(actor, spell);   // решение принято (в т. ч. Alt): preCreate его не пересматривает
    setChoice(spell, row);   // без выбора — снимает след сорванного сотворения
    try { return await orig(item, ...rest); } finally { passes.delete(key(actor, spell)); }
  };
  dropWait(spell);   // новое сотворение: прежнее ожидание (PF2e Toolbelt) его карточку не забирает
  // область до траты ячейки (whatif.mjs): Alt при нажатии и свои запуски модуля (unchecked) — без прицеливания
  // заклинание из предмета прицеливается до consume (wrapConsume); мимо consume (PF2e Toolbelt) — старый порядок
  const held = heldRow.get(spell.uuid);
  if (spell.parentItem && held) { heldRow.delete(spell.uuid); return cast(held.item, held.row); }
  if (spell.parentItem || altHeld() || skips.get(key(actor, spell))) return cast();
  // пока целились или выбирали, могло потратиться действие за раунд и т. п. — запреты проверяются ещё раз; пропуск (15 с) выдаётся только после клика
  const aimed = (item, row) => aim(actor, item, rest[0] ?? {}, async () => { if (blocked(actor, spell)) return false; await cast(item, row); }, () => cast(item, row));
  // вариант и число действий — тоже до траты (variable-cast.mjs)
  const rank = spell.computeCastRank?.(rest[0]?.rank ?? spell.rank) ?? spell.rank;
  const rows = choiceRows(spell, rank, rest[0]);
  if (!rows) return actionChoices(spell.system?.time?.value) || !canAim(actor, spell, rest[0]) ? cast() : aimed(spell);
  const row = await pickRow(actor, spell, rows, rank);
  if (!row || blocked(actor, spell)) return;
  const item = rowItem(spell, row, rank);
  if (!item) return;
  return canAim(actor, item, { ...rest[0], chosen: true }) ? aimed(item, row) : cast(item, row);
}

// ConsumablePF2e#consume зовёт castEmbeddedSpell() без await и списывает предмет, что бы ни вышло (pf2e.mjs:51380) — отказ только до consume.
export async function wrapConsume(orig, ...rest) {
  const actor = this.actor, cast = ["scroll", "spell-gem", "wand"].includes(this.category) && !!this.system.spell;
  const cantAct = () => !altHeld() && modeOf("limits") !== "off" && cantActBlocked(actor, this.slug, traitsOf(this));
  if (actor && cantAct()) return;
  if (actor && cast) {
    const spell = this.embeddedSpell;
    if (spell) {
      if (blocked(actor, spell, this.name)) return;
      const castable = actor.spellcasting?.canCastConsumable(this);
      const go = async (item, row) => {
        if (row) heldRow.set(spell.uuid, { item, row });
        try { return await spend(); } finally { heldRow.delete(spell.uuid); }   // провал Trick Magic Item и отказ pf2e
      };
      const spend = async () => {
        // Trick Magic Item: окно навыка дольше любого срока, а cast внутри ждут — пропуск держим до конца consume
        if (!castable) {
          grantPass(actor, spell, Infinity);
          try { return await orig(...rest); } finally { passes.delete(key(actor, spell)); }
        }
        grantPass(actor, spell);
        return orig(...rest);
      };
      // вариант и область — до траты предмета (variable-cast.mjs, whatif.mjs); ни сотворителя, ни Trick Magic Item — pf2e сам откажет
      if (altHeld() || skips.get(key(actor, spell)) || skips.get(key(actor, this)) || !(castable || actor.itemTypes?.feat?.some((f) => f.slug === "trick-magic-item"))) return go();
      // пока выбирали, предмет могли потратить или забрать, а действие — израсходовать
      const refused = () => !actor.items.has(this.id) || cantAct() || blocked(actor, spell, this.name);
      // Trick Magic Item творит через свою запись, и выбранный вариант до неё не дошёл бы — там прежний порядок, выбор на карточке
      const rows = castable && choiceRows(spell, spell.rank), row = rows && await pickRow(actor, spell, rows, spell.rank);
      if (rows && (!row || refused())) return;
      const item = row ? rowItem(spell, row, spell.rank) : spell;
      if (!item) return;
      if ((!row && actionChoices(spell.system?.time?.value)) || !canAim(actor, item, { chosen: !!row })) return go(item, row);
      const { entry, spell: mine } = inItem(actor, this);   // с записью-сотворителем: от неё СЛ и шансы
      const shown = row ? rowItem(mine, row, spell.rank) : mine;
      return aim(actor, shown, {}, async () => { if (refused()) return false; await go(item, row); }, () => go(item, row), { wait: castable, noOdds: !entry });
    }
  } else if (actor && targetBlocked(actor, this)) return;
  return orig(...rest);
}

const WRAPPED = Symbol.for(`${MOD}.limits`);
const wrapProto = (P) => {
  if (!P?.cast || P[WRAPPED]) return;
  const orig = P.cast;
  P.cast = function (...a) { return wrapCast.call(this, orig.bind(this), ...a); };
  P[WRAPPED] = true;
};
/** ItemSpellcasting (жезлы/посохи/свитки) и RitualSpellcasting не выставлены в CONFIG: прототип берём с экземпляра в actor.spellcasting (флаг isEphemeral).
 * ponytail: актёр без таких предметов до первой карточки не охвачен — там держит preCreate; повторный вызов из preCreate подхватывает прототип. */
export function wrapEphemeral(actors) {
  for (const a of actors) for (const e of a?.spellcasting ?? []) if (e?.isEphemeral && e.cast) wrapProto(Object.getPrototypeOf(e));
}

let installed = false;
/** Идемпотентно; после ready. */
export function install() {
  const P = globalThis.CONFIG?.PF2E?.Item?.documentClasses?.spellcastingEntry?.prototype;
  const C = globalThis.CONFIG?.PF2E?.Item?.documentClasses?.consumable?.prototype;
  if (installed || !P?.cast) return;
  installed = true;
  Hooks.on("createChatMessage", onCreate);
  Hooks.on("preUpdateItem", onPreUpdateItem);
  Hooks.on("pf2e.restForTheNight", (actor) => resetFq(actor).catch((e) => console.warn(`${MOD} | use-limits rest`, e)));
  const fail = (e) => { console.warn(`${MOD} | use-limits wrap`, e); if (game.user?.isGM) ui.notifications.warn(L("builtin.wrapFailed", { what: "use-limits", error: e?.message ?? e })); };
  const lib = game.modules.get("lib-wrapper")?.active && globalThis.libWrapper;
  try {   // отдельно от cast: сбой одной обёртки не снимает другую
    if (lib) libWrapper.register(MOD, "CONFIG.PF2E.Item.documentClasses.consumable.prototype.consume", wrapConsume, "MIXED");
    else if (C?.consume) { const orig = C.consume; C.consume = function (...a) { return wrapConsume.call(this, orig.bind(this), ...a); }; }
  } catch (e) { fail(e); }
  try {
    wrapEphemeral(game.actors);
    if (lib) return void libWrapper.register(MOD, "CONFIG.PF2E.Item.documentClasses.spellcastingEntry.prototype.cast", wrapCast, "MIXED");
    wrapProto(P);
  } catch (e) { fail(e); }
}
