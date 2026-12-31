// «А что, если?»: шансы четырёх степеней по данным пробы (check-hook.probe) и то, что из них показать. Чистый расчёт.
import { degreeFromTotal } from "./util.mjs";
import { finalDegrees } from "./turn-model.mjs";

/** Доли [крит. провал, провал, успех, крит. успех]; повторяет выбор кости и сдвиги степеней Check.roll pf2e. */
export function odds({ mod, dc, adjustments = [], rollTwice = false, substitutions = [], options = new Set() }) {
  const sub = substitutions.find((s) => s.required && s.selected) ?? substitutions.find((s) => s.selected);
  const has = (kind, twice) => options.has(kind) || sub?.effectType === kind || rollTwice === twice;
  const cancel = has("fortune", "keep-higher") && has("misfortune", "keep-lower");   // удача и неудача гасят друг друга: обычный d20

  const degree = (die, natural) => {
    const total = die + mod;
    const post = [`check:total:${total}`, `check:total:delta:${total - dc}`, ...(natural ? [`check:total:natural:${die}`, `check:roll:total:natural:${die}`] : [])];
    const all = new Set([...post, ...options]);
    const records = adjustments
      .filter((a) => a.predicate?.test(a.options ? new Set([...post, ...a.options]) : all) ?? true)
      .map((a) => ({ adjustments: a.adjustments }));
    return finalDegrees({ records })[degreeFromTotal(total, dc, die)];
  };

  const out = [0, 0, 0, 0];
  if (sub && !cancel) out[degree(Number(sub.value), false)] = 1;
  else for (let die = 1; die <= 20; die++) {
    const ways = cancel || !rollTwice ? 20 : rollTwice === "keep-higher" ? 2 * die - 1 : 41 - 2 * die;   // из 400
    out[degree(die, true)] += ways;
  }
  return sub && !cancel ? out : out.map((n) => n / 400);
}

/** Цвета полосы по пикселям: границы размыты, редкой степени остаётся чистая середина. */
function stripe(shares, colors, n = 130) {
  const total = shares.reduce((a, b) => a + b, 0);
  const parts = shares.map((s, d) => ({ w: s / total, color: colors[d] })).filter((p) => p.w);
  let end = 0;
  for (const p of parts) p.end = (end += p.w);
  const mix = (a, b, t) => [16, 8, 0].reduce((out, s) => out | Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t) << s, 0);
  return Array.from({ length: n }, (_, i) => {
    const x = (i + 0.5) / n;
    for (let j = 0; j + 1 < parts.length; j++) {
      const blur = Math.min(0.03, parts[j].w / 3, parts[j + 1].w / 3), off = x - parts[j].end;
      if (Math.abs(off) < blur) return mix(parts[j].color, parts[j + 1].color, (off + blur) / (2 * blur));
    }
    return (parts.find((p) => x <= p.end) ?? parts.at(-1)).color;
  });
}

const COLORS = [0xb00000, 0xc8590f, 0x1f3fbf, 0x1d6b1d];   // «Степени успеха», провал светлее: рядом с крит. провалом не сливается

/**
 * Что на плашке: words — одна самая вероятная степень или две близкие (по порядку степеней); percents — только точный вид.
 * Без чисел ширины округлены до восьмых; невозможная степень не рисуется, редкая видна всегда.
 */
export function view(p, exact) {
  const shares = p.map((v) => (v > 0 ? (exact ? Math.max(0.05, v) : Math.max(1, Math.round(v * 8))) : 0));
  const [top, next] = [0, 1, 2, 3].sort((a, b) => p[b] - p[a]);
  const words = p[next] > 0 && p[top] - p[next] <= 0.1 + 1e-9 ? [top, next].sort((a, b) => a - b) : [top];
  const percent = (v) => (!v ? null : v < 0.01 ? "<1%" : v > 0.99 && v < 1 ? ">99%" : `${Math.round(v * 100)}%`);
  return { words, shares, stripe: stripe(shares, COLORS), percents: exact ? p.map(percent) : null };
}
