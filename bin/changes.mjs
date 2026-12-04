// Every change in a session's folder, as `git` has it, for the web app's Changes view: what differs from where the
// branch left the default one (or from the last commit), files not yet added included. Reads only.
import { execFile } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CHANGES = { files: 200, lines: 1500, line: 2000, size: 200_000, buffer: 20 * 1024 * 1024 };

// A unified diff (`git diff`), as files: [{ file, hunks, binary?, made?, gone? }] (web/diff.js draws the hunks).
export function parsePatch(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let old = '';
  const name = (s) => s.replace(/\t.*$/, '').replace(/^"(.*)"$/, '$1').replace(/^[ab]\//, '');
  for (const l of `${text ?? ''}`.split('\n')) {
    if (l.startsWith('diff --git ')) { file = { file: / b\/(.*?)"?$/.exec(l)?.[1] ?? l.slice(11), hunks: [] }; files.push(file); hunk = null; old = ''; continue; }
    if (!file) continue;
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (at) { hunk = { oldStart: Number(at[1]), newStart: Number(at[2]), lines: [] }; file.hunks.push(hunk); continue; }
    if (hunk) { if (/^[ +\\-]/.test(l)) hunk.lines.push(l); continue; }
    if (l.startsWith('--- ')) old = name(l.slice(4));
    else if (l.startsWith('+++ ')) { const n = name(l.slice(4)); file.file = n === '/dev/null' ? old : n; } else if (l.startsWith('Binary files ')) file.binary = true;
    else if (l.startsWith('new file mode')) file.made = true;
    else if (l.startsWith('deleted file mode')) file.gone = true;
    else if (l.startsWith('rename to ')) file.file = l.slice(10);
  }
  return files;
}

// A file's hunks with how many lines they add and take out, cut to what a page can show.
export function counted(f) {
  let add = 0;
  let del = 0;
  let left = CHANGES.lines;
  let cut = 0;
  const hunks = [];
  for (const h of f.hunks) {
    for (const l of h.lines) { if (l[0] === '+') add++; else if (l[0] === '-') del++; }
    const lines = h.lines.slice(0, Math.max(0, left)).map((l) => (l.length > CHANGES.line ? `${l.slice(0, CHANGES.line)}…` : l));
    cut += h.lines.length - lines.length;
    left -= lines.length;
    if (lines.length) hunks.push({ ...h, lines });
  }
  return { ...f, hunks, add, del, ...(cut ? { cut } : {}) };
}

const git = (cwd, args) => new Promise((done) => {
  execFile('git', ['-C', cwd, '-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', ...args], { timeout: 20_000, maxBuffer: CHANGES.buffer, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }, (err, out, errOut) => done(err ? { ok: false, out: '', err: `${errOut || err.message}`.trim() } : { ok: true, out }));
});

// { base, files, more } for the repository `cwd` is in, or { why } when there is nothing git can say.
export async function gitChanges(cwd) {
  const top = await git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { why: 'This folder isn’t a git repository.' };
  const root = top.out.trim();
  if (!(await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).ok) return { why: 'This repository has no commit yet.' };
  let base = 'the last commit';
  let from = 'HEAD';
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    const m = await git(root, ['merge-base', 'HEAD', ref]);
    if (m.ok) { from = m.out.trim(); base = ref === 'origin/HEAD' ? 'the default branch' : ref; break; }
  }
  const diff = await git(root, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '--src-prefix=a/', '--dst-prefix=b/', from, '--']);
  if (!diff.ok) return { why: /maxBuffer/.test(diff.err) ? 'The changes are too large to show here.' : diff.err.split('\n')[0].slice(0, 200) };
  const files = parsePatch(diff.out);
  const loose = (await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])).out.split('\0').filter(Boolean);
  const total = files.length + loose.length;
  for (const path of loose.slice(0, Math.max(0, CHANGES.files - files.length))) {
    const f = { file: path, hunks: [], made: true };
    try {
      // A link is not followed: it could point anywhere.
      const st = lstatSync(join(root, path));
      const body = st.isFile() && st.size <= CHANGES.size ? readFileSync(join(root, path), 'utf8') : null;
      if (body === null || body.includes('\0')) f.binary = true;
      else if (body) f.hunks.push({ oldStart: 0, newStart: 1, lines: body.replace(/\n$/, '').split('\n').map((l) => `+${l}`) });
    } catch { continue; }
    files.push(f);
  }
  return { base, root, files: files.slice(0, CHANGES.files).map(counted), more: Math.max(0, total - CHANGES.files) };
}
