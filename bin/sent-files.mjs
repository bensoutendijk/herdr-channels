// Files a session sends the person (Claude Code's SendUserFile tool), and the answer to any request for a file's own
// bytes. Claude Code offers the tool to a host that shows files by their path (CLAUDE_CODE_ATTACHMENTS_BY_PATH, set
// by the session host), and records what was sent in the transcript:
//   toolUseResult: { caption, attachments: [{ path, size, isImage, media_type, pathValidated }] }
// A file is served only when the session's own transcript records that it sent it.
import { createReadStream, statSync } from 'node:fs';
import { basename, extname, isAbsolute } from 'node:path';

export const SEND_TOOL = 'SendUserFile';
export const SENT = { files: 24, caption: 600 };
// What a browser may draw as itself. A page or an SVG could run as part of this app, so those are only downloaded.
const PICTURE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

// What a call of the tool sent: { caption, files: [{ path, name, size, kind }] }, or null when it sent nothing. A
// file keeps its place in the list (`n`), which is how the page asks for it.
export function sentOf(result) {
  const files = (Array.isArray(result?.attachments) ? result.attachments : [])
    .filter((a) => typeof a?.path === 'string' && isAbsolute(a.path) && a.pathValidated !== false)
    .slice(0, SENT.files)
    .map((a) => ({ path: a.path, name: basename(a.path), size: Number.isFinite(a.size) ? a.size : null, kind: PICTURE[extname(a.path).toLowerCase()] ? 'image' : 'file' }));
  if (!files.length) return null;
  return { caption: typeof result.caption === 'string' ? result.caption.slice(0, SENT.caption) : '', files };
}

// The path of the `n`th file the call `use` sent, as the transcript's text records it; null when it records no such.
export function sentPath(text, use, n) {
  let called = false;
  for (const line of text.split('\n')) {
    if (!line.includes(use)) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const content = Array.isArray(r.message?.content) ? r.message.content : [];
    if (r.type === 'assistant') called ||= content.some((b) => b?.type === 'tool_use' && b.id === use && b.name === SEND_TOOL);
    // The result must be this call's alone: a line with several answers has one `toolUseResult`.
    const results = content.filter((b) => b?.type === 'tool_result');
    if (called && r.type === 'user' && results.length === 1 && results[0].tool_use_id === use && !results[0].is_error) return sentOf(r.toolUseResult)?.files[n]?.path ?? null;
  }
  return null;
}

const plain = (name) => `${name}`.replace(/[^\x20-\x7e]|["\\]/g, '_');
export const disposition = (name, inline) => `${inline ? 'inline' : 'attachment'}; filename="${plain(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`;

// A file's bytes. A picture is drawn as itself, and a PDF too when the page asks to see it (`view`); anything else is
// a download under its own name. False when there is no such file.
export function sendFile(res, path, { name = basename(path), view = false, cache = 'no-store' } = {}) {
  let st;
  try { st = statSync(path); } catch { return false; }
  if (!st.isFile()) return false;
  const ext = extname(name).toLowerCase();
  const type = PICTURE[ext] ?? (view && ext === '.pdf' ? 'application/pdf' : null);
  res.writeHead(200, {
    'content-type': type ?? 'application/octet-stream',
    'content-length': st.size,
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'content-disposition': disposition(name, type),
  });
  createReadStream(path).on('error', () => res.destroy()).pipe(res);
  return true;
}
