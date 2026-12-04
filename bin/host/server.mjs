// The session host's local API: HTTP over a unix socket only this user can open. `GET /events` is a stream, one JSON
// object a line: every session as it stands, then each change (`session`, `partial`, `progress`, `result`).
import { createServer } from 'node:http';
import { chmodSync, rmSync } from 'node:fs';
import { HostError, HOST } from './host.mjs';

const BODY_MAX = 4 * 1024 * 1024;

async function bodyOf(req) {
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_MAX) throw new HostError('That is too long to send.');
    parts.push(chunk);
  }
  const text = Buffer.concat(parts).toString('utf8');
  return text ? JSON.parse(text) : {};
}

export function serveHost({ host, socket, about = {}, partialMs = 80, log = () => {} }) {
  const streams = new Set();
  const write = (res, event) => res.write(`${JSON.stringify(event)}\n`);
  // Words being written, and what the turn is doing, change many times a second: each stream is told the latest, a
  // few times a second.
  const latest = new Map(); // type and id → the event waiting to go
  let flush = null;
  const off = host.on((event) => {
    if (event.type !== 'partial' && event.type !== 'progress') { for (const res of streams) write(res, event); return; }
    latest.set(`${event.type} ${event.id}`, event);
    flush ??= setTimeout(() => {
      flush = null;
      for (const e of latest.values()) for (const res of streams) write(res, e);
      latest.clear();
    }, partialMs);
  });

  const routes = {
    status: () => ({ ...about, protocol: HOST.protocol, pid: process.pid, draining: host.draining, sessions: host.list() }),
    register: ({ id, name, tag, spec }) => host.register(id, { name, tag, spec }),
    send: ({ id, uuid, text, from, later }) => host.send(id, { uuid, text, from, later: later === true }),
    'take-back': ({ id, uuid }) => host.takeBack(id, uuid),
    'send-now': ({ id, uuid }) => host.sendNow(id, uuid),
    background: ({ id, use }) => host.background(id, use),
    interrupt: ({ id }) => host.interrupt(id),
    answer: ({ id, request, result }) => host.answer(id, request, result),
    model: ({ id, model }) => host.setModel(id, model),
    mode: ({ id, mode }) => host.setMode(id, mode),
    effort: ({ id, effort }) => host.setEffort(id, effort ?? null),
    'stop-job': ({ id, job }) => host.stopJob(id, job),
    ask: ({ id, what }) => host.ask(id, what).then((answer) => ({ answer: answer ?? null })),
    side: ({ id, question, history }) => host.side(id, { question, history }),
    forget: ({ id, force }) => host.forget(id, { force: Boolean(force) }),
    rest: ({ id, since }) => host.rest(id, { since }),
  };

  const server = createServer(async (req, res) => {
    const path = req.url.slice(1);
    const reply = (code, value) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    try {
      if (req.method === 'GET' && path === 'events') {
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
        write(res, { type: 'hello', ...about, protocol: HOST.protocol, draining: host.draining, sessions: host.list() });
        for (const s of host.list()) if (s.live && host.partial(s.id)) write(res, { type: 'partial', id: s.id, text: host.partial(s.id) });
        for (const s of host.list()) if (s.live && host.progress?.(s.id)?.phase) write(res, { type: 'progress', id: s.id, ...host.progress(s.id) });
        streams.add(res);
        req.on('close', () => streams.delete(res));
        return undefined;
      }
      const route = routes[path];
      if (!route) return reply(404, { error: 'The host has no such call.' });
      const data = req.method === 'POST' ? await bodyOf(req) : {};
      return reply(200, await route(data));
    } catch (err) {
      if (!(err instanceof HostError)) log(`${req.method} /${path}: ${err.message}`);
      return reply(err instanceof HostError ? 422 : 500, { error: err.message });
    }
  });

  return {
    async listen() {
      rmSync(socket, { force: true });
      const mask = process.umask(0o177);
      try {
        await new Promise((done, fail) => { server.once('error', fail); server.listen(socket, done); });
      } finally { process.umask(mask); }
      chmodSync(socket, 0o600);
    },
    close() {
      off();
      clearTimeout(flush);
      for (const res of streams) res.end();
      streams.clear();
      server.close();
      server.closeAllConnections?.();
      rmSync(socket, { force: true });
    },
  };
}
