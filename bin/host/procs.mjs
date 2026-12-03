// The processes the host started: telling its own `claude` from a number reused since, and ending one a host that
// died left behind, with everything it started.
import { spawnSync } from 'node:child_process';

const ps = (args) => spawnSync('ps', args, { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, timeout: 10_000 }).stdout ?? '';

export const alive = (pid) => { if (!Number.isInteger(pid) || pid <= 1) return false; try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

// When a process started, as ps words it: the same pid with the same start is the same process.
export const startedAt = (pid) => (alive(pid) ? ps(['-o', 'lstart=', '-p', `${pid}`]).trim() || null : null);

// A process and all below it, parents first.
export function tree(pid, table = ps(['-axo', 'pid=,ppid='])) {
  const rows = table.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const out = [pid];
  for (let i = 0; i < out.length; i++) for (const [p, parent] of rows) if (parent === out[i] && !out.includes(p)) out.push(p);
  return out;
}

// Ends the process the journal names, with its children, when it is still the one that was started. Answers whether
// there was one. What is below is listed first: once the parent is gone its children have another.
export async function killLeft(child, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!child?.pid || !child.started || startedAt(child.pid) !== child.started) return false;
  const all = tree(child.pid);
  for (const pid of all) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  for (let i = 0; i < 50 && all.some(alive); i++) await sleep(100);
  return true;
}
