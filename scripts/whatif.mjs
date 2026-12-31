// «А что, если?»: отметки на задетых при любом размещении области с предметом-источником и прицеливание заклинанием до траты ячейки.
import { L, MOD } from "./util.mjs";
import * as rules from "./rules.mjs";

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

/** Плашка: центр снизу в (x, y), размер на экране не зависит от масштаба карты. */
function plate(text, x, y, red) {
  const box = new PIXI.Container();
  const label = new foundry.canvas.containers.PreciseText(text, new PIXI.TextStyle({ fontFamily: "Roboto, sans-serif", fontSize: 13, fontWeight: "600", fill: red ? PAPER : INK }));
  const w = label.width + 12, h = label.height + 4;
  const bg = new PIXI.Graphics().lineStyle(1, red ? PAPER : EDGE).beginFill(red ? ERROR : PAPER, 0.95).drawRoundedRect(-w / 2, -h, w, h, 3).endFill();
  label.position.set(-label.width / 2, -h + 2);
  box.addChild(bg, label);
  box.position.set(x, y);
  box.scale.set(1 / (canvas.stage.scale.x || 1));
  return box;
}

function ring(o, red) {
  const k = 1 / (canvas.stage.scale.x || 1), r = Math.max(o.w, o.h) / 2, { x, y } = o.center;
  // двойной обвод: читается и на тёмной, и на светлой карте
  return new PIXI.Graphics().lineStyle(6 * k, red ? PAPER : INK, 0.85).drawCircle(x, y, r).lineStyle(3 * k, red ? ERROR : PAPER, 1).drawCircle(x, y, r);
}

/** Сеанс отметок одного размещения: свой контейнер поверх заливки области (слой controls), чистит только своё. token — uuid токена автора. */
function session(data, token, hold) {
  const pf = data.flags.pf2e, use = pf.messageId ? game.messages.get(pf.messageId)?.flags?.[MOD]?.use : null;
  const onUse = use ? use.rule?.onUse : pf.origin?.uuid ? onUseOf({ origin: pf.origin }) : undefined;
  const caster = { token: token ?? use?.token, actor: use?.actor ?? pf.origin?.actor };
  const actor = lookup(caster.token)?.actor ?? lookup(caster.actor);
  const bad = harmful(lookup(pf.origin?.uuid), onUse);
  const box = new PIXI.Container();
  box.eventMode = "none";
  canvas.controls.addChild(box);
  let last = null, doc = null, timer = null;
  const draw = () => {
    try {
      hold?.();
      const marks = areaTokens(doc, onUse, caster).map((t) => {
        const kind = t.object && markOf(t, game.user.isGM, actor);
        return { t, kind: kind === "ally" && !bad ? "hit" : kind };   // красное — только у вредящей области
      }).filter((m) => m.kind);
      const far = farOf(doc, caster.token);
      const key = JSON.stringify([marks.map((m) => [m.t.id, m.kind, m.t.object.center]), far && [far.at.x, far.at.y], canvas.stage.scale.x]);
      if (key === last) return;
      last = key;
      for (const c of box.removeChildren()) c.destroy({ children: true });
      for (const { t, kind } of marks) box.addChild(ring(t.object, kind === "ally"));   // сначала все кольца: плашку соседа они не перекрывают
      for (const { t: { object: o }, kind } of marks) box.addChild(plate(L(`whatif.${kind}`), o.center.x, o.center.y - o.h / 2, kind === "ally"));
      if (far) box.addChild(plate(L("whatif.far", far), far.at.x, far.at.y, true));
    } catch (e) { console.warn(`${MOD} | whatif marks`, e); }   // отметки не должны ломать размещение
  };
  // токены ходят и карта зумится, пока целятся; refreshToken сыплется по кадрам — перерисовка одна на тик
  const later = () => { timer ??= setTimeout(() => { timer = null; if (doc && !box.destroyed) draw(); }, 0); };
  const hooks = ["refreshToken", "deleteToken", "canvasPan"].map((name) => [name, Hooks.on(name, later)]);
  return {
    update(document) { doc = document; draw(); },
    end() {
      for (const [name, id] of hooks) Hooks.off(name, id);
      clearTimeout(timer);
      if (!box.destroyed) box.destroy({ children: true });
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
  try { extra?.start?.(canvas.regions._placementContext); marks = session(data, extra?.token, extra?.hold); } catch (e) { console.warn(`${MOD} | whatif`, e); return placed; }
  marks.update(doc);   // сразу, не дожидаясь первого движения мыши
  return Promise.resolve(placed).finally(() => marks.end());
}

/** Идемпотентно; после ready. */
export async function install() {
  const P = globalThis.CONFIG?.Canvas?.layers?.regions?.layerClass?.prototype;
  if (installed || !P?.placeRegion) return;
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
  const extra = next = { used: false, token: token.uuid, start, options: {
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
