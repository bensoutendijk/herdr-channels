// Talking to the session host over its socket (bin/host/server.mjs).
import { request } from 'node:http';
import { socketPath } from './store.mjs';

export class HostGone extends Error {}

export function hostClient(dir, { socket = socketPath(dir), timeout = 30_000 } = {}) {
  const call = (path, data, wait = timeout) => new Promise((done, fail) => {
    const body = data === undefined ? null : JSON.stringify(data);
    const req = request({ socketPath: socket, path: `/${path}`, method: body === null ? 'GET' : 'POST', timeout: wait, headers: body === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        let value = null;
        try { value = JSON.parse(text); } catch { /* below */ }
        if (res.statusCode === 200 && value) done(value);
        else fail(new Error(value?.error ?? `The session host answered ${res.statusCode}.`));
      });
    });
    req.on('timeout', () => req.destroy(new Error('The session host didn’t answer.')));
    req.on('error', (err) => fail(['ENOENT', 'ECONNREFUSED'].includes(err.code) ? new HostGone('The session host isn’t running on this computer.') : err.code === 'ECONNRESET' ? new Error('The session host stopped before it answered. It starts again by itself: try again in a moment.') : err));
    req.end(body ?? undefined);
  });

  // The stream of events, opened again whenever it ends. `up(false)` says the host isn't there. Answers its stop.
  const watch = (on, { up = () => {}, againMs = 1000 } = {}) => {
    let req = null;
    let timer = null;
    let over = false;
    let was = null;
    const say = (is) => { if (was !== is) { was = is; up(is); } };
    const open = () => {
      if (over) return;
      let buf = '';
      let ended = false;
      const again = () => {
        if (ended) return;
        ended = true;
        say(false);
        if (!over) { timer = setTimeout(open, againMs); timer.unref?.(); }
      };
      req = request({ socketPath: socket, path: '/events' }, (res) => {
        if (res.statusCode !== 200) { res.resume(); again(); return; }
        say(true);
        res.setEncoding('utf8');
        res.on('data', (d) => {
          buf += d;
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 1);
            let event = null;
            try { event = JSON.parse(line); } catch { continue; }
            try { on(event); } catch { /* the reader's own trouble */ }
          }
        });
        res.on('end', again);
        res.on('error', again);
      });
      req.on('error', again);
      req.end();
    };
    open();
    return () => { over = true; clearTimeout(timer); req?.destroy(); };
  };

  return {
    socket,
    status: () => call('status'),
    running: () => call('status').then(() => true, () => false),
    register: (id, rest) => call('register', { id, ...rest }),
    send: (id, rest) => call('send', { id, ...rest }),
    interrupt: (id) => call('interrupt', { id }),
    takeBack: (id, uuid) => call('take-back', { id, uuid }),
    sendNow: (id, uuid) => call('send-now', { id, uuid }),
    background: (id, use) => call('background', { id, use }),
    answer: (id, requestId, result) => call('answer', { id, request: requestId, result }),
    model: (id, model) => call('model', { id, model }),
    mode: (id, mode) => call('mode', { id, mode }),
    effort: (id, effort) => call('effort', { id, effort }),
    stopJob: (id, job) => call('stop-job', { id, job }),
    ask: (id, what) => call('ask', { id, what }).then((r) => r.answer),
    // A model call: given as long as a reply may take.
    side: (id, question, history = []) => call('side', { id, question, history }, 180_000),
    forget: (id, { force = false } = {}) => call('forget', { id, force }),
    rest: (id, since) => call('rest', { id, since }),
    watch,
  };
}
