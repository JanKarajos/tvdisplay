// Akcie ovládania. Vždy posielajú iba zmenené polia, nikdy celý (možno zastaraný) stav.
//
// Tok omše: piesne sa klikaním radia do poradia (selectedSongIds). "Ďalej" prechádza strofy
// a na poslednej strofe automaticky zobrazí ďalšiu položku poradia.
import { stateClient } from '../api/stateClient';
import { describeItem } from '../api/api';
import { getPageCount } from './lyrics';
import { toast } from './toast';
import { entryBase, entryPages, makeEntry, parseEntry, playlistPosition, verseLabel } from './entries';

const current = () => stateClient.getState();
const patch = (p) => stateClient.patch(p);
const playlist = () => current().selectedSongIds || [];

// Pozícia v poradí: aktuálna položka, inak posledná zobrazená z poradia (po vložení piesne mimo poradia)
function playlistIndex(s = current()) {
  const ids = s.selectedSongIds || [];
  const idx = ids.indexOf(s.currentSongId);
  return idx >= 0 ? idx : ids.indexOf(s.lastPlaylistId);
}

export function nextInPlaylist(s = current()) {
  const ids = s.selectedSongIds || [];
  return ids[playlistIndex(s) + 1] || null;
}

export function prevInPlaylist(s = current()) {
  const ids = s.selectedSongIds || [];
  const idx = playlistIndex(s);
  return idx > 0 ? ids[idx - 1] : null;
}

export const actions = {
  // Zobrazí položku hneď (pieseň, žalm, obrázok, PDF)
  showId(id) {
    const inPlaylist = playlist().includes(id);
    return patch({
      currentSongId: id,
      currentPage: Math.max(0, (parseEntry(id).from || 1) - 1), // pieseň opakovaná v poradí začne zvolenou slohou
      nextSongId: null,
      ...(inPlaylist ? { lastPlaylistId: id } : {}),
    });
  },

  show(item) {
    return actions.showId(item.id);
  },

  // "Ďalej": ďalšia strofa, na poslednej strofe ďalšia položka poradia
  next(song) {
    const s = current();
    if (s.currentSongId && song) {
      const { last } = entryPages(s.currentSongId, getPageCount(song)); // iba zvolené slohy
      const page = Math.min(s.currentPage || 0, last);
      if (page < last) return patch({ currentPage: page + 1 });
    }
    const nextId = nextInPlaylist(s);
    return nextId ? actions.showId(nextId) : undefined;
  },

  // "Späť": predchádzajúca strofa, na prvej strofe predchádzajúca položka poradia
  prev(song) {
    const s = current();
    const { first } = entryPages(s.currentSongId, getPageCount(song));
    const page = Math.min(s.currentPage || 0, Math.max(0, getPageCount(song) - 1));
    if (page > first) return patch({ currentPage: page - 1 });
    const prevId = prevInPlaylist(s);
    return prevId ? actions.showId(prevId) : undefined;
  },

  goToPage(page) {
    return patch({ currentPage: page });
  },

  toggleHide() {
    return patch({ isHidden: !current().isHidden });
  },

  clear() {
    return patch({ currentSongId: null, isHidden: false, currentPage: 0 });
  },

  setBackground(background) {
    return patch({ background });
  },

  setSettings(settings) {
    return patch({ settings });
  },

  // Pridá do poradia (na koniec alebo hneď za aktuálnu položku)
  addToPlaylist(id, { afterCurrent = false, silent = false } = {}) {
    const ids = playlist();
    // Pieseň už v poradí je: ovládanie sa opýta, od ktorej slohy ju zobraziť znova (DuplicateDialog)
    if (!silent && playlistPosition(ids, id) >= 0 && describeItem(id).kind === 'song') {
      window.dispatchEvent(new CustomEvent('tvdisplay:repeat-song', { detail: { id, afterCurrent } }));
      return undefined;
    }
    if (ids.includes(id)) {
      if (!silent) toast(`„${describeItem(id).title}“ už je v poradí`);
      return undefined;
    }
    const at = afterCurrent ? playlistIndex() + 1 : ids.length;
    const next = [...ids.slice(0, at), id, ...ids.slice(at)];
    if (!silent) toast(`${at + 1}. ${describeItem(id).title}`, { tone: 'ok' });
    return patch({ selectedSongIds: next });
  },

  // Modlitby pred omšou: uložený zoznam dá na začiatok poradia v uloženom poradí
  // (modlitba, ktorá už v poradí je, sa presunie na svoje miesto, nezdvojí sa)
  addPrayers() {
    const ids = playlist();
    const prayers = (current().prayerIds || []).filter((id) => describeItem(id).kind !== 'missing');
    const next = [...prayers, ...ids.filter((id) => !prayers.includes(id))];
    if (!prayers.length || next.every((id, i) => id === ids[i])) {
      toast('Modlitby pred omšou už sú na začiatku poradia');
      return undefined;
    }
    toast(`Modlitby pred omšou na začiatku poradia: ${prayers.length}`, { tone: 'ok' });
    return patch({ selectedSongIds: next });
  },

  // Pridá viac položiek naraz na koniec poradia (čo už v poradí je, preskočí)
  addManyToPlaylist(newIds) {
    const ids = playlist();
    const add = newIds.filter((id, i) => !ids.includes(id) && newIds.indexOf(id) === i);
    if (!add.length) {
      toast('Vybrané modlitby už sú v poradí');
      return undefined;
    }
    toast(`Pridané do poradia: ${add.length}`, { tone: 'ok' });
    return patch({ selectedSongIds: [...ids, ...add] });
  },

  // Uloží modlitby pred omšou (napr. terajšie poradie bez žalmov)
  setPrayers(ids) {
    return patch({ prayerIds: ids });
  },

  // Tá istá pieseň znova, od slohy "from" do konca. trimFirst: prvý výskyt skráti na slohy pred "from"
  addRepeat(id, from, { trimFirst = false, afterCurrent = false } = {}) {
    const s = current();
    let ids = [...playlist()];
    const extra = {};
    if (trimFirst && from > 1) {
      const i = playlistPosition(ids, id);
      const first = parseEntry(ids[i]);
      if (i >= 0 && (first.from || 1) < from && (!first.to || first.to >= from)) {
        const trimmed = makeEntry(id, first.from || 1, from - 1, ids);
        for (const k of ['currentSongId', 'lastPlaylistId']) if (s[k] === ids[i]) extra[k] = trimmed;
        ids[i] = trimmed;
      }
    }
    const key = makeEntry(id, from, null, ids);
    const at = afterCurrent ? playlistIndex({ ...s, ...extra, selectedSongIds: ids }) + 1 : ids.length;
    ids = [...ids.slice(0, at), key, ...ids.slice(at)];
    toast(`${at + 1}. ${describeItem(key).title} – ${verseLabel(key)}`, { tone: 'ok' });
    return patch({ selectedSongIds: ids, ...extra });
  },

  removeFromPlaylist(id) {
    return patch({ selectedSongIds: playlist().filter((x) => x !== id) });
  },

  movePlaylistItem(from, to) {
    const ids = [...playlist()];
    if (from === to || from < 0 || to < 0 || from >= ids.length || to >= ids.length) return undefined;
    const [item] = ids.splice(from, 1);
    ids.splice(to, 0, item);
    return patch({ selectedSongIds: ids });
  },

  // Po zmazaní z knižnice: odstrániť z poradia a z TV
  forget(id) {
    const s = current();
    const partial = {};
    const gone = (key) => key === id || entryBase(key) === id; // aj opakovania piesne so slohami
    if ((s.selectedSongIds || []).some(gone)) partial.selectedSongIds = s.selectedSongIds.filter((x) => !gone(x));
    if (gone(s.currentSongId)) Object.assign(partial, { currentSongId: null, currentPage: 0 });
    if (gone(s.lastPlaylistId)) partial.lastPlaylistId = null;
    if (gone(s.nextSongId)) partial.nextSongId = null;
    return Object.keys(partial).length ? patch(partial) : undefined;
  },

  clearPlaylist() {
    return patch({ selectedSongIds: [], lastPlaylistId: null, nextSongId: null });
  },
};
