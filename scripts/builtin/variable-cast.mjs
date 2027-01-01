// Заклинания с переменным временем («1 to 3», «1 or 2», «2 or 3»): pf2e не спрашивает число действий и не кладёт `item:cast:actions:N`
// (glyph «1 - 3» не входит в 1|2|3, pf2e.mjs:53322; у Силового залпа нет overlays/правил). Число действий — всегда в окне модуля, сразу после
// сотворения (ячейка уже потрачена ОДИН раз самой системой). Состояние — в сообщении: castTargets без cast.actions = «не выбрано», на карточке кнопка.
// Выбор пишется одним update: castTargets, use.targets, cast.actions, awaitingActions, origin.rollOptions += `origin:item:cast:actions:N`. Для «снарядов по числу действий» (Силовой залп) — распределение по целям и один бросок урона на цель.
import { L, MOD, callGM, damageLabel, flagPath, isActiveGM, queue, useTargetOverride } from "../util.mjs";
import { isLeader } from "../leader.mjs";
import { isCounterGate } from "../hold.mjs";
import { inRange } from "../range.mjs";
import { modeOf } from "../settings.mjs";
import { cardButton } from "../card.mjs";
import { EXTERNAL } from "../compat.mjs";
import { askHere, castOrigin, esc, targetsCreature } from "./lib.mjs";
import { seenName } from "../reaction-hint.mjs";

const CHOICES = {
  "1 to 3": [1, 2, 3], "1 3": [1, 2, 3], "1 до 3": [1, 2, 3],
  "1 or 2": [1, 2], "1 или 2": [1, 2],
  "2 or 3": [2, 3], "2 или 3": [2, 3]
};
/** Слаги заклинаний «столько снарядов, сколько действий» (Magic Missile — старое название, оба в pf2e). */
export const MISSILE_SLUGS = new Set(["force-barrage", "magic-missile"]);

const CAST = "origin:action:slug:cast-a-spell";

/** Сообщения, по снарядам которых в этой вкладке идёт распределение и бросок: «Бросить урон» pf2e скрыта (damage-button) — это был бы второй путь. */
export const asking = new Set();

/** Чистая: сообщение сотворения (origin) переменного заклинания, число действий которого ещё спросят (use.mjs ставит state.awaitingActions). */
export const asksActions = (origin, time) => origin?.type === "spell" && !!origin.rollOptions?.includes(CAST) && !!actionChoices(time);

/** Чистая: допустимые числа действий по system.time.value или null (время не переменное). */
export const actionChoices = (time) => CHOICES[String(time ?? "").trim().toLowerCase().replace(/[-–—]/g, " ").replace(/\s+/g, " ")] ?? null;

/** Чистая: у заклинания варианты pf2e по числу действий (overlays с time: Heal, Harm, Qi Blast…) — число выбирают кнопкой варианта на карточке, своё окно не нужно. */
export const pf2eVariants = (spell) => Object.values(spell?._source?.system?.overlays ?? {}).some((o) => o?.system?.time?.value);

/** Чистая: вариант выбран кнопкой. Само по себе origin.variant есть и у невыбранного: усиленному сотворению pf2e пишет { overlays: [] }. */
export const pickedVariant = (origin) => !!origin?.variant?.overlays?.length;

/** Чистая: число действий выбранного варианта pf2e (origin:item:cast:actions:N); 0 — вариант не выбран или время не 1–3 («2 rounds»). */
export const variantActions = (origin) => (origin?.variant ? Number(origin.rollOptions?.map((o) => /^origin:item:cast:actions:([123])$/.exec(o)?.[1]).find(Boolean) ?? 0) : 0);

/** Чистая: снарядов всего = действия × (1 + по одному на каждые 2 ранга выше базового: «+2 — ещё снаряд за действие»). */
export const missileCount = (actions, castRank, baseRank = 1) => actions * (1 + Math.max(0, Math.floor(((castRank ?? baseRank) - baseRank) / 2)));

/** Чистая: поровну по кругу: (5, 2) -> [3, 2]. */
export const evenSplit = (total, n) => Array.from({ length: n }, (_, i) => Math.floor(total / n) + (i < total % n ? 1 : 0));

/** Чистая: распределение корректно — целые >= 0 с суммой total. */
export const validSplit = (counts, total) => counts.every((c) => Number.isInteger(c) && c >= 0) && counts.reduce((a, b) => a + b, 0) === total;

/** Чистая: формула урона одного снаряда -> суммарная формула n снарядов в одну цель (складываются в один бросок). */
export function scaleFormula(formula, n) {
  const f = String(formula ?? "").trim();
  const m = /^(\d+)d(\d+)(?:\s*\+\s*(\d+))?$/.exec(f);
  if (m) return `${m[1] * n}d${m[2]}${m[3] ? `+${m[3] * n}` : ""}`;
  return Array(n).fill(f).join(" + ");
}

export const askActions = (name, choices) => askHere(name, `<p>${L("builtin.cast.prompt", { name: esc(name) })}</p>`, choices.map((n) => ({ id: String(n), label: L(`builtin.cast.act.${n}`) })));

/** Имя цели (документ токена или {uuid, name}) так, как его видит этот пользователь. */
const nameOf = (t) => seenName(t.playersCanSeeName === undefined ? fromUuidSync(t.uuid) ?? t : t);
/** Имена списком; несколько скрытых различаются номером. */
function namesOf(targets) {
  const names = targets.map(nameOf), unknown = L("reactions.unknown");
  let n = 0;
  return names.filter((x) => x === unknown).length < 2 ? names : names.map((x) => (x === unknown ? `${x} ${++n}` : x));
}

/** Чистая: строка под полями распределения и можно ли выпускать. */
export function splitStatus(counts, total) {
  const left = total - counts.reduce((a, b) => a + b, 0), ok = validSplit(counts, total);
  if (!counts.every((c) => Number.isInteger(c) && c >= 0)) return { ok, text: L("builtin.cast.splitBad") };
  return { ok, text: L(left < 0 ? "builtin.cast.splitOver" : "builtin.cast.splitLeft", { n: Math.abs(left) }) };
}

/** Ввод в окне распределения: строка остатка и доступность кнопки. */
export function onSplitInput(event) {
  const form = event.target?.closest?.("form"), box = form?.querySelector(".paf-split");
  if (!box) return;
  const { ok, text } = splitStatus([...box.querySelectorAll("input")].map((i) => Number(i.value)), Number(box.dataset.total));
  form.querySelector(".paf-split-left").textContent = text;
  form.querySelector('button[data-action="ok"]').disabled = !ok;
}
/** На элементе самого окна: открепление переносит окно в другой document. Хук срабатывает и в вкладке ГМа, где окно открыл sharedDialog. */
export function bindSplit(_app, element) {
  if (element.querySelector?.(".paf-split")) element.addEventListener("input", onSplitInput);
}
globalThis.Hooks?.on?.("renderDialogV2", bindSplit);

/** Окно не закрывается на неверной сумме (кнопка недоступна); закрыли — отмена (null). */
async function askSplit(name, targets, total) {
  const even = evenSplit(total, targets.length), id = `paf-split-${Math.random().toString(36).slice(2, 8)}`;
  const names = namesOf(targets);
  const rows = targets.map((_, i) => `<div class="form-group"><label for="${id}-${i}">${esc(names[i])}</label><input type="number" id="${id}-${i}" name="t${i}" min="0" max="${total}" step="1" value="${even[i]}"></div>`).join("");
  const res = await askHere(name, `<p>${L("builtin.cast.split", { total })}</p><div class="paf-split" data-total="${total}">${rows}</div><p class="paf-split-left" role="status">${splitStatus(even, total).text}</p>`,
    [{ id: "ok", label: L("builtin.cast.roll", { n: total }) }]);
  if (!res) return null;
  const next = targets.map((_, i) => Number(res.form?.[`t${i}`]));
  return validSplit(next, total) ? next : null;
}

/** Чистая: правка ещё не созданного сообщения урона — цель в контексте и подпись снарядов. pf2e для не-атак цель в контекст не кладёт
 *  (pf2e.mjs:18420), а читает её ChatMessagePF2e.target (pf2e.mjs:29357: flags.pf2e.context.target.token = UUID токена) и pf2e-toolbelt. */
export function targetPatch(msg, t, n) {
  if (!t) return null;
  const target = { actor: t.actor.uuid, token: t.uuid };
  return {
    flavor: `${msg.flavor ?? ""}<p>${L("builtin.cast.volley", { n, target: esc(t.name) })}</p>`,
    ...(msg.flags?.pf2e?.context ? { "flags.pf2e.context.target": target, "flags.pf2e.target": target } : {}),
    // toolbelt (targetHelper) уже записал сюда все цели пользователя и читает свой флаг раньше context.target
    ...(msg.flags?.["pf2e-toolbelt"]?.targetHelper?.targets ? { "flags.pf2e-toolbelt.targetHelper.targets": [t.uuid] } : {})
  };
}

/** Один бросок урона заклинания с подменённой (в памяти) формулой. spell.rollDamage возвращает DamageRoll, а сообщение pf2e создаёт само
 *  внутри (DamagePF2e.roll) -> подписываем его в preCreateChatMessage. Формулу pf2e разбирает синхронно (loadVariant / getDamage до первого await),
 *  поэтому возвращаем её сразу после вызова: подмена не переживёт prepareData актёра и не наложится на соседний бросок.
 *  Умножается только system.damage; добавка усиления (heightening.damage) не масштабируется — см. rollMissiles (при ней бросаем по одному). */
async function rollScaled(spell, castRank, n, target) {
  const sets = [spell.system.damage, spell._source?.system?.damage].filter(Boolean);   // variant строится из _source (loadVariant -> toObject)
  const saved = sets.map((d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.formula])));
  for (const d of sets) for (const v of Object.values(d)) v.formula = scaleFormula(v.formula, n);
  const el = document.createElement("div");
  el.dataset.castRank = String(castRank);
  const sign = (msg) => {
    const pf = msg.flags?.pf2e;
    if (!msg.isAuthor || pf?.context?.type !== "damage-roll" || pf.origin?.uuid !== spell.uuid) return;
    Hooks.off("preCreateChatMessage", sign);
    const patch = targetPatch(msg, target, n);
    if (patch) msg.updateSource(patch);
  };
  Hooks.on("preCreateChatMessage", sign);
  let roll;
  try { roll = spell.rollDamage({ target: el }); }
  finally { sets.forEach((d, i) => { for (const [k, f] of Object.entries(saved[i])) d[k].formula = f; }); }
  try { return await roll; }
  finally { Hooks.off("preCreateChatMessage", sign); }
}

/** Исходное заклинание карточки (не вариант: у варианта pf2e нет overlays). */
export const spellOf = (message, origin = castOrigin(message)) => (origin?.uuid && fromUuidSync(origin.uuid)) || (message.item?.original ?? message.item) || null;

/** preCreateChatMessage (только на вкладке, создающей сообщение): снимок целей каста; он же — метка «число действий ещё не выбрано». */
export function snapTargets(message) {
  const origin = castOrigin(message);
  const own = message.flags?.[MOD];
  if ((own?.castTargets && own.cast?.actions) || origin?.type !== "spell" || !actionChoices(spellOf(message, origin)?.system?.time?.value)) return;   // выбранное до траты уже записано
  const targets = useTargetOverride.get(message.item?.actor?.uuid) ?? game.user.targets ?? [];   // активация «на себя»
  message.updateSource({ [flagPath("castTargets")]: [...targets].map((t) => (t.document ?? t).uuid) });
}

/** Число действий по сообщению ещё не выбрано -> { spell, choices, origin } | null. Вариант не по числу действий (стихии Elemental Breath) выбором не считается. */
export function pendingActions(message) {
  const f = message?.flags?.[MOD];
  if (!f?.castTargets || f.cast?.actions || modeOf("actions") === "off") return null;
  const origin = castOrigin(message);
  if (origin?.type !== "spell" || !origin.rollOptions?.includes(CAST)) return null;
  const spell = spellOf(message, origin), choices = actionChoices(spell?.system?.time?.value);
  return !choices || (pickedVariant(origin) && pf2eVariants(spell)) ? null : { spell, choices, origin };
}

// Где по структуре не понять (сказано только в описании): история за 1 действие — только на себя; поучение за 3 — все в эманации.
const NO_TARGET = new Set(["the-four-hunters:1", "ibexs-harvest:3"]);
const COUNTED = /^\s*(\d|one |two |three |up to |до \d)/i;   // «1 living creature per action» — цели выбирают и внутри области
const VS = [[/^vs\.?\s*living$/i, "builtin.cast.vsLiving"], [/^vs\.?\s*undead$/i, "builtin.cast.vsUndead"]];

const DICE = /^(?:(\d+)d(\d+)(?:\+(\d+))?|(\d+))$/;
const dice = (formula) => {
  const m = DICE.exec(String(formula ?? "").replace(/\s/g, ""));
  return m && { n: +(m[1] ?? 0), faces: +(m[2] ?? 0), flat: +(m[3] ?? m[4] ?? 0) };
};
/** Чистая: формула на круге каста (steps шагов повышения) -> {n, faces, flat} | null; число без кубов — n = faces = 0. */
function diceAt(formula, step, steps) {
  const f = dice(formula), h = steps ? dice(step) : null;
  if (!f || (h?.n && h.faces !== f.faces)) return null;
  return { n: f.n + steps * (h?.n ?? 0), faces: f.faces, flat: f.flat + steps * (h?.flat ?? 0) };
}
const text = ({ n, faces, flat }) => (n ? `${n}d${faces}${flat ? `+${flat}` : ""}` : String(flat));
/** Чистая: круг каста -> шаги повышения (как pf2e, prepareBaseData заклинания). */
const stepsAt = (sys, rank) => Math.max(0, Math.floor((rank - (sys.level?.value ?? rank)) / (sys.heightening?.interval || 1)) || 0);

/** Чистая: что вариант меняет в уроне/лечении: прибавка к тем же костям («+8 ПЗ») или свои кости; чего в данных нет — ничего. */
function damageNotes(sys, o, rank) {
  const steps = stepsAt(sys, rank), entries = Object.entries(o?.system?.damage ?? {});
  return entries.map(([id, d]) => {
    const was = sys.damage?.[id], now = diceAt(d?.formula, o.system.heightening?.damage?.[id] ?? sys.heightening?.damage?.[id], steps);
    if (!now) return null;
    const kinds = [...(d.kinds ?? was?.kinds ?? [])], heal = kinds.length === 1 && kinds[0] === "healing";
    const old = diceAt(was?.formula, sys.heightening?.damage?.[id], steps);
    if (old && old.n === now.n && old.faces === now.faces) return now.flat > old.flat ? L(heal ? "builtin.cast.bonusHeal" : "builtin.cast.bonusDamage", { n: now.flat - old.flat }) : null;
    const note = L(heal ? "builtin.cast.heal" : "builtin.cast.damage", { formula: text(now) }), type = d.type ?? was?.type;
    return entries.length > 1 && type ? `${note} (${damageLabel(type)})` : note;
  }).filter(Boolean);
}

const AREAS = new Set(["burst", "cone", "cube", "cylinder", "emanation", "line", "square"]);
/** Чистая: дальность и область варианта словами. base — дальность из оригинала babele: перевод пишет её словами. */
function reachNotes(sys, o, target, rank, base) {
  const range = String(o?.system?.range?.value ?? base ?? sys.range?.value ?? ""), feet = /^(\d+)(?: (?:feet|футов|фута|фут))?$/.exec(range)?.[1];
  const area = o?.system?.area === null ? null : o?.system?.area || sys.area ? { ...sys.area, ...o?.system?.area } : null;
  const type = area?.type ?? area?.areaType, grow = o?.system?.heightening?.area ?? sys.heightening?.area ?? 0;
  const shape = area && AREAS.has(type) && area.value ? L(`builtin.cast.area.${type}`, { n: Number(area.value) + grow * stepsAt(sys, rank) }) : null;
  return [feet ? L("builtin.cast.feet", { n: feet }) : /^(touch|касание)$/i.test(range) ? L("builtin.cast.touch") : null,
    shape && /^all\b/i.test(target) ? L("builtin.cast.all", { area: shape }) : shape];
}

/** Чистая: строки окна -> [{actions, overlayId, note, info, needsTarget, area}]. info — пояснение из данных заклинания на круге rank. У вариантов pf2e — по варианту («2 or 3» — две строки), иначе по числу действий.
 *  Цель нужна варианту, цель которого — существо (не «камни» и не пустая: превращение на себя цели не просит) и который не накрывает всех областью.
 *  area: у варианта pf2e область без счёта целей — цели берутся из неё. */
export function actionRows(spell, choices, rank = spell.rank, all = false) {   // all — и варианты без времени (окно до траты)
  const sys = spell._source?.system ?? spell.system;
  const names = [spell.name, spell.flags?.babele?.originalName].filter(Boolean);
  const row = (actions, overlayId, o) => {
    const area = o?.system?.area !== undefined ? o.system.area : sys.area;
    const target = String(o?.system?.target?.value || spell.flags?.babele?.originalPayload?.target || (spell.system.target?.value ?? ""));
    const raw = names.reduce((t, n) => t.replace(n, ""), o?.name ?? "").trim().replace(/^\((.*)\)$/, "$1");
    const vs = VS.find(([re]) => re.test(raw)), counted = COUNTED.test(target);
    const needsTarget = !NO_TARGET.has(`${spell.slug}:${actions}`) && (!area || counted) && (target === "varies" || targetsCreature(target));
    const info = [
      ...(MISSILE_SLUGS.has(spell.slug) ? [L("builtin.cast.missiles", { n: missileCount(actions, rank ?? 1, spell.baseRank ?? 1) })] : []),
      ...reachNotes(sys, o, target, rank, spell.flags?.babele?.originalPayload?.range), ...damageNotes(sys, o, rank), needsTarget ? L("builtin.cast.targetNeeded") : null
    ].filter(Boolean).join(", ");
    return { actions, overlayId, note: vs ? L(vs[1]) : raw, info, needsTarget, area: !!(overlayId && area && !counted) };
  };
  if (!all && !pf2eVariants(spell)) return choices.map((n) => row(n, null, null));
  const single = (t) => (/^[123]$/.test(t) ? Number(t) : null);   // «2 rounds» и «2 to 3» — числом не назвать
  // вариант без своего времени берёт время основы; у простых вариантов (тип урона, форма) числа действий не выбирают
  const timeOf = (o) => o.system?.time?.value ?? (pf2eVariants(spell) || actionChoices(sys.time?.value) ? sys.time?.value : null);
  return Object.entries(sys.overlays).filter(([, o]) => all || o.system?.time?.value).sort(([, a], [, b]) => (a.sort ?? 0) - (b.sort ?? 0))
    .flatMap(([id, o]) => (actionChoices(timeOf(o)) ?? [single(timeOf(o))]).map((n) => row(n, id, o)))
    .sort((a, b) => a.actions - b.actions);
}

/* ---------- выбор до траты (wrapCast, impulse-gate.mjs) ---------- */

/**
 * Строки окна до траты или null — выбирать нечего. Группа: заклинания, у которых вариант с областью или меняет область,
 * и заклинания с областью и переменным числом действий без вариантов.
 */
export function castRows(spell, rank) {
  const src = spell.original ?? spell, sys = src._source?.system ?? src.system;
  const overlays = Object.values(sys?.overlays ?? {}), time = sys?.time?.value, choices = actionChoices(time);
  if (sys?.ritual || !(sys?.area || overlays.some((o) => o.system?.area)) || !(overlays.length || choices)) return null;
  if (!overlays.length) return actionRows(src, choices, rank);
  // основа — отдельный выбор без своего варианта (Spiritual Torrent: 2 действия — линия, 3 — вариант): карточка основы у pf2e
  // показывает только кнопки вариантов, без урона и спасброска, поэтому здесь — прежний порядок
  if (/^[123]$/.test(time) && overlays.every((o) => o.system?.time?.value && o.system.time.value !== time)) return null;
  return actionRows(src, choices ?? [], rank, true);
}

const chosen = new Map();   // uuid заклинания -> строка, с которой сейчас сотворяют
export const setChoice = (spell, row = null) => (row ? chosen.set(spell.uuid, row) : chosen.delete(spell.uuid));

/** preCreateChatMessage (зовёт use.mjs ДО снимка): карточка рождается с числом действий — второго окна нет. -> строка выбора | null. */
export function stampChoice(message) {
  const origin = message.flags?.pf2e?.origin, row = chosen.get(origin?.uuid);
  if (!row || !origin.rollOptions?.includes(CAST)) return null;
  chosen.delete(origin.uuid);
  if (row.actions) {
    const targets = [...(useTargetOverride.get(message.item?.actor?.uuid) ?? game.user.targets ?? [])].map((t) => t.document ?? t);
    message.updateSource(choicePatch(message, row, { actions: row.actions, targets }, origin.rollOptions));
  }
  return row;
}

/* ---------- окно и кнопка карточки ---------- */

const windows = new Map();   // id сообщения -> DialogV2
export const closeWindow = (id) => { const app = windows.get(id); windows.delete(id); app?.close(); };
const mayChoose = (message) => message.isAuthor || game.user.isGM || !!message.actor?.isOwner;

/** Строка «Цели: …» под вопросом — то, что возьмёт choose(). */
function targetsLine(message) {
  const flags = message?.flags?.[MOD];
  let list = [...(game.user.targets ?? [])].map((t) => t.document ?? t);
  if (!list.length && flags?.activation) list = flags.use?.targets ?? [];
  return list.length ? L("builtin.cast.targets", { names: namesOf(list).join(", ") }) : L("builtin.cast.noTargets");
}

export function openWindow(message) {
  const p = message && pendingActions(message);
  if (!p || isCounterGate(message)) return;
  const id = message.id, old = windows.get(id);
  if (old) return void old.bringToFront?.();
  const self = message.flags?.[MOD]?.activation?.self;
  const rows = actionRows(p.spell, p.choices, p.origin.castRank ?? p.spell.rank);
  rowsWindow(id, p.spell.name, rows, !self && rows.some((r) => r.needsTarget), message,
    (r) => choose(id, r).catch((e) => console.error(`${MOD} | builtin variable-cast choose`, e)));
}

/** Окно до траты: строка или null (закрыли — сотворения нет). Без нужной цели окно остаётся. */
export function pickRow(actor, spell, rows, rank) {
  const src = spell.original ?? spell, key = src.uuid, old = windows.get(key);
  old?.close();   // нажали снова, возможно другим кругом или ячейкой: прежний выбор снимается
  return new Promise((resolve) => {
    let picked = null;
    const app = rowsWindow(key, src.name, rows, rows.some((r) => r.needsTarget), null, async (row) => {
      try {
        const item = (row.overlayId && src.loadVariant?.({ overlayIds: [row.overlayId], castRank: rank })) || spell;
        if (row.needsTarget) {
          const { liveTargets } = await import("../use.mjs"), token = actor.getActiveTokens(false, true).at(0);
          const targets = liveTargets({ apply: [{ to: "target" }] }, { scene: token?.parent?.id, token: token?.id }, item);
          if (!targetOk(src.name, row, targets)) return;
        }
        picked = row;
        app.close();
      } catch (e) { console.error(`${MOD} | builtin variable-cast pick`, e); }
    }, () => resolve(picked));
  });
}

function rowsWindow(key, title, rows, aimed, message, onPick, onClose) {
  const app = new foundry.applications.api.DialogV2({
    window: { title, minimizable: false },
    classes: ["paf-dialog", "paf-stack"],
    position: { width: 340 },
    modal: false,
    form: { closeOnSubmit: false },   // без цели окно остаётся
    content: `<p>${L("builtin.cast.prompt", { name: esc(title) })}</p>${aimed ? `<p class="paf-cast-targets">${esc(targetsLine(message))}</p>` : ""}`,
    buttons: rows.map((r, i) => ({
      action: `a${i}`, label: [[r.actions && L(`builtin.cast.act.${r.actions}`), r.note].filter(Boolean).join(", ") || title, r.info].filter(Boolean).join(" — "),
      callback: () => onPick(r)
    }))
  });
  windows.set(key, app);
  const close = app.close.bind(app);
  const hook = !aimed ? null : globalThis.Hooks?.on("targetToken", (user) => {
    const line = user === game.user && app.element?.querySelector(".paf-cast-targets");
    if (line) line.textContent = targetsLine(message);
  });
  app.close = (opts) => {
    if (windows.get(key) === app) windows.delete(key);
    if (hook != null) Hooks.off("targetToken", hook);
    onClose?.();
    return close(opts);
  };
  // окно не крадёт фокус (Enter из чата нажал бы кнопку) — как в reaction-hint
  const prev = document.activeElement;
  app.render({ force: true }).then(() => {
    if (!prev || prev === document.body) document.activeElement?.blur?.();
    else if (prev.isConnected) prev.focus?.();
  });
  return app;
}

/** Варианту нужна цель, а годной нет: предупредить; false — запрет (Alt обходит). */
function targetOk(name, row, targets) {
  if (!row.needsTarget || targets.some((t) => !t.far) || game.keyboard?.isModifierActive?.("Alt") || modeOf("target") === "off") return true;
  const forbid = modeOf("target") !== "button";
  ui.notifications.warn(L(forbid ? "builtin.cast.needTarget" : "builtin.limit.noTargetWarn", { name }));
  return !forbid;
}

/** Нажатие строки окна: цели берутся сейчас (их можно было выбрать при открытом окне); распределение снарядов — до записи, отмена его ничего не пишет. */
async function choose(id, row) {
  const message = game.messages.get(id), p = message && pendingActions(message);
  if (!p) return closeWindow(id);
  const item = (row.overlayId && p.spell.loadVariant?.({ overlayIds: [row.overlayId], castRank: p.origin.castRank })) || p.spell;
  const { liveTargets } = await import("../use.mjs");   // статический импорт замкнул бы цикл с use.mjs
  let targets = liveTargets(row.needsTarget ? { apply: [{ to: "target" }] } : {}, message.speaker ?? {}, item, p.origin.rollOptions, message.flags?.["pf2e-vision"]?.flatFailed);
  const flags = message.flags?.[MOD];
  // активация «на себя»: подмена целей действовала только при сотворении, а выделен в бою обычно враг; без правила снимка use нет
  if (flags?.activation?.self) targets = flags.use?.targets?.length ? flags.use.targets : (flags.castTargets ?? []).map((uuid) => ({ uuid }));
  else if (!targets.length && flags?.activation) targets = flags.use?.targets ?? [];
  if (!targetOk(p.spell.name, row, targets)) return;
  let counts = null;
  if (MISSILE_SLUGS.has(p.spell.slug)) {
    const live = targets.filter((t) => !t.far);
    const total = missileCount(row.actions, p.origin.castRank ?? p.spell.rank, p.spell.baseRank ?? 1);
    const split = live.length > 1 ? await askSplit(p.spell.name, live, total) : [total];
    if (!split) return;
    counts = live.map((t, i) => ({ uuid: t.uuid, n: split[i] })).filter((c) => c.n > 0);
  }
  await commit(message, { actions: row.actions, overlayId: row.overlayId, targets, counts });
}

/** Карточка: кнопки pf2e следующих шагов скрыты, пока число не выбрано; главная кнопка переживает F5. */
export function bind(message, html) {
  const f = message.flags?.[MOD];
  // «Выбрать другой вариант» переиграл бы число действий мимо окна (у стихий Elemental Breath вариант — не число, там остаётся)
  if (f?.castTargets && f.cast?.actions && modeOf("actions") !== "off" && pf2eVariants(spellOf(message)))
    for (const b of html.querySelectorAll("button[data-action='spell-variant'][data-original-id]")) b.hidden = true;
  const p = pendingActions(message);
  if (!p) return;
  const s = EXTERNAL.selectors;
  const hide = [s.spellDamage, s.spellSave, s.spellTemplate, "button[data-action^='spell-attack']", ...(pf2eVariants(p.spell) ? ["button[data-action='spell-variant'][data-overlay-ids]"] : [])];
  for (const b of html.querySelectorAll(hide.join(", "))) b.hidden = true;
  if (isCounterGate(message) || !mayChoose(message)) return;
  const box = document.createElement("div");
  box.className = "paf-card-actions";
  box.innerHTML = cardButton("data-paf-choose-actions", L("builtin.cast.choose"));
  box.querySelector("button")?.addEventListener("click", () => openWindow(game.messages.get(message.id)));
  (html.querySelector(".card-buttons") ?? html.querySelector(".message-content") ?? html).prepend(box);
}

/** updateChatMessage в каждой вкладке: выбор записан где угодно или сотворение удержано/сорвано — окно закрыть. */
export function onUpdate(message) {
  if (windows.has(message.id) && (!pendingActions(message) || isCounterGate(message))) closeWindow(message.id);
}

/* ---------- запись выбора ---------- */

/** Чистая: всё, что пишется выбором, одним набором путей. */
function choicePatch(message, row, { actions, targets, counts }, rollOptions) {
  const use = message.flags?.[MOD]?.use, ruled = use?.rule?.onUse?.targets;
  // цели правила по выбранному варианту: у варианта без области — выделенные (Heal за 1–2), у «всех в области» — из области (Kinetic Ram за 3)
  const to = ruled === "area" && row.needsTarget && !row.area ? "selected" : ruled === "selected" && row.area ? "area" : null;
  return {
    "flags.pf2e.origin.rollOptions": [...rollOptions.filter((o) => !o.startsWith("origin:item:cast:actions:")), `origin:item:cast:actions:${actions}`],
    [flagPath("castTargets")]: targets.filter((t) => !t.far).map((t) => t.uuid),
    [flagPath("cast", "actions")]: actions,
    ...(counts && { [flagPath("cast", "counts")]: counts }),
    ...(use && { [flagPath("use", "targets")]: targets, [flagPath("use", "state", "awaitingActions")]: false }),
    ...(to && { [flagPath("use", "rule", "onUse", "targets")]: to })
  };
}

/** preUpdateChatMessage: pf2e переписал rollOptions после выбора числа (стихия Elemental Breath) — возвращаем его. */
export function onPreUpdate(message, changes) {
  const origin = changes?.flags?.pf2e?.origin, actions = message.flags?.[MOD]?.cast?.actions;
  if (actions && origin?.rollOptions && !origin.rollOptions.some((o) => o.startsWith("origin:item:cast:actions:"))) origin.rollOptions.push(`origin:item:cast:actions:${actions}`);
}

/** Данные карточки варианта — то, что делает кнопка pf2e (ChatCards, case "spell-variant"), без клика. Берём только content и flags:
 *  автор, speaker, whisper и blind карточки остаются прежними (иначе выбор ведущим отнял бы карточку у игрока). */
async function variantData(message, overlayId) {
  const item = message.item, spell = item?.isOfType?.("consumable") ? item.embeddedSpell : item;
  const castRank = Number(/data-cast-rank="(\d+)"/.exec(message.content ?? "")?.[1]) || 1;
  const msg = await spell?.loadVariant({ overlayIds: [overlayId], castRank })?.toMessage(null, { actualCast: !!message.flags.pf2e.origin.rollOptions?.includes(CAST), data: { castRank }, create: false });
  if (!msg) return null;
  const { content, flags } = msg.toObject();
  return { content, flags };
}

/** Одна запись выбора (очередь этой вкладки; все клиенты ходят к активному ведущему). -> true: прошла именно эта. */
export function write(id, choice) {
  return queue(`cast-actions:${id}`, async () => {
    const fresh = game.messages.get(id), p = fresh && pendingActions(fresh);
    if (!p || isCounterGate(fresh)) return false;
    const row = actionRows(p.spell, p.choices).find((r) => r.actions === choice.actions && r.overlayId === choice.overlayId);
    if (!row) return false;
    let data = null;
    if (row.overlayId && !(data = await variantData(fresh, row.overlayId))) { ui.notifications.warn(L("builtin.cast.noVariant", { name: p.spell.name })); return false; }
    const patch = choicePatch(fresh, row, choice, data?.flags.pf2e.origin.rollOptions ?? p.origin.rollOptions);
    if (data) for (const [k, v] of Object.entries(patch)) foundry.utils.setProperty(data, k, v);
    await fresh.update(data ?? patch);
    return true;
  });
}

/** Записать выбор и бросить снаряды. Пишет активный ведущий: две вкладки, автор и ведущий сразу — пройдёт одна запись; снаряды бросает
 *  только тот, чья прошла. Ведущего нет в сети — автор пишет сам. -> false: уже выбрано, удержано контрзаклинанием или вариант не загрузился. */
export async function commit(message, choice) {
  const id = message.id, spell = spellOf(message);
  const viaGM = game.users.activeGM && !(game.user.isActiveGM && isLeader());
  const won = viaGM ? !!(await callGM("chooseActions", id, choice))?.result : await write(id, choice);
  if (!won) return false;
  closeWindow(id);
  if (MISSILE_SLUGS.has(spell.slug)) {
    asking.add(id); ui.chat?.updateMessage?.(game.messages.get(id));
    try { await missilesOrHold(game.messages.get(id), spell, choice.actions, choice.counts); }
    finally {   // удалённое сообщение не перерисовывать: ChatLog вставил бы его заново
      if (asking.delete(id) && game.messages.get(id)) ui.chat?.updateMessage?.(game.messages.get(id));
    }
  }
  return true;
}

/** Выбор числа действий выключили до выбора: окна больше нет — активный ведущий отпускает ждущие карточки (варианты pf2e отпустит их кнопка). */
export async function onActionsMode(mode) {
  // на каждом клиенте: открытые окна закрыть, кнопки ждущих карточек перерисовать под новый режим
  if (mode === "off") for (const id of [...windows.keys()]) closeWindow(id);
  for (const m of game.messages.contents.slice(-100)) if (m.flags?.[MOD]?.castTargets && !m.flags[MOD].cast?.actions) globalThis.ui?.chat?.updateMessage?.(m);
  if (mode !== "off" || !isActiveGM() || !isLeader()) return;
  for (const m of game.messages.contents.slice(-100)) {
    if (m.flags?.[MOD]?.use?.state?.awaitingActions && !pf2eVariants(spellOf(m))) await m.update({ [flagPath("use", "state", "awaitingActions")]: false });
  }
}

/** Цели каста: снимок castTargets, затем use.targets (scripts/use.mjs); нет снимка — текущие цели. */
async function missileTargets(message) {
  const own = message.flags?.[MOD]?.castTargets;
  const all = message.flags?.[MOD]?.use?.targets ?? [], snap = inRange(all);   // все вне дальности — целей нет, а не «текущие цели»
  // провал чистой проверки PF2e Vision: у заклинания без правила снимка use нет, поэтому флаг читаем прямо с карточки
  const far = new Set([...all.filter((t) => t.far).map((t) => t.uuid), ...(message.flags?.["pf2e-vision"]?.flatFailed ?? [])]);
  if (own) {   // пустой снимок — сотворили без целей
    return (await Promise.all(own.filter((u) => !far.has(u)).map((u) => fromUuid(u)))).filter((d) => d?.actor);
  }
  const docs = all.length ? await Promise.all(snap.map((t) => fromUuid(t.uuid))) : [...(game.user.targets ?? [])].map((t) => t.document ?? t);
  return docs.filter((d) => d?.actor && !far.has(d.uuid));
}

/** split — распределение, сделанное в окне выбора [{uuid, n}]; нет — спрашиваем здесь (активация предмета). */
export async function rollMissiles(message, spell, actions, split = message.flags?.[MOD]?.cast?.counts) {
  const castRank = message.flags?.pf2e?.origin?.castRank ?? spell.rank;
  const total = missileCount(actions, castRank, spell.baseRank ?? 1);
  const all = split?.length ? [] : await missileTargets(message);
  // снимок был, но все цели отсеяны — не бросать «в никуда» (пустой снимок — сотворили без целей, тогда бросок без цели законен)
  if (!split?.length && !all.length && message.flags?.[MOD]?.castTargets?.length) return ui.notifications.warn(L("builtin.cast.noLiveTargets"));
  let plan;
  if (split?.length) plan = (await Promise.all(split.map(async (c) => [await fromUuid(c.uuid), c.n]))).filter(([t]) => t?.actor);
  else if (all.length <= 1) plan = [[all[0] ?? null, total]];
  else {
    const counts = await askSplit(spell.name, all, total);
    if (!counts) return;
    plan = all.map((t, i) => [t, counts[i]]).filter(([, c]) => c > 0);
  }
  const heightened = Object.keys(spell.system.heightening?.damage ?? {}).length > 0;   // добавка усиления не умножается -> по одному снаряду
  for (const [t, n] of plan) {
    for (const k of heightened ? Array(n).fill(1) : [n]) await rollScaled(spell, castRank, k, t);
  }
}

/** Снаряды бросает автор сообщения. Сотворение держит/сорвало контрзаклинание (hold.mjs) — не бросаем, пишем «ждёт выпуска»: released() доброшет при «Выпустить». */
async function missilesOrHold(message, spell, actions, split) {
  if (!isCounterGate(message)) return rollMissiles(message, spell, actions, split);
  await message.update({ [flagPath("cast", "missilesHeld")]: true });
  if (!isCounterGate(message)) await released(message);   // выпустили, пока писали флаг
}

/** updateChatMessage на клиентах: удержание снято выпуском (replayed) -> автор доброшет снаряды, отложенные missilesOrHold. Один исполнитель: автор, лидер своих вкладок; флаг проверяется и снимается под очередью до броска. */
export async function released(message, changes = null) {
  if (changes && changes.flags?.[MOD]?.gate?.replayed !== true) return;
  if (modeOf("actions") === "auto" && message.isAuthor && isLeader()) openWindow(message);   // выпущено, а число ещё не выбрано
  if (!message.isAuthor || !message.flags?.[MOD]?.cast?.missilesHeld || isCounterGate(message) || !isLeader()) return;
  const taken = await queue(`missiles:${message.id}`, async () => {
    if (!game.messages.get(message.id)?.flags?.[MOD]?.cast?.missilesHeld) return false;
    await message.update({ [flagPath("cast", "missilesHeld")]: false });
    return true;
  });
  if (!taken) return;
  const actions = message.flags[MOD].cast.actions, origin = castOrigin(message);
  const spell = origin?.uuid ? await fromUuid(origin.uuid) : null;
  if (spell && actions) await rollMissiles(message, spell, actions);
}

/** createChatMessage на КАЖДОМ клиенте и вкладке: окно — у автора (ГМ — только лидер своих вкладок). F5 окно не повторяет — есть кнопка на карточке. */
export async function onMessage(message) {
  if (modeOf("actions") !== "auto" || !message.isAuthor || (game.user.isGM && !isLeader())) return;   // button — окно откроет кнопка на карточке
  openWindow(message);
}
