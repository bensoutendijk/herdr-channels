// Syntax colours for code: a small tokenizer of our own (no dependency), one set of rules per family of languages.
// What it answers is the code as safe HTML with the same text in it, so copying and finding work as before. A
// language it doesn't know, or a very long piece, stays one colour.

const escape = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const MAX_COLOURED = 60_000;

const words = (s) => new Set(s.split(' '));
const DQ = '"(?:\\\\.|[^"\\\\\\n])*"?';
const SQ = "'(?:\\\\.|[^'\\\\\\n])*'?";
const BQ = '`(?:\\\\[\\s\\S]|[^`\\\\])*`?';
const NUM = '\\b(?:0[xX][\\da-fA-F_]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b';
const SLASHES = '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)';
const HASH = '(?<![^\\s;(])#[^\\n]*';
const WORD = '[A-Za-z_$][\\w$]*';

const c = (kw, { comment = SLASHES, string = [DQ, SQ] } = {}) => [['c', comment], ['s', string.join('|')], ['n', NUM], ['w', WORD], ['kw', words(kw)]];
const LANGS = {
  js: c('as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of private public readonly return set static super switch this throw true try type typeof undefined var void while with yield', { string: [DQ, SQ, BQ] }),
  py: c('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return self try while with yield', { comment: '#[^\\n]*', string: ['"""[\\s\\S]*?(?:"""|$)', "'''[\\s\\S]*?(?:'''|$)", DQ, SQ] }),
  go: c('break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var', { string: [DQ, SQ, BQ] }),
  rs: c('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while', { string: [DQ, "'(?:\\\\.|[^'\\\\\\n])'"] }),
  c: c('abstract auto bool boolean break case catch char class const continue default delete do double else enum extends false final finally float for fun func guard if implements import int interface let long namespace new nil null nullptr override package private protected public return short signed sizeof static struct super switch template this throw throws true try typedef union unsigned using val var virtual void volatile while'),
  rb: c('alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo require rescue retry return self super then true undef unless until when while yield', { comment: HASH }),
  sql: c('add all alter and as asc between by case create delete desc distinct drop else end exists from full group having if in index inner insert into is join key left like limit not null on or order outer primary references right select set table then union update values view when where with', { comment: '--[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)' }),
  sh: [['c', HASH], ['s', `${DQ}|'[^']*'?`], ['v', '\\$(?:\\{[^}\\n]*\\}|[\\w@*#?!$-])'], ['a', '(?<=\\s)--?[A-Za-z][\\w-]*'], ['f', '(?<=(?:^|[|;&(])[ \\t]*)[A-Za-z_][\\w.-]*(?![\\w.=-])'], ['n', `(?<![\\w.-])${NUM}(?![\\w.-])`], ['w', '[A-Za-z_][\\w-]*'], ['kw', words('case do done elif else esac exit export fi for function if in local read return set shift source then unset until while')]],
  json: [['a', `${DQ}(?=\\s*:)`], ['s', DQ], ['c', SLASHES], ['n', `-?${NUM}`], ['w', WORD], ['kw', words('true false null')]],
  yaml: [['c', HASH], ['a', '(?<=^[ \\t]*(?:- )?)[^\\s#:\'"-][^\\n:#]*(?=:(?:\\s|$))'], ['s', `${DQ}|${SQ}`], ['n', `(?<![\\w.-])${NUM}(?![\\w.-])`], ['w', WORD], ['kw', words('true false null yes no')]],
  toml: [['c', '#[^\\n]*'], ['k', '^[ \\t]*\\[[^\\]\\n]*\\]\\]?'], ['a', '^[ \\t]*[\\w.-]+(?=\\s*=)'], ['s', `${DQ}|${SQ}`], ['n', NUM], ['w', WORD], ['kw', words('true false')]],
  css: [['c', '\\/\\*[\\s\\S]*?(?:\\*\\/|$)'], ['s', `${DQ}|${SQ}`], ['k', '@[\\w-]+'], ['a', '(?<=(?:^|[;{])\\s*)[\\w-]+(?=\\s*:[^{\\n]*(?:;|$|\\}))'], ['n', '#[\\da-fA-F]{3,8}\\b|-?\\b\\d+(?:\\.\\d+)?(?:%|[a-z]+)?']],
  html: [['c', '<!--[\\s\\S]*?(?:-->|$)'], ['k', '<\\/?[A-Za-z][\\w:-]*|\\/?>'], ['a', '(?<=\\s)[\\w:@.-]+(?==)'], ['s', `(?<==)(?:${DQ}|${SQ})`]],
  diff: [['k', '^@@[^\\n]*'], ['c', '^(?:diff |index |\\+\\+\\+|---)[^\\n]*'], ['add', '^\\+[^\\n]*'], ['del', '^-[^\\n]*']],
};
const ALIAS = { javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', typescript: 'js', vue: 'html', svelte: 'html', python: 'py', golang: 'go', rust: 'rs', java: 'c', kotlin: 'c', kt: 'c', swift: 'c', cpp: 'c', 'c++': 'c', h: 'c', hpp: 'c', cc: 'c', cs: 'c', csharp: 'c', 'c#': 'c', php: 'c', scala: 'c', dart: 'c', proto: 'c', tf: 'toml', hcl: 'toml', ruby: 'rb', bash: 'sh', shell: 'sh', zsh: 'sh', fish: 'sh', console: 'sh', dockerfile: 'sh', makefile: 'sh', jsonc: 'json', json5: 'json', yml: 'yaml', ini: 'toml', cfg: 'toml', conf: 'toml', scss: 'css', sass: 'css', less: 'css', xml: 'html', svg: 'html', htm: 'html', plist: 'html', patch: 'diff' };
export const langFor = (name) => { const k = `${name ?? ''}`.toLowerCase(); if (Object.hasOwn(LANGS, k)) return k; return Object.hasOwn(ALIAS, k) ? ALIAS[k] : ''; };
// The language a file is written in, from its name.
export const langOfFile = (path) => { const base = `${path ?? ''}`.split('/').pop().toLowerCase(); return langFor(base.includes('.') ? base.split('.').pop() : base); };

const built = new Map();
function rules(lang) {
  let b = built.get(lang);
  if (b) return b;
  const list = LANGS[lang].filter(([k]) => k !== 'kw');
  const kw = LANGS[lang].find(([k]) => k === 'kw')?.[1] ?? new Set();
  b = { re: new RegExp(list.map(([, src]) => `(${src})`).join('|'), `gm${lang === 'sql' ? 'i' : ''}`), kinds: list.map(([k]) => k), kw };
  built.set(lang, b);
  return b;
}

export function highlight(code, lang) {
  const text = `${code ?? ''}`;
  const id = langFor(lang);
  if (!id || text.length > MAX_COLOURED) return escape(text);
  const { re, kinds, kw } = rules(id);
  const out = [];
  let at = 0;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!m[0]) { re.lastIndex += 1; continue; }
    let i = 1;
    while (i < m.length && m[i] === undefined) i += 1;
    let kind = kinds[i - 1];
    // A word is a keyword, a call, or nothing in particular; a shell's keyword stays one where a command would be.
    if (kind === 'w') kind = kw.has(id === 'sql' ? m[0].toLowerCase() : m[0]) ? 'k' : text[re.lastIndex] === '(' && id !== 'sh' ? 'f' : '';
    else if (kind === 'f' && kw.has(m[0])) kind = 'k';
    if (!kind) continue;
    out.push(escape(text.slice(at, m.index)), `<span class="tk-${kind}">${escape(m[0])}</span>`);
    at = re.lastIndex;
  }
  out.push(escape(text.slice(at)));
  return out.join('');
}

// The same, a line at a time: what a colour covers over several lines (a long comment or string) is closed at the end
// of each and opened again on the next. For a diff, whose lines are drawn one by one.
export function highlightLines(code, lang) {
  let open = '';
  return highlight(code, lang).split('\n').map((line) => {
    const whole = `${open}${line}`;
    const tags = whole.match(/<span class="tk-\w+">|<\/span>/g) ?? [];
    open = tags.length && tags[tags.length - 1] !== '</span>' ? tags[tags.length - 1] : '';
    return open ? `${whole}</span>` : whole;
  });
}
