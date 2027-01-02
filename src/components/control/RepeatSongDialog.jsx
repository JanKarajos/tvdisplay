import React, { useEffect, useState } from 'react';
import { library } from '../../api/api';
import { actions } from '../../lib/actions';
import { splitIntoPages } from '../../lib/lyrics';
import { stateClient } from '../../api/stateClient';
import { parseEntry, playlistPosition } from '../../lib/entries';

// Pieseň, ktorá už je v poradí (napr. sloha 1 na začiatku): upozorní a opýta sa,
// od ktorej slohy ju zobraziť znova (napr. po kázni). Otvára ju actions.addToPlaylist.
export default function RepeatSongDialog() {
  const [request, setRequest] = useState(null); // { id, afterCurrent, song, position, firstWhole }
  const [trimFirst, setTrimFirst] = useState(true);

  useEffect(() => {
    const onRepeat = async (e) => {
      const { id, afterCurrent } = e.detail;
      const song = await library.getSong(id);
      if (!song?.lyrics) return;
      const ids = stateClient.getState().selectedSongIds || [];
      const position = playlistPosition(ids, id);
      setTrimFirst(true);
      setRequest({ id, afterCurrent, song, position, firstWhole: !parseEntry(ids[position]).to });
    };
    window.addEventListener('tvdisplay:repeat-song', onRepeat);
    return () => window.removeEventListener('tvdisplay:repeat-song', onRepeat);
  }, []);

  useEffect(() => {
    if (!request) return undefined;
    const onKey = (e) => e.key === 'Escape' && setRequest(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request]);

  if (!request) return null;
  const { id, afterCurrent, song, position, firstWhole } = request;
  const pages = splitIntoPages(song.lyrics);
  const choose = (from) => {
    actions.addRepeat(id, from, { trimFirst: firstWhole && trimFirst && from > 1, afterCurrent });
    setRequest(null);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 grid place-items-end sm:place-items-center p-0 sm:p-4" onClick={() => setRequest(null)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="repeat-title"
        className="w-full sm:max-w-md max-h-[85vh] overflow-auto bg-surface rounded-t-2xl sm:rounded-2xl shadow-2xl p-4 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div>
          <h2 id="repeat-title" className="font-bold">Pieseň už je v poradí</h2>
          <p className="text-sm text-muted mt-1">
            „{song.number ? `${song.number} ` : ''}{song.title}“ je v poradí na {position + 1}. mieste.
            Od ktorej slohy ju chceš zobraziť znova?
          </p>
        </div>
        <div className="space-y-1.5">
          {pages.map((lines, i) => (
            <button key={i} onClick={() => choose(i + 1)} className="w-full flex items-start gap-3 text-left rounded-xl border border-line hover:border-accent hover:bg-accent/5 p-2">
              <span className="w-9 h-9 shrink-0 rounded-lg bg-accent/10 text-accent font-bold grid place-items-center">{i + 1}</span>
              <span className="min-w-0 text-xs text-muted line-clamp-2 pt-0.5">{lines.join(' ').replace(/\s+/g, ' ')}</span>
            </button>
          ))}
        </div>
        {firstWhole && pages.length > 1 && (
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={trimFirst} onChange={(e) => setTrimFirst(e.target.checked)} className="mt-0.5 w-4 h-4" />
            <span>
              Pri {position + 1}. položke ukázať iba slohy pred zvolenou
              <span className="block text-xs text-muted">„Ďalej“ potom po nich prejde na ďalšiu položku poradia.</span>
            </span>
          </label>
        )}
        <button className="btn w-full" onClick={() => setRequest(null)}>Zrušiť</button>
      </div>
    </div>
  );
}
