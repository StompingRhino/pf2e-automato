// Вкладка «Ход», этап 1: для каждого источника спасбросков и каждого вида подсказки — задача есть, кнопка игрока уходит, у ведущего без изменений, по итогу задачи нет.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) } };
globalThis.CONFIG = { PF2E: {} };
const { buildViewModel, moveToTab, renderBlock } = await import("../scripts/chat.mjs");
const { tasksOf, collectTasks, analyze, turnEnv, rolledKeys, ownResultKey, resultLine, tbRowOf, tbBroken } = await import("../scripts/turn-model.mjs");
const { onRender, redraw } = await import("../scripts/turn-tab.mjs");
const { hostChallenge } = await import("../scripts/events.mjs");
const { buildSnapshot } = await import("../scripts/use.mjs");
// виды подсказок регистрируются при импорте
for (const m of ["reactions", "builtin/damaged", "builtin/failed", "builtin/reactive-strike", "builtin/shield-block"]) await import(`../scripts/${m}.mjs`);

const MOD = "pf2e-automato";
const gm = { id: "gm", isGM: true }, me = { id: "p", isGM: false };
const MINE = ["a", "npc", "a2"];   // токены игрока: герой, общий NPC, второй герой
const PC = ["a", "a2", "b", "npc"];

globalThis.fromUuidSync = () => null;
globalThis.game = { user: me, i18n: { localize: (k) => k, format: (k, d) => `${k}${JSON.stringify(d)}` }, messages: { get: () => null, contents: [] }, settings: { get: () => false }, users: [], modules: { get: () => null } };

const mkEnv = (over = {}) => ({
  t: (k, d) => (d ? `${k}${JSON.stringify(d)}` : k),
  mode: (k) => over.modes?.[k] ?? { challenge: "auto", apply: "button", damage: "auto", effect: "auto" }[k],
  now: 1_000_000, resumeMinutes: 30, groups: () => [], toolbelt: false, turnSince: 100, activeGM: true,
  metagame: { dcs: true, results: true },
  tokenName: (k) => `tok-${k}`, isOwner: (k, _u, user) => user === me && MINE.includes(k),
  isActorOwner: (uuid, user) => user === me && ["Actor.a", "Actor.me"].includes(uuid),
  isPc: (k) => PC.includes(k), isActorPc: (u) => ["Actor.a", "Actor.me", "Actor.other"].includes(u),
  actorOf: (k) => (k === "gone" ? null : `Actor.${k}`), sourceName: () => "Колдун", checkDc: () => 18,
  hasCombat: (id) => id === "c1", currentCombat: () => "c1", tbList: () => null, seesAttacker: () => true,
  statLabel: (s) => s, conditionLabel: (s) => s, uuidName: (u) => u?.replace("Actor.", "") ?? null, ...over.env
});

const challenge = (over = {}) => ({ statistic: "reflex", dc: { value: 20 }, byDegree: { failure: [{ condition: { slug: "prone" } }] }, ...over });
const useOf = (over = {}) => ({
  v: 1, kind: "use", confidence: "high", rule: { v: 1, onUse: { targets: "selected", challenge: challenge() } }, createdAt: 500, dc: 20,
  actor: "Actor.caster", item: { name: "Шар" }, targets: [{ key: "a", name: "Амири" }], state: {}, ...over
});
let n = 0;
const msg = (use, over = {}) => ({ id: `m${++n}`, author: { id: "u-gm" }, timestamp: 500, flags: { [MOD]: { use } }, ...over });
const result = (m, key, degree = 2, total = 21) => {
  const s = m.flags[MOD].use.state;
  ((s.challenge ??= {}).results ??= {})[key] = { degree, total };
};
const saves = (m, env = mkEnv(), user = me) => tasksOf(m, user, env);

/** Критерий одного члена группы: задача, кнопка игрока уходит, карточка ведущего как была, по итогу задачи нет. */
function member(m, { env = mkEnv(), keys = ["a"] } = {}) {
  const tasks = saves(m, env);
  assert.equal(tasks.length, 1, "задача есть");
  assert.deepEqual(tasks[0].keys, keys);
  const vm = buildViewModel(m, me, env);
  if (vm.challenge.rows.some((r) => r.canRoll)) {
    moveToTab(vm, new Set(tasks[0].keys));
    assert.ok(!vm.challenge.rollMain && !vm.challenge.rows.some((r) => r.rollHere), "кнопки игрока на карточке нет");
  }
  assert.deepEqual(saves(m, env, gm), [], "у ведущего задач нет — карточка не меняется");
  for (const k of keys) result(m, k);
  assert.deepEqual(saves(m, env), [], "по итогу задачи нет");
  return tasks[0];
}

const selected = (ch = challenge(), extra = {}) => useOf({ rule: { v: 1, onUse: { targets: "selected", challenge: ch } }, ...extra });
const check = (extra = {}) => useOf({ actor: "Actor.me", rule: { v: 1, onUse: { targets: "selected", check: { statistic: "athletics", vs: { defense: "fortitude" }, ...extra } } }, targets: [{ key: "x", name: "Орк" }] });

test("заклинание по области: задачи нет до постановки, потом есть", () => {
  const m = msg(useOf({ rule: { v: 1, onUse: { targets: "area", challenge: challenge() } }, targets: [], state: { awaitingRegion: true } }));
  assert.deepEqual(saves(m), []);
  m.flags[MOD].use.state = { area: { keys: ["a"] } };
  member(m);
});

test("заклинание по целям: добавили мишенью — появилась задача", () => {
  const m = msg(selected(challenge(), { targets: [] }));
  assert.deepEqual(saves(m), []);
  m.flags[MOD].use.targets = [{ key: "a", name: "Амири" }];
  const t = member(m);
  assert.equal(t.title, "Шар");
  assert.equal(t.actorName, "Амири");
  assert.equal(t.source, "Колдун");
  assert.equal(t.dc, "chat.dc{\"dc\":20}");
  assert.equal(t.statistic, "reflex");
  assert.deepEqual(t.notes.map((o) => o.degree), ["failure"]);
});

test("проверка автора и oneRoll: одна задача, бросок на все цели", () => {
  member(msg(check()), { keys: ["x"] });
  const use = check({ oneRoll: true });
  use.targets = [{ key: "x", name: "Орк" }, { key: "y", name: "Гоблин" }];
  const m = msg(use);
  assert.equal(member(m, { keys: ["x", "y"] }).source, "Орк, Гоблин");
});

test("проверка автора: токен цели пропал — задачи нет", () => {
  const use = check();
  use.targets = [{ key: "gone", name: "Орк" }];
  assert.deepEqual(saves(msg(use)), []);
});

test("kind roll: итог уже есть — задачи нет", () => {
  const m = msg({ ...check(), kind: "roll" });
  result(m, "x");
  assert.deepEqual(saves(m), []);
});

test("расходник, импульс, способность NPC по PC — задачи; СЛ и имя по метаигре", () => {
  member(msg(selected(challenge(), { consume: true, item: { name: "Бомба", type: "consumable" } })));
  member(msg(selected(challenge({ basic: true }), { item: { name: "Колонна", type: "feat" } })));
  const t = member(msg(selected()), { env: mkEnv({ env: { metagame: { dcs: false, results: false }, sourceName: () => "Неизвестный" } }) });
  assert.equal(t.dc, null);
  assert.equal(t.source, "Неизвестный");
});

test("число действий не выбрано — задачи нет", () => {
  const m = msg(selected(challenge(), { state: { awaitingActions: true } }));
  assert.deepEqual(saves(m), []);
  m.flags[MOD].use.state = {};
  member(m);
});

test("контрзаклинание: удержано или сорвано — задачи нет, после выпуска есть", () => {
  const m = msg(selected());
  for (const gate of [{ hold: "counter" }, { cancelled: true, counter: true }]) {
    m.flags[MOD].gate = gate;
    assert.deepEqual(saves(m), []);
  }
  m.flags[MOD].gate = { hold: false };
  member(m);
});

test("challenge auto: PC сам не бросается — задача есть, NPC модуль бросает сам", () => {
  member(msg(selected(challenge(), { targets: [{ key: "a", name: "Амири" }, { key: "goblin", name: "Гоблин" }] })));
});

test("испытание с низкой уверенностью — степени полным текстом, без ярлыков", () => {
  const [o] = saves(msg(selected(challenge(), { confidence: "low" })))[0].notes;
  assert.equal(o.full, true);
  assert.ok(o.text);
});

// hostChallenge — общая карточка события, повтора спасброска, триггера зоны и стадии недуга
for (const [text, owner] of [["events.host", { name: "Жрец", uuid: "Actor.caster" }], ["events.repeat", null], ["events.zone", null], ["events.affliction", null]]) {
  test(`карточка ${text}${owner ? "" : " (owner null)"}: задача по СЛ снимка`, async () => {
    let data;
    globalThis.ChatMessage = { create: async (d) => { data = d; return { id: `h${++n}` }; }, getSpeaker: () => ({}) };
    const build = (rule) => buildSnapshot({
      kind: "use", resolved: { rule, source: "catalog", confidence: "high" }, item: { name: "Яд" },
      actor: owner?.uuid ?? null, token: null, dc: 17, now: 500, targets: []
    });
    await hostChallenge({ owner, other: { hasPlayerOwner: true }, otherToken: { id: "a", uuid: "Token.a", name: "Амири" }, challenge: challenge({ dc: undefined }), key: "k", name: "Яд", build, text });
    const t = member({ id: `h${n}`, timestamp: 500, flags: data.flags }, { env: mkEnv({ env: { sourceName: () => (owner ? "Жрец" : null) } }) });
    assert.equal(t.source, owner ? "Жрец" : null);
    assert.equal(t.dc, "chat.dc{\"dc\":17}");
  });
}

test("история: turnSince не задан — пусто; старая карточка вне боя — не задача, старая по времени после порога — задача", () => {
  assert.deepEqual(saves(msg(selected()), mkEnv({ env: { turnSince: 0 } })), []);
  assert.deepEqual(saves(msg(selected(challenge(), { createdAt: 50 }))), []);
  assert.equal(saves(msg(selected()), mkEnv({ env: { now: 1e12 } })).length, 1);
});

test("бой удалён — задачи нет; новый бой не гасит карточку вне боя", () => {
  assert.deepEqual(saves(msg(selected(challenge(), { at: { combat: "old" } }))), []);
  assert.equal(saves(msg(selected(challenge(), { at: { combat: "c1" }, createdAt: 1 }))).length, 1);
  assert.equal(saves(msg(selected()), mkEnv({ env: { hasCombat: () => true } })).length, 1);
});

test("ошибка в модели — задач нет", () => {
  const boom = mkEnv({ env: { statLabel: () => { throw new Error("boom"); } } });
  const error = console.error; console.error = () => {};
  try { assert.deepEqual(saves(msg(selected()), boom), []); } finally { console.error = error; }
});

test("Toolbelt ведёт броски: задача есть, свои ссылки строк прячутся, пока строка найдена", () => {
  const env = mkEnv({ env: { toolbelt: true, tbList: () => [{ id: "a", uuid: "Token.a", name: "Амири" }, { id: "b", uuid: "Token.b", name: "Борис" }] } });
  const m = msg(selected(challenge(), { targets: [] }));
  assert.deepEqual(saves(m, env).map((t) => t.key), ["a"]);
  assert.equal(saves(m, env)[0].tokenUuid, "Token.a");
  assert.equal(analyze(m, me, env).covered, true);
  assert.equal(analyze(m, gm, env).covered, false);
  assert.equal(ownResultKey(m, ["a"], me, env), "a", "цель только из списка Toolbelt — итог свой");
  tbBroken.add(m.id);
  assert.equal(analyze(m, me, env).covered, false);
});

test("строка Toolbelt: номер — в порядке строк игрока (свои вперёд, скрытых нет)", () => {
  const wolf = (id, mine, extra = {}) => ({ id, name: "Волк", isOwner: mine, hasPlayerOwner: mine, ...extra });
  const wolves = [wolf("foe", false), wolf("m1", true), wolf("m2", true)];
  assert.deepEqual(["m1", "m2", "foe"].map((id) => tbRowOf(wolves, id).nth), [0, 1, 2]);
  assert.equal(tbRowOf([wolf("h", false, { hidden: true }), wolf("foe", false)], "foe").nth, 0);
  assert.equal(tbRowOf([wolf("h", false, { hidden: true })], "h"), null);
});

test("строка Toolbelt: по имени; токена нет среди целей — null", () => {
  const list = [{ id: "1", name: "Орк" }, { id: "2", name: "Амири" }, { id: "3", name: "Орк" }];
  assert.deepEqual(tbRowOf(list, "3"), { name: "Орк", nth: 1 });
  assert.deepEqual(list.map((t) => t.id), ["1", "2", "3"], "чужой список не переставляется");
  assert.deepEqual(tbRowOf(list, "2"), { name: "Амири", nth: 0 });
  assert.equal(tbRowOf(list, "9"), null);
  assert.equal(tbRowOf(null, "1"), null);
});

test("«Сейчас / Потом / Другие»: реакции первыми, общий NPC свой, чужой PC — в «Другие», невидимое — нет", () => {
  const many = msg(selected(challenge(), { targets: [{ key: "npc", name: "Страж" }, { key: "b", name: "Борис" }] }), { timestamp: 200 });
  const env = mkEnv({ modes: { challenge: "button" } });
  const later = msg(selected(), { timestamp: 300 });
  const hidden = msg(selected(challenge(), { targets: [{ key: "b", name: "Тайный" }] }), { visible: false });
  const react = hint("reaction", { actor: "Actor.a", item: "Item.x", before: 2, after: 1, used: false });
  const r = collectTasks([later, many, hidden, react], me, env);
  assert.equal(r.now.type, "hint");
  assert.deepEqual(r.later.map((t) => t.actorName), ["Страж", "Амири"]);
  assert.deepEqual(r.others, ["Борис — reflex"]);
  assert.equal(collectTasks([later, many, react], me, env, `${later.id}:a`).now.messageId, later.id);
});

test("«Другие»: все бросили, урон не нанесён — ждём ведущего; только по текущему бою", () => {
  const card = (at) => { const m = msg(selected(challenge({ basic: true }), { targets: [{ key: "b", name: "Борис" }], ...(at && { at: { combat: at } }) })); result(m, "b"); return m; };
  const env = mkEnv({ env: { hasCombat: () => true } });
  assert.deepEqual(collectTasks([card("c1")], me, env).others, ["turn.tab.gmDamage{\"item\":\"Шар\"}"]);
  assert.deepEqual(collectTasks([card("c0"), card(null)], me, env).others, []);
});

test("строка итога заводится только записью итога с числом", () => {
  const changes = (r) => ({ flags: { [MOD]: { use: { state: { challenge: { results: r } } } } } });
  assert.deepEqual(rolledKeys(changes({ a: { total: 0, degree: 1 }, b: { changedAfterApply: false } })), ["a"]);
  assert.deepEqual(rolledKeys({}), []);
});

test("перерисовка: только карточки, уже стоящие в логе или в popout", () => {
  const calls = [];
  const chat = (name, ids) => ({ element: { querySelector: (sel) => ids.some((id) => sel.includes(`"${id}"`)) || null }, updateMessage: (m) => calls.push(`${name}:${m.id}`) });
  globalThis.ui = { chat: { ...chat("log", ["in"]), popout: chat("popout", ["in", "old"]) } };
  for (const id of ["in", "old", "none"]) redraw({ id });
  assert.deepEqual(calls, ["log:in", "popout:old"]);
});

test("имя источника без токена: NPC при скрытых именах не называем, героя и без настройки — называем", () => {
  const actors = { "Actor.orc": { name: "Орк-шаман", hasPlayerOwner: false }, "Actor.hero": { name: "Амири", hasPlayerOwner: true } };
  const was = globalThis.fromUuidSync;
  globalThis.fromUuidSync = (u) => actors[u] ?? null;
  try {
    game.pf2e = { settings: { tokens: { nameVisibility: true } } };
    const name = (actor) => turnEnv().sourceName({ actor, token: null });
    assert.equal(name("Actor.orc"), "PF2E_AUTOMATO.reactions.unknown");
    assert.equal(name("Actor.hero"), "Амири");
    assert.equal(name("Actor.gone"), null);
    game.pf2e.settings.tokens.nameVisibility = false;
    assert.equal(name("Actor.orc"), "Орк-шаман");
  } finally { globalThis.fromUuidSync = was; delete game.pf2e; }
});

test("отрисовка карточки: у игрока кнопка броска ушла, у ведущего кнопки на месте", async () => {
  const was = { from: globalThis.fromUuidSync, get: game.settings.get, foundry: globalThis.foundry.applications };
  const token = { id: "a", actor: { uuid: "Actor.a", hasPlayerOwner: true, testUserPermission: (u) => u === me } };
  globalThis.fromUuidSync = (u) => (u === "Token.a" ? token : null);
  game.settings.get = (_m, k) => ({ turnSince: 100, resumeMinutes: 30, useToolbeltTargetHelper: false }[k] ?? "button");
  let vm;
  globalThis.foundry.applications = { handlebars: { getTemplate: async () => (data) => { vm = data.vm; return ""; } } };
  const none = () => ({ addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], classList: { add() {} } });
  globalThis.foundry.utils = { parseHTML: none };
  const render = async (m, user) => {
    const save = { hidden: false }, classes = {};
    const root = { classList: { toggle: (c, on) => { classes[c] = on; } }, querySelector: () => null, querySelectorAll: () => [], append() {} };
    game.user = user;
    await renderBlock(m, { querySelector: (sel) => (sel === ".message-content" ? root : null), querySelectorAll: (sel) => (sel.includes("spell-save") ? [save] : []) });
    return { vm, save, classes };
  };
  try {
    const m = msg(selected(challenge(), { targets: [{ key: "a", uuid: "Token.a", name: "Амири" }] }));
    const player = await render(m, me);
    assert.ok(player.vm.challenge.moved && !player.vm.challenge.rollMain && player.save.hidden);
    const master = await render(m, gm);
    assert.ok(master.vm.challenge.rows[0].rollHere && !master.vm.challenge.moved && !master.save.hidden && !master.classes["paf-turn-own"]);
    tbBroken.add(m.id);
    const broken = await render(m, me);
    assert.ok(broken.vm.challenge.rollMain && !broken.vm.challenge.moved && !broken.save.hidden);
  } finally {
    game.user = me; game.settings.get = was.get; globalThis.fromUuidSync = was.from; globalThis.foundry.applications = was.foundry;
  }
});

test("строка итога: только свой бросок; при скрытых результатах без степени", () => {
  const m = msg(selected());
  result(m, "a", 2, 18);
  assert.equal(ownResultKey(m, ["b", "a"], me, mkEnv()), "a");
  assert.equal(ownResultKey(m, ["b"], me, mkEnv()), null);
  assert.deepEqual(resultLine(m, "a", mkEnv()), { degree: "success", text: "turn.tab.result{\"stat\":\"reflex\",\"total\":18,\"degree\":\"chat.degree.success\"}" });
  assert.equal(resultLine(m, "a", mkEnv({ env: { metagame: { results: false } } })).degree, null);
});

/* ---------- подсказки ---------- */

function hint(flag, h, over = {}) {
  return { id: `m${++n}`, timestamp: 900, whisper: ["gm", "p"], content: "data-af-reaction", flags: { [MOD]: { [flag]: h, ...(flag === "strike" && { builtin: "reactive-strike" }) } }, ...over };
}
const base = { actor: "Actor.a", actorName: "Амири", itemName: "Приём", targetName: "Орк" };
const HINTS = [
  ["reaction", { ...base, item: "Item.x", before: 2, after: 1, used: false }, (h) => { h.used = true; }],
  ["strike", base, (h) => { h.used = true; }],
  ["eventHint", { ...base, state: "pending", popup: "Контрзаклинание?", choices: [{ name: "А", arg: "1" }, { name: "Б", arg: "2" }] }, (h) => { h.state = "expired"; }],
  ["shieldBlock", { ...base, used: false }, (h) => { h.used = true; }],
  ["damaged", { ...base, state: "pending" }, (h) => { h.state = "skipped"; }],
  ["failed", { ...base, state: "pending" }, (h) => { h.state = "expired"; }]
];

globalThis.HTMLElement = class {};
globalThis.document = { createElement: () => ({ addEventListener() {} }) };
const dom = () => {
  const after = [], cls = new Set(), box = { classList: { add: (c) => cls.add(c) }, after: (x) => after.push(x) }, rootCls = new Set();
  return { after, cls, rootCls, root: Object.assign(new HTMLElement(), { querySelector: () => box, classList: { add: (c) => rootCls.add(c) } }) };
};

for (const [flag, h, solve] of HINTS) {
  test(`подсказка ${flag}: задача, кнопки игрока уходят, у ведущего на месте, по итогу задачи нет`, () => {
    const m = hint(flag, structuredClone(h)), env = mkEnv();
    const [t] = tasksOf(m, me, env);
    assert.equal(t.type, "hint");
    assert.equal(t.title, "Приём");
    assert.ok(t.text && t.reaction && t.choices.length);
    const player = dom();
    onRender(m, player.root, env);
    assert.ok(player.cls.has("paf-turn-moved") && player.after.length === 1 && player.rootCls.has("paf-turn-task"));
    const master = dom();
    game.user = gm;
    try { onRender(m, master.root, env); } finally { game.user = me; }
    assert.equal(master.cls.size + master.after.length + master.rootCls.size, 0);
    assert.deepEqual(tasksOf(m, gm, env), []);
    solve(m.flags[MOD][flag]);
    assert.deepEqual(tasksOf(m, me, env), []);
    const solved = dom();
    onRender(m, solved.root, env);
    assert.equal(solved.after.length, 0);
    assert.ok(solved.rootCls.has("paf-turn-task"), "решённое уведомление не всплывает при перерисовке");
  });
}

test("подсказка: чужая, старая, без whisper — не задача и не «Другие»", () => {
  const env = mkEnv();
  for (const m of [
    hint("shieldBlock", { ...base, actor: "Actor.other" }),
    hint("shieldBlock", { ...base }, { whisper: ["gm"] }),
    hint("shieldBlock", { ...base }, { timestamp: 50 })
  ]) assert.deepEqual(collectTasks([m], me, env), { now: null, later: [], others: [] });
});

test("вид спасброска: полоса, пороги по видимой СЛ, состояния группами", () => {
  const prone = [{ condition: { slug: "prone" } }];
  const [t] = saves(msg(selected(challenge({ basic: true, byDegree: { failure: prone, criticalFailure: prone } }))));
  assert.deepEqual(t.bar.map((c) => c.text), ["×2", "×1", "×½", "—"]);
  assert.equal(t.dcValue, 20);
  assert.deepEqual(t.ticks, ['turn.tab.upTo{"n":10}', "11–19", "20–29", "30+"]);
  assert.equal(t.notes.length, 1);
  assert.equal(t.notes[0].label, 'turn.tab.andWorse{"degree":"chat.degree.failure"}');
  const [hidden] = saves(msg(selected()), mkEnv({ env: { metagame: { dcs: false, results: false } } }));
  assert.deepEqual([hidden.dcValue, hidden.ticks], [null, null]);
  assert.equal(hidden.bar[0].text, "turn.tab.deg.criticalFailure");
});

test("вид реакции: строка, полоса только при смене исхода, имя героя — при двух своих актёрах", () => {
  const react = (h) => hint("reaction", { actor: "Actor.a", item: "Item.x", itemName: "Уклонение", attackerName: "<Гоблин>", bonus: 2, before: 2, after: 1, used: false, ...h });
  const [t] = tasksOf(react(), me, mkEnv());
  assert.ok(t.line.includes("&lt;Гоблин&gt;") && !t.line.includes("<Гоблин>"));
  assert.deepEqual(t.bar.map((c) => c.degree), ["failure", "success"]);
  assert.equal(tasksOf(react({ after: 2 }), me, mkEnv())[0].bar, null);
  assert.equal(collectTasks([react(), react()], me, mkEnv()).named, undefined);
  assert.equal(collectTasks([react(), react({ actor: "Actor.me" })], me, mkEnv()).named, true);
});
