#!/usr/bin/env node
// A stand-in for a headless Claude Code that answers the `dictate` request the way 2.1.337 describes it:
// FAKE_DICTATE=closed refuses it (as a public build does for any program but its VS Code extension), =signedout has
// no Claude.ai sign-in, =open writes down "word" for each second of sound it is sent.
import { createInterface } from 'node:readline';

const how = process.env.FAKE_DICTATE ?? 'closed';
if (process.argv.includes('--version')) { console.log(`${process.env.FAKE_VERSION ?? '9.9.9'} (Claude Code)`); process.exit(0); }
let bytes = null;
const words = () => Array.from({ length: Math.floor(bytes / 32000) }, () => 'word').join(' ');
const say = (request_id, response) => console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response } }));
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  const r = m.request;
  if (r.subtype !== 'dictate' || how === 'closed') { console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: `Unsupported control request subtype: ${r.subtype}`, error_code: 'unsupported_request' } })); return; }
  if (r.op === 'cancel') { bytes = null; return say(m.request_id, { status: 'ok', text: '', interim: '', done: true }); }
  if (r.op === 'start') {
    if (how === 'signedout') return say(m.request_id, { status: 'unavailable', reason: 'not_signed_in', text: '' });
    bytes = 0;
    return say(m.request_id, { status: 'ok', text: '', interim: '', done: false });
  }
  if (bytes === null) return say(m.request_id, { status: 'unavailable', reason: 'not_started', text: '' });
  if (r.op === 'audio') {
    const got = Buffer.from(r.pcm, 'base64').length;
    if (got > 64000) throw new Error('more than two seconds in one request');
    bytes += got;
    return say(m.request_id, { status: 'ok', text: words(), interim: bytes % 32000 ? 'wo' : '', done: false });
  }
  const text = words();
  bytes = null;
  return say(m.request_id, { status: 'ok', text, interim: '', done: true });
});
