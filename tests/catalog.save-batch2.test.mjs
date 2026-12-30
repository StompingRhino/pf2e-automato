// Вторая пачка точных правил спасбросков. EXPECT набрана по официальному тексту (descEn), а не выгружена из каталога:
// спасбросок, basic, урон, степень -> шаги (состояние, значение, срок, кости). Заметки — только "note".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.game ??= {};
globalThis.foundry ??= { data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => class {} }) }, utils: { deepClone: (o) => structuredClone(o), getProperty: (o, p) => p.split(".").reduce((x, k) => x?.[k], o) } };
globalThis.CONFIG ??= { PF2E: {} };
const rules = await import("../scripts/rules.mjs");
const { ruleToForm, formToRule } = await import("../scripts/sheet.mjs");

const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const cat = json("../rules/catalog.json"), model = json("../rules/catalog.model.json");
rules.initCatalog([model, cat], json("../rules/labels.json"));
const uuid = (id) => `Compendium.pf2e.spells-srd.Item.${id}`;
const ruleOf = (id) => cat.bySource[uuid(id)] ?? model.bySource[uuid(id)];

/* ---------- сводка правила строками ---------- */
const UNIT = { rounds: "r", minutes: "m", hours: "h", days: "d" };
const dur = (d) => (d ? ` ${d.value}${UNIT[d.unit]}${d.expiry ? `:${d.expiry}` : ""}${d.of === "target" ? ":target" : ""}` : "");
const mod = (m) => (m.speed ? `speed ${m.speed.type} ${m.speed.value}` : m.forbid ? `forbid ${m.forbid}` : JSON.stringify(m));
const stage = (s) => `${dur(s.duration).trim()} ${s.conditions.map((c) => `${c.slug}${c.value ? ` ${c.value}` : ""}`).join("+")}`;
function step(s) {
  const what = s.note ? "note"
    : s.condition ? `${s.condition.slug}${s.condition.value ? ` ${s.condition.value}` : ""}${s.condition.policy === "add" ? " add" : ""}`
    : s.removeEffect ? `remove ${s.removeEffect.slug ?? s.removeEffect.uuid.split(".").pop()}${s.removeEffect.of ? ` of:${s.removeEffect.of}` : ""}`
    : s.damage ? `damage ${s.damage.formula} ${s.damage.damageType}`
    : s.persistent ? `persistent ${s.persistent.formula} ${s.persistent.damageType}`
    : s.move ? `${s.move.mode} ${s.move.distance}`
    : s.choose ? `choose ${s.choose.from} ${s.choose.range}${s.choose.withSelf ? " self" : ""}`
    : s.affliction ? `affliction ${s.affliction.stage} ${s.affliction.def.kind} ${s.affliction.def.save.statistic} [${s.affliction.def.stages.map(stage).join("; ")}]`
    : s.effect?.mods ? s.effect.mods.map(mod).join(",")
    : `effect ${s.effect.uuid.split(".").pop()}${s.choice ? `:${s.choice}` : ""}`;
  return (s.to === "self" && !s.note && !s.choose ? "self:" : s.to === "chosen" ? "chosen:" : "") + what + dur(s.duration) + (s.escape ? " escape" : "")
    + (s.repeat ? ` repeat:${s.repeat.on}` : "") + (s.sustain ? " sustain" : "") + (s.when ? ` if ${JSON.stringify(s.when)}` : "");
}
const DEG = { criticalSuccess: "cs", success: "s", failure: "f", criticalFailure: "cf" };
const degrees = (b = {}) => Object.fromEntries(Object.entries(b).map(([k, v]) => [DEG[k], v.map(step)]));
const save = (c) => c && {
  save: c.statistic + (c.basic ? " basic" : ""), ...(c.damage && { dmg: `${c.damage.formula} ${c.damage.damageType}` }),
  ...(c.traits && { traits: c.traits.join() }), ...(c.damageByDegree && { mult: Object.values(c.damageByDegree).join("/") }),
  ...(c.when && { when: JSON.stringify(c.when) }), ...(c.immunity && { immune: dur(c.immunity.duration).trim() + (c.immunity.degrees ? " " + c.immunity.degrees.join() : "") }),
  ...degrees(c.byDegree)
};
function summary(rule) {
  const u = rule.onUse, z = u.zone;
  return {
    targets: u.targets, ...(u.excludeSelf && { excludeSelf: true }), ...save(u.challenge),
    ...(u.apply?.length && { apply: u.apply.map(step) }),
    ...(z && { zone: { ...(z.condition && { inside: z.condition.slug }), ...z.duration }, triggers: (z.triggers ?? []).map((t) => ({ on: t.on + (t.per ? `/${t.per}` : ""), ...save(t.challenge) })) })
  };
}

/* ---------- ожидания по тексту ---------- */
const sel = "selected", area = "area", note = "note";
const spell = (s) => `Compendium.pf2e.spell-effects.Item.${s}`.split(".").pop();
const zone = (rounds, triggers, extra = {}) => ({ targets: area, apply: [note], zone: { rounds, ...extra }, triggers });
const sustained = (rounds) => ({ until: "next-turn-end", rounds, sustainMax: rounds });
const on = (event, s) => ({ on: event, ...s });
const SPEED = "speed circumstance -10";
const ifs = (when, s) => `${s} if ${JSON.stringify(when)}`;
const PLANT = [{ or: ["target:trait:plant", "target:trait:wood"] }], WET = [{ or: ["target:trait:water", "target:trait:plant"] }];
const CONSTRUCT = ["target:trait:construct"], NOT_CONSTRUCT = [{ not: "target:trait:construct" }];
const BONY_DEAD = { and: ["target:trait:undead", { not: "target:trait:skeleton" }] };
const THREE_D = ["origin:item:cast:actions:3"];
const NOT_FASC = '[{"not":"target:condition:fascinated"}]';

const metal = (p, n) => [ifs(PLANT, `persistent ${p} poison`), ifs(PLANT, `sickened ${n}`), ifs(PLANT, note)];
const pit = { save: "reflex", s: [note], f: [note], cf: ["immobilized escape", note, note] };
const mire = { save: "will", immune: "1m criticalSuccess", f: [`${SPEED} 1m repeat:turn-end`, note], cf: [`${SPEED} 1m repeat:turn-end`, "immobilized escape", note, note] };
const sand = { save: "reflex", cs: [note], s: [note], f: [note], cf: ["immobilized escape", note, note] };
const lure = { save: "will", when: NOT_FASC, f: ["fascinated 1m sustain"], cf: ["fascinated 1m sustain", "forbid reactions 1m sustain"] };
const lured = { save: "will", when: NOT_FASC, f: ["fascinated 1m", note], cf: ["fascinated 1m", "forbid reactions 1m", note] };
const flora = (cfExtra = [], cfNote = [note]) => ({
  save: "reflex",
  f: [`effect ${spell("rjM25qfw5BKj9h97")} escape`, note],
  cf: [`effect ${spell("rjM25qfw5BKj9h97")}`, "immobilized 1r:turn-start:target escape", ...cfExtra, ...cfNote]
});
const rainbow = { save: "fortitude", f: ["dazzled 1r"], cf: ["blinded 1r"] };
const dry = { save: "fortitude", s: [ifs(WET, "sickened 1")], f: ["sickened 1", ifs(WET, "sickened 2")], cf: ["sickened 2"] };
const scurvy = (n) => [`affliction ${n} disease fortitude [1d enfeebled 1; 2d enfeebled 1+fatigued; 4d enfeebled 2+fatigued]`];
const unveil = (c) => [`remove ${spell("0L9LAkGW2FtmZOgb")}`, `effect ${spell("0L9LAkGW2FtmZOgb")}:${c}`];
const fresh = "remove af-sea-of-thought of:origin";
const sea = { save: "fortitude", f: [fresh, `${SPEED} 1m`, note], cf: [fresh, `${SPEED} 1m`, "prone", note] };
const bloom = { save: "fortitude basic", dmg: "(@item.rank)d4 poison", s: ["sickened 1"], f: ["sickened 1"], cf: ["sickened 2"] };
const squall = (cf) => ({ save: "fortitude", when: '[{"lte":["target:size",2]}]', f: ["prone", note], cf });
const flash = ["dazzled 1r:turn-end", ifs(THREE_D, "deafened 1r:turn-end")];
const bony = (ft, ...tail) => [ifs(THREE_D, `choose ${ft}`), ...tail];
const bones = (ft) => ifs(THREE_D, `choose ${ft}`);

const EXPECT = {
  "steal-shadow": ["0chL1b4OFIZxpN3v", { targets: sel, save: "fortitude", mult: "0/0/1/1", s: ["enfeebled 1 1r"], f: ["enfeebled 1 1m sustain", note], cf: ["enfeebled 2 1m sustain", note] }],
  "cup-of-dust": ["10siFBMF4pIDhVmf", { targets: sel, save: "fortitude", immune: "1h criticalSuccess", s: ["fatigued 1r"], f: ["fatigued 1d", note], cf: ["fatigued 1d", note] }],
  "firework-blast": ["1OiPVy1wuoXi6LR5", { targets: area, save: "reflex basic", f: [note], cf: [note] }],
  "pyrotechnics": ["TUbXnR4RAuYzRx1u", { targets: "self", apply: [note] }],
  "ash-cloud": ["23cv1p49NFd0Onng", zone(10, [on("turn-start", { save: "fortitude basic", dmg: "(@item.rank)d4 fire", f: ["dazzled 1r"], cf: ["blinded 1r"] })])],
  "noxious-metals": ["3A3ueS9Q0s3U8KXE", { targets: area, save: "fortitude basic", s: metal("1", 1), f: metal("1d4", 2), cf: metal("1d8", 3), apply: [note] }],
  "crisis-of-faith": ["3x6eUCm17n6ROzUa", { targets: sel, save: "will", s: [note], f: [note], cf: ["stupefied 1 1r", note] }],
  "antlion-trap": ["5JGSo1tgDEehqbWm", zone(10, [on("enter", pit), on("turn-start", pit)])],
  "oneiric-mire": ["87zLUuTMmZ9zc7gH", { targets: area, ...mire, apply: [note], zone: { rounds: 10 }, triggers: [on("enter", mire)] }],
  "web": ["9s5tqqXNzcoKamWx", zone(10, [on("enter", {
    save: "reflex", cs: [note], s: [note], f: [`${SPEED} 1r:turn-start:target`, note],
    cf: ["immobilized 1r:turn-start:target escape", `${SPEED} 2r:turn-start:target`, note]
  })])],
  "curse-of-lost-time": ["B3eLlbaPxOYHcs1o", {
    targets: sel, save: "fortitude", apply: [note],
    s: [ifs(NOT_CONSTRUCT, "clumsy 1 1r"), ifs(NOT_CONSTRUCT, "enfeebled 1 1r"), ifs(CONSTRUCT, note)],
    f: ["clumsy 1 1h", "enfeebled 1 1h", ifs(CONSTRUCT, note)], cf: ["clumsy 1", "enfeebled 1", ifs(CONSTRUCT, note)]
  }],
  "with-friends-like-these": ["GF7mOra8KPTW5Ggb", { targets: sel, save: "will", s: ["sickened 1"], f: ["sickened 2", note], cf: ["sickened 2", note] }],
  "stinking-cloud": ["GKpEcy9WId6NJvtx", zone(10, [on("turn-end", { save: "fortitude", s: ["sickened 1"], f: ["sickened 1", "slowed 1", note], cf: ["sickened 2", "slowed 1", note] })], { inside: "concealed" })],
  "worms-repast": ["H4oF5szC7aogqtvw", (() => {
    const worms = [ifs([{ not: BONY_DEAD }], "persistent (floor(@item.rank/2))d6 piercing"), ifs([BONY_DEAD], "persistent (2*floor(@item.rank/2)+1)d6 piercing")];
    return { targets: sel, save: "fortitude", s: [note], f: [...worms, "off-guard", note], cf: [...worms, "off-guard", "slowed 1", note] };
  })()],
  "shifting-sand": ["HcIAQZjNXHemoXSU", zone(10, [on("enter", sand), on("turn-start", sand)], sustained(10))],
  "enthrall": ["IihxWhRfpsBgQ5jS", { targets: sel, save: "will", cs: [note], f: ["fascinated 10m sustain", note], cf: ["fascinated 10m sustain", note], apply: [note] }],
  "entangling-flora": ["J6vNvrUT3b1hx2iA", zone(10, [on("turn-start/round", flora())])],
  "hypnotize": ["K2WpC3FFoHrqX9Q5", { targets: area, ...lure, apply: [note], zone: { inside: "dazzled", ...sustained(10) }, triggers: [on("enter", lured), on("turn-end", lured)] }],
  "sparkleskin": ["KAWQ5x2j4tUJ91ry", { targets: area, save: "fortitude", f: ["dazzled 1r"], cf: ["dazzled 3r"], apply: ["choose allies 5 self", `chosen:effect ${spell("ZK90sMiPCJzet8Rg")}`, note] }],
  "rangers-bramble": ["KktHf7zIAWOr499h", zone(10, [on("turn-start/round", flora(["persistent (max(0,@item.rank-1))d4 bleed"]))])],
  "phantasmal-treasure": ["L0GoJpHxSD0wRY5k", { targets: sel, save: "will", s: ["fascinated 1r:turn-end:target", note], f: ["fascinated 1m", note], cf: ["fascinated 1m", note] }],
  "annunciation-of-the-outer-gate": ["L1JnU3RepQiWxysc", { targets: area, excludeSelf: true, save: "will", s: ["frightened 1", note], f: ["frightened 2", note], cf: ["frightened 3", note], apply: [note] }],
  "horrifying-blood-loss": ["LrRyNA2bo5UwBxud", { targets: sel, save: "will", s: ["frightened 1"], f: ["frightened 2", note], cf: ["frightened 3", note], apply: [note] }],
  "paranoia": ["Mkbq9xlAUxHUHyR2", { targets: sel, save: "will", s: ["unfriendly 1r", note], f: ["unfriendly 1m", note], cf: ["unfriendly 1m", note] }],
  "blood-runs-cold": ["Oj36W4SwlVBMMdiX", {
    targets: sel, save: "fortitude", s: [note], f: ["persistent (floor(@item.rank/2))d6 cold", "slowed 1 1r"], cf: ["persistent (2*floor(@item.rank/2))d6 cold", "slowed 1", note]
  }],
  "hearts-desire": ["PVXqMko4yGgw90uo", { targets: sel, save: "will", s: ["stupefied 2 1r", note], f: ["stupefied 2 1m", "forbid reactions 1m"], cf: ["stupefied 2 1m", "forbid reactions 1m", note] }],
  "soothing-mist": ["RGBZrVRIEDb2G48h", {
    targets: sel, save: "fortitude basic", when: '["target:trait:undead"]', f: ["persistent (@item.rank) vitality"], cf: ["persistent (@item.rank) vitality"],
    apply: [ifs([{ not: "target:trait:undead" }], note)]
  }],
  "unseasonable-squall": ["TT9owkeMBXJxcERB", {
    targets: area, ...squall(["push 30", "prone", "damage 2d6 bludgeoning"]), apply: [note], zone: { until: "next-turn-end", rounds: 1 }, triggers: [on("enter", squall(["prone", "damage 2d6 bludgeoning", note]))]
  }],
  "charitable-urge": ["UirEIHILQgip87qv", { targets: sel, save: "will", s: ["stunned 1"], f: [note], cf: [note], apply: [note] }],
  "the-queens-rainbow": ["V05lB4VsSMiMMsZJ", zone(10, [on("enter", rainbow), on("turn-start", rainbow)])],
  "gleaming-pet": ["Vt4DwrWIgo5vcyex", { targets: "self", apply: [note] }],
  "breath-of-drought": ["Wt94cw03L77sbud7", { targets: area, ...dry, apply: [note], zone: sustained(100), triggers: [on("turn-end", dry)] }],
  "advanced-scurvy": ["XEhzFKNTSARsofav", { targets: sel, save: "fortitude", s: ["enfeebled 1 1m"], f: scurvy(1), cf: scurvy(2) }],
  "coral-scourge": ["ZIk1EYbG6l4JuUkO", { targets: sel, save: "reflex", s: ["clumsy 1 1m", note], f: ["clumsy 2 1m", note], cf: ["clumsy 2 1m", note] }],
  "roaring-applause": ["czO0wbT1i320gcu9", {
    targets: sel, save: "will", apply: [note], s: ["forbid reactions 10m sustain", note], f: ["forbid reactions 10m sustain", "slowed 1 10m sustain", note],
    cf: ["forbid reactions 10m sustain", "slowed 1 10m sustain", "fascinated 10m sustain", note]
  }],
  "death-knell": ["dLdRqT6UxTKlsPgp", {
    targets: sel, save: "will", apply: [note], s: ["dying 1 add", note],
    f: [note, `self:effect ${spell("98XT2QUk6wvXIqf7")}`], cf: [note, `self:effect ${spell("98XT2QUk6wvXIqf7")}`]
  }],
  "personal-blizzard": ["g4MAIQodRDVfNp1B", (() => {
    const hit = "1d6+(max(0,@item.rank-3))", crit = "2d6+(2*max(0,@item.rank-3))";
    const bad = (f) => [`damage ${f} cold`, `persistent ${f} cold`, "concealed 1m sustain", note];
    return { targets: sel, save: "fortitude", s: [`damage ${hit} cold`, note], f: bad(hit), cf: bad(crit) };
  })()],
  "censure-falsehoods": ["guHLRnTL1OBUYh0V", { targets: sel, save: "fortitude", apply: [note], s: ["sickened 1"], f: ["sickened 2", note], cf: ["sickened 2", note] }],
  "disorienting-flash": ["iALgymtr6vhsHFCr", { targets: area, save: "fortitude basic", f: flash, cf: flash }],
  "gasping-marsh": ["kvZCQz4NoMAfjvif", zone(10, [on("turn-start", {
    save: "fortitude basic", dmg: "4d6 poison", immune: "1m", f: ["sickened 1"], cf: ["sickened 2", "persistent 1d8 poison"]
  })], sustained(10))],
  "veil-of-spirits": ["lQbfgAu9uVJQC7x4", zone(10, [on("turn-start", { save: "reflex", s: [`effect ${spell("0L9LAkGW2FtmZOgb")}:success 1r:turn-start:target`], f: unveil("failure"), cf: unveil("critical-failure") })])],
  "radiant-globe": ["nXoc5YbcynmhZcQs", { targets: "self", apply: [note] }],
  "infectious-ennui": ["oYBIs8MICYkFwtXD", {
    targets: sel, save: "will", s: ["slowed 1 1r:turn-end:target"], f: ["slowed 1 1m sustain", "frightened 1", note], cf: ["slowed 2 1m sustain", "frightened 2", note]
  }],
  "impending-doom": ["rfFZKfeCSweFv7P3", { targets: sel, save: "will", s: [note], f: ["off-guard 3r", note], cf: ["off-guard 3r", "frightened 3", note] }],
  "feast-of-ashes": ["siU9xRlqWXeKT0mH", { targets: sel, save: "fortitude", immune: "1h criticalSuccess", s: ["fatigued 1r"], f: ["fatigued 7d", note], cf: ["fatigued 7d", note] }],
  "sea-of-thought": ["tSosbMsftXcRaQgT", zone(10, [on("turn-start/round", sea)])],
  "radiant-field": ["v3vFzGazNSFEDdRB", zone(10, [on("turn-start", {
    save: "fortitude", when: '["target:condition:blinded"]', traits: "incapacitation", f: ["blinded 1r"], cf: ["blinded 1r"]
  })])],
  "fear-the-sun": ["vctIUOOgSmxAF0KG", { targets: sel, save: "fortitude", immune: "1m", s: ["dazzled 1r"], f: ["dazzled 1m"], cf: [note] }],
  "boneshaker": ["zdNUbHqqZzjA07oM", {
    targets: sel, save: "fortitude", s: bony(5, ifs(THREE_D, note)), f: ["enfeebled 1", bones(15), ifs(THREE_D, note)],
    cf: ["enfeebled 2", bones(25), ifs(THREE_D, "prone"), ifs(THREE_D, note)]
  }],
  "corpse-bloom": ["zf2OwwvIwu8JHoY2", zone(10, [on("enter/round", bloom), on("turn-start", bloom)])]
};

test("пачка 2: правило равно ожиданию по тексту", () => {
  for (const [slug, [id, want]] of Object.entries(EXPECT)) {
    const v = rules.validateRule(ruleOf(id));
    assert.ok(v.ok, `${slug}: ${JSON.stringify(v.errors)}`);
    assert.deepEqual(summary(ruleOf(id)), want, slug);
  }
});

test("пачка 2: round-trip формы, resolveRule даёт точное правило каталога", () => {
  for (const [slug, [id]] of Object.entries(EXPECT)) {
    const raw = ruleOf(id), u = uuid(id);
    const back = rules.validateRule(formToRule(ruleToForm(rules.validateRule(raw).rule)));
    assert.ok(back.ok, `${slug}: ${JSON.stringify(back.errors)}`);
    const r = rules.resolveRule({ type: "spell", uuid: u, sourceId: u, _stats: { compendiumSource: u }, name: raw.label, system: { slug } });
    assert.equal(r?.source, "catalog", slug);
    assert.equal(r.confidence, "high", slug);
  }
});
