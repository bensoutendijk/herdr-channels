// What a turn under way is doing, from what the SDK streams: thinking or writing, the thinking so far, how many
// tokens it has written, and whether the conversation is being compacted. The runner feeds it every message; it
// answers the progress when that changed, else null. A helper's own messages are not counted.
export const PROGRESS = { thought: 6000 };

const NONE = { phase: null, tokens: 0, thought: '', since: null };

export function createProgress({ now = Date.now } = {}) {
  let done = 0; // tokens of the messages this turn has finished
  let estimate = 0; // Claude Code's own count of the thinking under way
  let chars = 0; // what the message under way has streamed
  let at = { ...NONE };
  const tokens = () => done + Math.max(estimate, Math.ceil(chars / 4));
  const set = (more) => { at = { ...at, ...more, tokens: tokens() }; return at; };
  const phase = (name, more = {}) => set({ ...(at.phase === name ? {} : { phase: name, since: now() }), ...more });

  function take(m) {
    if (m.type === 'result') { done = estimate = chars = 0; const had = at.phase !== null; at = { ...NONE }; return had ? at : null; }
    if (m.type === 'system') {
      if (m.subtype === 'thinking_tokens') { estimate += Number(m.estimated_tokens_delta) || 0; return phase('thinking'); }
      if (m.subtype === 'status' && m.status === 'compacting') return phase('compacting', { thought: '' });
      if (m.subtype === 'status' && at.phase === 'compacting') return set({ phase: null, since: null });
      return null;
    }
    if (m.type !== 'stream_event' || m.parent_tool_use_id) return null;
    const e = m.event;
    if (e?.type === 'content_block_start') {
      const t = e.content_block?.type;
      if (t === 'thinking' || t === 'redacted_thinking') return phase('thinking', { thought: '' });
      if (t === 'text') return phase('writing', { thought: '' });
      return phase('working', { thought: '' });
    }
    if (e?.type === 'content_block_delta') {
      const d = e.delta ?? {};
      const words = d.thinking ?? d.text ?? d.partial_json ?? '';
      if (!words) return null;
      chars += words.length;
      return set(d.type === 'thinking_delta' ? { thought: `${at.thought}${words}`.slice(-PROGRESS.thought) } : {});
    }
    if (e?.type === 'message_delta') {
      const n = Number(e.usage?.output_tokens);
      if (!Number.isFinite(n)) return null;
      done += n;
      estimate = chars = 0;
      return phase('working', { thought: '' });
    }
    return null;
  }
  return { take, get now() { return at; } };
}
