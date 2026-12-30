// Вкладка «Ход», подэтап 2б: задача по карточке с шагами (заклинания, импульсы, действия, расходники), скрытие, нажатие, расход, Workbench.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.foundry = { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) }, utils: { debounce: (fn) => fn } };
globalThis.CONFIG = { PF2E: {}, ui: {} };
globalThis.HTMLElement = class {};
globalThis.MouseEvent = class { constructor(type, o) { Object.assign(this, o, { type }); } };
globalThis.document = { createElement: () => ({ addEventListener() {} }) };
let docs = {};
globalThis.fromUuidSync = (u) => docs[u] ?? null;
globalThis.game = { user: { id: "p", isGM: false }, i18n: { lang: "ru", localize: (k) => k, format: (k) => k }, messages: { get: () => null, contents: [] }, settings: { get: () => false }, users: [], modules: { get: () => null }, combats: [] };
const { cardOpen, consumed, stepsOf, cardCss, isStepCard, tasksOf, collectTasks, lastResult, broken, stale, CARD_STEPS, summoning } = await import("../scripts/turn-model.mjs");
const turnTab = await import("../scripts/turn-tab.mjs");
const { workbenchSpellDamage } = await import("../scripts/compat.mjs");
const { attackOf } = await import("../scripts/events.mjs");


const hooks = new Map();
globalThis.Hooks = {
  on: (name, fn) => { (hooks.get(name) ?? hooks.set(name, []).get(name)).push(fn); return fn; },
  off: (name, fn) => hooks.set(name, (hooks.get(name) ?? []).filter((f) => f !== fn)),
  callAll: (name, ...args) => (hooks.get(name) ?? []).forEach((f) => f(...args))
};

const MOD = "pf2e-automato";
const me = game.user;
let n = 0, feed = [];
const actor = { uuid: "Actor.a", name: "Амири", type: "character", getResource: () => ({ value: 2 }) };
const [CHOOSE, CONSUME, TEMPLATE, AREA, ATTACK, DAMAGE, BOX, MANEUVER, APPLY] = CARD_STEPS;
const BTN = { spell: '<button data-action="spell-attack"></button><button data-action="spell-damage"></button>', consume: '<div class="card-buttons"><button data-action="consume"></button></div>' };

const push = (m) => { feed.push(m); return m; };
const card = ({ content = BTN.spell, item = "bolt", type = "spell", mod, ctx = "spell-cast", casting, ...over } = {}) => push({
  id: `c${++n}`, author: { id: "p" }, timestamp: 500, actor, content, item: { name: item, type, uuid: `Actor.a.Item.${item}` },
  flags: { pf2e: { origin: { actor: actor.uuid, uuid: `Actor.a.Item.${item}` }, ...(ctx && { context: { type: ctx } }), ...(casting && { casting }) }, ...(mod && { [MOD]: mod }) }, ...over
});
const roll = (type, { item = "bolt", outcome = null, ...over } = {}) => push({
  id: `r${++n}`, author: { id: "p" }, timestamp: 600, actor, item: { name: item, type: "spell" }, content: "", isRerollable: true,
  rolls: [{ total: 17, options: {} }], flags: { pf2e: { context: { type, outcome, options: [] }, origin: { actor: actor.uuid, uuid: `Actor.a.Item.${item}` } } }, ...over
});

const btn = (sel, over = {}) => ({ sel, disabled: false, hidden: false, dataset: {}, textContent: ` ${sel} `, matches(s) { return s === this.sel; }, closest() { return this.hidden ? this : null; }, click() {}, dispatchEvent(e) { this.click(e); }, ...over });
const dom = (list) => ({ querySelectorAll: (s) => { const own = s.split(", "); return list.filter((b) => own.includes(b.sel) || s === b.sel); } });

const mkEnv = (over = {}) => ({
  t: (k, d) => (d ? `${k}${JSON.stringify(d)}` : k), turnSince: 100, metagame: { results: true, dcs: true }, feed: () => feed, turnKey: () => null,
  steps: () => [{ sel: DAMAGE, n: 0, action: "spell-damage", label: "Урон" }], workbenchSpell: () => false, mode: (k) => (k === "challenge" ? "auto" : "off"), ...over
});
const reset = () => { feed = []; docs = {}; broken.clear(); stale.clear(); };
const own = (over = {}) => saveEnv({ isActorOwner: (u) => u === "Actor.a", statLabel: (x) => x, attackOf, ...over });
const open = (m, env = mkEnv(), user = me) => cardOpen(m, user, env);
const task = (m, env = mkEnv()) => tasksOf(m, me, env).find((t) => t.type === "card") ?? null;

test("кандидат: своя карточка с шагами; чужая, ГМ, без кнопок, бросок, карточка Удара — нет", () => {
  reset();
  const m = card();
  assert.equal(open(m), true);
  assert.equal(open(m, mkEnv(), { id: "gm", isGM: true }), false);
  assert.equal(open({ ...m, author: { id: "x" } }), false);
  assert.equal(isStepCard(card({ content: "<p>текст</p>" })), false);
  assert.equal(isStepCard(card({ content: "<p>@Damage[1d6]</p>", ctx: null })), true);
  assert.equal(isStepCard(card({ content: "", mod: { use: { rule: { onUse: { apply: [{}] } } } } })), true);
  assert.equal(isStepCard(card({ content: "", mod: { castTargets: ["x"] } })), true);
  assert.equal(isStepCard(card({ content: '<button data-action="strike-damage"></button><a data-damage-roll></a>', ctx: null })), false);
  assert.equal(isStepCard(roll("attack-roll", { content: BTN.spell })), false);
});

test("закрыта: yielded, удержанная, до turnSince, broken, damaged, брошен урон", () => {
  reset();
  for (const m of [card({ mod: { use: { state: { yielded: true } } } }), card({ mod: { gate: { hold: true } } }), card({ mod: { damaged: true } }), card({ timestamp: 50 })]) {
    feed = [m];
    assert.equal(open(m), false);
  }
  reset();
  const m = card();
  broken.add(m.id);
  assert.equal(open(m), false);
  broken.clear();
  roll("attack-roll");
  assert.equal(open(m), true);
  roll("damage-roll");
  assert.equal(open(m), false);
});

test("ход: act и turnAt; чужой ход и удалённый бой — закрыто; в бою новая карточка не закрывает, вне боя закрывает", () => {
  reset();
  const now = mkEnv({ turnKey: () => "c1:1:0" });
  const acted = card({ mod: { act: { turn: "c1:1:0" } } }), stamped = card({ mod: { turnAt: "c1:1:0" }, item: "potion" });
  assert.deepEqual([open(acted, now), open(stamped, now)], [true, true]);
  assert.deepEqual([open(acted, mkEnv({ turnKey: () => "c1:1:1" })), open(stamped, mkEnv({ turnKey: () => "c1:1:1" }))], [false, false]);
  assert.deepEqual([open(acted), open(stamped)], [false, false], "бой удалён — не открывается снова");
  assert.equal(open(card({ item: "x" }), now), false, "в бою без штампа");
  reset();
  const first = card(), second = card({ item: "other" });
  assert.deepEqual([open(first), open(second)], [false, true]);
});

test("расход: текст, бросок лечения, свиток (другой uuid) — израсходовано; повторная карточка, урон из описания — нет", () => {
  const potion = (over) => card({ content: BTN.consume, item: "potion", type: "consumable", ctx: null, ...over });
  for (const after of [
    () => card({ content: "выпил", item: "potion", ctx: null }),
    () => card({ content: "8", item: "potion", ctx: null, rolls: [{ total: 8 }] })
  ]) {
    reset();
    const m = potion();
    m.item.system = { damage: {} };
    card({ content: '<span><a class="inline-check" data-pf2-check="fortitude"></a></span>', item: "potion", ctx: null });
    assert.equal(consumed(m, mkEnv()), false, "репост @Check — не расход");
    after();
    assert.equal(consumed(m, mkEnv()), true);
    assert.equal(open(m), true, "чат расходования карточку не закрывает");
  }
  reset();
  const m = potion();
  potion();
  roll("damage-roll", { item: "potion" });
  assert.equal(consumed(m, mkEnv()), false);
  reset();
  const scroll = card({ content: BTN.consume, item: "scroll", ctx: null, item_: null });
  scroll.item = { name: "Свиток", type: "consumable", system: { spell: { _id: "S1" } } };
  card({ item: "fireball", casting: { embeddedSpell: { _id: "S2" } } });
  assert.equal(consumed(scroll, mkEnv()), false);
  card({ item: "heal", casting: { embeddedSpell: { _id: "S1" } } });
  assert.equal(consumed(scroll, mkEnv()), true);
  // задача: «Использовать» ушла, урон из описания остался
  const env = mkEnv({ turnKey: () => "c1:1:0", steps: () => [{ sel: CONSUME, n: 0, action: "consume", label: "Использовать" }, { sel: BOX, n: 0, action: null, label: "Урон" }] });
  scroll.flags[MOD] = { turnAt: "c1:1:0" };
  assert.deepEqual(task(scroll, env).steps.map((s) => s.sel), [BOX]);
});

test("stepsOf: hidden и disabled не берутся, номер — среди всех совпадений, data-action, порядок DOM", () => {
  const list = [btn(ATTACK, { hidden: true, dataset: { action: "spell-attack" } }), btn(ATTACK, { dataset: { action: "spell-attack-2" } }), btn(DAMAGE, { disabled: true }), btn(BOX)];
  assert.deepEqual(stepsOf(dom(list)), [{ sel: ATTACK, n: 1, action: "spell-attack-2", label: ATTACK }, { sel: BOX, n: 0, action: null, label: BOX }]);
});

test("виды карточек критерия: число действий, атака, область, импульс, манёвр, применить, расходник — задача с кнопками; не в логе — тоже", () => {
  const kinds = [
    [{ mod: { castTargets: ["t"] }, content: "" }, CHOOSE], [{}, ATTACK], [{ content: '<button data-action="spell-template"></button>' }, TEMPLATE],
    [{ content: "<a data-effect-area></a>", type: "feat", ctx: null }, AREA], [{ content: "<a data-damage-roll></a>", type: "feat", ctx: null }, BOX],
    [{}, MANEUVER], [{ content: "", mod: { use: { rule: { onUse: { apply: [{}] } } } } }, APPLY], [{ content: BTN.consume, type: "consumable", ctx: null }, CONSUME]
  ];
  for (const [over, sel] of kinds) {
    reset();
    const m = card(over), env = mkEnv({ steps: () => [{ sel, n: 0, action: null, label: "x" }] });
    assert.deepEqual(task(m, env).steps.map((s) => s.sel), [sel], sel);
    assert.equal(task(m, mkEnv({ steps: () => null })).steps, null);
    assert.equal(task(m, mkEnv({ steps: () => [] })), null);
    assert.equal(collectTasks(feed, me, env).now.type, "card");
  }
});

const saveMsg = (state = {}) => card({
  content: BTN.spell, item: "fireball",
  mod: { use: { v: 1, kind: "use", confidence: "high", rule: { v: 1, onUse: { targets: "selected", challenge: { statistic: "reflex", dc: { value: 20 }, byDegree: {} } } }, createdAt: 500, dc: 20, actor: "Actor.a", item: { name: "Шар" }, targets: [{ key: "g", uuid: "Token.g", name: "Гоблин" }], state } }
});
const saveEnv = (over = {}) => Object.assign(mkEnv({ steps: () => [] }), {
  now: 1_000_000, resumeMinutes: 30, groups: () => [], toolbelt: false, activeGM: true, tokenName: (k) => `tok-${k}`, isOwner: () => false, isActorOwner: () => true,
  isPc: () => false, isActorPc: () => true, actorOf: (k) => `Actor.${k}`, sourceName: () => "Амири", checkDc: () => 18, hasCombat: () => true, currentCombat: () => null,
  tbList: () => null, seesAttacker: () => true, statLabel: (s) => s, conditionLabel: (s) => s, uuidName: () => null, ...over
});

test("ожидание испытаний — из модели, и при пустых шагах; цели Toolbelt; скрытое имя не выдано; challenge=off — нет", () => {
  reset();
  const m = saveMsg();
  assert.deepEqual(task(m, saveEnv()).waiting.map((w) => w.name), ["Гоблин"]);
  assert.equal(task(m, saveEnv({ mode: () => "off" })), null);
  assert.deepEqual(task(m, saveEnv({ tbList: () => [{ id: "o", uuid: "Token.o", name: "Орк" }] })).waiting.map((w) => w.name), ["Орк"]);
  game.pf2e = { settings: { tokens: { nameVisibility: true } } };
  docs["Token.g"] = { name: "Гоблин", playersCanSeeName: false, actor: {} };
  assert.deepEqual(task(m, saveEnv()).waiting.map((w) => w.name), ["PF2E_AUTOMATO.reactions.unknown"]);
  delete game.pf2e;
  m.flags[MOD].use.state = { challenge: { results: { g: { degree: 1, total: 9 } } } };
  assert.equal(task(m, saveEnv()), null, "итоги есть, шагов нет");
});

test("атака заклинанием: строка и переброс в задаче; строка итога при любом исходе и с уроном", () => {
  reset();
  const m = card(), hit = roll("attack-roll", { outcome: "success" });
  const t = task(m);
  assert.deepEqual([t.rerollId, t.reroll, t.line.includes("strike.hit")], [hit.id, 2, true]);
  assert.equal(lastResult(me, own()).degree, "success");
  const miss = roll("attack-roll", { outcome: "failure" });
  assert.equal(lastResult(me, own()).degree, "failure");
});

test("cardCss: каждый селектор и ссылка только при доступной кнопке; расход снимает скрытие только с «Использовать»", () => {
  const css = cardCss();
  for (const s of CARD_STEPS) assert.ok(css.includes(s), s);
  assert.ok(css.includes(`.paf-turn-card:not(.paf-turn-consumed) ${CONSUME}`));
  assert.ok(css.includes(":has(") && css.includes(":not(:disabled)"));
});

test("Workbench: \"no\" и значения настройки, время «1 to 3» и реакция, пустой урон, атака со спасброском", () => {
  const before = { modules: game.modules, settings: game.settings };
  const set = { autoRollDamageAllow: "players", autoRollDamageForSpellAttack: true, autoRollDamageForSpellWhenNotAnAttack: "no" };
  game.modules = { get: () => ({ active: true }) };
  game.settings = { get: (_s, k) => set[k] };
  const msg = ({ time = "2", damage = { a: {} }, attack = false, save = false } = {}) => ({ flags: { pf2e: { casting: {} } }, item: { type: "spell", traits: new Set(attack ? ["attack"] : []), system: { time: { value: time }, damage, defense: save ? { save: {} } : null } } });
  const with_ = (v, m) => { set.autoRollDamageForSpellWhenNotAnAttack = v; return workbenchSpellDamage(m); };
  assert.equal(with_("no", msg()), false);
  assert.deepEqual([with_("saveSpell", msg({ save: true })), with_("saveSpell", msg())], [true, false]);
  assert.deepEqual([with_("nonSaveSpell", msg()), with_("nonSaveSpell", msg({ save: true }))], [true, false]);
  assert.equal(with_("anySpell", msg({ time: "1 to 3" })), true);
  assert.equal(with_("anySpell", msg({ time: "reaction" })), false);
  assert.equal(with_("anySpell", msg({ damage: {} })), false);
  assert.equal(workbenchSpellDamage(msg({ attack: true })), true);
  assert.equal(workbenchSpellDamage(msg({ attack: true, save: true })), false);
  set.autoRollDamageAllow = "none";
  assert.equal(workbenchSpellDamage(msg({ attack: true })), false);
  Object.assign(game, before);
});

// ---- turn-tab: клиент игрока ----
const redrawn = [], warns = [], logs = new Map();
let hiddenIds = [], apps = new Map();
const client = () => {
  Object.assign(game, { messages: { get contents() { return feed; }, get: (id) => feed.find((m) => m.id === id) }, users: { activeGM: null }, combats: [], settings: { get: (_s, k) => (k === "turnSince" ? 100 : false) } });
  globalThis.ui = {
    notifications: { warn: (w) => warns.push(w) }, sidebar: { expanded: false }, pafTurn: { render() {} }, windows: {},
    chat: {
      element: {
        querySelector: (sel) => { const id = sel.match(/data-message-id="([^"]+)"/)[1]; return logs.get(id) ?? { querySelectorAll: () => [] }; },
        querySelectorAll: () => hiddenIds.map((id) => ({ closest: () => ({ dataset: { messageId: id } }) }))
      },
      updateMessage: (m) => redrawn.push(m.id)
    }
  };
  foundry.applications = { instances: apps, api: { HandlebarsApplicationMixin: (C) => C }, sidebar: { AbstractSidebarTab: class {}, Sidebar: { TABS: { chat: {} } } } };
};
client();
turnTab.init({ attackOf });
turnTab.ready();

/** Прогнать нажатие на поддельных таймерах. */
async function run(t, promise, ms, during) {
  let end = false;
  promise.then(() => { end = true; });
  for (let at = 0; at < ms && !end; at += 500) { during?.(at); t.mock.timers.tick(500); await new Promise((r) => setImmediate(r)); }
  await promise;
}

test("нажатие: след — успех; отказ и окно — отмена; второе подряд пустое или нет кнопки — broken; модификаторы клика", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  client(); reset(); warns.length = 0;
  const m = card();
  const clicks = [];
  let onClick = () => {};
  const b = btn(DAMAGE, { dataset: { action: "spell-damage" }, click: (e) => { clicks.push(e); onClick(); } });
  logs.set(m.id, dom([b]));
  const step = { sel: DAMAGE, n: 0, action: "spell-damage" }, go = (ms = 20_000, during, ev) => run(t, turnTab.press({ messageId: m.id }, step, ev), ms, during);
  await go(20_000, (at) => at === 2000 && Hooks.callAll("updateChatMessage", m, {}), { altKey: true });
  assert.deepEqual([clicks[0].type, clicks[0].altKey, broken.has(m.id)], ["click", true, false]);
  // окно открыли и закрыли; окно, открытое до нажатия; предупреждение — ни разу не сбой, сколько ни жми
  await go(60_000, (at) => (at < 30_000 ? apps.set("w", {}) : apps.delete("w")));
  apps.set("old", new (class DialogV2 {})());   // окно числа действий, открытое до нажатия
  await go(); await go();
  apps.clear();
  apps.set("core", new (class Sidebar {})());   // постоянное приложение ядра — не окно: пустые нажатия всё равно ведут к сбою
  const warn = ui.notifications.warn;
  onClick = () => ui.notifications.warn("нет цели");
  await go(); await go();
  assert.equal(ui.notifications.warn, warn, "предупреждения восстановлены");
  assert.deepEqual([broken.has(m.id), warns.length], [false, 2]);
  onClick = () => {};
  warns.length = 0; redrawn.length = 0;
  await go();
  assert.deepEqual([broken.has(m.id), warns.length], [false, 0], "первое пустое — не сбой");
  await go();
  assert.deepEqual([broken.has(m.id), warns.length, redrawn], [true, 1, [m.id]]);
  assert.equal(open(m), false);
  broken.clear();
  await turnTab.press({ messageId: m.id }, { ...step, action: "spell-attack" });
  assert.equal(broken.has(m.id), true);
  logs.clear();
});

test("призыв: шаг карточки, пока есть кого призывать; выбор клетки, долгий и отменённый, — не сбой", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  client(); reset();
  let left = 2, active = false;
  Object.assign(summoning, { left: () => left, active: () => active });
  try {
    const m = card({ content: "<p>Призыв</p>" });
    assert.equal(isStepCard(m), true);
    left = 0;
    assert.equal(isStepCard(m), false);
    left = 2;
    const clicks = [], button = { dataset: {}, dispatchEvent: (e) => { clicks.push(e); active = true; } };
    logs.set(m.id, { querySelectorAll: () => [button], querySelector: () => null });
    const step = { sel: "[data-af-summon]", n: 0, action: null };
    for (let i = 0; i < 2; i++) await run(t, turnTab.press({ messageId: m.id }, step, { altKey: true }), 60_000, (at) => { if (at === 30_000) active = false; });
    assert.deepEqual([clicks.length, clicks[0].altKey, broken.has(m.id)], [2, true, false]);
    // призыв упал после окна выбора — кнопка возвращается на карточку с первого нажатия
    summoning.failed = () => true;
    await run(t, turnTab.press({ messageId: m.id }, step), 60_000, (at) => { if (at === 2000) active = false; });
    assert.equal(broken.has(m.id), true);
  } finally { Object.assign(summoning, { left: () => 0, active: () => false, failed: () => false }); logs.clear(); }
});

test("только спасбросок: кандидат, строки ожидания; после итогов задачи нет", () => {
  reset();
  const m = saveMsg();
  m.content = '<button data-action="spell-save"></button>';
  assert.equal(isStepCard(m), true);
  assert.equal(task(m, saveEnv({ steps: () => null })).waiting.length, 1);
  m.flags[MOD].use.state = { challenge: { results: { g: { degree: 1, total: 9 } } } };
  assert.equal(task(m, saveEnv({ steps: () => null })), null, "не в логе и ждать нечего");
});

test("вне боя: карточка до боя и карточка, лежавшая в логе при загрузке, закрыты; в бою штамп сильнее", () => {
  reset();
  const m = card();
  assert.equal(open(m), true);
  stale.add(m.id);
  assert.equal(open(m), false);
  m.flags[MOD] = { turnAt: "c1:1:0" };
  assert.equal(open(m, mkEnv({ turnKey: () => "c1:1:0" })), true);
  reset();
  const before = card();
  roll("attack-roll", { actor: { uuid: "Actor.b" }, flags: { pf2e: { context: { type: "attack-roll" } }, [MOD]: { act: { turn: "c1:1:0" } } } });
  assert.equal(open(before), false, "после боя не открывается");
});

test("переброс атаки заклинанием: строка итога не дублирует кнопку задачи; один переброс за раз", async () => {
  client(); reset();
  const m = card(), hit = roll("attack-roll", { outcome: "failure" });
  game.pf2e = { settings: { metagame: { results: true } } };
  Hooks.callAll("createChatMessage", hit);
  logs.set(m.id, dom([btn(ATTACK)]));
  const tab = new CONFIG.ui.pafTurn(), ctx = await tab._prepareContext();
  assert.deepEqual([ctx.now.rerollId, ctx.result], [hit.id, null]);
  let calls = 0, release;
  game.pf2e.Check = { rerollFromMessage: () => { calls++; return new Promise((r) => { release = r; }); } };
  tab.element = {};
  const Base = Object.getPrototypeOf(CONFIG.ui.pafTurn.prototype);
  Base._onRender = async () => {};
  await tab._onRender({}, {});
  const button = { dataset: { turn: "reroll", id: ctx.now.id }, disabled: false };
  tab.element.onclick({ target: { closest: () => button } });
  tab.element.onclick({ target: { closest: () => button } });
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 1);
  release?.();
  delete game.pf2e; logs.clear();
});

test("перерисовка: только скрытые и открытые; изменённую карточку не рисуем второй раз", () => {
  client(); reset();
  const closed = card({ item: "used", mod: { damaged: true } }), m = card();
  redrawn.length = 0;
  Hooks.callAll("createChatMessage", { actor, flags: {} });
  assert.ok(redrawn.includes(m.id), "открытой пора получить скрытие");
  assert.ok(!redrawn.includes(closed.id));
  redrawn.length = 0;
  Hooks.callAll("updateChatMessage", m, {});
  assert.ok(!redrawn.includes(m.id));
});

test("бросок урона отмечает свою последнюю карточку того же предмета", async () => {
  client(); reset();
  const flags = [], own = { canUserModify: () => true };
  card({ ...own, setFlag: async () => flags.push("old") });
  card({ ...own, setFlag: async () => flags.push("new") });
  const d = roll("damage-roll");
  Hooks.callAll("createChatMessage", { ...d, isAuthor: true });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(flags, ["new"]);
});

test("перерисовка: ход, удаление боя, сообщение актёра; карточка с уже стоящим скрытием — даже без предмета", () => {
  client(); reset();
  const gone = card({ item: "gone" }), m = card();
  gone.item = null;
  hiddenIds = [gone.id];
  for (const [h, ...args] of [["updateCombat", { started: false }, { turn: 1 }], ["deleteCombat", { id: "c1" }], ["createChatMessage", { actor, flags: {} }]]) {
    redrawn.length = 0;
    Hooks.callAll(h, ...args);
    assert.ok(redrawn.includes(m.id) && redrawn.includes(gone.id), h);
  }
  hiddenIds = [];
});

test("карточка игрока: класс скрытия и ссылка; расход снимает скрытие «Использовать»; turnAt в preCreate", () => {
  client(); reset();
  const m = card({ content: BTN.consume, item: "potion", type: "consumable", ctx: null });
  const cls = [], added = [];
  const content = { classList: { add: (c) => cls.push(c) }, querySelector: () => null, append: (x) => added.push(x) };
  const root = Object.assign(new HTMLElement(), { querySelector: (s) => (s === ".message-content" ? content : null), querySelectorAll: () => [], classList: { add: (c) => cls.push(c) } });
  turnTab.onRender(m, root, mkEnv());
  assert.deepEqual([cls, added.length], [["paf-turn-card"], 1]);
  card({ content: "выпил", item: "potion", ctx: null });
  cls.length = 0;
  turnTab.onRender(m, root, mkEnv());
  assert.deepEqual(cls, ["paf-turn-card", "paf-turn-consumed"]);
  const src = [], pre = () => Hooks.callAll("preCreateChatMessage", { ...m, updateSource: (x) => src.push(x) });
  pre();
  assert.deepEqual(src, [], "вне боя штампа нет");
  game.combats = [{ id: "c1", round: 2, turn: 0, started: true, combatants: [{ actor }] }];
  pre();
  assert.deepEqual(src, [{ "flags.pf2e-automato.turnAt": "c1:2:0" }]);
});

const dmg = (total, over = {}) => roll("damage-roll", { rolls: [{ total, instances: [{ type: "slashing" }] }], ...over });
const check = (type, outcome, over = {}) => push({
  id: `k${++n}`, author: { id: "p" }, timestamp: 700, actor, content: "", rolls: [{ total: 15 }],
  flags: { pf2e: { context: { type, outcome, options: ["check:statistic:athletics"] } } }, ...over
});
const last = (env = own()) => lastResult(me, env);
const GM = { id: "gm", isGM: true };
const degreeKey = (d, group = "Check") => `PF2E.Check.Result.Degree.${group}.${d}`;

test("итог: попадание → урон — один блок с обоими; крит; урон без атаки и лечение", () => {
  reset();
  const hit = roll("attack-roll", { outcome: "success" });
  assert.deepEqual([last().name, last().kind, last().total, last().degreeLabel, last().dmg], ["bolt", "PF2E.SpellAttackLabel", 17, degreeKey("success", "Attack"), undefined]);
  const d = dmg(18);
  assert.deepEqual([last().messageId, last().attackId, last().rollId, last().total, last().dmg], [d.id, hit.id, null, 17, { label: "PF2E.DamageLabel", total: 18, type: "slashing" }]);
  dmg(5);
  assert.deepEqual([last().attackId, last().dmg.total], [hit.id, 5], "повторный урон — той же атаки");
  card();
  dmg(6);
  assert.deepEqual([last().attackId, last().total, last().kind, last().dmg], [undefined, 6, "PF2E.DamageLabel slashing", undefined], "после новой карточки прежняя атака не клеится");
  reset();
  roll("attack-roll", { outcome: "criticalSuccess" });
  assert.equal(last().degreeLabel, degreeKey("criticalSuccess", "Attack"));
  dmg(8, { rolls: [{ total: 8, kinds: new Set(["healing"]) }], flags: { pf2e: { context: { type: "damage-roll" }, origin: { uuid: "Actor.a.Item.heal" } } } });
  assert.deepEqual([last().total, last().kind], [8, "PF2E.TraitHealing"]);
});

test("итог: проверки и спасбросок вне карточек; скрытые степени и blind; свой актёр у ведущего, чужое и невидимое — нет", () => {
  reset();
  for (const [type, kind] of [["saving-throw", "PF2E.SavingThrow"], ["skill-check", "turn.tab.kind.skill"], ["perception-check", "turn.tab.kind.check"]]) {
    check(type, "success", { item: null });
    assert.deepEqual([last().name, last().kind, last().total, last().degreeLabel], ["athletics", kind, 15, degreeKey("success")], type);
  }
  check("flat-check", "failure", { item: null });
  assert.deepEqual([last().name, last().kind], ["PF2E.FlatCheck", null]);
  check("skill-check", "success", { author: GM });
  check("skill-check", "failure", { author: GM, actor: { uuid: "Actor.orc" } });
  check("skill-check", "failure", { author: GM, visible: true, isContentVisible: false, whisper: ["gm"] });
  check("skill-check", "failure", { author: { id: "other" } });
  assert.equal(last().degree, "success");
  assert.deepEqual([last(own({ metagame: { results: false } })).degree, last(own({ metagame: { results: false } })).total], [null, 15]);
  check("skill-check", "success", { blind: true, isContentVisible: false });
  assert.deepEqual([last().degree, last().degreeLabel, last().total], [null, null, "?"]);
});

test("итог: цели своего заклинания — когда записаны; имена и степени скрываются; держится после смены хода", () => {
  reset();
  check("skill-check", "success");
  const m = saveMsg();
  m.flags[MOD].use.item = { name: "Разряд" };
  assert.equal(last(), null, "кастовал — прежний итог ушёл, нового ещё нет");
  m.flags[MOD].use.state = { challenge: { results: { g: { degree: 2, total: 22 } } } };
  const line = last(own({ turnKey: () => "c1:9:9" }));
  assert.deepEqual([line.name, line.list], ["Разряд", [{ name: "Гоблин", degree: "success", degreeLabel: degreeKey("success") }]]);
  assert.deepEqual(last(own({ metagame: { results: false } })).list, [{ name: "Гоблин", degree: null, degreeLabel: null }]);
  game.pf2e = { settings: { tokens: { nameVisibility: true } } };
  docs["Token.g"] = { name: "Гоблин", playersCanSeeName: false, actor: {} };
  assert.equal(last().list[0].name, "PF2E_AUTOMATO.reactions.unknown");
  delete game.pf2e;
});

test("итог: спасбросок по чужой карточке — из записи модуля; Toolbelt — по времени записи", () => {
  reset();
  const m = saveMsg();
  m.author = GM; m.actor = { uuid: "Actor.orc" };
  const save = check("saving-throw", "failure");
  m.flags[MOD].use.state = { challenge: { results: { g: { degree: 2, total: 22, rollMessageId: save.id } } } };
  assert.deepEqual([last().degree, last().total, last().rollId], ["success", 22, save.id]);
  m.flags[MOD].use.state = { challenge: { results: { g: { degree: 1, total: 9, rollMessageId: null, after: save.id } } } };
  const env = own({ isOwner: () => true });
  assert.deepEqual([last(env).key, last(env).degree], ["g", "failure"]);
  check("skill-check", "success", { timestamp: 1 });
  assert.equal(last(env).degree, "success", "следующее действие новее записи Toolbelt");
});

test("вкладка: итог восстанавливается из лога без хуков; атаку, которую держит задача, не дублирует", async () => {
  client(); reset();
  game.pf2e = { settings: { metagame: { results: true } } };
  check("skill-check", "success", { isRerollable: false });
  const tab = new CONFIG.ui.pafTurn();
  assert.equal((await tab._prepareContext()).result.degree, "success");
  const m = card(); roll("attack-roll", { outcome: "success" });
  logs.set(m.id, dom([btn(DAMAGE)]));
  const ctx = await tab._prepareContext();
  assert.deepEqual([ctx.now.messageId, ctx.result], [m.id, null]);
  delete game.pf2e; logs.clear();
});

test("итог: урон по своей карточке с испытанием — вместе со списком целей", () => {
  reset();
  const m = saveMsg();
  m.flags[MOD].use.item = { name: "Шар" };
  m.flags[MOD].use.state = { challenge: { results: { g: { degree: 1, total: 9 } } } };
  const d = dmg(20, { item: { name: "fireball", type: "spell" }, flags: { pf2e: { context: { type: "damage-roll" }, origin: { uuid: "Actor.a.Item.fireball" } } } });
  const line = last();
  assert.deepEqual([line.messageId, line.name, line.list.length, line.dmg.total], [d.id, "Шар", 1, 20]);
});

test("итог: удалённый токен при скрытых именах; ошибка в сообщении — блока нет; инициатива и снятие продолжительного урона не в счёт", () => {
  reset();
  const m = saveMsg();
  m.flags[MOD].use.state = { challenge: { results: { g: { degree: 2, total: 22 } } } };
  game.pf2e = { settings: { tokens: { nameVisibility: true } } };
  assert.equal(last().list[0].name, "PF2E_AUTOMATO.reactions.unknown");
  delete game.pf2e;
  check("initiative", null);
  check("perception-check", null, { flags: { core: { initiativeRoll: true }, pf2e: { context: { type: "perception-check" } } } });
  check("flat-check", "success", { item: { type: "condition" } });
  check("flat-check", "success", { flags: { pf2e: { context: { type: "flat-check", options: ["item:slug:persistent-damage"] } } } });
  assert.equal(last().list.length, 1);
  const error = console.error; console.error = () => {};
  try { assert.equal(last(own({ statLabel: () => { throw new Error("boom"); }, feed: () => { throw new Error("boom"); } })), null); }
  finally { console.error = error; }
});

test("вкладка: список целей виден, когда задача карточки его не показывает", async () => {
  client(); reset();
  game.pf2e = { settings: { metagame: { results: true } } };
  const m = saveMsg();
  m.flags[MOD].use.state = { challenge: { results: { g: { degree: 1, total: 9 } } } };
  logs.set(m.id, dom([btn(DAMAGE)]));
  const ctx = await new CONFIG.ui.pafTurn()._prepareContext();
  assert.deepEqual([ctx.now?.messageId, ctx.now?.waiting.length, ctx.result?.list.length], [m.id, 0, 1]);
  delete game.pf2e; logs.clear();
});

test("Toolbelt: в записи итога — последнее сообщение ленты на момент записи, не часы ГМа", async () => {
  const { recordToolbeltResult } = await import("../scripts/saves.mjs");
  const was = game.messages;
  let written;
  const m = { id: "card", flags: { [MOD]: { use: { rule: { onUse: { challenge: { statistic: "reflex" } } }, targets: [], state: {} } } }, update: async (x) => { written = Object.values(x)[0]; } };
  game.messages = { contents: [m, { id: "tail" }], get: () => m };
  try { await recordToolbeltResult("card", "g", { degree: 2, total: 20 }); }
  finally { game.messages = was; }
  assert.deepEqual([written.after, written.at], ["tail", undefined]);
});
