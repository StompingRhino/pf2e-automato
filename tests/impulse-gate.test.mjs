import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.game ??= {};
const { reasonOf, channelPending, roundKey, isUseCard } = await import("../scripts/builtin/impulse-gate.mjs");

test("reasonOf: импульс без ауры; второе переполнение в том же раунде; не импульс — не трогаем", () => {
  const imp = ["impulse", "fire"], ovf = ["impulse", "overflow"];
  assert.equal(reasonOf({ traits: imp, aura: false }), "noAura");
  assert.equal(reasonOf({ traits: ["attack"], aura: false }), null);
  assert.equal(reasonOf({ traits: imp, aura: true, overflowRound: "c:1", round: "c:1" }), null);
  assert.equal(reasonOf({ traits: ovf, aura: true, overflowRound: "c:1", round: "c:1" }), "overflow");
  assert.equal(reasonOf({ traits: ovf, aura: true, overflowRound: "c:1", round: "c:2" }), null);
  assert.equal(reasonOf({ traits: ovf, aura: true, overflowRound: "c:1", round: null }), null);   // вне боя «за раунд» нет
});

test("channelPending: свежая карточка Channel Elements даёт ауру, переполнение после неё — гасит, чужие сообщения не в счёт", () => {
  const msg = (actor, slug, traits = [], type) => ({ speaker: { actor }, item: { slug, system: { traits: { value: traits } } }, flags: { pf2e: { context: type ? { type } : undefined } } });
  const ch = msg("a", "channel-elements"), col = msg("a", "scorching-column", ["impulse", "overflow"]), other = msg("b", "x", ["impulse", "overflow"]);
  assert.equal(channelPending([ch], "a"), true);
  assert.equal(channelPending([ch, other], "a"), true);
  assert.equal(channelPending([ch, col], "a"), false);
  assert.equal(channelPending([col, ch], "a"), true);
  assert.equal(channelPending([ch, msg("a", "scorching-column", ["impulse", "overflow"], "damage-roll")], "a"), true);   // бросок урона — не использование
  assert.equal(channelPending([], "a"), false);
});

test("roundKey: только начатый бой", () => {
  assert.equal(roundKey({ started: true, id: "c", round: 2, turn: 3 }), "c:2");
  assert.equal(roundKey({ started: false, id: "c", round: 0 }), null);
  assert.equal(roundKey(null), null);
});

test("isUseCard: карточка использования — с CAST у заклинаний; «в чат» без сотворения и броски — нет", () => {
  const card = (item, type, rollOptions) => ({ actor: {}, item, flags: { pf2e: { context: type ? { type } : undefined, origin: { rollOptions } } } });
  const act = { type: "action" }, spell = { type: "spell" };
  assert.equal(isUseCard(card(act)), true);
  assert.equal(isUseCard(card({ type: "feat" }, "self-effect")), true);
  assert.equal(isUseCard(card(spell, "spell-cast", ["origin:action:slug:cast-a-spell"])), true);
  assert.equal(isUseCard(card(spell, "spell-cast", ["origin:item:type:spell"])), false, "карточка заклинания в чат без сотворения");
  assert.equal(isUseCard(card(act, "damage-roll")), false);
  assert.equal(isUseCard(card({ type: "equipment" })), false);
  assert.equal(isUseCard({ ...card(act), item: null }), false);
  assert.equal(isUseCard({ ...card(act), actor: null }), false);
});

const { LIMITS, marksFor, clearFor, fqStale, handsFreeOf, sustainTraitsOf } = await import("../scripts/builtin/impulse-gate.mjs");
const now = { time: 1000, combat: "c", round: 2 }, row = (r) => LIMITS.find((l) => l.reason === r);

test("flourish: второе действие с чертой в том же раунде — блок; другой раунд, вне боя, без черты — нет; отметка раунда", () => {
  const c = { traits: ["flourish", "fighter"], round: "c:3", flourishRound: "c:3" };
  assert.equal(reasonOf(c), "flourish");
  assert.equal(reasonOf({ ...c, round: "c:4" }), null);
  assert.equal(reasonOf({ ...c, round: null }), null);
  assert.equal(reasonOf({ ...c, traits: ["fighter"] }), null);
  assert.deepEqual(marksFor({ traits: ["flourish"], round: "c:3" }), { flourishRound: "c:3" });
  assert.deepEqual(marksFor({ traits: ["flourish"], round: null }), {});
});

test("ярость: импульс/concentrate без rage — блок; своя стихия, rage-черта, clarity, Raging Intimidation — нет; paRage — молчит", () => {
  const c = { raging: true, traits: ["impulse", "air"], slug: "x", kinetic: false, instinctEls: ["earth"] };
  assert.equal(reasonOf(c), "rage");
  assert.equal(reasonOf({ ...c, traits: ["impulse", "earth"] }), null);
  assert.equal(reasonOf({ ...c, traits: ["impulse", "earth", "concentrate"] }), null);
  assert.equal(reasonOf({ ...c, traits: ["impulse"] }), null);   // стихия неизвестна — не блок
  assert.equal(reasonOf({ ...c, traits: ["concentrate"] }), "rage");
  assert.equal(reasonOf({ ...c, traits: ["concentrate", "rage"], actorType: "character" }), null);
  assert.equal(reasonOf({ ...c, traits: ["concentrate"], clarity: true }), null);
  assert.equal(reasonOf({ ...c, traits: ["concentrate"], slug: "demoralize", rageSlugs: ["demoralize"] }), null);
  assert.equal(reasonOf({ ...c, traits: ["concentrate"], repertoire: true }), null);
  assert.equal(reasonOf({ ...c, traits: ["concentrate"], paRage: true }), null);
  assert.equal(reasonOf({ ...c, raging: false, traits: ["concentrate"] }), null);
});

test("Moment of Clarity: метка до конца хода (в бою) или на 6 с (вне боя); сама не блокируется", () => {
  const c = { traits: ["rage"], slug: "moment-of-clarity", now, raging: true, actorType: "character" };
  assert.equal(reasonOf(c), null);
  assert.deepEqual(marksFor({ ...c, turn: "c:1:0" }), { clarityUntil: "c:1:0" });
  assert.deepEqual(marksFor({ ...c, turn: null }), { clarityUntil: 1006 });
});

test("rageTrait: черта rage — только в ярости; только персонажи; начало ярости не требует ярости", () => {
  const c = { traits: ["rage"], slug: "x", actorType: "character", raging: false };
  assert.equal(reasonOf(c), "rageTrait");
  assert.equal(reasonOf({ ...c, raging: true }), null);
  assert.equal(reasonOf({ ...c, actorType: "npc" }), null);
  assert.equal(reasonOf({ ...c, slug: "quick-tempered" }), null);
  assert.equal(reasonOf({ ...c, paRage: true }), null);
});

test("начало ярости (Rage, Quick-Tempered): в ярости / утомлён — блок; Вспыльчивость — ещё нагрузка и тяжёлая броня", () => {
  const c = { traits: ["concentrate", "emotion", "rage"], slug: "rage", itemType: "action", actorType: "character", raging: false, fatigued: false };
  assert.equal(reasonOf(c), null);
  assert.equal(reasonOf({ ...c, raging: true }), "raging");
  assert.equal(reasonOf({ ...c, fatigued: true }), "fatigued");
  assert.equal(reasonOf({ ...c, raging: true, paRage: true }), null);   // ярость ведёт pf2e-automations
  assert.equal(reasonOf({ ...c, raging: true, itemType: "feat" }), null);   // классовое умение «Ярость» — описание, не начало ярости
  const q = { ...c, slug: "quick-tempered", qt: { encumbered: false, heavy: false } };
  assert.equal(reasonOf(q), null);
  assert.equal(reasonOf({ ...q, qt: { encumbered: true } }), "quickTempered");
  assert.equal(reasonOf({ ...q, qt: { heavy: true, invulnerable: true } }), null);
  assert.equal(reasonOf({ ...q, fatigued: true }), "fatigued");
});

test("inSpace: false — блок; null/true — нет; другой slug и не фамильяр — не трогаем", () => {
  const c = { traits: [], slug: "restorative-familiar", actorType: "familiar", inSpace: false };
  assert.equal(reasonOf(c), "inSpace");
  assert.equal(reasonOf({ ...c, inSpace: null }), null);
  assert.equal(reasonOf({ ...c, inSpace: true }), null);
  assert.equal(reasonOf({ ...c, slug: "other" }), null);
  assert.equal(reasonOf({ ...c, actorType: "character" }), null);
});

test("slashing-gust: 0 свободных рук — блок oneHand при любом числе целей; 1 рука и 2 цели — twoHands; 1 рука и 1 цель / 2 руки / NPC — нет", () => {
  const c = { traits: [], slug: "slashing-gust", targetCount: 2, handsFree: 1 };
  assert.equal(reasonOf(c), "twoHands");
  assert.equal(reasonOf({ ...c, targetCount: 1 }), null);
  assert.equal(reasonOf({ ...c, handsFree: 2 }), null);
  assert.equal(reasonOf({ ...c, handsFree: undefined }), null);
  assert.equal(reasonOf({ ...c, handsFree: 0, targetCount: 1 }), "oneHand");
  assert.equal(reasonOf({ ...c, handsFree: 0, targetCount: 0 }), "oneHand");
  assert.equal(reasonOf({ ...c, handsFree: 0, targetCount: 2 }), "oneHand");
});

test("vessel: конкретное заклинание сосуда анимиста — 1 раз за раунд; другое сосуда, другой раунд, вне боя, не фокальное — нет", () => {
  const c = { traits: ["animist", "focus", "healing"], itemType: "spell", slug: "garden-of-healing", round: "c:1", vesselRound: "c:1" };
  assert.equal(reasonOf(c), "vessel");
  assert.equal(reasonOf({ ...c, vesselRound: "c:2" }), null);
  assert.equal(reasonOf({ ...c, round: null }), null);
  assert.equal(reasonOf({ ...c, traits: ["animist", "healing"] }), null);
  assert.equal(reasonOf({ ...c, traits: ["cleric", "focus"] }), null);
  assert.equal(reasonOf({ ...c, itemType: "action" }), null);
  assert.equal(reasonOf({ ...c, traits: ["apparition", "focus"] }), "vessel");
  assert.deepEqual(marksFor({ ...c, vesselRound: undefined }), { "vs_garden-of-healing": "c:1" });
  assert.deepEqual(marksFor({ ...c, round: null, vesselRound: undefined }), {});
});

test("frequency turn/round: учёт использований в текущем раунде/ходе (fr_<id>), даже если frequency.value не списан", () => {
  const c = { traits: [], itemId: "tw1", inCombat: true, round: "c:1", turn: "c:1:0", frequency: { value: 1, max: 1, per: "round" } };
  assert.equal(reasonOf(c), null);
  assert.deepEqual(marksFor(c), { fr_tw1: { at: "c:1", n: 1 } });
  assert.equal(reasonOf({ ...c, freqRound: { at: "c:1", n: 1 } }), "frequency");
  assert.equal(reasonOf({ ...c, freqRound: { at: "c:1", n: 1 }, round: "c:2" }), null);
  assert.equal(reasonOf({ ...c, freqRound: { at: "c:1", n: 1 }, inCombat: false, round: null }), null);
  // 3/round: 2 использовано — можно, 3 — блок; clearFor сохраняет прежний счётчик
  const c3 = { ...c, frequency: { value: 3, max: 3, per: "round" }, freqRound: { at: "c:1", n: 2 } };
  assert.equal(reasonOf(c3), null);
  const m3 = marksFor(c3);
  assert.deepEqual(m3, { fr_tw1: { at: "c:1", n: 3 } });
  assert.deepEqual(clearFor({ rcLocks: { fr_tw1: { at: "c:1", n: 2 } } }, m3), { fr_tw1: { at: "c:1", n: 2 } });
  assert.equal(reasonOf({ ...c3, freqRound: { at: "c:1", n: 3 } }), "frequency");
  // 1/turn: привязано к turn, не к round
  const ct = { ...c, frequency: { value: 1, max: 1, per: "turn" }, freqRound: { at: "c:1:0", n: 1 } };
  assert.equal(reasonOf(ct), "frequency");
  assert.equal(reasonOf({ ...ct, turn: "c:1:1" }), null);
});

test("handsFreeOf: учитывает удерживаемый щит (кроме баклера) и free-hand; без зажимания на 0; NPC -> undefined", () => {
  const actor = (inv, max = 2) => ({ system: { hands: { max: { value: max }, free: { value: 1, really: 0 } } }, inventory: inv });
  const shield = (handsHeld, extra = {}) => ({ type: "shield", handsHeld, system: { traits: { value: [] }, baseItem: "steel-shield" }, ...extra });
  const sword = (handsHeld = 1, traits = []) => ({ type: "weapon", handsHeld, system: { traits: { value: traits } } });
  assert.equal(handsFreeOf(actor([shield(2), sword(1)])), 0, "Леонард: стальной щит (2) + короткий меч (1)");
  assert.equal(handsFreeOf(actor([shield(1), sword(1)])), 0, "стальной щит (1) + меч (1)");
  assert.equal(handsFreeOf(actor([shield(1)])), 1, "только стальной щит (1)");
  assert.equal(handsFreeOf(actor([shield(1, { isBuckler: true }), sword(1)])), 1, "баклер не занимает руку");
  assert.equal(handsFreeOf(actor([shield(1, { system: { traits: { value: [] }, baseItem: "buckler" } })])), 2, "баклер по baseItem");
  assert.equal(handsFreeOf(actor([sword(1, ["free-hand"]), shield(2), sword(1)])), 0, "free-hand не раздувает руки при перегрузе щитом");
  assert.equal(handsFreeOf(actor([sword(1, ["free-hand"]), sword(1)])), 1, "free-hand не занимает руку");
  assert.equal(handsFreeOf({ system: { hands: { free: { value: 1 } } }, handsReallyFree: 0 }), 0, "фолбэк на handsReallyFree без inventory");
  assert.equal(handsFreeOf({ system: {} }), undefined, "NPC без system.hands");
});

test("sustainTraitsOf + ярость: Sustain активного импульса стихии инстинкта не блокируется, чужой — блокируется", () => {
  const imp = { uuid: "A.1.Item.ss", slug: "stepping-stones", system: { traits: { value: ["earth", "impulse", "manipulate"] } } };
  const fire = { uuid: "A.1.Item.sc", slug: "scorching-column", system: { traits: { value: ["fire", "impulse"] } } };
  const anchor = (src, expired = false) => ({ type: "effect", slug: `sustain-${src.slug}`, isExpired: expired, flags: { "pf2e-automato": { meta: { source: "sustain", origin: src.uuid }, sustain: { src: src.uuid } } } });
  const a = { items: [imp, fire], itemTypes: { effect: [anchor(imp), anchor(fire, true)] } };
  assert.deepEqual(sustainTraitsOf(a), [["earth", "impulse", "manipulate"]]);
  const c = { raging: true, traits: ["concentrate"], slug: "sustain", instinctEls: ["earth"], sustainTraits: sustainTraitsOf(a) };
  assert.equal(reasonOf(c), null);
  assert.equal(reasonOf({ ...c, sustainTraits: [["fire", "impulse"]] }), "rage");
  assert.equal(reasonOf({ ...c, sustainTraits: [] }), "rage");
});

test("freqText: второй раз в день — блок; окно rounds вне боя и NPC «в день» — нет; отметка копит журнал, clearFor возвращает прежний счётчик", () => {
  const fq = { value: 1, unit: "days" }, used = { at: { time: 0, combat: null, round: 0 }, log: ["a"] };
  const c = { traits: [], itemId: "I1", freqText: fq, tracks: true, inCombat: false, now, freqSlot: used };
  assert.equal(reasonOf(c), "freqText");
  assert.equal(reasonOf({ ...c, freqSlot: undefined }), null);
  assert.equal(reasonOf({ ...c, tracks: false }), null);
  assert.equal(reasonOf({ ...c, freqText: { value: 1, unit: "rounds" }, freqSlot: { at: now, log: ["a"] } }), null);   // вне боя
  assert.equal(reasonOf({ ...c, inCombat: true, freqText: { value: 1, unit: "rounds" }, freqSlot: { at: now, log: ["a"] } }), "freqText");
  assert.equal(reasonOf({ ...c, freqText: { ...fq, uses: 2 } }), null);
  const m = marksFor({ ...c, freqSlot: undefined });
  assert.deepEqual(m.fq_I1.at, now);
  assert.equal(m.fq_I1.log.length, 1);
  assert.deepEqual(clearFor({ rcLocks: { fq_I1: used } }, { fq_I1: {} }), { fq_I1: used });
  assert.deepEqual(clearFor({ rcLocks: {} }, { fq_I1: {} }), {});
});

test("fqStale: отдых снимает счётчики, кроме «раз в N дней»", () => {
  const flags = { fq_a: {}, fq_b: {}, hexTurn: "x" };
  assert.deepEqual(fqStale(flags, (id) => id === "b"), ["fq_a"]);
  assert.deepEqual(fqStale(undefined, () => false), []);
});

test("таблица: порядок причин — rage перед overflow; ключи lang существуют для каждой строки", async () => {
  const { readFileSync } = await import("node:fs");
  for (const l of ["ru", "en"]) {
    const t = JSON.parse(readFileSync(new URL(`../lang/${l}/builtin.json`, import.meta.url), "utf8")).PF2E_AUTOMATO.builtin.limit;
    for (const r of LIMITS) if (r.reason !== "clarity") assert.ok(t[r.reason], `${l}: limit.${r.reason}`);
  }
  const names = LIMITS.map((x) => x.reason);
  assert.ok(names.indexOf("rage") < names.indexOf("overflow"));
});
