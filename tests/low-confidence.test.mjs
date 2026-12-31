// Правило low: однозначный basic-урон наносится сам (basic-damage), строка «эффект применяет ведущий», испытание без целей.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const messages = new Map(), modes = {};
globalThis.game = { user: { isActiveGM: true }, users: [], modules: { get: () => null }, settings: { get: (_m, k) => (k.startsWith("mode.") ? modes[k.slice(5)] ?? "auto" : false) }, messages, i18n: { localize: (k) => k, format: (k) => k }, pf2e: { ConditionManager: { conditions: { get: () => ({ slug: "prone" }) } } } };
globalThis.foundry = { utils: {}, data: { regionBehaviors: { RegionBehaviorType: class {} } } };
globalThis.CONST = { REGION_EVENTS: {} };
const bd = await import("../scripts/builtin/basic-damage.mjs");
const { buildViewModel } = await import("../scripts/chat.mjs");
const { initCatalog, derivedSelfOnly } = await import("../scripts/rules.mjs");
const { activationUse } = await import("../scripts/use.mjs");
initCatalog([], JSON.parse(readFileSync(new URL("../rules/labels.json", import.meta.url), "utf8")));

const rule = (extra = {}, targets = "selected") => ({ onUse: { targets, challenge: { statistic: "reflex", basic: true, byDegree: {}, ...extra } } });
const link = "@Damage[4d6[fire]]", check = "@Check[reflex|dc:20|basic]";
const EN = `<p>The target takes ${link} damage (${check} save).</p>`;
const RU = `<p>Цель получает урон ${link} (спасбросок ${check}).</p>`;
/** Предмет на языке мира: русский — описание русское, английский оригинал в babele. */
const item = (en, { type = "action", damage, lang = "en", system = {}, slug } = {}) => ({
  type, ...(slug && { slug }),
  system: { description: { value: lang === "en" ? en : RU }, ...(damage && { damage }), ...system },
  ...(lang === "ru" && { flags: { babele: { originalPayload: { description: en } } } })
});
const clear = (it, r = rule(), rolls = [{}], why) => bd.clearBasic(r, it, rolls, why);
const spell = (en, extra = {}, damage = { a: { kinds: ["damage"], type: "fire" } }) => item(en, { type: "spell", damage, system: { defense: { save: { basic: true } }, ...extra } });

test("clearBasic: положительный признак — одно предложение или данные заклинания, на обоих языках", () => {
  for (const lang of ["en", "ru"]) assert.equal(clear(item(EN, { lang })), true, lang);
  assert.equal(clear(spell("<p>Fire.</p>")), true);
  assert.equal(clear(item(`${EN}<p>@Damage[1d6[persistent,fire]]</p>`)), true);
  assert.equal(clear(item(`<p>Takes ${link}.</p><p>Attempt ${check}.</p>`)), false);   // разные предложения
  assert.equal(clear(item("<p>Fire.</p>", { damage: { a: {} } })), false);   // не заклинание
  assert.equal(clear(undefined), false);
  assert.equal(clear({}), false);
  assert.equal(clear(item(RU)), false);   // перевод без оригинала: оговорки не прочитать
  // единственная ссылка: без типа, untyped, лечение; повтор продолжительного урона
  for (const f of ["4d6", "4d6[untyped]", "4d6[healing]"]) assert.equal(clear(item(EN.replace(link, `@Damage[${f}]`))), false, f);
  assert.equal(clear(item(`${EN}<p>@Damage[1d6[persistent,fire]] @Damage[1d6[persistent,fire]]</p>`)), false);
});

test("clearBasic: каждая оговорка оставляет урон ведущему (на обоих языках)", () => {
  const texts = [
    "You can use a single action.", "Then spend a single action.", "Make a spell attack.", "Make a melee Strike.", "If you hit, more.", "As long as the Strike hits.",
    "It deals 1d6 per level the creature has.", "Plus 10 for creatures who are more than 30 feet away.", "Deal your choice of 1d6 cold.", "Choose one of the squares.", "The first time you Sustain this, it repeats.",
    "It creates one effect chosen by the GM.", "You can exclude any creature.", "Each living creature suffers.", "Creatures currently afflicted by a disease suffer.", "Only plants suffer.",
    "@Check[athletics|dc:22]", "@Check[flat|dc:5]", "Each creature that starts its turn here takes it.", link, "@Damage[2d6[cold]]", "@Damage[2d6]", "@Damage[2d6[untyped]]", "@Damage[2d6[healing]]", "@Check[will|dc:20]"
  ];
  for (const t of texts) for (const lang of ["en", "ru"]) assert.equal(clear(item(`${EN}<p>${t}</p>`, { lang })), false, `${lang}: ${t}`);
  for (const t of ["Each undead creature in the area suffers.", "All other non-fiend creatures suffer.", "Each enemy suffers."]) {
    assert.equal(clear(item(`${EN}<p>${t}</p>`), rule({}, "area")), false, t);
    assert.equal(clear(item(`${EN}<p>${t}</p>`)), true, t);   // не область
  }
  assert.equal(clear(item(EN, { slug: "speak-to-inner-evils" })), false);
  assert.equal(clear(item(EN, { type: "feat" })), false);   // черта — часто несколько способностей разом
  assert.equal(clear(item(EN, { system: { duration: { value: "1 minute" } } }), rule({}, "area")), false);
});

test("clearBasic: данные заклинания, степени, броски, lowWhy", () => {
  assert.equal(clear(spell("<p>x</p>", {}, { a: { kinds: new Set(["damage", "healing"]), type: "vitality" } })), false);
  assert.equal(clear(spell("<p>x</p>", {}, { a: { type: "untyped" } })), false);
  assert.equal(clear(spell(EN)), false);   // кнопка заклинания и ссылка в тексте
  assert.equal(clear(item(EN), rule({ basic: false, damageByDegree: { failure: 1 } })), false);
  assert.equal(clear(item(EN), rule(), [{}, {}]), false);
  assert.equal(clear(item(EN), rule(), [{}], ["second-save"]), false);
  assert.equal(clear(item(EN), rule(), [{}], ["affliction"]), false);
  assert.equal(clear(item(EN), rule(), [{}], ["duration", "sequence"]), true);
});

const set = (o, u) => { for (const [path, v] of Object.entries(u)) { const k = path.split("."), last = k.pop(); k.reduce((x, p) => (x[p] ??= {}), o)[last] = v; } };
const doc = (d) => ({ ...d, async update(u) { set(this, u); } });
const flagsOf = (m) => m.flags["pf2e-automato"];
function pair({ confidence = "low", flags, area } = {}) {
  const card = doc({ id: "c", timestamp: 1, flags: { "pf2e-automato": { use: { actor: "A", item: { uuid: "I" }, confidence, rule: rule(), targets: [{ key: "t", uuid: "T" }], state: { ...(area && { area: { regionUuid: area } }), challenge: { results: { t: { degree: 3 } } } } } } } });
  const dmg = doc({ id: "d", timestamp: 2, item: item(EN), rolls: [{ kinds: new Set(["damage"]), formula: "4d6 fire" }],
    flags: { pf2e: { context: { type: "damage-roll" }, origin: { actor: "A", uuid: "I" } }, ...(flags && { "pf2e-automato": { basicDamage: { card: "c", done: {}, table: [2, 1, 0.5, 0], ...flags } } }) } });
  messages.clear(); messages.set("c", card).set("d", dmg); messages.contents = [card, dmg];
  globalThis.fromUuidSync = () => ({ id: "t", name: "T", flags: {}, actor: {} });   // ×0: запись в done без applyDamage
  return { card, dmg, done: () => !!flagsOf(dmg)?.basicDamage.done.t };
}

test("run: сам наносит high и low с clear; режим button/off — нет", async () => {
  for (const [confidence, flags, mode, want] of [["low", { clear: true }, "auto", true], ["low", {}, "auto", false], ["high", {}, "auto", true], ["high", {}, "button", false], ["low", { clear: true }, "off", false]]) {
    const p = pair({ confidence, flags }); modes.damage = mode;
    await bd.settle("d");
    assert.equal(p.done(), want, `${confidence} ${mode} ${flags.clear}`);
  }
  delete modes.damage;
});

test("область поставили заново: старый бросок сам не наносится, по кнопке — да", async () => {
  const p = pair({ confidence: "high", flags: { region: "R1" }, area: "R2" });
  await bd.settle("d"); assert.equal(p.done(), false);
  await bd.settle("d", { manual: true }); assert.equal(p.done(), true);
  const late = pair({ confidence: "high", flags: { region: null }, area: "R1" });   // область поставили после броска — запоминается
  await bd.settle("d");
  assert.equal(flagsOf(late.dmg).basicDamage.region, "R1");
  assert.equal(late.done(), true);
});

test("связь: clear, регион и режим в onMessage", async () => {
  const p = pair({ area: "R1" });
  await bd.onMessage(p.dmg);
  assert.equal(flagsOf(p.dmg).basicDamage.clear, true);
  assert.equal(flagsOf(p.dmg).basicDamage.region, "R1");
  assert.equal(p.done(), true);
  modes.damage = "button";
  const b = pair({ confidence: "high" });
  await bd.onMessage(b.dmg);
  assert.equal(b.done(), false);
  const r = pair({ area: "R1" });
  game.dice3d = { waitFor3DAnimationByMessageID: async () => { flagsOf(r.card).use.state.area.regionUuid = "R2"; } };   // область переставили, пока катились кости
  delete modes.damage;
  await bd.onMessage(r.dmg);
  delete game.dice3d;
  assert.equal(r.done(), false);
  delete modes.damage;
});

test("связь: lowWhy разбора доходит до clearBasic", async () => {
  const p = pair();
  p.dmg.item = item(`<p>Takes ${link} damage (${check} save), then must attempt another Reflex save with the following effects.</p><hr /><p><strong>Failure</strong> @UUID[Compendium.pf2e.conditionitems.Item.j91X7x0XSomq8d60]{Prone}</p>`);
  assert.equal(clear(p.dmg.item), true);   // сам текст чист — отсеивает только lowWhy
  await bd.onMessage(p.dmg);
  assert.equal(flagsOf(p.dmg).basicDamage.clear, undefined);
});

test("карточка урона: игроку «нанесёт ведущий», пока урон его ждёт", async () => {
  const shown = async (flags) => {
    const p = pair({ flags }), added = [];
    const root = { classList: { toggle: (c, on) => assert.deepEqual([c, on], ["paf-tb-dmg", true]) }, addEventListener() {}, querySelectorAll: () => [], querySelector: () => ({ append: (el) => added.push(el.innerHTML) }) };
    globalThis.HTMLElement = class {}; globalThis.MutationObserver = class { observe() {} disconnect() {} };
    globalThis.document = { createElement: () => ({}) };
    foundry.utils.escapeHTML = (s) => s;
    await bd.bind(p.dmg, [root]);
    delete globalThis.document;
    return added.join("");
  };
  assert.match(await shown({}), /waitsGm/);
  assert.equal(await shown({ clear: true }), "");
  assert.equal(await shown({ done: { t: { mult: 1 } } }), "");
});

const gm = { id: "gm", isGM: true }, pl = { id: "pl", isGM: false };
const env = ({ modes: m = {}, ...extra } = {}) => ({ t: (k) => k, mode: (k) => m[k] ?? "auto", statLabel: (s) => s, tokenName: (k) => k, isOwner: () => false, isActorOwner: () => false, isPc: () => false, conditionLabel: (s) => s, uuidName: () => null, skipped: () => false, immune: () => false, groups: () => [], now: 0, resumeMinutes: 1, checkDc: () => null, ...extra });
const hidden = { metagame: { dcs: true, results: false } };
const frightened = { to: "target", condition: { slug: "frightened", value: 1 } }, onSelf = { to: "self", condition: { slug: "quickened" } };
const msg = ({ confidence = "low", byDegree = {}, apply = [], targets = [{ key: "t", name: "T" }], state = {}, use = {}, immunity } = {}) => ({
  id: "m", author: { id: "pl" }, flags: { "pf2e-automato": { use: { kind: "use", confidence, targets, state, needsTarget: true, rule: { onUse: { targets: "selected", apply, challenge: { statistic: "will", basic: true, byDegree, ...(immunity && { immunity }) } } }, ...use } } }
});
const line = (m, user = pl, e = env()) => buildViewModel(m, user, e)?.gmApplies ?? null;
const results = (degree, more = {}) => ({ challenge: { results: { t: { degree } }, ...more } });

test("строка ведущего: шаги по степеням", () => {
  const byDegree = { failure: [frightened] }, applied = { applied: { t: { degree: 1 } } };
  assert.equal(line(msg({ byDegree })), "chat.gmApplies");
  assert.equal(line(msg({ byDegree }), gm), null);   // у ведущего кнопки
  assert.equal(line(msg({ byDegree, state: results(1) })), "chat.gmApplies");
  assert.equal(line(msg({ byDegree, state: results(2) })), null);   // на этой степени нечего
  assert.equal(line(msg({ byDegree, state: results(1, applied) })), null);
  assert.equal(line(msg({ byDegree, state: results(2) }), pl, env(hidden)), "chat.gmApplies");
  assert.equal(line(msg({ byDegree, state: results(1, applied) }), pl, env(hidden)), "chat.gmApplies");   // исчезновение выдало бы итог
  assert.equal(line(msg({ byDegree, immunity: { slug: "x" } }), pl, env({ immune: () => true })), null);
  assert.equal(line(msg({ byDegree }), pl, env({ modes: { apply: "off" } })), null);
  assert.equal(line(msg({ byDegree, state: { counter: { reverted: true } } })), null);
  assert.equal(line(msg({ byDegree, confidence: "high" })), null);
  assert.equal(line(msg({ byDegree, targets: [] })), null);
  assert.equal(line(msg({})), null);
  assert.equal(line(msg({ byDegree: { failure: [{ to: "target", damage: { formula: "1d6", damageType: "fire" } }] } })), null);
  assert.equal(line(msg({ byDegree: { failure: [onSelf] } })), null);
});

test("строка ведущего: возможные последствия — при любой уверенности", () => {
  const use = { src: "markup", hints: { possible: ["failure:prone"], excluded: [] } };
  assert.equal(line(msg({ confidence: "high", use })), "chat.gmApplies");
  const bare = msg({ confidence: "high", use: { ...use, rule: { onUse: { targets: "selected" } } } });
  assert.equal(buildViewModel(bare, pl, env()).empty, false);
  assert.equal(line(msg({ use: { ...use, src: "catalog" } })), null);
  assert.equal(buildViewModel(bare, gm, env()).empty, false);   // ведущему видна подсказка «возможно»
  assert.equal(line(msg({ use, state: { counter: { reverted: true } } })), null);   // сорвано контрзаклинанием
});

const derived = (pending, applied = []) => ({ derived: { pending, applied } });

test("распознанные шаги: кнопка автору — только для шагов на себя, иначе строка", () => {
  const vm = (apply, state, user = pl) => buildViewModel(msg({ apply, state }), user, env());
  assert.equal(vm([frightened], derived(["u0"])).derived[0].canApply, false);
  assert.equal(vm([frightened], derived(["u0"]), gm).derived[0].canApply, true);
  assert.equal(vm([frightened], derived(["u0"])).gmApplies, "chat.gmApplies");
  assert.equal(vm([onSelf], derived(["u0"])).derived[0].canApply, true);
  assert.equal(vm([onSelf], derived(["u0"])).gmApplies, undefined);
  assert.equal(vm([onSelf, frightened], derived(["u0", "u1"])).derived[0].canApply, false);
  assert.equal(vm([onSelf, frightened], derived(["u0", "u1"], ["u1"])).derived[0].canApply, true);
  assert.equal(vm([], derived(["zone"])).gmApplies, "chat.gmApplies");
  assert.equal(vm([frightened], derived(["u0"], ["u0"])).gmApplies, undefined);
  assert.equal(vm([{ to: "target", damage: { formula: "1d6", damageType: "fire" } }], derived(["u0"])).gmApplies, undefined);
  assert.equal(derivedSelfOnly({ rule: { onUse: {} }, state: derived(["zone"]) }), false);
});

test("строка ведущего есть в шаблоне", () => {
  assert.match(readFileSync(new URL("../templates/chat-block.hbs", import.meta.url), "utf8"), /\{\{#if vm\.gmApplies\}\}<p class="paf-note">\{\{vm\.gmApplies\}\}<\/p>\{\{\/if\}\}/);
});

test("испытание без целей: «выберите цель» — только когда цель нужна", () => {
  const note = (m) => buildViewModel(m, pl, env()).challenge.note;
  assert.equal(note(msg({ targets: [] })), "chat.aimNone");
  assert.equal(note(msg({ targets: [], use: { needsTarget: undefined } })), null);
  assert.equal(note(msg({ targets: [], state: { awaitingActions: true } })), null);
  assert.equal(note(msg()), null);
  assert.equal(note(msg({ targets: [{ key: "t", far: { d: 60, r: 30 } }] })), null);
});

test("снимок: признак needsTarget", () => {
  const spellItem = { uuid: "I", name: "S", type: "spell", system: { target: { value: "1 creature" }, traits: { value: [] } } };
  const snap = (onUse) => activationUse({ item: spellItem, resolved: { confidence: "low" }, onUse, targets: [], activation: {} }).flags["pf2e-automato"].use;
  assert.equal(snap(rule().onUse).needsTarget, true);
  assert.equal(snap(rule({}, "area").onUse).needsTarget, undefined);
});
