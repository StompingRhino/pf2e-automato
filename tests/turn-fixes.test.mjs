// Дефекты живого прогона вкладки «Ход»: удержанный бросок, сырой предикат, текст окна, подсказка без триггера, строки «Другие».
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) } };
globalThis.CONFIG = { PF2E: {} };
const { buildViewModel } = await import("../scripts/chat.mjs");
const { tasksOf, collectTasks } = await import("../scripts/turn-model.mjs");
const { rollHeld } = await import("../scripts/saves.mjs");
const { hintIn } = await import("../scripts/reaction-hint.mjs");
const { testPartial } = await import("../scripts/predicate.mjs");
for (const m of ["events", "reactions", "builtin/damaged", "builtin/failed", "builtin/reactive-strike", "builtin/shield-block"]) await import(`../scripts/${m}.mjs`);

const MOD = "pf2e-automato", me = { id: "p", isGM: false };
const chat = new Map();
globalThis.fromUuidSync = () => null;
globalThis.game = { user: me, i18n: { localize: (k) => k, format: (k) => k }, settings: { get: () => false }, users: [], modules: { get: () => null },
  messages: { get: (id) => chat.get(id), has: (id) => chat.has(id), get contents() { return [...chat.values()]; } } };

const env = (over = {}) => ({
  t: (k, d) => (d ? `${k}${JSON.stringify(d)}` : k), mode: (k) => ({ challenge: "auto", apply: "button", damage: "auto", effect: "button" })[k],
  now: 1_000_000, resumeMinutes: 30, groups: () => [], toolbelt: false, turnSince: 100, activeGM: true, metagame: { dcs: true, results: true },
  tokenName: (k) => k, isOwner: (k) => k === "a", isActorOwner: (u) => u === "Actor.me", isPc: (k) => k !== "goblin", isActorPc: (u) => u === "Actor.me",
  actorOf: (k) => `Actor.${k}`, sourceName: () => "Колдун", checkDc: () => 18, hasCombat: () => true, currentCombat: () => "c1", tbList: () => null,
  statLabel: (s) => s, conditionLabel: (s) => s, uuidName: (u) => u ?? null, rollHeld, ...over
});
const PRONE = { condition: { slug: "prone" } };
const useOf = (byDegree = { failure: [PRONE] }, over = {}) => ({
  v: 1, kind: "use", confidence: "high", rule: { v: 1, onUse: { targets: "selected", challenge: { statistic: "reflex", dc: { value: 20 }, byDegree } } }, createdAt: 500, dc: 20,
  actor: "Actor.caster", item: { name: "Шар", uuid: "Item.ball" }, targets: [{ key: "a", name: "Амири" }], state: {}, ...over
});
const put = (id, flags, extra = {}) => { const m = { id, timestamp: 500, author: { id: "gm" }, flags: { [MOD]: flags }, ...extra }; chat.set(id, m); return m; };
const held = (id, ctx, extra = {}) => put(id, { gate: { hold: "reroll" } }, { flags: { [MOD]: { gate: { hold: "reroll" } }, pf2e: { context: ctx, origin: { uuid: "Item.ball" } } }, ...extra });

test("удержанный ради переброски бросок: задачи и кнопки нет, после выпуска есть", () => {
  chat.clear();
  const card = put("card", { use: useOf() });
  for (const roll of [() => held("r", { type: "saving-throw", options: [`${MOD}:card:a`] }), () => held("r", { type: "saving-throw", options: [] }, { speaker: { token: "a" } })]) {
    roll();
    assert.deepEqual(tasksOf(card, me, env()), []);
    assert.equal(buildViewModel(card, me, env()).challenge.rows[0].canRoll, false);
    chat.delete("r");
    assert.equal(tasksOf(card, me, env()).length, 1);
  }
  held("r", { type: "saving-throw", options: [`${MOD}:other:a`] });
  assert.equal(tasksOf(card, me, env()).length, 1, "чужая карточка");
  // проверка автора одним броском: удержан один — не бросить ни по одной цели
  const one = put("one", { use: useOf({}, { actor: "Actor.me", rule: { v: 1, onUse: { targets: "selected", check: { statistic: "athletics", oneRoll: true, vs: { defense: "will" } } } }, targets: [{ key: "x" }, { key: "y" }] }) });
  held("r2", { type: "skill-check", options: [`${MOD}:one:x`] });
  assert.deepEqual(tasksOf(one, me, env()), []);
  // действие, чей собственный бросок держит Святилище
  const own = put("own", { gate: { hold: true }, use: { ...one.flags[MOD].use, kind: "roll" } });
  assert.deepEqual(tasksOf(own, me, env()), []);
});

test("условный шаг: не выполнено — скрыт, выполнено — без предиката, узнать нечем — «при условии»", () => {
  chat.clear();
  const deaf = { condition: { slug: "deafened" }, when: ["origin:item:cast:actions:3"] }, choice = { condition: { slug: "prone" }, when: ["choice:x"] };
  const byDegree = { failure: [deaf, choice] };
  const plan = (actions, extra = {}) => {
    const card = put("c", { use: useOf(byDegree, extra), ...(actions && { cast: { actions } }) });
    return tasksOf(card, me, env())[0].notes[0].text;
  };
  assert.doesNotMatch(plan(2), /deafened|choice/);
  assert.match(plan(2), /prone.*chat\.stepMaybe/);
  assert.match(plan(3), /deafened/);
  assert.doesNotMatch(plan(3), /stepWhen|cast:actions/);
  assert.match(plan(null), /deafened.*stepMaybe/);
  // та же строка на карточке и в «Применить эффекты»
  const card = put("c2", { use: useOf(byDegree, { rule: { v: 1, onUse: { targets: "selected", apply: [{ ...deaf, to: "self" }], challenge: { statistic: "reflex", dc: { value: 20 }, byDegree } } }, state: { challenge: { results: { a: { degree: 1, total: 5 } } } } }), cast: { actions: 2 } });
  const vm = buildViewModel(card, me, env());
  assert.equal(vm.challenge.rows[0].plan.length, 1);
  assert.deepEqual(vm.useApply.plan, []);
});

test("testPartial: неизвестные атомы перебираются", () => {
  const unknown = (x) => x.startsWith("choice:");
  assert.equal(testPartial([{ not: "choice:a" }, "feat:x"], new Set(), unknown), false);
  assert.equal(testPartial([{ or: ["choice:a", "feat:x"] }], new Set(["feat:x"]), unknown), true);
  assert.equal(testPartial([{ not: "choice:a" }], new Set(), unknown), null);
  assert.equal(testPartial([{ gte: ["self:level", 5] }], new Set(), () => true), null);
});

test("окно реакции у игрока называет вкладку «Ход»", () => {
  for (const [lang, tab] of [["ru", "«Ход»"], ["en", "Turn tab"]]) {
    const r = JSON.parse(readFileSync(new URL(`../lang/${lang}/reactions.json`, import.meta.url))).PF2E_AUTOMATO.reactions;
    assert.ok(r.windowNoteTab.includes(tab));
  }
});

test("подсказка без своего сообщения-триггера — не задача (все виды)", () => {
  chat.clear();
  put("t", {});
  const kinds = { reaction: { attack: "t" }, damaged: { message: "t" }, failed: { message: "t" }, shieldBlock: { message: "t" }, strike: { message: "t" }, eventHint: { message: "t" } };
  const msgs = Object.entries(kinds).map(([flag, h]) => ({ flags: { [MOD]: { ...(flag === "strike" && { builtin: "reactive-strike" }), [flag]: h } } }));
  assert.deepEqual(msgs.map((m) => hintIn(m).state), Array(6).fill("pending"));
  chat.delete("t");
  assert.deepEqual(msgs.map((m) => hintIn(m).state), Array(6).fill("expired"));
  assert.equal(hintIn({ flags: { [MOD]: { eventHint: { state: "pending" } } } }).state, "pending", "триггер без сообщения (начало хода)");
});

test("«Другие»: долг ведущего — строка на вид, одинаковые не повторяются", () => {
  chat.clear();
  const card = (id, name, ch = {}) => put(id, { use: useOf(undefined, { at: { combat: "c1" }, item: { name }, targets: [{ key: "goblin", name: "Гоблин" }], state: { challenge: { results: { goblin: { degree: 1, total: 5 } } } }, ...ch }) });
  card("m1", "Шар");
  assert.deepEqual(collectTasks(game.messages.contents, me, env()).others, ['turn.tab.gmApply{"item":"Шар"}']);
  card("m2", "Молния");
  card("m3", "Шар");
  assert.deepEqual(collectTasks(game.messages.contents, me, env()).others, ['turn.tab.gmApplyMany{"n":3}']);
  chat.clear();
  for (const id of ["w1", "w2"]) put(id, { use: useOf(undefined, { targets: [{ key: "b", name: "Борис" }] }) });
  assert.deepEqual(collectTasks(game.messages.contents, me, env()).others, ["Борис — reflex"]);
});

/* ---------- разбор Критика и живой прогон ---------- */

const { supersede, expire } = await import("../scripts/reaction-hint.mjs");
const { finalDegrees, analyze } = await import("../scripts/turn-model.mjs");
const { shownSteps, stepText } = await import("../scripts/chat.mjs");
const { rollOfRow } = await import("../scripts/saves.mjs");

const KINDS = ["reaction", "damaged", "failed", "shieldBlock", "strike", "eventHint"];
const hintMsg = (id, flag, h, at = 900) => {
  const m = { id, timestamp: at, whisper: ["p"], content: "data-af-reaction", flags: { [MOD]: { [flag]: { actor: "Actor.me", itemName: "Приём", ...h }, ...(flag === "strike" && { builtin: "reactive-strike" }) } },
    update: async (ch) => { for (const [k, v] of Object.entries(ch)) { const p = k.split("."); p.slice(0, -1).reduce((o, x) => o[x], m)[p.at(-1)] = v; } } };
  chat.set(id, m);
  return m;
};

test("старые подсказки того же актёра и предмета гаснут; тот же триггер и бесплатные — остаются", async () => {
  // гасятся только reaction, shieldBlock, strike: damaged, failed и eventHint держат урон, бросок или сотворение
  for (const flag of ["reaction", "shieldBlock", "strike", "eventHint"]) {
    const kept = flag === "eventHint";   // держит атаку/сотворение до решения — не гасится
    chat.clear();
    const trigger = (id) => (flag === "reaction" ? { attack: id } : { message: id });
    for (const id of ["t1", "t2"]) put(id, {});
    const old = hintMsg("old", flag, trigger("t1"), 800), pair = hintMsg("pair", flag, trigger("t2")), other = hintMsg("other", flag, { ...trigger("t1"), itemName: "Другое" }, 800);
    const fresh = hintMsg("new", flag, trigger("t2"), 901);
    await supersede(fresh);
    assert.deepEqual([old, pair, other, fresh].map((m) => hintIn(m).state), [kept ? "pending" : "expired", "pending", "pending", "pending"], flag);
  }
  chat.clear();
  put("t1", {});
  const free = hintMsg("old", "eventHint", { message: "t1", free: true }, 800);
  await supersede(hintMsg("new", "eventHint", { free: true }));
  assert.equal(hintIn(free).state, "pending");
  chat.clear();   // подсказки без триггера (Реактивный удар по движению, «уходит»): новая гасит прежнюю
  const move1 = hintMsg("m1", "strike", {}, 800);
  await supersede(hintMsg("m2", "strike", {}, 901));
  assert.equal(hintIn(move1).state, "expired");
});

test("удалён триггер — в флаг пишется expired (а не только во вкладке)", async () => {
  chat.clear();
  const m = hintMsg("h", "reaction", { attack: "gone" });
  assert.equal(hintIn(m).state, "expired");
  await expire((x) => x.h.attack === "gone");
  assert.equal(m.flags[MOD].reaction.state, "expired");
});

test("удержанный бросок без маркера: карточка находится по предмету и токену", () => {
  const card = put("card", { use: useOf() });
  const roll = { speaker: { token: "a" }, flags: { pf2e: { context: { type: "saving-throw", options: [] }, origin: { uuid: "Item.ball" } } } };
  assert.ok(rollOfRow(roll, card, "a"));
  assert.ok(!rollOfRow(roll, card, "b"));
});

test("вид подсказки: «себя» из данных, а не по именам", () => {
  chat.clear();
  const line = (flag, h) => tasksOf(hintMsg("h", flag, h), me, env())[0].line;
  assert.match(line("shieldBlock", { actorName: "Гоблин", targetName: "Гоблин", guard: "Actor.me" }), /line\.damaged\{/);
  assert.match(line("shieldBlock", { actorName: "А", targetName: "Б" }), /damagedSelf/);
  assert.match(line("failed", { state: "pending", actorName: "Гоблин", targetName: "Гоблин", roller: "Actor.other" }), /line\.failed\{/);
  assert.match(line("failed", { state: "pending", roller: "Actor.me" }), /failedSelf/);
});

test("сдвиг степени: Уклончивость, условный и общий", () => {
  const evasion = { adjustments: { success: { amount: 1 } } };
  assert.deepEqual(finalDegrees({ records: [evasion] }), [0, 1, 3, 3]);
  const vsPoison = { ...evasion, predicate: ["item:trait:poison"] }, context = { ...evasion, predicate: ["action:x"] };
  const known = { set: new Set(), unknown: (x) => !x.startsWith("item:") };
  assert.deepEqual(finalDegrees({ records: [vsPoison], ...known }), [0, 1, 2, 3]);
  assert.deepEqual(finalDegrees({ records: [context], ...known }), [0, 1, null, 3]);
  assert.deepEqual(finalDegrees({ records: [{ adjustments: { all: { amount: -1 } } }] }), [0, 0, 1, 2]);

  chat.clear();
  const card = put("c", { use: useOf(undefined, { rule: { v: 1, onUse: { targets: "selected", challenge: { statistic: "reflex", basic: true, dc: { value: 20 }, byDegree: {} } } } }) });
  const bar = (records, extra = {}) => tasksOf(card, me, env({ shifts: () => ({ records, ...extra }) }))[0].bar.map((c) => c.text);
  assert.deepEqual(bar([evasion]), ["×2", "×1", "—", "—"]);
  assert.deepEqual(bar([context], known), ["×2", "×1", "turn.tab.deg.success", "—"]);
});

test("проверка по чужому NPC: скрытое имя не называем, черты цели план не выдаёт до броска", () => {
  chat.clear();
  const use = useOf({}, { actor: "Actor.me", rule: { v: 1, onUse: { targets: "selected", check: { statistic: "athletics", vs: { defense: "will" }, byDegree: { success: [{ ...PRONE, when: ["target:trait:undead"] }] } } } }, targets: [{ key: "goblin", uuid: "Token.g", name: "Гоблин-шаман" }] });
  const card = put("c", { use });
  const e = env({ stepOptions: () => ({ set: new Set(), target: true }) });
  const was = globalThis.fromUuidSync;
  globalThis.fromUuidSync = (u) => (u === "Token.g" ? { name: "Гоблин-шаман", playersCanSeeName: false, actor: {} } : null);
  game.pf2e = { settings: { tokens: { nameVisibility: true } } };
  try {
    const [t] = tasksOf(card, me, e);
    assert.equal(t.source, "PF2E_AUTOMATO.reactions.unknown");
    assert.match(t.notes[0].text, /stepMaybe/);
    const steps = use.rule.onUse.check.byDegree.success;
    assert.equal(shownSteps(steps, e, use, card, "goblin", 2)[0].maybe, true);
    use.state.challenge = { results: { goblin: { degree: 2, total: 20 } } };
    assert.deepEqual(shownSteps(steps, e, use, card, "goblin", 2), [], "после броска вычисляется");
  } finally { globalThis.fromUuidSync = was; delete game.pf2e; }
});

test("«на цель» убрано только там, где цель — сам читающий", () => {
  const e = env({ bare: true });
  assert.equal(stepText(PRONE, e, "target"), "prone");
  assert.match(stepText({ ...PRONE, to: "self" }, e, "target"), /stepSelf/);
  chat.clear();
  assert.equal(tasksOf(put("c", { use: useOf() }), me, env())[0].notes[0].text, "prone");
});

test("Toolbelt при любой настройке: задача, удержание, записанный итог — ссылка броска лишняя", () => {
  chat.clear();
  const card = put("card", { use: useOf() });
  assert.equal(analyze(card, me, env()).covered, true);
  held("r", { type: "saving-throw", options: [`${MOD}:card:a`] });
  assert.equal(analyze(card, me, env()).covered, true, "удержан");
  chat.delete("r");
  assert.equal(analyze(card, me, env({ mode: () => "off" })).covered, false);
  card.flags[MOD].use.state = { challenge: { results: { a: { degree: 2, total: 21 } } } };
  assert.equal(analyze(card, me, env()).covered, true, "итог");
  assert.equal(analyze(card, me, env({ turnSince: 1000, hasCombat: () => false })).covered, true, "старая карточка с итогом");
});

test("вёрстка: значок держится за словом, отступ «Ждём» после правила строки", () => {
  assert.match(readFileSync(new URL("../templates/turn-tab.hbs", import.meta.url), "utf8"), /\{\{now\.title\}\}&nbsp;<i /);
  const css = readFileSync(new URL("../styles/chat.css", import.meta.url), "utf8");
  assert.ok(css.indexOf(".paf-turn .paf-turn-foot {") > css.indexOf(".paf-turn .paf-turn-line {"));
});
