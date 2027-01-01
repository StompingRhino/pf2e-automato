// «А что, если?» при наведении: Стихийный взрыв и действия с проверкой против СЛ цели (Захват, Финт, Деморализация и т. п.).
// Источник для whatif-hover: { actor, key, own: { targets, aimed — нужна чистая проверка по скрытой цели, ready(), far(doc), odds(doc, mode) } }.
import { MOD } from "./util.mjs";
import { EXTERNAL } from "./compat.mjs";
import { farFor } from "./builtin/melee-reach.mjs";
import { violationFor } from "./builtin/maneuver-gate.mjs";
import { farFrom } from "./range.mjs";
import { chance, unseenBy } from "./whatif.mjs";

const firstToken = (actor) => actor.getActiveTokens(true, true)[0];   // тот же, что берут attack() и use() pf2e

/* ---------- Стихийный взрыв ---------- */

const AURA = "self:effect:kinetic-aura";

/**
 * pf2e не даёт передать в attack() свои опции, цель и createMessage, поэтому у СВОЕГО экземпляра ElementalBlast подменены два поля:
 * statistic — чтобы дописать метку пробы и цель в бросок, actor — чтобы attack() не мерил дальность до первой цели в таргете и не ругался.
 */
export function blastRef(actor, element, damageType, melee, n) {
  let memo = null;   // конструктор собирает все конфигурации: один на тик перерисовки
  const build = () => {
    if (memo) return memo;
    queueMicrotask(() => { memo = null; });
    const blast = new game.pf2e.ElementalBlast(actor), config = blast.configs.find((c) => c.element === element);
    return (memo = { blast, config });
  };
  const far = (doc) => {
    const src = firstToken(actor)?.object, { blast, config } = build();
    if (!src || !config || !doc.object) return null;
    if (!melee) return farFrom(src.distanceTo(doc.object), config.range.max);
    const extra = blast.infusion?.traits.melee ?? [], item = blast.item;   // настой даёт ближнему взрыву «досягаемость»
    return farFor(actor, extra.length ? item.clone({ system: { traits: { value: [...item.system.traits.value, ...extra] } } }, { keepId: true }) : item, src, doc.object);
  };
  return {
    actor, key: `${actor.uuid}|blast|${element}|${damageType}|${melee}|${n}`,
    own: {
      targets: ["creature", "hazard"], aimed: true,
      ready: () => !!actor.rollOptions?.all?.[AURA] && !!build().config,   // без ауры pf2e взрыв не бросает
      far,
      async odds(doc, mode) {
        if (!actor.rollOptions.all[AURA] || (!melee && far(doc))) return null;
        const { blast, config } = build(), real = blast.statistic, token = firstToken(actor);
        const type = damageType || config?.damageTypes.find((d) => d.selected)?.value;
        if (!config || !type) return null;
        blast.actor = { rollOptions: actor.rollOptions, getActiveTokens: () => [] };
        const found = await chance((mark) => {
          blast.statistic = {
            label: real.label, check: real.check,
            extend: (o) => {
              const stat = real.extend(o), roll = stat.roll.bind(stat);
              stat.roll = (p) => roll({ ...p, target: doc.actor, token, extraRollOptions: [...p.extraRollOptions, mark], skipDialog: true, createMessage: false });
              return stat;
            }
          };
          return blast.attack({ element, damageType: type, melee, mapIncreases: n });
        }, mode, unseenBy(token, doc));
        // штраф — из подписи кнопки pf2e («+4 (МШАА −4)»): сам он учитывает проворность и чужие поправки
        const penalty = n ? Number(config.maps?.[melee ? "melee" : "ranged"]?.[`map${n}`]?.match(/[-−]\d+(?=\D*$)/)?.[0].replace("−", "-")) || 0 : 0;
        return found && { ...found, attack: true, penalty };
      }
    }
  };
}

/* ---------- действия с проверкой против цели ---------- */

/**
 * Группа — всё из game.pf2e.actions, где СЛ берётся у цели (difficultyClass — имя защиты или навыка).
 * escape: СЛ того, кто держит, а чей это захват, по наведению не узнать; у модуля свой сценарий (escape.mjs).
 * map — multipleAttackPenalty действия pf2e, как его передаст кнопка: 1 и 2 — вторая и третья атака, 0.8 и 1.6 — то же быстрым.
 * statistic — навык кнопки, если он не обычный для действия («Произвести впечатление» Выступлением).
 */
export function actionRef(actor, slug, variant, map = 0, statistic = undefined) {
  const action = game.pf2e?.actions?.get?.(slug);
  if (!action || slug === "escape" || typeof action.difficultyClass !== "string" || typeof action.statistic !== "string") return null;
  if (variant ? !action.variants?.has(variant) : action.variants?.size > 1) return null;   // pf2e без варианта не бросит
  const broken = (doc) => violationFor(slug, actor, firstToken(actor), doc);
  async function roll(doc, mode, stat = statistic) {
    const found = await chance(async (mark) => (await action.use({ actors: [actor], target: doc.object, variant, statistic: stat, rollOptions: [mark], ...(map && { multipleAttackPenalty: map }), message: { create: false } }))?.length || null, mode);
    return found && { ...found, check: true, penalty: Math.round(Math.min(2, map) * -5) || 0 };
  }
  return {
    actor, key: `${actor.uuid}|action|${slug}|${variant ?? ""}|${map}|${statistic ?? ""}`,
    own: {
      aimed: !!action.traits?.includes("attack") || ["demoralize", "feint"].includes(slug),   // остальные (Обмануть, Спрятаться, Красться) в существо не нацелены
      targets: ["creature"],   // pf2e целью действия берёт только существо
      ready: () => !!actor.getStatistic?.(statistic ?? action.statistic),   // без навыка use() показал бы ошибку
      far: (doc) => { const v = broken(doc); return v?.key === "reach" || v?.key === "range30" ? { d: Math.round(v.d), r: v.r } : null; },
      async odds(doc, mode) {
        if (!doc.object || broken(doc)) return null;   // требования не выполнены — броска не будет
        return roll(doc, mode);
      },
      // манёвр атакой заклинания (maneuver.mjs): руки и досягаемость не нужны, дальность — заклинания
      spell: (doc, mode) => (doc.object ? roll(doc, mode, "spell-attack") : null)
    }
  };
}

const SAVES = ["fortitude", "reflex", "will"];
/** Единственная проверка против защиты цели в тексте способности: `@Check[thievery|defense:reflex]` -> параметры | null (нет или их несколько). */
export function textCheck(html) {
  const found = new Map();
  for (const [, raw] of String(html ?? "").matchAll(/@Check\[([^\]]+)\]/g)) {
    const p = Object.fromEntries(raw.split("|").map((s, i) => { const [k, ...v] = s.trim().split(":"); return v.length ? [k, v.join(":").trim()] : [i ? k : "type", i ? true : k]; }));
    const against = p.against ?? p.defense;
    p.type = p.type?.toLowerCase();   // pf2e приводит к slug («Athletics»)
    if (p.type && p.rollerRole !== "target" && !p.type.includes(",") && !SAVES.includes(p.type) && against && !p.dc) found.set(`${p.type}|${against}`, { ...p, against });
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

/** Способность, чья проверка записана в описании (Грязный приём): бросок — как у ссылки pf2e в карточке. Требований её текста не знаем. */
export function textRef(actor, item) {
  const p = textCheck(item._source?.system?.description?.value);
  if (!p) return null;
  const list = (s) => String(s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const traits = [...new Set([...("overrideTraits" in p ? [] : item.system.traits?.value ?? []), ...list(p.traits)])], shift = Number(p.adjustment) || 0;
  const stat = () => actor.getStatistic?.(p.type, { item }), cost = "overrideTraits" in p ? null : item.actionCost;
  // то же, что допишет ссылка pf2e (InlineRollLinks, createActionOptions): на эти опции смотрят бонусы и штрафы
  const options = [...traits, ...traits.map((t) => `item:trait:${t}`), ...list(p.options), `target:action:slug:${item.slug}`,
    ...(cost ? [`action:${item.slug}`, `action:cost:${cost.value}`, `self:action:slug:${item.slug}`, `self:action:cost:${cost.value}`, ...(item.system.traits?.value ?? []).map((t) => `self:action:trait:${t}`)] : [])];
  return {
    actor, key: `${actor.uuid}|text|${item.id}`,
    own: {
      aimed: traits.includes("attack"), targets: ["creature"], ready: () => !!stat(), far: () => null,
      async odds(doc, mode) {
        if (!doc.actor.getStatistic?.(p.against)) return null;
        const found = await chance((mark) => stat().roll({
          extraRollOptions: [...options, mark], traits, item, target: doc.actor, token: firstToken(actor),
          dc: { slug: p.against, modifiers: shift ? [new game.pf2e.Modifier({ label: "PF2E.InlineCheck.DCAdjustment", modifier: shift })] : [] }, skipDialog: true, createMessage: false
        }), mode);
        return found && { ...found, check: true };
      }
    }
  };
}

/* ---------- кнопки действий Token Action HUD (компендиум pf2e.action-macros) ---------- */

const macros = new Map();   // id макроса -> [slug, вариант]

/** Действие и вариант из команды макроса: `game.pf2e.actions.createADiversion({ event, variant: 'gesture' })`. */
export function parseMacro(command) {
  const [, got, name] = String(command).match(/game\.pf2e\.actions\.(?:get\(\s*["']([\w-]+)["']|(\w+)\()/) ?? [];
  const slug = got ?? name?.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  return slug ? [slug, String(command).match(/variant:\s*["']([\w-]+)["']/)?.[1]] : null;
}

export async function loadMacros() {
  try {
    for (const m of (await game.packs?.get("pf2e.action-macros")?.getDocuments()) ?? []) { const found = parseMacro(m.command); if (found) macros.set(m.id, found); }
  } catch (e) { console.warn(`${MOD} | whatif macros`, e); }
}

export const macroRef = (actor, id) => (macros.has(id) ? actionRef(actor, ...macros.get(id)) : null);

/* ---------- окно Basic Action Macros (PF2e Workbench) ---------- */

const windows = new WeakMap();   // окно -> { actor, actions: номер кнопки -> { action, options } }

/** Кто действует, окно не сообщает: как и оно само, берём выделенный токен, иначе своего персонажа — в момент открытия. */
export async function noteWorkbench(app) {
  if (app?.id !== EXTERNAL.workbenchActions || windows.has(app)) return;
  const actor = [...canvas.tokens.controlled.map((t) => t.actor), game.user.character].find((a) => ["character", "npc", "familiar"].includes(a?.type));
  if (!actor || !String(app.title).includes(actor.name)) return;
  const actions = new Map();
  windows.set(app, { actor, actions });
  try {
    const c = await app._prepareContext({});
    for (const x of [c.encounter, c.exploration, c.downtime].flat()) if (x) actions.set(x.idx, x.action);
  } catch (e) { console.warn(`${MOD} | whatif workbench`, e); }
}

/**
 * Кнопка этого окна: data-action — номер действия, data-map — штраф («-4»); в бросок он уходит делённым на -5.
 * «Деморализация» здесь — макрос Workbench: навык, язык и бонусы выбирают в его диалоге уже после нажатия. Не угадываем — молчит.
 */
export function workbenchRef(button, app = foundry.applications.instances.get(EXTERNAL.workbenchActions)) {
  const { actor, actions } = windows.get(app) ?? {}, { action, options } = actions?.get(Number(button.dataset.action)) ?? {};
  if (!actor?.isOwner || !action?.slug) return null;
  const map = -Number(button.dataset.map ?? 0) / 5 || 0;
  const parent = [...game.pf2e.actions.values()].find((a) => a.variants?.size && [...a.variants.values()].includes(action));
  return actionRef(actor, parent?.slug ?? action.slug, parent && action.slug, map, options?.statistic);
}
