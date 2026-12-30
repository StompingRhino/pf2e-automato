// Недееспособность (без сознания, Шок, паралич, окаменение) для Ударов и использования предметов: pf2e сам их не запрещает.
// Зовут гейты: impulse-gate (карточка, сотворение, расходник), melee-reach (атака), maneuver-gate (действие с проверкой). Alt обходит вызывающий.
import { actGate } from "../turn-prompts.mjs";

// «use actions that require only the use of your mind (as determined by the GM)» — берём concentrate без движения, рук и голоса; иное решит Alt
const BODY = ["manipulate", "move", "attack", "auditory", "linguistic"];
export const mindOnly = (slug, traits = []) => slug === "recall-knowledge" || (slug !== "seek" && traits.includes("concentrate") && !traits.some((t) => BODY.includes(t)));   // seek: «you can't Seek while paralyzed»

/** true — действия нет (предупреждение показано). */
export const cantActBlocked = (actor, slug, traits) => !actGate(actor, null, { mind: mindOnly(slug, traits) });
