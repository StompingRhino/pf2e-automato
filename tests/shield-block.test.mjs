import { test } from "node:test";
import assert from "node:assert/strict";
globalThis.game = { user: { isActiveGM: true }, settings: { get: () => "auto" }, i18n: { localize: (k) => k, format: (k) => k } };
const sb = await import("../scripts/builtin/shield-block.mjs");

const spell = { raised: true, hardness: 5, itemId: "eff" };
test("поднятый щит: сломанный/опущенный/уничтоженный не считаются", () => {
  assert.equal(sb.raisedShield(spell).hardness, 5);
  assert.equal(sb.raisedShield({ ...spell, raised: false }), null);
  assert.equal(sb.raisedShield({ ...spell, broken: true }), null);
  assert.equal(sb.raisedShield({ ...spell, destroyed: true }), null);
  assert.equal(sb.raisedShield(undefined), null);
});
test("цели: toolbelt > контекст pf2e > выбранные автором, без дублей", () => {
  const m = { flags: { "pf2e-toolbelt": { targetHelper: { targets: ["a", "b", "a"] } }, pf2e: { context: { target: { token: "c" } } } } };
  assert.deepEqual(sb.damageTargets(m, ["d"]), ["a", "b"]);
  assert.deepEqual(sb.damageTargets({ flags: { pf2e: { context: { target: { token: "c" } } } } }, ["d"]), ["c"]);
  assert.deepEqual(sb.damageTargets({ flags: {} }, ["d"]), ["d"]);
});
test("уже применено: toolbelt applied или наша метка", () => {
  assert.equal(sb.alreadyApplied({ flags: { "pf2e-toolbelt": { targetHelper: { applied: { t1: { 0: true } } } } } }, "t1"), true);
  assert.equal(sb.alreadyApplied({ flags: { "pf2e-toolbelt": { targetHelper: { applied: { t1: { 0: false } } } } } }, "t1"), false);
  assert.equal(sb.alreadyApplied({ flags: { "pf2e-automato": { shieldBlock: { done: { t1: true } } } } }, "t1"), true);
  assert.equal(sb.alreadyApplied({ flags: {} }, "t1"), false);
});
const items = new Map([
  ["eff", { id: "eff", type: "effect", slug: "spell-effect-shield" }], ["fire", { id: "fire", type: "effect", slug: "spell-effect-fire-shield" }],
  ["glass", { id: "glass", type: "effect", slug: "spell-effect-glass-shield" }], ["amp", { id: "amp", type: "effect", slug: "spell-effect-shield-amped" }], ["sh", { id: "sh", type: "shield" }]
]);
test("эффект щита: только Щит снимается; Amped ломает слои; Огненный/Стеклянный/предмет — ничего", () => {
  assert.deepEqual(sb.spellShieldEffect({ itemId: "eff" }, items), { id: "eff", slug: "spell-effect-shield", layers: 0 });
  for (const id of ["fire", "glass", "sh"]) assert.equal(sb.spellShieldEffect({ itemId: id }, items), null);
  assert.equal(sb.spellShieldEffect({ itemId: null }, items), null);
  assert.equal(sb.spellShieldEffect({ itemId: "amp" }, items, {}).layers, 1);
  assert.equal(sb.spellShieldEffect({ itemId: "amp" }, items, { "shield-block-layers:2": true }).layers, 2);
  assert.equal(sb.spellShieldEffect({ itemId: "amp" }, items, { "shield-block-layers:2": true, "shield-block-layers:3": true }).layers, 3);
  assert.equal(sb.ampedLeft(3, 1), 2);
  assert.equal(sb.ampedLeft(2, 3) <= 0, true);
});
const dmgMsg = (ctx, kinds = ["damage"]) => ({ flags: { pf2e: { context: ctx } }, rolls: [{ kinds: new Set(kinds) }] });
test("подсказка только для урона атаки", () => {
  assert.equal(sb.isAttackDamage(dmgMsg({ type: "damage-roll", sourceType: "attack" })), true);
  assert.equal(sb.isAttackDamage(dmgMsg({ type: "damage-roll", sourceType: "save" })), false);
  assert.equal(sb.isAttackDamage(dmgMsg({ type: "damage-roll", sourceType: "attack" }, ["healing"])), false);
  assert.equal(sb.isAttackDamage(dmgMsg({ type: "attack-roll", sourceType: "attack" })), false);
});
test("проверка подсказки: ГМ-автор, тег, токен того же актёра, карточка урона", () => {
  const hint = (o = {}) => ({ flags: { "pf2e-automato": { builtin: "shield-block", shieldBlock: { actor: "A" } } }, author: { isGM: true }, ...o });
  const dmg = dmgMsg({ type: "damage-roll" }), tok = { actor: { uuid: "A" } };
  assert.equal(sb.checkHint(hint(), dmg, tok), null);
  assert.equal(sb.checkHint(hint({ author: { isGM: false } }), dmg, tok), "no-hint");
  assert.equal(sb.checkHint({ ...hint(), flags: { "pf2e-automato": { shieldBlock: { actor: "A" } } } }, dmg, tok), "no-hint");
  assert.equal(sb.checkHint(hint(), dmg, { actor: { uuid: "B" } }), "gone");
  assert.equal(sb.checkHint(hint(), dmgMsg({ type: "attack-roll" }), tok), "gone");
  assert.equal(sb.checkHint(hint(), null, tok), "gone");
});
test("блок состоялся только при запросе, поднятом щите, твёрдости и уроне", () => {
  assert.equal(sb.blockHappened({ request: true, damage: 8, shield: spell }), true);
  assert.equal(sb.blockHappened({ request: true, damage: { total: 8 }, shield: spell }), true);
  assert.equal(sb.blockHappened({ request: false, damage: 8, shield: spell }), false);
  assert.equal(sb.blockHappened({ request: true, damage: -3, shield: spell }), false);
  assert.equal(sb.blockHappened({ request: true, damage: 8, shield: { ...spell, raised: false } }), false);
  assert.equal(sb.blockHappened({ request: true, damage: 8, shield: { ...spell, hardness: 0 } }), false);
});
test("уже применено: метка штатной кнопки pf2e и метка нашего блока — одна и та же", () => {
  assert.equal(sb.alreadyApplied({ flags: { "pf2e-automato": { shieldBlock: { done: { t2: true } } } } }, "t2"), true);
  assert.equal(sb.alreadyApplied({ flags: { "pf2e-automato": { shieldBlock: { done: { t2: true } } } } }, "t1"), false);
});

const mkItems = (list) => {
  const m = new Map(list.map((i) => [i.id, i]));
  m.some = (fn) => [...m.values()].some(fn);
  return m;
};
const actorWith = (list, shield) => ({ uuid: "Actor.a", name: "Герой", hitPoints: { value: 20 }, attributes: { shield }, items: mkItems(list), rollOptions: { all: {} } });

test("А6 hasShieldBlock: физический щит требует черту/действие shield-block; заклинательный щит даёт реакцию сам", () => {
  const phys = { raised: true, hardness: 5, itemId: "sh" };
  const shItem = { id: "sh", type: "shield", slug: "steel-shield" };
  assert.equal(sb.hasShieldBlock(actorWith([shItem], phys)), false, "без черты/действия shield-block — нет права");
  assert.equal(sb.hasShieldBlock(actorWith([shItem, { id: "e", type: "effect", slug: "shield-block" }], phys)), false, "эффект не даёт черту");
  assert.equal(sb.hasShieldBlock(actorWith([shItem, { id: "f", type: "feat", slug: "shield-block" }], phys)), true, "черта PC");
  assert.equal(sb.hasShieldBlock(actorWith([shItem, { id: "a", type: "action", system: { slug: "shield-block" } }], phys)), true, "действие NPC");
  assert.equal(sb.hasShieldBlock(actorWith([shItem, { id: "a", type: "action", name: "Блок щитом", flags: { babele: { originalName: "Shield Block" } } }], phys)), true, "перевод babele NPC");
  assert.equal(sb.hasShieldBlock(actorWith([shItem, { id: "a", type: "action", slug: "custom", sourceId: "Compendium.pf2e.bestiary-ability-glossary-srd.Item.m4HQ2o5aPxjXf2kY" }], phys)), true, "sourceId NPC");
  assert.equal(sb.hasShieldBlock(actorWith([shItem, { id: "f", type: "feat", slug: "custom", _stats: { compendiumSource: "Compendium.pf2e.feats-srd.Item.jM72TjJ965jocBV8" } }], phys)), true, "compendiumSource PC");
  // заклинательные щиты сами дают реакцию Блок щитом
  for (const slug of ["spell-effect-shield", "spell-effect-shield-amped", "spell-effect-glass-shield", "spell-effect-fire-shield"]) {
    assert.equal(sb.hasShieldBlock(actorWith([{ id: "eff", type: "effect", slug }], spell)), true, slug);
  }
  assert.equal(sb.hasShieldBlock(actorWith([{ id: "eff", type: "effect", slug: "spell-effect-dancing-shield" }], spell)), false, "Dancing Shield требует свою черту");
});

test("А6 isMagicalDamage / canBlockMagic: заклинательный Щит блокирует урон заклинаний и магии без атаки, но не обычный физический урон", () => {
  const dmg = (pf2e, extra = {}) => ({ flags: { pf2e }, rolls: [{ total: 6, kinds: new Set(["damage"]) }], ...extra });
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save" } }, { item: { type: "spell" } })), true, "item.type === spell");
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save" }, origin: { type: "spell" } })), true, "origin.type === spell");
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save", domains: ["spell-damage"] } })), true, "domain spell-damage");
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save", options: ["item:type:spell"] } })), true, "option item:type:spell");
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save", options: ["item:magical"] } })), true, "option item:magical");
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save", options: ["item:trait:magical"] } })), true, "option item:trait:magical");
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save", traits: ["arcane"] } })), true, "trait arcane");
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save", options: ["origin:type:spell"] } })), true, "option origin:type:spell");
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save", options: ["item:magical"] } }, { item: { type: "weapon", isMagical: true } })), false, "+1 оружие не считается магическим эффектом");
  assert.equal(sb.isMagicalDamage(dmg({ context: { type: "damage-roll", sourceType: "save", traits: ["mechanical"], options: ["item:type:action"] } })), false, "немагическая ловушка");
  assert.equal(sb.isMagicalDamage({ flags: { pf2e: { context: { type: "damage-roll", sourceType: "save" }, origin: { type: "spell" } } }, rolls: [{ total: 6, kinds: new Set(["healing"]) }] }), false, "лечение");
  assert.equal(sb.canBlockMagic({ itemId: "eff" }, items), true);
  assert.equal(sb.canBlockMagic({ itemId: "amp" }, items), true);
  assert.equal(sb.canBlockMagic({ itemId: "glass" }, items), true);
  assert.equal(sb.canBlockMagic({ itemId: "fire" }, items), false);
  assert.equal(sb.canBlockMagic({ itemId: "sh" }, items), false);
});

test("А6 onMessage: физический щит без черты молчит; с чертой — только атака; заклинательный Щит — и атака, и не-атакующее заклинание", async (t) => {
  const created = [], map = new Map();
  const prev = { users: game.users, combats: game.combats, fromUuid: globalThis.fromUuid, ChatMessage: globalThis.ChatMessage, canvas: globalThis.canvas };
  t.after(() => { game.users = prev.users; game.combats = prev.combats; globalThis.fromUuid = prev.fromUuid; globalThis.ChatMessage = prev.ChatMessage; globalThis.canvas = prev.canvas; });
  game.users = Object.assign([{ id: "gm", isGM: true }], { get: () => null });
  game.combats = [];
  globalThis.canvas = { tokens: { placeables: [] } };
  globalThis.fromUuid = async (u) => map.get(u) ?? null;
  globalThis.ChatMessage = { create: async (d) => { created.push(d); return d; }, getSpeaker: () => ({}) };

  const mkTok = (id, list, shield) => {
    const a = { ...actorWith(list, shield), uuid: `Actor.${id}`, id, getFlag: () => null, itemTypes: { spellcastingEntry: [], effect: [] }, testUserPermission: () => false };
    const tok = { id, uuid: `Scene.S.Token.${id}`, actor: a };
    map.set(tok.uuid, tok);
    return tok;
  };
  const phys = { raised: true, hardness: 5, itemId: "sh" };
  const shItem = { id: "sh", type: "shield", slug: "steel-shield" };
  const leonard = mkTok("leo", [shItem], phys);
  const acolyte = mkTok("aco", [shItem, { id: "sb", type: "action", slug: "shield-block" }], phys);
  const mage = mkTok("mag", [{ id: "eff", type: "effect", slug: "spell-effect-shield" }], spell);

  const msg = (id, target, ctx, extra = {}) => ({ id, flags: { pf2e: { context: { type: "damage-roll", target: { token: target.uuid }, ...ctx }, ...extra.pf2e } }, rolls: [{ total: 8, kinds: new Set(["damage"]) }], ...extra.msg });

  await sb.onMessage(msg("M1", leonard, { sourceType: "attack" }));
  assert.equal(created.length, 0, "Леонард без Shield Block не получает подсказку");

  await sb.onMessage(msg("M2", acolyte, { sourceType: "attack" }));
  assert.equal(created.length, 1, "NPC с действием Shield Block получает подсказку на атаку");

  await sb.onMessage(msg("M3", acolyte, { sourceType: "save", options: ["item:type:spell"] }, { pf2e: { origin: { type: "spell" } } }));
  assert.equal(created.length, 1, "физический щит с Shield Block не блокирует не-атакующее заклинание");

  await sb.onMessage(msg("M4", mage, { sourceType: "save", options: ["item:type:spell"] }, { pf2e: { origin: { type: "spell" } } }));
  assert.equal(created.length, 2, "заклинательный Щит получает подсказку на Силовой залп / Огненный шар");

  await sb.onMessage(msg("M5", mage, { sourceType: "save", traits: ["mechanical"], options: ["item:type:action"] }));
  assert.equal(created.length, 2, "заклинательный Щит не блокирует немагический урон без атаки");

  // Спасбросковое заклинание: крит. успех (×0) — шёпот не шлётся; успех (×0.5) — шёпот хранит mult: 0.5
  const card = { flags: { "pf2e-automato": { use: { state: { challenge: { results: { mag: { degree: 3 }, mag2: { degree: 2 } } } } } } } };
  const cardOf = (id) => (id === "C1" ? card : null);
  const bdMsg = { flags: { "pf2e-automato": { basicDamage: { card: "C1", table: [2, 1, 0.5, 0] } } } };
  assert.equal(sb.blockMultiplier(bdMsg, "mag", cardOf), 0, "крит. успех -> ×0");
  assert.equal(sb.blockMultiplier(bdMsg, "mag2", cardOf), 0.5, "успех -> ×0.5");
  assert.equal(sb.blockMultiplier(bdMsg, "missing", cardOf), null, "итог ещё неизвестен -> null");
  assert.equal(sb.blockMultiplier({ item: { system: { defense: { save: { statistic: "reflex" } } } } }, "mag", cardOf), null, "непривязанное спас-заклинание -> null");
  assert.equal(sb.blockMultiplier({ flags: { pf2e: { context: { options: ["item:type:spell"] } } } }, "mag", cardOf), 1, "Силовой залп без спасброска -> ×1");
});
