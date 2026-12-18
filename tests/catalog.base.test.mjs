import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateRule, buildCatalog } from "../scripts/rules.mjs";
import { roundTrip } from "../tools/validate.mjs";

const cat = JSON.parse(readFileSync(fileURLToPath(new URL("../rules/catalog.json", import.meta.url)), "utf8"));
const flagRules = JSON.parse(readFileSync(fileURLToPath(new URL("../tools/campaign-flag-rules.json", import.meta.url)), "utf8"));

test("catalog.json: все записи (bySource, bySlug, flagRules) проходят validateRule", () => {
  for (const f of ["bySource", "bySlug", "byName", "flagRules"])
    for (const [k, r] of Object.entries({ ...cat, flagRules }[f])) {
      if (k === "_doc") continue;
      const v = validateRule(r);
      assert.ok(v.ok, `${f}.${k}: ${v.errors}`);
    }
});

test("catalog.json: загрузчик не отбрасывает записи, ключи bySource — UUID компендия", () => {
  const { bySource, bySlug, errors } = buildCatalog([cat]);
  assert.deepEqual(errors, []);
  assert.ok(bySource.size >= 4);
  assert.ok(bySlug.size >= 4);
  for (const k of bySource.keys()) assert.match(k, /^Compendium\.pf2e(?:-automato)?\.[\w-]+\.Item\.\w{16}$/);   // pf2e-automato — носители на эффектах своего пака (Убежище)
});


test("catalog.json: Panache (4 исправления) и новые активации/расходники проходят roundTrip", () => {
  const EQ = "Compendium.pf2e.equipment-srd.Item.";
  const pan = cat.bySource["Compendium.pf2e.classfeatures.Item.LzYi0OuOoypNb6jd"];
  assert.deepEqual(cat.bySlug.panache, pan);
  assert.ok(pan.onEvent[0].when.includes("encounter"));
  assert.equal(pan.onEvent[0].apply[0].effect.replace, true);
  assert.ok(pan.onEvent[1].when.includes("encounter"));
  assert.ok(pan.onEvent[1].when.some((p) => p?.not === "self:effect:panache"));
  assert.ok(pan.onEvent[2].when.some((p) => Array.isArray(p?.or) && p.or.includes("item:trait:agile") && p.or.includes("item:trait:finesse")));

  for (const [id, dc, rank] of [["ioiMUDqv85BI4shY", 17, 1], ["RC3axCXEWwiSEEUl", 28, 5], ["Nd6h6E5HfsIXu0Rn", 37, 8]]) {
    const a = cat.bySource[EQ + id].activate[0];
    assert.equal(a.dc, dc);
    assert.deepEqual(a.per, { value: 1, unit: "days" });
    assert.equal(a.choices.length, 6);
    assert.ok(a.choices.every((c) => c.rank === rank && c.spell.startsWith("Compendium.pf2e.spells-srd.Item.")));
  }
  const fan = cat.bySource[EQ + "3Fmbw9wJkqZBV9De"].activate[0];
  assert.deepEqual([fan.spell, fan.dc, fan.requires], ["Compendium.pf2e.spells-srd.Item.g8QqHpv2CWDwmIm1", 20, "none"]);
  const snap = cat.bySource[EQ + "5KYn9J1Hj4IG3Z0X"].onUse.apply;
  assert.deepEqual(snap[0], { to: "self", condition: { slug: "invisible" }, duration: { value: 1, unit: "minutes" } });
  assert.match(snap[1].note, /Плавное падение/);

  for (const u of [
    "Compendium.pf2e.spells-srd.Item.HGSCofGACf1TVH55",
    "Compendium.pf2e.spells-srd.Item.wdA52JJnsuQWeyqz",
    "Compendium.pf2e.spells-srd.Item.uZK2BYzPnxUBnDjr",
    "Compendium.pf2e.spells-srd.Item.aIHY2DArKFweIrpf",
    "Compendium.pf2e.classfeatures.Item.LzYi0OuOoypNb6jd",
    EQ + "ioiMUDqv85BI4shY", EQ + "RC3axCXEWwiSEEUl", EQ + "Nd6h6E5HfsIXu0Rn",
    EQ + "3Fmbw9wJkqZBV9De", EQ + "bQPRKEpnLakJBAAh", EQ + "WQhnfj1LbrEzvh8z", EQ + "5KYn9J1Hj4IG3Z0X"
  ]) {
    const v = validateRule(cat.bySource[u]);
    assert.ok(v.ok, `${u}: ${v.errors}`);
    assert.ok(roundTrip(v.rule), `${u}: roundTrip failed`);
  }
});
