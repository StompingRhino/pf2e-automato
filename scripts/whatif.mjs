// «А что, если?»: отметки и шансы спасброска на задетых при любом размещении области с предметом-источником и прицеливание заклинанием до траты ячейки.
// Плашки и пробы общие с наведением на заклинание или Удар (whatif-hover.mjs).
import { L, MOD, DEGREES } from "./util.mjs";
import * as rules from "./rules.mjs";
import { S } from "./settings.mjs";
import * as checkHook from "./builtin/check-hook.mjs";

// PF2e (Areas of Effect): эманация, конус и линия исходят от создателя и его не задевают (эманация — «если не сказано иное»); взрыв/цилиндр задевают всех внутри, в т.ч. автора.
const SELF_EXCLUDED_SHAPES = new Set(["emanation", "cone", "line"]);
export const emanationDefault = (region) => SELF_EXCLUDED_SHAPES.has(region?.flags?.pf2e?.areaShape);
/** Исключать ли автора из целей области: явный onUse.excludeSelf важнее умолчания по фигуре. */
export const excludesAuthor = (onUse, region) => !!(onUse?.excludeSelf ?? emanationDefault(region));

/** Токены под областью — цели; caster: {token, actor} — uuid автора. */
export function areaTokens(region, onUse, caster) {
  const excl = excludesAuthor(onUse, region);
  return (region.parent?.tokens?.contents ?? [])
    .filter((t) => t.actor && t.testInsideRegion(region) && t.flags?.[MOD]?.summoned?.kind !== "object")   // токен удалённого актёра сорвал бы шаги остальным; дерево-объект не цель области (hazard держал бы урон)
    .filter((t) => !(excl && (caster?.token ? t.uuid === caster.token : t.actor?.uuid === caster?.actor)));
}

/** «ally» — сам заклинатель или его союзник, «hit» — прочие, null — не показывать: игроку не выдаём того, кого он не видит. */
export function markOf(doc, isGM, caster) {
  const actor = doc.actor;
  if (!isGM) {
    if (!doc.object?.visible && !doc.isOwner) return null;
    // чужие — не персонажи игроков и не свои токены
    if (!doc.isOwner && !actor?.hasPlayerOwner && actor?.hasCondition?.("undetected", "unnoticed")) return null;
  }
  return caster && (actor?.uuid === caster.uuid || actor?.isAllyOf?.(caster)) ? "ally" : "hit";
}

/** Вредит ли область: защита у заклинания, испытание в правиле или урон, который не только лечение. */
export function harmful(item, onUse) {
  return !!(item?.system?.defense || onUse?.challenge || Object.values(item?.system?.damage ?? {}).some((d) => {
    if (!d?.formula) return false;
    const kinds = new Set(d.kinds);
    return kinds.has("damage") || !kinds.has("healing");
  }));
}

/** Заклинание одних лечит, других ранит (Излечение, Касание пустоты): есть ли у него или его вариантов лечение. */
function heals(item) {
  const own = item?.original ?? item;
  // черта healing — у тех, кто лечит только текстом (Life's Fresh Bloom); решает всё равно spares/when по цели
  return !!item?.system?.traits?.value?.includes("healing") || [item, own, ...Object.values(own?._source?.system?.overlays ?? {})].some((x) => Object.values(x?.system?.damage ?? {}).some((d) => [...(d?.kinds ?? [])].includes("healing")));
}
/** Лечит ли эту цель — только однозначное: жизненная энергия живого, пустотная — того, кого лечит пустота. */
function restores(item, actor) {
  const energy = [...(item?.system?.traits?.value ?? []), ...Object.values(item?.system?.damage ?? {}).map((d) => d?.type)];
  if (!actor.isOfType?.("creature") || actor.modeOfBeing === "construct") return false;
  const negative = !!actor.attributes?.hp?.negativeHealing;
  return energy.includes("vitality") ? !negative : energy.includes("void") && negative;
}
/** Эту цель оно не ранит: урон только жизненной или пустотной энергией, а цели он не вредит. */
function spares(item, actor) {
  const types = Object.values(item?.system?.damage ?? {}).filter((d) => [...(d?.kinds ?? [])].includes("damage")).map((d) => d.type);
  return types.length > 0 && types.every((t) => ["vitality", "void"].includes(t) && (actor.modeOfBeing === "construct" || !actor.isAffectedBy(t)));
}

export function onUseOf(source) {
  try { return rules.resolveRule(source)?.rule?.onUse; } catch (e) { console.warn(`${MOD} | whatif rule`, e); }
}
const lookup = (uuid) => { try { return uuid ? fromUuidSync(uuid) : null; } catch { return null; } };

/** Дальность основания от токена автора: без него areaFarFor при двух токенах связанного актёра молча не проверяет. */
function farOf(doc, token) {
  const raw = doc.toObject();
  if (token && raw.flags?.pf2e?.origin) raw.flags.pf2e.origin.token = token;
  const far = farFor?.(raw, doc.parent);
  return far ? { ...far, at: raw.shapes.find((s) => s.type === "circle") } : null;
}

/* ---------- сокрытые и скрытые цели ---------- */

const SIGHT = ["darkvision", "greater-darkvision", "low-light-vision", "infrared-vision", "see-invisibility", "truesight"];
/** Пара в одном бою с pf2e-vision: видимость ведёт его матрица -> (кого, кто) => уровень; иначе null. */
function matrixOf(a, b) {
  const vision = game.modules.get("pf2e-vision"), store = vision?.active ? vision.api?.store : null, combat = a && b && store?.combatOf(a);
  return combat && combat === store.combatOf(b) ? (whom, who) => store.getLevel(whom.id, who.id, whom.parent) : null;
}
const visionSet = (key) => game.settings.get("pf2e-vision", key);
const hasFeat = (actor, slug) => (actor?.getRollOptions?.() ?? []).some((o) => o === `feat:${slug}` || o === `feature:${slug}`);

/** Как actor (токен src) видит doc: "undetected" | "hidden" | "concealed" | null. Без матрицы — по состояниям обоих. */
export function levelOf(actor, src, doc) {
  const seen = matrixOf(src, doc)?.(doc, src), on = (a, ...slugs) => !!a?.hasCondition?.(...slugs), target = doc.actor;
  const senses = actor?.system?.perception?.senses ?? [], precise = senses.some((s) => s.acuity === "precise" && !SIGHT.includes(s.type));   // другое точное чувство заменяет зрение
  if (seen ? ["undetected", "unnoticed"].includes(seen) : on(target, "undetected", "unnoticed")) return "undetected";
  if (seen ? seen === "hidden" : on(target, "hidden") || (!precise && (on(actor, "blinded")
    || (on(target, "invisible") && !senses.some((s) => ["see-invisibility", "truesight"].includes(s.type)))))) return "hidden";
  // сокрытие от эффекта (Размытие) действует на всех, ослепление — на всё, что видит сам атакующий; матрица их не ведёт
  return seen === "concealed" || on(target, "concealed") || (!precise && on(actor, "dazzled")) ? "concealed" : null;
}

/**
 * Чистая проверка, без которой нацеленное на doc сорвётся (PF2e: Удары, заклинания и эффекты с целью; не области) -> {level, dc} | null.
 * Сам бросок pf2e-vision проба не видит (createMessage: false), поэтому дважды не считается; в бою с ним уважаем его настройки.
 */
export function flatOf(actor, src, doc, attack = true) {
  const level = levelOf(actor, src, doc), ruled = !!matrixOf(src, doc);
  if (!level) return null;
  if (ruled) {
    const who = visionSet("flat.who");
    if (!visionSet("flat.enabled") || (!attack && !visionSet("flat.spells")) || (who !== "all" && (who === "pc") !== !!actor?.hasPlayerOwner)) return null;
  }
  let dc = game.modules.get("pf2e-vision")?.active ? Number(visionSet(`flat.dc.${level}`)) : level === "concealed" ? 5 : 11;
  // черты, меняющие эту проверку: Острые глаза и Бой вслепую. У NPC они — предметы; pf2e-vision их у NPC не учитывает, в его бою не учитываем и мы
  const owns = (slug) => hasFeat(actor, slug) || (!ruled && !!actor?.items?.some?.((i) => i.slug === slug));
  if (owns("keen-eyes")) dc = Math.min(dc, { concealed: 3, hidden: 9 }[level] ?? dc);
  if (owns("blind-fight")) { if (level === "concealed") return null; if (level === "hidden") dc = Math.min(dc, 5); }
  return { level, dc };
}

/** Атакующий скрыт от цели: pf2e-vision бросит атаку по застигнутой врасплох (его rolls.mjs; проба туда не доходит). */
export function unseenBy(src, doc) {
  const level = matrixOf(src, doc)?.(src, doc);
  return ["hidden", "undetected", "unnoticed"].includes(level) && !!visionSet("offguard.attack") && !(level === "hidden" && hasFeat(doc.actor, "blind-fight"));
}

/* ---------- отметки на холсте ---------- */

const INK = 0x2a2420, PAPER = 0xf8f4f1, EDGE = 0xbaa991, ERROR = 0x8c1c1c;   // DESIGN.md: ink, parchment, border, error
const MUTED = 0x5b5048, SHEET = 0xfffdf9, DEGREE_COLORS = [0xb00000, 0xb33a00, 0x1f3fbf, 0x1d6b1d];   // ink-muted, paper, степени
const BAR = 130;

const textOf = (text, size, fill, weight = "600") => new foundry.canvas.containers.PreciseText(text, new PIXI.TextStyle({ fontFamily: "Roboto, sans-serif", fontSize: size, fontWeight: weight, fill }));

/** Плашка: центр снизу в (x, y), размер на экране не зависит от масштаба карты. */
function plate(text, x, y, red) {
  const box = new PIXI.Container();
  const label = textOf(text, 13, red ? PAPER : INK);
  const w = label.width + 12, h = label.height + 4;
  const bg = new PIXI.Graphics().lineStyle(1, red ? PAPER : EDGE).beginFill(red ? ERROR : PAPER, 0.95).drawRoundedRect(-w / 2, -h, w, h, 3).endFill();
  label.position.set(-label.width / 2, -h + 2);
  box.addChild(bg, label);
  box.position.set(x, y);
  box.scale.set(1 / (canvas.stage.scale.x || 1));
  box.w = w; box.h = h;
  return box;
}

/** Плашка шансов (вариант В): чей бросок, самая вероятная степень, размытая полоса, при точных — проценты. Начало координат — как у plate. */
function oddsPlate(v) {
  const name = (d) => game.i18n.localize(`PF2E.Check.Result.Degree.${v.attack ? "Attack" : "Check"}.${DEGREES[d]}`);
  const [a, b] = v.words.map(name);
  const who = textOf(v.check ? L(v.penalty ? "whatif.checkMap" : "whatif.check", { n: v.penalty }) : !v.attack ? L("whatif.save") : v.penalty ? L("whatif.attackMap", { n: v.penalty }) : L("whatif.attack"), 11, MUTED, "400");
  const main = textOf(b ? L("whatif.either", { a, b: b.toLocaleLowerCase() }) : L("whatif.likely", { a: a.toLocaleLowerCase() }), 13, INK);
  const nums = (v.percents ?? []).map((n, d) => n && textOf(n, 12, DEGREE_COLORS[d])).filter(Boolean);
  const ends = v.percents ? [] : (v.attack ? ["whatif.critMiss", "whatif.critHit"] : ["turn.tab.deg.criticalFailure", "turn.tab.deg.criticalSuccess"]).map((d) => textOf(L(d), 10, MUTED, "400"));   // без чисел полосу поясняют её концы
  const row = nums.reduce((sum, t) => sum + t.width + 8, -8);
  const span = Math.max(BAR, ends.reduce((sum, t) => sum + t.width + 10, -10));
  // степени выше — для пройденной проверки; сорвётся ли до броска, говорит эта строка
  const flat = v.flat && textOf(L(v.percents ? "whatif.flatExact" : "whatif.flatVague", { name: game.i18n.localize(`PF2E.condition.${v.flat.level}.name`), p: (v.flat.dc - 1) * 5 }), 11, INK, "400");
  const w = Math.max(span, who.width, main.width, row, flat?.width ?? 0) + 12;
  const h = who.height + main.height + 10 + ((nums[0] ?? ends[0])?.height ?? 0) + 8 + (flat?.height ?? 0);
  const bg = new PIXI.Graphics().lineStyle(1, EDGE).beginFill(SHEET, 0.95).drawRoundedRect(-w / 2, -h, w, h, 4).endFill().lineStyle(0);
  let y = -h + 3;
  who.position.set(-who.width / 2, y); y += who.height;
  main.position.set(-main.width / 2, y); y += main.height + 2;
  v.stripe.forEach((color, i) => bg.beginFill(color).drawRect(-BAR / 2 + i, y, 1.5, 8).endFill());
  y += 10;
  let x = -row / 2;
  for (const t of nums) { t.position.set(x, y); x += t.width + 8; }
  if (ends.length) { ends[0].position.set(-span / 2, y); ends[1].position.set(span / 2 - ends[1].width, y); }
  if (flat) flat.position.set(-flat.width / 2, y + ((nums[0] ?? ends[0])?.height ?? 0));
  const box = new PIXI.Container();
  box.addChild(bg, who, main, ...nums, ...ends, ...(flat ? [flat] : []));
  box.w = w; box.h = h;
  return box;
}

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Место плашки: над своей отметкой, занято — под токеном, дальше стопкой вверх. */
function seat(box, o, lift, taken) {
  const k = 1 / (canvas.stage.scale.x || 1), w = box.w * k, h = box.h * k, over = o.center.y - o.h / 2 - lift;
  const rect = (bottom) => ({ x: o.center.x - w / 2, y: bottom - h, w, h });
  const spot = [over, o.center.y + o.h / 2 + h, over - h, over - 2 * h, over - 3 * h].map(rect).find((r) => !taken.some((t) => overlaps(r, t))) ?? rect(over);
  taken.push(spot);
  box.position.set(o.center.x, spot.y + h);
}

/** Каким видеть бросок по этому актёру: ведущему и по персонажам игроков — точно, остальное решает настройка ведущего. */
export const modeFor = (actor) => (game.user.isGM || actor.hasPlayerOwner ? "exact" : S.get("whatif.odds"));

/** Вид плашки по холостому броску: roll(mark) зовёт pf2e. offGuard — цель врасплох, о чём pf2e ещё не знает (unseenBy). */
export async function chance(roll, mode, offGuard = false) {
  const { odds, view } = await import("./odds-model.mjs"), data = await checkHook.probe(roll);
  if (offGuard && data?.target && !data.options.has("target:condition:off-guard")) {
    const clone = data.target.clone({ items: [...data.target._source.items, game.pf2e.ConditionManager.getCondition("off-guard").toObject()] }, { keepId: true });
    data.dc = clone.getStatistic(data.slug)?.dc.value ?? data.dc;
  }
  return data && Number.isFinite(data.mod) && Number.isFinite(data.dc) ? view(odds(data), mode === "exact") : null;
}

/**
 * Проба спасброска от этого предмета: (токен) => вид плашки | null («испытание не к нему» и режим «только отметка» — тоже null).
 * null вместо функции — спасброска нет. item — заклинание в круге сотворения (прицеливание) или предмет карточки.
 */
export async function prober({ item, message, use, onUse, origin, caster }) {
  if (onUse?.check) return null;   // бросает автор, не цели
  const [{ saveCheck, rolledItem, resolveDC, challengeApplies }, { hasImmunity }, { opposed }] =
    await Promise.all([import("./saves.mjs"), import("./checks.mjs"), import("./apply.mjs")]);
  const thrown = message ? await rolledItem(message, use ?? { item: { uuid: origin } }) ?? item : item;
  const save = thrown?.system?.defense?.save;
  const challenge = onUse?.challenge ?? (save?.statistic && { statistic: save.statistic, basic: save.basic, dc: { source: "spell" } });
  if (!challenge) return null;
  const author = lookup(caster.actor) ?? thrown?.actor, authorActor = author?.actor ?? author;
  const dc = await resolveDC({ ...use, rule: { onUse: { challenge } } }, { item: thrown, actor: authorActor });
  if (dc == null) return null;
  const healing = heals(thrown);
  const who = rules.challengeWho(challenge), side = lookup(caster.token)?.disposition ?? 1;
  return async (token) => {
    const actor = token.actor, exact = game.user.isGM || !!actor.hasPlayerOwner, mode = modeFor(actor);
    if (mode === "mark") return null;
    if (who && (who === "enemy") !== opposed(side, token.disposition ?? 0)) return null;
    if (healing && (challenge.when ? !challengeApplies(challenge, actor, authorActor?.uuid) : spares(thrown, actor))) return null;   // его лечит: полоса спасброска врала бы любому
    // в остальном «спасброска не будет» — только ведущему и по своим: пустая отметка у врага выдала бы игроку иммунитет или вид существа до траты ячейки
    if (exact && ((challenge.immunity && hasImmunity(actor, challenge.immunity, authorActor?.uuid)) || !challengeApplies(challenge, actor, authorActor?.uuid))) return null;
    const { stat, params } = saveCheck(actor, challenge, { dc, item: thrown, origin: authorActor, token });
    if (!stat) return null;
    // skipDialog и createMessage — на случай, если чья-то обёртка отдаст пробу в настоящий бросок
    return chance((mark) => stat.check.roll({ ...params, extraRollOptions: [...params.extraRollOptions, mark], skipDialog: true, createMessage: false }), mode);
  };
}

function ring(o, red) {
  const k = 1 / (canvas.stage.scale.x || 1), r = Math.max(o.w, o.h) / 2, { x, y } = o.center;
  // двойной обвод: читается и на тёмной, и на светлой карте
  return new PIXI.Graphics().lineStyle(6 * k, red ? PAPER : INK, 0.85).drawCircle(x, y, r).lineStyle(3 * k, red ? ERROR : PAPER, 1).drawCircle(x, y, r);
}

/**
 * Слой плашек на карте — общий у размещения области и наведения на заклинание или Удар; чистит только своё.
 * marks() -> [{ t: TokenDocument, label?, red?, ring?, soft? }]: soft — подпись уступает место шансам; far() -> {d, r, at} | null — «Далеко» у курсора.
 * roller() -> Promise<(TokenDocument) => вид | null> | null: пересоздаётся, когда данные боя изменились. actor — автор: его изменения и изменения целей меняют шансы.
 */
export function layer({ marks, far, roller, actor }) {
  const chances = new Map(), fresh = new Map(), wanted = [];   // id токена -> вид; id -> поколение данных, для которого посчитано; отмеченные сейчас
  let roll = null, gen = 0, busy = false, dead = false, last = null, timer = null, aging = null;
  const box = new PIXI.Container(), farBox = new PIXI.Container();   // «Далеко» отдельно: она едет за курсором, остальное перерисовывать незачем
  box.eventMode = farBox.eventMode = "none";
  canvas.controls.addChild(box, farBox);
  const cards = new Map();   // вид -> готовая плашка: текст дорог, а проб и движений много
  const clear = (c) => { for (const x of c.removeChildren()) if (![...cards.values()].includes(x)) x.destroy({ children: true }); };
  // пробы по одной и после отметок; ответ закрытому слою отбрасывается
  const age = (t) => fresh.get(t.id) ?? -1;
  const pump = async () => {
    if (busy || !roller) return;
    busy = true;
    try {
      for (;;) {
        const t = wanted.filter((w) => age(w) !== gen).sort((a, b) => age(a) - age(b))[0], at = gen;   // давно не считанные вперёд: частые изменения не морят последних
        if (!t || dead) return;
        const mine = await (roll ??= roller());
        if (!mine || dead) return;
        if (at !== gen) continue;   // данные сменились, пока проба собиралась (СЛ в ней уже старая)
        fresh.set(t.id, at);
        const found = await mine(t).catch((e) => { console.warn(`${MOD} | whatif odds`, e); return null; });
        if (dead) return;
        const old = chances.get(t.id), card = cards.get(old);
        if (found || old) {   // прежняя плашка стоит, пока нет новой
          cards.delete(old);   // с карты её снимет draw
          if (card && !card.parent) card.destroy({ children: true });
          chances.set(t.id, found);
          last = null;
          draw();
        }
        await new Promise((r) => setTimeout(r));   // кадр курсору
      }
    } catch (e) { console.warn(`${MOD} | whatif odds`, e); }
    finally { busy = false; }
  };
  const draw = () => {
    try {
      const list = marks(), away = far?.();
      wanted.splice(0, wanted.length, ...list.map((m) => m.t));
      pump();
      clear(farBox);
      if (away) farBox.addChild(plate(L("whatif.far", away), away.at.x, away.at.y, true));
      const key = JSON.stringify([list.map((m) => [m.t.id, m.label, m.t.object.center]), canvas.stage.scale.x]);
      if (key === last) return;
      last = key;
      clear(box);
      for (const m of list) if (m.ring) box.addChild(ring(m.t.object, m.red));   // сначала все кольца: плашку соседа они не перекрывают
      const k = 1 / (canvas.stage.scale.x || 1), taken = [], lifts = new Map();
      for (const { t: { id, object: o }, label, red, soft } of list) {
        if (!label || (soft && chances.get(id))) { lifts.set(id, 2 * k); continue; }   // шансы сами говорят, что задет
        const mark = plate(label, o.center.x, o.center.y - o.h / 2, red), h = mark.h * k;
        box.addChild(mark);
        lifts.set(id, h + 2 * k);
        taken.push({ x: o.center.x - mark.w * k / 2, y: o.center.y - o.h / 2 - h, w: mark.w * k, h });
      }
      for (const { t } of [...list].sort((a, b) => a.t.object.center.y - b.t.object.center.y)) {
        const found = chances.get(t.id);
        if (!found) continue;
        const card = cards.get(found) ?? oddsPlate(found);
        cards.set(found, card);
        card.scale.set(k);
        seat(card, t.object, lifts.get(t.id), taken);
        box.addChild(card);
      }
    } catch (e) { console.warn(`${MOD} | whatif marks`, e); }   // отметки не должны ломать размещение
  };
  // токены ходят и карта зумится, пока целятся; refreshToken сыплется по кадрам — перерисовка одна на тик
  const later = () => { timer ??= setTimeout(() => { timer = null; if (!dead) draw(); }, 0); };
  // шансы уже другие: сдвинулся любой токен (фланг, дальность) или изменились автор и цели; пачка изменений — один пересчёт
  const stale = () => { if (!dead) aging ??= setTimeout(() => { aging = null; gen++; roll = null; draw(); }, 150); };
  const moved = (doc) => { stale(); doc.object?.movementAnimationPromise?.then(stale, () => {}); };   // пока едет, pf2e меряет от промежуточного места
  const touched = (doc) => { const a = doc.actor ?? doc; if ([actor, ...wanted.map((t) => t.actor)].some((x) => x && (x === a || x.uuid === a.uuid))) stale(); };
  const on = (fn, ...names) => names.map((name) => [name, Hooks.on(name, fn)]);
  const hooks = [...on(later, "refreshToken", "deleteToken", "canvasPan"), ...on(moved, "updateToken"), ...on(touched, "updateActor", "createItem", "updateItem", "deleteItem")];
  return {
    draw, later,
    end() {
      dead = true;
      for (const [name, id] of hooks) Hooks.off(name, id);
      clearTimeout(timer);
      clearTimeout(aging);
      for (const c of [farBox, box, ...cards.values()]) if (!c.destroyed) c.destroy({ children: true });
    }
  };
}

/** Отметки одного размещения области. token — uuid токена автора. */
function session(data, token, hold, item, noOdds) {
  const pf = data.flags.pf2e, message = pf.messageId ? game.messages.get(pf.messageId) : null, use = message?.flags?.[MOD]?.use;
  // заклинание свитка или жезла по uuid не находится: при прицеливании предмет передан, на карточке — message.item
  const source = item ?? lookup(pf.origin?.uuid) ?? message?.item;
  const onUse = use ? use.rule?.onUse : item ? onUseOf(item) : pf.origin?.uuid ? onUseOf({ origin: pf.origin }) : undefined;
  const caster = { token: token ?? use?.token, actor: use?.actor ?? pf.origin?.actor };
  const actor = lookup(caster.token)?.actor ?? lookup(caster.actor);
  const bad = harmful(source, onUse);
  let doc = null;
  // кого не ранит — тем же признаком, что прячет полосу спасброска (prober)
  const spared = (a) => heals(source) && (onUse?.challenge?.when ? !challengeApplies(onUse.challenge, a, actor?.uuid) : spares(source, a));
  const plates = layer({
    actor,
    marks: () => {
      hold?.();
      return areaTokens(doc, onUse, caster).map((t) => {
        const kind = t.object && markOf(t, game.user.isGM, actor), safe = !!kind && bad && spared(t.actor);
        const red = kind === "ally" && bad && !safe;   // красное — только у вредящей области и тех, кому она вредит
        // «Лечит» по чужому выдаёт вид существа — не больше, чем полоса: в режиме «только отметка» и без сотворителя (noOdds) её нет
        const healed = safe && modeFor(t.actor) !== "mark" && (!noOdds || modeFor(t.actor) === "exact") && restores(source, t.actor);
        return kind && { t, label: L(red ? "whatif.ally" : healed ? "whatif.heals" : "whatif.hit"), red, ring: true, soft: !red };
      }).filter(Boolean);
    },
    far: () => farOf(doc, caster.token),
    roller: !noOdds && source?.actor?.isOwner ? () => prober({ item: source, message, use, onUse, origin: pf.origin?.uuid, caster }) : null
  });
  return { update(document) { doc = document; plates.draw(); }, end: plates.end };
}

let next = null;   // опции ближайшего размещения (прицеливание): placeTemplate pf2e своих не принимает
let farFor = null, challengeApplies = null, installed = false;

/** Обёртка RegionLayer#placeRegion: туда сходятся кнопка карточки, @Template, placeAreaButton и прицеливание. */
export function placeWrapped(orig, data, options = {}) {
  const extra = next;
  next = null;
  const opts = { ...options, ...extra?.options };
  if (extra) extra.used = true;
  const pf = data?.flags?.pf2e;
  if (!pf?.origin?.uuid && !pf?.messageId) return orig(data, opts);   // палитра ведущего: предмета-источника нет
  let marks = null;
  const prev = opts.onChange;
  opts.onChange = (a) => { prev?.(a); marks?.update(a.document); };
  const placed = orig(data, opts);
  const doc = canvas.regions._placementContext?.preview?.document;
  if (!doc) return placed;
  try { extra?.start?.(canvas.regions._placementContext); marks = session(data, extra?.token, extra?.hold, extra?.item, extra?.noOdds); } catch (e) { console.warn(`${MOD} | whatif`, e); return placed; }
  marks.update(doc);   // сразу, не дожидаясь первого движения мыши
  return Promise.resolve(placed).finally(() => marks.end());
}

/** Идемпотентно; после ready. */
export async function install() {
  const P = globalThis.CONFIG?.Canvas?.layers?.regions?.layerClass?.prototype;
  if (installed || !P?.placeRegion) return;
  checkHook.install();   // пробе шансов нужна обёртка Check.roll, даже если запреты-подписчики выключены
  try {
    ({ areaFarFor: farFor } = await import("./zone.mjs"));   // лениво: zone тянет весь конвейер
    ({ challengeApplies } = await import("./saves.mjs"));
    if (game.modules.get("lib-wrapper")?.active && globalThis.libWrapper) {
      libWrapper.register(MOD, "CONFIG.Canvas.layers.regions.layerClass.prototype.placeRegion", function (wrapped, ...a) { return placeWrapped(wrapped, ...a); }, "WRAPPER");
    } else {
      const orig = P.placeRegion;
      P.placeRegion = function (...a) { return placeWrapped(orig.bind(this), ...a); };
    }
    installed = true;
  } catch (e) {
    console.warn(`${MOD} | whatif wrap`, e);
    if (game.user?.isGM) ui.notifications.warn(L("builtin.wrapFailed", { what: "whatif", error: e?.message ?? e }));
  }
}

/* ---------- прицеливание до траты ---------- */

/** Можно ли прицелиться этим заклинанием до сотворения; нет — старый порядок (карточка, потом область). */
export function canAim(actor, spell, opts) {
  const s = spell?.system;
  if (!installed || !s?.area?.value || s.ritual || opts?.message === false) return false;
  if (!globalThis.canvas?.ready || !canvas.scene || !actor?.getActiveTokens?.(true, true).length) return false;
  if ((game.paused && !game.user.isGM) || !game.user.can("REGION_CREATE")) return false;
  if (s.traits?.value?.includes("aura")) return false;   // область ауры ставит модуль (use.mjs placeAura)
  if (!opts?.chosen && Object.keys((spell.original ?? spell).system.overlays ?? {}).length) return false;   // вариант меняет область: сначала выбирают его (chosen)
  // целиться незачем, если на задетых ничего не делается (Сигнализация и т. п.): не заставляем ставить ненужную область
  const onUse = onUseOf(spell);
  return harmful(spell, onUse) || !!onUse?.apply?.some((a) => a.to === "target");
}

/**
 * Заклинание в свитке, жезле, самоцвете — с записью, которую возьмёт pf2e (ConsumablePF2e#castEmbeddedSpell): по ней СЛ и атака.
 * entry нет (Trick Magic Item: навык выбирают после) — чисел не узнать. null — заклинания внутри нет.
 */
export function inItem(actor, item) {
  const spell = item?.embeddedSpell;
  if (!spell) return null;
  const entry = [...(actor.spellcasting ?? [])].filter((e) => e.statistic && e.canCast?.(spell, { origin: item }))
    .sort((a, b) => b.statistic.dc.value - a.statistic.dc.value)[0];
  return { entry, spell: (entry && spell.loadVariant?.({ castRank: spell.rank, entryId: entry.id })) ?? spell };
}

const CARD_MS = 5000;
const waiting = new Map();   // uuid заклинания -> снять ожидание карточки: следующее сотворение им же свою карточку старому не отдаёт
export const dropWait = (spell) => waiting.get(spell.uuid)?.();

/** PF2e Toolbelt «действия из заклинаний» оборачивает cast и сотворения не ждёт. */
const unawaited = () => {
  try { return !!game.modules.get("pf2e-toolbelt")?.active && !!game.settings.get("pf2e-toolbelt", "actionable.spell"); } catch { return false; }
};

/** Карточка этого сотворения. false от cast — отказ; wait — cast не ждёт сотворения (ConsumablePF2e#consume). */
async function cardOf(spell, cast, wait) {
  let card = null, seen, timer;
  const got = new Promise((r) => { seen = r; });
  const hook = Hooks.on("createChatMessage", (m) => { if (!card && m.isAuthor && !m.isRoll && m.flags?.pf2e?.origin?.uuid === spell.uuid) { card = m; seen(); } });
  const drop = () => { Hooks.off("createChatMessage", hook); seen(); };
  try {
    if ((await cast()) === false) return null;
    if (!card && (wait || unawaited())) {
      waiting.set(spell.uuid, drop);   // только здесь: сотворение, которое ещё пишет карточку, снимать нельзя
      await Promise.race([got, new Promise((r) => { timer = setTimeout(r, CARD_MS); })]);
    }
    return card;
  } finally {
    clearTimeout(timer);
    Hooks.off("createChatMessage", hook);
    if (waiting.get(spell.uuid) === drop) waiting.delete(spell.uuid);
  }
}

/** Эманация держится на токене автора: фигура встаёт на него (за курсором не ходит). shape — фигура размещения или документа. */
const onToken = (doc, shape, token) => {
  const { x, y, width, height, shape: kind } = token._source;
  shape.updateSource({ base: { type: "token", x, y, width, height, shape: kind } });
  doc.updateSource({ shapes: [shape] });
};

/**
 * Шаблон за курсором → клик: cast() (трата и карточка) и регион на выбранном месте; отмена — ничего.
 * cast() -> false, если запрет сработал повторно. fallback — сотворить без прицеливания, если размещение перехватить не удалось.
 * item — для заклинания из предмета: {wait — карточку ждать после cast, noOdds — СЛ заранее неизвестна}.
 */
export async function aim(actor, spell, opts, cast, fallback, item = {}) {
  const variant = spell.loadVariant?.({ castRank: spell.computeCastRank(opts.rank ?? spell.rank) }) ?? spell;
  // тот же выбор, что у pf2e в toMessage (speaker.token) — он же потом use.token карточки
  const token = actor.getActiveTokens(false, true).at(0);
  // эманация с дальностью исходит не от заклинателя (прислужник, точка прыжка): её место выбирают курсором
  const fromSelf = spell.system.area.type === "emanation" && !spell.system.range?.value;
  let note = null;
  const release = () => { if (note) ui.notifications.remove?.(note); note = null; };
  const start = (ctx) => {
    if (fromSelf) {
      extra.hold = () => {   // и потом: токен может переехать, пока целятся
        onToken(ctx.preview.document, ctx.shape, token);
        ctx.preview.renderFlags?.set({ refreshShapes: true });
      };
      extra.hold();
      ctx.onMove = () => false;
    }
    ctx.preSkip = () => { canvas.regions._cancelPlacement(); return false; };   // правая кнопка — отмена сразу; у pf2e первое нажатие лишь возвращает конус и линию к точке
    const confirm = ctx.preConfirm;   // дальность — до траты; preConfirm pf2e (конус, линия) сохраняем
    ctx.preConfirm = (a) => {
      if (confirm?.(a) === false) return false;
      const far = !(a.event?.altKey || game.keyboard?.isModifierActive?.("Alt")) && farOf(a.document, token.uuid);
      if (far) { ui.notifications.warn(L("zone.areaFar", far)); return false; }
    };
  };
  const extra = next = { used: false, token: token.uuid, item: variant, noOdds: item.noOdds, start, options: {
    createOptions: { pf2eAutomato: true },   // дальность уже проверена при клике (use.mjs onPreCreateRegion)
    preCommit: async ([doc]) => {   // ядро ждёт после клика и до создания региона
      release();
      if (fromSelf) onToken(doc, doc.shapes[0], token);   // токен мог переехать, пока целились
      const card = await cardOf(spell, cast, item.wait);
      if (!card) return false;
      doc.updateSource({ "flags.pf2e.messageId": card.id });
      return true;
    }
  } };
  let placed;
  try { placed = variant.placeTemplate(); } finally { next = null; }
  if (!extra.used) {   // pf2e не дошёл до placeRegion (или чужая обёртка отложила вызов)
    canvas.regions._cancelPlacement();
    Promise.resolve(placed).catch((e) => console.warn(`${MOD} | whatif`, e));
    return fallback();
  }
  if (canvas.regions._placementContext) {
    document.activeElement?.blur?.();   // пробел/ввод не должны нажать «Сотворить» ещё раз
    // поворот вторым щелчком pf2e включает только на квадратной сетке
    const type = spell.system.area.type, turn = (type === "cone" || type === "line") && canvas.grid?.isSquare;
    note = ui.notifications.info(L(turn ? "whatif.aimTurn" : "whatif.aim"), { permanent: true });
  }
  try { await placed; } finally { release(); }
}
