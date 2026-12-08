// The rail's chapters: as you walk it, each category opens with a title and a line. Shops with other
// categories get the category's own name. Words to rewrite freely.
const CHAPTERS: Record<string, { title: string; line: string }> = {
  'Coats & jackets': { title: 'Long coats for long walks', line: 'Wool, gabardine and teddy, cut to fall past the knee.' },
  'Knits': { title: 'Quiet knits, loud layers', line: 'Soft wool under hard edges.' },
  'Shirts & tees': { title: 'Shirts that do the talking', line: 'Oversized, tucked in, or thrown over everything.' },
  'Sweatshirts & hoodies': { title: 'Off duty, on the street', line: 'Washed fleece and wide denim for the long way home.' },
  'Trousers & jeans': { title: 'Wide as the street', line: 'Denim and tailoring that pool at the ankle.' },
  'Bags & accessories': { title: 'The last word', line: 'The bag, the belt and the scarf that tie it together.' },
};

export function chapterFor(category: string | null) {
  const c = category ?? 'The rail';
  return CHAPTERS[c] ?? { title: c, line: '' };
}

/** The front page is a daily paper: today's issue number (day of the year) and dateline. */
export function edition(d = new Date()) {
  const no = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 0)) / 864e5);
  return { no, vol: Math.max(1, d.getFullYear() - 2025), date: d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) };
}

/** Looks of the day: a handful of looks picked fresh each day (the same for everyone all day). */
export const TODAY = { title: 'Looks of the day', line: (d: Date) => `Picked for ${d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}. Tomorrow, new ones.` };

export function todaysPicks<T extends { id: string }>(looks: T[], count = 4, day = new Date()): T[] {
  if (looks.length <= count + 2) return []; // too few to make "today" mean anything
  let seed = day.getFullYear() * 10000 + (day.getMonth() + 1) * 100 + day.getDate();
  const rand = () => { // mulberry32: small, fast, and the same sequence for the same day
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pool = [...looks];
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool.slice(0, count);
}

/** The rail in walking order: today's looks first, then everything else by category. */
export function walkingOrder<T extends { id: string }>(looks: T[], day = new Date()) {
  const picks = todaysPicks(looks, 4, day);
  const ids = new Set(picks.map(p => p.id));
  return { order: [...picks, ...looks.filter(p => !ids.has(p.id))], today: picks.length };
}
