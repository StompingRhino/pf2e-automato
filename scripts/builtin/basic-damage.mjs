// Урон по итогам обычного (basic) спасброска. Бросок урона pf2e, идущий за карточкой модуля с basic-испытанием, наносится каждой цели
// карточки в её доле по степени (×0/×½/×1/×2); поздние результаты и перебросы спасброска (saves.afterRecord) досчитываются.
// Связь «урон — карточка» живёт во флагах: на карточке use.state.basicDamage = {msg}, на сообщении урона flags.<MOD>.basicDamage = {card, done}.
// Нанесение — по образцу pf2e applyDamageFromMessage, но по токенам карточки; откат штатной кнопкой pf2e (маркер в rollOptions) снимает отметку.
// plans/plan-basic-damage.md, раздел «v2».
import { L, MOD, DEGREES, queue, flagPath, isActiveGM, callGM, afterDice } from "../util.mjs";
import { modeOf } from "../settings.mjs";
import { esc, headOf, card, combatOf } from "./lib.mjs";
import { EXTERNAL } from "../compat.mjs";
import { alreadyApplied } from "./shield-block.mjs";
import { damageMultiplier } from "../saves.mjs";
import { isCounterGate } from "../hold.mjs";
import { ruleDamageSteps, normFormula, dealModes, savesLater, plain } from "../damage-button.mjs";
import { allChallengeSteps, markupOf } from "../rules.mjs";

const WINDOW = 200;   // сообщений назад: между карточкой и уроном бывают Удары и чужие броски
const MULT_TEXT = { 0: "×0", 0.5: "×½", 1: "×1", 2: "×2" };

/* ---------- чистые функции ---------- */

const BASIC = [0, 1, 2, 3].map((d) => damageMultiplier(d, true));   // по степени pf2e 0..3: ×2 ×1 ×½ ×0
/** Множитель по степени: table — массив по индексу степени (как BASIC), иначе обычный (basic). */
export const multOf = (degree, table = BASIC) => table[degree] ?? null;
export const linkOf = (m) => m?.flags?.[MOD]?.basicDamage ?? null;
export const markerOf = (dmgId, key) => `${MOD}:basic:${dmgId}:${key}`;

/** Маркер нанесения в roll options damage-taken -> {dmgId, key} | null. */
export function parseMarker(options) {
  const re = new RegExp(`^${MOD}:basic:([^:]+):([^:]+)$`);
  for (const o of options ?? []) { const m = re.exec(o); if (m) return { dmgId: m[1], key: m[2] }; }
  return null;
}

/** Урон-бросок не от атаки и не лечение. */
export function isBasicDamage(message) {
  const ctx = message?.flags?.pf2e?.context;
  return ctx?.type === "damage-roll" && ctx.sourceType !== "attack" && !!message.rolls?.[0]?.kinds?.has?.("damage");
}

/** Правило само наносит урон шагами damage (в onUse.apply или по степеням) — механизм молчит, иначе урон удвоится. */
export function ruleDealsDamage(rule) {
  const u = rule?.onUse ?? {}, ch = u.challenge;
  return [...(u.apply ?? []), ...allChallengeSteps(ch)].some((s) => s?.damage);
}

/** basic: явный признак правила, иначе (basic не указан) признак заклинания defense.save.basic. check (бросок автора) — не испытание цели. */
export function isBasicChallenge(rule, item) {
  const ch = rule?.onUse?.challenge;
  if (!ch) return false;
  return ch.basic === true || (ch.basic == null && !!item?.system?.defense?.save?.basic);
}

const DAMAGE_LINK = /@Damage\[((?:[^\[\]]|\[[^\]]*\])*)\]/g;
const persistentOnly = (f) => { const tags = [...f.matchAll(/\[([a-z,\s-]+)\]/g)]; return !!tags.length && tags.every((t) => t[1].includes("persistent")); };

// low: тексты (английский оригинал), при которых урон не достаётся всем целям разом по одному броску
const WAITS_GM = [
  /\b(?:use|spend) a single action\b/i, /\bmake a (?:spell attack|(?:melee )?strike)\b/i, /\bif you hit\b/i, /\bas long as the strike\b/i,
  /\bper level the creature\b/i, /\bfor creatures who are more than\b/i, /\byour choice of \d/i, /\bsustain/i,
  /\b(?:chooses?|chosen|excluded?|currently|with the ability|not displaying|living|plants?)\b/i   // выбор варианта или целей — и вне областей
];
// область бьёт не всех, кто в ней: оговорка о цели
const PICKY = /\b(?:living|undead|breathing|non-?[a-z]+)[ -](?:creature|target)s?\b|\benem(?:y|ies)\b|\ball(?:y|ies)\b/i;
const tagsOf = (f) => [...f.matchAll(/\[([a-z,\s-]+)\]/g)].map((t) => t[1].split(",").map((x) => x.trim()));

/** Один текст предмета: нет исключающих признаков, ссылки @Damage типизированы и не повторяются, источник урона один. */
function clearText(text, data, area) {
  const words = plain(text);
  if (WAITS_GM.some((re) => re.test(words)) || (area && PICKY.test(words))) return false;
  if ([...text.matchAll(/@Check\[(?:type:)?([a-z-]+)/g)].some((m) => !["fortitude", "reflex", "will"].includes(m[1]))) return false;
  const links = [...text.matchAll(DAMAGE_LINK)].map((m) => squash(m[1].split("|")[0]));
  if (new Set(links).size !== links.length || links.some((f) => f.includes("healing") || f.includes("untyped"))) return false;
  const direct = links.filter((f) => { const tags = tagsOf(f); return !(tags.length && tags.every((t) => t.includes("persistent"))); });
  if (direct.some((f) => !tagsOf(f).length)) return false;   // без типа — untyped
  return direct.length + (data ? 1 : 0) <= 1 && new Set([...text.matchAll(/@Check\[(?:type:)?(fortitude|reflex|will)\b/g)].map((m) => m[1])).size <= 1;
}

/**
 * Можно ли в auto нанести урон самим у правила low — только по положительному признаку: урон и basic-спасбросок в данных заклинания
 * либо @Damage и basic @Check в одном предложении; и ни одной оговорки (позже, не всем, по выбору, лечение, повторное испытание).
 */
export function clearBasic(rule, item, rolls, lowWhy = []) {
  const s = item?.system, on = rule?.onUse;
  if (!s || item.type === "feat" || !isBasicChallenge(rule, item) || on.challenge.damageByDegree || rolls?.length !== 1) return false;
  if (lowWhy.includes("second-save") || lowWhy.includes("affliction") || savesLater(item, on)) return false;
  const data = Object.values(s.damage ?? {});
  if (data.some((d) => d?.type === "untyped" || d?.kinds?.includes?.("healing") || d?.kinds?.has?.("healing"))) return false;
  const en = String(markupOf(item) ?? "");
  if (/[а-яё]/i.test(en)) return false;   // перевод без оригинала: оговорки не прочитать
  const area = on.targets === "area" || !!s.area || en.includes("@Template[");
  if (![...new Set([en, String(s.description?.value ?? "")])].every((text) => clearText(text, data.length > 0, area))) return false;
  if (item.type === "spell" && data.length && s.defense?.save?.basic) return true;
  return en.split(/(?<=[.!?])\s+|<\/p>|<br\s*\/?>|<hr\s*\/?>|<\/li>/).some((t) => t.includes("@Damage[") && /@Check\[(?:type:)?(?:fortitude|reflex|will)\b[^\]]*\bbasic\b/.test(t));
}

/** Урон ждёт ведущего: режим button, low без однозначности или область с тех пор поставили заново (старый бросок новым целям сам не уходит). */
export const waitsGm = (use, link) => modeOf("damage") !== "auto" || (use.confidence === "low" && !link.clear) || (!!link.region && use.state?.area?.regionUuid !== link.region);

/**
 * Таблица множителей урона по степени (массив по индексу степени) или null — урона по итогам нет. basic — ×2/×1/×½/×0; иначе у не-basic
 * испытания — challenge.damageByDegree правила (оверлей rules/damage-degrees.json вливает rules.resolveRule нижним слоем).
 */
export function degreeTable(rule, item) {
  const ch = rule?.onUse?.challenge;
  if (!ch) return null;
  if (isBasicChallenge(rule, item)) return BASIC;
  const t = ch.damageByDegree ?? null;
  return t ? DEGREES.map((d) => t[d] ?? 0) : null;
}

const squash = (f) => String(f ?? "").replace(/\s+/g, "").toLowerCase();

/**
 * Бросок, чей урон наносит само правило (ссылка @Damage в описании: опасная местность, шаг damage/persistent) — к карточке не относится.
 * roll: {formula, _formula?, instances?}; steps — ruleDamageSteps. У pf2e DamageRoll.formula локализован и упрощён («1 огонь», «1d6 огонь»),
 * поэтому формула шага (с подставленными @actor.level/@item.rank/@item.level — resolve) прогоняется через тот же DamageRoll (normalize) и сравнивается по .formula.
 * Бросок из одних продолжительных экземпляров — только кнопка «Наложить продолжительный урон», к урону карточки не относится.
 */
export function rollIsRuleDamage(roll, steps, { resolve = () => null, normalize = (s) => s } = {}) {
  if (!roll) return false;
  if (roll.instances?.length && roll.instances.every((i) => i.persistent)) return true;
  const f = squash(roll.formula), raw = normFormula(String(roll._formula ?? "").replace(/^\{(.*)\}$/, "$1"));
  return steps.some((st) => {
    const r = resolve(st.formula);
    if (r == null) return false;
    const n = squash(normalize(`{(${r})[${st.persistent ? "persistent," : ""}${st.type}]}`));
    return (!!n && n === f) || (!!raw && normFormula(r) === raw);
  });
}

/** Нормализатор формул через DamageRoll живой системы; нет класса или формула не разбирается — null. */
const damageNormalizer = () => {
  const D = globalThis.CONFIG?.Dice?.rolls?.find((r) => r.name === "DamageRoll");
  return (str) => { try { return D ? new D(str).formula : null; } catch { return null; } };
};



/**
 * Карточка модуля, к которой относится бросок урона, или null. before — сообщения до урона (по возрастанию).
 * q: {actor, uuid, slug, at, maxMs, stopId}. Ближайшая карточка этого актёра и предмета (по снимку use); Удары и чужие броски между ними
 * не мешают. Граница хода (stopId) и maxMs обрывают поиск; уже связанная карточка — второй бросок урона не связывается.
 */
export function findCard(before, { actor, uuid, slug, at = 0, maxMs = Infinity, stopId = null, exists = () => true, onLinked = null }) {
  if (!actor || !(uuid || slug)) return null;
  for (const m of [...before].slice(-WINDOW).reverse()) {
    if (stopId && m.id === stopId) return null;
    if (at - (m.timestamp ?? 0) > maxMs) return null;
    const use = m.flags?.[MOD]?.use;
    if (!use || use.actor !== actor || use.state?.yielded) continue;
    if ((uuid && use.item?.uuid === uuid) || (slug && use.slug === slug)) {
      if (isCounterGate(m)) return null;   // сотворение удержано/сорвано контрзаклинанием: чужой бросок урона к нему не привязывается (иначе урон нанесётся по итогам несуществующих спасбросков)
      const linked = use.state?.basicDamage;
      if (linked && exists(linked.msg)) { onLinked?.(m, linked.msg); return null; }   // связь с удалённым уроном не считается
      return m;
    }
  }
  return null;
}

/**
 * Что нанести/пересчитать. results — use.state.challenge.results, keys — цели, done — уже нанесённое {key:{degree, skipped?, reverted?}}.
 * fresh — нет отметки (откатанное pf2e — только при manual); changed — степень после нанесения изменилась (переброс).
 */
export function planBasicDamage(results, keys, done = {}, { manual = false, table } = {}) {
  const fresh = [], changed = [];
  for (const key of keys) {
    const r = results?.[key];
    if (!r) continue;
    const d = done[key], row = { key, degree: r.degree, mult: multOf(r.degree, table) };
    if (row.mult == null) continue;
    if (!d) fresh.push(row);
    else if (d.skipped) continue;
    else if (d.reverted) { if (manual) fresh.push(row); }
    else if (d.degree !== r.degree && d.mult !== row.mult) changed.push({ ...row, from: d.degree });   // тот же множитель (провал и крит. провал ×1) — пересчитывать нечего
  }
  return { fresh, changed };
}

/** Откат damage-taken кнопкой pf2e -> ключ цели, чью отметку снять (только если откатана именно наша запись), иначе null. */
export function revertedKey(message, link) {
  if (!message?.flags?.pf2e?.appliedDamage?.isReverted) return null;
  const mk = parseMarker(message.flags.pf2e.context?.options);
  return mk && link?.done?.[mk.key]?.taken === message.id ? mk.key : null;
}

/** Опции для урона, как у pf2e: без self/target (они пересчитываются под цель). */
export const baseOptions = (opts) => opts.filter((o) => !/^(?:self|target)(?::|$)/.test(o));

/** По тому же отряду (troop.id) этим сообщением урона уже нанесено (не пропущено и не откачено) другой записью. */
export const troopTaken = (done, troop, key) => !!troop && Object.entries(done ?? {}).some(([k, e]) => k !== key && e.troop === troop && !e.skipped && !e.reverted);

/** Состояние старого нанесения: null — откатывать нечего (×0, урон поглощён) или уже откатано; "alive" — откатать можно; "no-taken"/"gone" — откат не доказан, не наносим. */
export function undoProof(entry, taken) {
  if (!(entry.mult > 0)) return null;
  if (!entry.taken) return "no-taken";
  if (!taken) return "gone";
  const applied = taken.flags?.pf2e?.appliedDamage;   // null — цель поглотила весь урон: ПЗ не менялись, откатывать нечего
  return !applied || applied.isReverted ? null : "alive";
}

/** Текст строки результата для карточки урона: [ключ, значения]. */
export function lineOf(entry, name) {
  if (entry.reverted) return ["builtin.basicDamage.reverted", { name }];
  if (entry.skipped) return ["builtin.basicDamage.skipped", { name }];
  return ["builtin.basicDamage.line", { name, mult: MULT_TEXT[entry.mult] ?? entry.mult }];
}

/** Нанесение по этой цели пропускается: отряд уже получил, или (первое нанесение) урон нанесён ручной кнопкой pf2e / Toolbelt / Блоком щитом. */
export function skipsRow(dmg, done, token, key) {
  // done без cleared: откат до появления отметки — устаревшие true не должны отнимать кнопку повтора; cleared: отметки сняты откатом, значит true поставлен заново
  return troopTaken(done, token.flags?.pf2e?.troop?.id ?? null, key) || ((!done?.[key] || done[key].cleared) && alreadyApplied(dmg, token.id, !!done?.[key]));   // сплеш, нанесённый до отката (индекс 1), повтор не закрывает; после отката Toolbelt со сплешем отмечает и основной бросок
}

/** Строки, по которым run действительно нанесёт (отряд — один раз и внутри этой же пачки). */
export function pickRows(dmg, done, rows, tokenOf) {
  const seen = { ...done };
  return rows.filter((row) => {
    const token = tokenOf(row.key);
    if (!token || skipsRow(dmg, seen, token, row.key)) return false;
    seen[row.key] = { troop: token.flags?.pf2e?.troop?.id ?? null };
    return true;
  });
}

/** Что сделает кнопка «Нанести урон»: подпись и строки «цель — степень: урон × доля = итог». Числа — до сопротивлений (их считает applyDamage). */
export function damagePreview(roll, fresh, nameOf, t) {
  if (!fresh.length) return null;
  const total = roll?.total ?? 0;
  const rows =fresh.map((r) => ({
    name: nameOf(r.key), degree: t(`chat.degree.${DEGREES[r.degree]}`).toLowerCase(), total,
    mult: r.mult === 0.5 ? "½" : r.mult, result: roll?.alter?.(r.mult, 0).total ?? Math.floor(total * r.mult)   // alter — то же округление, что при нанесении
  }));
  const none = rows.every((r) => !(r.result > 0));   // наносить нечего, но отметка нужна: запирает кнопки урона и гасит подсказки реакций
  return {
    none,
    button: none ? t("chat.damage.none") : rows.length === 1 ? t("chat.damage.one", { n: rows[0].result }) : t("chat.damage.many", { n: rows.length }),
    lines: rows.map((r) => t("chat.damage.line", r))
  };
}

/* ---------- связь ---------- */

/** Хук createChatMessage (активный ГМ): урон-бросок -> связь с карточкой, подсказки реакций «получит урон» (damaged.mjs) и, в auto, нанесение уже известных результатов. */
export async function onMessage(dmg) {
  if (!isActiveGM()) return;
  const linked = await link(dmg);
  const { onMessage: hints } = await import("./damaged.mjs");   // после связи (цели испытания) и до нанесения: иначе auto обгонит подсказку
  await hints(dmg).catch((e) => console.error(`${MOD} | builtin damaged`, e));
  if (linked) await settle(dmg.id);   // режим и low без однозначного basic отсеет run
}

async function link(dmg) {
  if (modeOf("damage") === "off" || !isBasicDamage(dmg) || linkOf(dmg)) return null;
  const origin = dmg.flags.pf2e.origin ?? null;
  const actor = origin?.actor ?? dmg.actor?.uuid, uuid = origin?.uuid ?? dmg.item?.uuid ?? null;
  const { slugOf } = await import("../rules.mjs"), { AFTER_USE_MS, turnStartOf } = await import("../events.mjs");
  const who = dmg.actor, inCombat = who && combatOf(game.combats, who)?.started;
  const before = game.messages.contents, i = before.findIndex((m) => m.id === dmg.id);
  const cardMsg = findCard(i < 0 ? before : before.slice(0, i), {
    actor, uuid, slug: slugOf(origin, dmg.item) || null, at: dmg.timestamp ?? 0, maxMs: AFTER_USE_MS, stopId: inCombat ? turnStartOf(actor) : null, exists: (id) => game.messages.has(id),
    onLinked: (m, firstId) => tell(L("chat.basicUnlinked", { item: esc(m.flags[MOD].use.item?.name ?? ""), roll: esc(firstId) }))   // findCard вызывает один раз на бросок
  });
  if (!cardMsg) return null;
  const { useOf } = await import("../saves.mjs"), { resolveFormula } = await import("../rules.mjs");
  return queue(`basic-link:${cardMsg.id}`, async () => {
    const fresh = game.messages.get(cardMsg.id), use = useOf(fresh);
    if (!use || (use.state?.basicDamage && game.messages.has(use.state.basicDamage.msg))) return null;
    const table = degreeTable(use.rule, dmg.item);
    if (!table || ruleDealsDamage(use.rule)) return null;
    // бросок по ссылке, чью формулу наносит само правило (опасная местность, продолжительный урон), — не урон заклинания: связывать нельзя, настоящий бросок потом не связался бы
    const it = dmg.item, rank = it?.rank ?? it?.system?.level?.value ?? 1, level = it?.system?.level?.value ?? rank;
    if (rollIsRuleDamage(dmg.rolls?.[0], ruleDamageSteps(use.rule, dealModes()), { resolve: (f) => resolveFormula(f, { rank, level, actorLevel: dmg.actor?.level ?? 1 }), normalize: damageNormalizer() })) return null;
    const clear = use.confidence === "low" && clearBasic(use.rule, it, dmg.rolls, (await import("../rules.mjs")).resolveRule(it)?.hints?.lowWhy);
    await fresh.update({ [flagPath("use", "state", "basicDamage")]: { msg: dmg.id } });
    await dmg.update({ [`flags.${MOD}.basicDamage`]: { card: fresh.id, done: {}, table, ...(clear && { clear }), region: use.state?.area?.regionUuid ?? null } });
    return use;
  });
}

/** saves.afterRecord / переброс: у карточки есть связанный урон — досчитать (только auto; в button — кнопкой). */
export async function onResult(cardId) {
  const link = game.messages.get(cardId)?.flags?.[MOD]?.use?.state?.basicDamage;
  if (!link?.msg || !isActiveGM()) return;
  const { onResult: hints } = await import("./damaged.mjs");   // итог спасброска — подсказки реакций по цели, до нанесения
  await hints(cardId).catch((e) => console.error(`${MOD} | builtin damaged`, e));
  await settle(link.msg);
}

/* ---------- нанесение ---------- */

/** Нанести (и при redo пересчитать) урон по итогам спасбросков. manual — по кнопке ГМа (в любом режиме кроме off). Очередь — на сообщение урона. */
export const settle = (dmgId, opts = {}) => queue(`basic:${dmgId}`, () => run(dmgId, opts));

async function run(dmgId, { manual = false, redo = false } = {}) {
  if (!manual) { await afterDice(dmgId); if (!game.messages.get(dmgId)) return { ok: false, reason: "no-link" }; }   // урон наносится после анимации костей; флаги читаем уже после ожидания
  const dmg = game.messages.get(dmgId), link = linkOf(dmg);
  if (!isActiveGM() || !link || modeOf("damage") === "off") return { ok: false, reason: "no-link" };
  const { useOf, challengeTargets } = await import("../saves.mjs");
  const cardMsg = game.messages.get(link.card), use = useOf(cardMsg);
  if (!use) return { ok: false, reason: "no-card" };
  const targets = await challengeTargets(cardMsg);
  const results = use.state?.challenge?.results;
  const plan = planBasicDamage(results, targets.map((t) => t.key), link.done, { manual, table: link.table });
  const region = use.state?.area?.regionUuid;
  if (!link.region && region) { await dmg.update({ [`flags.${MOD}.basicDamage.region`]: region }); link.region = region; }   // область поставили после броска
  if (!manual && waitsGm(use, link)) {   // сами не наносим, но о перебросе шепчем
    await tellChanged(dmg, use, plan.changed, link.done);
    return { ok: true, applied: [] };
  }
  const byKey = new Map(targets.map((t) => [t.key, t.token]));
  const applied = [];
  const todo = [...plan.fresh, ...(redo ? plan.changed : [])];
  for (const row of todo) {
    const token = byKey.get(row.key), troop = token.flags?.pf2e?.troop?.id ?? null;
    const entry = { degree: row.degree, mult: row.mult, name: token.name, troop, taken: null, skipped: false, reverted: false, cleared: false, told: null };   // все поля явно: update сливает объекты, старые отметки иначе остались бы
    const cur = linkOf(game.messages.get(dmgId)), old = cur?.done?.[row.key];
    if (old && !old.reverted && !old.skipped) {   // пересчёт: старое нанесение откатывается, и только доказанно
      const takenMsg = old.taken ? game.messages.get(old.taken) : null, proof = undoProof(old, takenMsg);
      if (proof === "no-taken" || proof === "gone") { await tell(L("builtin.basicDamage.noUndo", { name: esc(token.name) })); continue; }
      if (proof === "alive") await undoTaken(takenMsg);
    }
    // ponytail: окно между проверкой alreadyApplied и записью отметок узкое (одна цель), ручная кнопка pf2e в этот миг даст двойной урон; потолок — гонка на доли секунды, лечится только перехватом applyDamage (apply-hook) с проверкой отметки
    if (skipsRow(game.messages.get(dmgId), cur?.done, token, row.key)) entry.skipped = true;   // тот же отбор — в предпросмотре кнопки (pickRows)
    else if (row.mult > 0 && token.actor) entry.taken = await dealTo(dmg, token, row.key, row.mult);
    await game.messages.get(dmgId).update({
      [`flags.${MOD}.basicDamage.done.${row.key}`]: entry,
      ...(!entry.skipped && { [`flags.${MOD}.shieldBlock.done.${token.id}`]: true, [EXTERNAL.flags.tbApplied(token.id)]: true })
    });
    applied.push(row.key);
    if (token.uuid) { const { expireFor } = await import("./damaged.mjs"); await expireFor(dmgId, token.uuid); }   // урон по цели учтён (в т. ч. ×0): подсказки реакции по ней гаснут
  }
  if (!redo) await tellChanged(dmg, use, plan.changed, link.done);
  return { ok: true, applied };
}

const tell = (text) => ChatMessage.create({ content: card(text, "", headOf("basic-damage")), whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id) });

/** Переброс после нанесения: шёпот ГМу один раз на новую степень (кнопка «Пересчитать» — на карточке урона). Уже шепнул saves.changedAfterApply — не дублируем. */
async function tellChanged(dmg, use, changed, done) {
  const upd = {};
  for (const c of changed) {
    if (done[c.key]?.told === c.degree || use.state?.challenge?.results?.[c.key]?.changedAfterApply) continue;
    upd[`flags.${MOD}.basicDamage.done.${c.key}.told`] = c.degree;
    await tell(L("builtin.basicDamage.changed", { name: esc(done[c.key]?.name ?? c.key), item: esc(use.item?.name ?? "") }));
  }
  if (Object.keys(upd).length) await game.messages.get(dmg.id).update(upd);
}

/** Откат нанесённого нами урона, как кнопка pf2e (pf2e.mjs ~56041): undoDamage, без кнопки отката в content, statements.reverted, isReverted. */
export async function undoTaken(taken) {
  const applied = taken.flags.pf2e.appliedDamage, actor = await fromUuid(applied.uuid);
  if (actor?.undoDamage) {   // undoDamage не ждёт свой actor.update: без ожидания новый урон считается от ещё не возвращённых ПЗ — двойной урон
    const update = actor.update;
    let done;
    actor.update = (...a) => (done = update.apply(actor, a));
    try { await actor.undoDamage(applied); } finally { delete actor.update; }
    await done;
  }
  const el = document.createElement("div");
  el.innerHTML = taken.content;
  el.querySelector(EXTERNAL.selectors.revertDamage)?.remove();
  el.querySelector(EXTERNAL.selectors.statements)?.classList.add("reverted");
  await taken.update({ "flags.pf2e.appliedDamage.isReverted": true, content: el.innerHTML });
}

/** Эфемерные эффекты damage-received автора (extractEphemeralEffects pf2e не экспортируется). */
async function ephemeral(origin, target, item, options) {
  const fx = origin?.synthetics?.ephemeralEffects?.["damage-received"]?.target ?? [];
  if (!fx.length) return [];
  const test = [...options, ...origin.getRollOptions(["damage-received"]), ...target.getSelfRollOptions("target")];
  const resolvables = item ? (item.isOfType("spell") ? { spell: item } : { weapon: item }) : {};
  const out = (await Promise.all(fx.map((f) => f({ test, resolvables })))).filter(Boolean);
  for (const e of out) {
    if (e.type !== "effect") continue;
    e.system.context = { origin: { actor: origin.uuid, token: null, item: null, spellcasting: null, rollOptions: [] }, target: { actor: target.uuid, token: null }, roll: null };
    e.system.duration = { value: -1, unit: "unlimited", expiry: null, sustained: false };
  }
  return out;
}

/** applyDamage по одной цели (образец — pf2e applyDamageFromMessage). -> id сообщения damage-taken или null. */
async function dealTo(dmg, token, key, mult) {
  const target = token.actor, origin = dmg.actor, item = dmg.item, marker = markerOf(dmg.id, key);
  const opts = [...(dmg.flags.pf2e.context?.options ?? [])];
  const self = opts.filter((o) => o.startsWith("self:")).map((o) => o.replace(/^self\b/, "origin"));
  const itemOpts = item?.isOfType?.("affliction", "condition", "effect") ? item.getRollOptions("item") : [];
  const all = [...baseOptions(opts), ...self, ...(target.alliance && origin?.alliance ? [`origin:${target.alliance === origin.alliance ? "ally" : "enemy"}`] : []), ...target.getSelfRollOptions("target")];
  const clone = target.getContextualClone(self, await ephemeral(origin, target, item, all));
  await clone.applyDamage({
    damage: dmg.rolls[0].alter(mult, 0), token, item, skipIWR: false, outcome: dmg.flags.pf2e.context?.outcome,   // shieldBlockRequest не передаём: Блок — реакция, идёт своим путём
    rollOptions: new Set([...baseOptions(all), ...itemOpts, ...self, ...clone.getSelfRollOptions(), marker])
  });
  const taken = game.messages.contents.slice(-30).reverse().find((m) => m.flags?.pf2e?.context?.type === "damage-taken" && !m.flags.pf2e.appliedDamage?.isReverted && m.flags.pf2e.context.options?.includes(marker));
  return taken?.id ?? null;
}

/* ---------- откат и карточка ---------- */

/** Хук updateChatMessage (активный ГМ): откат нашего нанесения кнопкой pf2e -> отметка reverted (повторно не наносится без кнопки ГМа). */
export async function onUpdate(message, changes) {
  if (!isActiveGM() || !foundry.utils.getProperty(changes ?? {}, "flags.pf2e.appliedDamage.isReverted")) return;
  const mk = parseMarker(message.flags?.pf2e?.context?.options);
  if (!mk) return;
  await queue(`basic:${mk.dmgId}`, async () => {
    const dmg = game.messages.get(mk.dmgId), key = revertedKey(message, linkOf(dmg));
    // откат pf2e наши отметки «нанесено» не снимает: снимаем сами, чтобы повторное нанесение из Toolbelt снова их поставило и было видно
    if (key) await dmg.update({
      [`flags.${MOD}.basicDamage.done.${key}.reverted`]: true, [`flags.${MOD}.basicDamage.done.${key}.cleared`]: true,
      [`flags.${MOD}.shieldBlock.done.${key}`]: false, [EXTERNAL.flags.tbApplied(key)]: false
    });
  });
}

/** updateChatMessage на клиентах ГМа: пришёл результат в карточку — перерисовать связанную карточку урона (кнопки button-режима). */
export function onCardUpdate(message) {
  const msg = message.flags?.[MOD]?.use?.state?.basicDamage?.msg, dmg = msg && game.messages.get(msg);
  if (dmg && game.user?.isGM) ui.chat.updateMessage(dmg);
}

/**
 * Блокировка кнопок: есть ли по цели (token id; troop — её отряд) действующая запись нанесения (не skipped и не reverted).
 * Отряд: pf2e наносит по отряду один раз (applyDamageFromMessage группирует по troop.id), поэтому запись соседа по отряду закрывает и эту цель.
 * -> { undo } | null; undo — есть что откатывать (×0 и нанесение без damage-taken откатывать нечего: другая подсказка).
 */
export function lockFor(link, key, troop = null) {
  const act = (e) => !!e && !e.skipped && !e.reverted, done = link?.done ?? {};
  const e = act(done[key]) ? done[key] : (troop ? Object.values(done).find((x) => act(x) && x.troop === troop) : null);
  return e ? { undo: e.mult > 0 && !!e.taken } : null;
}
/** id токена из data-target-uuid строки Toolbelt («Scene.X.Token.<id>»). */
export const keyOfUuid = (uuid) => String(uuid ?? "").split(".").pop();
/** dealTo наносит rolls[0]: блокируем только основной бросок (data-target-roll-index / data-roll-index отсутствует или 0), отдельный бросок (сплеш) не трогаем. */
export const isMainRoll = (idx) => (Number(idx) || 0) === 0;
const TB_BTN = "[data-action=target-applyDamage],[data-action=target-shieldBlock]", SYS_BTN = "[data-action=applyDamage],[data-action=shieldBlock]";
const troopOf = (t) => t?.flags?.pf2e?.troop?.id ?? null;

/**
 * Кнопки Урон/Половина/Двойной/Блок строки цели Toolbelt (и кнопки pf2e на токены игрока, как applyDamageFromMessage) недоступны там, где урон нанёс модуль: иначе двойной урон.
 * Клик гасится перехватом в фазе захвата на корне сообщения (живое чтение флага: порядок рендера с Toolbelt не важен); ГМ с Alt проходит (§1.1).
 * Вид — aria-disabled, MutationObserver доводит строки, которые Toolbelt дорисовывает после нас. Откат pf2e снимает отметку (reverted) -> сообщение перерисовывается.
 */
function guardButtons(message, root) {
  const link = () => linkOf(game.messages.get(message.id) ?? message), text = (lock) => L(lock.undo ? "builtin.basicDamage.locked" : "builtin.basicDamage.lockedNoUndo");
  const rowLock = (row) => isMainRoll(row.dataset.targetRollIndex) ? lockFor(link(), keyOfUuid(row.dataset.targetUuid), troopOf(globalThis.fromUuidSync?.(row.dataset.targetUuid))) : null;
  const mark = () => {
    for (const row of root.querySelectorAll("section.damage-application[data-target-uuid]")) {
      const lock = rowLock(row);
      for (const b of row.querySelectorAll(TB_BTN)) {
        if (lock) { b.dataset.afTitle ??= b.title ?? ""; b.title = text(lock); b.setAttribute("aria-disabled", "true"); b.classList.add("paf-locked"); }
        else if (b.classList.contains("paf-locked")) { b.title = b.dataset.afTitle ?? ""; b.removeAttribute("aria-disabled"); b.classList.remove("paf-locked"); }
      }
    }
  };
  root.addEventListener("click", (e) => {
    const b = e.target?.closest?.("[data-action]");
    if (!b || (e.altKey && game.user?.isGM)) return;
    let lock = null;
    if (b.matches(TB_BTN)) { const row = b.closest("[data-target-uuid]"); lock = row && rowLock(row); }
    else if (b.matches(SYS_BTN) && isMainRoll(b.closest("[data-roll-index]")?.dataset.rollIndex)) {
      const toks = root.dataset?.actorIsTarget && message.token ? [message.token] : (game.user?.getActiveTokens?.() ?? []);   // как pf2e applyDamageFromMessage
      for (const t of toks) { const d = t.document ?? t; lock ??= lockFor(link(), d.id, troopOf(d)); }
    }
    if (!lock) return;
    e.preventDefault(); e.stopImmediatePropagation();
    ui.notifications.info(text(lock));
  }, true);
  mark();
  const mo = new MutationObserver(mark);
  mo.observe(root, { childList: true, subtree: true });
  setTimeout(() => mo.disconnect(), 5000);   // ponytail: Toolbelt дорисовывает строки сразу после рендера; потолок — 5 с, позднее довод — перерисовка сообщения
}

/** renderChatMessageHTML: ГМу на карточке урона — строки нанесённого и кнопки «Нанести» / «Пересчитать». */
export async function bind(message, html) {
  const link = linkOf(message), root = html instanceof HTMLElement ? html : html?.[0];
  if (!link || !root) return;
  guardButtons(message, root);   // у всех пользователей: игрок может нажать у своего токена
  const cardMsg = game.messages.get(link.card), use = cardMsg?.flags?.[MOD]?.use, mode = modeOf("damage");
  root.classList.toggle("paf-tb-dmg", modeOf("challenge") !== "off" && !use?.state?.yielded);   // спасброски бросает модуль: кнопки броска в строках урона Toolbelt лишние
  if (!game.user?.isGM) {   // без итогов: кому и сколько — не говорим
    if (use && mode !== "off" && waitsGm(use, link) && !Object.keys(link.done ?? {}).length) {
      const el = document.createElement("div");
      el.className = "pf2e-automato paf-bd";
      el.innerHTML = `<div class="paf-note">${esc(L("builtin.basicDamage.waitsGm"))}</div>`;
      root.querySelector(".message-content")?.append(el);
    }
    return;
  }
  const { challengeTargets } = await import("../saves.mjs");
  const targets = cardMsg ? await challengeTargets(cardMsg) : [];   // те же цели, что у run
  const keys = targets.map((t) => t.key);
  const plan = planBasicDamage(use?.state?.challenge?.results, keys, link.done, { manual: true, table: link.table });
  const lines = Object.values(link.done ?? {}).map((e) => `<div>${esc(L(...lineOf(e, e.name ?? "")))}</div>`).join("");
  const btn = (attr, label, icon, cls) => `<button type="button"${cls ? ` class="${cls}"` : ""} ${attr}><i class="fa-solid ${icon}" inert></i>${esc(label)}</button>`;
  const tokenOf = (k) => targets.find((t) => t.key === k)?.token;
  const pre = mode !== "off" ? damagePreview(message.rolls?.[0], pickRows(message, link.done, plan.fresh, tokenOf), (k) => tokenOf(k)?.name ?? k, L) : null;
  const preview = pre ? `<div class="paf-note paf-preview"><div>${esc(L("chat.damage.caption"))}</div>${pre.lines.map((l) => `<div>${esc(l)}</div>`).join("")}</div>` : "";
  const acts = mode === "off" ? "" : (pre ? btn("data-af-basic-apply", pre.button, pre.none ? "fa-check" : "fa-heart-crack", pre.none ? "paf-quiet" : "paf-main") : "") + (plan.changed.length ? btn("data-af-basic-redo", L("builtin.basicDamage.redo"), "fa-rotate") : "");
  if (!lines && !acts) return;
  const el = document.createElement("div");
  el.className = "pf2e-automato paf-bd";
  el.innerHTML = `${lines ? `<div class="paf-note">${lines}</div>` : ""}${preview}${acts ? `<div class="paf-bd-actions">${acts}</div>` : ""}`;
  el.querySelector("[data-af-basic-apply]")?.addEventListener("click", (e) => go(e, message, false));
  el.querySelector("[data-af-basic-redo]")?.addEventListener("click", (e) => go(e, message, true));
  root.querySelector(".message-content")?.append(el);
}

async function go(e, message, redo) {
  e.target.disabled = true;
  const res = await callGM("basicDamage", message.id, redo);
  if (!res?.ok || res.result?.ok === false) { e.target.disabled = false; if (res?.reason !== "no-gm") ui.notifications.warn(L("chat.failed", { reason: res?.result?.reason ?? res?.reason })); }
}
