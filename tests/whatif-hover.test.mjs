// «А что, если?»: наведение на заклинание или Удар — источник под курсором, цели, дальность, пробы без побочных эффектов.
import { test } from "node:test";
import assert from "node:assert/strict";

const hooks = new Map(), listeners = {}, warns = [], real = [], texts = [];
const fire = (name, ...a) => { for (const fn of [...(hooks.get(name) ?? [])]) fn(...a); };
const hookCount = () => [...hooks.values()].reduce((n, s) => n + s.size, 0);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.Hooks = { on: (n, fn) => { if (!hooks.has(n)) hooks.set(n, new Set()); hooks.get(n).add(fn); return fn; }, off: (n, fn) => hooks.get(n)?.delete(fn), once() {} };
globalThis.ui = { windows: {}, notifications: { warn: (m) => warns.push(m), info() {} } };
let under = null;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.document = { addEventListener: (n, fn) => { listeners[n] = fn; }, documentElement: { addEventListener: (n, fn) => { listeners[n] = fn; } }, elementFromPoint: () => under };
globalThis.fromUuidSync = () => null;
let mode = "vague";
const user = { id: "u", isGM: false, targets: new Set(), can: () => true };
globalThis.game = {
  user, settings: { get: (_m, k) => (k === "whatif.odds" ? mode : "off") }, i18n: { localize: (k) => k, format: (k, d) => `${k} ${JSON.stringify(d)}`, has: () => false },
  modules: new Map(), messages: { contents: [], get: () => null }, combats: [], tokenActionHud: {},
  pf2e: { Check: { roll: async (_c, ctx) => { real.push(ctx); return {}; } } }
};
const chain = new Proxy({}, { get: (_t, k, me) => (k === "then" ? undefined : () => me) });
globalThis.CONFIG = {};
globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} } }, abstract: { TypeDataModel: class {} }, canvas: { containers: { PreciseText: class { width = 10; height = 10; position = { set() {} }; constructor(t) { texts.push(t.replaceAll("PF2E_AUTOMATO.whatif.", "")); } } } } };
globalThis.PIXI = { Container: class { position = { set() {} }; scale = { set() {} }; addChild() {} removeChildren() { return []; } destroy() { this.destroyed = true; } }, Graphics: class { constructor() { return chain; } }, TextStyle: class {} };
const scene = {};
globalThis.canvas = { ready: true, scene, grid: { isSquare: true }, controls: { addChild() {} }, stage: { scale: { x: 1 } }, regions: {}, tokens: { controlled: [] } };

const hover = await import("../scripts/whatif-hover.mjs");
await hover.install();
const base = hookCount();

const mkToken = (id, dist, alliance = "opposition", extra = {}) => {
  const actor = { uuid: `A.${id}`, alliance, hasPlayerOwner: false, hasCondition: () => false, isOfType: (...t) => t.includes("creature"), isAllyOf(o) { return this.alliance === o.alliance; }, ...extra };
  const t = { id, uuid: `T.${id}`, actor, isOwner: false, name: id };
  t.object = { document: t, visible: true, center: { x: dist, y: 0 }, w: 100, h: 100, scene, dist };
  return t;
};
let rolls = [];
const mkStrike = (id, slug, item = {}, more = {}) => {
  const s = { type: "strike", ready: true, slug, item: { id, isMelee: true, isRanged: false, isThrown: false, ...item }, ...more };
  s.variants = [0, -5, -10].map((penalty, n) => ({ penalty, roll: async (p) => { rolls.push({ s, n, p }); return game.pf2e.Check.roll({ totalModifier: 10 + penalty }, { options: new Set(p.options), dc: { value: 20 } }); } }));
  return s;
};
const hero = mkToken("hero", 0, "party", { isOwner: true, getReach: () => 5 });
hero.object.distanceTo = (t) => t.dist;
hero.actor.getActiveTokens = () => [hero];
const alt = mkStrike("w1", "axe", { isMelee: false, isRanged: true, isThrown: true, range: { max: 20 } });
const axe = mkStrike("w1", "axe", {}, { altUsages: [alt] }), bow = mkStrike("w2", "bow", { isMelee: false, isRanged: true });
const mkSpell = (system, isAttack) => ({
  type: "spell", uuid: "S", isAttack, isMelee: false, range: { max: 30 }, system: { traits: { value: [] }, ...system },
  rollAttack: async (_e, n, p) => { rolls.push({ spell: true, n, p }); return game.pf2e.Check.roll({ totalModifier: 8 }, { options: new Set(p.extraRollOptions), dc: { value: 20 } }); }
});
const ray = mkSpell({}, true);
Object.assign(hero.actor, { system: { actions: [axe, bow] }, spellcasting: { collections: new Map([["e", new Map([["ray", ray], ["rite", mkSpell({ ritual: {} }, true)]])]]) } });
game.tokenActionHud.hudManager = { actor: hero.actor };
const ranks = [];
ray.rank = 1;
ray.loadVariant = ({ castRank }) => { ranks.push(castRank); return null; };
ui.windows[7] = { actor: hero.actor };

const enc = encodeURIComponent;
// узел с настоящим разбором селекторов: опечатка в атрибуте или классе не пройдёт незамеченной
const kebab = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
const node = (tag, { id = "", cls = "", data = {}, value } = {}, parent = null) => {
  const el = { tag, id, cls: cls.split(" "), dataset: data, value, parent };
  const one = (n, sel) => {
    const [, t] = sel.match(/^([a-z]*)/), attrs = new Map(Object.entries(n.dataset).map(([k, v]) => [kebab(k), String(v)]));
    return (!t || t === n.tag) && [...sel.matchAll(/#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:(\^?)='?([\w:-]+)'?)?\]/g)].every(([, i, c, at, pre, v]) => (i ? n.id === i : c ? n.cls.includes(c) : attrs.has(at) && (v === undefined || (pre ? attrs.get(at).startsWith(v) : attrs.get(at) === v))));
  };
  const matches = (n, sel) => {
    const parts = sel.trim().split(/\s+/);
    if (!one(n, parts.pop())) return false;
    for (let up = n.parent; parts.length && up; up = up.parent) if (one(up, parts.at(-1))) parts.pop();
    return !parts.length;
  };
  el.closest = (sel) => { for (let n = el; n; n = n.parent) if (sel.split(",").some((x) => matches(n, x))) return n; return null; };
  return el;
};
const hudRoot = node("div", { id: "token-action-hud" }), app = node("div", { cls: "app window-app", data: { appid: 7 } });
const tah = (value) => node("span", {}, node("button", { data: { actionId: "x" }, value }, hudRoot));
/** Разметка pf2e: li Удара ПК и NPC, строка заклинания; кнопка внутри — data-action и её данные. */
const sheet = (row, button) => {
  const li = node("li", { data: row.entryId ? row : { strike: "", ...row } }, app);
  return button === "damage" ? node("button", { data: { action: "strike-damage" } }, li) : button ? node("button", { data: { action: "strike-attack", ...button } }, li) : node("h4", {}, li);
};
const point = (el) => { under = el; listeners.pointerover({ target: el, clientX: 1, clientY: 1 }); };
const rest = async () => { point(null); await wait(20); assert.equal(hookCount(), base, "подписки сняты"); };
const show = async (el, targets, ms = 260) => {
  user.targets = new Set(targets.map((t) => t.object));
  rolls = []; texts.length = 0;
  point(el);
  await wait(ms);
};
const AXE = (n, usage = "melee") => tah(`strike|${enc(`w1>axe>${n}>${usage}`)}`);

test("источник: TAH и лист — Удар, вариант, другой способ; урон, взрыв, чужой актёр — ничего", () => {
  const { sourceOf } = hover;
  assert.equal(sourceOf(AXE(1)).strike(), axe);
  assert.equal(sourceOf(AXE(1)).n, 1);
  assert.equal(sourceOf(AXE(0, "thrown")).strike(), alt);
  for (const v of [`strike|${enc("w1>axe>damage>melee")}`, `elementalBlast|${enc("a>b>0")}`, "action|x", ""]) assert.equal(sourceOf(tah(v)), null, v);
  assert.equal(sourceOf(tah(`spell|${enc("e>3>ray")}`)).spell(), ray);
  assert.equal(sourceOf(tah(`spell|${enc("e>cantrips>ray")}`)).spell(), ray);
  assert.deepEqual(ranks, [3, 1], "у фокуса TAH пишет cantrips вместо круга");
  assert.equal(sourceOf(sheet({ actionIndex: "0" })).strike(), axe, "строка — первая атака");
  assert.equal(sourceOf(sheet({ actionIndex: "0" }, { variantIndex: "2" })).n, 2);
  assert.equal(sourceOf(sheet({ actionIndex: "0" }, { variantIndex: "0", altUsage: "0" })).strike(), alt);
  assert.equal(sourceOf(sheet({ actionIndex: "0" }, "damage")), null);
  assert.equal(sourceOf(sheet({ actionIndex: "0", itemType: "melee", itemId: "w1" }, { variantIndex: "1" })).strike(), axe, "лист NPC");
  assert.equal(sourceOf(node("h4", {}, node("li", { data: { actionIndex: "0" } }, app))), null, "действие без data-strike — не Удар");
  assert.equal(sourceOf(sheet({ entryId: "e", itemId: "ray", castRank: "1" })).spell(), ray);
  bow.ready = false;
  assert.equal(sourceOf(sheet({ actionIndex: "1" })).strike(), null, "неготовое оружие");
  bow.ready = true;
  hero.actor.isOwner = false;
  assert.equal(sourceOf(AXE(0)), null);
  hero.actor.isOwner = true;
  assert.equal(sourceOf(null), null);
});

test("Удар: каждый враг в таргете, не союзник; проба без сообщения и патронов; настоящего броска нет", async () => {
  await show(AXE(1), [mkToken("a", 5), mkToken("b", 5), mkToken("ally", 5, "party")]);
  assert.deepEqual(rolls.map((r) => [r.p.target.document.id, r.n, r.p.createMessage, r.p.consumeAmmo]), [["a", 1, false, false], ["b", 1, false, false]]);
  assert.ok(texts.some((t) => t.startsWith('attackMap {"n":-5}')), texts.join());
  assert.ok(texts.includes("critHit") && !texts.some((t) => t.includes("%")), "без чисел");
  assert.equal(real.length, 0);
  assert.equal(warns.length, 0);
  await rest();
});

test("игроку: невидимая цель и режим без шансов; своего по настройке не прячем", async () => {
  const hidden = mkToken("h", 5);
  hidden.object.visible = false;
  await show(AXE(0), [hidden]);
  assert.equal(rolls.length, 0);
  await rest();
  mode = "mark";
  await show(AXE(0), [mkToken("a", 10), mkToken("pc", 5, "opposition", { hasPlayerOwner: true })]);
  assert.deepEqual(rolls.map((r) => r.p.target.document.id), ["pc"]);
  assert.ok(texts.some((t) => t.startsWith("far ")));
  assert.ok(texts.some((t) => t.includes("%")), "по персонажу игрока — точно");
  mode = "vague";
  await rest();
});

test("дальний Удар за максимумом: только «Далеко», pf2e не зовётся; порог 10 фт без дальности; сетка не важна", async () => {
  canvas.grid.isSquare = false;
  await show(tah(`strike|${enc("w2>bow>0>ranged")}`), [mkToken("a", 15)]);
  canvas.grid.isSquare = true;
  assert.equal(rolls.length, 0);
  assert.ok(texts.some((t) => t.startsWith('far {"d":15,"r":10}')), texts.join());
  await rest();
});

test("атака заклинанием: без сообщения, не по транспорту; ритуал молчит; дальность", async () => {
  const RAY = tah(`spell|${enc("e>1>ray")}`);
  await show(RAY, [mkToken("a", 40), mkToken("cart", 5, "opposition", { isOfType: () => false })]);
  assert.deepEqual(rolls.map((r) => [r.p.target.uuid, r.p.createMessage, r.p.skipDialog]), [["A.a", false, true]]);
  assert.ok(texts.some((t) => t.startsWith('far {"d":40,"r":30}')), texts.join());
  await rest();
  await show(tah(`spell|${enc("e>1>rite")}`), [mkToken("a", 5)]);
  assert.equal(rolls.length, 0);
  await rest();
});

test("задержка: курсор прошёл мимо — пробы нет; нажатие гасит до ухода с кнопки, перерисовка не возвращает", async () => {
  const foe = mkToken("a", 5);
  await show(AXE(0), [foe], 40);
  await rest();
  await wait(200);
  assert.equal(rolls.length, 0);
  await show(AXE(0), [foe]);
  assert.equal(rolls.length, 1);
  listeners.pointerdown({});
  assert.equal(hookCount(), base);
  await show(AXE(0), [foe]);
  assert.equal(rolls.length, 0, "та же кнопка после нажатия");
  await rest();
  await show(AXE(0), [foe]);
  assert.equal(rolls.length, 1);
  await rest();
});

test("под стоящим курсором: перерисованная кнопка сеанс не рвёт, исчезнувшая — закрывает", async () => {
  await show(AXE(0), [mkToken("a", 5)]);
  under = AXE(0);   // новый узел, тот же источник
  await wait(300);
  assert.equal(rolls.length, 1);
  assert.ok(hookCount() > base);
  under = null;
  await wait(300);
  assert.equal(hookCount(), base);
});

test("смена своего таргета и состояния цели — шансы заново; чужой таргет не трогает", async () => {
  const a = mkToken("a", 5), b = mkToken("b", 5);
  await show(AXE(0), [a]);
  user.targets.add(b.object);
  fire("targetToken", {}, b.object, true);
  await wait(30);
  assert.equal(rolls.length, 1);
  fire("targetToken", user, b.object, true);
  await wait(30);
  assert.deepEqual(rolls.map((r) => r.p.target.document.id), ["a", "b"]);
  fire("createItem", { uuid: "i", actor: { uuid: "A.stranger" } });
  await wait(220);
  assert.equal(rolls.length, 2, "посторонний актёр шансов не меняет");
  for (let i = 0; i < 5; i++) fire("createItem", { uuid: "i", actor: b.actor });
  await wait(220);
  assert.equal(rolls.length, 4, "пачка изменений — один пересчёт");
  await rest();
});

test("пока ставят область, наведение молчит", async () => {
  canvas.regions._placementContext = {};
  await show(AXE(0), [mkToken("a", 5)]);
  assert.equal(rolls.length, 0);
  canvas.regions._placementContext = null;
  await rest();
});

test("два нажатия подряд: молчим, пока курсор не уйдёт с кнопки", async () => {
  await show(AXE(0), [mkToken("a", 5)]);
  listeners.pointerdown({});
  listeners.pointerdown({});
  await show(AXE(0), [mkToken("a", 5)]);
  assert.equal(rolls.length, 0);
  await rest();
});

test("заклинание со спасброском: бросает цель против СЛ автора, без сообщения; смена СЛ — пересчёт", async () => {
  const dcs = [], saver = (id, extra) => mkToken(id, 5, "opposition", {
    getStatistic: () => ({ check: { roll: async (p) => { rolls.push(id); dcs.push(p.dc.value); assert.equal(p.createMessage, false); return game.pf2e.Check.roll({ totalModifier: 5 }, { options: new Set(p.extraRollOptions), dc: p.dc }); } } }), getActiveTokens: () => [], ...extra
  });
  const hex = Object.assign(mkSpell({ defense: { save: { statistic: "will" } } }, false), { rank: 1, actor: hero.actor, spellcasting: { statistic: { dc: { value: 18 } } } });
  hero.actor.spellcasting.collections.get("e").set("hex", hex);
  await show(tah(`spell|${enc("e>cantrips>hex")}`), [saver("a"), saver("b")]);
  assert.deepEqual(rolls, ["a", "b"]);
  assert.deepEqual(dcs, [18, 18]);
  assert.ok(texts.includes("save") && !texts.includes("attack"), texts.join());
  // СЛ сменилась — пересчёт уже с новой
  hex.spellcasting.statistic.dc.value = 25;
  fire("updateActor", hero.actor);
  await wait(260);
  assert.deepEqual(dcs, [18, 18, 25, 25]);
  await rest();
});

test("проверка только у вариантов: берём её; кого заклинание лечит — без полосы; разные спасброски не угадываем", async () => {
  const being = (id, modeOfBeing, undead) => mkToken(id, 5, "opposition", {
    modeOfBeing, isAffectedBy: (t) => (t === "void" ? !undead : t === "vitality" ? undead : true), getActiveTokens: () => [],
    getStatistic: (stat) => ({ check: { roll: async (p) => { rolls.push(`${id} ${stat}`); return game.pf2e.Check.roll({ totalModifier: 5 }, { options: new Set(p.extraRollOptions), dc: p.dc }); } } })
  });
  const all = () => [being("man", "living", false), being("bones", "undead", true), being("golem", "construct", false)];
  const dmg = (type, ...kinds) => ({ 0: { type, kinds: new Set(kinds) } }), save = (statistic) => ({ save: { statistic } });
  const cast = async (id, base, variants) => {
    const more = { rank: 1, actor: hero.actor, spellcasting: { statistic: { dc: { value: 18 } } } }, make = (sys) => Object.assign(mkSpell(sys, false), more), asked = [];
    const spell = Object.assign(make(base), { overlays: new Map(Object.entries(variants)), _source: { system: { overlays: Object.fromEntries(Object.entries(variants).map(([k, system]) => [k, { system: { damage: Object.fromEntries(Object.entries(system.damage ?? {}).map(([n, d]) => [n, { ...d, kinds: [...d.kinds] }])) } }])) } } });
    spell.loadVariant = ({ castRank, overlayIds }) => { if (!overlayIds) return null; asked.push(castRank); return Object.assign(make(variants[overlayIds[0]]), { original: spell }); };
    hero.actor.spellcasting.collections.get("e").set(id, spell);
    await show(tah(`spell|${enc(`e>3>${id}`)}`), all());
    const got = rolls;
    await rest();
    return [got, asked];
  };
  const [touch, asked] = await cast("touch", {}, { hurt: { defense: save("fortitude"), damage: dmg("void", "damage") }, mend: { damage: dmg("untyped", "healing") } });
  assert.deepEqual(touch, ["man fortitude"]);
  assert.ok(asked.length && asked.every((r) => r === 3), "вариант — в круге сотворения");
  assert.deepEqual((await cast("attune", {}, { mend: { damage: dmg("untyped", "healing") }, hurt: { defense: save("will"), damage: dmg("vitality", "damage") } }))[0], ["bones will"]);
  assert.deepEqual((await cast("swarm", {}, { a: { defense: save("fortitude") }, b: { defense: save("reflex") } }))[0], []);
  assert.deepEqual((await cast("army", {}, { a: { defense: save("reflex"), area: { type: "burst", value: 20 } } }))[0], [], "вариант с областью — не по цели");
  assert.deepEqual((await cast("drain", { defense: save("fortitude"), damage: dmg("void", "damage") }, {}))[0], ["man fortitude", "bones fortitude", "golem fortitude"], "не лечит — вид существа игроку не выдаём");
});

test("правила из каталога: Излечение, Повреждение, Life's Fresh Bloom — полоса только у тех, кто бросает; общий путь с областью", async () => {
  const { readFileSync } = await import("node:fs"), rules = await import("../scripts/rules.mjs"), { onUseOf, prober } = await import("../scripts/whatif.mjs");
  rules.initCatalog([JSON.parse(readFileSync(new URL("../rules/catalog.json", import.meta.url), "utf8"))]);
  const being = (id, mode, ...traits) => mkToken(id, 5, "opposition", {
    modeOfBeing: mode, isAffectedBy: () => true, getActiveTokens: () => [], getSelfRollOptions: (as) => [`${as}:mode:${mode}`, ...traits.map((t) => `${as}:trait:${t}`)],
    getStatistic: () => ({ check: { roll: async (p) => game.pf2e.Check.roll({ totalModifier: 5 }, { options: new Set(p.extraRollOptions), dc: p.dc }) } })
  });
  const all = [being("man", "living", "human"), being("bones", "undead", "undead"), being("fiend", "living", "nindoru", "fiend")];
  // pf2e дописывает "damage" к любому урону заклинания со спасброском — и к чистому лечению
  const who = async (id, type) => {
    const uuid = `Compendium.pf2e.spells-srd.Item.${id}`;
    const item = Object.assign(mkSpell({ defense: { save: { statistic: "fortitude" } }, damage: { 0: { type, kinds: new Set(["healing", "damage"]) } } }, false), { uuid, sourceId: uuid, _stats: { compendiumSource: uuid }, rank: 4, actor: hero.actor, spellcasting: { statistic: { dc: { value: 18 } } } });
    const probe = await prober({ item, onUse: onUseOf(item), origin: uuid, caster: {} }), out = [];
    for (const t of all) if (await probe(t)) out.push(t.id);
    return out.join();
  };
  assert.equal(user.isGM, false);
  assert.equal(await who("rfZpqmj0AIIdkVIs", "vitality"), "bones");
  assert.equal(await who("wdA52JJnsuQWeyqz", "void"), "man,fiend");
  assert.equal(await who("2TVc8NabmGpc092W", "untyped"), "bones,fiend");
  rules.initCatalog([]);
});

test("ведущему — проценты", async () => {
  user.isGM = true;
  await show(AXE(0), [mkToken("a", 5)]);
  user.isGM = false;
  assert.ok(texts.includes("50%"), texts.join());
  await rest();
});

test("смена сцены и уход курсора из окна закрывают плашки", async () => {
  for (const out of [() => fire("canvasTearDown"), () => listeners.pointerleave()]) {
    await show(AXE(0), [mkToken("a", 5)]);
    assert.ok(hookCount() > base);
    out();
    assert.equal(hookCount(), base);
    await rest();
  }
});

test("токен едет: шансы пересчитаны и когда он остановился", async () => {
  const a = mkToken("a", 40);
  let stop;
  a.object.movementAnimationPromise = new Promise((r) => { stop = r; });
  await show(tah(`strike|${enc("w2>bow>0>ranged")}`), [a]);
  fire("updateToken", a);
  await wait(220);
  assert.equal(rolls.length, 0, "ещё за дальностью");
  a.object.dist = 5;
  stop();
  await wait(260);
  assert.equal(rolls.length, 1);
  await rest();
});

test("частые изменения: последние цели тоже считаются; данные, сменившиеся при сборке пробы, не выдаются за свежие", async () => {
  const { layer } = await import("../scripts/whatif.mjs");
  const foes = ["a", "b", "c", "d"].map((id) => mkToken(id, 5)), seen = [];
  let dc = 20, slow = null;
  const l = layer({
    marks: () => foes.map((t) => ({ t })),
    roller: async () => { const mine = dc; await slow; return async (t) => { seen.push([t.id, mine]); await wait(60); return null; }; }
  });
  l.draw();
  for (let i = 0; i < 12; i++) { fire("updateToken", foes[0]); await wait(60); }
  assert.deepEqual([...new Set(seen.map(([id]) => id))], ["a", "b", "c", "d"]);
  await wait(500);
  seen.length = 0;
  let go; slow = new Promise((r) => { go = r; });
  fire("updateToken", foes[0]);
  await wait(200);
  dc = 25;
  fire("updateToken", foes[0]);
  await wait(200);
  go();
  await wait(500);
  assert.deepEqual([...new Set(seen.map(([, d]) => d))], [25]);
  l.end();
  assert.equal(hookCount(), base);
});

test("кнопки атаки в чате и во вкладке «Ход»: Удар, заклинание, штраф; урон и чужая карточка молчат", async () => {
  const card = (id) => node("li", { cls: "chat-message", data: { messageId: id } });
  const button = (id, data, textContent = "") => Object.assign(node("button", { data }, card(id)), { textContent });
  const msgs = { s: { actor: hero.actor, _attack: axe }, p: { actor: hero.actor, item: ray }, f: { actor: mkToken("x", 5).actor, item: ray } };
  game.messages.get = (id) => msgs[id] ?? null;
  const { sourceOf } = hover;
  for (const [action, n] of [["strike-attack", 0], ["strike-attack2", 1], ["strike-attack3", 2]]) {
    const ref = sourceOf(button("s", { action }));
    assert.equal(ref.strike(), axe, action);
    assert.equal(ref.n, n);
  }
  const second = sourceOf(button("p", { action: "spell-attack-2" }, "ШМА -4"));
  assert.deepEqual([second.spell(), second.n, second.penalty], [ray, 1, -4]);
  assert.equal(sourceOf(button("p", { action: "spell-attack" })).penalty, 0);
  const step = node("button", { data: { turn: "step", id: "p:card", arg: "4:2" } });
  step.textContent = "−10";
  assert.deepEqual([sourceOf(step).n, sourceOf(step).penalty], [2, -10]);
  for (const el of [button("s", { action: "strike-damage" }), button("p", { action: "spell-damage" }), button("f", { action: "spell-attack" }), button("no", { action: "spell-attack" }),
    node("button", { data: { turn: "step", id: "p:card", arg: "5:0" } })]) assert.equal(sourceOf(el), null);
  await show(button("p", { action: "spell-attack-3" }, "-10"), [mkToken("a", 5)]);
  assert.deepEqual(rolls.map((r) => r.n), [3]);
  assert.ok(texts.some((t) => t.startsWith('attackMap {"n":-10}')), texts.join());
  await rest();
  game.messages.get = () => null;
});

test("сокрытая и скрытая цель: строка под полосой — точно с долей, без чисел словами; у заклинания по области её нет", async () => {
  const has = (slug) => ({ hasCondition: (...s) => s.includes(slug) });
  await show(AXE(0), [mkToken("a", 5, "opposition", has("hidden"))]);
  assert.ok(texts.some((t) => t.startsWith("flatVague")) && !texts.some((t) => t.startsWith("flatExact")), texts.join());
  await rest();
  mode = "exact";
  await show(AXE(0), [mkToken("a", 5, "opposition", has("concealed"))]);
  assert.ok(texts.some((t) => t.startsWith("flatExact") && t.includes('"p":20')), texts.join());
  await rest();
  await show(AXE(0), [mkToken("a", 5)]);
  assert.ok(!texts.some((t) => t.startsWith("flat")));
  await rest();
  mode = "vague";
  const { flatOf } = await import("../scripts/whatif.mjs");
  const foe = mkToken("a", 5, "opposition", has("hidden")), me = (...o) => ({ getRollOptions: () => o });
  assert.deepEqual(flatOf(me(), hero, foe), { level: "hidden", dc: 11 });
  assert.deepEqual(flatOf(me("feature:keen-eyes"), hero, foe), { level: "hidden", dc: 9 });
  assert.deepEqual(flatOf(me("feat:blind-fight"), hero, foe), { level: "hidden", dc: 5 });
  // состояния самого атакующего и невидимость цели; другое точное чувство или «Видеть невидимое» их снимает
  const who = (slug, senses = []) => ({ hasCondition: (...s) => s.includes(slug), system: { perception: { senses } } }), plain = mkToken("a", 5);
  assert.deepEqual(flatOf(who("dazzled"), hero, plain), { level: "concealed", dc: 5 });
  assert.deepEqual(flatOf(who("blinded"), hero, plain), { level: "hidden", dc: 11 });
  assert.equal(flatOf(who("blinded", [{ type: "tremorsense", acuity: "precise" }]), hero, plain), null);
  const ghost = mkToken("a", 5, "opposition", has("invisible"));
  assert.deepEqual(flatOf(who(""), hero, ghost), { level: "hidden", dc: 11 });
  assert.equal(flatOf(who("", [{ type: "see-invisibility", acuity: "precise" }]), hero, ghost), null);
  assert.deepEqual(flatOf({ items: [{ slug: "keen-eyes" }] }, hero, foe), { level: "hidden", dc: 9 }, "черта NPC — предмет");
  // pf2e-vision в бою: уровень пары из матрицы заменяет hidden цели; сокрытие от эффекта остаётся
  let level = "observed";
  const combat = {};
  game.modules.set("pf2e-vision", { active: true, api: { store: { combatOf: () => combat, getLevel: () => level } } });
  const get = game.settings.get;
  const set = { "flat.enabled": true, "flat.who": "all", "flat.spells": true, "offguard.attack": true };
  game.settings.get = (m, k) => (m === "pf2e-vision" ? set[k] ?? 7 : get(m, k));
  assert.equal(flatOf(me(), hero, foe), null);
  assert.deepEqual(flatOf(me(), hero, mkToken("c", 5, "opposition", has("concealed"))), { level: "concealed", dc: 7 });
  level = "concealed";
  assert.deepEqual(flatOf(me(), hero, mkToken("c", 5)), { level: "concealed", dc: 7 });
  assert.equal(flatOf(me(), hero, mkToken("c", 5), true)?.dc, 7);
  set["flat.who"] = "npc";
  assert.deepEqual(flatOf(me(), hero, mkToken("c", 5)), { level: "concealed", dc: 7 });
  assert.equal(flatOf({ hasPlayerOwner: true }, hero, mkToken("c", 5)), null);
  set["flat.who"] = "all"; set["flat.spells"] = false;
  assert.equal(flatOf(me(), hero, mkToken("c", 5), false), null);
  set["flat.enabled"] = false;
  assert.equal(flatOf(me(), hero, mkToken("c", 5)), null);
  // скрытый от цели атакующий бьёт по застигнутой врасплох — как бросит pf2e-vision
  const { unseenBy, chance } = await import("../scripts/whatif.mjs");
  level = "hidden";
  assert.equal(unseenBy(hero, mkToken("c", 5)), true);
  assert.equal(unseenBy(hero, mkToken("c", 5, "opposition", { getRollOptions: () => ["feat:blind-fight"] })), false);
  const target = { _source: { items: [] }, clone: ({ items }) => ({ getStatistic: () => ({ dc: { value: 20 - 2 * items.length } }) }) };
  game.pf2e.ConditionManager = { getCondition: () => ({ toObject: () => ({}) }) };
  const throwAt = (o = []) => (mark) => game.pf2e.Check.roll({ totalModifier: 9 }, { options: new Set([mark, ...o]), dc: { value: 20, slug: "armor" }, target: { actor: target } });
  const [flatFooted, normal, already] = [await chance(throwAt(), "exact", true), await chance(throwAt(), "exact"), await chance(throwAt(["target:condition:off-guard"]), "exact", true)];
  assert.notDeepEqual(flatFooted, normal);
  assert.deepEqual(already, normal, "второй раз не вычитаем");
  level = "undetected";   // настройка чистых проверок выключена, а необнаруженного игроку всё равно не показываем
  await show(AXE(0), [mkToken("u", 5)]);
  assert.equal(rolls.length, 0, "игроку необнаруженного не показываем");
  await rest();
  game.settings.get = get;
  game.modules.delete("pf2e-vision");
});

test("источник: взрыв (TAH и кнопки листа) и строка действия; строка взрыва мимо кнопок — ничего", () => {
  const { sourceOf } = hover;
  game.pf2e.actions = new Map([["grapple", { difficultyClass: "fortitude", statistic: "athletics" }]]);
  hero.actor.items = new Map([["g", { type: "action", slug: "grapple" }], ["x", { type: "weapon", slug: "grapple" }]]);
  assert.equal(sourceOf(tah(`elementalBlast|${enc("i>fire>2>ranged")}`)).key, "A.hero|blast|fire|null|false|2");
  const li = node("li", { data: { element: "air", damageType: "slashing", itemId: "i" } }, app);
  assert.equal(sourceOf(node("button", { data: { action: "roll-attack", melee: "true", mapIncreases: "1" } }, li)).key, "A.hero|blast|air|slashing|true|1");
  assert.equal(sourceOf(node("h4", {}, li)), null);
  assert.equal(sourceOf(node("h4", {}, node("li", { data: { itemId: "g" } }, app))).key, "A.hero|action|grapple||0|");
  assert.equal(sourceOf(node("h4", {}, node("li", { data: { itemId: "x" } }, app))), null);
  delete game.pf2e.actions;
});

test("источник: кнопка окна Basic Action Macros — через открытое окно; «Отмена» и то же вне окна — ничего", async () => {
  const { noteWorkbench } = await import("../scripts/whatif-checks.mjs"), id = "xdy-pf2e-workbench-BAM-app", { controlled } = canvas.tokens, { type, name } = hero.actor;
  const grapple = { slug: "grapple", difficultyClass: "fortitude", statistic: "athletics" };
  game.pf2e.actions = new Map([["grapple", grapple]]);
  Object.assign(hero.actor, { type: "character", name: "Искрик" });
  const win = { id, title: "Действия (Искрик)", _prepareContext: async () => ({ encounter: [{ idx: 0, action: { action: grapple } }] }) };
  foundry.applications = { instances: new Map([[id, win]]) };
  canvas.tokens.controlled = [{ actor: hero.actor }];
  await noteWorkbench(win);
  const button = (data, root) => node("i", {}, node("button", { data }, node("div", { id: root })));
  assert.equal(hover.sourceOf(button({ action: "0", map: "-5" }, id)).key, "A.hero|action|grapple||1|");
  assert.equal(hover.sourceOf(button({ action: "cancel" }, id)), null);
  assert.equal(hover.sourceOf(button({ action: "0", map: "-5" }, "other")), null);
  delete game.pf2e.actions; delete foundry.applications;
  Object.assign(hero.actor, { type, name }); canvas.tokens.controlled = controlled;
});

test("свиток и жезл: строка инвентаря и кнопка TAH; без записи-сотворителя и у прочих предметов — ничего", () => {
  const { sourceOf } = hover, spell = { rank: 2, system: {}, loadVariant: ({ castRank }) => ({ rank: castRank, system: { defense: { save: {} } } }) };
  const scroll = { type: "consumable", system: { spell: {} }, embeddedSpell: spell };
  const before = hero.actor.spellcasting;
  hero.actor.items = new Map([["sc", scroll], ["pot", { type: "consumable", system: {} }]]);
  const entries = [{ id: "e", statistic: { dc: { value: 20 } }, canCast: () => true }];
  hero.actor.spellcasting = Object.assign([...entries], { collections: before.collections });
  const row = (itemId) => node("h4", {}, node("li", { data: { itemId } }, app));
  try {
    for (const el of [row("sc"), tah("item|sc")]) assert.equal(sourceOf(el).spell().rank, 2);
    assert.equal(sourceOf(row("pot")), null);
    scroll.isIdentified = false;
    assert.equal(sourceOf(row("sc")), null, "неопознанный свиток игроку не раскрываем");
    game.user.isGM = true;
    assert.ok(sourceOf(row("sc")));
    game.user.isGM = false;
    delete scroll.isIdentified;
    assert.equal(sourceOf(tah("item|pot")), null);
    hero.actor.spellcasting = Object.assign([], { collections: before.collections });
    assert.equal(sourceOf(row("sc")).spell(), null);
  } finally { hero.actor.spellcasting = before; delete hero.actor.items; }
});
