// «А что, если?» 1а: прицеливание до траты ячейки (wrapCast + whatif.aim), отметки задетых, фильтры видимости.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as whatif from "../scripts/whatif.mjs";
import { wrapCast, unchecked } from "../scripts/builtin/impulse-gate.mjs";

const hooks = new Map();   // имя -> Set(fn)
const fire = (name, ...a) => { for (const fn of [...(hooks.get(name) ?? [])]) fn(...a); };
const hookCount = () => [...hooks.values()].reduce((n, s) => n + s.size, 0);
const keys = new Set(), warns = [], notes = [], texts = [], world = new Map();
let alt = false, ctx = null, resolvePlace = null, toolbelt = false;
const tick = () => new Promise((r) => setTimeout(r, 5));

globalThis.Hooks = {
  on: (name, fn) => { if (!hooks.has(name)) hooks.set(name, new Set()); hooks.get(name).add(fn); return fn; },
  off: (name, fn) => hooks.get(name)?.delete(fn)
};
globalThis.ui = { notifications: { warn: (m) => warns.push(m), info: (m) => notes.push(m), remove() {} } };
globalThis.document = { addEventListener: (_n, fn) => keys.add(fn), removeEventListener: (_n, fn) => keys.delete(fn) };
globalThis.fromUuidSync = (uuid) => world.get(uuid) ?? null;
const modules = new Map();
globalThis.game = {
  user: { id: "u", isGM: true, can: () => true }, paused: false, messages: { contents: [], get: () => null },
  settings: { get: (mod) => (mod === "pf2e-toolbelt" ? toolbelt : "off") }, keyboard: { isModifierActive: () => alt },
  i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules, combats: []
};

// ядро: placeRegion отменяет прежнее размещение, открывает новое и отдаёт промис; клик/отмену делает тест
class Layer {
  placeRegion(data, options) {
    this._cancelPlacement();
    return new Promise((resolve) => {
      resolvePlace = resolve;
      const shapes = data.shapes.map((s) => ({ ...s, updateSource(u) { Object.assign(this, u); } }));
      const doc = {
        parent: canvas.scene, shapes, flags: data.flags,
        toObject() { return JSON.parse(JSON.stringify({ flags: this.flags, shapes: this.shapes })); },
        updateSource(u) { if (u.shapes) this.shapes = u.shapes; }
      };
      ctx = { data, options, shape: shapes[0], preview: { document: doc } };
      this._placementContext = ctx;
    });
  }
  _cancelPlacement() { if (this._placementContext) { this._placementContext = null; resolvePlace(null); } }
}
const chain = new Proxy({}, { get: (_t, k, me) => (k === "then" ? undefined : () => me) });
globalThis.CONFIG = { Canvas: { layers: { regions: { layerClass: Layer } } } };
globalThis.foundry = {
  data: { regionBehaviors: { RegionBehaviorType: class {} } }, abstract: { TypeDataModel: class {} },
  canvas: { containers: { PreciseText: class { constructor(t) { texts.push(t.replace("PF2E_AUTOMATO.whatif.", "")); this.width = 10; this.height = 10; this.position = { set() {} }; } } } }
};
globalThis.PIXI = {
  Container: class { position = { set() {} }; scale = { set() {} }; addChild() {} removeChildren() { return []; } destroy() { this.destroyed = true; } },
  Graphics: class { constructor() { return chain; } },
  TextStyle: class {}
};
const sceneTokens = [];
const scene = { grid: { isSquare: true, size: 100, distance: 5 }, tokens: { contents: sceneTokens, filter: (f) => sceneTokens.filter(f) } };
globalThis.canvas = { ready: true, scene, grid: scene.grid, controls: { addChild() {} }, stage: { scale: { x: 1 } }, regions: new Layer() };
await whatif.install();

const mkActor = (id, alliance, extra = {}) => ({
  uuid: `A.${id}`, hasPlayerOwner: false, alliance, hasCondition: () => false,
  isAllyOf(o) { return this.alliance !== null && this !== o && this.alliance === o.alliance; }, ...extra
});
const mkToken = (id, actor, { inside = true, visible = true, isOwner = false, kind, x = 0 } = {}) => {
  const t = {
    id, uuid: `Scene.S.Token.${id}`, x, y: 0, width: 1, height: 1, _source: { x, y: 0, width: 1, height: 1, shape: 4 }, parent: scene, actor, isOwner,
    inside, object: { visible, center: { x: x + 50, y: 50 }, w: 100, h: 100 }, testInsideRegion: () => t.inside,
    flags: kind ? { "pf2e-automato": { summoned: { kind } } } : {}
  };
  world.set(t.uuid, t);
  return t;
};

const actor = mkActor("1", "party", { type: "character", hasPlayerOwner: true, flags: {}, itemTypes: { action: [], effect: [] } });
const own = mkToken("own", actor, { x: 0 });
actor.getActiveTokens = () => [own];
world.set(actor.uuid, actor);
const mkSpell = (system = {}, shape = { type: "circle", x: 100, y: 0, radius: 400 }) => {
  const spell = {
    uuid: "A.1.Item.s", slug: "fireball", name: "Огненный шар", type: "spell", rank: 3, range: { max: 30 }, computeCastRank: (r) => r, loadVariant: () => null,
    system: { area: { type: "burst", value: 20 }, defense: { save: {} }, traits: { value: [] }, time: { value: "2" }, ...system }
  };
  spell.placeTemplate = () => canvas.regions.placeRegion({ shapes: [{ ...shape }], flags: { pf2e: { areaShape: spell.system.area.type, origin: { uuid: spell.uuid, actor: actor.uuid } } } }, {});
  world.set(spell.uuid, spell);
  return spell;
};
const entry = { actor };
const card = { id: "m1", isAuthor: true, flags: { pf2e: { origin: { uuid: "A.1.Item.s" } } } };
const run = (spell, orig, opts) => { ctx = null; canvas.regions._placementContext = null; return wrapCast.call(entry, orig, spell, opts); };
/** Клик по карте: ядро зовёт preCommit и решает, создавать ли регион. */
async function click(c = ctx, resolve = resolvePlace) {
  const upd = [];
  canvas.regions._placementContext = null;
  const doc = c.preview.document, orig = doc.updateSource;
  doc.updateSource = (u) => { upd.push(u); orig.call(doc, u); };
  const ok = await c.options.preCommit([doc]);
  resolve(ok ? {} : null);
  return { ok, upd: upd.filter((u) => !u.shapes) };
}
const emit = (m = card) => fire("createChatMessage", m);
const casting = (calls, result = card) => async () => { calls.push(1); if (result) emit(result); };

test("отмена: сотворения нет, регион не создаётся, сеанс отметок снят", async () => {
  const calls = [];
  const p = run(mkSpell(), casting(calls));
  assert.ok(ctx, "шаблон за курсором");
  canvas.regions._cancelPlacement();
  await p;
  assert.equal(calls.length, 0);
  assert.equal(hookCount(), 0);
  assert.equal(keys.size, 0);
});

test("клик: трата и карточка, карточка едет на регион, createOptions помечены, подписки сняты", async () => {
  const calls = [];
  const p = run(mkSpell(), casting(calls));
  assert.deepEqual(ctx.options.createOptions, { pf2eAutomato: true });
  const r = await click();
  await p;
  assert.equal(calls.length, 1);
  assert.equal(r.ok, true);
  assert.deepEqual(r.upd, [{ "flags.pf2e.messageId": "m1" }]);
  assert.equal(hookCount(), 0);
});

test("отказ pf2e (карточки нет) и исключение — региона нет, подписки сняты", async () => {
  let p = run(mkSpell(), casting([], null));
  assert.equal((await click()).ok, false);
  await p;
  p = run(mkSpell(), async () => { throw new Error("boom"); });
  const c = ctx, resolve = resolvePlace;
  await assert.rejects(click(c, resolve), /boom/);
  resolve(null);
  await p;
  assert.equal(hookCount(), 0);
});

test("запрет проверяется повторно при клике: стал недопустим, пока целились — сотворения нет", async () => {
  const calls = [];
  const p = run(mkSpell(), casting(calls));
  game.settings.get = () => "auto";
  actor.canAct = false;
  actor.hasCondition = (...s) => s.includes("unconscious");
  const before = warns.length;
  try {
    assert.equal((await click()).ok, false);
    await p;
    assert.equal(calls.length, 0);
    assert.ok(warns.length > before);
  } finally { game.settings.get = (mod) => (mod === "pf2e-toolbelt" ? toolbelt : "off"); actor.hasCondition = () => false; delete actor.canAct; }
});

test("старый путь без прицеливания: Alt, переменное время, message:false, unchecked, аура, вариант, свиток, нечего оценивать, нет токена, пауза игрока, нет права", async () => {
  const old = async (spell, opts, setup, undo, wrap = (f) => f()) => {
    const calls = [];
    setup?.();
    try { await wrap(() => run(spell, casting(calls), opts)); } finally { undo?.(); }
    assert.equal(ctx, null, "прицеливания нет");
    assert.equal(calls.length, 1);
  };
  const tokens = actor.getActiveTokens;
  await old(mkSpell(), undefined, () => { alt = true; }, () => { alt = false; });
  await old(mkSpell({ time: { value: "1 to 3" } }));
  await old(mkSpell(), { message: false });
  await old(mkSpell(), undefined, null, null, (f) => unchecked(actor, mkSpell(), f));
  await old(mkSpell({ traits: { value: ["aura"] } }));
  await old(mkSpell({ overlays: { a: {} } }));
  await old(mkSpell({ area: null }));
  await old(mkSpell({ ritual: {} }));
  await old(Object.assign(mkSpell(), { parentItem: { type: "consumable" } }), undefined);
  await old(mkSpell({ defense: null }));   // Сигнализация
  await old(mkSpell({ defense: null, damage: { 0: { formula: "1d8", kinds: ["healing"] } } }));
  await old(mkSpell(), undefined, () => { actor.getActiveTokens = () => []; }, () => { actor.getActiveTokens = tokens; });
  await old(mkSpell(), undefined, () => { game.paused = true; game.user.isGM = false; }, () => { game.paused = false; game.user.isGM = true; });
  await old(mkSpell(), undefined, () => { game.user.can = () => false; }, () => { game.user.can = () => true; });
});

test("урон без защиты — прицеливание есть", async () => {
  const p = run(mkSpell({ defense: null, damage: { 0: { formula: "4d6", kinds: ["damage"] } } }), casting([]));
  assert.ok(ctx);
  canvas.regions._cancelPlacement();
  await p;
});

test("pf2e не дошёл до placeRegion — сотворение старым путём", async () => {
  const calls = [];
  const spell = mkSpell();
  spell.placeTemplate = async () => null;
  await run(spell, casting(calls));
  assert.equal(calls.length, 1);
});

test("второе «Сотворить» при прицеливании: первое отменяется само, Esc и отметки остаются только у второго", async () => {
  const first = [], second = [];
  canvas.regions._placementContext = null;
  const p1 = wrapCast.call(entry, casting(first), mkSpell());
  const p2 = wrapCast.call(entry, casting(second), mkSpell());
  await p1;
  assert.equal(keys.size, 1);
  assert.equal((await click()).ok, true);
  await p2;
  assert.deepEqual([first.length, second.length, keys.size, hookCount()], [0, 1, 0, 0]);
});

test("Esc отменяет прицеливание и не доходит до окон; другие клавиши не трогает", async () => {
  const calls = [];
  const p = run(mkSpell(), casting(calls));
  const ev = (key) => { const e = { key, stopped: false, preventDefault() {}, stopPropagation() { this.stopped = true; } }; for (const fn of [...keys]) fn(e); return e; };
  assert.equal(ev("a").stopped, false);
  assert.ok(canvas.regions._placementContext);
  assert.equal(ev("Escape").stopped, true);
  await p;
  assert.deepEqual([calls.length, keys.size], [0, 0]);
});

test("Toolbelt: ждём карточку, только если он оборачивает cast; одна карточка — одному сотворению", async () => {
  modules.set("pf2e-toolbelt", { active: true });
  try {
    // настройка выключена: cast дождался сам, карточки нет — отказ сразу, поздняя карточка никому не нужна
    toolbelt = false;
    let p = run(mkSpell(), async () => { setTimeout(emit, 20); });
    assert.equal((await click()).ok, false);
    await p;
    await new Promise((r) => setTimeout(r, 30));
    // включена: cast вернулся раньше карточки
    toolbelt = true;
    p = run(mkSpell(), async () => { setTimeout(emit, 20); });
    assert.equal((await click()).ok, true);
    await p;
    // отказ (нет ячейки), затем удачное сотворение тем же заклинанием: регион только у второго
    const p1 = run(mkSpell(), async () => {});
    const c1 = click();
    await tick();   // отказ уже вернулся, идёт ожидание карточки
    const p2 = run(mkSpell(), casting([]));
    const c2 = click();
    assert.deepEqual([(await c1).ok, (await c2).ok], [false, true]);
    await Promise.all([p1, p2]);
    // бросок по прошлой карточке того же заклинания — не карточка сотворения
    const p4 = run(mkSpell(), async () => { setTimeout(() => { emit({ ...card, id: "roll", isRoll: true }); emit(); }, 5); });
    assert.deepEqual((await click()).upd, [{ "flags.pf2e.messageId": "m1" }]);
    await p4;
    // то же, когда второе — с Alt, без прицеливания
    const p3 = run(mkSpell(), async () => {});
    const c3 = click();
    await tick();
    alt = true;
    await run(mkSpell(), casting([]));
    alt = false;
    assert.equal((await c3).ok, false);
    await p3;
    assert.equal(hookCount(), 0);
  } finally { modules.delete("pf2e-toolbelt"); toolbelt = false; alt = false; }
});

test("дальность при клике: дальше — не подтверждается (и при двух токенах связанного актёра), Alt обходит", async () => {
  const twin = mkToken("twin", actor, { x: 3000 });
  sceneTokens.push(own, twin);
  try {
    const p = run(mkSpell({}, { type: "circle", x: 3050, y: 50, radius: 400 }), casting([]));
    const at = (altKey) => ctx.preConfirm({ event: { altKey }, document: ctx.preview.document });
    const before = warns.length;
    assert.equal(at(false), false);
    assert.equal(warns.length, before + 1);
    assert.notEqual(at(true), false);
    ctx.preview.document.shapes[0].x = 100;
    assert.notEqual(at(false), false);
    canvas.regions._cancelPlacement();
    await p;
  } finally { sceneTokens.length = 0; }
});

test("эманация держится на токене автора и после того, как он переехал", async () => {
  const p = run(mkSpell({ area: { type: "emanation", value: 30 } }, { type: "emanation", radius: 600, base: { type: "token", x: 900, y: 900 } }), casting([]));
  assert.equal(ctx.preview.document.shapes[0].base.x, 0);
  assert.equal(ctx.onMove(), false);
  own._source.x = 200;
  try {
    await click();
    await p;
    assert.equal(ctx.preview.document.shapes[0].base.x, 200);
  } finally { own._source.x = 0; }
});

test("эманация с дальностью (от прислужника) ходит за курсором", async () => {
  const p = run(mkSpell({ area: { type: "emanation", value: 5 }, range: { value: "30 feet" } }, { type: "emanation", radius: 100, base: { type: "token", x: 900, y: 900 } }), casting([]));
  assert.equal(ctx.preview.document.shapes[0].base.x, 900);
  assert.equal(ctx.onMove, undefined);
  canvas.regions._cancelPlacement();
  await p;
});

test("эманация переезжает вместе с токеном автора, пока целятся", async () => {
  const p = run(mkSpell({ area: { type: "emanation", value: 30 } }, { type: "emanation", radius: 600, base: { type: "token", x: 900, y: 900 } }), casting([]));
  own._source.x = 300;
  try {
    fire("refreshToken", {});
    await tick();
    assert.equal(ctx.preview.document.shapes[0].base.x, 300);
    canvas.regions._cancelPlacement();
    await p;
  } finally { own._source.x = 0; }
});

test("второе «Сотворить», пока первое ещё пишет карточку, его не снимает", async () => {
  let done;
  const p1 = run(mkSpell(), () => new Promise((res) => { done = () => { emit(); res(); }; }));
  const c1 = click();
  await tick();
  const p2 = run(mkSpell(), casting([]));
  done();
  assert.equal((await c1).ok, true);
  canvas.regions._cancelPlacement();
  await Promise.all([p1, p2]);
  assert.equal(hookCount(), 0);
});

/** Отметки сеанса прицеливания: ["ally"|"hit", …] в порядке токенов сцены. */
async function marksOf(spell, tokens, during) {
  sceneTokens.push(...tokens);
  texts.length = 0;
  try {
    const p = run(spell, casting([]));
    const first = [...texts];
    await during?.();
    canvas.regions._cancelPlacement();
    await p;
    return first;
  } finally { sceneTokens.length = 0; }
}

test("красное — только союзникам заклинателя и только у вредящей области", async () => {
  const friend = mkToken("f", mkActor("f", "party", { hasPlayerOwner: true })), foe = mkToken("e", mkActor("e", "opposition"));
  const none = mkToken("n", mkActor("n", null));
  assert.deepEqual(await marksOf(mkSpell(), [own, friend, foe, none]), ["ally", "ally", "hit", "hit"]);
  // карточная кнопка полезной области: сеанс есть, красного нет
  sceneTokens.push(friend);
  texts.length = 0;
  const calm = mkSpell({ defense: null });
  const placed = calm.placeTemplate();
  canvas.regions._cancelPlacement();
  await placed;
  sceneTokens.length = 0;
  assert.deepEqual(texts, ["hit"]);
});

test("заклинатель-NPC: свои — его союзники, не персонажи игроков", async () => {
  const before = actor.alliance;
  actor.alliance = "opposition";
  try {
    const pc = mkToken("pc", mkActor("pc", "party", { hasPlayerOwner: true })), minion = mkToken("m", mkActor("m", "opposition"));
    assert.deepEqual(await marksOf(mkSpell(), [pc, minion]), ["hit", "ally"]);
  } finally { actor.alliance = before; }
});

test("отметки пересчитываются, когда токен двигается", async () => {
  const foe = mkToken("e", mkActor("e", "opposition"), { inside: false });
  assert.deepEqual(await marksOf(mkSpell(), [foe], async () => {
    foe.inside = true;
    fire("refreshToken", foe.object);
    await tick();
    assert.deepEqual(texts, ["hit"]);
  }), []);
  assert.equal(hookCount(), 0);
});

test("markOf: игроку — только видимых или своих; чужих undetected/unnoticed не выдаём; ГМ видит всех", () => {
  const caster = mkActor("c", "party");
  const pc = { hasPlayerOwner: true }, sneaky = (c) => ({ hasCondition: (...s) => s.includes(c) });
  const t = (extra, opts) => mkToken("x", mkActor("x", "party", extra), opts);
  assert.equal(whatif.markOf(t(pc, { visible: false }), false, caster), null, "скрытый токен чужого персонажа");
  assert.equal(whatif.markOf(t(pc, { visible: false, isOwner: true }), false, caster), "ally");
  assert.equal(whatif.markOf(t(pc), false, caster), "ally");
  assert.equal(whatif.markOf(t({ alliance: "opposition" }), false, caster), "hit");
  assert.equal(whatif.markOf(t({ alliance: "opposition" }, { visible: false }), false, caster), null);
  for (const c of ["undetected", "unnoticed"]) {
    assert.equal(whatif.markOf(t(sneaky(c)), false, caster), null);
    assert.equal(whatif.markOf(t(sneaky(c)), true, caster), "ally");
  }
  assert.equal(whatif.markOf(t(pc), false, null), "hit", "заклинатель неизвестен");
});

test("areaTokens: внутри области, без объектов призыва и без актёра; автор — по фигуре и excludeSelf", () => {
  const token = (id, opts) => mkToken(id, { uuid: `A.${id}` }, opts);
  const contents = [token("me"), token("a"), token("out", { inside: false }), token("tree", { kind: "object" }), { id: "gone", actor: null }];
  const region = (areaShape) => ({ flags: { pf2e: { areaShape } }, parent: { tokens: { contents } } });
  const ids = (...a) => whatif.areaTokens(...a).map((t) => t.id);
  assert.deepEqual(ids(region("burst"), {}, { actor: "A.me" }), ["me", "a"]);
  assert.deepEqual(ids(region("cone"), {}, { actor: "A.me" }), ["a"]);
  assert.deepEqual(ids(region("cone"), { excludeSelf: false }, { actor: "A.me" }), ["me", "a"]);
  assert.deepEqual(ids(region("burst"), { excludeSelf: true }, { token: "Scene.S.Token.a" }), ["me"]);
});

test("регион после прицеливания не режется по дальности, когда Alt уже отпущен", async () => {
  const { onPreCreateRegion } = await import("../scripts/use.mjs");
  mkSpell();
  const data = { shapes: [{ type: "circle", x: 3050, y: 50 }], flags: { pf2e: { origin: { uuid: "A.1.Item.s", actor: "A.1", token: own.uuid } } } };
  const region = { parent: scene, updateSource() {} };
  assert.equal(onPreCreateRegion(region, data, {}, "u"), false);
  assert.notEqual(onPreCreateRegion(region, data, { pf2eAutomato: true }, "u"), false);
});

test("подсказка про поворот — только на квадратной сетке", async () => {
  const note = async (isSquare) => {
    scene.grid.isSquare = isSquare;
    notes.length = 0;
    const p = run(mkSpell({ area: { type: "cone", value: 15 } }, { type: "cone", x: 0, y: 0 }), casting([]));
    canvas.regions._cancelPlacement();
    await p;
    return notes[0];
  };
  try {
    assert.match(await note(true), /aimTurn$/);
    assert.match(await note(false), /aim$/);
  } finally { scene.grid.isSquare = true; }
});
