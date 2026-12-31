// Вкладка «Ход»: задачи не хранятся, а выводятся из флагов сообщения и пользователя — каждый клиент считает своё.
// tasksOf — единственный ответ «есть ли задача»: по нему и вкладка показывает, и карточка игрока прячет кнопку.
// Условий по времени здесь нет: карточка с течением времени не перерисовывается, и игрок остался бы без кнопки.
import { MOD, DEGREES } from "./util.mjs";
import { testPartial } from "./predicate.mjs";
import { S } from "./settings.mjs";
import { toolbeltMessageTargets, workbenchAutoDamage, workbenchSpellDamage, EXTERNAL } from "./compat.mjs";
import { isCard, rollsOf } from "./damage-button.mjs";
import { combatOf, turnActor } from "./builtin/lib.mjs";
import { AUTO_DAMAGE, isLive, running } from "./builtin/strikes.mjs";
import { buildViewModel, defaultEnv, stepText, shownSteps, condText, effectName } from "./chat.mjs";
import { textOfMods } from "./inline-effect.mjs";
import { useRank, opposed, optionsOf } from "./apply.mjs";
import { stageDelta } from "./affliction.mjs";
import { hintIn, reactionWindowText, choicesOf, seenName, masked, esc } from "./reaction-hint.mjs";
import { isCounterGate, isHeld, isCancelled } from "./hold.mjs";
import { cantAct, inOwnTurn, promptOf, superseded } from "./turn-prompts.mjs";
import { retchPossible } from "./turn-conditions.mjs";
import { escapeLabel } from "./escape.mjs";
import { findAnchor, sameTurn, posOfActor, reshapeMoment } from "./sustain.mjs";
import { canQuick, rageOpen, rageCard } from "./builtin/rage.mjs";
import { followOpen } from "./builtin/strike-effects.mjs";
import { floorOf } from "./condition-hold.mjs";
import { challengeSteps, resolveFormula } from "./rules.mjs";
import { damageMultiplier } from "./saves.mjs";
import { planBasicDamage, pickRows, linkOf } from "./builtin/basic-damage.mjs";
import { derivedSelfOnly } from "./rules.mjs";

const docOf = (uuid) => { try { return uuid ? fromUuidSync(uuid) : null; } catch { return null; } };
export const logEl = (id) => [globalThis.ui?.chat?.element, globalThis.ui?.chat?.popout?.element].map((e) => e?.querySelector(`.message[data-message-id="${id}"]`)).find(Boolean) ?? null;
/** Ход боя актёра сообщения в формате штампа act.turn (impulse-gate.turnKey; его модуль сюда не тянем) | null — не в бою. */
export const turnKeyOf = (message) => { const c = message.actor && combatOf(game.combats, message.actor); return c?.started ? `${c.id}:${c.round}:${c.turn}` : null; };

export const turnEnv = () => Object.assign(Object.create(defaultEnv()), {
  turnSince: S.get("turnSince"),
  hasCombat: (id) => !!game.combats?.get(id),
  combatStarted: (id) => !!game.combats?.get(id)?.started,
  // есть ли в сети игрок-владелец актёра
  online: (uuid) => { const d = docOf(uuid), a = d?.actor ?? d; return !!a && game.users.some((u) => !u.isGM && u.active && a.testUserPermission(u, "OWNER")); },
  tbList: (message) => (S.get("useToolbeltTargetHelper") ? toolbeltMessageTargets(message) : null),
  currentCombat: () => game.combat?.id ?? null,
  feed: () => game.messages.contents,
  turnKey: turnKeyOf,
  actorDoc: (uuid) => { const d = docOf(uuid); return d?.actor ?? d; },
  inOwnTurn,
  pos: (actor) => posOfActor(turnActor(actor)),   // приспешник — в ход призвавшего
  itemDoc: docOf,
  workbench: () => workbenchAutoDamage(),
  workbenchSpell: (message) => workbenchSpellDamage(message),
  steps: (message) => { const root = logEl(message.id); return root ? stepsOf(root) : null; },   // null — карточки нет в логе
  // враждебен ли адресат автору (как applyOps: по disposition токенов) | null — токена нет
  hostile: (use, key) => {
    const author = docOf(use.token), target = docOf(use.targets?.find((t) => t.key === key)?.uuid);
    return author && target ? opposed(author.disposition, target.disposition) : null;
  },
  traitLabel: (slug) => { const k = CONFIG.PF2E?.creatureTraits?.[slug]; return k ? game.i18n.localize(k) : null; },
  // сдвиги степени бросающего (Уклончивость и т. п.) и то, что о его броске известно
  // ponytail: только свои сдвиги актёра; opposingDegreeOfSuccessAdjustments противника и incapacitation не учтены — добавить, если шкала разойдётся с броском
  shifts: (use, actorUuid, stat) => {
    const doc = docOf(actorUuid), actor = doc?.actor ?? doc, domains = stat && actor?.getStatistic?.(stat)?.check?.domains;
    if (!domains) return null;
    const item = docOf(use.item?.uuid);
    const set = new Set([...actor.getRollOptions(domains), ...(item?.getRollOptions?.("item") ?? [])]);
    const known = item ? /^(self|item):/ : /^self:/;
    return { records: domains.flatMap((d) => actor.synthetics?.degreeOfSuccessAdjustments?.[d] ?? []), set, unknown: (x) => !set.has(x) && !known.test(x) };
  },
  // без токена (повтор, зона, недуг) имя берём у актёра: NPC при скрытых именах pf2e игроку не называем
  sourceName: (use) => {
    const token = docOf(use.token);
    if (token) return seenName(token);
    const a = docOf(use.actor);
    if (!a) return null;
    return seenName(a.token ?? { name: a.name, playersCanSeeName: false, actor: a });
  }
});

/** Карточки, где нужную строку Toolbelt найти не удалось: их кнопки не прячем. */
export const tbBroken = new Set();

const plain = (s) => [s].flat();

/** Итоговая степень для каждой выпавшей (как pf2e: сначала сдвиг "all", затем своей степени) | null — сдвиг условный, вычислить нечем. */
export function finalDegrees({ records = [], set = new Set(), unknown = () => true } = {}) {
  const sure = {}, blur = new Set();
  for (const r of records) {
    const ok = r.predicate?.length ? testPartial([...r.predicate], set, unknown) : true;
    for (const k of ["all", ...DEGREES]) {
      if (!r.adjustments[k] || ok === false) continue;
      if (ok) { sure[k] = r.adjustments[k]; blur.delete(k); } else blur.add(k);
    }
  }
  return DEGREES.map((degree, d) => {
    for (const k of ["all", degree]) {
      if (blur.has(k)) return null;
      const n = sure[k]?.amount;
      if (!n || (d === 3 && n === 1) || (d === 0 && n === -1)) continue;
      return typeof n === "string" ? DEGREES.indexOf(n) : Math.min(3, Math.max(0, d + n));
    }
    return d;
  });
}

/** Формула шага с подставленными кругом и уровнем | null — подставить нечем. */
function formulaOf(f, use, message) {
  if (!f.includes("@")) return f;
  const item = docOf(use.item?.uuid), doc = docOf(use.actor), actorLevel = (doc?.actor ?? doc)?.level;
  if ((/@item/.test(f) && !item && !message.flags?.pf2e?.origin?.castRank) || (/@actor/.test(f) && !actorLevel)) return null;
  const rank = useRank(message, item);
  return resolveFormula(f, { rank, level: item?.type === "spell" ? rank : item?.level ?? rank, actorLevel });
}

function modLabel(m, env) {
  const amount = (n) => `${n < 0 ? "−" : "+"}${Math.abs(n)}`;
  if (m.speed) return env.t("turn.tab.lbl.speed", { amount: amount(m.speed.value) });
  if (!m.bonus) return textOfMods([m], { t: env.t });
  const { target, value } = m.bonus, data = { amount: amount(value) };
  return ["ac", "saving-throw", "attack-roll", "damage", "perception", "skill-check", "fortitude", "reflex", "will"].includes(target)
    ? env.t(`turn.tab.lbl.to.${target}`, data) : `${env.statLabel(target)} ${data.amount}`;
}

/** Короткий ярлык шага: название со значением, без «на цель» и типа модификатора | null — сократить нечем. */
function labelOf(a, env, use, message, degree) {
  if (a.choose || a.choice) return null;
  const t = env.t, named = (name) => name && effectName(name, env).replace(/^(эффект( заклинания)?|(spell )?effect):\s*/i, "").replace(/^(?:эффект „(.+?)“|effect “(.+?)”)/, "$1$2");
  if (a.condition?.policy === "reduce") return `${env.conditionLabel(a.condition.slug)} −${a.condition.value ?? 1}`;
  if (a.condition) return condText(env, a.condition);
  if (a.removeCondition) return t("turn.tab.lbl.remove", { what: env.conditionLabel(a.removeCondition.slug) });
  if (a.removeEffect) { const what = named(a.removeEffect.uuid && env.uuidName(a.removeEffect.uuid)); return what ? t("turn.tab.lbl.remove", { what }) : null; }
  if (a.persistent?.dc && a.persistent.dc !== 15) return null;   // своя СЛ чистой проверки — только полным текстом
  if (a.persistent) { const formula = formulaOf(a.persistent.formula, use, message), type = a.persistent.damageType; return formula ? t("turn.tab.lbl.persistent", { formula, type: env.damageLabel?.(type) ?? type }) : null; }
  if (a.effect?.mods) return a.effect.mods.map((m) => modLabel(m, env)).join(", ");
  if (a.effect) {
    const name = named(env.uuidName(a.effect.uuid)), { badge, by = 1 } = a.effect;
    if (!name || !badge) return name || null;
    return badge === "increment" ? `${name} +${by}` : badge === "decrement" ? `${name} −1` : null;
  }
  if (a.affliction) { const { def, stage } = a.affliction; return t("turn.tab.lbl.affliction", { name: /[а-яё]/i.test(def.name) ? def.name : env.itemName ?? def.name, stage }); }
  if (a.stageDelta) {
    const { virulent, streak, locked, stage, last } = a.stageDelta;
    if (virulent === undefined) return null;   // старая карточка: счётчика и вирулентности в ней нет
    let { delta } = stageDelta(degree, virulent, streak);
    if (locked && delta < 0) { if (stage == null) return null; delta = Math.max(delta, 1 - stage); }
    if (delta > 0 && stage != null && stage + delta > last) return null;   // выше последней: стадия на месте, эффекты повторяются
    return delta ? t("turn.tab.lbl.stage", { delta: `${delta < 0 ? "−" : "+"}${Math.abs(delta)}` }) : t("turn.tab.lbl.stageSame");
  }
  if (a.visibility) return t(`chat.visLevel.${a.visibility.level}`);
  if (a.move) return t(`turn.tab.lbl.move.${a.move.mode}`, { distance: a.move.distance });
  if (a.hold) return t(`turn.tab.lbl.hold.${a.hold}`);
  return null;
}

/** Срок шага хвостом ярлыка | "" — срока нет | null — вид не распознан (степень пойдёт целиком).
 *  Чей «след. ход» — из duration.of (нет поля — автора); not reader: дописываем имя. */
function durationOf(a, env, reader, nameOf) {
  if (a.visibility) return (a.visibility.until ?? []).map((u) => env.t(`chat.visUntil.${u}`)).join(env.t("turn.tab.cond.or"));
  if (a.sustain) return env.t("turn.tab.dur.sustain");
  const d = a.duration;
  if (!d) return "";
  const dice = typeof d.value === "string", n = d.value;
  if (!(dice ? /^\d+d\d+$/.test(n) : Number.isInteger(n) && n >= 0)) return null;
  if (d.unit === "rounds" && d.expiry) {
    if (!["turn-start", "turn-end"].includes(d.expiry) || !(n === 1 || (n === 0 && d.expiry === "turn-end"))) return n > 1 || dice ? rounds(n, env) : null;
    const key = n === 0 ? "now" : d.expiry === "turn-end" ? "end" : "start", of = d.of ?? "origin";
    return of === reader ? env.t(`turn.tab.dur.${key}`) : env.t(`turn.tab.dur.${key}Of`, { name: nameOf(of) });
  }
  if (!n) return null;
  if (d.unit === "rounds") return rounds(n, env);
  return ["minutes", "hours", "days"].includes(d.unit) ? env.t(`turn.tab.dur.${d.unit}`, { n }) : null;
}
const rounds = (n, env) => {
  const cat = typeof n === "string" ? "few" : new Intl.PluralRules(env.lang ?? "ru").select(n);
  return env.t(`turn.tab.dur.rounds.${["one", "few", "many"].includes(cat) ? cat : "other"}`, { n });
};

/** Название варианта выбора из шагов правила | null. */
function choiceLabel(use, value) {
  const on = use.rule.onUse, lists = [on.apply, ...Object.values((on.challenge ?? on.check)?.byDegree ?? {})];
  const o = lists.flatMap((l) => l ?? []).flatMap((a) => a.choose?.options ?? []).find((x) => x.value === value);
  const label = o && optionsOf({ options: [{ ...o, when: null }] })[0].label;
  return label && label !== value ? label : null;
}

/** Нерешённое условие словами | null — сказать нечем (сырой предикат игроку не показываем). */
function condWords(s, env, use) {
  const cw = (key, data) => env.t(`turn.tab.cond.${key}`, data), word = (key, what) => (what ? cw(key, { what }) : null);
  if (typeof s !== "string") {
    if (s.or) { const list = s.or.map((x) => condWords(x, env, use)); return list.every(Boolean) ? list.join(cw("or")) : null; }
    return typeof s.not === "string" && s.not.startsWith("choice:") ? word("not", condWords(s.not, env, use)) : null;
  }
  let m;
  if ((m = /^choice:(.+)$/.exec(s))) return word("choice", choiceLabel(use, m[1]));
  if ((m = /cast:actions:(\d+)$/.exec(s))) return cw("actions", { n: m[1] });
  if ((m = /^target:trait:(.+)$/.exec(s))) return word("trait", env.traitLabel?.(m[1]));
  if ((m = /^target:condition:([^:]+)(?::(\d+))?$/.exec(s))) return word("state", [env.conditionLabel(m[1]), m[2]].filter(Boolean).join(" "));
  if ((m = /^check:statistic:(.+)$/.exec(s))) return word("check", env.statLabel(m[1]));
  return null;
}

/** Пометка к шагу, который подействует не наверняка: «(если …)», а условие не назвать — «(при условии)». */
function doubt(a, env, use) {
  if (!a.maybe && !a.who) return "";
  const list = [...(a.who ? [env.t(`turn.tab.cond.${a.who}`)] : []), ...(a.maybe ? a.open ?? [null] : []).map((s) => condWords(s, env, use))];
  return ` (${list.every(Boolean) ? env.t("turn.tab.cond.if", { what: list.join(env.t("turn.tab.cond.and")) }) : env.t("chat.stepMaybe")})`;
}

/** План по всем степеням: ярлыки и урон, не сводимый к множителю. Хоть один шаг не сокращается (или разбор low) — степень полным текстом (full). */
function outcomes(use, ch, basic, env, message, key, names) {
  const check = !!use.rule.onUse.check, off = env.mode("apply") === "off";
  const local = Object.assign(Object.create(env), { itemName: use.item?.name, itemSlug: use.slug, bare: !check });
  const rank = useRank(message, docOf(use.item?.uuid)), hostile = env.hostile?.(use, key) ?? null;
  // сделанный выбор автора (шаг choose) — в опции `when`
  const chosen = (use.state?.apply?.self?.ops ?? []).filter((o) => o.op === "chose" && !o.actor && !o.effect).map((o) => `choice:${o.value}`);
  if (chosen.length) local.stepOptions = (...args) => { const o = env.stepOptions?.(...args); return o && { ...o, set: new Set([...o.set, ...chosen]) }; };
  return [...DEGREES].reverse().map((degree) => {
    const d = DEGREES.indexOf(degree), parts = [], dmg = [];
    let full = false;
    // спасбросок бросает цель: шаги на автора ей не последствие; проверку бросает автор — ему важны все
    const steps = challengeSteps(ch, degree).filter((a) => (check || (a.to ?? "target") === "target") && (off || !(a.note && a.when))
      && !(a.rank && (rank < (a.rank.min ?? rank) || rank > (a.rank.max ?? rank))))
      // who (враг/союзник автора) известно — шаг либо действует без оговорки, либо не действует вовсе
      .flatMap((a) => {
        if (!a.who || (a.to ?? "target") !== "target" || hostile == null) return [a];
        const { who, ...rest } = a;
        return (who === "enemy") === hostile ? [rest] : [];
      });
    const shown = shownSteps(steps, local, use, message, key, d);
    for (const a of shown) {
      let label = null, dur = "";
      if (use.confidence !== "low") {
        const to = a.to ?? "target";
        if (a.damage) {
          const type = a.damage.damageType, heal = type === "healing", own = to === "target" && !heal && !a.maybe && !a.who;   // урон под невычисленным условием — ярлыком с пометкой, не в шкалу
          if (basic && own && a.damage.basic) continue;   // уже в шкале множителем
          const formula = formulaOf(a.damage.formula, use, message);
          if (formula && own) { dmg.push(formula); continue; }
          if (formula) { label = env.t(heal ? "chat.stepHeal" : "chat.stepDamage", { formula, type: env.damageLabel?.(type) ?? type }); dur = ""; }
        } else if (!(a.visibility && env.vision?.() === false)) {
          label = labelOf(a, local, use, message, d);
          dur = durationOf(a, local, check ? "origin" : "target", (of) => names[of] ?? env.t("turn.tab.dur.source"));
        }
      }
      if (label == null || dur == null) { full = true; continue; }
      // получатель не цель (только у проверки: у спасброска такие шаги отсеяны)
      if (check && a.to && a.to !== "target") {
        const who = a.to[0].toUpperCase() + a.to.slice(1);
        label = a.removeCondition || a.removeEffect ? stepText({ ...a, maybe: false, when: undefined }, local, "target") : env.t(`chat.step${who}`, { what: label, range: a.range });
      }
      parts.push({ label: label + doubt(a, local, use), dur });
    }
    // общий на все ярлыки срок — один раз в конце строки
    const same = parts.length > 1 && parts.every((p) => p.dur && p.dur === parts[0].dur);
    // хвост в конце строки — всегда общий срок: ярлыки без своего срока при разных сроках уходят в конец
    if (!same) parts.sort((a, b) => !a.dur - !b.dur);
    const short = [...new Set(parts.map((p) => (same || !p.dur ? p.label : `${p.label} ${p.dur}`)))].join(", ") + (same ? ` ${parts[0].dur}` : "");
    const text = full ? shown.map(({ maybe, ...a }) => stepText(a, local, "target") + doubt({ ...a, maybe }, local, use)).join(", ") : short;
    return { degree, label: env.t(`chat.degree.${degree}`), text, full, dmg: dmg.join("+") };
  });
}

/** Полоса исходов (крит. провал → крит. успех): множитель урона, формула или короткое имя исхода; пороги итога — только при видимой СЛ. */
function scaleOf(basic, byDegree, plan, dc, env, final) {
  const bar = DEGREES.map((degree, d) => {
    const to = final[d], m = to == null ? null : damageMultiplier(to, basic) ?? (byDegree ? byDegree[DEGREES[to]] ?? 0 : null);
    const mult = m == null ? null : m ? `×${m === 0.5 ? "½" : m}` : "—", dmg = plan.find((o) => o.degree === DEGREES[to ?? d]).dmg;
    return { degree, label: env.t(`chat.degree.${degree}`), text: [dmg && mult === "—" ? null : mult, dmg].filter(Boolean).join(" +") || env.t(`turn.tab.deg.${DEGREES[to ?? d]}`) };
  });
  const ticks = dc == null ? null : [env.t("turn.tab.upTo", { n: dc - 10 }), `${dc - 9}–${dc - 1}`, `${dc}–${dc + 9}`, `${dc + 10}+`];
  return { bar, ticks };
}

/** Ярлыки по степеням: набор у всех один — одной записью («Провал и хуже: …»), разные или есть полный текст — списком (row). */
function notesOf(plan, env) {
  const list = DEGREES.map((degree) => plan.find((o) => o.degree === degree)).filter((o) => o.text);
  if (list.some((o) => o.full) || list.some((o) => o.text !== list[0].text)) return list.map((o) => ({ ...o, row: true }));
  if (!list.length) return [];
  const ds = list.map((o) => DEGREES.indexOf(o.degree)), label = (d) => env.t(`chat.degree.${DEGREES[d]}`);
  const lo = ds[0], hi = ds.at(-1), run = ds.length > 1 && hi - lo === ds.length - 1;
  return [{ ...list[0], label: run && lo === 0 ? env.t("turn.tab.andWorse", { degree: label(hi) }) : run && hi === 3 ? env.t("turn.tab.andBetter", { degree: label(lo) }) : ds.map(label).join(", ") }];
}

/** Цели ведёт Toolbelt — подставляем его список в снимок (как saves.challengeTargets). */
function withTbTargets(message, use, env) {
  const list = !use.rule.onUse?.check && env.tbList(message);
  if (!list) return use;
  const far = new Set((use.targets ?? []).filter((t) => t.far).map((t) => t.key));
  const targets = list.filter((t) => !far.has(t.id)).map((t) => ({ key: t.id, uuid: t.uuid, name: t.name }));
  const state = use.rule.onUse?.targets === "area" ? { ...use.state, area: { ...use.state?.area, keys: targets.map((t) => t.key) } } : use.state;
  return { ...use, targets, state };
}

/** Карточка использования глазами этого пользователя (с целями Toolbelt) -> { use, ck, ch, vm } | null. Граница по бою и времени — у вызывающего. */
function cardVm(message, user, env) {
  let use = message.flags[MOD].use, card = message;
  const shown = withTbTargets(message, use, env);
  if (shown !== use) {
    use = shown;
    card = { id: message.id, author: message.author, flags: { ...message.flags, [MOD]: { ...message.flags[MOD], use } } };
  }
  const vm = buildViewModel(card, user, Object.assign(Object.create(env), { toolbelt: false }));
  if (!vm) return null;
  const ck = use.rule.onUse?.check;
  return { use, ck, ch: use.rule.onUse?.challenge ?? ck, vm };
}

/** Карточка спасброска глазами этого пользователя -> cardVm с испытанием | null (задач и строк «Другие» из неё нет). */
function saveCard(message, user, env) {
  const use = message.flags?.[MOD]?.use;
  if (!use?.rule || use.state?.yielded || isCounterGate(message)) return null;
  if (use.at?.combat ? !env.hasCombat(use.at.combat) : (use.createdAt ?? 0) < env.turnSince) return null;
  const c = cardVm(message, user, env);
  return c?.vm.challenge ? c : null;
}

function saveTasks(message, user, env, c) {
  const { use, ck, ch, vm } = c;
  let rows = vm.challenge.rows.filter((r) => r.canRoll && (!ck || env.actorOf(r.key, use)));
  if (!rows.length) return [];
  const stats = plain((ck ?? ch).statistic), basic = !!vm.challenge.basic, source = env.sourceName(use);
  const one = ck?.oneRoll ? [rows] : rows.map((r) => [r]);   // oneRoll: один бросок на все цели — одна задача, кнопки строк прячутся все
  return one.map((group) => {
    const r = group[0], actorUuid = ck ? use.actor : env.actorOf(r.key, use);
    // СЛ-строка есть, только когда игроку она видна (buildViewModel: metagame.dcs); при разных СЛ одного броска — ни одной
    const dc = vm.challenge.dc ?? (group.every((x) => x.dc === r.dc) ? r.dc : null), dcValue = Number(dc?.match(/\d+/)?.[0]) || null;
    const seen = (x) => { const doc = docOf(use.targets?.find((t) => t.key === x.key)?.uuid); return seenName(doc ?? { name: x.name, playersCanSeeName: false }, !user.isGM); };
    // чей «след. ход», если не бросающего: автор (для проверки — цель)
    const plan = outcomes(use, ch, basic, env, message, r.key, ck ? { target: seen(r) } : { origin: source });
    return {
      ...scaleOf(basic && use.confidence !== "low", use.confidence !== "low" ? ch.damageByDegree : null, plan, dcValue, env, finalDegrees(env.shifts?.(use, actorUuid, ck?.mod != null ? null : stats[0]) ?? undefined)), notes: notesOf(plan, env), dcValue, check: !!ck,
      id: `${message.id}:${r.key}`, type: "save", messageId: message.id, key: r.key, keys: group.map((x) => x.key), reaction: false, at: message.timestamp ?? 0,
      actorUuid, tokenUuid: use.targets?.find((t) => t.key === r.key)?.uuid ?? null, actorName: ck ? env.uuidName(use.actor) ?? source : r.name,
      title: use.item?.name ?? vm.title,
      source: ck ? group.map(seen).join(", ") : use.actor && use.actor !== actorUuid ? source : null,
      dc, statistic: ck?.mod != null ? null : stats[0], statLabel: stats.map(env.statLabel).join(" / ")
    };
  });
}

/** Вид подсказки: строка «кто что делает», полоса «было → станет», символ действия и глагол кнопки. */
function hintView(x, message, user, env, text) {
  const { flag, h } = x, b = (s) => `<b>${esc(s)}</b>`;
  const line = (key, data) => env.t(`turn.tab.line.${key}`, data);
  const name = masked(x, user, h.targetName ?? h.attackerName ?? ""), self = flag === "shieldBlock" ? !h.guard : flag === "failed" ? h.roller === h.actor : h.self;   // как в popup вида
  const on = (key) => (self ? line(`${key}Self`) : line(key, { name: b(name) }));
  const view = { glyph: "R", verb: "use", line: esc(text), bar: null };
  if (flag === "reaction") {
    const who = env.seesAttacker(h) !== false && name ? name : env.t("chat.reaction.someone");
    view.line = line("attack", { name: b(who), bonus: b(`+${h.bonus}`) });
    // цвет — глазами защищающегося: попадание по нему — «провал»
    const cell = (d) => ({ degree: DEGREES[3 - d], text: env.t(`reactions.degree.${DEGREES[d]}`).replace(/^./, (c) => c.toUpperCase()) });
    if (env.metagame.results && h.before !== h.after) view.bar = [cell(h.before), cell(h.after)];
  } else if (flag === "strike") {
    view.line = line(h.leave ? "leave" : "strike", { name: b(name) });
    if (!h.leave) view.verb = "strike";
  } else if (flag === "shieldBlock") { view.line = on("damaged"); view.verb = "block"; }
  else if (flag === "damaged") view.line = on("damaged");
  else if (flag === "failed") { view.line = on("failed"); view.verb = "reroll"; if (!h.reaction) view.glyph = null; }
  else if (h.free) view.glyph = null;
  return view;
}

/** Вне боя хода нет, и подсказка не гаснет сама: как карточки и атаки вне боя — не переживает перезагрузку и следующее своё действие. */
function momentPassed(message, uuid, env) {
  if (env.pos?.(env.actorDoc?.(uuid))?.combat) return false;
  if (stale.has(message.id)) return true;
  const feed = env.feed?.() ?? [], i = feed.findIndex((m) => m.id === message.id);
  return i >= 0 && feed.slice(i + 1).some((m) => attacker(m) === uuid && (isAttack(m) || isStepCard(m)));
}

function hintTask(message, user, env) {
  const x = hintIn(message);
  if (x?.state !== "pending" || !String(message.content ?? "").includes("data-af-reaction")) return [];
  if ((message.timestamp ?? 0) < env.turnSince || !env.isActorOwner(x.actor, user)) return [];
  if (momentPassed(message, x.actor, env)) return [];
  if (!x.spec.notAction?.(x.h) && cantAct(env.actorDoc?.(x.actor))) return [];   // кнопка на карточке предупредит и пропустит по Alt
  const text = reactionWindowText(message, user, env);
  if (text == null) return [];
  return [{
    ...hintView(x, message, user, env, text),
    id: `${message.id}:hint`, type: "hint", messageId: message.id, reaction: true, at: message.timestamp ?? 0, actorUuid: x.actor,
    actorName: x.h.guardName ?? x.h.actorName ?? env.uuidName(x.actor), title: x.h.itemName ?? choicesOf(x.h)[0].name, text, choices: choicesOf(x.h)
  }];
}

// ---- свой ход: необязательные действия (тошнота, Освобождение, Поддержание и изменение выбора, Вспыльчивость, манёвр после Удара) ----

/** Есть ли ещё, что делать по этому шёпоту -> { title, glyph, buttons, log? (id сообщения для «Показать в чате») } | null. */
const PROMPTS = {
  retch(h, actor, env) {
    const c = actor.getCondition?.("sickened");
    const list = actor.itemTypes?.condition?.filter((x) => x.slug === "sickened").map((x) => ({ value: x.value ?? 1, locked: !!x.isLocked, floor: floorOf(actor, "sickened", x.id) ?? 0 })) ?? [];
    if (env.mode("sickened") === "off" || h.dc == null || !c || !retchPossible(list)) return null;
    return { title: c.name, glyph: "A", value: c.value, buttons: [{ arg: "retch", label: env.t("turn.retch") }] };
  },
  escape(h, actor, env, content) {
    const item = h.items?.map((u) => actor.items.get(u.split(".").pop())).find(Boolean);
    if (h.dc == null || !item) return null;
    const stats = [...content.matchAll(/data-af-escape="(\w+)"/g)].map((m) => m[1]);
    return {
      title: escapeLabel(item, env.itemDoc?.(item.flags?.[MOD]?.meta?.origin)), glyph: "A",
      buttons: stats.map((s) => ({ arg: s, label: env.t(`turn.escapeStat.${s}`) }))
    };
  },
  sustain(h, actor, env) {
    const anchor = findAnchor(actor, h.key), data = anchor?.flags?.[MOD]?.sustain;
    if (!anchor || anchor.isExpired || sameTurn(data?.last, env.pos(actor))) return null;
    return {
      title: env.itemDoc?.(data?.src)?.name ?? anchor.name, glyph: "A",
      buttons: [{ arg: "support", label: env.t("sustain.support") }, { arg: "dismiss", label: env.t("sustain.dismiss"), cls: "paf-turn-link" }]
    };
  },
  reshape(h, actor, env) {
    const anchor = findAnchor(actor, h.key);
    if (!anchor || anchor.isExpired || h.reshaped || reshapeMoment(h.pos, env.pos(actor), anchor.flags?.[MOD]?.sustain?.last)) return null;
    return { title: h.title || anchor.name, buttons: [{ arg: "reshape", label: env.t("sustain.reshape.button") }] };
  },
  rage(h, actor, env, content, message) {
    if (!rageOpen(h, actor) || !canQuick(actor)) return null;
    const card = rageCard(message, h, env.feed());
    return { title: env.itemDoc?.(h.uuid)?.name ?? env.t("builtin.rage.button"), glyph: "F", log: card?.id, buttons: card ? [] : [{ arg: "rage", label: env.t("builtin.rage.button") }] };
  },
  follow(h, actor, env, content, message) {
    if (h.used || !h.turn?.combat || !followOpen(message, h, env.feed(), env.pos(actor))) return null;
    return { title: h.item, glyph: "A", buttons: [{ arg: "follow", label: env.t(`builtin.follow.act.${h.action}`) }] };
  }
};

/** Якоря больше нет («Прекратить», пропуск, срок): кнопки напоминания Поддержания мертвы. Актёра не нашли — не судим. */
export function sustainEnded(message, env) {
  const p = promptOf(message), actor = p?.kind === "sustain" && env.actorDoc(p.actor);
  return !!actor && !findAnchor(actor, p.data.key);
}

function promptTask(message, user, env) {
  const p = promptOf(message);
  if (!p || broken.has(message.id) || !message.whisper?.includes(user.id) || !env.isActorOwner(p.actor, user)) return [];
  const actor = env.actorDoc?.(p.actor);
  // Вспыльчивость — от инициативы до первого своего хода, остальное — только в свой ход
  if (!actor || (p.kind !== "rage" && !env.inOwnTurn(actor)) || cantAct(actor, { mind: p.kind === "sustain" || p.kind === "reshape" }) || superseded(message, user, env.feed())) return [];
  const content = String(message.content ?? "");
  const found = PROMPTS[p.kind](p.data, actor, env, content, message);
  if (!found) return [];
  let line = /<div class="paf-note">([\s\S]*?)<\/div>/.exec(content)?.[1] ?? "";   // текст — тот, что видит этот игрок: СЛ из флага не берём (метаигра)
  if (found.value != null) line = line.replace(/(<span class="paf-value">)\d+/, `$1${found.value}`);   // значение могло упасть после шёпота
  return [{
    ...found, id: `${message.id}:prompt`, type: "prompt", kind: p.kind, messageId: message.id, reaction: p.kind === "rage",   // окно от инициативы, может выпасть на чужой ход
    at: message.timestamp ?? 0,
    actorUuid: p.actor, actorName: actor.name, line
  }];
}

// ---- свой ход: Удар и Стихийный взрыв ----

/** Карточки, где кнопку урона нажать не вышло (turn-tab.press): задачи нет, кнопки на месте. */
export const broken = new Set();
/** Кнопки урона pf2e на броске атаки и на карточке Удара: по этому списку их и прячут, и нажимают. */
export const STRIKE_BUTTONS = [EXTERNAL.selectors.strikeDamage, EXTERNAL.selectors.blastDamage];
const OUTCOMES = { success: ["success", "PF2E.DamageLabel"], criticalSuccess: ["critical-success", "PF2E.CriticalDamageLabel"] };

export const isAttack = (m) => m?.flags?.pf2e?.context?.type === "attack-roll";
const attacker = (m) => m.actor?.uuid ?? m.flags?.pf2e?.origin?.actor ?? null;
const attackItem = (m) => (m.flags?.pf2e?.origin?.uuid ?? m.item?.uuid)?.split(".").at(-1);
export const isStrikeCard = (m) => String(m?.content ?? "").includes('data-action="strike-damage"');

function laterAttack(message, env) {
  const feed = env.feed(), i = feed.findIndex((m) => m.id === message.id);
  return i >= 0 && feed.slice(i + 1).some((m) => /^(spell-)?attack-roll$/.test(m.flags?.pf2e?.context?.type) && attacker(m) === attacker(message));
}

/**
 * Свой бросок атаки, пока его урон — дело игрока, -> { outcome (null — игроку неизвестен), miss, damaged, auto } | null.
 * Кнопки урона прячутся при любом состоянии, кроме null и miss; задача — только без damaged и auto.
 * auto — урон бросит модуль; сценарий оборвался — null (кнопки на месте). Переброс вне сценария — обычный Удар.
 */
export function strikeState(message, user, env) {
  if (!isAttack(message) || !user || user.isGM || message.author?.id !== user.id || !env.turnSince) return null;
  const roll = message.rolls?.[0]?.options;
  if (!roll?.damaging || !roll.identifier || isHeld(message) || isCancelled(message) || env.workbench?.()) return null;
  const ctx = message.flags.pf2e.context, outcome = env.metagame.results && !message.blind ? ctx.outcome ?? null : null;
  const state = { outcome, miss: outcome === "failure" || outcome === "criticalFailure", damaged: !!message.flags[MOD]?.damaged, auto: isLive(ctx.options) || (!ctx.isReroll && !!ctx.options?.includes(AUTO_DAMAGE)) };
  if (state.damaged) return state;
  if (broken.has(message.id) || (state.auto && !isLive(ctx.options))) return null;
  if ((message.timestamp ?? 0) < env.turnSince) return null;
  const turn = message.flags[MOD]?.act?.turn, now = env.turnKey(message);
  // в бою — до смены хода; вне боя — до следующей атаки того же актёра
  if (turn ? turn !== now : now || laterAttack(message, env)) return null;
  return state;
}

function strikeLine(message, state, env, mark = (s) => s) {
  const uuid = message.flags.pf2e.context.target?.token, token = docOf(uuid), name = token && seenName(token);
  const kind = state.miss ? "miss" : state.outcome === "success" ? "hit" : state.outcome === "criticalSuccess" ? "crit" : "attack";
  const text = env.t(`turn.tab.strike.${kind}`, { total: message.blind ? "?" : message.rolls[0].total });
  return name ? `${text} ${env.t("turn.tab.strike.on", { name: mark(name) })}` : text;
}

/** Своя атака заклинанием, пока урон по ней не брошен (кнопки урона — у карточки сотворения) -> как strikeState | null. */
function spellAttackState(message, user, env) {
  if (!isAttack(message) || !user || user.isGM || message.author?.id !== user.id || !env.turnSince) return null;
  if (message.item?.type !== "spell" || message.rolls?.[0]?.options?.damaging || isHeld(message) || isCancelled(message)) return null;
  if ((message.timestamp ?? 0) < env.turnSince) return null;
  const turn = message.flags[MOD]?.act?.turn, now = env.turnKey(message);
  if (turn ? turn !== now : now || laterAttack(message, env)) return null;
  const feed = env.feed(), uuid = message.flags.pf2e.origin?.uuid, at = feed.findIndex((m) => m.id === message.id);
  if (feed.slice(at + 1).some((m) => m.flags?.pf2e?.context?.type === "damage-roll" && m.flags.pf2e.origin?.uuid === uuid)) return null;
  const outcome = env.metagame.results && !message.blind ? message.flags.pf2e.context.outcome ?? null : null;
  return { outcome, miss: outcome === "failure" || outcome === "criticalFailure", damaged: false, auto: false };
}

/** Сколько очков героя можно потратить на переброс этого броска (у фамильяра — очки мастера). */
export function rerollPoints(message) {
  const a = message?.actor, owner = a?.type === "familiar" ? a.master : a;
  return message?.isRerollable && owner?.type === "character" ? owner.getResource?.("hero-points")?.value ?? 0 : 0;
}

function strikeTasks(message, user, env) {
  const state = strikeState(message, user, env);
  if (!state || state.miss || state.damaged || state.auto) return [];
  const outcomes = state.outcome ? [OUTCOMES[state.outcome]] : Object.values(OUTCOMES);
  return [{
    id: `${message.id}:strike`, type: "strike", messageId: message.id, reaction: false, at: message.timestamp ?? 0,
    actorUuid: attacker(message), actorName: message.actor?.name, title: message.item?.name ?? "",
    line: strikeLine(message, state, env, (s) => `<b>${esc(s)}</b>`),
    buttons: outcomes.map(([outcome, label]) => ({ outcome, label })), reroll: rerollPoints(message)
  }];
}

/** Карточка Удара с листа: есть ли открытая задача того же актёра и оружия. */
export function strikeCardOpen(card, user, env) {
  const item = /data-identifier="([^".]+)\./.exec(card.content)?.[1], actor = card.actor?.uuid;
  return !!item && !!actor && env.feed().some((m) => isAttack(m) && attacker(m) === actor && attackItem(m) === item && strikeTasks(m, user, env).length > 0);
}

// ---- свой ход: карточки с шагами (заклинания, импульсы, действия, расходники) ----

const SEL = EXTERNAL.selectors;
const CONSUME = `.card-buttons ${SEL.consume}`;
/** Кнопки шагов на карточке: по этому списку их прячут (cardCss) и нажимают. Порядок кнопок и «одна в один момент» держит сама карточка. */
export const CARD_STEPS = [
  "[data-paf-choose-actions]", CONSUME, SEL.spellTemplate, ".paf-area-box button", SEL.spellAttack, SEL.spellDamage,
  ".paf-damage-box button:not([data-paf-persistent])", ".paf-maneuver-box button",
  ".pf2e-automato button[data-action='apply-use']", ".pf2e-automato button[data-action='apply-derived']", "[data-af-summon]"
];
const CARD_CONTENT = /data-action="(?:spell-(?:attack|damage|template)|consume)|data-damage-roll|data-effect-area|@Damage\[|@Template\[/;

/** Кнопка призыва своей карточки (summon.mjs) — даёт turn-tab.init: статический импорт потянул бы сюда весь призыв. */
export const summoning = { left: () => 0, active: () => false, failed: () => false };

const hasSteps = (m) => {
  const f = m?.flags?.[MOD], use = f?.use;
  return CARD_CONTENT.test(String(m?.content ?? "")) || !!f?.castTargets || !!use?.rule?.onUse?.apply?.length || !!use?.state?.derived?.pending?.length || summoning.left(m) > 0;
};

/** Карточка использования, за которой вкладка следит: есть кнопки шагов или чего-то ждать (спасброски целей). */
export function isStepCard(m) {
  return (hasSteps(m) || !!m?.flags?.[MOD]?.use?.rule?.onUse?.challenge) && !isStrikeCard(m) && isCard(m);
}

/** Карточки, уже лежавшие в логе при загрузке клиента (turn-tab.ready): вне боя они не задачи — иначе «Использовать» держалась бы между сессиями. */
export const stale = new Set();
/** Позже карточки был бой (штамп хода на любом сообщении): карточка без штампа, созданная до него, после боя не открывается. */
function fought(message, env) {
  const feed = env.feed(), i = feed.findIndex((m) => m.id === message.id);
  return i >= 0 && feed.slice(i + 1).some((m) => m.flags?.[MOD]?.act || m.flags?.[MOD]?.turnAt);
}

/** Скрытие на карточке и ссылка на вкладку (она видна, только пока есть что нажимать). Кладётся в <style> — список один. */
export function cardCss() {
  const rest = CARD_STEPS.filter((s) => s !== CONSUME), live = ":not([hidden]):not([hidden] *):not(:disabled)";
  const card = ".chat-message .paf-turn-card", unused = `${card}:not(.paf-turn-consumed)`;
  return [
    `${card} :is(${rest.join(", ")}), ${unused} ${CONSUME} { display: none !important; }`,
    `${card} .paf-turn-link { display: none !important; }`,
    `${card}:has(:is(${rest.join(", ")})${live}) .paf-turn-link, ${unused}:has(${CONSUME}${live}) .paf-turn-link { display: block !important; }`
  ].join("\n");
}

/** Доступные сейчас кнопки шагов карточки в порядке DOM: скрытые её логикой (hidden) и выключенные не в счёт. */
export function stepsOf(root) {
  return [...root.querySelectorAll(CARD_STEPS.join(", "))].filter((b) => !b.disabled && !b.closest("[hidden]")).map((b) => {
    const sel = CARD_STEPS.find((s) => b.matches(s));
    return { sel, n: [...root.querySelectorAll(sel)].indexOf(b), action: b.dataset.action ?? null, label: b.textContent.replace(/\s+/g, " ").trim() };
  });
}

/** Расходник этой карточки уже использован: позже неё — чат расходования (без кнопки и без context) или сотворение из свитка/жезла. */
export function consumed(message, env) {
  const feed = env.feed(), i = feed.findIndex((m) => m.id === message.id);
  if (i < 0 || !String(message.content ?? "").includes('data-action="consume"')) return false;
  const uuid = message.flags.pf2e?.origin?.uuid, spell = message.item?.system?.spell?._id;
  const rolls = !!message.item?.system?.damage;
  return feed.slice(i + 1).some((m) => {
    const pf = m.flags?.pf2e;
    if (attacker(m) !== attacker(message)) return false;
    // свиток/жезл: новая карточка несёт uuid заклинания, а не расходника
    if (spell && pf?.context?.type === "spell-cast" && pf.casting?.embeddedSpell?._id === spell) return true;
    // расход pf2e — бросок (у расходника с уроном/лечением) или голый текст; репост @Check и повторная карточка — разметка
    return pf?.origin?.uuid === uuid && !pf.context?.type && (m.rolls?.length ? rolls : !String(m.content ?? "").includes("<"));
  });
}

function laterCard(message, user, env) {
  const feed = env.feed(), i = feed.findIndex((m) => m.id === message.id);
  return i >= 0 && feed.slice(i + 1).some((m) => m.author?.id === user.id && attacker(m) === attacker(message) && isStepCard(m));
}

/** Свои кнопки шагов этой карточки — дело вкладки (на карточке скрыты). После первого урона, смены хода, сбоя — нет. */
export function cardOpen(message, user, env) {
  if (!user || user.isGM || message?.author?.id !== user.id || !env.turnSince || !isStepCard(message)) return false;
  const f = message.flags?.[MOD];
  if (f?.use?.state?.yielded || f?.damaged || broken.has(message.id) || isHeld(message) || isCounterGate(message) || (message.timestamp ?? 0) < env.turnSince) return false;
  const turn = f?.act?.turn ?? f?.turnAt, now = env.turnKey(message);
  // в бою — до смены хода (после боя не открывается снова); вне боя — до следующей карточки того же актёра
  if (turn ? turn !== now : now || stale.has(message.id) || laterCard(message, user, env) || fought(message, env)) return false;
  return !rollsOf(message, env.feed()).damages.length && !env.workbenchSpell?.(message);
}

/** save — карточка глазами saveCard (или null): из неё ожидание итогов по целям — то же, что читает placeUnder. */
function cardTasks(message, user, env, save) {
  if (!cardOpen(message, user, env)) return [];
  const all = env.steps?.(message) ?? null;
  const steps = all && (consumed(message, env) ? all.filter((s) => s.sel !== CONSUME) : all);
  const ch = save && !save.ck && env.mode("challenge") !== "off" ? save.vm.challenge : null;
  const waiting = ch?.rows.length && !ch.resolved ? ch.rows.map((r) => {
    const doc = docOf(save.use.targets?.find((t) => t.key === r.key)?.uuid);
    return { name: seenName(doc ?? { name: r.name, playersCanSeeName: false }, !user.isGM), label: r.label, degree: r.degree };
  }) : [];
  if (!waiting.length && (steps ? !steps.length : !hasSteps(message))) return [];
  const attack = rollsOf(message, env.feed()).attacks.at(-1), state = attack && spellAttackState(attack, user, env);
  return [{
    id: `${message.id}:card`, type: "card", messageId: message.id, reaction: false, at: message.timestamp ?? 0,
    actorUuid: attacker(message), actorName: message.actor?.name, title: message.item?.name ?? "",
    steps, waiting, line: state ? strikeLine(attack, state, env, (s) => `<b>${esc(s)}</b>`) : null,
    rerollId: state ? attack.id : null, reroll: state ? rerollPoints(attack) : 0
  }];
}

/**
 * Атака, урон по которой брошен сообщением message | null. attackOf — из events.mjs: его передаёт main (статический импорт замкнул бы цикл через chat.mjs). Занятые атаки помнит флаг damaged (он переживает
 * объединение урона Toolbelt), поэтому прежние броски урона и отмеченные атаки в ленту не идут.
 */
export function damagedAttack(feed, message, attackOf) {
  const ctx = message?.flags?.pf2e?.context;
  if (ctx?.type !== "damage-roll" || ctx.isReroll) return null;
  const at = feed.findIndex((m) => m.id === message.id), before = feed.slice(0, at < 0 ? feed.length : at).filter((m) => isAttack(m) && !m.flags[MOD]?.damaged && (!running() || isLive(m.flags.pf2e.context?.options))).slice(-50);   // attackOf смотрит столько же; урон идущего сценария (общий бросок Двойного среза) — только по его атакам
  const found = attackOf(before.map((m) => ({ id: m.id, actor: m.actor, item: m.item, flags: { pf2e: m.flags.pf2e } })), message);
  return before.find((m) => m.id === found?.id) ?? null;
}

/**
 * Один разбор сообщения за проход: { tasks, card (модель карточки спасброска для «Другие»), covered }.
 * covered — все свои цели карточки в задачах или уже с итогом: ссылки броска Toolbelt на ней лишние.
 * У ведущего задач нет; ошибка в модели — тоже нет: кнопка остаётся на карточке.
 */
export function analyze(message, user, env = null) {
  const none = { tasks: [], card: null, covered: false };
  try {
    if (!user || user.isGM || !(message?.flags?.[MOD] || isAttack(message) || isStepCard(message))) return none;
    env ??= turnEnv();
    if (!env.turnSince) return none;
    if (isAttack(message)) return { ...none, tasks: strikeTasks(message, user, env) };
    if (promptOf(message)) return { ...none, tasks: promptTask(message, user, env) };
    const card = saveCard(message, user, env);
    if (!card) {
      // карточка уже не задача (бой кончился, прошлая сессия), но записанные итоги остаются — кнопка Toolbelt по ним лишняя
      const use = message.flags?.[MOD]?.use, own = (use?.targets ?? []).filter((t) => env.isOwner(t.key, use, user));
      return { ...none, tasks: [...hintTask(message, user, env), ...cardTasks(message, user, env, null)], covered: !!own.length && own.every((t) => !!use.state?.challenge?.results?.[t.key]) };
    }
    const tasks = saveTasks(message, user, env, card), keys = new Set(tasks.flatMap((t) => t.keys));
    tasks.push(...cardTasks(message, user, env, card));
    // ведёт модуль: задача, удержанный бросок, записанный итог или бросок самого модуля за NPC
    const { use } = card, mode = env.mode("challenge");
    const led = (r) => !r.waiting || keys.has(r.key) || !env.isOwner(r.key, use, user) || !!env.rollHeld?.(message, r.key)
      || (mode === "auto" && !env.isPc(r.key, use) && !use.state?.challenge?.rollTried?.[r.key]);
    const covered = mode !== "off" && !tbBroken.has(message.id) && card.vm.challenge.rows.length > 0 && card.vm.challenge.rows.every(led);
    return { tasks, card, covered };
  } catch (e) { console.error(`${MOD} | turn tasks`, e); return none; }
}

export const tasksOf = (message, user, env = null) => analyze(message, user, env).tasks;

/** Незавершённое чужое — только из того, что этот клиент и так видит (чужие подсказки — шёпоты, их здесь нет). */
function othersOf(message, card, user, env) {
  if (message.visible === false) return [];
  const { use, ck, ch, vm } = card, stat = plain((ck ?? ch).statistic).map(env.statLabel).join(" / ");
  const waiting = vm.challenge.rows.filter((r) => r.waiting && (ck ? env.isActorPc(use.actor) && !env.isActorOwner(use.actor, user) : env.isPc(r.key, use) && !env.isOwner(r.key, use, user)));
  if (ck && waiting.length) return [`${env.uuidName(use.actor)} — ${stat}`];
  const out = waiting.map((r) => `${r.name} — ${stat}`);
  // строки ведущего — только по текущему бою: по старым карточкам урон могли так и не нанести, и они висели бы вечно
  if (use.at?.combat && use.at.combat === env.currentCombat() && vm.challenge.rows.length && vm.challenge.resolved) {
    const item = use.item?.name ?? "";
    if (vm.path?.some((s) => s.id === "damage" && !s.done)) out.push({ gm: "gmDamage", item });
    else if (vm.challenge.summary != null && !vm.challenge.settled) out.push({ gm: "gmApply", item });
  }
  return out;
}

/** optional — необязательные действия своего хода: отдельная группа, в «Сейчас» и «Потом» не идут.
 * -> { now, later, optional, others, named (задачи у нескольких своих актёров — подписываем имя) }: сначала реакции (у них таймер), затем спасброски по времени, затем свой ход (новые раньше); picked — id, поднятый игроком из «Потом». */
export function collectTasks(messages, user, env = null, picked = null) {
  env ??= turnEnv();
  const tasks = [], others = [];
  for (const m of messages) {
    if (!m.flags?.[MOD] && !isAttack(m) && !isStepCard(m)) continue;
    const { tasks: own, card } = analyze(m, user, env);
    tasks.push(...own);
    if (!card) continue;
    try { others.push(...othersOf(m, card, user, env)); } catch (e) { console.error(`${MOD} | turn others`, e); }
  }
  const rank = (t) => (t.reaction ? 0 : t.type === "strike" || t.type === "card" ? 2 : 1);
  tasks.sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.at - a.at : a.at - b.at));
  const named = new Set(tasks.map((t) => t.actorUuid)).size > 1;
  const isOptional = (t) => t.type === "prompt" && !t.reaction;
  const later = tasks.filter((t) => !isOptional(t)), optional = tasks.filter(isOptional);
  const i = Math.max(0, later.findIndex((t) => t.id === picked));
  const [now = null] = later.splice(i, 1);
  return { now, later, ...(optional.length && { optional }), others: foldOthers(others, env), ...(named && { named }) };
}

/** Одинаковые строки — одной; долг ведущего — строка на вид: одна карточка по названию, несколько — числом. */
function foldOthers(others, env) {
  const lines = [...new Set(others.filter((x) => typeof x === "string"))];
  for (const kind of ["gmDamage", "gmApply"]) {
    const own = others.filter((x) => x.gm === kind);
    if (own.length) lines.push(own.length === 1 ? env.t(`turn.tab.${kind}`, { item: own[0].item }) : env.t(`turn.tab.${kind}Many`, { n: own.length }));
  }
  return lines;
}

// ---- строка «итог последнего своего действия»: выводится из лога, своих хранилищ нет ----

const CHECKS = /^(saving-throw|skill-check|perception-check|flat-check|counteract-check|check)$/;
/** Инициатива и чистая проверка снятия продолжительного урона — не действия игрока. */
const notAction = (m) => !!m.flags.core?.initiativeRoll || (m.flags.pf2e.context.type === "flat-check"
  && (m.item?.type === "condition" || !!m.flags.pf2e.context.options?.some((o) => o === "item:type:condition" || o === "item:slug:persistent-damage")));
const outcomeOf = (m, env) => (env.metagame.results && !m.blind ? m.flags.pf2e.context.outcome ?? null : null);
const loc = (key) => game.i18n.localize(key);
const degreeText = (degree, group = "Check") => (degree ? loc(`PF2E.Check.Result.Degree.${group}.${degree}`) : null);
/** Цель броска, кроме самого бросающего (у спасброска без источника pf2e пишет целью его же). */
const targetOf = (m) => {
  const t = m.flags.pf2e.context.target, token = docOf(t?.token);
  if (!token || (t.actor ?? token.actor?.uuid) === attacker(m)) return null;
  return seenName(token) || null;
};
/** Итог этих бросков модуль уже применил сам — переброс его не пересчитает. Освобождение с листа отличаем от своего по метке броска (escape.ESCAPE_OPT, fake-out.FAKE_OUT_OPT). */
function spent(m) {
  const options = m.flags.pf2e.context.options ?? [];
  return ["action:retch", "action:dirty-trick", "suffocating", "pf2e-automato:escape", "pf2e-automato:fake-out"].some((o) => options.includes(o));
}

function attackResult(m, env) {
  const degree = outcomeOf(m, env), spell = m.item?.type === "spell";
  const kind = spell ? loc("PF2E.SpellAttackLabel") : m.rolls?.[0]?.options?.action === "strike" ? loc("PF2E.WeaponStrikeLabel") : loc("PF2E.AttackLabel");
  // Удар сценария модуля не перебрасывают: урон по нему — дело модуля
  const ctx = m.flags.pf2e.context, auto = isLive(ctx.options) || (!ctx.isReroll && !!ctx.options?.includes(AUTO_DAMAGE));
  return { messageId: m.id, attackId: m.id, rollId: auto ? null : m.id, degree, degreeLabel: degreeText(degree, "Attack"), name: m.item?.name ?? kind, kind, target: targetOf(m), total: m.blind ? "?" : m.rolls?.[0]?.total };
}

/** Сумма урона или лечения и тип, если он один. */
function damageOf(m, env) {
  const rolls = m.rolls ?? [], heal = !!rolls[0]?.kinds?.has("healing") && !rolls[0].kinds.has("damage");
  const types = new Set(rolls.flatMap((r) => r.instances ?? []).map((i) => i.type)), [type] = types;
  return {
    label: heal ? loc("PF2E.TraitHealing") : loc("PF2E.DamageLabel"), total: m.blind ? "?" : rolls.reduce((n, r) => n + r.total, 0),
    type: !heal && types.size === 1 && type !== "untyped" ? env.damageLabel?.(type) ?? type : null
  };
}

/** Урон — одним блоком со своей атакой или со списком целей своей карточки; иначе сумма крупно. Искать не дальше карточки того же предмета. */
function damageResult(feed, i, user, env, seen) {
  const m = feed[i], dmg = damageOf(m, env), origin = m.flags.pf2e.origin?.uuid;
  let at = i - 1;
  while (at >= 0 && !(origin && seen(feed[at]) && isCard(feed[at]) && feed[at].flags?.pf2e?.origin?.uuid === origin)) at--;
  const found = env.attackOf?.(feed.slice(at + 1, i).filter(seen), m);
  const attack = found && feed.find((a) => a.id === found.id);
  if (attack) return { ...attackResult(attack, env), messageId: m.id, rollId: null, dmg };
  const card = at >= 0 ? targetsResult(feed[at], user, env) : null;
  if (card) return { ...card, messageId: m.id, dmg };
  return { messageId: m.id, degree: null, name: m.item?.name ?? dmg.label, kind: [dmg.label, dmg.type].filter(Boolean).join(" "), target: targetOf(m), total: dmg.total };
}

/** Спасбросок, навык, Восприятие, чистая проверка вне карточек модуля. */
function checkResult(m, env) {
  const ctx = m.flags.pf2e.context, opt = (re) => ctx.options?.map((o) => re.exec(o)?.[1]).find(Boolean);
  // действия pf2e (Освобождение, Деморализация, манёвры) не пишут check:statistic — характеристика из доменов броска, заголовок — название действия
  const slug = opt(/^check:statistic:([^:]+)$/) ?? ctx.domains?.find((d) => m.actor?.getStatistic?.(d));
  const stat = ctx.type === "flat-check" ? loc("PF2E.FlatCheck") : m.actor?.getStatistic?.(slug)?.label ?? env.statLabel(slug ?? ctx.type);
  const kind = ctx.type === "flat-check" ? null : ctx.type === "saving-throw" ? loc("PF2E.SavingThrow") : env.t(`turn.tab.kind.${ctx.type === "skill-check" ? "skill" : "check"}`);
  const act = opt(/^action:([^:]+)$/), actName = act ? globalThis.game?.pf2e?.actions?.get?.(act)?.name : null;
  const item = m.item?.name ?? (actName ? loc(actName) : null), degree = outcomeOf(m, env);
  return {
    messageId: m.id, rollId: m.id, degree, degreeLabel: degreeText(degree), name: item ?? stat, kind: item && kind ? `${kind} · ${stat}` : kind,
    target: targetOf(m), total: m.blind ? "?" : m.rolls?.[0]?.total
  };
}

/** Своя карточка с испытаниями целей: итоги списком | null — итоги ещё не записаны | undefined — нечего показывать. */
function targetsResult(m, user, env) {
  let use = m.flags?.[MOD]?.use;
  if (!use?.rule?.onUse?.challenge || use.rule.onUse.check || use.state?.yielded || isCounterGate(m)) return undefined;
  use = withTbTargets(m, use, env);
  if (!use.targets?.length) return undefined;
  const list = use.targets.flatMap((t) => {
    const r = use.state?.challenge?.results?.[t.key];
    if (!r) return [];
    const doc = docOf(t.uuid), degree = env.metagame.results ? DEGREES[r.degree] : null;
    // токен удалён: при скрытых именах pf2e чужое имя из записи не показываем
    return [{ name: seenName(doc ?? { name: t.name, playersCanSeeName: false }, !user.isGM), degree, degreeLabel: degreeText(degree) }];
  });
  if (!list.length) return null;
  // одна степень у всех целей — её тон; разные или не все бросили — нейтральный
  const same = list.length === use.targets.length && list.every((x) => x.degree === list[0].degree);
  return { messageId: m.id, degree: same ? list[0].degree : null, name: use.item?.name ?? m.item?.name ?? "", kind: loc(m.item?.type === "spell" ? "TYPES.Item.spell" : "PF2E.ActionTypeAction"), list };
}

/** Итог последнего своего действия (автор — этот игрок, или ГМ за его актёра) ->
 *  { messageId, degree, degreeLabel?, name, kind, target?, total?, dmg?, list?, attackId?, rollId?, key? } | null. Ошибка — блока нет. */
export function lastResult(user, env = null) {
  try { return findResult(user, env ?? turnEnv()); }
  catch (e) { console.error(`${MOD} | turn result`, e); return null; }
}

function findResult(user, env) {
  const feed = env.feed(), byRoll = new Map();
  let belt = null;   // спасбросок Toolbelt: сообщения броска нет, место в ленте — по id последнего сообщения на момент записи
  for (const m of feed) {
    const use = m.flags?.[MOD]?.use;
    for (const [key, r] of Object.entries(use?.state?.challenge?.results ?? {})) {
      if (r.rollMessageId) { byRoll.set(r.rollMessageId, { card: m, key }); continue; }
      const pos = r.after ? feed.findIndex((x) => x.id === r.after) : -1;
      if (pos > (belt?.pos ?? -1) && env.isOwner(key, withTbTargets(m, use, env), user)) belt = { pos, card: m, key };
    }
  }
  const beltLine = () => belt && { ...resultLine(belt.card, belt.key, env), messageId: belt.card.id, key: belt.key };
  // whisper мимо игрока `visible` не прячет — только isContentVisible; свой blind остаётся («?»)
  const seen = (m) => m.isContentVisible !== false || (m.author?.id === user.id && !!m.blind);
  const own = (m) => seen(m) && (m.author?.id === user.id || (!!m.author?.isGM && !!attacker(m) && env.isActorOwner(attacker(m), user)));
  for (let i = feed.length - 1; i >= 0; i--) {
    const m = feed[i], type = m.flags?.pf2e?.context?.type;
    if (!own(m)) continue;
    let line;
    if (isAttack(m)) { if (!isHeld(m) && !isCancelled(m)) line = attackResult(m, env); }
    else if (type === "damage-roll") { if (m.item?.type !== "condition") line = damageResult(feed, i, user, env, seen); }   // продолжительный урон — не действие
    else if (CHECKS.test(type)) {
      if (notAction(m)) continue;
      const card = !m.blind && byRoll.get(m.id);
      line = card ? { ...resultLine(card.card, card.key, env), messageId: m.id, rollId: m.id } : checkResult(m, env);
    } else if (isCard(m)) line = targetsResult(m, user, env);
    if (line?.rollId && spent(m)) line.rollId = null;
    if (line !== undefined) return belt && belt.pos >= i ? beltLine() : line;
  }
  return beltLine();
}

/** Итог из записи модуля; при скрытых результатах (метаигра) — без степени. */
export function resultLine(message, key, env = null) {
  const use = message?.flags?.[MOD]?.use, r = use?.state?.challenge?.results?.[key];
  if (!r) return null;
  env ??= turnEnv();
  const check = use.rule.onUse.check, ch = use.rule.onUse.challenge ?? check, stat = plain(ch.statistic).map(env.statLabel).join(" / ");
  const degree = !env.metagame || env.metagame.results ? DEGREES[r.degree] : null;
  const doc = check && docOf(use.targets?.find((t) => t.key === key)?.uuid);
  return {
    degree, degreeLabel: degreeText(degree), total: r.total, name: use.item?.name ?? stat,
    kind: check ? stat : `${loc("PF2E.SavingThrow")} · ${stat}`, target: (doc && seenName(doc)) || null
  };
}

// ---- «Ход стола» ведущего: что ждут карточки ----

const WAITING = new Set(["held", "player", "setDC", "toolbelt", "module", "yours"]);

/** Состояние строки цели: порядок проверок — первое совпадение | null — сказать нечего. */
function rowState(r, message, env, { use, ck, ch, vm }) {
  const st = use.state ?? {}, mode = env.mode("challenge");
  if (st.challenge?.results?.[r.key]) return "result";
  if (!r.waiting) return "immune";
  if (st.awaitingActions || st.counter?.reverted) return null;
  if (env.rollHeld?.(message, r.key)) return "held";
  if (mode === "off" || ck?.roll === "system") return null;
  // модуль не смог вычислить СЛ (saves.runChallenge) — без неё не бросит никто, и игрок тоже
  if (st.challenge?.dcFailed && !Number.isFinite(use.dc)) return "setDC";
  const pc = ck ? env.isActorPc(use.actor) : env.isPc(r.key, use);
  if (pc && env.online(ck ? use.actor : env.actorOf(r.key, use))) return "player";
  if (!ck && env.toolbelt) return "toolbelt";
  if (!pc && mode === "auto" && !st.challenge?.rollTried?.[r.key] && env.activeGM !== false) return "module";
  return "yours";
}

/** Текущий шаг карточки и ждёт ли он ведущего -> { step, badge } | null — карточка ничего не ждёт. */
function cardStep(message, env, card, rows) {
  const { use, ck, vm } = card, t = env.t, st = use.state ?? {}, ch = vm.challenge;
  const is = (step, badge = false, data) => ({ step: t(`turn.tab.gm.${step}`, data), badge });
  const author = () => env.sourceName(use) ?? env.uuidName(use.actor) ?? "";
  if (st.awaitingActions) return is("waitActions", false, { name: author() });
  const reverted = !!st.counter?.reverted, on = use.rule.onUse ?? {};
  const aiming = vm.path?.some((s) => s.id === "target" && !s.done) && (st.awaitingRegion || (on.targets === "area" && !st.area && !st.zone));
  if (!reverted && (vm.awaitingRegion || aiming)) return is("waitArea", false, { name: author() });

  const waiting = rows.filter((r) => WAITING.has(r.kind));
  if (waiting.length) {
    const count = (list) => (ck?.oneRoll ? 1 : list.length);
    const mine = waiting.filter((r) => r.kind === "yours" || r.kind === "toolbelt");
    if (mine.length) return is("yourRoll", true, { n: count(mine) });
    if (waiting.some((r) => r.kind === "setDC")) return is("setDC", true);
    const n = count(waiting), cat = new Intl.PluralRules(env.lang ?? "ru").select(n);
    return is(`waitRolls.${["one", "few", "many"].includes(cat) ? cat : "other"}`, false, { n });
  }

  // урон базового спасброска: бросить, затем нанести
  const results = st.challenge?.results, msg = st.basicDamage?.msg;
  if (!reverted && ch && env.mode("damage") !== "off" && ch.rows.some((r) => results?.[r.key])) {
    const dmg = msg && env.message(msg);
    if (vm.path?.some((s) => s.id === "damage" && !s.done) || (msg && !dmg)) {
      return env.isActorPc(use.actor) && env.online(use.actor) ? is("waitDamage", false, { name: author() }) : is("nextDamage", true);
    }
    const link = dmg && linkOf(dmg);
    if (link) {
      const plan = planBasicDamage(results, ch.rows.map((r) => r.key), link.done, { manual: true, table: link.table });
      if (plan.changed.length || pickRows(dmg, link.done, plan.fresh, (k) => env.tokenDoc(k, use)).length) return is("applyDamage", true);
    }
  }

  // эффекты: кнопку автора-игрока в сети ведущему не считаем
  const author_ = message.author, playerHere = !!author_ && !author_.isGM && !!author_.active;
  const derived = vm.derived.some((d) => d.canApply);
  const gm = !!ch?.rows.some((r) => r.canApply) || (derived && !(derivedSelfOnly(use) && playerHere));
  if (gm || derived || vm.useApply?.canApply) return is("effects", gm || !playerHere);
  return null;
}

function tableCard(message, user, env) {
  const use = message.flags?.[MOD]?.use;
  if (!use?.rule || use.state?.yielded || isCounterGate(message)) return null;
  if (use.at?.combat ? !env.combatStarted(use.at.combat) : (use.createdAt ?? 0) < env.turnSince) return null;
  const card = cardVm(message, user, env);
  if (!card) return null;
  const rows = (card.vm.challenge?.rows ?? []).map((r) => {
    const kind = rowState(r, message, env, card), res = card.use.state?.challenge?.results?.[r.key];
    if (kind !== "result") return { kind, name: r.name, state: kind && (kind === "immune" ? env.t("checks.immune") : env.t(`turn.tab.gm.row.${kind}`)) };
    const degree = env.t(`chat.degree.${DEGREES[res.degree]}`).replace(/^./, (c) => c.toUpperCase());
    const applied = card.use.state.challenge.applied?.[r.key] ? env.t("turn.tab.gm.row.applied") : null;
    return { kind, name: r.name, degree: DEGREES[res.degree], state: [degree, res.total, applied].filter((x) => x != null).join(" · ") };
  });
  const step = cardStep(message, env, card, rows);
  return step && {
    ...step, rows, id: message.id, messageId: message.id, at: message.timestamp ?? 0,
    title: card.use.item?.name ?? card.vm.title ?? env.t("chat.title"),
    dcValue: card.use.dc ?? card.ch?.dc?.value ?? null
  };
}

/** Вкладка ведущего -> { now (новейшая карточка с долгом или поднятая из «Ещё»), later, badge (id карточек, ждущих ведущего) }. */
export function tableModel(messages, user, env = null, picked = null) {
  env ??= turnEnv();
  const cards = [];
  for (const m of messages) {
    try { const c = tableCard(m, user, env); if (c) cards.push(c); }
    catch (e) { console.error(`${MOD} | turn table`, e); }
  }
  const badge = cards.filter((c) => c.badge).map((c) => c.id);
  cards.sort((a, b) => b.at - a.at);
  const [now = null] = cards.splice(Math.max(0, cards.findIndex((c) => c.id === picked)), 1);
  return { now, later: cards, badge };
}

/**
 * Строку спасброска у Toolbelt опознаём по имени токена и номеру среди одноимённых -> {name, nth} | null. Номер — в порядке строк Toolbelt у игрока
 * (createTargetsRows): скрытых токенов нет; свои, затем с игроком-владельцем, затем по имени.
 */
export function tbRowOf(targets, tokenId) {
  const hidden = (t) => !!t.hidden || (!t.hasPlayerOwner && !!t.scene?.tokenVision && !!t.actor?.hasCondition?.("unnoticed", "undetected"));
  const rows = (targets ?? []).filter((t) => !hidden(t))
    .sort((a, b) => !!b.isOwner - !!a.isOwner || !!b.hasPlayerOwner - !!a.hasPlayerOwner || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const t = rows.find((x) => x.id === tokenId);
  return t ? { name: t.name, nth: rows.filter((x) => x.name === t.name).indexOf(t) } : null;
}
