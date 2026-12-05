// What the page does with a message that waits for a running session, and with a command it is waiting on: the
// queued messages as the page lists them, taking one back, sending one now, and leaving a command running in the
// background. All of it is the session host's (bin/host/); a host from before queueing says so.
import { OLD_HOST } from './hosted.mjs';

export const QUEUE_PROTOCOL = 3;
export const QUEUE_ACTIONS = new Set(['queue-take', 'queue-now', 'run-background']);
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID = /^[\w-]{1,128}$/;

// A message's own words and files, out of what the session is given: `parts` are bin/web.mjs's readers.
export function wordsOf(text, { relayOf, attachments }) {
  const run = /^<bash-input>([\s\S]*?)<\/bash-input>/.exec(text);
  if (run) return { text: `!${run[1].trim()}`, files: [] };
  const a = attachments(relayOf(text)?.text ?? text);
  return { text: a.text, files: a.files ?? [] };
}

// The files of a message as the box takes them back: an upload is known by its name in the uploads folder.
const boxFiles = (files, upload) => files.map((f) => `${f.path ?? ''}`.split('/').pop()).filter((id) => upload.test(id))
  .map((id) => ({ id, name: id.slice(13), kind: /\.(png|jpe?g|gif|webp)$/i.test(id) ? 'image' : 'file' }));

export const queuedView = (h, parts) => (h?.queued ?? []).map((q) => ({ uuid: q.uuid, at: q.at, later: q.later, ...wordsOf(q.text, parts) }));

// Answers { code, body }.
export async function queueAction(path, data, { host, hosted, protocol, parts }) {
  const no = (error, code = 422) => ({ code, body: { error } });
  const session = `${data.session ?? ''}`;
  const id = `${(path === 'run-background' ? data.use : data.uuid) ?? ''}`;
  if (!SESSION.test(session) || !ID.test(id)) return no('No such message.', 400);
  if (!host || !hosted.has(session)) return no('That can only be done on the computer it runs on.');
  if (!(protocol >= QUEUE_PROTOCOL)) return no(OLD_HOST);
  try {
    if (path === 'run-background') await host.background(session, id);
    else if (path === 'queue-now') await host.sendNow(session, id);
    else {
      const words = wordsOf((await host.takeBack(session, id)).text, parts);
      return { code: 200, body: { ok: true, text: words.text, files: boxFiles(words.files, parts.upload) } };
    }
  } catch (err) { return no(err.message); }
  return { code: 200, body: { ok: true } };
}
