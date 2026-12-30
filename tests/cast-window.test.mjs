// Окно числа действий (builtin/variable-cast.mjs): все 43 заклинания с переменным временем. Данные — срез паков pf2e (cast-window.data.json).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SPELLS = JSON.parse(readFileSync(new URL("./cast-window.data.json", import.meta.url), "utf8"));
const settings = {};
let msgs, uuids, warns, dialogs, gmCalls, splits, rolled;
const hooks = {};
const setDeep = (o, path, v) => { const ks = path.split("."), last = ks.pop(); ks.reduce((a, k) => (a[k] ??= {}), o)[last] = v; };
globalThis.game = {
  user: { id: "u", isGM: false, isActiveGM: false, targets: new Set() }, users: [], combats: [],
  settings: { get: (_m, k) => settings[k] },
  i18n: { localize: (k) => k, format: (k) => k },
  messages: { get: (id) => msgs.get(id), get contents() { return [...msgs.values()]; } },
  scenes: { get: () => null }, actors: { get: () => null }, modules: { get: () => null },
  keyboard: { isModifierActive: () => false }
};
globalThis.ui = { notifications: { warn: (t) => warns.push(t), info() {} }, chat: { updateMessage() {} } };
globalThis.fromUuid = async (u) => uuids.get(u) ?? null;
globalThis.fromUuidSync = (u) => uuids.get(u) ?? null;
globalThis.foundry = {
  data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) },
  utils: { deepClone: (o) => structuredClone(o), setProperty: setDeep, getProperty: (o, p) => p.split(".").reduce((x, k) => x?.[k], o) },
  applications: { api: { DialogV2: class {
    constructor(o) { this.o = o; this.closed = false; dialogs.push(this); }
    static async wait() { return splits.shift() ?? null; }   // окно распределения снарядов
    async render() {}
    close() { this.closed = true; }
    press(i) { return this.o.buttons[i].callback(); }
  } } }
};
globalThis.document = { createElement: () => { const btn = { listeners: [], addEventListener(_e, f) { this.listeners.push(f); } }; return { btn, querySelector: () => btn, dataset: {}, style: {}, after() {} }; }, activeElement: null, body: null };

const { MOD, setSocket } = await import("../scripts/util.mjs");
const v = await import("../scripts/builtin/variable-cast.mjs");
await import("../scripts/use.mjs");   // до Hooks: иначе импорт подписал бы все встроенные автоматизации
globalThis.Hooks = { on: (n, f) => (hooks[n] ??= []).push(f), once() {}, off() {} };

const CAST = "origin:action:slug:cast-a-spell";
beforeEach(() => {
  Object.assign(settings, { "mode.actions": "auto" });
  msgs = new Map(); uuids = new Map(); warns = []; dialogs = []; gmCalls = []; splits = []; rolled = []; setSocket(null);
  game.users = [];
  game.user = { id: "u", isGM: false, isActiveGM: false, targets: new Set() };
});

function mkSpell(d) {
  const system = { time: { value: d.time }, area: d.area, target: { value: d.target },
    ...(d.range !== undefined && { range: { value: d.range }, damage: d.damage, heightening: d.heightening, level: { value: d.rank } }) };
  const spell = { uuid: `Item.${d.slug}`, slug: d.slug, name: d.name, system, _source: { system: { ...system, overlays: d.overlays ?? undefined } } };
  uuids.set(spell.uuid, spell);
  return spell;
}
const bySlug = (slug) => mkSpell(SPELLS.find((s) => s.slug === slug));

let nextId = 0;
function mkMsg(spell, { author = true, flags = {}, owner = true } = {}) {
  const id = `M${++nextId}`;
  const m = {
    id, isAuthor: author, author: "player", speaker: { actor: "A" }, whisper: [], blind: false, actor: { isOwner: owner }, updates: [],
    content: '<div class="chat-card" data-cast-rank="3"></div>',
    flags: { pf2e: { origin: { type: "spell", uuid: spell.uuid, rollOptions: [CAST], variant: null } }, [MOD]: { castTargets: [], ...flags } },
    async update(d) { m.updates.push(d); for (const [k, val] of Object.entries(d)) { if (k === "flags") merge(m.flags, val); else setDeep(m, k, val); } },
    // как pf2e: loadVariant -> toMessage(create:false) даёт целое сообщение текущего пользователя (чужие author, speaker, whisper, blind)
    item: {
      loadVariant: ({ overlayIds: [ov], castRank }) => ({
        async toMessage(_e, { actualCast, data, create }) {
          assert.deepEqual([actualCast, data.castRank, castRank, create], [true, 3, 3, false]);
          return { toObject: () => ({ author: "gm-user", speaker: { actor: "other" }, whisper: ["x"], blind: true, content: `variant ${ov}`,
            flags: { pf2e: { origin: { type: "spell", uuid: spell.uuid, variant: { overlays: [ov] }, rollOptions: [CAST] } } } }) };
        }
      })
    }
  };
  msgs.set(id, m);
  return m;
}
const merge = (a, b) => { for (const [k, v] of Object.entries(b)) { if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object") merge(a[k], v); else a[k] = v; } };

/** Карточка pf2e: кнопки вариантов (если есть) или шагов. */
function mkHtml(spell) {
  const overlays = Object.keys(spell._source.system.overlays ?? {});
  const buttons = (overlays.length ? overlays.map((id) => ({ action: "spell-variant", ids: id })) : ["spell-save", "spell-damage", "spell-template", "spell-attack"].map((action) => ({ action })))
    .map((b) => ({ ...b, hidden: false }));
  const added = [];
  return {
    buttons, added,
    querySelector: () => ({ prepend: (x) => added.push(x) }),
    querySelectorAll: (sel) => buttons.filter((b) => sel.split(", ").some((s) => {
      const m = /data-action(\^?)='([^']+)'\](\[data-overlay-ids\])?/.exec(s);
      return m && (m[1] ? b.action.startsWith(m[2]) : b.action === m[2]) && (!m[3] || b.ids);
    }))
  };
}
const target = (id) => ({ document: { id, uuid: `Scene.s.Token.${id}`, name: id, actor: { uuid: `Actor.${id}` } } });
const card = (spell, m) => { const h = mkHtml(spell); v.bind(m, h); return h; };
const tick = () => new Promise((r) => setImmediate(r));

test("все 43: режим включён — одна кнопка и одно окно, родные пути скрыты; выключен — родные кнопки, окна нет", async () => {
  assert.equal(SPELLS.length, 43);
  for (const d of SPELLS) {
    const spell = mkSpell(d), m = mkMsg(spell), choices = v.actionChoices(d.time);
    const rows = v.actionRows(spell, choices);
    assert.deepEqual([...new Set(rows.map((r) => r.actions))], choices, d.slug);
    let h = card(spell, m);
    assert.equal(h.added.length, 1, d.slug);
    const native = h.buttons.filter((b) => !b.hidden);
    // стихии Elemental Breath — не число действий, остаются
    assert.equal(native.length, d.slug === "elemental-breath" ? 6 : 0, d.slug);
    const before = dialogs.length;
    await v.onMessage(m);
    assert.equal(dialogs.length, before + 1, d.slug);
    assert.equal(dialogs.at(-1).o.buttons.length, rows.length, d.slug);
    v.closeWindow(m.id);
    settings["mode.actions"] = "off";
    h = card(spell, m);
    assert.equal(h.added.length, 0, d.slug);
    assert.ok(h.buttons.every((b) => !b.hidden), d.slug);
    await v.onMessage(m);
    assert.equal(dialogs.length, before + 1, d.slug);
    settings["mode.actions"] = "auto";
  }
});

test("строки: варианты pf2e — по вариантам, Blazing Bolt «2 or 3» — две строки; цель нужна варианту без области", () => {
  const rows = (slug) => { const s = bySlug(slug); return v.actionRows(s, v.actionChoices(s.system.time.value)); };
  const vs = (k) => `PF2E_AUTOMATO.builtin.cast.vs${k}`;
  assert.deepEqual(rows("heal").map((r) => [r.actions, r.note, r.needsTarget]), [[1, "", true], [2, vs("Living"), true], [2, vs("Undead"), true], [3, "", false]]);
  const bolt = rows("blazing-bolt");
  assert.deepEqual(bolt.map((r) => r.actions), [1, 2, 3]);
  assert.equal(bolt[1].overlayId, bolt[2].overlayId);
  assert.ok(rows("force-barrage").every((r) => r.needsTarget));
  for (const slug of ["untamed-shift", "heroic-feat", "magic-stone", "elemental-breath"]) assert.ok(rows(slug).every((r) => !r.needsTarget), slug);
  // п.7: цель нужна и внутри области, если цели считают; на себя и «все в эманации» — нет
  assert.deepEqual(rows("rebuke-death").map((r) => r.needsTarget), [true, true, true]);
  assert.deepEqual(rows("ibexs-harvest").map((r) => r.needsTarget), [true, true, false]);
  assert.deepEqual(rows("the-four-hunters").map((r) => r.needsTarget), [false, true, true]);
  assert.deepEqual(rows("kinetic-ram").map((r) => [r.needsTarget, r.area]), [[true, false], [true, false], [false, true]]);
  assert.ok(rows("concordant-choir")[0].needsTarget);   // «varies»
});

test("закрытие крестиком: ничего не выбрано, awaitingActions стоит; после F5 кнопка на карточке открывает окно", async () => {
  const spell = bySlug("mutilate"), m = mkMsg(spell, { flags: { use: { rule: { onUse: {} }, state: { awaitingActions: true } } } });
  await v.onMessage(m);
  dialogs[0].close();
  assert.deepEqual(m.updates, []);
  assert.equal(m.flags[MOD].use.state.awaitingActions, true);
  const h = card(spell, m);   // F5: окна нет, есть кнопка
  assert.equal(dialogs.length, 1);
  h.added[0].btn.listeners[0]();
  assert.equal(dialogs.length, 2);
  v.closeWindow(m.id);
});

test("кнопка карточки: автору, владельцу актёра и ГМу, чужому — нет", () => {
  const spell = bySlug("mutilate");
  assert.equal(card(spell, mkMsg(spell, { author: false, owner: true })).added.length, 1);
  assert.equal(card(spell, mkMsg(spell, { author: false, owner: false })).added.length, 0);
  game.user.isGM = true;
  assert.equal(card(spell, mkMsg(spell, { author: false, owner: false })).added.length, 1);
});

test("нет цели — предупреждение, окно открыто; цель выбрана при открытом окне — один update со всем", async () => {
  const spell = bySlug("mutilate"), m = mkMsg(spell, { flags: { use: { rule: { onUse: { targets: "selected" } }, state: { awaitingActions: true } } } });
  await v.onMessage(m);
  assert.equal(dialogs[0].o.modal, false);
  assert.equal(dialogs[0].o.form.closeOnSubmit, false);   // иначе DialogV2 закрыл бы окно и без цели
  await dialogs[0].press(0);
  assert.deepEqual(m.updates, []);
  assert.equal(dialogs[0].closed, false);
  assert.deepEqual(warns, ["PF2E_AUTOMATO.builtin.cast.needTarget"]);
  game.user.targets = new Set([target("orc")]);
  await dialogs[0].press(1);
  assert.equal(m.updates.length, 1);
  assert.equal(dialogs[0].closed, true);
  assert.deepEqual(m.flags[MOD].castTargets, ["Scene.s.Token.orc"]);
  assert.deepEqual(m.flags[MOD].use.targets.map((t) => t.uuid), ["Scene.s.Token.orc"]);
  assert.equal(m.flags[MOD].cast.actions, 3);
  assert.equal(m.flags[MOD].use.state.awaitingActions, false);
  assert.ok(m.flags.pf2e.origin.rollOptions.includes("origin:item:cast:actions:3"));
});

test("двойное подтверждение (и из двух окон) — одна запись", async () => {
  const spell = bySlug("untamed-shift"), m = mkMsg(spell);
  const res = await Promise.all([v.commit(m, { actions: 1, overlayId: null, targets: [] }), v.commit(m, { actions: 2, overlayId: null, targets: [] })]);
  assert.deepEqual(res, [true, false]);
  assert.equal(m.updates.length, 1);
});

test("выбор записан в другой вкладке — окно закрывается; посторонний update не закрывает", async () => {
  const spell = bySlug("untamed-shift"), m = mkMsg(spell);
  await v.onMessage(m);
  v.onUpdate(m);
  assert.equal(dialogs[0].closed, false);
  m.flags[MOD].cast = { actions: 1 };
  v.onUpdate(m);
  assert.equal(dialogs[0].closed, true);
});

test("контрзаклинание: окно закрывается, кнопки нет, выбор не идёт", async () => {
  const spell = bySlug("untamed-shift"), m = mkMsg(spell);
  await v.onMessage(m);
  m.flags[MOD].gate = { hold: false, cancelled: true, counter: true };
  v.onUpdate(m);
  assert.equal(dialogs[0].closed, true);
  assert.equal(card(spell, m).added.length, 0);
  v.openWindow(m);
  assert.equal(dialogs.length, 1);
  assert.equal(await v.commit(m, { actions: 1, overlayId: null, targets: [] }), false);
  assert.deepEqual(m.updates, []);
  m.flags[MOD].gate = { hold: false, replayed: true };
  await v.released(m, { flags: { [MOD]: { gate: { replayed: true } } } });   // выпущено — окно у автора снова
  assert.equal(dialogs.length, 2);
  v.closeWindow(m.id);
});

test("вариант pf2e без DOM: один update, автор, speaker, whisper и blind не трогаются; Blazing Bolt — 3 действия", async () => {
  for (const [slug, row, actions, rule, to] of [["heal", 3, 3, "area", "area"], ["heal", 0, 1, "area", "selected"], ["blazing-bolt", 2, 3, "selected", "selected"], ["kinetic-ram", 2, 3, "selected", "area"]]) {
    const spell = bySlug(slug), m = mkMsg(spell, { flags: { use: { rule: { onUse: { targets: rule } }, state: { awaitingActions: true } } } });
    game.user.targets = new Set([target("orc")]);
    await v.onMessage(m);
    await dialogs.at(-1).press(row);
    assert.equal(m.updates.length, 1, slug);
    for (const k of ["author", "speaker", "whisper", "blind"]) assert.ok(!(k in m.updates[0]), k);
    assert.equal(m.author, "player", slug);
    assert.match(m.content, /^variant /, slug);
    assert.ok(m.flags.pf2e.origin.variant, slug);
    assert.equal(m.flags[MOD].cast.actions, actions, slug);
    assert.equal(m.flags[MOD].use.state.awaitingActions, false, slug);
    assert.equal(m.flags[MOD].use.rule.onUse.targets, to, slug);
    assert.deepEqual(m.flags.pf2e.origin.rollOptions, [CAST, `origin:item:cast:actions:${actions}`], slug);
  }
});

test("усиленное сотворение (pf2e: variant { overlays: [] }) — вариант не выбран: окно, кнопки pf2e скрыты, карточку не отпускают", async () => {
  const use = await import("../scripts/use.mjs");
  for (const d of SPELLS.filter((s) => v.pf2eVariants({ _source: { system: s } }))) {
    const spell = mkSpell(d), m = mkMsg(spell, { flags: { use: { rule: { onUse: {} }, state: { awaitingActions: true } } } });
    m.flags.pf2e.origin.variant = { overlays: [] };
    const h = card(spell, m);
    assert.equal(h.added.length, 1, d.slug);
    assert.equal(h.buttons.filter((b) => !b.hidden).length, 0, d.slug);
    const before = dialogs.length;
    await v.onMessage(m);
    assert.equal(dialogs.length, before + 1, d.slug);
    await use.onUpdateMessage(m, { flags: { pf2e: { origin: { variant: { overlays: [] } } } } }, {}, game.user.id);
    assert.deepEqual(m.updates, [], d.slug);
    v.closeWindow(m.id);
  }
});

test("«Выбрать другой вариант»: у числа действий скрыт, у стихий остаётся", () => {
  for (const [slug, hidden] of [["heal", true], ["elemental-breath", false]]) {
    const spell = bySlug(slug), m = mkMsg(spell, { flags: { cast: { actions: 2 } } });
    m.flags.pf2e.origin.variant = { overlays: ["x"] };
    const h = mkHtml(spell);
    h.buttons.push({ action: "spell-variant", original: true, hidden: false });
    v.bind(m, h);
    assert.equal(h.buttons.at(-1).hidden, hidden, slug);
  }
});

function barrage() {
  const spell = bySlug("force-barrage");
  Object.assign(spell, { rank: 1, baseRank: 1 });
  spell.system.damage = {};
  spell.rollDamage = async () => { rolled.push(1); };
  for (const id of ["a", "b"]) uuids.set(`Scene.s.Token.${id}`, target(id).document);
  game.user.targets = new Set([target("a"), target("b")]);
  return spell;
}

test("снаряды: распределение до записи; закрыл — ничего не записано; записано всё сразу", async () => {
  const m = mkMsg(barrage());
  await v.onMessage(m);
  await dialogs[0].press(2);   // распределение закрыто
  assert.deepEqual(m.updates, []);
  assert.equal(rolled.length, 0);
  splits = [{ action: "ok", form: { t0: "3", t1: "0" } }];
  await dialogs[0].press(2);
  assert.equal(m.updates.length, 1);
  assert.deepEqual(m.flags[MOD].cast, { actions: 3, counts: [{ uuid: "Scene.s.Token.a", n: 3 }] });
  assert.equal(rolled.length, 1);
});

test("есть ведущий: пишет он, окно распределения и бросок — у выбравшего; чужая запись не бросает снаряды", async () => {
  for (const [won, rolls] of [[false, 0], [true, 2]]) {
    const m = mkMsg(barrage());
    game.users.activeGM = { id: "gm" };
    setSocket({ executeAsUser: async (...a) => { gmCalls.push(a); return { ok: true, result: won }; } });
    splits = [{ action: "ok", form: { t0: "2", t1: "1" } }];
    rolled = [];
    await v.onMessage(m);
    await dialogs.at(-1).press(2);
    assert.deepEqual(m.updates, []);
    assert.equal(gmCalls.at(-1)[3].counts.length, 2);
    assert.equal(rolled.length, rolls);
  }
});

test("удержано после записи: выпуск бросает по записанному распределению, без нового окна", async () => {
  const m = mkMsg(barrage(), { flags: { cast: { actions: 3, counts: [{ uuid: "Scene.s.Token.a", n: 2 }, { uuid: "Scene.s.Token.b", n: 1 }], missilesHeld: true } } });
  await v.released(m, { flags: { [MOD]: { gate: { replayed: true } } } });
  assert.equal(rolled.length, 2);
});

test("Ibex's Harvest: свой вопрос — только если число неизвестно (макросы выключены), эффекты по числу", async () => {
  const { testPredicate } = await import("../scripts/predicate.mjs");
  const cat = JSON.parse(readFileSync(new URL("../rules/catalog.model.json", import.meta.url), "utf8"));
  const apply = cat.bySource["Compendium.pf2e.spells-srd.Item.P7AToTm0ulueRk63"].onUse.apply;
  assert.deepEqual(apply.filter((a) => testPredicate(a.when, new Set())).map((a) => !!a.choose), [true]);
  for (const n of [1, 2, 3]) for (const known of [`origin:item:cast:actions:${n}`, `choice:a${n}`]) {
    const passed = apply.filter((a) => testPredicate(a.when, new Set([known])));
    assert.equal(passed.some((a) => a.choose), known.startsWith("choice:"));
    assert.deepEqual(passed.filter((a) => a.effect).map((a) => a.choice), [n]);
    assert.equal(passed.some((a) => a.note), n === 3);
  }
});

test("до выбора числа: спасбросок и «Эффект применяет ведущий» в блоке модуля недоступны", async () => {
  const chat = await import("../scripts/chat.mjs"), saves = await import("../scripts/saves.mjs");
  const rule = { onUse: { targets: "selected", challenge: { statistic: "will", byDegree: { failure: [{ to: "target", condition: { slug: "clumsy" } }] } }, apply: [{ to: "target", condition: { slug: "clumsy" } }] } };
  const env = new Proxy({ t: (k) => k, mode: () => "button", now: 0, resumeMinutes: 5, metagame: { dcs: true, results: true }, toolbelt: false, isPc: () => true, isOwner: () => true, isActorOwner: () => true, groups: () => [], immune: () => false, skipped: () => false, statLabel: String, tokenName: () => "T", itemBasic: () => false }, { get: (o, k) => (k in o ? o[k] : () => null) });
  const view = (awaitingActions, isGM, confidence = "high") => chat.buildViewModel({ id: "m", author: { id: "u" }, flags: { [MOD]: { use: { kind: "use", confidence, rule, dc: 20, targets: [{ key: "k", uuid: "u", name: "PC" }], item: { name: "x" }, state: { awaitingActions } } } } }, { id: "u", isGM }, env);
  assert.equal(view(false, false).challenge.rows[0].canRoll, true);
  assert.equal(view(true, false).challenge.rows[0].canRoll, false);
  assert.ok(view(false, false, "low").gmApplies);
  assert.ok(!view(true, false, "low").gmApplies);
  assert.equal(view(true, true).useApply.canApply, false);
  // область ещё не размещена, а runUse уже поставил done: карточка ждёт область, а не «Все цели обработаны»
  const areaVm = chat.buildViewModel({ id: "a", author: { id: "u" }, flags: { [MOD]: { use: { kind: "use", confidence: "high", rule: { onUse: { ...rule.onUse, targets: "area" } }, dc: 20, targets: [], item: { name: "x" }, state: { done: true } } } } }, { id: "u", isGM: true }, env);
  assert.equal(areaVm.awaitingRegion, "chat.awaitingRegion");
  // одни заметки («спасбросок — когда…»): применять нечего, кнопки нет
  const noteVm = chat.buildViewModel({ id: "n", author: { id: "u" }, flags: { [MOD]: { use: { kind: "use", confidence: "high", rule: { onUse: { targets: "self", apply: [{ to: "self", note: "позже" }] } }, targets: [], item: { name: "x" }, state: { done: true } } } } }, { id: "u", isGM: true }, env);
  assert.deepEqual([noteVm.useApply.plan, noteVm.useApply.canApply], [["позже"], false]);
  assert.equal(areaVm.challenge?.summary ?? null, null);
  game.user.isActiveGM = true;
  settings["mode.challenge"] = "auto";
  assert.deepEqual(await saves.runChallenge({ id: "m", flags: { [MOD]: { use: { rule, state: { awaitingActions: true } } } } }), []);
  assert.deepEqual(warns, []);
});

test("до выбора числа: ссылки @Damage и @Template в описании погашены у всех", async () => {
  const button = await import("../scripts/damage-button.mjs");
  button.init();
  const spell = bySlug("ibexs-harvest"), m = mkMsg(spell, { author: false, owner: false });
  const link = () => ({ dataset: { damageRoll: "", formula: "2d8[mental]" }, gone: false, innerHTML: "2d8", replaceWith() { this.gone = true; } });
  const links = [link(), link()];
  const html = { querySelector: () => null, querySelectorAll: (sel) => (sel.includes("data-damage-roll") && sel.includes("data-effect-area") ? links : []) };
  for (const f of hooks.renderChatMessageHTML) f(m, html);
  assert.ok(links.every((a) => a.gone));
});

test("активация «на себя»: без живых целей берётся снимок; снимок целей каста учитывает подмену", async () => {
  const spell = bySlug("mutilate"), self = { key: "me", uuid: "Scene.s.Token.me" };
  const m = mkMsg(spell, { flags: { activation: { item: "i" }, use: { rule: { onUse: {} }, targets: [self], state: { awaitingActions: true } } } });
  await v.onMessage(m);
  await dialogs[0].press(0);
  assert.deepEqual(m.flags[MOD].castTargets, [self.uuid]);
  const { useTargetOverride } = await import("../scripts/util.mjs");
  useTargetOverride.set("Actor.me", [{ uuid: self.uuid }]);
  let patch;
  const cast = mkMsg(spell);
  v.snapTargets({ ...cast, item: { actor: { uuid: "Actor.me" } }, updateSource: (p) => { patch = p; } });
  useTargetOverride.clear();
  assert.deepEqual(patch[`flags.${MOD}.castTargets`], [self.uuid]);
});

test("карточка показывает только шаги выбранного числа действий, без служебных условий", async () => {
  const { planByActions } = await import("../scripts/chat.mjs");
  const cat = JSON.parse(readFileSync(new URL("../rules/catalog.model.json", import.meta.url), "utf8"));
  const apply = cat.bySource["Compendium.pf2e.spells-srd.Item.P7AToTm0ulueRk63"].onUse.apply;
  assert.deepEqual(planByActions(apply, 2).map((a) => [a.choice, a.when]), [[2, undefined]]);
  assert.deepEqual(planByActions(apply, undefined, true), []);
  assert.deepEqual(planByActions(apply).map((a) => !!a.choose), [true]);
  const other = { to: "target", when: ["target:trait:undead"] };
  assert.deepEqual(planByActions([other], 2), [other]);
});

test("активация «на себя» при выделенном враге: цель — сам владелец, с правилом и без", async () => {
  const self = { key: "me", uuid: "Scene.s.Token.me" };
  const foe = { id: "foe", uuid: "Scene.s.Token.foe", name: "Foe", document: { uuid: "Scene.s.Token.foe" }, actor: { uuid: "Actor.foe", name: "Foe" } };
  for (const flags of [{ use: { rule: { onUse: {} }, targets: [self], state: { awaitingActions: true } } }, { castTargets: [self.uuid] }]) {
    game.user.targets = new Set([foe]); dialogs = [];
    const m = mkMsg(bySlug("mutilate"), { flags: { activation: { item: "i", self: true }, ...flags } });
    await v.onMessage(m);
    await dialogs[0].press(0);
    assert.deepEqual(m.flags[MOD].castTargets, [self.uuid]);
  }
});

test("выбор числа действий выключили до выбора — ведущий снимает awaitingActions", async () => {
  game.user.isActiveGM = true;
  const m = mkMsg(bySlug("mutilate"), { flags: { use: { state: { awaitingActions: true } } } });
  await v.onActionsMode("auto");
  assert.equal(m.flags[MOD].use.state.awaitingActions, true);
  await v.onActionsMode("off");
  assert.equal(m.flags[MOD].use.state.awaitingActions, false);
});

test("стихия Elemental Breath не считается числом действий, а после выбора число не теряется", async () => {
  const spell = bySlug("elemental-breath"), m = mkMsg(spell, { flags: { use: { rule: { onUse: {} }, state: { awaitingActions: true } } } });
  m.flags.pf2e.origin.variant = { overlays: ["fire"] };
  assert.ok(v.pendingActions(m));
  const use = await import("../scripts/use.mjs");
  await use.onUpdateMessage(m, { flags: { pf2e: { origin: { variant: {} } } } }, {}, game.user.id);
  assert.deepEqual(m.updates, []);
  m.flags[MOD].cast = { actions: 2 };
  const changes = { flags: { pf2e: { origin: { variant: {}, rollOptions: [CAST] } } } };
  v.onPreUpdate(m, changes);
  assert.deepEqual(changes.flags.pf2e.origin.rollOptions, [CAST, "origin:item:cast:actions:2"]);
});

test("владелец актёра, не автор: выбор идёт через ГМа", async () => {
  game.users.activeGM = { id: "gm" };
  setSocket({ executeAsUser: async (...a) => { gmCalls.push(a); return { ok: true, result: true }; } });
  const m = mkMsg(bySlug("untamed-shift"), { author: false });
  await v.commit(m, { actions: 1, overlayId: null, targets: [] });
  await tick();
  assert.equal(gmCalls[0]?.[0], "chooseActions");
  assert.deepEqual(m.updates, []);
});

test("запрет без цели (needsTarget) переменным заклинаниям не мешает: цель проверяет окно", async () => {
  const { needsTarget } = await import("../scripts/builtin/impulse-gate.mjs");
  for (const d of SPELLS) {
    const item = { type: "spell", slug: d.slug, system: { time: { value: d.time }, target: { value: d.target }, traits: { value: [] } } };
    assert.equal(needsTarget(item, { targets: "selected", challenge: {} }), false, d.slug);
  }
});

test("mode.actions=button: окно само не открывается, кнопка на карточке открывает; mode.target решает, пускать ли без цели", async () => {
  settings["mode.actions"] = "button";
  const spell = bySlug("heal"), m = mkMsg(spell), before = dialogs.length;
  await v.onMessage(m);
  assert.equal(dialogs.length, before);
  assert.equal(card(spell, m).added.length, 1);
  v.openWindow(m);
  assert.equal(dialogs.length, before + 1);
  v.closeWindow(m.id);
});

/* ---------- пояснения, «Цели:», распределение ---------- */

test("пояснения строк — из данных варианта: касание, дальность, область, прибавка на круге каста, цель", () => {
  const key = (k) => `PF2E_AUTOMATO.builtin.cast.${k}`;
  const got = [];
  const real = game.i18n.format;
  game.i18n.format = (k, d) => { got.push([k, d]); return `${k.split("cast.").at(-1)}:${d.n ?? d.area ?? d.formula}`; };
  const loc = game.i18n.localize;
  game.i18n.localize = (k) => k.split("cast.").at(-1);
  try {
    const system = { level: { value: 1 }, range: { value: "varies" }, area: null, target: { value: "1 willing living creature or 1 undead" },
      damage: { 0: { formula: "1d8", kinds: ["damage", "healing"] } }, heightening: { interval: 1, damage: { 0: "1d8" } }, time: { value: "1 to 3" },
      overlays: {
        one: { sort: 1, system: { time: { value: "1" }, range: { value: "touch" } } },
        two: { sort: 2, name: "Heal (vs. Living)", system: { time: { value: "2" }, range: { value: "30 feet" }, damage: { 0: { formula: "1d8+8", kinds: ["healing"] } }, heightening: { damage: { 0: "1d8+8" } } } },
        three: { sort: 3, system: { time: { value: "3" }, range: { value: "" }, area: { type: "emanation", value: 30 }, target: { value: "all living and undead creatures" } } }
      } };
    const heal = { slug: "heal", name: "Heal", system, _source: { system } };
    const info = (rank) => v.actionRows(heal, [1, 2, 3], rank).map((r) => r.info);
    assert.deepEqual(info(1), ["touch, targetNeeded", "feet:30, bonusHeal:8, targetNeeded", "all:area.emanation:30"]);
    assert.equal(info(3)[1], "feet:30, bonusHeal:24, targetNeeded");
    assert.match(v.actionRows(barrage(), [1, 2, 3], 1)[2].info, /^missiles:3/);
    // свои кости, а не прибавка; область варианта берёт форму из основы
    const s2 = { level: { value: 3 }, area: { type: "cone", value: 15 }, damage: { 0: { formula: "2d6" } }, heightening: { interval: 1, damage: {} },
      overlays: { a: { system: { time: { value: "2" }, area: { value: 30 }, damage: { 0: { formula: "3d6" } }, heightening: { damage: { 0: "2d6" } } } } } };
    assert.equal(v.actionRows({ slug: "qi-blast", name: "Qi", system: s2, _source: { system: s2 } }, [2], 4)[0].info, "area.cone:30, damage:5d6");
  } finally { game.i18n.format = real; game.i18n.localize = loc; }
});

test("«Цели:» под вопросом обновляется по targetToken, скрытое имя не показано, слушатель снят при закрытии", () => {
  const off = [], el = { textContent: "" };
  Hooks.off = (...a) => off.push(a);
  const before = hooks.targetToken?.length ?? 0;
  game.pf2e = { settings: { tokens: { nameVisibility: true } } };
  try {
    const m = mkMsg(bySlug("heal"));
    v.openWindow(m);
    assert.match(dialogs.at(-1).o.content, /builtin\.cast\.noTargets/);
    dialogs.at(-1).element = { querySelector: () => el };
    game.i18n.format = (k, d) => `${k}:${Object.values(d).join("|")}`;
    game.user.targets = new Set([{ document: { id: "a", uuid: "A", name: "Секрет", playersCanSeeName: false } }, { document: { id: "b", uuid: "B", name: "Бет", playersCanSeeName: true } }]);
    hooks.targetToken.at(-1)(game.user);
    assert.equal(el.textContent, "PF2E_AUTOMATO.builtin.cast.targets:PF2E_AUTOMATO.reactions.unknown, Бет");
    assert.equal(hooks.targetToken.length, before + 1);
    v.closeWindow(m.id);
    assert.equal(off.at(-1)[0], "targetToken");
  } finally { delete game.pf2e; game.i18n.format = (k) => k; }
});

test("распределение: статус и кнопка по вводу; неверная сумма в ответе — отмена, не «поровну»", async () => {
  assert.deepEqual(v.splitStatus([2, 0], 3), { ok: false, text: "PF2E_AUTOMATO.builtin.cast.splitLeft" });
  assert.deepEqual(v.splitStatus([3, 1], 3), { ok: false, text: "PF2E_AUTOMATO.builtin.cast.splitOver" });
  assert.deepEqual(v.splitStatus([4, -1], 3), { ok: false, text: "PF2E_AUTOMATO.builtin.cast.splitBad" });
  assert.equal(v.splitStatus([2, 1], 3).ok, true);
  const inputs = [{ value: "1" }, { value: "1" }], status = {}, button = {};
  const box = { dataset: { total: "3" }, querySelectorAll: () => inputs };
  const form = { querySelector: (s) => (s === ".paf-split" ? box : s === ".paf-split-left" ? status : button) };
  v.onSplitInput({ target: { closest: () => form } });
  assert.equal(button.disabled, true);
  inputs[0].value = "2";
  v.onSplitInput({ target: { closest: () => form } });
  assert.equal(button.disabled, false);
  const m = mkMsg(barrage());
  await v.onMessage(m);
  splits = [{ action: "ok", form: { t0: "1", t1: "1" } }];
  await dialogs.at(-1).press(2);
  assert.deepEqual(m.updates, []);
  assert.equal(rolled.length, 0);
});

test("пояснения на данных паков: круг повышает прибавку и область, русская дальность — из оригинала, число без кубов", () => {
  const real = game.i18n.format, loc = game.i18n.localize;
  const short = (k) => k.split("cast.").at(-1);
  game.i18n.localize = short;
  game.i18n.format = (k, d) => `${short(k)}:${d.n ?? d.area ?? d.formula}`;
  try {
    const rows = (slug, rank, ru) => {
      const spell = bySlug(slug), en = spell.system.range.value;
      if (ru) { spell.system.range.value = ru; spell.flags = { babele: { originalPayload: { range: en } } }; }
      return v.actionRows(spell, v.actionChoices(spell.system.time.value), rank).map((r) => r.info);
    };
    const aim = ", targetNeeded", all = "all:area.emanation:30";
    for (const [slug, healed] of [["heal", 1], ["harm", 2]]) {
      for (const [rank, n] of [[1, 8], [3, 24]]) {
        const exp = [`touch${aim}`, `feet:30${aim}`, `feet:30${aim}`, all];
        exp[healed] = `feet:30, bonusHeal:${n}${aim}`;
        assert.deepEqual(rows(slug, rank, "варьируется"), exp, `${slug} ${rank}`);
      }
    }
    assert.deepEqual(rows("force-barrage", 1, "120 футов"), [1, 2, 3].map((n) => `missiles:${n}, feet:120${aim}`));
    assert.deepEqual(rows("boneshaker", 4, "100 футов"), [`feet:100${aim}`, `feet:100${aim}`]);
    const burst = (ft, sizes) => sizes.map((n) => `feet:${ft}, area.burst:${n}`);
    assert.deepEqual(rows("faerie-dust", 1), burst(30, [5, 10, 15]));
    assert.deepEqual(rows("faerie-dust", 4), burst(30, [10, 15, 20]));
    assert.deepEqual(rows("swamp-of-sloth", 5, "120 футов"), burst(120, [5, 10, 15]));
    assert.deepEqual(rows("kinetic-ram", 1), [`feet:15${aim}`, `feet:30${aim}`, "all:area.emanation:5"]);
    assert.deepEqual(rows("force-rain", 5), ["feet:60, area.square:5", "feet:60, area.burst:10, damage:10d6", "feet:60, area.burst:10, damage:25"]);
    // без payload русские «N футов» и «касание» тоже читаются
    const s = { range: { value: "30 футов" }, overlays: { a: { system: { time: { value: "1" }, range: { value: "касание" } } }, b: { system: { time: { value: "2" } } } } };
    assert.deepEqual(v.actionRows({ name: "x", system: s, _source: { system: s } }, [1, 2], 1).map((r) => r.info), ["touch", "feet:30"]);
  } finally { game.i18n.format = real; game.i18n.localize = loc; }
});

test("два вида урона подписаны типом; строки «Цели» нет, когда цель никому не нужна; слушатель — на элементе окна", () => {
  const two = { overlays: { a: { system: { time: { value: "1" }, damage: { x: { formula: "5d6", type: "fire" }, y: { formula: "5d6", type: "electricity" } } } } } };
  assert.equal(v.actionRows({ name: "x", system: two, _source: { system: two } }, [1], 1)[0].info.match(/\(fire\)|\(electricity\)/g).length, 2);
  v.openWindow(mkMsg(bySlug("faerie-dust")));
  assert.doesNotMatch(dialogs.at(-1).o.content, /paf-cast-targets/);
  const heard = [], element = (has) => ({ querySelector: () => has, addEventListener: (...a) => heard.push(a) });
  v.bindSplit(null, element(null));
  v.bindSplit(null, element({}));
  assert.deepEqual(heard, [["input", v.onSplitInput]]);
});
