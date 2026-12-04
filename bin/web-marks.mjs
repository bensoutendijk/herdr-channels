// What a person puts on a chat or a task to find it again: pinned, or marked unread. Kept by the web server beside
// the store it serves (marks.json), so every device that opens the page sees them, whatever command files the store.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// "channel:<channel id>", or "task:<ref>" (<machine>/<session id>, or the record's own id).
const KEY = /^(channel:[\w.-]{1,80}|task:[\w.:-]{1,80}(\/(job:)?[\w-]{1,64})?)$/;
const MARKS = ['pinned', 'unread'];

export function createMarks(dir) {
  const file = dir ? join(dir, 'marks.json') : null;
  const read = () => {
    try { const m = JSON.parse(readFileSync(file, 'utf8')); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; }
  };
  // `change` is { pinned?, unread? }: true puts the mark on, false takes it off.
  function set(key, change) {
    if (!file) throw new Error('Pins and unread marks have nowhere to be kept here.');
    if (!KEY.test(`${key}`)) throw new Error('That isn’t a chat or a task.');
    const all = read();
    const mine = { ...all[key] };
    for (const m of MARKS) if (typeof change?.[m] === 'boolean') { if (change[m]) mine[m] = true; else delete mine[m]; }
    if (Object.keys(mine).length) all[key] = mine; else delete all[key];
    writeFileSync(`${file}.tmp`, `${JSON.stringify(all, null, 1)}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    return all;
  }
  return { read, set };
}
