// What a held request shows beyond the few lines `channels read` gives, and what the page's answer to it adds: the
// whole command or change a permission is for, the rule "Always allow" would add, and an MCP server's form.

const WHOLE = 60_000;
const whole = (s) => { const t = `${s ?? ''}`; return t.length > WHOLE ? `${t.slice(0, WHOLE)}\n[${t.length - WHOLE} more characters not shown]` : t; };

// What a permission is for, whole: the command, the file and what changes in it, else the call's input.
export function askDetail(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  const out = {};
  const file = i.file_path ?? i.notebook_path;
  if (typeof file === 'string') out.file = file;
  if (typeof i.command === 'string') out.command = whole(i.command);
  const change = (before, after) => ({ before: whole(before), after: whole(after) });
  if (Array.isArray(i.edits)) out.changes = i.edits.slice(0, 50).map((e) => change(e?.old_string, e?.new_string));
  else if (typeof i.old_string === 'string' || typeof i.new_string === 'string') out.changes = [change(i.old_string, i.new_string)];
  else if (tool === 'Write' && typeof i.content === 'string') out.changes = [change('', i.content)];
  else if (typeof i.new_source === 'string') out.changes = [change('', i.new_source)];
  if (!out.command && !out.changes) {
    const rest = Object.fromEntries(Object.entries(i).filter(([k]) => !['file_path', 'notebook_path', 'description'].includes(k)));
    if (Object.keys(rest).length) out.input = whole(JSON.stringify(rest, null, 2));
  }
  return out;
}

// The rules Claude Code suggests for not asking again, as ones that last for this session only. Only what widens what
// it may do is offered, and accept-edits mode only to a session that asks for everything (it would narrow auto mode).
export function sessionRules(suggestions, mode = null) {
  const some = (list) => Array.isArray(list) && list.length > 0;
  const widens = (s) => (s?.type === 'addRules' && s.behavior === 'allow' && some(s.rules))
    || (s?.type === 'addDirectories' && some(s.directories))
    || (s?.type === 'setMode' && s.mode === 'acceptEdits' && (!mode || mode === 'default'));
  return (Array.isArray(suggestions) ? suggestions : []).filter(widens).map((s) => ({ ...s, destination: 'session' }));
}

export const ruleWords = (updates) => updates.flatMap((u) => (u.type === 'addRules' ? u.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : `every ${r.toolName} call`))
  : u.type === 'addDirectories' ? u.directories.map((d) => `working in ${d}`) : ['every file edit (accept edits mode)']));

// The modes a plan can be started in, besides the one the session would go back to.
export const PLAN_MODES = ['acceptEdits', 'default'];

// An MCP server's form (a flat JSON schema of plain values) as fields to fill in, or null when it can't be drawn.
export function formFields(schema) {
  const props = schema?.properties;
  if (!props || typeof props !== 'object') return null;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const choices = (p) => {
    if (Array.isArray(p?.enum)) return p.enum.map((v, i) => ({ value: `${v}`, label: `${p.enumNames?.[i] ?? v}` }));
    const of = p?.oneOf ?? p?.anyOf;
    return Array.isArray(of) && of.every((o) => o?.const != null) ? of.map((o) => ({ value: `${o.const}`, label: `${o.title ?? o.const}` })) : null;
  };
  const out = [];
  for (const [name, p] of Object.entries(props)) {
    const f = { name, label: `${p?.title ?? name}`, help: `${p?.description ?? ''}`, required: required.has(name), default: p?.default ?? null };
    if (p?.type === 'array') {
      f.type = 'multi';
      f.options = choices(p.items);
      if (!f.options) return null;
    } else if (choices(p)) {
      f.type = 'select';
      f.options = choices(p);
    } else if (p?.type === 'boolean') f.type = 'boolean';
    else if (p?.type === 'number' || p?.type === 'integer') {
      f.type = 'number';
      f.integer = p.type === 'integer';
    } else if (p?.type === 'string') {
      f.type = 'text';
      if (p.format) f.format = `${p.format}`;
    } else return null;
    out.push(f);
  }
  return out;
}

// What the page filled in, as the values the server's schema asks for: { content } or { error }.
export function formContent(fields, given) {
  const content = {};
  for (const f of fields) {
    const v = given?.[f.name];
    const empty = v == null || v === '' || (Array.isArray(v) && !v.length);
    if (f.type === 'boolean') { content[f.name] = v === true; continue; }
    if (empty) {
      if (f.required) return { error: `Fill in ${f.label}.` };
      continue;
    }
    if (f.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n) || (f.integer && !Number.isInteger(n))) return { error: `${f.label} is a ${f.integer ? 'whole ' : ''}number.` };
      content[f.name] = n;
    } else if (f.type === 'multi') {
      const list = (Array.isArray(v) ? v : [v]).map(String);
      if (list.some((x) => !f.options.some((o) => o.value === x))) return { error: `Pick ${f.label} from its list.` };
      content[f.name] = list;
    } else {
      if (f.type === 'select' && !f.options.some((o) => o.value === `${v}`)) return { error: `Pick ${f.label} from its list.` };
      content[f.name] = `${v}`.slice(0, 20_000);
    }
  }
  return { content };
}
