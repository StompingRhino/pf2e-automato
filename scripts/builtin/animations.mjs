// Анимации Атаки исподтишка, камней вечных и совместимость с Automated Animations (AA 8.x):
//  - Атака исподтишка: при переводе pf2ru pf2e-jb2a-macros её не узнаёт («Sneak Attack» во flavor). Запускает автор.
//  - Камень вечных: каждый клиент сам сверяет состояние по item.isInvested и играет у себя (.locally()), с защитой
//    от асинхронной гонки при повторных drawToken/updateItem и очисткой накопившихся дублей.
//  - Хук AutomatedAnimations-WorkflowStart:
//    * подавляет ложный повтор анимации способности на сообщениях спасбросков (context.type === "saving-throw")
//      и дубль на createRegion у кастомных ontoken/melee/range способностей с @Template в описании;
//    * подбирает стихийное кольцо для Effect: Kinetic Aura по вратам кинетика (земля/вода/воздух/дерево/металл).
//  - Заклинания с чертой healing без броска исцеления (Стабилизация, Прилив здоровья, Духовные узы) — AA ждёт
//    DamageRoll и молчит, поэтому запускаем AutomatedAnimations.playAnimation при сотворении.
//  - Синтетические безоружные удары (Rule Element Strike на родословной/черте: Рога, Hoof, Jaws) — у их сообщения
//    урона/атаки origin указывает на родословную/черту, и AA пропускает их; находим strike.item и проигрываем через AA.
import { MOD } from "../util.mjs";
import { modeOf } from "../settings.mjs";
import { isLeader } from "../leader.mjs";

const SNEAK_SLUG = "sneak-attack", SNEAK_FILE = "jb2a.sneak_attack.dark_red";
const AEON_PREFIX = "aeon-stone-";
const JB2A_MACROS = "pf2e-jb2a-macros";
const SPIRIT_LINK_SLUG = "spirit-link";
const KINETIC_AURA_SLUG = "effect-kinetic-aura";

// Стихии кинетика (slug предмета врат) -> проверенный зацикленный путь JB2A для Effect: Kinetic Aura.
export const KINETIC_AURA_FILES = {
  fire: { file: "jb2a.fire_ring.500px.red", elevation: 1000 },
  earth: { file: "jb2a.magic_signs.circle.02.transmutation.loop.dark_yellow", elevation: 0 },
  water: { file: "jb2a.token_border.circle.spinning.blue.001", elevation: 1000 },
  air: { file: "jb2a.whirlwind.bluegrey", elevation: 0 },
  wood: { file: "jb2a.swirling_leaves.loop.01.green", elevation: 0 },
  metal: { file: "jb2a.token_border.circle.spinning.purple.001", elevation: 1000 }
};
const GATE_ELEMENTS = {
  "fire-gate": "fire",
  "earth-gate": "earth",
  "water-gate": "water",
  "air-gate": "air",
  "wood-gate": "wood",
  "metal-gate": "metal"
};

// Камни вечных: файл JB2A и цветовой фильтр по slug (таблица из макроса «Aeon Stone» pf2e-jb2a-macros; часть slug —
// легаси до ремастера, у старых предметов мира они остаются).
const AEON = {
  "clear-spindle": { file: "jb2a.ioun_stones.01.white.regeneration" },
  "dull-grey": { colors: { brightness: 0.9, saturate: -1 } },
  "agate-ellipsoid": { file: "jb2a.ioun_stones.02.purple.absorption", colors: { hue: 200 } },
  "azure-briolette": { file: "jb2a.ioun_stones.02.purple.absorption", colors: { hue: 670 } },
  "black-pearl": { file: "jb2a.ioun_stones.01.blue.insight", colors: { brightness: 0.2 } },
  "orange-prism": { file: "jb2a.ioun_stones.02.pink.fortitude", colors: { hue: 95 } },
  "gold-nodule": { file: "jb2a.ioun_stones.01.blue.awareness", colors: { hue: 525 } },
  "clear-quartz-octagon": { file: "jb2a.ioun_stones.01.pink.protection", colors: { brightness: 1, saturate: -1 } },
  "pearlescent-pyramid": { file: "jb2a.ioun_stones.02.pink.fortitude", colors: { brightness: 1, saturate: -1 } },
  "dusty-rose-prism": { file: "jb2a.ioun_stones.01.pink.fortitude", colors: { saturate: -0.2 } },
  "lavender-and-green-ellipsoid": { file: "jb2a.ioun_stones.02.purple.absorption", colors: { hue: 200 } },
  "pale-orange-rhomboid": { file: "jb2a.ioun_stones.01.blue.strength", colors: { saturate: -0.2, hue: 200 } },
  "pink-rhomboid": { file: "jb2a.ioun_stones.01.blue.strength", colors: { hue: 490 } },
  "tourmaline-sphere": { file: "jb2a.ioun_stones.02.red.intellect", colors: { brightness: 1.6, hue: -60 } },
  "western-star": { file: "jb2a.twinkling_stars.points04.orange", scale: 0.6 },
  "pale-lavender-ellipsoid": { file: "jb2a.ioun_stones.01.purple.absorption", colors: { brightness: 1.3 } },
  "pearly-white-spindle": { file: "jb2a.ioun_stones.02.white.sustenance" }
};

/**
 * Чистая: в броске урона сработали кубики Атаки исподтишка (rolls[0].options.damage.modifiers).
 * slug кубиков pf2e строит из подписи, а подпись — имя предмета: без моста pf2ru это «атака-исподтишка». Поэтому
 * кубики узнаются и по подписи, равной имени предмета Атаки исподтишка у самого актёра (names).
 */
export function hasSneakDice(rollOptions, names = []) {
  return (rollOptions?.damage?.modifiers ?? []).some((m) => (m?.slug === SNEAK_SLUG || names.includes(m?.label)) && m.enabled !== false && !m.ignored);
}

/** Чистая: вид камня вечных по slug -> {file, colors, scale}; не камень -> null. Неизвестный камень — обычный ioun stone. */
export function aeonLook(slug) {
  if (typeof slug !== "string" || !slug.startsWith(AEON_PREFIX)) return null;
  const look = AEON[slug.slice(AEON_PREFIX.length)] ?? {};
  return { file: look.file ?? "jb2a.ioun_stones.01", colors: look.colors ?? {}, scale: look.scale ?? 0.15 };
}

/** Чистая: план синхронизации камня вечных (защита от асинхронной загрузки текстур Sequencer и дублей). */
export function planStoneSync({ want, existingCount, pending, recentlyPlayed = false }) {
  if (!want) return existingCount > 0 ? "end" : "noop";
  if (pending || existingCount === 1) return "noop";
  if (existingCount > 1) return "dedup-play";
  return recentlyPlayed ? "noop" : "play";
}

/**
 * Чистая: нужно ли остановить AA-воркфлоу в AutomatedAnimations-WorkflowStart.
 * 1) Сообщение спасброска (saving-throw) не должно переигрывать анимацию исходной способности/заклинания.
 * 2) При создании региона (isTemplate) кастомная анимация с типом ontoken/melee/range уже сыграла на карточке.
 */
export function shouldStopWorkflow(data, anim) {
  if (data?.workflow?.flags?.pf2e?.context?.type === "saving-throw") return true;
  if (data?.isTemplate && anim?.isCustomized && anim.menu && !["templatefx", "preset"].includes(anim.menu)) return true;
  return false;
}

/** Чистая: стихия кинетика по предметам врат актёра ("fire" имеет приоритет над прочими; без врат -> null). */
export function kineticAuraElement(items) {
  let first = null;
  for (const item of items ?? []) {
    const slug = item?.system?.slug ?? item?.slug;
    const el = GATE_ELEMENTS[slug];
    if (!el) continue;
    if (el === "fire") return "fire";
    first ??= el;
  }
  return first;
}

const kineticAuraOriginals = new WeakMap();

/**
 * Чистая: подмена Effect: Kinetic Aura на стихию кинетика.
 * AA возвращает кэшированный объект из autorec без deepClone — поэтому запоминаем исходные поля в WeakMap
 * и на каждом срабатывании выставляем точный путь для текущей стихии (включая возврат огня для fire-gate).
 */
export function patchKineticAura(data, anim, hasFile) {
  if (!data?.activeEffect || !anim?.primary?.video) return false;
  const slug = data?.item?.slug ?? data?.item?.system?.slug;
  if (slug !== KINETIC_AURA_SLUG) return false;
  if (!kineticAuraOriginals.has(anim)) {
    kineticAuraOriginals.set(anim, {
      enableCustom: anim.primary.video.enableCustom,
      customPath: anim.primary.video.customPath,
      elevation: anim.primary.options?.elevation
    });
  }
  const orig = kineticAuraOriginals.get(anim);
  const actor = data.token?.actor ?? data.item?.actor;
  const elem = kineticAuraElement(actor?.items);
  const look = elem ? KINETIC_AURA_FILES[elem] : null;
  if (!look || !hasFile(look.file)) {
    anim.primary.video.enableCustom = orig.enableCustom;
    anim.primary.video.customPath = orig.customPath;
    if (anim.primary.options && orig.elevation !== undefined) anim.primary.options.elevation = orig.elevation;
    return false;
  }
  anim.primary.video.enableCustom = true;
  anim.primary.video.customPath = look.file;
  if (look.elevation !== undefined && anim.primary.options) anim.primary.options.elevation = look.elevation;
  return true;
}

/**
 * Чистая: нужно ли вручную проиграть AA на карточке healing-заклинания (AA в case "heal" ждёт DamageRoll и молчит).
 * Играем только на самой карточке без броска урона/исцеления, без AOE (шаблоны играют на createRegion) и без кнопки
 * spell-damage — кроме spirit-link, где pf2e-automato переносит ПЗ напрямую без DamageRoll.
 */
export function needsHealCastAnimation(message, item) {
  if (!item || item.type !== "spell") return false;
  if (message?.isRoll || message?.isDamageRoll || message?.flags?.pf2e?.context?.type) return false;
  const traits = item.system?.traits?.value ?? [];
  if (!traits.includes("healing")) return false;
  const desc = item.system?.description?.value ?? "";
  if (item.system?.area || /@Template/i.test(desc)) return false;
  const slug = item.slug ?? item.system?.slug;
  if (slug === SPIRIT_LINK_SLUG) return true;
  if (Object.keys(item.system?.damage ?? {}).length > 0) return false;
  if (/data-action=["']spell-damage["']/.test(message?.content ?? "")) return false;
  if (/@Damage\[/i.test(desc)) return false;
  return true;
}

/**
 * Чистая: находит синтетический strike.item (Rule Element Strike на родословной/черте: Рога, Hoof, Jaws),
 * который aa-pf2e пропускает, т.к. message.item указывает на ancestry/feat, а не на weapon/melee.
 */
export function resolveSyntheticStrike(message, actor, { playOnDamage = true, playOnMiss = false } = {}) {
  if (!message || !actor) return null;
  if (["weapon", "melee"].includes(message.item?.type)) return null;
  const ctx = message.flags?.pf2e?.context ?? {};
  const ctxType = ctx.type ?? "";
  const isDamage = ctxType === "damage-roll" || !!message.isDamageRoll;
  const isAttack = !isDamage && ctxType.includes("attack");
  if (playOnDamage ? !isDamage : !isAttack) return null;
  if (!playOnDamage && !playOnMiss && ctx.outcome && !["success", "criticalSuccess"].includes(ctx.outcome)) return null;
  const domains = ctx.domains ?? [];
  const strikeFlag = message.flags?.pf2e?.strike;
  const isStrike = !!strikeFlag || domains.includes("strike-damage") || domains.includes("strike-attack-roll");
  if (!isStrike) return null;

  const strikes = (actor.system?.actions ?? []).filter((a) => a?.type === "strike" && a.item);
  if (!strikes.length) return null;

  if (strikeFlag?.name) {
    const byName = strikes.find((s) => s.label === strikeFlag.name || s.item?.name === strikeFlag.name);
    if (byName) return byName.item;
  }
  if (Number.isInteger(strikeFlag?.index)) {
    const byIdx = actor.system?.actions?.[strikeFlag.index];
    if (byIdx?.type === "strike" && byIdx.item) return byIdx.item;
  }
  const slugOpt = (ctx.options ?? []).find((o) => typeof o === "string" && o.startsWith("item:slug:"));
  if (slugOpt) {
    const slug = slugOpt.slice("item:slug:".length);
    const bySlug = strikes.find((s) => s.slug === slug || s.item?.slug === slug);
    if (bySlug) return bySlug.item;
  }
  const originUuid = message.flags?.pf2e?.origin?.uuid;
  if (originUuid) {
    const matching = strikes.filter((s) => s.item?.uuid === originUuid);
    if (matching.length === 1) return matching[0].item;
  }
  return null;
}

const on = () => modeOf("macro") !== "off";
const has = (file) => !!globalThis.Sequencer && !!game.modules.get("sequencer")?.active && !!Sequencer.Database?.entryExists?.(file);
const jb2aMacros = () => !!game.modules.get(JB2A_MACROS)?.active;
const isMyTurnToPlay = (message) => on() && message.author?.id === game.user.id && !(game.user.isGM && !isLeader());

async function onSneak(message) {
  if (!isMyTurnToPlay(message)) return;
  if (message.flags?.pf2e?.context?.type !== "damage-roll" || !has(SNEAK_FILE)) return;
  const names = (message.actor?.items ?? []).filter((i) => i.system?.slug === SNEAK_SLUG).map((i) => i.name);
  if (!hasSneakDice(message.rolls?.[0]?.options, names)) return;
  if (jb2aMacros() && /Sneak Attack/.test(message.flavor ?? "")) return;   // jb2a-macros сыграет сам
  const target = fromUuidSync(message.flags.pf2e.context.target?.token ?? "")?.object ?? null;
  const at = target ?? message.token?.object;
  if (!at) return;
  new Sequence({ moduleName: MOD, softFail: true }).effect().file(SNEAK_FILE).atLocation(at).scaleToObject(1.4).fadeIn(150).fadeOut(400).play();
}

function collectTargets(message) {
  const uuid = message.flags?.pf2e?.context?.target?.token;
  const ctxTarget = uuid ? fromUuidSync(uuid)?.object ?? null : null;
  if (ctxTarget) return [ctxTarget];
  return Array.from(game.user?.targets ?? []);
}

async function onHealCast(message) {
  if (!isMyTurnToPlay(message) || !globalThis.AutomatedAnimations?.playAnimation) return;
  const originUuid = message.flags?.pf2e?.origin?.uuid;
  const item = message.item ?? (originUuid ? fromUuidSync(originUuid) : null);
  if (!needsHealCastAnimation(message, item)) return;
  const token = message.token?.object ?? message.actor?.getActiveTokens?.()?.[0];
  if (!token) return;
  const targets = collectTargets(message);
  await AutomatedAnimations.playAnimation(token, item, { targets });
}

async function onSyntheticStrike(message) {
  if (!isMyTurnToPlay(message) || !globalThis.AutomatedAnimations?.playAnimation) return;
  const playOnDamage = !!game.settings?.get?.("autoanimations", "playonDamageCore");
  const playOnMiss = !!game.settings?.get?.("autoanimations", "playonmiss");
  const strikeItem = resolveSyntheticStrike(message, message.actor, { playOnDamage, playOnMiss });
  if (!strikeItem) return;
  const token = message.token?.object ?? message.actor?.getActiveTokens?.()?.[0];
  if (!token) return;
  const targets = collectTargets(message);
  await AutomatedAnimations.playAnimation(token, strikeItem, { targets, hitTargets: targets });
}

const stoneName = (token, item) => `${MOD}-aeon-${token.id}-${item.id}`;
const pendingStones = new Set();
const stoneTimers = new Map();
const stonePlayedAt = new Map();
const STONE_DEBOUNCE_MS = 350;
const STONE_COOLDOWN_MS = 2500;

function clearStoneTimer(name) {
  const t = stoneTimers.get(name);
  if (t !== undefined) { clearTimeout(t); stoneTimers.delete(name); }
}

function playStone(token, item, look, name) {
  return new Sequence({ moduleName: MOD, softFail: true })
    .effect().file(look.file).attachTo(token, { followRotation: false }).scale(look.scale)
    .spriteOffset({ y: 0.5 }, { gridUnits: true }).filter("ColorMatrix", look.colors).zeroSpriteRotation()
    .animateProperty("sprite", "position.y", { from: 0, to: 0.5, duration: 3000, gridUnits: true })
    .animateProperty("sprite", "position.y", { from: 0.5, to: 0, duration: 3000, gridUnits: true, fromEnd: true })
    .loopProperty("spriteContainer", "rotation", { from: 0, to: 360, duration: 6000 })
    .loopProperty("sprite", "rotation", { values: [0, -30, 0, 30], duration: 1500, pingPong: true })
    .scaleIn(0, 800).scaleOut(0, 800)
    .tieToDocuments(item).persist().locally().name(name)
    .play();
}

function runStoneSync(token, item, look, name) {
  if (!token || token.destroyed || !on() || !has("jb2a.ioun_stones")) return;
  const existingCount = Sequencer.EffectManager.getEffects({ name, object: token }).length;
  const want = !!item.isInvested && has(look.file) && !(jb2aMacros() && item.name.includes("Aeon Stone"));
  const recentlyPlayed = Date.now() - (stonePlayedAt.get(name) ?? 0) < STONE_COOLDOWN_MS;
  const action = planStoneSync({ want, existingCount, pending: pendingStones.has(name), recentlyPlayed });
  if (action === "end") {
    pendingStones.delete(name);
    stonePlayedAt.delete(name);
    Sequencer.EffectManager.endEffects({ name, object: token });
  } else if (action === "play" || action === "dedup-play") {
    pendingStones.add(name);
    const start = action === "dedup-play"
      ? Promise.resolve(Sequencer.EffectManager.endEffects({ name, object: token }))
      : Promise.resolve();
    start
      .then(() => {
        if (!item.isInvested || token.destroyed) return;
        if (Sequencer.EffectManager.getEffects({ name, object: token }).length > 0) return;
        stonePlayedAt.set(name, Date.now());
        return playStone(token, item, look, name);
      })
      .catch((e) => console.error(`${MOD} | animation aeon`, e))
      .finally(() => pendingStones.delete(name));
  }
}

/** Камни вечных токена: настроенному — ровно один эффект, ненастроенному — нет. Схлопывает пачку хуков загрузки. */
function syncToken(token) {
  if (!token?.actor || !on()) return;
  for (const item of token.actor.items) {
    const look = aeonLook(item.system?.slug);
    if (!look) continue;
    const name = stoneName(token, item);
    if (!item.isInvested) {
      clearStoneTimer(name);
      stonePlayedAt.delete(name);
      if (globalThis.Sequencer) Sequencer.EffectManager.endEffects({ name, object: token });
      continue;
    }
    clearStoneTimer(name);
    stoneTimers.set(name, setTimeout(() => {
      stoneTimers.delete(name);
      runStoneSync(token, item, look, name);
    }, STONE_DEBOUNCE_MS));
  }
}

const syncActor = (actor) => { for (const token of actor?.getActiveTokens?.() ?? []) syncToken(token); };
const syncScene = () => { for (const token of canvas?.tokens?.placeables ?? []) syncToken(token); };
const isStone = (item) => !!aeonLook(item?.system?.slug);

export function init() {
  if (!globalThis.Hooks) return;
  const safe = (id, fn) => (...a) => { try { fn(...a); } catch (e) { console.error(`${MOD} | animation ${id}`, e); } };
  Hooks.on("AutomatedAnimations-WorkflowStart", safe("aa workflow", (data, anim) => {
    if (!on()) return;
    if (shouldStopWorkflow(data, anim)) { data.stopWorkflow = true; return; }
    patchKineticAura(data, anim, has);
  }));
  Hooks.on("createChatMessage", (m) => {
    onSneak(m).catch((e) => console.error(`${MOD} | animation sneak attack`, e));
    onHealCast(m).catch((e) => console.error(`${MOD} | animation heal cast`, e));
    onSyntheticStrike(m).catch((e) => console.error(`${MOD} | animation synthetic strike`, e));
  });
  Hooks.on("drawToken", safe("aeon draw", (token) => syncToken(token)));   // сцена загружена, токен создан/перерисован
  Hooks.on("canvasReady", safe("aeon canvas", () => syncScene()));         // после готовности сцены и базы Sequencer
  Hooks.once("sequencerReady", safe("aeon seq", () => syncScene()));       // если drawToken сработал раньше индексации JB2A
  for (const hook of ["createItem", "updateItem"]) Hooks.on(hook, safe("aeon item", (item) => { if (isStone(item)) syncActor(item.actor); }));
  Hooks.on("deleteItem", safe("aeon delete", (item) => {
    if (!isStone(item) || !globalThis.Sequencer) return;
    for (const token of item.actor?.getActiveTokens?.() ?? []) {
      const name = stoneName(token, item);
      clearStoneTimer(name);
      pendingStones.delete(name);
      stonePlayedAt.delete(name);
      Sequencer.EffectManager.endEffects({ name, object: token });
    }
  }));
}
