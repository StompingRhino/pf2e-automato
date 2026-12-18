import test from "node:test";
import assert from "node:assert/strict";
import {
  hasSneakDice,
  aeonLook,
  planStoneSync,
  shouldStopWorkflow,
  kineticAuraElement,
  patchKineticAura,
  KINETIC_AURA_FILES,
  needsHealCastAnimation,
  resolveSyntheticStrike
} from "../scripts/builtin/animations.mjs";

test("hasSneakDice: кубики sneak-attack в броске урона, не отключённые и не проигнорированные", () => {
  const opts = (...mods) => ({ damage: { modifiers: mods } });
  assert.equal(hasSneakDice(opts({ slug: "sneak-attack", enabled: true, ignored: false })), true);
  assert.equal(hasSneakDice(opts({ slug: "sneak-attack", enabled: false })), false, "предикат не прошёл — кубики выключены");
  assert.equal(hasSneakDice(opts({ slug: "sneak-attack", ignored: true })), false);
  assert.equal(hasSneakDice(opts({ slug: "precise-strike" })), false);
  assert.equal(hasSneakDice(undefined), false);
  assert.equal(hasSneakDice({}), false);
  // перевод: slug из русской подписи, узнаём по имени предмета Атаки исподтишка у актёра
  const ru = opts({ slug: "атака-исподтишка", label: "Атака исподтишка", enabled: true, ignored: false });
  assert.equal(hasSneakDice(ru, ["Атака исподтишка"]), true);
  assert.equal(hasSneakDice(ru, []), false, "у актёра нет Атаки исподтишка — не узнаём");
});

test("aeonLook: вид камня вечных по slug; неизвестный камень — обычный; не камень — null", () => {
  assert.deepEqual(aeonLook("aeon-stone-western-star"), { file: "jb2a.twinkling_stars.points04.orange", colors: {}, scale: 0.6 });
  assert.equal(aeonLook("aeon-stone-black-pearl").file, "jb2a.ioun_stones.01.blue.insight");
  assert.deepEqual(aeonLook("aeon-stone-new-kind"), { file: "jb2a.ioun_stones.01", colors: {}, scale: 0.15 });
  assert.equal(aeonLook("longsword"), null);
  assert.equal(aeonLook(null), null);
});

test("planStoneSync (Б1): идемпотентность, защита от гонки и очистка накопившихся дублей", () => {
  assert.equal(planStoneSync({ want: true, existingCount: 0, pending: false }), "play");
  assert.equal(planStoneSync({ want: true, existingCount: 0, pending: true }), "noop", "асинхронный запуск уже идёт");
  assert.equal(planStoneSync({ want: true, existingCount: 0, pending: false, recentlyPlayed: true }), "noop", "Sequencer ещё подгружает видео");
  assert.equal(planStoneSync({ want: true, existingCount: 1, pending: false }), "noop", "ровно 1 эффект уже висит");
  assert.equal(planStoneSync({ want: true, existingCount: 17, pending: false }), "dedup-play", "накопленные дубли нужно сбросить и запустить заново");
  assert.equal(planStoneSync({ want: true, existingCount: 17, pending: true }), "noop");
  assert.equal(planStoneSync({ want: false, existingCount: 2, pending: false }), "end");
  assert.equal(planStoneSync({ want: false, existingCount: 0, pending: false }), "noop");
});

test("shouldStopWorkflow (Б2): подавляет спасброски и повтор кастомного ontoken на регионе", () => {
  const saveMsg = { flags: { pf2e: { context: { type: "saving-throw" } } } };
  assert.equal(shouldStopWorkflow({ workflow: saveMsg }, { menu: "ontoken" }), true);
  assert.equal(shouldStopWorkflow({ workflow: { flags: { pf2e: { context: { type: "spell-cast" } } } } }, { menu: "ontoken" }), false);
  // Кастомный ontoken с @Template (Обрушить нары, Облако окалины): карточка играет, регион — нет
  assert.equal(shouldStopWorkflow({ isTemplate: true }, { isCustomized: true, menu: "ontoken" }), true);
  assert.equal(shouldStopWorkflow({ isTemplate: false }, { isCustomized: true, menu: "ontoken" }), false);
  // Обычный templatefx / preset на регионе играет
  assert.equal(shouldStopWorkflow({ isTemplate: true }, { isCustomized: true, menu: "templatefx" }), false);
  assert.equal(shouldStopWorkflow({ isTemplate: true }, { isCustomized: true, menu: "preset" }), false);
  assert.equal(shouldStopWorkflow({ isTemplate: true }, { isCustomized: false, menu: "ontoken" }), false);
});

test("kineticAuraElement & patchKineticAura (Б5): огню — огонь, земле/воде/воздуху/дереву/металлу — их стиль", () => {
  const earthItems = [{ system: { slug: "earth-gate" } }, { system: { slug: "elemental-blast" } }];
  const fireItems = [{ system: { slug: "fire-gate" } }];
  const dualFireEarth = [{ system: { slug: "earth-gate" } }, { system: { slug: "fire-gate" } }];
  assert.equal(kineticAuraElement(earthItems), "earth");
  assert.equal(kineticAuraElement(fireItems), "fire");
  assert.equal(kineticAuraElement(dualFireEarth), "fire");
  assert.equal(kineticAuraElement([]), null);

  const mkAnim = () => ({ primary: { video: { enableCustom: true, customPath: "jb2a.fire_ring.500px.red" }, options: { elevation: 1000 } } });
  // AA отдаёт один и тот же кэшированный объект anim разным актёрам: проверяем, что Леонард не портит Искрика!
  const sharedAnim = mkAnim();
  const patched = patchKineticAura(
    { activeEffect: true, item: { slug: "effect-kinetic-aura" }, token: { actor: { items: earthItems } } },
    sharedAnim,
    () => true
  );
  assert.equal(patched, true);
  assert.equal(sharedAnim.primary.video.customPath, KINETIC_AURA_FILES.earth.file);
  assert.equal(sharedAnim.primary.options.elevation, 0);

  // Огненный кинетик (Искрик) получает обратно огненное кольцо на том же самом объекте anim
  assert.equal(
    patchKineticAura({ activeEffect: true, item: { slug: "effect-kinetic-aura" }, token: { actor: { items: fireItems } } }, sharedAnim, () => true),
    true
  );
  assert.equal(sharedAnim.primary.video.customPath, "jb2a.fire_ring.500px.red");
  assert.equal(sharedAnim.primary.options.elevation, 1000);

  // Если у актёра нет врат или файла нет в базе — восстанавливаются исходные поля
  patchKineticAura({ activeEffect: true, item: { slug: "effect-kinetic-aura" }, token: { actor: { items: earthItems } } }, sharedAnim, () => true);
  assert.equal(
    patchKineticAura({ activeEffect: true, item: { slug: "effect-kinetic-aura" }, token: { actor: { items: [] } } }, sharedAnim, () => true),
    false
  );
  assert.equal(sharedAnim.primary.video.customPath, "jb2a.fire_ring.500px.red");
  assert.equal(sharedAnim.primary.options.elevation, 1000);

  const missingAnim = mkAnim();
  assert.equal(
    patchKineticAura({ activeEffect: true, item: { slug: "effect-kinetic-aura" }, token: { actor: { items: earthItems } } }, missingAnim, () => false),
    false
  );
  assert.equal(missingAnim.primary.video.customPath, "jb2a.fire_ring.500px.red");
});

test("needsHealCastAnimation (Б3): healing-заклинания без DamageRoll и spirit-link играют на карточке", () => {
  const card = { isRoll: false, isDamageRoll: false, content: "<div class=\"message-content\">card</div>", flags: { pf2e: {} } };
  const stabilize = { type: "spell", slug: "stabilize", system: { traits: { value: ["healing", "vitality"] }, damage: {}, description: { value: "Цель теряет состояние при смерти." } } };
  const lifeBoost = { type: "spell", slug: "life-boost", system: { traits: { value: ["healing", "hex"] }, damage: {}, description: { value: "Быстрое исцеление 2." } } };
  const spiritLink = { type: "spell", slug: "spirit-link", system: { traits: { value: ["healing"] }, damage: { a: { formula: "2" } }, description: { value: "Связь" } } };
  const soothe = { type: "spell", slug: "soothe", system: { traits: { value: ["healing"] }, damage: { "0": { formula: "1d10+4" } }, description: { value: "" } } };
  const garden = { type: "spell", slug: "garden-of-healing", system: { traits: { value: ["healing"] }, damage: {}, area: { type: "emanation", value: 10 }, description: { value: "" } } };
  const withBtn = { ...card, content: '<button data-action="spell-damage">Heal</button>' };

  assert.equal(needsHealCastAnimation(card, stabilize), true);
  assert.equal(needsHealCastAnimation(card, lifeBoost), true);
  assert.equal(needsHealCastAnimation(card, spiritLink), true);
  assert.equal(needsHealCastAnimation(card, soothe), false, "есть damage — сыграет AA на DamageRoll");
  assert.equal(needsHealCastAnimation(card, garden), false, "есть area — сыграет AA на createRegion");
  assert.equal(needsHealCastAnimation(withBtn, stabilize), false, "есть кнопка spell-damage на карточке");
  assert.equal(needsHealCastAnimation({ ...card, isDamageRoll: true }, spiritLink), false, "не на DamageRoll");
});

test("resolveSyntheticStrike (Б6): находит синтетические удары Strike RE (Рога, Hoof, Jaws), не трогает обычное оружие", () => {
  const antlerItem = { uuid: "Actor.E.Item.ANC", type: "weapon", name: "Рога", slug: "рога" };
  const hoofItem = { uuid: "Actor.E.Item.ANC", type: "weapon", name: "Hoof", slug: "hoof" };
  const jawsItem = { uuid: "Actor.I.Item.FEAT", type: "weapon", name: "Jaws", slug: "jaws" };
  const elk = {
    system: {
      actions: [
        { type: "strike", label: "Рога", slug: "рога", item: antlerItem },
        { type: "strike", label: "Hoof", slug: "hoof", item: hoofItem }
      ]
    }
  };
  const iskrik = {
    system: {
      actions: [{ type: "strike", label: "Jaws", slug: "jaws", item: jawsItem }]
    }
  };

  // Ель: damage-roll Рога с message.item = ancestry
  const antlerMsg = {
    isDamageRoll: true,
    item: { type: "ancestry", name: "Elk" },
    flags: { pf2e: { context: { type: "damage-roll", domains: ["strike-damage"], options: ["item:slug:рога"] }, origin: { uuid: "Actor.E.Item.ANC" } } }
  };
  assert.equal(resolveSyntheticStrike(antlerMsg, elk, { playOnDamage: true }), antlerItem);

  // Ель: Hoof по strike.name
  const hoofMsg = {
    isDamageRoll: true,
    item: { type: "ancestry", name: "Elk" },
    flags: { pf2e: { strike: { name: "Hoof", index: 1 }, context: { type: "damage-roll", domains: ["strike-damage"] } } }
  };
  assert.equal(resolveSyntheticStrike(hoofMsg, elk, { playOnDamage: true }), hoofItem);

  // Искрик: Jaws с message.item = feat
  const jawsMsg = {
    isDamageRoll: true,
    item: { type: "feat", name: "Большие острые зубы" },
    flags: { pf2e: { context: { type: "damage-roll", domains: ["strike-damage"], options: ["item:slug:jaws"] }, origin: { uuid: "Actor.I.Item.FEAT" } } }
  };
  assert.equal(resolveSyntheticStrike(jawsMsg, iskrik, { playOnDamage: true }), jawsItem);

  // Обычное оружие не дублируется
  assert.equal(resolveSyntheticStrike({ ...antlerMsg, item: { type: "weapon", name: "Булава" } }, elk, { playOnDamage: true }), null);
  // Атака при playOnDamage=true игнорируется
  const atkMsg = { isDamageRoll: false, item: { type: "ancestry" }, flags: { pf2e: { strike: { name: "Hoof" }, context: { type: "attack-roll", outcome: "success", domains: ["strike-attack-roll"] } } } };
  assert.equal(resolveSyntheticStrike(atkMsg, elk, { playOnDamage: true }), null);
  assert.equal(resolveSyntheticStrike(atkMsg, elk, { playOnDamage: false }), hoofItem);
  // Промах при playOnDamage=false, playOnMiss=false игнорируется
  const missMsg = { ...atkMsg, flags: { pf2e: { strike: { name: "Hoof" }, context: { type: "attack-roll", outcome: "failure", domains: ["strike-attack-roll"] } } } };
  assert.equal(resolveSyntheticStrike(missMsg, elk, { playOnDamage: false, playOnMiss: false }), null);
});
