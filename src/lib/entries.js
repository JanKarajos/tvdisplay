// Položka poradia môže byť tá istá pieseň viackrát s inými slohami, napr. na začiatku sloha 1,
// po kázni slohy 2–3. Kľúč položky: "<id>#<od>-<do>" (slohy od 1; "do" prázdne = do konca),
// pri zhode ešte ".2", ".3"… Kľúč bez "#" je celá pieseň (ako doteraz).
const ENTRY = /^(.*)#(\d+)-(\d*)(?:\.\d+)?$/;

export function parseEntry(key) {
  const m = ENTRY.exec(typeof key === 'string' ? key : '');
  if (!m) return { id: key, from: null, to: null };
  return { id: m[1], from: Number(m[2]), to: m[3] ? Number(m[3]) : null };
}

export const entryBase = (key) => parseEntry(key).id;

export function makeEntry(id, from, to, existing = []) {
  const base = `${id}#${from}-${to ?? ''}`;
  let key = base;
  for (let n = 2; existing.includes(key); n++) key = `${base}.${n}`;
  return key;
}

// Rozsah strán (od 0) pre položku a pieseň s pageCount stranami
export function entryPages(key, pageCount) {
  const { from, to } = parseEntry(key);
  const last = Math.max(0, pageCount - 1);
  const first = Math.min(last, Math.max(0, (from || 1) - 1));
  return { first, last: to ? Math.max(first, Math.min(last, to - 1)) : last };
}

export function verseLabel(key) {
  const { from, to } = parseEntry(key);
  if (!from) return '';
  if (to === from) return `sloha ${from}`;
  return to ? `slohy ${from}–${to}` : `od slohy ${from}`;
}

// Prvá pozícia piesne v poradí (podľa id, bez ohľadu na slohy); -1 ak nie je
export const playlistPosition = (ids, id) => ids.findIndex((key) => entryBase(key) === id);
