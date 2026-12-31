// «Блок щитом». В pf2e это не действие, а флаг shieldBlockRequest при применении урона (applyDamage). Две части:
// 1) на карточку урона по существу с поднятым щитом и свободной реакцией — шёпот с кнопкой «Блок» (применяет урон с блоком);
// 2) после ЛЮБОГО применения урона с блоком (кнопки pf2e/toolbelt/наша) заклинание «Щит» (эффект в attributes.shield) снимается.
//    Признака блока в флагах «damage-taken» для щита заклинания нет (appliedDamage.shield пуст при hp щита 0) — оборачиваем Actor#applyDamage.
// Та же обёртка применяет перенос урона (damage-link.mjs) до pf2e. Подсказка «Блок» может прийти и держателю щита рядом (shield-ward.mjs: h.guard),
// и нести варианты «Блок + трата слота» (channeling-block.mjs: кнопки с data-af-cb).
import { L, MOD, queue, callGM } from "../util.mjs";
import { modeOf } from "../settings.mjs";
import { esc, whisper, combatOf, itemSlug } from "./lib.mjs";
import { defineHint, hintButtons, expire } from "../reaction-hint.mjs";
import { guardHints, wardShield, watchShieldDamage, damageHolderShield, coverSlug } from "./shield-ward.mjs";
import * as channeling from "./channeling-block.mjs";
import * as damageLink from "./damage-link.mjs";
import * as guard from "./guard.mjs";
import { subscribe, install, setClickSource } from "./apply-hook.mjs";

export const settleLink = damageLink.settle;

const TB = "pf2e-toolbelt";

/** Чистая: поднятый и целый щит из actor.attributes.shield -> {name, hardness, itemId} | null. */
export function raisedShield(shield) {
  if (!shield?.raised || shield.broken || shield.destroyed) return null;
  return { name: shield.name, hardness: shield.hardness ?? 0, itemId: shield.itemId ?? null };
}

/** Чистая: UUID токенов-целей карточки урона: цели toolbelt, иначе цель контекста pf2e, иначе выбранные автором (authorTargets). */
export function damageTargets(message, authorTargets = []) {
  const tb = message?.flags?.[TB]?.targetHelper?.targets;
  const ctx = message?.flags?.pf2e?.context?.target?.token;
  const list = tb?.length ? tb : ctx ? [ctx] : authorTargets;
  return [...new Set(list)];
}

/** Чистая: урон по этому токену уже применён — toolbelt (applied[tokenId][rollIndex]; mainOnly — только основной бросок) или наша метка. */
export function alreadyApplied(message, tokenId, mainOnly = false) {
  const tb = message?.flags?.[TB]?.targetHelper?.applied?.[tokenId];
  return !!(mainOnly ? tb?.[0] : tb && Object.values(tb).some(Boolean)) || !!message?.flags?.[MOD]?.shieldBlock?.done?.[tokenId];
}

// Эффекты, текст которых прямо говорит «после Блока щитом заклинание заканчивается» (Щит). Glass Shield и Fire Shield такого не говорят.
const SPELL_ENDS = new Set(["spell-effect-shield"]);
const AMPED = "spell-effect-shield-amped";   // слои-бейдж: Блок ломает столько слоёв, сколько выбрано в roll option shield-block-layers
// Заклинательные эффекты щита, которые сами дают реакцию Блок щитом (без отдельной черты/действия shield-block)
const SPELL_GRANT_BLOCK = new Set(["spell-effect-shield", "spell-effect-shield-amped", "spell-effect-glass-shield", "spell-effect-fire-shield", "spell-effect-shielded-arm", "spell-effect-bone-shield"]);
// Заклинательные щиты, способные блокировать урон любого заклинания или магического эффекта (даже не-атаки)
const SPELL_BLOCKS_MAGIC = new Set(["spell-effect-shield", "spell-effect-shield-amped", "spell-effect-glass-shield"]);
const SHIELD_BLOCK_SOURCES = new Set([
  "Compendium.pf2e.feats-srd.Item.jM72TjJ965jocBV8",                    // общая черта Shield Block (PC)
  "Compendium.pf2e.classfeatures.Item.eZNCckLzbH3GyncH",                // классовая способность Shield Block (PC)
  "Compendium.pf2e.bestiary-ability-glossary-srd.Item.m4HQ2o5aPxjXf2kY" // действие Shield Block (NPC)
]);
const MAGIC_TRAITS = new Set(["magical", "arcane", "divine", "occult", "primal"]);
const TRADITION_TRAITS = new Set(["arcane", "divine", "occult", "primal"]);
const MAGIC_OPTS = new Set(["item:type:spell", "origin:type:spell", "origin:item:type:spell", "item:magical", ...[...MAGIC_TRAITS].map((t) => `item:trait:${t}`)]);
const WEAPON_MAGIC_OPTS = new Set(["item:type:spell", "origin:type:spell", "origin:item:type:spell", ...[...TRADITION_TRAITS].map((t) => `item:trait:${t}`)]);

const shieldEffectSlug = (shield, items) => {
  const item = shield?.itemId && items?.get?.(shield.itemId);
  return item?.type === "effect" ? (item.slug ?? item.system?.slug ?? null) : null;
};

/** Чистая: что делать с эффектом щита после блока: {id, slug, layers} (layers только у Amped) или null. */
export function spellShieldEffect(shield, items, rollOptions = {}) {
  const item = shield?.itemId && items?.get?.(shield.itemId);
  if (item?.type !== "effect") return null;
  const slug = item.slug ?? item.system?.slug;
  if (SPELL_ENDS.has(slug)) return { id: item.id, slug, layers: 0 };
  if (slug !== AMPED) return null;
  const layers = [3, 2].find((n) => rollOptions?.[`shield-block-layers:${n}`]) ?? 1;
  return { id: item.id, slug, layers };
}

/** Чистая: этот щит — заклинательный щит, способный блокировать урон любого заклинания или магического эффекта. */
export const canBlockMagic = (shield, items) => SPELL_BLOCKS_MAGIC.has(shieldEffectSlug(shield, items));

/** Чистая: есть ли у держателя право на Блок щитом — заклинательный щит (сам даёт реакцию) или черта/действие shield-block. */
export function hasShieldBlock(actor, shield = actor?.attributes?.shield) {
  return SPELL_GRANT_BLOCK.has(shieldEffectSlug(shield, actor?.items)) || !!blockItem(actor);
}

/** Чистая: черта/действие «Блок щитом» на листе или null. */
export function blockItem(actor) {
  for (const i of actor?.items?.values?.() ?? actor?.items ?? []) {
    if (!["feat", "action"].includes(i?.type)) continue;
    const s = i.slug || i.system?.slug || itemSlug(i);
    const src = i._stats?.compendiumSource ?? i.sourceId;
    if (s === "shield-block" || (src && SHIELD_BLOCK_SOURCES.has(src))) return i;
  }
  return null;
}

/** Чистая: значение бейджа Amped после слома слоёв; <=0 -> эффект снимается. */
export const ampedLeft = (value, layers) => (Number(value) || 0) - layers;

/** Чистая: подсказка только для урона атаки (не лечение, не испытание). */
export function isAttackDamage(message) {
  const ctx = message?.flags?.pf2e?.context;
  return ctx?.type === "damage-roll" && ctx.sourceType === "attack" && !!message.rolls?.[0]?.kinds?.has?.("damage");
}

/** Чистая: урон исходит от заклинания или магического эффекта (для заклинательного Щита, блокирующего магию даже без атаки). Обычное +1 оружие (item.type === "weapon") не считается магическим эффектом по одному лишь item.isMagical / item:magical. */
export function isMagicalDamage(message) {
  const pf = message?.flags?.pf2e, ctx = pf?.context;
  if (ctx?.type !== "damage-roll" || !message.rolls?.[0]?.kinds?.has?.("damage")) return false;
  if (message.item?.type === "spell" || pf?.origin?.type === "spell") return true;
  if (ctx.domains?.includes?.("spell-damage")) return true;
  const isWeapon = message.item?.type === "weapon";
  if (!isWeapon && message.item?.isMagical) return true;
  const traits = isWeapon ? TRADITION_TRAITS : MAGIC_TRAITS;
  const opts = isWeapon ? WEAPON_MAGIC_OPTS : MAGIC_OPTS;
  if (ctx.traits?.some?.((t) => traits.has(t))) return true;
  return !![...(ctx.options ?? []), ...(pf?.origin?.rollOptions ?? [])].some((o) => opts.has(o));
}

/** Чистая: множитель урона цели для не-атакующего магического броска: 1 — прямое заклинание без спасброска (Силовой залп); для урона со спасброском — по итогу basicDamage (0 — крит. успех, не слать шёпот; null — итог ещё неизвестен, не гадать ×1). */
export function blockMultiplier(dmg, tokenId, cardOf = (id) => game.messages?.get?.(id)) {
  const bd = dmg?.flags?.[MOD]?.basicDamage;
  if (bd) {
    const res = cardOf(bd.card)?.flags?.[MOD]?.use?.state?.challenge?.results?.[tokenId];
    if (res?.degree == null) return null;
    const t = bd.table ?? [2, 1, 0.5, 0];
    return t[res.degree] ?? 0;
  }
  const hasSave = !!dmg?.item?.system?.defense?.save || (dmg?.flags?.pf2e?.context?.options ?? []).some((o) => o === "damaging-effect");
  return hasSave ? null : 1;
}

/** Чистая: подсказка и карточка допустимы — иначе причина отказа. Подсказку создаёт только ГМ. */
export function checkHint(hint, dmg, token) {
  const h = hintOf(hint);
  if (!h || hint.flags?.[MOD]?.builtin !== "shield-block" || !hint.author?.isGM) return "no-hint";
  if (!dmg || !token?.actor || token.actor.uuid !== h.actor || dmg.flags?.pf2e?.context?.type !== "damage-roll") return "gone";
  return null;
}

/** Чистая: блок состоялся — запрошен, щит поднят и целый, твёрдость >0, урон >0. damage — число или бросок. */
export function blockHappened({ request, damage, shield }) {
  const n = typeof damage === "number" ? damage : damage?.total;
  const s = raisedShield(shield);
  return !!request && !!s && s.hardness > 0 && n > 0;
}

const hintOf = (m) => m?.flags?.[MOD]?.shieldBlock;

export async function onMessage(message) {
  const ctx = message?.flags?.pf2e?.context, attack = isAttackDamage(message), magical = isMagicalDamage(message);
  // не от атаки подсказка нужна держателям «от физического урона» (стойка кенотафа) и заклинательному Щиту от магии: любой урон-бросок, не лечение
  if (modeOf("shieldBlock") === "off" || !(attack || (ctx?.type === "damage-roll" && message.rolls?.[0]?.kinds?.has?.("damage"))) || !(message.rolls?.[0]?.total > 0)) return;
  const { reactionAvailable } = await import("../reactions.mjs");   // ленивый импорт: reactions -> macros -> builtin/index
  const authorTargets = (game.users.get(message.author?.id ?? message.author)?.targets ?? []).map((t) => t.document.uuid);
  for (const uuid of damageTargets(message, authorTargets)) {
    const token = await fromUuid(uuid), actor = token?.actor;
    if (await guard.coversAll(message, token)) continue;   // Древо-защитник примет весь урон — Блок не нужен
    if (actor?.hitPoints?.value > 0 && !alreadyApplied(message, token.id)) await guardHints(message, token, { raisedShield, reactionAvailable, attack }).catch((e) => console.error(`${MOD} | shield-ward`, e));
    const shield = raisedShield(actor?.attributes?.shield);
    if (!shield || !(attack || (magical && canBlockMagic(shield, actor.items))) || !hasShieldBlock(actor, shield) || !(actor.hitPoints?.value > 0) || !reactionAvailable(actor) || alreadyApplied(message, token.id)) continue;
    const mult = attack ? 1 : blockMultiplier(message, token.id);
    if (!(mult > 0)) continue;
    const itemName = blockItem(actor)?.name ?? L("card.shield-block");   // заклинательный Щит даёт Блок без черты
    const h = { message: message.id, token: token.uuid, actor: actor.uuid, actorName: actor.name, targetName: token.name, itemName, choices: channeling.choices(actor, itemName), used: false, ...(mult !== 1 && { mult }) };
    await whisper(actor, L("builtin.shieldBlock.hint", { name: esc(actor.name), hardness: shield.hardness }), "shield-block", { shieldBlock: h }, hintButtons(h));
  }
}

/** ГМ: применить урон карточки с блоком, потратить реакцию, погасить кнопку. cb — вариант Проводящего блока (id слота) или null. Очередь — на пару «урон + цель», чтобы блок за себя и за союзника не применили урон дважды. */
export function useBlock(hintId, cb = null) {
  const h0 = hintOf(game.messages.get(hintId));
  // ponytail: не в очереди reaction-owner (reactions/damaged): внутри наносится урон, а удержание damaged ждёт решения в той очереди — взаимная блокировка. Одновременное нажатие Блока и другой реакции одного владельца может потратить реакцию дважды.
  return queue(`shield-block:${h0?.message}:${h0?.token}`, async () => {
    const hint = game.messages.get(hintId), h = hintOf(hint);
    if (!h) return { ok: false, reason: "no-hint" };
    if (h.used || (h.state ?? "pending") !== "pending") return { ok: true, skipped: true };
    const dmg = game.messages.get(h.message), token = await fromUuid(h.token), actor = token?.actor;
    const bad = checkHint(hint, dmg, token);
    if (bad) return { ok: false, reason: bad, error: L("builtin.shieldBlock.gone") };
    const guard = h.guard ? await fromUuid(h.guard) : null, holder = guard ?? actor;   // guard — держатель щита, прикрывающий союзника (shield-ward.mjs)
    const shield = raisedShield(holder?.attributes?.shield);
    if (!shield) return { ok: false, reason: "lowered", error: L("builtin.shieldBlock.lowered") };
    if (!(hasShieldBlock(holder, shield) || (guard && coverSlug(holder)))) return { ok: false, reason: "no-block", error: L("builtin.shieldBlock.gone") };
    const { reactionAvailable } = await import("../reactions.mjs");
    if (alreadyApplied(dmg, token.id)) return { ok: false, reason: "applied", error: L("builtin.shieldBlock.applied") };
    if (!reactionAvailable(holder)) return { ok: false, reason: "spent", error: L("reactions.spent") };
    const opts = [...(dmg.flags.pf2e.context?.options ?? [])];
    const self = opts.filter((o) => o.startsWith("self:")).map((o) => o.replace(/^self\b/, "origin"));
    const boost = cb ? await channeling.begin(holder, hintId, cb) : null;   // Проводящий блок: слот потрачен, твёрдость щита выросла
    if (alreadyApplied(dmg, token.id)) { await boost?.delete(); return { ok: false, reason: "applied", error: L("builtin.shieldBlock.applied") }; }
    const clone = actor.getContextualClone?.(self, []) ?? actor;
    const held = guard ? wardShield(holder.attributes.shield) : null;
    if (held) clone.system.attributes.shield = held;   // pf2e считает твёрдость и урон по щиту цели — подменяем щитом держателя
    const watch = held ? watchShieldDamage(held.itemId) : null;
    // ponytail: без ephemeral-эффектов (extractEphemeralEffects не экспортируется pf2e); IWR/сопротивления считает applyDamage
    const mult = h.mult ?? (isAttackDamage(dmg) ? 1 : blockMultiplier(dmg, token.id) ?? 1);
    await clone.applyDamage({
      damage: dmg.rolls[0].alter(mult, 0), token, item: dmg.item, skipIWR: false, shieldBlockRequest: true, outcome: dmg.flags.pf2e.context?.outcome,
      rollOptions: new Set([...opts.filter((o) => !/^(?:self|target)(?::|$)/.test(o)), ...self, ...clone.getSelfRollOptions()])
    });
    if (watch) await damageHolderShield(holder, held.itemId, await watch.result());
    if (guard) {   // Щит-заклинание держателя заканчивается после блока, как у владельца (обёртка applyDamage видит только щит цели)
      const fx = spellShieldEffect(holder.attributes.shield, holder.items, holder.rollOptions?.all);
      if (fx) await dropSpellShield(holder.uuid, fx.id, fx.layers);
    }
    await boost?.delete();
    await dmg.update({ [`flags.${MOD}.shieldBlock.done.${token.id}`]: true, [`flags.${TB}.targetHelper.applied.${token.id}.0`]: true });   // второе гасит строку toolbelt
    await hint.update({ [`flags.${MOD}.shieldBlock.used`]: true });
    expireShields(h.message, h.token).catch((e) => console.error(`${MOD} | shield hints`, e));   // без await: очередь у соседней подсказки та же
    const c = combatOf(game.combats, holder);
    if (c?.started) await holder.setFlag(MOD, "reactionSpent", { combat: c.id, round: c.round });
    return { ok: true };
  });
}

/** ГМ: урон карточки применён штатной кнопкой pf2e по токену — наша кнопка его не повторит. */
export async function markApplied(messageId, tokenUuid) {
  const m = game.messages.get(messageId), token = await fromUuid(tokenUuid);
  if (m?.flags?.pf2e?.context?.type === "damage-roll" && token?.id) await m.update({ [`flags.${MOD}.shieldBlock.done.${token.id}`]: true });
  const { expireFor } = await import("./damaged.mjs");   // урон этой карточки по цели нанесён: подсказки реакции по ней больше не нужны
  await expireFor(messageId, tokenUuid);
  await expireShields(messageId, tokenUuid);
}

/** Урон карточки по цели применён — подсказки «Блок» и прикрытия по этой паре гаснут (по концу хода они живут). */
const expireShields = (messageId, tokenUuid) => expire((x) => x.flag === "shieldBlock" && x.h.message === messageId && x.h.token === tokenUuid);

// «Щит» после Блока: 10 минут иммунитета к повторному сотворению (Spell Effect: Shield Immunity)
export const SHIELD_IMMUNITY = "Compendium.pf2e.spell-effects.Item.QF6RDlCoTvkVHRo4";

/** ГМ: Щит — снять эффект и выдать иммунитет; Amped — сломать слои. Идемпотентно; щит не от этого эффекта — ничего. */
export async function dropSpellShield(actorUuid, effectId, layers = 0) {
  const spent = await dropShieldEffect(actorUuid, effectId, layers);
  if (!spent) return;
  // вне очереди первого шага: applyEffect встаёт в ту же очередь актёра
  const actor = await fromUuid(actorUuid);
  const { applyEffect } = await import("../apply.mjs");   // ленивый импорт: apply -> macros -> builtin/index
  await applyEffect(actor, { uuid: SHIELD_IMMUNITY }, { key: `shield-imm:${effectId}`, source: "builtin" }, { originActor: actor });
}

/** -> true, если эффект Щита снят (слои Amped — нет). */
function dropShieldEffect(actorUuid, effectId, layers) {
  return queue(`actor:${actorUuid}`, async () => {
    const actor = await fromUuid(actorUuid);
    const item = actor?.items.get(effectId);
    if (item?.type !== "effect" || actor.attributes?.shield?.itemId !== effectId) return false;
    const slug = item.slug ?? item.system?.slug;
    if (slug === AMPED && layers > 0) {
      const left = ampedLeft(item.system.badge?.value, layers);
      if (left > 0) await item.update({ "system.badge.value": left }); else { await item.delete(); return true; }   // последний слой: щит рухнул — иммунитет
    } else if (SPELL_ENDS.has(slug)) { await item.delete(); return true; }
    return false;
  });
}

// Клик по штатной кнопке урона pf2e: запоминаем карточку, чтобы обёртка applyDamage знала, откуда урон.
let clicked = null;
const CLICK_MS = 3000;
/** Свежий клик по кнопке урона pf2e (или null): снимок для обёртки applyDamage. */
export const freshClick = () => (clicked && Date.now() - clicked.at < CLICK_MS ? clicked : null);

/** Захват клика по штатным кнопкам применения урона в карточке. */
export function trackApplyClicks(message, html) {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (message?.flags?.pf2e?.context?.type !== "damage-roll" || !root?.addEventListener) return;
  root.addEventListener("click", (e) => {
    if (e.target?.closest?.("[data-action=applyDamage]")) clicked = { id: message.id, at: Date.now() };
  }, true);
}

defineHint("shieldBlock", {
  asks: true,
  other: (h) => h.token,
  popup: (m) => { const h = hintOf(m); return L(h.guard ? "builtin.damaged.popup" : "builtin.damaged.popupSelf", { item: h.itemName, actor: h.guardName ?? h.actorName, target: h.targetName }); },
  use: "useShieldBlock",
  actor: (h) => h.guard ?? h.actor,
  queue: (h) => `shield-block:${h.message}:${h.token}`   // та же, что у useBlock
});

/** Сообщение pf2e «damage-taken» (связи с карточкой урона во флагах нет): свежий клик + токен из speaker -> карточка помечена применённой. Страховка, если applyDamage шёл мимо обёртки. */
export function onDamageTaken(message) {
  if (!message.isAuthor || message.flags?.pf2e?.context?.type !== "damage-taken" || !clicked || Date.now() - clicked.at >= CLICK_MS) return;
  const { scene, token } = message.speaker ?? {};
  const from = clicked.id;
  if (scene && token) callGM("markDamageApplied", from, `Scene.${scene}.Token.${token}`).catch((e) => console.error(`${MOD} | markDamageApplied`, e));
}

/** Подписчик обёртки Actor#applyDamage (apply-hook.mjs): после применения урона с блоком просит ГМа снять щит заклинания; Связь жизни / Кровные узы и отметка карточки. */
async function onApply(actor, opts, ctx) {
  const shield = actor.attributes?.shield ? { ...actor.attributes.shield } : null;
  const fx = modeOf("shieldBlock") !== "off" && blockHappened({ request: opts?.shieldBlockRequest, damage: opts?.damage, shield }) ? spellShieldEffect(shield, actor.items, actor.rollOptions?.all) : null;
  // источник: метка auto-нанесения basic-damage, иначе снимок клика (взят обёрткой до удержания урона damaged.mjs) — свежий клик по другой карточке не перепутать
  const { parseMarker } = await import("./basic-damage.mjs");
  const from = parseMarker(opts?.rollOptions)?.dmgId ?? ctx?.click?.id ?? null;
  // метку не гасим: pf2e применяет урон всем выделенным токенам в цикле; ошибочная метка лишь выключает нашу кнопку (безопасная сторона)
  const link = modeOf("macro") !== "off" ? damageLink.intercept(actor, opts) : null;   // урон цели уменьшается до применения
  if (link) opts = { ...opts, damage: link.damage };
  return {
    opts: link ? opts : undefined,
    after() {
      if (link) callGM("settleLink", actor.uuid, link.rows, link.round).catch((e) => console.error(`${MOD} | settleLink`, e));
      if (fx) callGM("dropSpellShield", actor.uuid, fx.id, fx.layers).catch((e) => console.error(`${MOD} | dropSpellShield`, e));
      if (from && opts?.token?.uuid) callGM("markDamageApplied", from, opts.token.uuid).catch((e) => console.error(`${MOD} | markDamageApplied`, e));
    },
  };
}

export function wrapApplyDamage() {
  subscribe(onApply);
  setClickSource(freshClick);
  install();
}

