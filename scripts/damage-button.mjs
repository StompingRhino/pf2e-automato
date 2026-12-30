// Единообразие: урон всегда бросается кнопкой «Урон». У заклинаний и Ударов pf2e есть свои кнопки; у действий, черт (импульсы), расходников,
// снаряжения и способностей NPC урон лежит только инлайн-ссылкой @Damage в описании, часто свёрнутом. Для таких карточек использования
// добавляем кнопку «Урон» на каждую формулу; нажатие — тот же клик по ссылке (pf2e бросает урон с origin карточки, basic-damage его связывает).
// Чистый продолжительный урон не бросается, а накладывается: кнопка «Наложить продолжительный урон» — состояние на цели (по итогу спасброска).
// Формулы, которые наносит само правило модуля (шаги damage/persistent, триггеры зоны — урон опасной местности при входе), кнопки не получают, а их ссылки в
// описании гасятся (quench) — но только пока модуль и вправду наносит: режимы effect/challenge/apply (ruleFormulas).
// Место — под блоком спасбросков модуля (порядок сверху вниз: спасброски, урон); блок рисуется асинхронно, переносит chat.mjs (placeUnder).
import { MOD, L, DEGREES, callGM } from "./util.mjs";
import { modeOf, S } from "./settings.mjs";
import { EXTERNAL, toolbeltTargetHelper } from "./compat.mjs";
import { applyPersistent } from "./apply.mjs";
import * as saves from "./saves.mjs";
import { isCheck, hasImmunity } from "./checks.mjs";
import { asking, pendingActions } from "./builtin/variable-cast.mjs";
import { maneuversOf } from "./builtin/maneuver.mjs";
import { castOrigin, itemSlug, paHas } from "./builtin/lib.mjs";
import { kindOf } from "./builtin/spellshape.mjs";
import { SLUG as SPIRIT_LINK } from "./builtin/spirit-link.mjs";
import { isCounterGate } from "./hold.mjs";
import { tasksOf } from "./turn-model.mjs";

const SEL = EXTERNAL.selectors;

const USE_TYPES = new Set([undefined, "self-effect", "spell-cast"]);

function unwrapParens(s) {
  while (s.startsWith("(") && s.endsWith(")")) {
    let depth = 0, closed = false;
    for (let i = 0; i < s.length - 1; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")" && --depth === 0) { closed = true; break; }
    }
    if (closed || depth !== 1) break;
    s = s.slice(1, -1);
  }
  return s;
}

/** Чистая: формула без пробелов, хвостового [тип] и внешних парных скобок «(1d8+2)[bludgeoning]» -> «1d8+2». */
export const normFormula = (f) => unwrapParens(String(f ?? "").replace(/\s+/g, "").replace(/\[[^\]]*\]$/, ""));

/**
 * Чистая: формулы урона, которые правило наносит само (шаг/триггер с damage.formula или persistent.formula), с учётом режимов:
 * шаги onUse.apply — пока effect не off; шаги триггеров зоны и событий (events.mjs) — только effect=auto; шаги по степеням испытания —
 * пока challenge и apply не off. Не наносится модулем — формулы в наборе нет, кнопка «Урон» остаётся.
 * Продолжительный урон добавляет ещё `p:<тип>`: в тексте его ссылка часто с другой переменной (@item.level вместо @item.rank).
 */
export function ruleDamageSteps(rule, { effect = "auto", challenge = "auto", apply = "auto", zone = "auto" } = {}) {
  const out = [];
  const walk = (v, auto) => {
    if (!v || typeof v !== "object") return;
    for (const k of ["damage", "persistent"]) if (v[k]?.formula) out.push({ formula: v[k].formula, type: v[k].damageType, persistent: k === "persistent" });
    for (const [k, x] of Object.entries(v)) {
      if (k === "apply" && Array.isArray(x) && (auto ? effect !== "auto" : effect === "off")) continue;
      if ((k === "byDegree" || k === "challenge") && (challenge === "off" || apply === "off")) continue;
      if (k === "triggers" && zone === "off") continue;   // зона не ставится — урон при входе никто не наносит
      walk(x, auto || k === "triggers" || k === "onEvent");
    }
  };
  walk(rule, false);
  return out;
}

/** Набор для гашения ссылок: нормализованные формулы шагов (+ `p:<тип>` у продолжительных). */
export const ruleFormulas = (rule, modes) => new Set(ruleDamageSteps(rule, modes).flatMap((s) => [normFormula(s.formula), ...(s.persistent ? [`p:${s.type}`] : [])]));

/** Чистая: ссылку с этой формулой (data-damage-roll) наносит правило. Продолжительная того же типа — тоже (формула в тексте может отличаться). */
export function coveredByRule(damageRoll, skip) {
  const raw = String(damageRoll ?? "").trim().replace(/^\{(.*)\}$/, "$1"), f = normFormula(raw), tags = /\[([a-z,\s-]+)\]$/.exec(raw)?.[1]?.split(",").map((s) => s.trim()) ?? [];
  const types = tags.filter((t) => t !== "persistent");
  return skip.has(f) || (types.length === 1 && (tags.includes("persistent") || types[0] === "bleed") && skip.has(`p:${types[0]}`));   // [bleed] без persistent у pf2e — тоже кровотечение «по ходам» (Тёмные нити)
}

/** Режимы, от которых зависит, наносит ли правило урон сам. */
export const dealModes = () => ({ effect: modeOf("effect"), challenge: modeOf("challenge"), apply: modeOf("apply"), zone: modeOf("zone") });

/** Формулы, которые наносит модуль по карточке; правило уступило другому модулю (yielded) — ничего. */
export const dealtBy = (use) => (use?.state?.yielded ? new Set() : ruleFormulas(use?.rule, dealModes()));

/**
 * Чистая: скрывать ли системную кнопку «Урон/Лечение» заклинания pf2e (SEL.spellDamage) — когда правило само наносит
 * прямой урон/лечение по карточке (onUse.apply при effect!=off или byDegree challenge/check при challenge/apply!=off;
 * НЕ события и НЕ чистый persistent; триггеры зоны — только если при сотворении испытания нет: весь урон наносит зона) либо встроенный spirit-link переносит ПЗ сам.
 * У заклинаний с вариантами лечения/урона (Lay on Hands) сверяем вид кнопки pf2e (healing vs damage).
 */
export function hidesSpellDamage(use, item, { effect = "auto", challenge = "auto", apply = "auto", macro = "auto", zone = "auto" } = {}, { cast = true, spiritYielded = false } = {}) {
  if (cast && macro !== "off" && !spiritYielded && itemSlug(item) === SPIRIT_LINK) return true;
  if (!use?.rule?.onUse || use.state?.yielded) return false;
  const u = use.rule.onUse;
  const steps = [
    ...(effect !== "off" ? (u.apply ?? []) : []),
    ...(challenge !== "off" && apply !== "off" ? [
      ...(u.challenge?.basic && u.challenge?.damage?.formula ? [{ damage: u.challenge.damage }] : []),
      ...Object.values(u.challenge?.byDegree ?? {}).flat(),
      ...Object.values(u.check?.byDegree ?? {}).flat(),
      ...(zone !== "off" && !u.challenge && !u.check ? (u.zone?.triggers ?? []).flatMap((t) => [
        ...(t.challenge?.damage?.formula ? [{ damage: t.challenge.damage }] : []),
        ...Object.values(t.challenge?.byDegree ?? {}).flat()
      ]) : [])
    ] : [])
  ].filter((s) => s?.damage?.formula);
  if (!steps.length) return false;
  const kinds = item?.damageKinds instanceof Set ? item.damageKinds : new Set(Object.values(item?.system?.damage ?? {}).flatMap((d) => [...(d?.kinds ?? [])]));
  const hasHeal = steps.some((s) => s.damage.damageType === "healing");
  const hasDmg = steps.some((s) => s.damage.damageType !== "healing");
  if (kinds.has("healing") && !kinds.has("damage")) return hasHeal;
  if (kinds.has("damage") && !kinds.has("healing")) return hasDmg;
  if (kinds.has("damage") && kinds.has("healing")) return hasDmg && hasHeal;
  return true;
}

/** Чистая: переменное время сотворения («1 to 3», «1-to-3», «1 or 2», «1–3», «1 до 3»). */
export const isVariableTime = (value) => /\d\s*(?:[\-–—]+|[\s\-–—]*(?:to|or|до|или)[\s\-–—]*)\s*\d/i.test(String(value ?? ""));

/** Чистая: чистый продолжительный урон из data-formula ссылки ("{1d4[persistent,bleed]}") -> {formula, damageType}; обычный или смешанный — null. */
export function persistentOf(f, types) {
  const m = String(f ?? "").trim().replace(/^\{(.*)\}$/, "$1").match(/^(.+?)\[([a-z,-]+)\]$/);
  if (!m || /[[\]]/.test(m[1])) return null;
  const tags = m[2].split(","), damageType = tags.find((t) => t !== "persistent");
  return tags.includes("persistent") && tags.length === 2 && types.has(damageType) ? { formula: m[1].replace(/^\((.*)\)$/, "$1"), damageType } : null;
}

/** Чистая: степень (0 крит. провал … 3 крит. успех) по метке абзаца «Провал …»; names[d] — подписи степени (ru/en). Нет метки — null. */
export function degreeOfLabel(text, names) {
  const t = String(text ?? "").trim().replace(/[:.]$/, "").toLowerCase();
  const d = names.findIndex((list) => list.some((n) => n.toLowerCase() === t));
  return d >= 0 ? d : null;
}

/** Чистая: кому накладывать. list [{key, name, r?}], r — результат испытания; degrees — степени абзацев с этой формулой (null — без метки,
 *  всем); challenge — у карточки есть испытание модуля (без него итогов нет: цели выбрал нажавший). */
export function planPersistent(list, degrees, challenge) {
  const out = { apply: [], waiting: [] };
  for (const t of list) {
    if (degrees == null || !challenge) out.apply.push(t);
    else if (!t.r) out.waiting.push(t);
    else if (degrees.includes(t.r.degree)) out.apply.push(t);
  }
  return out;
}

/** Чистая: различные ссылки урона (по формуле, иначе по тексту) без нанесённых правилом; label(a) и persistentLabel(формула тип) — подписи.
 *  links у кнопки — все ссылки с той же формулой (одна формула в абзацах «Провал» и «Крит. провал» — одна кнопка на обе степени). */
const RECHARGE = /recharge|перезаряд/i;
/** Чистая: ссылка — урон. @Damage несёт формулу в data-damage-roll; [[/r]] pf2e помечает пустым data-damage-roll — уроном он бывает только с типом
 *  в скобках («2d6[fire]», «{1d4}[persistent,bleed]»), голое «1d4» — длительность, число раундов, перезарядка (Летаргический яд: «1d4 часа»). */
// ponytail: голый [[/r 2d6]] без типа pf2e тоже считает уроном (looksLikeDamageRoll) — ~10 предметов (урон себе/предмету); кнопки у них нет,
// ссылка остаётся. Нужна точнее — различать по флейвору/контексту абзаца.
export const isDamageLink = (a) => {
  const d = a?.dataset ?? {};
  return !RECHARGE.test(d.flavor ?? "") && (!!d.damageRoll || /\[[^\]]+\]/.test(d.formula ?? ""));
};
export function damageButtons(links, label, skip = new Set(), persistent = () => null, persistentLabel = label) {
  const seen = new Map(), out = [];
  for (const a of links) {
    if (!isDamageLink(a)) continue;
    const text = (a.textContent ?? "").trim(), key = a.dataset?.formula ?? text;
    if (coveredByRule(a.dataset?.damageRoll, skip)) continue;
    if (seen.has(key)) { seen.get(key).links.push(a); continue; }
    const e = { a, links: [a], pers: persistent(a) };
    seen.set(key, e);
    out.push(e);
  }
  return out.map((e) => ({ ...e, label: e.pers ? persistentLabel(e.pers.text) : label(e.a) }));
}

/* ---------- подпись урона: «Урон: 2d6 огонь», «Лечение: 2d4» ---------- */

/** Чистая: части брошенной формулы (DamageRoll.instances) -> {kind: damage|healing|both, text}. У чистого лечения вид не называем. */
export function damageSummary(instances, typeText) {
  const kinds = new Set(instances.flatMap((i) => [...(i.kinds ?? ["damage"])]));
  const kind = !kinds.has("healing") ? "damage" : kinds.has("damage") ? "both" : "healing";
  const text = instances.map((i) => {
    const heal = i.kinds?.has("healing") && !i.kinds.has("damage");
    let expr = unwrapParens(String(i.head.expression));
    if (instances.length > 1 && /\s[+-]\s/.test(expr)) expr = `(${expr})`;   // иначе «2d6 + 4 холод + 1d4 огонь» читается как три слагаемых
    return [expr, heal ? "" : typeText(i.type, i.persistent)].filter(Boolean).join(" ");
  }).join(" + ");
  return { kind, text };
}

/** Название вида урона — как у DamageInstance.formula самой системы. */
function typeText(type, persistent) {
  if (type === "untyped" && !persistent) return "";
  const name = game.i18n.localize(CONFIG.PF2E.damageRollFlavors?.[type] ?? type);
  return persistent && type !== "bleed" ? game.i18n.format("PF2E.Damage.RollFlavor.persistent", { damageType: name }) : name;
}

/** {kind, text} -> подпись кнопки; формулу посчитать не вышло (text пуст) — «Урон» / «Лечение». */
export function damageCaption({ kind, text }) {
  const name = kind === "damage" ? game.i18n.localize("PF2E.DamageLabel") : L(`chat.kind.${kind}`);
  return text ? `${name}: ${text}` : name;
}

/** Подпись кнопки по ссылке: data-formula уже с подставленными кругом и уровнем. */
export function linkCaption(a) {
  const formula = a.dataset?.formula ?? "";
  const DamageRoll = CONFIG.Dice?.rolls?.find((r) => r.name === "DamageRoll");
  try {
    const instances = formula && !formula.includes("@") && DamageRoll ? new DamageRoll(formula).instances : [];
    if (instances.length) return damageCaption(damageSummary(instances, typeText));
  } catch (e) { console.warn(`${MOD} | damage label`, formula, e); }
  return damageCaption({ kind: /\bhealing\b/.test(formula) ? "healing" : "damage", text: "" });
}

/** Меняем только текст кнопки: значок цели и прочее вложенное остаётся. */
export function setText(button, text) {
  const node = [...button.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
  if (node) node.textContent = text;
  else button.append(text);
}

/** Системная кнопка «Урон» заклинания — с фактической формулой (круг, вариант). Только владельцу: чужой урон pf2e не показывает. */
// ponytail: кнопка атаки заклинанием считается без цели — модификаторы, зависящие от цели, в подпись не попадают (pf2e добавит их при броске)
export async function labelSpellDamage(message, html) {
  const item = message.item;
  if (item?.type !== "spell" || !message.actor?.isOwner) return;
  await null;   // bind прячет кнопки после этого вызова: для скрытых формулу не считаем
  const buttons = [...html.querySelectorAll(SEL.spellDamage)].filter((b) => !b.hidden);
  if (!buttons.length) return;
  let roll = null;
  try { roll = (await item.getDamage())?.template.damage.roll; }
  catch (e) { console.warn(`${MOD} | damage label`, item.name, e); }
  const healing = item.damageKinds?.has("healing"), damage = item.damageKinds?.has("damage");
  const summary = roll?.instances?.length ? damageSummary(roll.instances, typeText) : { kind: !healing ? "damage" : damage ? "both" : "healing", text: "" };
  for (const b of buttons) setText(b, damageCaption(summary));
}

/* ---------- ссылка на проверку: бросает модуль — ссылка гаснет ---------- */

// Спасбросок позже или другими существами: такой текст — и ссылка остаётся живой (ищем по всему описанию).
const REPEAT = new RegExp([
  String.raw`each (round|time|turn)|every (round|turn)|whenever|at the (start|end|beginning) of|(ends?|starts?|begins?) (its|their) turns?`,
  String.raw`\benters?\b|\bentering\b|moves? (into|on|onto|across|adjacent)|comes? within|next (time|creature)|first time|when such creatures|if the \w+ attacks|you and (one|an?|each|the)\b`,
  "кажд(ый|ом) (раунд|ход|раз)|всякий раз|в (начале|конце) (своего|каждого|их|его|её)|(заканчива|начина)(ет|ют) (свой |свои )?ход",
  "вход(ит|ят) в|вошедш|в следующий раз|впервые|(?<![а-яё])вы и(?![а-яё])"
].join("|"), "i");
// область вместе с длительностью: спасбросают и те, кто попадёт в неё позже
const LASTING = /\bsustain(ed)?\b|\buntil\b|for (\d+|one|an?) (round|minute|hour|day)s?\b|поддержива|(?<![а-яё])пока не|в течение|на \d+ (раунд|минут|час|дн|ден|сут)|до (конца|начала)/i;
// ponytail: исключения по slug для того, что по тексту не распознать
const LIVE = new Set([
  "daydream-trance",       // испытание Воли — своё, при попытке прекратить транс, а не цели при использовании
  "speak-to-inner-evils"   // испытание Воли — самого автора при критическом провале цели
]);
export const plain = (s) => String(s ?? "").replace(/@UUID\[[^\]]*\](\{([^}]*)\})?/g, "$2").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

/** Чистая: спасбросок по этой способности бросают позже или другие существа (по тексту, длительности и области). */
export function savesLater(item, on, cardText = "") {
  const s = item?.system, text = [s?.description?.value, item?.flags?.babele?.originalPayload?.description, cardText].map(plain).join(" ");   // перевод и оригинал: фразы выше точнее по-английски
  if (LIVE.has(item?.slug ?? s?.slug) || REPEAT.test(text)) return true;
  const area = on?.targets === "area" || !!s?.area || !!on?.zone;
  return area && (!!s?.duration?.value || !!s?.duration?.sustained || LASTING.test(text));
}

/** Чистая: статистики, чей бросок по этой карточке делает модуль; пусто — ссылки живые. targets — сколько строк целей ему есть бросать. */
export function automatedStats({ use, item, mode = "auto", toolbelt = false, held = false, targets = 0, text = "" }) {
  const on = use?.rule?.onUse, ch = on?.challenge ?? on?.check;
  if (!ch?.statistic || use.state?.yielded || use.state?.awaitingActions || held || mode === "off" || !targets) return [];
  if (item?.system?.actionType?.value === "passive" || item?.system?.traits?.value?.includes("aura")) return [];
  if (ch.roll === "system" || (toolbelt && !isCheck(ch))) return [];   // бросает система или Toolbelt
  if (on.targets === "area" && !use.state?.area) return [];
  if (savesLater(item, on, text)) return [];
  return [ch.statistic].flat();
}

/** Чистая: какие ссылки @Check гасить. Две ссылки одной статистики (какую бросает модуль — неизвестно) и выбор из нескольких статистик — живые. */
export function checksToQuench(links, stats) {
  const found = stats.map((stat) => links.filter((a) => a.dataset.pf2Check === stat));
  if (stats.length > 1 && found.flat().length > 1) return [];
  return found.filter((same) => same.length === 1).flat();
}

/** Чистая: ключи целей, у которых на карточке есть строка (как rows в chat.buildViewModel). */
function rowKeys(use) {
  const area = use.rule.onUse.targets === "area";
  return new Set([
    ...(use.state?.area?.keys ?? (area ? [] : (use.targets ?? []).filter((t) => !t.far).map((t) => t.key))),
    ...Object.keys(use.state?.challenge?.results ?? {})
  ]);
}

export async function quenchChecks(message, html) {
  const use = message.flags?.[MOD]?.use, on = use?.rule?.onUse, ch = on?.challenge ?? on?.check;
  const links = ch ? [...html.querySelectorAll("a.inline-check[data-pf2-check]")].filter((a) => !a.closest(".pf2e-automato")) : [];
  if (!links.length || modeOf("links") === "off") return;
  const rows = rowKeys(use);
  const targets = (await saves.challengeTargets(message)).filter(({ key, token }) => rows.has(key) && token?.actor
    && (use.state?.challenge?.results?.[key] || !(ch.immunity && hasImmunity(token.actor, ch.immunity, use.actor)))).length;
  // сообщение активации без origin: message.item нет — предмет берём из снимка
  const item = message.item ?? (use.item?.uuid ? fromUuidSync(use.item.uuid) : null);
  // своя задача во вкладке «Ход» — ссылка гаснет и при бросках Toolbelt
  const toolbelt = S.get("useToolbeltTargetHelper") && toolbeltTargetHelper().checks && !tasksOf(message, game.user).some((t) => t.type === "save");
  const stats = automatedStats({ use, item, mode: modeOf("challenge"), toolbelt,
    held: isCounterGate(message), targets, text: html.querySelector(".card-content")?.textContent });
  for (const a of checksToQuench(links, stats)) {
    a.querySelector("[data-pf2-repost]")?.remove();
    // Alt бросает и по погашенной: savesLater судит по тексту и может ошибиться, единственный путь к броску пропасть не должен
    dim(a, L("chat.rollAutomated"), true, false).addEventListener("click", (ev) => { if (ev.altKey) a.click(); });
  }
}

/** Перенести кнопки под блок спасбросков модуля (вызывает chat.mjs после вставки блока). Пока не у всех целей есть итог —
 *  урон (свой и системный у заклинания) скрыт: одна кнопка в один момент, «спасброски → урон». */
export function placeUnder(html, anchor) {
  const box = html.querySelector(".paf-damage-box");
  const at = anchor?.nextElementSibling?.matches?.(".paf-path") ? anchor.nextElementSibling : anchor;   // строка пути — над кнопкой урона
  if (box && anchor) at.after(box);
  const sys = html.querySelector(SEL.spellDamage)?.closest(".spell-button");   // системная «Бросить урон» заклинания — тоже под спасброски
  if (sys && anchor) at.after(sys);
  // шаг спасбросков пройден (у всех целей итог) — кнопка спасброска pf2e больше не нужна; пока ждём — через неё бросают вручную / Toolbelt
  if (anchor?.dataset?.resolved === "true" && Number(anchor.dataset.rows) > 0) for (const b of html.querySelectorAll(SEL.spellSave)) b.hidden = true;
  if (anchor?.dataset?.resolved !== "false") return;
  if (box) box.hidden = true;
  for (const b of html.querySelectorAll(SEL.spellDamage)) b.hidden = true;
}

// подписи степеней: перевод pf2e и английские («Critical Failure») — описание бывает и непереведённым
const degreeNames = () => DEGREES.map((k) => [game.i18n.localize(`PF2E.Check.Result.Degree.Check.${k}`), k.replace(/([A-Z])/g, " $1")]);
const labelOf = (a) => a.closest("p, li")?.querySelector("strong, b")?.textContent ?? "";
/** Чистая: степени абзацев «As failure …» без своей ссылки урона наследуют продолжительный урон названной степени (Silk Bracelet: «Крит. провал: как провал, и …»).
 *  paras: [{degree, ref (степень, на которую ссылается, или null), link (в абзаце своя ссылка урона)}]. */
export function inheritDegrees(degrees, paras) {
  const out = new Set(degrees);
  for (let more = true; more;) {
    more = false;
    for (const p of paras) if (p.ref != null && !p.link && out.has(p.ref) && !out.has(p.degree)) { out.add(p.degree); more = true; }
  }
  return [...out];
}
const REF = /^\W*as (critical success|success|failure|critical failure)\b/i;
/** Степени абзацев ссылок (с наследованием «As …»); хоть одна ссылка без метки степени — null (накладывать всем). */
function degreesOf(links) {
  const names = degreeNames(), ds = links.map((l) => degreeOfLabel(labelOf(l), names));
  if (ds.includes(null)) return null;
  const root = links[0]?.closest(".chat-card, .message-content") ?? links[0]?.ownerDocument;
  const paras = [...(root?.querySelectorAll?.("p, li") ?? [])].flatMap((p) => {
    const lab = p.querySelector("strong, b")?.textContent ?? "", degree = degreeOfLabel(lab, names), m = REF.exec(p.textContent.trim().slice(lab.length));
    return degree == null ? [] : [{ degree, ref: m ? degreeOfLabel(m[1], names) : null, link: !!p.querySelector(SEL.damageRoll) }];
  });
  return inheritDegrees([...new Set(ds)], paras);
}

/** У активного ГМа: наложить продолжительный урон целям карточки (по итогу испытания, если абзац помечен степенью). */
// ponytail: «вы получаете» (урон себе) не отличаем — накладываем целям карточки; ГМ снимет вручную
export async function applyInline(messageId, spec, degrees, tokenUuids = []) {
  const msg = game.messages.get(messageId);
  if (!msg) throw new Error(`нет сообщения ${messageId}`);
  const use = msg.flags?.[MOD]?.use, results = use?.state?.challenge?.results ?? {};
  const challenge = !!use?.rule?.onUse?.challenge;
  // цели: испытания модуля; иначе снимка карточки; иначе нажавшего
  let list = challenge ? (await saves.challengeTargets(msg)).map((t) => ({ key: t.key, token: t.token, name: t.token?.name, r: results[t.key] })) : [];
  if (!list.length) {
    const uuids = (use?.targets ?? []).filter((t) => !t.far).map((t) => t.uuid).filter(Boolean);
    list = (uuids.length ? uuids : tokenUuids).map((u) => fromUuidSync(u)).filter(Boolean).map((d) => ({ key: d.id, token: d, name: d.name }));
  }
  const plan = planPersistent(list, degrees, challenge);
  const applied = [];
  for (const t of plan.apply) {
    const actor = t.token?.actor;
    if (!actor) continue;
    const r = await applyPersistent(actor, spec, { key: `${messageId}:${t.key}:pers:${spec.formula}:${spec.damageType}` });   // ключ — повторное нажатие не дублирует
    if (r.op === "created") applied.push(t.name);
  }
  return { applied, waiting: plan.waiting.map((t) => t.name) };
}

async function onPersistent(message, pers, degrees) {
  const tokens = [...(game.user.targets ?? [])].map((t) => t.document.uuid);   // запасные цели — нажавшего
  const res = await callGM("applyInlinePersistent", message.id, pers, degrees, tokens);
  if (!res?.ok) return;
  const { applied, waiting } = res.result;
  if (waiting.length) ui.notifications.warn(L("chat.persistent.waiting", { names: waiting.join(", ") }));
  if (applied.length) ui.notifications.info(L("chat.persistent.done", { names: applied.join(", ") }));
  else if (!waiting.length) ui.notifications.warn(L("chat.persistent.none"));
}

/** Ссылки, чей урон наносит само правило, гасим: клик дал бы второй путь к тому же урону (а в basic-damage — ложную связь с карточкой). У всех зрителей. */
function quench(html, skip) {
  for (const a of html.querySelectorAll(SEL.damageRoll)) if (coveredByRule(a.dataset.damageRoll, skip)) dim(a, L("chat.dealt"));
}
/** Ссылка гасится заглушкой; hidden — сама ссылка остаётся в DOM скрытой (кнопка «Урон» шлёт ей клик). */
function dim(a, tip, hidden = false, strike = true) {
  const s = document.createElement("span");
  s.className = "inline-roll paf-dealt";
  s.innerHTML = a.innerHTML;
  s.dataset.tooltip = tip;
  s.style.cssText = `opacity:.6;cursor:help${strike ? ";text-decoration:line-through" : ""}`;
  a.replaceWith(s);
  if (hidden) { a.hidden = true; s.after(a); }
  return s;
}

function bind(message, html) {
  const use = message.flags?.[MOD]?.use;
  const skip = dealtBy(use);
  if (skip.size) quench(html, skip);
  quenchChecks(message, html).catch((e) => console.error(`${MOD} | quench checks`, e));   // у всех, включая ведущего
  labelSpellDamage(message, html).catch((e) => console.error(`${MOD} | damage label`, e));
  const ctxType = message.flags?.pf2e?.context?.type;
  if (USE_TYPES.has(ctxType) && hidesSpellDamage(use, message.item, { ...dealModes(), macro: modeOf("macro") }, { cast: kindOf(castOrigin(message)) === "cast", spiritYielded: paHas(SPIRIT_LINK) })) {
    for (const b of html.querySelectorAll(SEL.spellDamage)) b.hidden = true;
  }
  if (pendingActions(message)) for (const a of html.querySelectorAll(`${SEL.damageRoll}, ${SEL.effectArea}`)) dim(a, L("chat.chooseFirst"), false, false);   // у всех: урон и область — после числа действий
  if (!message.item || !message.actor?.isOwner || !USE_TYPES.has(ctxType) || isCounterGate(message)) return;   // удержано/сорвано контрзаклинанием: кнопок «Урон»/«Разместить» нет
  if (pendingActions(message)) return;   // сначала число действий: системные кнопки скрывает variable-cast, своих не добавляем
  const card = html.querySelector(".chat-card");
  placeAreaButton(html, card, message.item);
  attackOrder(message, html);
  // порядок «область → спасброски → урон», одна кнопка в один момент. Ждём области у правила «область» и у заклинания с областью
  // (не у предмета с @Template в тексте: там область бывает альтернативой одной цели), кроме заклинаний «1 to 3» (область — не при каждом сотворении).
  const item = message.item, yielded = !!use?.state?.yielded;
  const areaRule = use?.rule?.onUse?.targets === "area" && !yielded;
  const variable = isVariableTime(item.system?.time?.value);
  const gated = areaRule || (!!html.querySelector(SEL.spellTemplate) && !variable && !yielded);
  const rolls = rollsOf(message), regionUuid = use?.state?.area?.regionUuid;
  // регион стоит сейчас — «Разместить» не нужна; удалили — кнопка возвращается (поставить заново: цели заменятся). Шаг пройден, если область
  // ставили или по карточке уже есть броски — удаление шаблона после бросков не откатывает карточку к «Разместить»
  const placedNow = areaRule ? !!(regionUuid && fromUuidSync(regionUuid)) : regionOf(message.id);
  const placedEver = areaRule ? !!regionUuid : placedNow || rolls.any > 0;
  const tpl = [...html.querySelectorAll(`${SEL.spellTemplate}, .paf-area-box`)];
  if (placedNow || use?.state?.area?.closed) for (const b of tpl) b.hidden = true;   // closed: модуль сам убрал мгновенную область — размещать заново нечего
  else if (tpl.length && !placedEver) {
    const first = html.querySelector(SEL.spellSave) ?? html.querySelector(SEL.spellDamage);
    const place = tpl[0].closest(".spell-button, .message-buttons") ?? tpl[0];
    if (first && !place.contains(first) && first.compareDocumentPosition(place) & Node.DOCUMENT_POSITION_FOLLOWING) (first.closest(".spell-button") ?? first).before(place);
    if (gated) {
      for (const b of html.querySelectorAll(`${SEL.spellDamage}, ${SEL.spellSave}`)) b.hidden = true;
      for (const a of card?.querySelectorAll(SEL.damageRoll) ?? []) if (isDamageLink(a)) dim(a, L("chat.afterArea"));   // урон — после области, ссылка не обходит порядок
      return;
    }
  }
  if (asking.has(message.id)) for (const b of html.querySelectorAll(SEL.spellDamage)) b.hidden = true;   // сначала число действий (variable-cast)
  // урон заклинания брошен — шаг пройден; кроме повторных бросков с той же карточки (поддерживаемые, атаки по нескольким целям)
  if (item.type === "spell" && spellDamageDone({ damages: rolls.damages.length, sustained: !!item.system?.duration?.sustained, multiAttack: !!html.querySelector(ATTACK_SEL) && multiTarget(item.system?.target?.value) }))
    for (const b of html.querySelectorAll(SEL.spellDamage)) b.hidden = true;
  if (html.querySelector(`.paf-damage-box, ${SEL.anyDamageButton}`)) return;   // своя кнопка урона у системы (заклинание) — не дублируем
  const types = new Set(Object.keys(CONFIG.PF2E?.damageTypes ?? {}));
  const pers = modeOf("apply") === "off" ? () => null : (a) => { const p = persistentOf(a.dataset?.formula, types); return p && { ...p, text: `${p.formula} ${typeText(p.damageType, false)}` }; };   // apply off — модуль не накладывает: обычный бросок pf2e
  // формулу system.damage расходника (Зелье исцеления: 1d8 лечения) pf2e бросает сам при «Использовать» — кнопка «Урон» была бы вторым путём (двойное лечение)
  const own = item.type === "consumable" && item.system?.damage?.formula ? coreFormula(item.system.damage.formula) : null;
  const links = [...(card?.querySelectorAll(SEL.damageRoll) ?? [])].filter((a) => {
    if (!own || coreFormula(a.dataset?.damageRoll || a.dataset?.formula) !== own) return true;
    if (html.contains(a)) dim(a, L("chat.onConsume"));
    return false;
  });
  const all = damageButtons(links, linkCaption, skip, pers, (formula) => L("chat.persistent.button", { formula }));
  // брошенная формула — её шаг пройден (у не-заклинаний формулы независимы: «6d8, затем 3d8 каждый ход» — прячем только брошенную)
  const done = new Set(rolls.damages.map((m) => rolledCore(m.rolls?.[0])));
  const isDone = (x) => !x.pers && done.has(coreFormula(x.a.dataset?.damageRoll || x.a.dataset?.formula));
  // одна кнопка — один путь: ссылки с кнопкой гасим (клик по ссылке дал бы второй бросок / ложную связь с карточкой).
  // html ещё не в документе (renderChatMessageHTML) — проверка по html, не isConnected
  for (const x of all) for (const a of x.links) if (html.contains(a)) dim(a, L(isDone(x) ? "chat.damageRolled" : "chat.byButton"), true);
  const list = all.filter((x) => !isDone(x));
  if (!list.length) return;
  const box = document.createElement("div");
  box.className = "message-buttons paf-damage-box";
  for (const { a, links, pers: p, label } of list) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (p) b.dataset.pafPersistent = "";   // накладывается сколько угодно раз — не шаг вкладки «Ход»
    b.addEventListener("click", (ev) => {
      ev.preventDefault();
      if (p) return void onPersistent(message, { formula: p.formula, damageType: p.damageType }, degreesOf(links));
      const { shiftKey, ctrlKey, altKey, metaKey } = ev;
      a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey, ctrlKey, altKey, metaKey }));
    });
    box.append(b);
  }
  const anchor = html.querySelector(".pf2e-automato details.paf-challenge");
  if (anchor) { anchor.after(box); placeUnder(html, anchor); }   // блок модуля уже вставлен (шаблон в кэше): «спасброски → урон» — здесь
  else (html.querySelector(".message-buttons") ?? card).after(box);
}

/** Кнопка «Разместить …» для области из инлайн-ссылки (@Template → a.effect-area) — у импульсов, действий, расходников; у заклинания с областью
 *  своя кнопка pf2e (spell-template) — не дублируем. Клик — тот же клик по ссылке: pf2e ставит регион с messageId и origin карточки. Ссылку гасим (один путь). */
function placeAreaButton(html, card, item) {
  // варианты pf2e с областью (Heal: только за 3 действия) — кнопку даёт система у такого варианта; у прочих (Falling Stars) область лишь в тексте
  const base = item?.original ?? item;
  if (!card || html.querySelector(`${SEL.spellTemplate}, .paf-area-box`) || Object.values(base?._source?.system?.overlays ?? {}).some((o) => o?.system?.area)) return;
  const a = card.querySelector(SEL.effectArea);
  if (!a) return;
  const box = document.createElement("div");
  box.className = "message-buttons paf-area-box";
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = game.i18n.format("PF2E.Item.Spell.MeasuredTemplate.Place", { area: a.textContent.trim() });   // подпись как у кнопки заклинания pf2e
  b.addEventListener("click", (ev) => { ev.preventDefault(); a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  box.append(b);
  card.after(box);   // над блоком спасбросков модуля (он дописывается в конец сообщения)
  dim(a, L("chat.byButton"), true);
}

/* ---------- заклинание с атакой: одна кнопка в один момент — атака, потом урон ---------- */

const ATTACK_SEL = "button[data-action='spell-attack'], button[data-action='spell-attack-2'], button[data-action='spell-attack-3']";
const hitOf = (m) => { const d = m.rolls?.[0]?.options?.degreeOfSuccess; const o = m.flags?.pf2e?.context?.outcome; return Number.isInteger(d) ? d >= 2 : o === "success" || o === "criticalSuccess"; };

/** Чистая: что прятать на карточке заклинания с атакой. До попадания — урона нет; после броска урона (или после атаки по единственной цели) — атак нет. */
export function attackStage({ attacks, hits, damages, multi, unknown = 0 }) {
  return { hideDamage: hits === 0 && !unknown, hideAttack: damages > 0 || (attacks > 0 && !multi) };
}

/** Чистая: цель заклинания допускает несколько существ («1 or 2 creatures», «up to 3», «2 существа»). */
export const multiTarget = (text) => /(\d+)\s*(?:or|или|to|до|-|–)\s*\d+/i.test(String(text ?? "")) || (String(text ?? "").match(/\d+/g) ?? []).some((n) => Number(n) > 1);

/** Броски этой карточки: после неё, тот же предмет (origin.uuid), до следующей карточки этого предмета. */
export function rollsOf(message, all = game.messages.contents) {
  const uuid = message.flags?.pf2e?.origin?.uuid, i = all.findIndex((m) => m.id === message.id);
  const out = { attacks: [], damages: [], any: 0 };
  if (!uuid || i < 0) return out;
  for (const m of all.slice(i + 1)) {
    if (m.flags?.pf2e?.origin?.uuid !== uuid) continue;
    const t = m.flags?.pf2e?.context?.type;
    if (isCard(m)) break;   // следующая карточка того же предмета — дальше чужие броски
    if (t) out.any++;   // любой бросок по карточке: спасбросок, проверка, атака, урон
    if (t === "attack-roll") out.attacks.push(m);
    else if (t === "damage-roll") out.damages.push(m);
  }
  return out;
}

function attackOrder(message, html) {
  if (message.item?.type !== "spell" || !html.querySelector(ATTACK_SEL)) return;
  // «Spell Attack» pf2e бросил бы атаку против КБ: у заклинаний-манёвров бросок — кнопки манёвров модуля (builtin/maneuver.mjs), против Рефлекса/Стойкости
  if (maneuversOf(message.item).length) return void html.querySelectorAll(ATTACK_SEL).forEach((b) => { b.hidden = true; });
  const { attacks, damages } = rollsOf(message);
  // степень неизвестна (нет цели или КБ) — «Урон» не прячем, иначе он не появится никогда
  const unknown = attacks.filter((m) => !Number.isInteger(m.rolls?.[0]?.options?.degreeOfSuccess)).length;
  const st = attackStage({ unknown, attacks: attacks.length, hits: attacks.filter(hitOf).length, damages: damages.length, multi: multiTarget(message.item.system?.target?.value) });
  if (st.hideDamage) for (const b of html.querySelectorAll(SEL.spellDamage)) b.hidden = true;
  if (st.hideAttack) for (const b of html.querySelectorAll(ATTACK_SEL)) b.hidden = true;
}

/** Карточка использования предмета (не бросок): заклинание, эффект на себя, карточка действия / расходника. */
export const isCard = (m) => { const t = m.flags?.pf2e?.context?.type; return t === "spell-cast" || t === "self-effect" || (!t && !!m.item); };

const coreOne = (f) => String(f ?? "").replace(/\[[^\]]*\]/g, "").replace(/[\s{}()]/g, "").toLowerCase();
/** Чистая: части формулы ссылки урона без типов и скобок, как множество («{6d8[fire],2d6[cold]}» -> «2d6|6d8»). */
export const coreFormula = (f) => String(f ?? "").trim().replace(/^\{|\}$/g, "").replace(/\[[^\]]*\]/g, "").split(",").map(coreOne).filter(Boolean).sort().join("|");
/** Чистая: то же для брошенного урона — по выражениям частей (instances[].head.expression): formula у pf2e с переведённым типом («6d8 огонь»). */
export const rolledCore = (roll) => (roll?.instances?.length ? roll.instances.map((i) => coreOne(i.head?.expression ?? i.formula)).filter(Boolean).sort().join("|") : coreFormula(roll?.formula));

/** Чистая: прятать «Урон» заклинания после броска. Не прячем, где урон с той же карточки бросают повторно: поддерживаемые заклинания
 *  (Floating Flame, Whirlwind) и атаки по нескольким целям (урон на каждую цель). */
export const spellDamageDone = ({ damages, sustained, multiAttack }) => damages > 0 && !sustained && !multiAttack;

/** Регион pf2e, размещённый с этой карточки (flags.pf2e.messageId), есть на какой-либо сцене. */
const regionOf = (id) => game.scenes.some((s) => s.regions.some((r) => r.flags?.pf2e?.messageId === id));

/** Бросок (создан или удалён) — перерисовать его карточку (кнопки меняются по ходу): последнюю карточку того же предмета не позже броска. */
function refreshCard(m) {
  const t = m.flags?.pf2e?.context?.type, uuid = m.flags?.pf2e?.origin?.uuid, at = m.timestamp ?? Infinity;
  if (!uuid || !t || isCard(m)) return;
  const card = game.messages.contents.findLast((x) => x.id !== m.id && (x.timestamp ?? 0) <= at && x.flags?.pf2e?.origin?.uuid === uuid && isCard(x));
  if (card) ui.chat?.updateMessage?.(card);
}

/** Ссылка «#Recharge» гасится только на карточке, где перезарядку уже бросил модуль (limitMarks.rc_*, builtin/impulse-gate): второй бросок сбил бы счёт. Вне боя и при mode.limits=off метки нет — ссылка живая. */
export function quenchRecharge(message, html) {
  if (!Object.keys(message.flags?.[MOD]?.limitMarks ?? {}).some((k) => k.startsWith("rc_"))) return;
  for (const a of html.querySelectorAll("a.inline-roll, a[data-formula]")) if (RECHARGE.test(a.dataset?.flavor ?? "")) dim(a, L("chat.rechargeAuto"));
}

export function init() {
  Hooks.on("renderChatMessageHTML", quenchRecharge);
  Hooks.on("renderChatMessageHTML", bind);
  Hooks.on("createChatMessage", refreshCard);
  Hooks.on("deleteChatMessage", refreshCard);
  // регион с карточки предмета без правила «область» — перерисовать карточку (кнопки шага области)
  const regionCard = (r) => { const id = r.flags?.pf2e?.messageId, m = id && game.messages.get(id); if (m) ui.chat?.updateMessage?.(m); };
  Hooks.on("createRegion", regionCard);
  Hooks.on("deleteRegion", regionCard);
}
