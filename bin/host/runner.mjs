// One live `claude`, run through the Agent SDK (`query()` with streaming input): messages go in, what it does and asks
// comes out as calls on `on`. The host owns everything that outlives the process (bin/host/host.mjs); nothing here is
// kept.
import { spawn } from 'node:child_process';
import { startedAt } from './procs.mjs';
import { createProgress } from './progress.mjs';

const TAIL = 4000;

// The SDK, loaded when a session first needs it: only the host does, and an install without it says so there.
export async function loadSdk() {
  try { return (await import('@anthropic-ai/claude-agent-sdk')).query; } catch (err) {
    throw new Error(`The Agent SDK isn't installed beside channels (${err.code ?? err.message}). In its folder: npm ci --omit=optional`);
  }
}

// What a request for the person is: a question, a plan to start on, an MCP server asking for something, or a
// permission.
export const kindOf = (tool, input) => (tool === 'AskUserQuestion' && Array.isArray(input?.questions) ? 'question' : tool === 'ExitPlanMode' ? 'plan' : 'permission');

// `options`: the SDK's options without the callbacks. `on`: { init, state, lifecycle, partial, background, info,
// request, requestGone, result, exit, mode, limit, suggestion, progress }, each optional.
const denied = (message) => ({ behavior: 'deny', message });

export function createRunner({ query, options, on = {}, autoAllow = () => false }) {
  const queue = [];
  let wake = null;
  let ending = false;
  let child = null;
  let childStarted = null;
  let errTail = '';
  let partial = '';
  const progress = createProgress();
  const requests = new Map(); // id → { record, done(result) }
  const call = (name, ...args) => { try { on[name]?.(...args); } catch { /* the host's own trouble never stops the stream */ } };

  const input = (async function* () {
    for (;;) {
      while (queue.length) yield queue.shift();
      if (ending) return;
      await new Promise((r) => { wake = r; });
    }
  })();

  // A call held until someone answers it, or until the session no longer wants it (an interrupt, a closed turn):
  // then `gone` says why, in the shape that kind of call takes.
  const hold = (record, signal, gone) => new Promise((resolve) => {
    const done = (result) => {
      if (!requests.delete(record.id)) return;
      call('requestGone', record.id);
      resolve(result);
    };
    requests.set(record.id, { record, done, gone });
    signal?.addEventListener?.('abort', () => done(gone('The request was withdrawn.')), { once: true });
    call('request', record);
  });

  const q = query({
    prompt: input,
    options: {
      ...options,
      includePartialMessages: true,
      // The next message it guesses the person will write (none where their settings turn suggestions off).
      promptSuggestions: true,
      // Thinking comes with a summary of its words, so it can be shown as it happens and kept in the transcript.
      extraArgs: { 'thinking-display': 'summarized', ...options.extraArgs },
      stderr: (d) => { errTail = `${errTail}${d}`.slice(-TAIL); },
      // The pid is kept so that a later host can find this process, should this one die.
      spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
        child = spawn(command, [...args], { cwd, env, signal, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stderr.on('data', (d) => { errTail = `${errTail}${d}`.slice(-TAIL); });
        childStarted = child.pid ? startedAt(child.pid) : null;
        call('spawned', { pid: child.pid, started: childStarted });
        return child;
      },
      canUseTool: (tool, toolInput, opts) => {
        if (autoAllow(tool, toolInput)) return Promise.resolve({ behavior: 'allow', updatedInput: toolInput });
        return hold({
          id: `${opts.toolUseID}`, kind: kindOf(tool, toolInput), tool, input: toolInput, asked_at: new Date().toISOString(),
          ...(opts.decisionReason ? { reason: `${opts.decisionReason}` } : {}), ...(opts.title ? { title: `${opts.title}` } : {}), ...(opts.agentID ? { agent: `${opts.agentID}` } : {}),
          // What "Always allow" would add, and whether the call must not be approved by one stray key.
          ...(opts.suggestions?.length && !opts.suppressAlwaysAllowRule ? { suggestions: opts.suggestions } : {}), ...(opts.defaultToNo ? { careful: true } : {}),
        }, opts.signal, denied);
      },
      onElicitation: (req, opts) => hold({
        id: `${opts.requestId}`, kind: 'elicitation', tool: `${req.serverName}`, input: { message: `${req.message ?? ''}`, mode: req.mode ?? 'form', url: req.url ?? null, schema: req.requestedSchema ?? null }, asked_at: new Date().toISOString(),
      }, opts.signal, () => ({ action: 'cancel' })),
    },
  });

  const take = (m) => {
    const at = progress.take(m);
    if (at) call('progress', at);
    if (m.type === 'stream_event') {
      // Only the session's own words as they are written: a helper's are shown when it reports.
      if (m.parent_tool_use_id) return;
      const e = m.event;
      if (e?.type === 'message_start') { partial = ''; call('partial', ''); }
      else if (e?.type === 'content_block_start' && e.content_block?.type === 'text' && partial) partial += '\n\n';
      else if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') { partial += e.delta.text; call('partial', partial); }
      return;
    }
    // Written to the transcript now: what was streamed of it is not shown twice.
    if (m.type === 'assistant' && !m.parent_tool_use_id && partial) { partial = ''; call('partial', ''); return undefined; }
    if (m.type === 'prompt_suggestion') return call('suggestion', `${m.suggestion ?? ''}`.trim().slice(0, 500) || null);
    if (m.type === 'rate_limit_event') return call('limit', m.rate_limit_info);
    if (m.type === 'command_lifecycle') return call('lifecycle', m.command_uuid, m.state);
    if (m.type === 'result') { partial = ''; call('partial', ''); return call('result', { ok: m.subtype === 'success' && !m.is_error, text: typeof m.result === 'string' ? m.result : null }); }
    if (m.type !== 'system') return;
    if (m.subtype === 'init') call('init', { session_id: m.session_id, model: m.model, mode: m.permissionMode, version: m.claude_code_version });
    else if (m.subtype === 'status' && m.permissionMode) call('mode', m.permissionMode);
    else if (m.subtype === 'session_state_changed') call('state', m.state === 'requires_action' ? 'waiting' : m.state);
    else if (m.subtype === 'background_tasks_changed') call('background', (m.tasks ?? []).map((t) => ({ id: `${t.task_id}`, description: `${t.description ?? ''}`.slice(0, 200), type: t.task_type ?? null })));
    else if (m.subtype === 'permission_denied') call('info', { kind: 'denied', text: `Auto mode blocked ${m.tool_name}${m.decision_reason ? `: ${m.decision_reason}` : ''}` });
    else if (m.subtype === 'api_retry') call('info', { kind: 'retry', text: `The API didn't answer. Trying again (${m.attempt} of ${m.max_retries}).`, until: Date.now() + (m.retry_delay_ms ?? 0) + 5000 });
  };

  const ended = (async () => {
    let failure = null;
    try { for await (const m of q) take(m); } catch (err) { failure = err.message; }
    for (const r of [...requests.values()]) r.done(r.gone('The session ended.'));
    call('exit', { expected: ending, error: failure ? `${failure}${errTail.trim() ? ` ${errTail.trim().split('\n').pop()}` : ''}`.slice(0, 600) : null });
  })();

  return {
    q,
    ended,
    get pid() { return child?.pid ?? null; },
    get partial() { return partial; },
    get progress() { return progress.now; },
    requests: () => [...requests.values()].map((r) => r.record),
    // `from` says how the message is labelled: only the person's own words go in as a human's. The chat's and
    // channels' own carry no such mark, so nothing but the person can stand for them.
    push({ uuid, text, from }) {
      queue.push({ type: 'user', uuid, message: { role: 'user', content: text }, parent_tool_use_id: null, ...(from === 'person' ? { origin: { kind: 'human' } } : {}) });
      wake?.();
    },
    // Answers false when nothing by that id is waiting.
    answer(id, result) {
      const r = requests.get(id);
      if (!r) return false;
      r.done(result);
      return true;
    },
    interrupt: () => q.interrupt(),
    cancel: (uuid) => q.cancelAsyncMessage(uuid),
    background: (use) => q.backgroundTasks(use),
    setModel: (model) => q.setModel(model),
    setPermissionMode: (mode) => q.setPermissionMode(mode),
    // `null` goes back to the model's own default.
    setEffort: (effort) => q.applyFlagSettings({ effortLevel: effort }),
    // How full the context is, from what the last reply used: no token counting, so it costs nothing.
    context: async () => (typeof q.getContextUsage === 'function' ? q.getContextUsage({ detail: 'summary' }) : null),
    stopTask: (id) => q.stopTask(id),
    // A question aside (/btw): answered from what the session has in context, beside its turn, with no tools, and
    // nothing of it is written into the conversation.
    side: async (question, history) => {
      if (typeof q.askSideQuestion !== 'function') throw new Error('This Agent SDK can’t ask a side question.');
      return q.askSideQuestion(question, history?.length ? { history } : undefined);
    },
    async close() {
      ending = true;
      wake?.();
      // The input's end lets claude save and leave; one that doesn't is closed.
      await Promise.race([ended, new Promise((r) => setTimeout(r, 5000).unref?.())]);
      try { q.close(); } catch { /* gone */ }
      await Promise.race([ended, new Promise((r) => setTimeout(r, 2000).unref?.())]);
    },
  };
}
