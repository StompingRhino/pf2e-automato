// Нет цели — не сотворить: условие needsTarget и отказ до траты по каждому пути (cast, свиток/жезл, расходник, черта, активация).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

let alt = false, limits = "auto", warns = [];
globalThis.game = {
  user: { id: "u", targets: new Set() }, combat: null, combats: [], time: { worldTime: 0 }, messages: { contents: [] },
  keyboard: { isModifierActive: (k) => k === "Alt" && alt },
  settings: { get: (_m, k) => (k === "mode.target" ? limits : undefined) },
  modules: { get: () => null },
  i18n: { lang: "ru", localize: (k) => k, format: (k, v) => `${k} ${v.name}`, has: () => false }
};
globalThis.ui = { notifications: { warn: (t) => warns.push(t), info() {} } };

const gate = await import("../scripts/builtin/impulse-gate.mjs");
const { needsTarget, targetsCreature, selfCast, blocked, targetBlocked, wrapConsume, unchecked, install } = gate;
const { useTargetOverride } = await import("../scripts/util.mjs");

const save = { targets: "selected", challenge: { statistic: "will" } };
const item = (type, system = {}, slug = "x") => ({ type, slug, id: slug, uuid: `Item.${slug}`, name: "Страх", system: { traits: { value: [] }, ...system } });
const spell = (system = {}, slug) => item("spell", { target: { value: "1 creature" }, time: { value: "2" }, ...system }, slug);
let canCast = true;
const actor = { spellcasting: Object.assign([], { canCastConsumable: () => canCast }), uuid: "Actor.a", id: "a", type: "character", flags: {}, items: Object.assign([], { get: () => null }), itemTypes: { action: [], effect: [], feat: [], condition: [] }, system: {} };
const flagged = (i, onUse = { targets: "selected", apply: [{ to: "target", condition: { slug: "prone" } }] }) => Object.assign(i, { actor, flags: { "pf2e-automato": { rule: { v: 1, onUse } } } });

beforeEach(() => { canCast = true; alt = false; limits = "auto"; warns = []; game.user.targets = new Set(); useTargetOverride.clear(); });

test("needsTarget: что требует цель", () => {
  assert.equal(needsTarget(spell(), save), true);
  assert.equal(needsTarget(item("action"), { targets: "selected", check: { roll: "module" } }), true);
  assert.equal(needsTarget(item("feat"), { targets: "selected", apply: [{ to: "target" }] }), true);
  assert.equal(needsTarget(item("consumable"), save), true);
});

test("needsTarget: каждое исключение отдельно", () => {
  const no = (i, on = save, opts) => assert.equal(needsTarget(i, on, opts), false);
  no(spell(), null);
  no(spell(), { ...save, targets: "area" });
  no(spell(), { targets: "selected", apply: [{ to: "self" }] });
  no(spell(), { targets: "selected", check: { roll: "system" } });
  no(spell(), save, { linked: true });                        // strikeLinked
  no(spell({ target: { value: "" } }));                      // стены и плащи
  no(spell({ time: { value: "1 to 3" } }));
  no(spell({ time: { value: "1 or 2" } }));
  no(spell({ ritual: {} }));
  no(spell({ traits: { value: ["attack"] } }));
  no(item("action", { actionType: { value: "passive" } }));
  no(item("action", { deathNote: true }));
  no(spell({ selfEffect: { uuid: "x" } }));
  no(item("action", { selfEffect: { uuid: "x" } }));
  for (const t of ["action", "feat", "consumable"]) no(item(t), save, { source: "markup" });   // вывод из разметки не запрещает
  assert.equal(needsTarget(spell(), save, { source: "markup" }), true);                        // у заклинаний решает «Цель»
  for (const source of ["catalog", "flag", "world"]) assert.equal(needsTarget(item("action"), save, { source }), true);
  for (const t of ["snare", "injury", "contact", "ingested", "inhaled"]) no(item("consumable", { traits: { value: [t] } }));
});

test("targetBlocked: отказ с названием; цель, Alt, mode off, unchecked и подмена целей пропускают", async () => {
  const i = flagged(item("action"));
  assert.equal(targetBlocked(actor, i), true);
  assert.deepEqual(warns, ["PF2E_AUTOMATO.builtin.limit.noTarget Страх"]);
  alt = true; assert.equal(targetBlocked(actor, i), false); assert.equal(blocked(actor, i), false); alt = false;
  limits = "off"; assert.equal(targetBlocked(actor, i), false); limits = "auto";
  game.user.targets = new Set([{}]); assert.equal(targetBlocked(actor, i), false); game.user.targets = new Set();
  useTargetOverride.set(actor.uuid, []); assert.equal(targetBlocked(actor, i), false); useTargetOverride.clear();
  assert.equal(await unchecked(actor, i, () => targetBlocked(actor, i)), false);
});

// настоящая установка обёрток: cast и consume «тратят» — отказ не должен до них дойти
let spent = [], inCast = null;
class Entry { constructor() { this.actor = actor; } async cast(s) { spent.push(`cast:${s.slug}`); inCast?.(s); } }
class Consumable {
  constructor(o) { Object.assign(this, { actor, name: "Свиток страха", system: {}, category: "scroll" }, o); }
  async consume() { if (this.embeddedSpell) new Entry().cast(this.embeddedSpell); spent.push("consume"); }
}
globalThis.Hooks = { on() {}, once() {} };
globalThis.CONFIG = { PF2E: { Item: { documentClasses: { spellcastingEntry: Entry, consumable: Consumable } } } };
game.actors = [];
install();
const scroll = (category = "scroll") => {
  const s = flagged(spell({}, "fear")), c = new Consumable({ category, system: { spell: {} }, embeddedSpell: s });
  s.parentItem = Object.assign(c, { type: "consumable" });
  return c;
};

test("cast с листа (ячейка, фокус, врождённое): без цели не тратит; Alt — тратит", async () => {
  const s = flagged(spell({}, "fear"));
  spent = []; await new Entry().cast(s); assert.deepEqual(spent, []);
  alt = true; await new Entry().cast(s); assert.deepEqual(spent, ["cast:fear"]);
});

test("свиток, жезл, самоцвет: без цели consume не вызывается; Alt — сотворение и списание, без повторной проверки", async () => {
  for (const cat of ["scroll", "wand", "spell-gem"]) {
    spent = []; warns = []; alt = false;
    await scroll(cat).consume();
    assert.deepEqual(spent, []); assert.match(warns[0], /Свиток страха/);
    alt = true; await scroll(cat).consume();
    assert.deepEqual(spent, ["cast:fear", "consume"]);
  }
});

test("вложенное заклинание мимо consume (Toolbelt зовёт castEmbeddedSpell): проверяется", async () => {
  const c = scroll(); spent = [];
  await new Entry().cast(c.embeddedSpell); assert.deepEqual(spent, []); assert.equal(warns.length, 1);
  alt = true; await new Entry().cast(c.embeddedSpell); assert.deepEqual(spent, ["cast:fear"]);
});

test("Trick Magic Item: окно дольше 15 с, Alt отпущен — cast и preCreate проходят, после consume пропуска нет", async () => {
  canCast = false; spent = [];
  const c = scroll(), s = c.embeddedSpell, real = Date.now;
  let card;
  const late = async function () {   // orig: окно навыка, затем сотворение и карточка
    alt = false; Date.now = () => real() + 60000;
    inCast = () => { card = gate.preCreate({ actor, item: s, flags: { pf2e: { origin: { type: "spell", rollOptions: ["origin:action:slug:cast-a-spell"] } } }, updateSource() {} }, {}, {}, "u"); };   // карточка — внутри cast
    try { await new Entry().cast(s); } finally { inCast = null; }
  };
  alt = true;
  try { await wrapConsume.call(c, late); } finally { Date.now = real; }
  assert.deepEqual(spent, ["cast:fear"]); assert.notEqual(card, false); assert.deepEqual(warns, []);
  // провал проверки навыка: cast не было — пропуск не остаётся
  alt = true; await wrapConsume.call(c, async () => {}); alt = false; spent = [];
  await new Entry().cast(s); assert.deepEqual(spent, []);
  // исключение внутри consume: пропуск тоже снят
  alt = true; await assert.rejects(wrapConsume.call(c, async () => { throw new Error("x"); })); alt = false; spent = [];
  await new Entry().cast(s); assert.deepEqual(spent, []);
});

test("прочий расходник: без цели не тратится", async () => {
  const c = flagged(new Consumable({ category: "talisman", type: "consumable", slug: "t" }));
  spent = []; await c.consume(); assert.deepEqual(spent, []);
  alt = true; await c.consume(); assert.deepEqual(spent, ["consume"]);
  assert.equal(typeof wrapConsume, "function");
});

test("черта/действие: preCreate отменяет карточку и возвращает частоту; Alt — пропускает", () => {
  const i = flagged(item("feat", { frequency: { value: 0, max: 1, per: "day" } }, "f"));
  const updates = [];
  i.update = async (u) => updates.push(u);
  globalThis.foundry = { utils: { getProperty: (o, p) => o[p] } };
  i.system.frequency.value = 1;
  gate.onPreUpdateItem(i, { "system.frequency.value": 0 });
  i.system.frequency.value = 0;
  const msg = { actor, item: i, flags: { pf2e: {} }, updateSource() {} };
  assert.equal(gate.preCreate(msg, {}, {}, "u"), false);
  assert.deepEqual(updates, [{ "system.frequency.value": 1 }]);
  alt = true; assert.notEqual(gate.preCreate(msg, {}, {}, "u"), false);
});

test("активация (castItem): без цели ни карточки, ни списания частоты", async () => {
  const { castItem } = await import("../scripts/cast.mjs");
  const calls = [];
  const i = item("equipment", {}, "wondrous");
  Object.assign(i, { actor: { ...actor, isOwner: true }, update: async () => calls.push("uses"),
    flags: { "pf2e-automato": { rule: { v: 1, activate: [{ id: "go", label: "Go", per: { value: 1, unit: "days" }, onUse: { targets: "selected", apply: [{ to: "target", condition: { slug: "prone" } }] } }] } } } });
  globalThis.foundry = { utils: { escapeHTML: (s) => s, randomID: () => "u1" } };
  globalThis.ChatMessage = { create: async () => calls.push("card"), getSpeaker: () => ({}) };
  assert.deepEqual(await castItem(i, "go"), { ok: false, reason: "builtin.limit.noTarget" });
  assert.deepEqual(calls, []);
});

const SPELL = "Compendium.pf2e.spells-srd.Item.kBhaPuzLUSwS6vVf";
/** Активация «сотворить заклинание»: preCreate настоящий, Alt отпускают до карточки. */
async function castActivation(description, tokens = [{ document: { id: "me", uuid: "T.me", name: "me" } }]) {
  const { castItem } = await import("../scripts/cast.mjs"), { useTargetOverride: over } = await import("../scripts/util.mjs");
  class Statistic { constructor() { this.dc = { value: 20 }; } }
  game.pf2e = { Modifier: class {} };
  const made = [], who = { ...actor, isOwner: true, level: 5, items: Object.assign([], { get: () => null }), synthetics: {}, perception: new (class P extends Statistic {})(), getActiveTokens: () => tokens };
  const i = item("equipment", { description: { value: description } }, `charm${Math.random()}`);
  Object.assign(i, { actor: who, level: 3, flags: { "pf2e-automato": { rule: { v: 1, activate: [{ id: "go", spell: SPELL, dc: 20 }] } } } });
  const src = { type: "spell", slug: "fear", flags: { "pf2e-automato": { rule: { v: 1, onUse: { targets: "selected", apply: [{ to: "target", condition: { slug: "prone" } }] } } } }, system: { target: { value: "1 creature" }, level: { value: 1 }, traits: { value: [] } } };
  globalThis.foundry = { utils: { escapeHTML: (x) => x, randomID: () => "u1", deepClone: structuredClone, parseUuid: () => ({ collection: {}, documentId: "x" }) } };
  globalThis.fromUuid = async () => { alt = false; return { ...src, toObject: () => structuredClone(src) }; };
  CONFIG.PF2E.Item.documentClasses.spell = class {
    constructor(data) { Object.assign(this, data, { slug: "fear", uuid: "Item.eph", rank: 1 }); }
    async toMessage() {
      const msg = { actor: who, item: this, flags: { pf2e: { origin: { type: "spell", rollOptions: ["origin:action:slug:cast-a-spell"] } } }, updateSource() {}, toObject: () => msg };
      return msg;
    }
  };
  let during = null;
  globalThis.ChatMessage = { create: async (m) => { during = over.get(who.uuid) ?? null; if (gate.preCreate(m, {}, {}, "u") === false) return null; made.push("card"); return m; }, getSpeaker: () => ({}) };
  const res = await castItem(i, "go");
  return { res, made, during, left: over.has(who.uuid) };
}

test("активация с заклинанием: без Alt — отказ, с Alt — карточка, хоть Alt и отпущен до неё", async () => {
  const off = await castActivation("Activate");
  assert.equal(off.res.reason, "builtin.limit.noTarget"); assert.deepEqual(off.made, []);
  alt = true;
  const on = await castActivation("Activate");
  assert.deepEqual(on.res, { ok: true }); assert.deepEqual(on.made, ["card"]);
});

test("активация «на себя»: не блокируется, целью подставлена своя фишка и потом снята", async () => {
  const r = await castActivation(`<p>Effect You cast @UUID[${SPELL}]{Fear} on yourself.</p>`);
  assert.deepEqual(r.res, { ok: true }); assert.deepEqual(r.made, ["card"]);
  assert.equal(r.during[0].document.id, "me"); assert.equal(r.left, false);
  const off = await castActivation(`<p>Effect You cast @UUID[${SPELL}]{Fear} on yourself.</p>`, []);   // фишки на сцене нет
  assert.deepEqual(off.res, { ok: true }); assert.deepEqual(off.during, []);
});

test("перевод: решает английский оригинал цели, а не русская формулировка", () => {
  const ru = (target, value) => Object.assign(spell({ target: { value } }, "x"), { flags: { babele: { originalPayload: { target } } } });
  const c = { source: "catalog" };
  assert.equal(needsTarget(ru("1 object held by 1 creature and the creature holding it", "один предмет, удерживаемый одним существом, и само это существо"), save, c), false);
  assert.equal(needsTarget(ru("1 creature with bones or a natural exoskeleton", "1 у которого есть кости или естественный экзоскелет"), save, c), true);
});

test("selfCast: по предложению со ссылкой на это заклинание", () => {
  const has = (html) => selfCast(item("equipment", { description: { value: html } }), SPELL);
  const l = `@UUID[${SPELL}]{X}`;
  assert.equal(has(`You cast 4th-rank ${l} on yourself, but the creature can still see you.`), true);
  assert.equal(has(`you gain the effects of a 2nd-rank ${l}.`), true);
  assert.equal(has(`You cast ${l}, but you can target only yourself.`), true);
  assert.equal(has(`The armor casts ${l} on you.`), true);
  assert.equal(has(`Вы накладываете ${l} на себя.`), true);
  assert.equal(has(`You cast ${l} on the creature. It moves on you're turn.`), false);
  assert.equal(has(`You cast ${l}. The thurible casts Protection on you.`), false);
});

test("targetsCreature: существо — да; предмет, место, время, оружие в руках, заклинание — нет", () => {
  for (const v of ["1 creature", "1 willing ally", "you or 1 ally", "the triggering creature", "1 creature or object", "1 object or willing creature", "1 corpse", "your animal companion", "1 living humanoid", "1 target",
    "1 существо", "вы или 1 союзник", "спровоцировавшее существо", "1 существо или объект", "1 противник", "1 живой гуманоид"]) assert.equal(targetsCreature(v), true, v);
  for (const v of ["", "1 door, lock, or container", "cube of stone 10 feet across or smaller", "a gemstone worth 6 gp or more", "10-foot burst", "1 minute", "1 weapon that is unattended or wielded by a willing creature",
    "1 weapon you're wielding", "the spell cast by the triggering creature", "1 object", "1 дверь, замок или контейнер", "1 оружие, которое вы держите", "1 оружие, которое является бесхозным или удерживается согласным существом",
    "заклинание, сотворённое спровоцировавшим существом"]) assert.equal(targetsCreature(v), false, v);
});

test("таблица slug: блокируется / не блокируется", () => {
  const catalog = { source: "catalog" };
  // правила 1–3 (цель как в items.json)
  for (const [slug, target] of [["knock", "1 door, lock, or container"], ["shape-stone", "cube of stone 10 feet across or smaller"], ["grease", "1 object of Bulk 1 or less"], ["anchoring-air", ""], ["runic-weapon", "1 weapon that is unattended or wielded by a willing creature"]])
    assert.equal(needsTarget(spell({ target: { value: target } }, slug), save, catalog), false, slug);
  for (const [slug, target] of [["fear", "1 creature"], ["sculpt-sound", "1 creature or object"], ["forge", "1 creature or unattended metal object"]])
    assert.equal(needsTarget(spell({ target: { value: target } }, slug), save, catalog), true, slug);
  // NOT_SELECTED
  for (const slug of ["lose-the-path", "blood-vendetta", "anathematic-reprisal", "safeguard-secret"]) assert.equal(needsTarget(spell({}, slug), save, catalog), false, slug);
  for (const [type, slugs] of [["feat", ["wiles-on-the-wind", "submit-to-shadow", "exaltation-overwhelming", "eternal-torch", "conductive-sphere"]], ["action", ["raise-slabs", "escape"]],
    ["consumable", ["frogskin-tincture", "irritating-seedpod", "amphisbaena-spittle", "demortification-oil", "oil-of-corpse-restoration"]]])
    for (const slug of slugs) assert.equal(needsTarget(item(type, {}, slug), save, catalog), false, slug);
  for (const slug of ["retributive-strike", "aid"]) assert.equal(needsTarget(item("action", {}, slug), save, catalog), true, slug);
});

test("libWrapper: регистрируются обе обёртки; сбой consume не снимает cast", async () => {
  for (const [n, broken] of [["a", false], ["b", true]]) {
    const done = [];
    globalThis.libWrapper = { register: (_m, path) => { if (broken && path.endsWith(".consume")) throw new Error("x"); done.push(path.split(".").at(-1)); } };
    game.modules.get = () => ({ active: true });
    const fresh = await import(`../scripts/builtin/impulse-gate.mjs?lib=${n}`);
    fresh.install();
    assert.deepEqual(done, broken ? ["cast"] : ["consume", "cast"]);
  }
  game.modules.get = () => null;
  delete globalThis.libWrapper;
});

test("mode.target=button: предупреждает один раз на сотворение и не запрещает; лимиты от него не зависят", () => {
  const i = flagged(item("action", {}, "warn-only"));
  limits = "button";
  assert.equal(blocked(actor, i), false);
  assert.equal(targetBlocked(actor, i), false);
  assert.deepEqual(warns, ["PF2E_AUTOMATO.builtin.limit.noTargetWarn Страх"]);
});
