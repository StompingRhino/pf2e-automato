// «А что, если?»: отметки и шансы спасброска на задетых при любом размещении области с предметом-источником и прицеливание заклинанием до траты ячейки.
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

function onUseOf(source) {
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
  const name = (d) => game.i18n.localize(`PF2E.Check.Result.Degree.Check.${DEGREES[d]}`);
  const [a, b] = v.words.map(name);
  const who = textOf(L("whatif.save"), 11, MUTED, "400");
  const main = textOf(b ? L("whatif.either", { a, b: b.toLocaleLowerCase() }) : L("whatif.likely", { a: a.toLocaleLowerCase() }), 13, INK);
  const nums = (v.percents ?? []).map((n, d) => n && textOf(n, 12, DEGREE_COLORS[d])).filter(Boolean);
  const ends = v.percents ? [] : ["criticalFailure", "criticalSuccess"].map((d) => textOf(L(`turn.tab.deg.${d}`), 10, MUTED, "400"));   // без чисел полосу поясняют её концы
  const row = nums.reduce((sum, t) => sum + t.width + 8, -8);
  const w = Math.max(BAR, who.width, main.width, row) + 12;
  const h = who.height + main.height + 10 + ((nums[0] ?? ends[0])?.height ?? 0) + 8;
  const bg = new PIXI.Graphics().lineStyle(1, EDGE).beginFill(SHEET, 0.95).drawRoundedRect(-w / 2, -h, w, h, 4).endFill().lineStyle(0);
  let y = -h + 3;
  who.position.set(-who.width / 2, y); y += who.height;
  main.position.set(-main.width / 2, y); y += main.height + 2;
  v.stripe.forEach((color, i) => bg.beginFill(color).drawRect(-BAR / 2 + i, y, 1.5, 8).endFill());
  y += 10;
  let x = -row / 2;
  for (const t of nums) { t.position.set(x, y); x += t.width + 8; }
  if (ends.length) { ends[0].position.set(-BAR / 2, y); ends[1].position.set(BAR / 2 - ends[1].width, y); }
  const box = new PIXI.Container();
  box.addChild(bg, who, main, ...nums, ...ends);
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

/**
 * Проба спасброска под этой областью: (токен) => вид плашки | null («испытание не к нему» и режим «только отметка» — тоже null).
 * null вместо функции — спасброска нет. item — заклинание в круге сотворения (прицеливание) или предмет карточки.
 */
async function prober({ item, message, use, onUse, origin, caster }) {
  if (onUse?.check) return null;   // бросает автор, не цели
  const [{ saveCheck, rolledItem, resolveDC, challengeApplies }, { hasImmunity }, { opposed }, { odds, view }] =
    await Promise.all([import("./saves.mjs"), import("./checks.mjs"), import("./apply.mjs"), import("./odds-model.mjs")]);
  const thrown = message ? await rolledItem(message, use ?? { item: { uuid: origin } }) ?? item : item;
  const save = thrown?.system?.defense?.save;
  const challenge = onUse?.challenge ?? (save?.statistic && { statistic: save.statistic, basic: save.basic, dc: { source: "spell" } });
  if (!challenge) return null;
  const author = lookup(caster.actor) ?? thrown?.actor, authorActor = author?.actor ?? author;
  const dc = await resolveDC({ ...use, rule: { onUse: { challenge } } }, { item: thrown, actor: authorActor });
  if (dc == null) return null;
  const who = rules.challengeWho(challenge), side = lookup(caster.token)?.disposition ?? 1;
  return async (token) => {
    const actor = token.actor, exact = game.user.isGM || !!actor.hasPlayerOwner;
    const setting = exact ? "exact" : S.get("whatif.odds");
    if (setting === "mark") return null;
    if (who && (who === "enemy") !== opposed(side, token.disposition ?? 0)) return null;
    // «спасброска не будет» — только ведущему и по своим: пустая отметка у врага выдала бы игроку иммунитет или вид существа до траты ячейки
    if (exact && ((challenge.immunity && hasImmunity(actor, challenge.immunity, authorActor?.uuid)) || !challengeApplies(challenge, actor, authorActor?.uuid))) return null;
    const { stat, params } = saveCheck(actor, challenge, { dc, item: thrown, origin: authorActor, token });
    if (!stat) return null;
    // skipDialog и createMessage — на случай, если чья-то обёртка отдаст пробу в настоящий бросок
    const data = await checkHook.probe((mark) => stat.check.roll({ ...params, extraRollOptions: [...params.extraRollOptions, mark], skipDialog: true, createMessage: false }));
    return data && Number.isFinite(data.mod) && Number.isFinite(data.dc) ? view(odds(data), setting === "exact") : null;
  };
}

function ring(o, red) {
  const k = 1 / (canvas.stage.scale.x || 1), r = Math.max(o.w, o.h) / 2, { x, y } = o.center;
  // двойной обвод: читается и на тёмной, и на светлой карте
  return new PIXI.Graphics().lineStyle(6 * k, red ? PAPER : INK, 0.85).drawCircle(x, y, r).lineStyle(3 * k, red ? ERROR : PAPER, 1).drawCircle(x, y, r);
}

/** Сеанс отметок одного размещения: свой контейнер поверх заливки области (слой controls), чистит только своё. token — uuid токена автора. */
function session(data, token, hold, item) {
  const pf = data.flags.pf2e, message = pf.messageId ? game.messages.get(pf.messageId) : null, use = message?.flags?.[MOD]?.use;
  const onUse = use ? use.rule?.onUse : pf.origin?.uuid ? onUseOf({ origin: pf.origin }) : undefined;
  const caster = { token: token ?? use?.token, actor: use?.actor ?? pf.origin?.actor };
  const actor = lookup(caster.token)?.actor ?? lookup(caster.actor);
  const bad = harmful(lookup(pf.origin?.uuid), onUse);
  const source = item ?? lookup(pf.origin?.uuid) ?? message?.item;
  const chances = new Map(), wanted = [];   // id токена -> вид | null; отмеченные сейчас
  let roller = null, busy = false, dead = false;
  const box = new PIXI.Container(), farBox = new PIXI.Container();   // «Далеко» отдельно: она едет за курсором, остальное перерисовывать незачем
  box.eventMode = farBox.eventMode = "none";
  canvas.controls.addChild(box, farBox);
  const cards = new Map();   // вид -> готовая плашка: текст дорог, а проб и движений много
  const clear = (c) => { for (const x of c.removeChildren()) if (![...cards.values()].includes(x)) x.destroy({ children: true }); };
  let last = null, doc = null, timer = null;
  // пробы по одной и после отметок; ответ закрытому сеансу отбрасывается
  const pump = async () => {
    if (busy || !source?.actor?.isOwner) return;
    busy = true;
    try {
      const roll = await (roller ??= prober({ item: source, message, use, onUse, origin: pf.origin?.uuid, caster }));
      for (let t; roll && !dead && (t = wanted.find((w) => !chances.has(w.id)));) {
        chances.set(t.id, null);
        const found = await roll(t).catch((e) => { console.warn(`${MOD} | whatif odds`, e); return null; });
        if (dead) return;
        if (found) { chances.set(t.id, found); draw(); }
        await new Promise((r) => setTimeout(r));   // кадр курсору
      }
    } catch (e) { console.warn(`${MOD} | whatif odds`, e); }
    finally { busy = false; }
  };
  const draw = () => {
    try {
      hold?.();
      const marks = areaTokens(doc, onUse, caster).map((t) => {
        const kind = t.object && markOf(t, game.user.isGM, actor);
        return { t, kind: kind === "ally" && !bad ? "hit" : kind };   // красное — только у вредящей области
      }).filter((m) => m.kind);
      const far = farOf(doc, caster.token);
      wanted.splice(0, wanted.length, ...marks.map((m) => m.t));
      pump();
      clear(farBox);
      if (far) farBox.addChild(plate(L("whatif.far", far), far.at.x, far.at.y, true));
      const key = JSON.stringify([marks.map((m) => [m.t.id, m.kind, m.t.object.center, !!chances.get(m.t.id)]), canvas.stage.scale.x]);
      if (key === last) return;
      last = key;
      clear(box);
      for (const { t, kind } of marks) box.addChild(ring(t.object, kind === "ally"));   // сначала все кольца: плашку соседа они не перекрывают
      const k = 1 / (canvas.stage.scale.x || 1), taken = [], lifts = new Map();
      for (const { t: { id, object: o }, kind } of marks) {
        if (kind === "hit" && chances.get(id)) { lifts.set(id, 2 * k); continue; }   // шансы сами говорят, что задет
        const mark = plate(L(`whatif.${kind}`), o.center.x, o.center.y - o.h / 2, kind === "ally"), h = mark.h * k;
        box.addChild(mark);
        lifts.set(id, h + 2 * k);
        taken.push({ x: o.center.x - mark.w * k / 2, y: o.center.y - o.h / 2 - h, w: mark.w * k, h });
      }
      for (const { t } of [...marks].sort((a, b) => a.t.object.center.y - b.t.object.center.y)) {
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
  const later = () => { timer ??= setTimeout(() => { timer = null; if (doc && !box.destroyed) draw(); }, 0); };
  const hooks = ["refreshToken", "deleteToken", "canvasPan"].map((name) => [name, Hooks.on(name, later)]);
  return {
    update(document) { doc = document; draw(); },
    end() {
      dead = true;
      for (const [name, id] of hooks) Hooks.off(name, id);
      clearTimeout(timer);
      for (const c of [farBox, box, ...cards.values()]) if (!c.destroyed) c.destroy({ children: true });
    }
  };
}

let next = null;   // опции ближайшего размещения (прицеливание): placeTemplate pf2e своих не принимает
let farFor = null, installed = false;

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
  try { extra?.start?.(canvas.regions._placementContext); marks = session(data, extra?.token, extra?.hold, extra?.item); } catch (e) { console.warn(`${MOD} | whatif`, e); return placed; }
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
  if (!installed || !s?.area?.value || s.ritual || opts?.message === false || spell.parentItem) return false;
  if (!globalThis.canvas?.ready || !canvas.scene || !actor?.getActiveTokens?.(true, true).length) return false;
  if ((game.paused && !game.user.isGM) || !game.user.can("REGION_CREATE")) return false;
  if (s.traits?.value?.includes("aura")) return false;   // область ауры ставит модуль (use.mjs placeAura)
  if (Object.keys((spell.original ?? spell).system.overlays ?? {}).length) return false;   // вариант меняет область: выбирается на карточке
  // целиться незачем, если на задетых ничего не делается (Сигнализация и т. п.): не заставляем ставить ненужную область
  const onUse = onUseOf(spell);
  return harmful(spell, onUse) || !!onUse?.apply?.some((a) => a.to === "target");
}

const CARD_MS = 5000;
const waiting = new Map();   // uuid заклинания -> снять ожидание карточки: следующее сотворение им же свою карточку старому не отдаёт
export const dropWait = (spell) => waiting.get(spell.uuid)?.();

/** PF2e Toolbelt «действия из заклинаний» оборачивает cast и сотворения не ждёт. */
const unawaited = () => {
  try { return !!game.modules.get("pf2e-toolbelt")?.active && !!game.settings.get("pf2e-toolbelt", "actionable.spell"); } catch { return false; }
};

/** Карточка этого сотворения. false от cast — отказ. */
async function cardOf(spell, cast) {
  let card = null, seen, timer;
  const got = new Promise((r) => { seen = r; });
  const hook = Hooks.on("createChatMessage", (m) => { if (!card && m.isAuthor && !m.isRoll && m.flags?.pf2e?.origin?.uuid === spell.uuid) { card = m; seen(); } });
  const drop = () => { Hooks.off("createChatMessage", hook); seen(); };
  try {
    if ((await cast()) === false) return null;
    if (!card && unawaited()) {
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
 */
export async function aim(actor, spell, opts, cast, fallback) {
  const variant = spell.loadVariant?.({ castRank: spell.computeCastRank(opts.rank ?? spell.rank) }) ?? spell;
  // тот же выбор, что у pf2e в toMessage (speaker.token) — он же потом use.token карточки
  const token = actor.getActiveTokens(false, true).at(0);
  // эманация с дальностью исходит не от заклинателя (прислужник, точка прыжка): её место выбирают курсором
  const fromSelf = spell.system.area.type === "emanation" && !spell.system.range?.value;
  let note = null;
  const onKey = (ev) => {   // иначе Esc достанется открытому листу: core закрывает окна раньше, чем отменяет размещение
    if (ev.key !== "Escape") return;
    ev.preventDefault(); ev.stopPropagation();
    canvas.regions._cancelPlacement();
  };
  const release = () => { document.removeEventListener("keydown", onKey, true); if (note) ui.notifications.remove?.(note); note = null; };
  const start = (ctx) => {
    if (fromSelf) {
      extra.hold = () => {   // и потом: токен может переехать, пока целятся
        onToken(ctx.preview.document, ctx.shape, token);
        ctx.preview.renderFlags?.set({ refreshShapes: true });
      };
      extra.hold();
      ctx.onMove = () => false;
    }
    const confirm = ctx.preConfirm;   // дальность — до траты; preConfirm pf2e (конус, линия) сохраняем
    ctx.preConfirm = (a) => {
      if (confirm?.(a) === false) return false;
      const far = !(a.event?.altKey || game.keyboard?.isModifierActive?.("Alt")) && farOf(a.document, token.uuid);
      if (far) { ui.notifications.warn(L("zone.areaFar", far)); return false; }
    };
  };
  const extra = next = { used: false, token: token.uuid, item: variant, start, options: {
    createOptions: { pf2eAutomato: true },   // дальность уже проверена при клике (use.mjs onPreCreateRegion)
    preCommit: async ([doc]) => {   // ядро ждёт после клика и до создания региона
      release();
      if (fromSelf) onToken(doc, doc.shapes[0], token);   // токен мог переехать, пока целились
      const card = await cardOf(spell, cast);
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
    document.addEventListener("keydown", onKey, true);
    // поворот вторым щелчком pf2e включает только на квадратной сетке
    const type = spell.system.area.type, turn = (type === "cone" || type === "line") && canvas.grid?.isSquare;
    note = ui.notifications.info(L(turn ? "whatif.aimTurn" : "whatif.aim"), { permanent: true });
  }
  try { await placed; } finally { release(); }
}
