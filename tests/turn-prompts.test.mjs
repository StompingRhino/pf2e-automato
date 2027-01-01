// Вкладка «Ход», этап 3: тошнота, Освобождение, Поддержание, изменение выбора, Вспыльчивость, манёвр после Удара; запрет недееспособным; старые шёпоты; sustainUsed; сбой.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.foundry = {
  data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) },
  utils: { getProperty: (o, p) => p.split(".").reduce((a, k) => a?.[k], o), escapeHTML: (s) => String(s) }
};
globalThis.CONFIG = { PF2E: {} };
globalThis.HTMLElement = class {};
const element = () => ({ addEventListener() {}, after() {}, classList: { add() {} } });
globalThis.document = { createElement: element, querySelectorAll: () => [] };
globalThis.fromUuidSync = () => null;

const MOD = "pf2e-automato";
const me = { id: "p", isGM: false }, gm = { id: "gm", isGM: true };
const warns = [], rolls = [], sustains = [];
let feed, docs, combat, onUse;
globalThis.ui = { notifications: { warn: (x) => warns.push(x), info: (x) => warns.push(x), error: (x) => warns.push(x) }, chat: null };
globalThis.fromUuid = async (u) => docs.get(u) ?? null;
globalThis.ChatMessage = { create: async (d) => d, getSpeaker: () => ({}) };
globalThis.game = {
  user: me,
  users: Object.assign([gm, me], { activeGM: gm }),
  i18n: { localize: (k) => k, format: (k) => k },
  modules: { get: () => null },
  settings: { get: () => true },
  messages: { get: (id) => feed.find((m) => m.id === id) ?? null, get contents() { return feed; } },
  get combats() { return combat ? [combat] : []; },
  pf2e: {
    actions: { get: (slug) => ({ use: async (o) => { if (slug === "sustain") { sustains.push(o); await onUse?.(); } else { rolls.push(slug); return [{ outcome: "success" }]; } } }) },
    ConditionManager: { updateConditionValue: async (id, actor, to) => { if (to) actor.getCondition("sickened").value = to; else actor.drop(id); } }
  }
};

const { setSocket } = await import("../scripts/util.mjs");
const turnConditions = await import("../scripts/turn-conditions.mjs");
const escape = await import("../scripts/escape.mjs");
const sustain = await import("../scripts/sustain.mjs");
const reshapes = [];
setSocket({ executeAsUser: async (name, _gm, ...args) => ({ ok: true, result: await ({
  applyRetch: turnConditions.applyRetch, applyEscape: escape.applyEscape, sustainRun: sustain.run,
  sustainReshape: (...a) => { reshapes.push(a); feed.find((m) => m.id === a[2]).flags[MOD].sustainReshape.reshaped = true; return { reshaped: true }; },
  markStrikeUsed: (id, used) => { feed.find((m) => m.id === id).flags[MOD].strike.used = used; }
})[name](...args) }) });
const rage = await import("../scripts/builtin/rage.mjs");
const strike = await import("../scripts/builtin/strike-effects.mjs");
const { tasksOf, collectTasks, broken } = await import("../scripts/turn-model.mjs");
const { cantAct, superseded } = await import("../scripts/turn-prompts.mjs");
const { onRender, runPrompt, context } = await import("../scripts/turn-tab.mjs");
const reaction = await import("../scripts/reaction-hint.mjs");
for (const m of ["reactions", "builtin/failed"]) await import(`../scripts/${m}.mjs`);

/* ---------- мир ---------- */

function mkActor(id, states = []) {
  const list = [];
  const actor = {
    uuid: `Actor.${id}`, name: id, states: new Set(states), saves: { fortitude: { roll: async () => { rolls.push("fortitude"); return { degreeOfSuccess: 2 }; } } },
    get canAct() { return !this.hasCondition("paralyzed", "stunned", "unconscious") && !this.isDead; },
    hasCondition(...s) { return s.some((x) => this.states.has(x)); },
    getCondition: (slug) => list.find((i) => i.slug === slug) ?? null,
    itemTypes: { get condition() { return list.filter((i) => i.type === "condition"); }, get effect() { return list.filter((i) => i.type === "effect"); } },
    items: Object.assign(list, { get: (i) => list.find((x) => x.id === i), has: (i) => list.some((x) => x.id === i) }),
    drop: (i) => { const at = list.findIndex((x) => x.id === i); if (at >= 0) list.splice(at, 1); },
    deleteEmbeddedDocuments: async (_t, ids) => { for (const i of ids) actor.drop(i); },
    testUserPermission: () => true
  };
  docs.set(actor.uuid, actor);
  return actor;
}
const sick = (actor, value = 2, over = {}) => actor.items.push({ id: `s${actor.items.length}`, type: "condition", slug: "sickened", name: `Тошнота ${value}`, value, flags: {}, ...over });
const grab = (actor, id = "g1") => actor.items.push({ id, type: "condition", slug: "grabbed", name: "Схвачен", flags: {} });
function anchor(actor, key = "M:sustain", last = { combat: null, round: null }) {
  const a = { id: `a-${key}`, type: "effect", name: "Поддержание: Шар", flags: { [MOD]: { meta: { source: "sustain", key }, sustain: { last } } } };
  a.actor = actor;
  a.update = async () => { a.flags[MOD].sustain.last = { combat: "c1", round: combat.round }; };
  a.delete = async () => actor.drop(a.id);
  actor.items.push(a);
  return a;
}
const turnOf = (actor, over = {}) => { combat = { id: "c1", round: 2, turn: 0, started: true, active: true, scene: {}, combatants: [...docs.values()].map((a) => ({ actor: a })), combatant: { actor }, ...over }; };
function setup() {
  docs = new Map(); feed = []; combat = null; onUse = null; broken.clear();
  warns.length = 0; rolls.length = 0; sustains.length = 0;
  const actor = mkActor("a");
  turnOf(actor);
  return actor;
}

let n = 0;
const whisper = (flags, buttons = "", over = {}) => {
  const m = { id: `m${++n}`, timestamp: 500, whisper: ["gm", "p"], content: `<div class="paf-note">${over.text ?? "текст"}</div><div class="paf-card-actions">${buttons}</div>`, flags: { [MOD]: flags }, ...over };
  feed.push(m);
  return m;
};
const retchMsg = (actor, over = {}, dc = 18) => whisper({ retch: { actor: actor.uuid, dc } }, "", over);
const escapeMsg = (actor, id = "g1", over = {}, dc = 20) => whisper({ escape: { actor: actor.uuid, dc, items: [`${actor.uuid}.Item.${id}`] } }, '<button data-af-escape="athletics"></button><button data-af-escape="acrobatics"></button>', over);
const sustainMsg = (actor, key = "M:sustain", over = {}) => whisper({ sustain: { actor: actor.uuid, key } }, "", over);

const env = (over = {}) => ({
  t: (k) => k, mode: () => "auto", turnSince: 100, feed: () => feed,
  isActorOwner: (uuid, user) => user === me && uuid !== "Actor.foe",
  actorDoc: (u) => docs.get(u) ?? null, itemDoc: () => null, uuidName: (u) => u,
  inOwnTurn: (a) => !!combat?.started && combat.combatant.actor === a,
  pos: () => (combat ? { combat: combat.id, round: combat.round } : { combat: null, round: null }),
  ...over
});
const tasks = (m, user = me, e = env()) => tasksOf(m, user, e);

/** Ведущий: владеет всеми, игрока-владельца у актёра в сети нет, смотрит бой c1. */
const gmEnv = (over = {}) => env({ isActorOwner: () => true, online: () => false, currentCombat: () => "c1", ...over });

const KINDS = {
  retch: (a) => { sick(a); return retchMsg(a); },
  escape: (a) => { grab(a); return escapeMsg(a); },
  sustain: (a) => { anchor(a); return sustainMsg(a); }
};

/* ---------- задачи ---------- */

test("каждый вид: есть в свой ход; нет в чужой, вне боя, у ведущего, у чужого, без получателя", () => {
  for (const [kind, make] of Object.entries(KINDS)) {
    const a = setup(), m = make(a);
    assert.deepEqual(tasks(m).map((t) => [t.type, t.kind, t.line]), [["prompt", kind, "текст"]], kind);
    assert.deepEqual(tasks(m, gm), [], `${kind}: ГМ`);
    assert.deepEqual(tasks(m, { id: "x" }), [], `${kind}: чужой`);
    assert.deepEqual(tasks({ ...m, whisper: ["gm"] }), [], `${kind}: не получатель`);
    turnOf(mkActor("b"));
    assert.deepEqual(tasks(m), [], `${kind}: чужой ход`);
    combat = null;
    assert.deepEqual(tasks(m), [], `${kind}: вне боя`);
  }
});

test("кнопки задач и группа «Необязательные»: не в «Сейчас» и «Потом»", () => {
  const a = setup();
  sick(a); grab(a); anchor(a);
  retchMsg(a); escapeMsg(a); sustainMsg(a);
  const { now, later, optional } = collectTasks(feed, me, env());
  assert.equal(now, null);
  assert.deepEqual(later, []);
  assert.deepEqual(optional.map((t) => t.buttons.map((b) => b.arg)), [["retch"], ["athletics", "acrobatics"], ["support", "dismiss"]]);
  assert.deepEqual(optional.map((t) => t.title), ["Тошнота 2", "Схвачен", "Поддержание: Шар"]);
});

test("тошнота: пустая СЛ, режим выкл., пол (запертая копия), снята — задачи нет; два состояния — две задачи", () => {
  let a = setup(); sick(a);
  assert.deepEqual(tasks(retchMsg(a, {}, null)), []);
  assert.deepEqual(tasks(retchMsg(a), me, env({ mode: () => "off" })), []);
  a = setup(); sick(a, 1); sick(a, 1, { isLocked: true });
  assert.deepEqual(tasks(retchMsg(a)), []);
  a = setup();
  assert.deepEqual(tasks(retchMsg(a)), []);
  a = setup(); grab(a, "g1"); grab(a, "g2"); escapeMsg(a, "g1"); escapeMsg(a, "g2");
  assert.equal(collectTasks(feed, me, env()).optional.length, 2);
});

test("Освобождение и Поддержание: без СЛ, предмет снят, якорь поддержан или удалён — задачи нет", () => {
  let a = setup(); grab(a);
  assert.deepEqual(tasks(escapeMsg(a, "g1", {}, null)), []);
  a.drop("g1");
  assert.deepEqual(tasks(escapeMsg(a)), []);
  a = setup();
  const x = anchor(a), m = sustainMsg(a);
  x.flags[MOD].sustain.last = { combat: "c1", round: 2 };
  assert.deepEqual(tasks(m), []);
  a.drop(x.id);
  assert.deepEqual(tasks(m), []);
});

test("два героя одного игрока: ход считается отдельно, задачи подписаны", () => {
  const a = setup(), b = mkActor("b");
  sick(a); sick(b);
  retchMsg(a); retchMsg(b);
  turnOf(b);
  assert.deepEqual(collectTasks(feed, me, env()).optional.map((t) => t.actorUuid), [b.uuid]);
});

/* ---------- старые шёпоты ---------- */

test("из двух шёпотов живой только новый, отдельно по получателям", () => {
  const a = setup(); sick(a);
  const gm1 = retchMsg(a, { whisper: ["gm"] }), p1 = retchMsg(a, { whisper: ["p"] });
  const gm2 = retchMsg(a, { whisper: ["gm"] }), p2 = retchMsg(a, { whisper: ["p"] });
  assert.deepEqual([gm1, p1, gm2, p2].map((m) => superseded(m, gm, feed)), [true, true, false, false]);
  assert.deepEqual([p1, p2].map((m) => superseded(m, me, feed)), [true, false]);
  assert.deepEqual(tasks(p1), []);
  assert.equal(tasks(p2).length, 1);
});

test("шёпот «players» без копии ГМу не помечается истёкшим у ГМа", () => {
  const a = setup(); anchor(a);
  const m = sustainMsg(a, "M:sustain", { whisper: ["p"] });
  assert.equal(superseded(m, gm, feed), false);
});

/** Блок карточки с рядом кнопок: что с ним сделал рендер. */
function card() {
  const box = { hidden: false, moved: false, classList: { add: () => { box.moved = true; } }, after() {}, closest: () => null };
  const button = { closest: () => box, parentElement: box };
  const root = Object.assign(new HTMLElement(), { querySelector: (s) => (s === ".paf-card-actions" ? box : null), querySelectorAll: (s) => (s === ".paf-card-actions button" ? [button] : []), classList: { add() {} } });
  return { root, box };
}

test("whisperDC: СЛ скрыты — два шёпота, twin только у копии игроков; СЛ видны — один без twin", async () => {
  const { whisperDC } = await import("../scripts/builtin/lib.mjs"), create = ChatMessage.create, was = game.pf2e.settings, sent = [];
  ChatMessage.create = async (d) => { sent.push([d.whisper.join(), d.flags[MOD].twin ?? false]); return d; };
  try {
    for (const dcs of [false, true]) { game.pf2e.settings = { metagame: { dcs } }; await whisperDC({ uuid: "A.x", testUserPermission: (u) => u === me }, "turn.sickened", {}, 18, "retch", {}, ""); }
    assert.deepEqual(sent, [["gm", false], ["p", true], ["gm,p", false]]);
  } finally { ChatMessage.create = create; game.pf2e.settings = was; }
});

test("копия шёпота для игроков (СЛ скрыты): у ведущего без кнопок, у игрока — во вкладке", () => {
  const a = setup(); sick(a);
  const own = retchMsg(a, { whisper: ["gm"] }), m = retchMsg(a, { whisper: ["p"] });
  m.flags[MOD].twin = true;
  const seen = (user, e, m_ = m) => { game.user = user; const c = card(); let gone = false; c.box.remove = () => { gone = true; }; onRender(m_, c.root, e); return [gone, c.box.moved]; };
  try {
    assert.deepEqual(seen(gm, gmEnv({ online: () => false })), [true, false]);
    assert.equal(seen(gm, gmEnv({ online: () => false }), own)[0], false);   // на своей карточке кнопки ведущего остаются
    assert.deepEqual(seen(me, env()), [false, true]);
  } finally { game.user = me; }
});

test("рендер: старый скрыт у игрока и ведущего; новейший у игрока — во вкладке, у ведущего при игроке в сети без изменений; вне хода кнопки на месте", () => {
  const a = setup(); sick(a);
  const old = retchMsg(a), fresh = retchMsg(a);
  for (const user of [me, gm]) {
    game.user = user;
    const o = card(), f = card();
    const e = gmEnv({ online: () => true });
    onRender(old, o.root, user === gm ? e : env()); onRender(fresh, f.root, user === gm ? e : env());
    assert.equal(o.box.hidden, true);
    assert.deepEqual([f.box.hidden, f.box.moved], [false, user === me]);
  }
  game.user = me;
  turnOf(mkActor("b"));
  const f = card();
  onRender(fresh, f.root, env());
  assert.deepEqual([f.box.hidden, f.box.moved], [false, false]);
});

/* ---------- недееспособность ---------- */

test("cantAct: каждый член группы; паралич пропускает только «разумом»", () => {
  for (const s of ["petrified", "unconscious", "stunned", "paralyzed"]) assert.equal(cantAct(mkActorFresh([s])), true, s);
  assert.equal(cantAct(Object.assign(mkActorFresh([]), { isDead: true })), true);
  assert.equal(cantAct(mkActorFresh([])), false);
  assert.equal(cantAct(mkActorFresh(["paralyzed"]), { mind: true }), false);
  for (const s of [["petrified"], ["stunned"], ["paralyzed", "unconscious"]]) assert.equal(cantAct(mkActorFresh(s), { mind: true }), true, s.join());
});
function mkActorFresh(states) { docs ??= new Map(); return mkActor(`c${++n}`, states); }

test("задач нет у оглушённого и окаменевшего; у парализованного — только Поддержание", () => {
  for (const [state, left] of [["stunned", []], ["petrified", []], ["paralyzed", ["sustain"]]]) {
    const a = setup(); sick(a); grab(a); anchor(a);
    retchMsg(a); escapeMsg(a); sustainMsg(a);
    a.states.add(state);
    assert.deepEqual((collectTasks(feed, me, env()).optional ?? []).map((t) => t.kind), left, state);
  }
});

test("действия предупреждают и пропускают по Alt; «Прекратить» не блокируется", async () => {
  const a = setup(); sick(a); grab(a); anchor(a);
  a.states.add("stunned");
  const r = retchMsg(a), e = escapeMsg(a), s = sustainMsg(a);
  await turnConditions.retchAct(r);
  await escape.escapeAct(e, "athletics");
  await sustain.sustainAct(s, "support");
  assert.deepEqual([rolls.length, sustains.length, warns.length], [0, 0, 3]);
  await turnConditions.retchAct(r, { ev: { altKey: true } });
  foundry.applications = { api: { DialogV2: { wait: async () => ({ action: "1" }) } } };   // Освобождение в свой ход спрашивает штраф множественной атаки
  const use = game.pf2e.actions.get, params = [];
  game.pf2e.actions.get = (slug) => ({ use: (o) => (params.push(o), use(slug).use(o)) });
  try { await escape.escapeAct(e, "athletics", { ev: { altKey: true } }); } finally { game.pf2e.actions.get = use; }
  assert.equal(params[0].multipleAttackPenalty, 1);
  assert.deepEqual(params[0].rollOptions, [escape.ESCAPE_OPT]);
  assert.deepEqual(rolls, ["fortitude", "escape"]);
  assert.equal(a.getCondition("sickened").value, 1);
  assert.equal(a.items.has("g1"), false);
  await sustain.sustainAct(s, "dismiss");
  assert.equal(sustain.anchorsOf(a).length, 0);
});

test("вне своего хода в бою: предупреждение «не ваш ход», Alt проходит; двойной клик — один бросок", async () => {
  const a = setup(); sick(a, 3);
  const m = retchMsg(a);
  turnOf(mkActor("b"));
  await turnConditions.retchAct(m);
  assert.equal(rolls.length, 0);
  assert.match(warns[0], /notYourTurn/);
  await Promise.all([turnConditions.retchAct(m, { ev: { altKey: true } }), turnConditions.retchAct(m, { ev: { altKey: true } })]);
  assert.equal(rolls.length, 1);
});

/* ---------- ответные действия этапа 1 ---------- */

test("ответное действие: недееспособному задачи нет, нажатие блокируется, Alt проходит; пассивный переброс не действие", async () => {
  const a = setup();
  a.states.add("unconscious");
  let used = 0;
  reaction.defineHint("probe", { use: async () => { used++; return { ok: true }; }, popup: () => "?" });
  const m = whisper({ probe: { actor: a.uuid, state: "pending", itemName: "X" } }, "", { content: "data-af-reaction" });
  globalThis.fromUuidSync = (u) => docs.get(u) ?? null;
  assert.deepEqual(tasks(m), []);
  assert.equal(await reaction.decide(m, "use"), false);
  assert.equal(used, 0);
  assert.equal(await reaction.decide(m, "use", undefined, { altKey: true }), true);
  assert.equal(used, 1);
  a.states.clear();
  assert.equal(tasks(m).length, 1);

  docs.set("Item.passive", { system: { actionType: { value: "passive" } } });
  docs.set("Item.free", { system: { actionType: { value: "free" } } });
  const failed = (item) => whisper({ failed: { actor: a.uuid, item, state: "pending", itemName: "X", roller: a.uuid, reaction: false } }, "", { content: "data-af-reaction" });
  a.states.add("stunned");
  assert.equal(tasks(failed("Item.passive")).length, 1);
  assert.equal(tasks(failed("Item.free")).length, 0);
  globalThis.fromUuidSync = () => null;
});

test("окно ответного действия недееспособному не открывается", () => {
  const a = setup();
  let opened = 0;
  foundry.applications = { api: { DialogV2: class { constructor() { opened++; } render() { return Promise.resolve(); } close() {} } } };
  globalThis.innerWidth = globalThis.innerHeight = 1000;
  globalThis.fromUuidSync = (u) => docs.get(u) ?? null;
  reaction.defineHint("probe2", { popup: () => "?" });
  const open = () => { const m = whisper({ probe2: { actor: a.uuid, state: "pending", itemName: "X" } }); reaction.showWindow(m); return m; };
  a.states.add("stunned");
  open();
  assert.equal(opened, 0);
  a.states.clear();
  open();
  assert.equal(opened, 1);
  globalThis.fromUuidSync = () => null;
});

test("строка тошноты показывает текущее значение; кнопки группы контурные", () => {
  const a = setup();
  sick(a, 1);
  const [t] = tasks(retchMsg(a, { text: 'a: тошнота <span class="paf-value">2</span>, СЛ 18' }));
  assert.equal(t.line, 'a: тошнота <span class="paf-value">1</span>, СЛ 18');
  assert.equal(t.buttons[0].cls, undefined);
});

/* ---------- Поддержание, выложенное из чата (2.7) ---------- */

const sheetSustain = (actor) => {
  const m = { id: `u${++n}`, actor, flags: { pf2e: { origin: { actor: actor.uuid, type: "action", rollOptions: ["origin:item:slug:sustain"] } } } };
  m.update = async (d) => { for (const k of Object.keys(d)) (m.flags[MOD] ??= {})[k.split(".").at(-1)] = d[k]; };
  feed.push(m);
  return m;
};

test("sustainUsed: Sustain с листа не выкладывается второй раз; одно сообщение — один якорь", async () => {
  const a = setup();
  anchor(a, "1:sustain"); anchor(a, "2:sustain");
  sustainMsg(a, "1:sustain"); sustainMsg(a, "2:sustain");
  const sheet = sheetSustain(a);
  assert.equal((await sustain.run(a.uuid, "1:sustain")).result, "fresh");
  assert.deepEqual([sustains.length, sheet.flags[MOD].sustainUsed], [0, true]);
  assert.equal((await sustain.run(a.uuid, "2:sustain")).result, "fresh");
  assert.equal(sustains.length, 1);
});

test("sustainUsed: автозачёт разбора чата и свои сообщения отмечаются", async () => {
  const a = setup();
  anchor(a, "1:sustain");
  sustainMsg(a, "1:sustain");
  const sheet = sheetSustain(a), was = game.user;
  game.user = { id: "gm", isGM: true, isActiveGM: true };
  await sustain.onMessage(sheet);
  game.user = was;
  assert.equal(sheet.flags[MOD].sustainUsed, true);

  anchor(a, "2:sustain"); sustainMsg(a, "2:sustain");
  let own;
  onUse = () => { own = sheetSustain(a); own.updateSource = () => { own.flags[MOD] = { sustainUsed: true }; }; sustain.markOwn(own); };
  await sustain.run(a.uuid, "2:sustain");
  assert.equal(own.flags[MOD].sustainUsed, true);
});

/* ---------- сбой ---------- */

test("сбой действия из вкладки → broken: задачи нет, кнопка на карточке; отменённый бросок — не сбой", async () => {
  const a = setup(); sick(a);
  const m = retchMsg(a);
  a.saves.fortitude.roll = async () => null;
  await runPrompt(tasks(m)[0], "retch", {});
  assert.equal(tasks(m).length, 1);
  a.saves.fortitude.roll = async () => { throw new Error("boom"); };
  const error = console.error;
  console.error = () => {};
  try { await runPrompt(tasks(m)[0], "retch", {}); } finally { console.error = error; }
  assert.equal(broken.has(m.id), true);
  assert.deepEqual(tasks(m), []);
});

/* ---------- этап 3б: изменение выбора, Вспыльчивость, манёвр после Удара ---------- */

const reshapeMsg = (actor, over = {}) => {
  anchor(actor, "M:sustain", { combat: "c1", round: 2 });
  return whisper({ sustainReshape: { actor: actor.uuid, key: "M:sustain", pos: { combat: "c1", round: 2 }, title: "Форма", choices: [{ value: "a", label: "a" }, { value: "b", label: "b" }], ...over } });
};
const qtUuid = "Actor.a.Item.qt";
const rageMsg = (actor, over = {}) => {
  return whisper({ builtin: "rage", rage: { actor: actor.uuid, uuid: qtUuid, combat: "c1", since: null, ...over } });
};
const followMsg = (actor, over = {}) => whisper({ builtin: "follow-up", strike: { actor: actor.uuid, target: "Actor.t", action: "grapple", item: "Челюсти", turn: { combat: "c1", round: 2 }, ...over } });
const post = (actor, pf2e, extra = {}) => { const m = { id: `p${++n}`, actor, flags: { pf2e }, ...extra }; feed.push(m); return m; };
const kinds = (m, user, e) => tasks(m, user, e).map((t) => [t.kind, t.buttons.map((b) => b.arg)]);

test("изменить выбор: задача в свой ход; выбрано, якорь удалён, не поддержано, чужой ход — задачи нет", () => {
  let a = setup(), m = reshapeMsg(a);
  assert.deepEqual(kinds(m), [["reshape", ["reshape"]]]);
  assert.deepEqual(tasks(m, gm), []);
  m.flags[MOD].sustainReshape.reshaped = true;
  assert.deepEqual(tasks(m), []);
  a = setup(); m = reshapeMsg(a); a.drop("a-M:sustain");
  assert.deepEqual(tasks(m), []);
  a = setup(); m = reshapeMsg(a); a.items[0].flags[MOD].sustain.last = { combat: "c1", round: 1 };
  assert.deepEqual(tasks(m), []);
  a = setup(); m = reshapeMsg(a); turnOf(mkActor("b"));
  assert.deepEqual(tasks(m), []);
  a = setup(); m = reshapeMsg(a); a.states.add("paralyzed");
  assert.equal(tasks(m).length, 1);
});

test("изменить выбор: закрытое окно оставляет задачу; выбор уходит ведущему с Alt игрока", async () => {
  const a = setup(), m = reshapeMsg(a);
  reshapes.length = 0;
  let answer = null;
  foundry.applications = { api: { DialogV2: { wait: async () => answer } } };
  await runPrompt(tasks(m)[0], "reshape", {});
  assert.deepEqual([reshapes.length, tasks(m).length, broken.has(m.id)], [0, 1, false]);
  answer = 1;
  turnOf(mkActor("b"));
  await sustain.reshapeAct(m);
  assert.equal(reshapes.length, 0);
  await sustain.reshapeAct(m, { ev: { altKey: true } });
  assert.deepEqual(reshapes[0].slice(3), ["b", true]);
});

test("Вспыльчивость: до боя и до первого своего хода; нагружен, тяжёлая броня, в ярости, бой удалён — задачи нет", () => {
  const a = setup(), m = rageMsg(a);
  turnOf(mkActor("b"), { started: false, round: 0 });
  combat.combatants = [{ actor: a }];
  assert.deepEqual(kinds(m), [["rage", ["rage"]]]);
  combat.combatants = [{ actor: a, roundOfLastTurn: 1 }];
  assert.deepEqual(tasks(m), []);
  combat.combatants = [{ actor: a }];
  for (const s of ["encumbered", "fatigued"]) { a.states.add(s); assert.deepEqual(tasks(m), [], s); a.states.clear(); }
  a.wornArmor = { category: "heavy" };
  assert.deepEqual(tasks(m), []);
  a.wornArmor = null;
  a.items.push({ id: "r", type: "effect", slug: "effect-rage" });
  assert.deepEqual(tasks(m), []);
  a.drop("r");
  combat = null;
  assert.deepEqual(tasks(m), []);
});

test("Вспыльчивость: шёпот при инициативе несёт бой; после кнопки — «Показать в чате»; поздно — предупреждение и Alt", async () => {
  const a = setup();
  a.items.push({ id: "qt", type: "action", slug: "quick-tempered", uuid: qtUuid });
  a.itemTypes = { action: a.items, effect: [], condition: [] };
  let sent;
  const create = ChatMessage.create;
  ChatMessage.create = async (d) => (sent = d);
  await rage.onMessage({ actor: a, flags: { pf2e: { context: { type: "initiative" } } } });
  ChatMessage.create = create;
  assert.deepEqual(sent.flags[MOD].rage, { actor: a.uuid, uuid: qtUuid, combat: "c1", since: null });

  const m = rageMsg(a);
  let cards = 0;
  game.pf2e.rollItemMacro = async () => { cards++; post(a, { context: { type: "self-effect", item: "qt" } }); };   // как карточка pf2e: без origin
  combat.combatants = [{ actor: a, roundOfLastTurn: 2 }];
  assert.equal(await rage.rageAct(m), false);
  assert.match(warns.at(-1), /rageLate/);
  a.states.add("paralyzed");
  assert.equal(await rage.rageAct(m), false);
  assert.equal(cards, 0);
  a.states.clear();
  assert.equal(await rage.rageAct(m, { ev: { altKey: true } }), true);
  assert.equal(cards, 1);
  combat.combatants = [{ actor: a }];
  const [t] = tasks(m);
  assert.deepEqual([t.buttons, t.log], [[], feed.at(-1).id]);
});

test("манёвр после Удара: переживает урон того же Удара, гаснет от следующего действия и со сменой хода", () => {
  const a = setup(), m = followMsg(a);
  assert.deepEqual(kinds(m), [["follow", ["follow"]]]);
  post(a, { context: { type: "damage-roll" } }, { item: { name: "Челюсти" } });
  post(a, { context: { type: "saving-throw" } });
  post(a, {}, {});
  post(mkActor("t"), { context: { type: "skill-check" } });
  assert.equal(tasks(m).length, 1);
  post(a, { context: { type: "attack-roll" } });
  assert.deepEqual(tasks(m), []);
  const fresh = followMsg(a);
  assert.equal(tasks(fresh).length, 1);
  assert.deepEqual(tasks(fresh, me, env({ pos: () => ({ combat: "c1", round: 3 }) })), []);
  assert.deepEqual(tasks(followMsg(a, { used: true })), []);
  assert.deepEqual(tasks(followMsg(a, { turn: undefined })), []);
});

test("манёвр после Удара: старый шёпот мёртв; поздно и оглушённому — предупреждение, Alt проходит; сбой возвращает кнопку", async () => {
  const a = setup(), t = mkActor("t");
  a.isOwner = true;
  const old = followMsg(a), m = followMsg(a);
  assert.equal(superseded(old, me, feed), true);
  assert.equal(superseded(m, me, feed), false);
  post(a, { context: { type: "attack-roll" } });
  await strike.followAct(m);
  assert.deepEqual([rolls.length, m.flags[MOD].strike.used], [0, undefined]);
  assert.match(warns.at(-1), /followLate/);
  a.states.add("stunned");
  await strike.followAct(m);
  assert.equal(rolls.length, 0);
  await strike.followAct(m, { ev: { altKey: true } });
  assert.deepEqual([rolls, m.flags[MOD].strike.used], [["grapple"], true]);
  const bad = followMsg(a), get = game.pf2e.actions.get;
  a.states.clear();
  game.pf2e.actions.get = () => ({ use: async () => { throw new Error("boom"); } });
  await assert.rejects(strike.followAct(bad, { ev: { altKey: true } }));
  game.pf2e.actions.get = get;
  assert.equal(bad.flags[MOD].strike.used, false);
});

/** Рендер двух шёпотов одного действия: что скрыто у старого и у нового. */
function hidden(old, fresh) {
  const o = card(), f = card();
  onRender(old, o.root, env()); onRender(fresh, f.root, env());
  return [o.box.hidden, f.box.hidden, f.box.moved];
}
const quiet = async (fn) => { const error = console.error; console.error = () => {}; try { await fn(); } finally { console.error = error; } };

test("изменить выбор и Вспыльчивость: старый шёпот без кнопок, у нового они во вкладке", () => {
  let a = setup();
  let old = reshapeMsg(a), fresh = whisper({ sustainReshape: { ...old.flags[MOD].sustainReshape } });
  assert.deepEqual(hidden(old, fresh), [true, false, true]);
  assert.deepEqual([superseded(old, gm, feed), superseded(fresh, gm, feed)], [true, false]);
  a = setup(); old = rageMsg(a); fresh = rageMsg(a);
  assert.deepEqual(hidden(old, fresh), [true, false, true]);
  assert.deepEqual([tasks(old).length, tasks(fresh).length], [0, 1]);
});

test("Вспыльчивость — в «Сейчас» и на чужом ходу, работает без ведущего; вступление в идущий бой", async () => {
  const a = setup(), m = rageMsg(a, { since: 1 });
  turnOf(mkActor("b"));
  combat.combatants = [{ actor: a, roundOfLastTurn: 1 }];
  const found = collectTasks(feed, me, env());
  assert.deepEqual([found.now?.kind, found.optional], ["rage", undefined]);
  combat.combatants = [{ actor: a, roundOfLastTurn: 2 }];
  assert.deepEqual(tasks(m), []);

  let sent;
  const create = ChatMessage.create;
  a.items.push({ id: "qt", type: "action", slug: "quick-tempered", uuid: qtUuid });
  a.itemTypes = { action: a.items, effect: [], condition: [] };
  combat.combatants = [{ actor: a, roundOfLastTurn: 1 }];
  ChatMessage.create = async (d) => (sent = d);
  await rage.onMessage({ actor: a, flags: { pf2e: { context: { type: "initiative" } } } });
  ChatMessage.create = create;
  assert.equal(sent.flags[MOD].rage.since, 1);
});

test("без ведущего в сети: Вспыльчивость нажимается, «Необязательные» — нет", () => {
  const a = setup();
  sick(a); retchMsg(a); rageMsg(a);
  const was = game.users.activeGM, real = { settings: game.settings, combats: combat };
  game.users.activeGM = null;
  game.settings = { get: (_m, k) => (k === "turnSince" ? 100 : true) };
  a.isOwner = true;
  globalThis.fromUuidSync = (u) => docs.get(u) ?? null;
  a.testUserPermission = () => true;
  try {
    const ctx = context();
    assert.deepEqual([ctx.noGm, ctx.now?.kind, ctx.now?.off, ctx.optional.map((t) => t.off)], [true, "rage", false, [true]]);
  } finally { game.users.activeGM = was; game.settings = real.settings; globalThis.fromUuidSync = () => null; }
});

test("сбой изменения выбора и Вспыльчивости из вкладки → broken", async () => {
  let a = setup(), m = reshapeMsg(a);
  foundry.applications = { api: { DialogV2: { wait: async () => { throw new Error("boom"); } } } };
  await quiet(() => runPrompt(tasks(m)[0], "reshape", {}));
  assert.deepEqual([broken.has(m.id), tasks(m).length], [true, 0]);
  a = setup(); m = rageMsg(a);
  game.pf2e.rollItemMacro = async () => { throw new Error("boom"); };
  await quiet(() => runPrompt(tasks(m)[0], "rage", {}));
  assert.deepEqual([broken.has(m.id), tasks(m).length], [true, 0]);
});

test("манёвр после Удара: полученный урон и шёпоты модуля — не действия", () => {
  const a = setup(), m = followMsg(a);
  post(a, { context: { type: "damage-taken" } });
  post(a, { origin: { actor: a.uuid } }, {}).flags[MOD] = { builtin: "follow-up" };
  assert.equal(tasks(m).length, 1);
  post(a, { origin: { actor: a.uuid } });
  assert.deepEqual(tasks(m), []);
});

test("манёвр призванного приспешника (вне трекера): задача в ход призвавшего, не в чужой", async () => {
  const a = setup(), z = mkActor("z");   // z создан после turnOf — в трекере его нет, как у pf2e с minion
  z.token = { flags: { [MOD]: { summoned: { by: a.uuid } } } };
  const sync = globalThis.fromUuidSync;
  globalThis.fromUuidSync = (u) => docs.get(u) ?? null;
  try {
    const { inOwnTurn } = await import("../scripts/turn-prompts.mjs"), { turnActor } = await import("../scripts/builtin/lib.mjs");
    const real = env({ inOwnTurn, pos: (x) => sustain.posOfActor(turnActor(x)) });   // настоящие проверки хода, не заглушки
    const m = followMsg(z, { turn: sustain.posOfActor(a) });
    assert.equal(turnActor(z), a);
    assert.deepEqual(kinds(m, me, real), [["follow", ["follow"]]]);
    turnOf(mkActor("other"));
    assert.deepEqual(kinds(m, me, real), []);
  } finally { globalThis.fromUuidSync = sync; }
});

/* ---------- ведущий: необязательные действия NPC ---------- */

const ALL = { ...KINDS, reshape: (a) => reshapeMsg(a), follow: (a) => followMsg(a), rage: (a) => rageMsg(a) };

test("ведущий: все шесть видов — его задачи с кнопками; игрок в сети, чужой ход, другой бой — нет", () => {
  for (const [kind, make] of Object.entries(ALL)) {
    const a = setup(), m = make(a), got = tasks(m, gm, gmEnv());
    assert.deepEqual(got.map((t) => t.kind), [kind]);
    assert.ok(got[0].buttons.length > 0, kind);
    assert.deepEqual(tasks(m, gm, gmEnv({ online: () => true })), [], `${kind}: игрок в сети`);
    assert.deepEqual(tasks(m, gm, gmEnv({ currentCombat: () => "c2" })), [], `${kind}: смотрит другой бой`);
    assert.deepEqual(tasks(m, me).map((t) => t.kind), [kind], `${kind}: у игрока как было`);
    if (kind === "rage") continue;   // окно от инициативы, свой ход не нужен
    turnOf(mkActor("b"));
    assert.deepEqual(tasks(m, gm, gmEnv()), [], `${kind}: чужой ход`);
  }
});

test("ведущий: СЛ неизвестна — ссылка на карточку, кнопка остаётся на ней; игроку задачи нет", () => {
  for (const make of [(a) => { sick(a); return retchMsg(a, {}, null); }, (a) => { grab(a); return escapeMsg(a, "g1", {}, null); }]) {
    const a = setup(), m = make(a), [t] = tasks(m, gm, gmEnv());
    assert.deepEqual([t.log, t.buttons, t.field], [m.id, [], true]);
    assert.deepEqual(tasks(m), []);
    game.user = gm;
    try { const c = card(); onRender(m, c.root, gmEnv()); assert.equal(c.box.moved, false); } finally { game.user = me; }
  }
});

test("ведущий: кнопки уходят с карточки; сбой возвращает; оглушён, окаменел, использовано — задачи нет; два шёпота — одна", async () => {
  let a = setup(); sick(a); retchMsg(a);
  let m = retchMsg(a);
  assert.equal(collectTasks(feed, gm, gmEnv()).optional.length, 1);
  game.user = gm;
  try { const c = card(); onRender(m, c.root, gmEnv()); assert.equal(c.box.moved, true); } finally { game.user = me; }
  for (const s of ["stunned", "petrified"]) { a.states.add(s); assert.deepEqual(tasks(m, gm, gmEnv()), [], s); a.states.delete(s); }
  broken.add(m.id);
  assert.deepEqual(tasks(m, gm, gmEnv()), []);
  a = setup(); m = followMsg(a, { used: true });
  assert.deepEqual(tasks(m, gm, gmEnv()), []);
});

test("ведущий: карточка перерисована, когда кнопка ушла во вкладку и когда вернулась (игрок вошёл)", () => {
  const a = setup(), m = (sick(a), retchMsg(a)), drawn = [], was = { settings: game.settings, chat: ui.chat };
  game.user = gm; game.combat = combat;
  game.settings = { get: (_m, k) => (k === "turnSince" ? 100 : true) };
  globalThis.fromUuidSync = (u) => docs.get(u) ?? null;
  ui.chat = { element: { querySelector: () => ({}) }, updateMessage: (x) => drawn.push(x.id) };
  try {
    const t = context().table.optional;
    assert.deepEqual([t.map((x) => x.kind), drawn], [["retch"], [m.id]]);
    context();
    assert.equal(drawn.length, 1, "без изменений не перерисовываем");
    me.active = true;
    assert.deepEqual([context().table.optional, drawn], [[], [m.id, m.id]]);
  } finally {
    delete me.active; delete game.combat; game.user = me;
    game.settings = was.settings; ui.chat = was.chat; globalThis.fromUuidSync = () => null;
  }
});

test("шаблон: id записи журнала — this.log (голый log у Handlebars — помощник)", async () => {
  const { readFileSync } = await import("node:fs");
  assert.doesNotMatch(readFileSync(new URL("../templates/turn-tab.hbs", import.meta.url), "utf8"), /\{\{log\}\}/);
});
