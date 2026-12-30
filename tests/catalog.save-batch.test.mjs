// Пачка точных правил спасбросков. EXPECT составлена по официальному тексту (descEn), а не выгружена из каталога:
// спасбросок, basic, степень -> состояния/значения/сроки/урон. Заметки в таблице — только "note".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

globalThis.game ??= {};
globalThis.foundry ??= { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) }, utils: { deepClone: (o) => structuredClone(o), getProperty: (o, p) => p.split(".").reduce((x, k) => x?.[k], o) } };
globalThis.CONFIG ??= { PF2E: {} };
const rules = await import("../scripts/rules.mjs");
const { ruleToForm, formToRule } = await import("../scripts/sheet.mjs");

const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const cat = json("../rules/catalog.json"), model = json("../rules/catalog.model.json");
rules.initCatalog([model, cat], json("../rules/labels.json"));
const uuid = (id) => (id.startsWith("Compendium.") ? id : `Compendium.pf2e.spells-srd.Item.${id}`);
const ruleOf = (id) => cat.bySource[uuid(id)] ?? model.bySource[uuid(id)];

/* ---------- сводка правила строками ---------- */
const UNIT = { rounds: "r", minutes: "m", hours: "h", days: "d" };
const dur = (d) => (d ? ` ${d.value}${UNIT[d.unit]}${d.expiry ? `:${d.expiry}` : ""}${d.of === "target" ? ":target" : ""}` : "");
function step(s) {
  const when = s.when ? ` if ${JSON.stringify(s.when)}` : "", rank = s.rank ? ` rank${JSON.stringify(s.rank)}` : "";
  const what = s.note ? "note"
    : s.condition ? `${s.condition.slug}${s.condition.value ? ` ${s.condition.value}` : ""}`
    : s.damage ? `damage ${s.damage.formula} ${s.damage.damageType}`
    : s.persistent ? `persistent ${s.persistent.formula} ${s.persistent.damageType}`
    : s.move ? `${s.move.mode} ${s.move.distance}`
    : s.effect?.mods ? s.effect.mods.map((m) => (m.speed ? `speed ${m.speed.type} ${m.speed.value}` : `${m.bonus.target} ${m.bonus.type} ${m.bonus.value}`)).join(",")
    : `effect ${s.effect.uuid.split(".").pop()}${s.choice ? `:${s.choice}` : ""}`;
  return what + dur(s.duration) + (s.escape ? " escape" : "") + (s.sustain ? " sustain" : "") + rank + when;
}
const DEG = { criticalSuccess: "cs", success: "s", failure: "f", criticalFailure: "cf" };
const degrees = (b = {}) => Object.fromEntries(Object.entries(b).map(([k, v]) => [DEG[k], v.map(step)]));
const save = (c) => c && {
  save: c.statistic + (c.basic ? " basic" : ""), ...(c.damage && { dmg: `${c.damage.formula} ${c.damage.damageType}` }),
  ...(c.when && { when: JSON.stringify(c.when) }), ...(c.immunity && { immune: dur(c.immunity.duration).trim() + (c.immunity.degrees ? " " + c.immunity.degrees.join() : "") }),
  ...degrees(c.byDegree)
};
function summary(rule) {
  const u = rule.onUse, z = u.zone;
  return {
    targets: u.targets, ...(u.challenge && save(u.challenge)),
    ...(u.check && { check: `${u.check.statistic} vs ${u.check.vs.defense}`, ...degrees(u.check.byDegree) }),
    ...(u.apply?.length && { apply: u.apply.map(step) }),
    ...(z && { zone: [z.condition?.slug ?? "", ...Object.entries(z.duration ?? {}).map(([k, v]) => `${k}=${v}`), ...(z.follow === false ? ["static"] : [])].filter(Boolean), ...(z.triggers && { triggers: z.triggers.map((t) => ({ on: t.on, per: t.per ?? null, ...save(t.challenge) })) }) }),
    ...(rule.onEvent && { events: rule.onEvent.map((e) => ({ on: `${e.on} ${e.side} ${e.range}ft/${e.per}`, ...save(e.challenge) })) })
  };
}

/* ---------- ожидания по тексту ---------- */
const sel = "selected", area = "area";
const LARGE = '[{"lte":["target:size",3]}]';
const pull = ['pull 10 if [{"not":"origin:item:cast:actions:2"}]', 'pull 20 if ["origin:item:cast:actions:2"]'];
const byRank = ['dazzled 1r rank{"max":8}', 'blinded 1r rank{"min":9}'];
const sand = { save: "reflex", f: ["dazzled 1m", "note"], cf: ["dazzled 1m", "note"] };
const gust = (cf) => ({ save: "fortitude", when: LARGE, s: ["note"], f: ["prone", "note"], cf });
const acid = { save: "reflex basic", dmg: "8d6 acid", cf: ["persistent 1d6 acid"] };
const parch = (n, d) => [`saving-throw status ${n},attack-roll status ${n},skill-check status ${n},perception status ${n} ${d}`, `ac status ${n} ${d}`];
const later = (extra = {}) => ({ targets: "self", apply: ["note"], ...extra });

const EXPECT = {
  "noxious-vapors": ["1meVElIu1CEVYWkv", { targets: area, save: "fortitude basic", cf: ["sickened 1"], zone: ["concealed", "rounds=1", "static"] }],
  "debilitating-terror": ["AzTFMy9E9HQcLNRg", { targets: sel, save: "will", s: ["effect sipLHLOyS7sQ0KQV"], f: ["note"], cf: ["stunned 1", "note"] }],
  "waking-nightmare": ["DU5daB09xwfE1y38", { targets: sel, save: "will", s: ["frightened 1", "note"], f: ["frightened 2", "note"], cf: ["frightened 3", "note"] }],
  "gravitational-pull": ["F1fQC9SarAkjNxpP", { targets: sel, save: "fortitude", f: pull, cf: [...pull, "prone"] }],
  "scouring-sand": ["HGmBY8KjgLV97nUp", { targets: area, ...sand, zone: ["until=next-turn-end", "rounds=10", "sustainMax=10"], triggers: [{ on: "turn-end", per: null, ...sand }] }],
  "chastising-retort": ["JkyUu62rLxcNT4K9", { targets: sel, save: "will", f: ["stupefied 1 1d4r"], cf: ["stupefied 2 1d4r"] }],
  "charming-push": ["KMFRKzNCq7hVNH7H", { targets: sel, save: "will", s: ["effect 4tLmwa9cTzsYERi3"], f: ["note"], cf: ["stunned 1", "note"] }],
  "tether": ["MVrxZarUTnJxAUN8", { targets: sel, save: "reflex", s: ["speed circumstance -5 1m", "note"], f: ["speed circumstance -10 1m escape", "note"], cf: ["immobilized 1m escape"] }],
  "pied-piping": ["Um0aaJotqMKGmAlR", { targets: sel, save: "will", immune: "1d", s: ["fascinated 1m"], f: ["fascinated 1m", "note"], cf: ["controlled 1m", "note"] }],
  "scramble-body": ["XcMObj2p9nIBp53b", { targets: sel, save: "fortitude", f: ["sickened 1"], cf: ["sickened 2", "slowed 1", "note"] }],
  "appearance-of-wealth": ["ZeftDoh0nFAXBAWY", { targets: sel, save: "will", s: ["note"], f: ["fascinated 1m sustain", "note"], cf: ["fascinated 1m sustain", "note"] }],
  "anchoring-air": ["bCZP8N2C41gF10G2", { targets: sel, save: "reflex", s: ["effect dIk087Q4V9pS4eMe:success 0r:turn-end:target"], f: ["effect dIk087Q4V9pS4eMe:failure 0r:turn-end:target"], cf: ["effect dIk087Q4V9pS4eMe:failure 0r:turn-end:target", "immobilized 1r:turn-start:target"] }],
  "sea-surge": ["cf7Jkm39uEjUFtHt", { targets: sel, save: "fortitude", when: LARGE, f: ["prone", "note"], cf: ["push 20", "prone", "damage 3d6 bludgeoning"], apply: ["note"] }],
  "shockwave": ["dgCH2E0gMLMUgyFl", { targets: area, save: "reflex", s: ["off-guard 1r:turn-start:target"], f: ["prone"], cf: ["prone", "damage 1d6 bludgeoning"], apply: ["note"] }],
  "gust-of-wind": ["g8QqHpv2CWDwmIm1", { targets: area, ...gust(["push 30", "prone", "damage 2d6 bludgeoning"]), zone: ["until=next-turn-end", "rounds=1"], triggers: [{ on: "enter", per: null, ...gust(["prone", "damage 2d6 bludgeoning", "note"]) }] }],
  "slime-spit": ["hWtB81P2KGzGHKAJ", { targets: sel, save: "reflex", s: ["dazzled 1r", "note"], f: ["dazzled 1r:turn-end"], cf: ["blinded 1r", "dazzled", "note"] }],
  "hollow-heart": ["k6f5nvSv0XIhbiHj", { targets: sel, save: "will", s: ["note"], f: ["note"], cf: ["frightened 1", "note"] }],
  "overstuff": ["mFHQ2u4LWiejqKQG", { targets: sel, save: "fortitude", s: ["sickened 1", "note"], f: ["sickened 1", "note"], cf: ["sickened 2", "note"] }],
  "eject-soul": ["rVhHaWqUsVUO4GuY", { targets: sel, save: "fortitude", f: ["stunned 1"], cf: ["stunned 1r:turn-start", "note"] }],
  "mushroom-patch": ["xCfOskoogDf9LBlD", { targets: area, save: "fortitude", s: byRank, f: byRank, cf: [...byRank, "slowed 1 1r"], apply: ["note"] }],
  "pollen-pods": ["2uEuYmlyx1R7zQeH", { targets: area, save: "fortitude", s: ["dazzled 1r"], f: ["dazzled 1r", "stupefied 1 1m"], cf: ["dazzled 1r", "stupefied 2 1m"], apply: ["note"] }],
  "recurring-nightmare": ["ecXhGEAX3PYd6FqK", { targets: sel, save: "will", f: ["frightened 1"], cf: ["frightened 2"], apply: ["note"] }],
  "dead-weight": ["4kQMFyRKj5Gv13zl", { targets: sel, save: "fortitude", s: ["off-guard 1r"], f: ["slowed 1 1r", "off-guard 1r"], cf: ["slowed 2 1r", "off-guard 1r"], apply: ["note"] }],
  "lift-natures-caul": ["6GjJtLJnwC18Y0aZ", { targets: area, save: "will", when: '[{"not":"target:trait:aberration"}]', immune: "1h criticalSuccess", s: ["sickened 1"], f: ["stupefied 1 1m", "frightened 1"], cf: ["stupefied 1 1m", "frightened 2", "note"], apply: ['effect ihv1azg80N3kj7Vo if ["target:trait:aberration"]', "note"] }],
  "parch": ["7CUgqHunmHfW2lC5", { targets: sel, save: "fortitude", s: parch(-1, "1r"), f: parch(-1, "1m"), cf: [...parch(-2, "1m"), "dazzled 1m"], apply: ["note"] }],
  "gritty-wheeze": ["s8gTmnNMg4H4bHEF", { targets: area, save: "fortitude", when: '[{"not":"target:trait:water"},{"not":"target:trait:plant"}]', f: ["dazzled 1r"], cf: ["dazzled 1m"], apply: ['note if [{"or":["target:trait:water","target:trait:plant"]}]'] }],
  "wilding-word": ["GdN5YQE47gd79k7X", { targets: sel, save: "will", s: ["note"], f: ["note"], cf: ["note"] }],
  "charming-touch": ["ut9IhJ9jSZSHDUop", { targets: sel, save: "will", cs: ["note"], s: ["note"], f: ["note"], cf: ["note"] }],
  "corrosive-muck": ["BlfOg9Ceymgjstjm", { targets: area, apply: ["note"], zone: ["rounds=10"], triggers: [{ on: "enter", per: "round", ...acid }, { on: "turn-start", per: "round", ...acid }] }],
  "tomorrows-dawn": ["a0MfDnUa33oWM74s", later({
    apply: ["effect SyF5kpZlZuBF4lMf sustain", "note"],
    events: [{ on: "turn-start near 5ft/round", save: "will", immune: "1m criticalSuccess", s: ["sickened 1 0r:turn-end:target"], f: ["sickened 1", "slowed 1 1r:turn-end:target"], cf: ["sickened 2", "slowed 1 1m"] }]
  })],
  "speak-to-inner-evils": ["Compendium.pf2e.the-dead-gods-hand-bestiary.Actor.kTC9PGsWpNZE6MwY.Item.GbCblles7vNIYNIC", { targets: sel, check: "intimidation vs will", cs: ["confused 1m", "quickened 1r", "note"], s: ["confused 1r"], f: ["off-guard 1r:turn-end:target"], cf: ["note"] }],
  ...Object.fromEntries(Object.entries({
    "unfolding-wind-buffet": "ALuvl9GYawnsZZCx", "crescent-scepter": "C8HWMMuB5tMhqJ5W", "lifes-flowing-river": "CgekONDD5jIxL8oM", "devils-horseshoe": "DYonRU6d8uzQ2SWP",
    "incarnate-archmage": "JAaETUBg0xlttpCH", "touch-of-death": "Ovvflf5aFbmBxqq8", "bridge-of-vines": "VUUWjeapcyLZabVA", "veil-of-broken-reality": "VbP3EPkHDvDKX3eM",
    "mosquito-blight": "dNpIc5k1aCI3bHIg", "animus-mine": "fWU7Qjp1JiX9g6eg", "sting-of-the-sea": "jyYBuGRfpkZz2kxs", "blanket-of-stars": "m34WOIGZCEg1h76G", "medusas-wrath": "wTYxxYJWN348oV15"
  }).map(([slug, id]) => [slug, [id, later()]]))
};

test("пачка: правило равно ожиданию по тексту", () => {
  for (const [slug, [id, want]] of Object.entries(EXPECT)) {
    const v = rules.validateRule(ruleOf(id));
    assert.ok(v.ok, `${slug}: ${JSON.stringify(v.errors)}`);
    assert.deepEqual(summary(ruleOf(id)), want, slug);
  }
  // возвращены к выводу из разметки: точного правила быть не должно
  for (const id of ["JLdbyGKhjwAAoRLs", "fwPNYmpOyzRehEY4"]) assert.equal(ruleOf(id), undefined, id);
});

test("пачка: round-trip формы, resolveRule даёт точное правило каталога", () => {
  for (const [slug, [id]] of Object.entries(EXPECT)) {
    const raw = ruleOf(id), u = uuid(id);
    const back = rules.validateRule(formToRule(ruleToForm(rules.validateRule(raw).rule)));
    assert.ok(back.ok, `${slug}: ${JSON.stringify(back.errors)}`);
    const r = rules.resolveRule({ type: slug === "speak-to-inner-evils" ? "action" : "spell", uuid: u, sourceId: u, _stats: { compendiumSource: u }, name: raw.label, system: { slug } });
    assert.equal(r?.source, "catalog", slug);
    assert.equal(r.confidence, "high", slug);
  }
});

const itemsUrl = new URL("../tools/out/items.json", import.meta.url);
const items = existsSync(itemsUrl) ? new Map(json("../tools/out/items.json").items.map((i) => [i.uuid, i])) : null;
const conditions = (x, out = []) => {
  if (x && typeof x === "object") { if (x.condition?.slug) out.push(x.condition); Object.values(x).forEach((v) => conditions(v, out)); }
  return out;
};

test("пачка: состояния и значения названы в descEn", { skip: !items && "нет tools/out/items.json" }, () => {
  for (const [slug, [id]] of Object.entries(EXPECT)) {
    const text = items.get(uuid(id)).descEn.replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/@UUID\[[^\]]*\.([^\].]+)\]/g, "$1").toLowerCase();
    for (const { slug: cond, value } of conditions(ruleOf(id))) {
      assert.ok(text.includes(cond), `${slug}: ${cond}`);
      if (value) assert.ok(text.includes(`${cond} ${value}`), `${slug}: ${cond} ${value}`);
    }
  }
});
