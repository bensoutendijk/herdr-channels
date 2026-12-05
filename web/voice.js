// Talking in place of typing, with Claude Code's own dictation: the browser only records. What the microphone hears
// goes to the page's server, where Claude Code turns it into words (bin/dictate.mjs).
// Nothing here knows about the page; the app gives it callbacks and puts the words in a message box.

// Why listening stopped or never began, in words for the person, by code. Anything else is the server's own line.
export const WHY = {
  'not-allowed': 'The browser hasn’t let Channels use the microphone. Allow it from the address bar, then try again.',
  'service-not-allowed': 'The browser hasn’t let Channels use the microphone. Allow it from the address bar, then try again.',
  'audio-capture': 'No microphone found.',
  'mic-busy': 'The microphone couldn’t be opened. Another app may be holding it.',
  'mic-lost': 'The microphone was disconnected.',
  'no-speech': 'Heard nothing.',
  network: 'Channels didn’t answer, so listening stopped.',
  'no-capture': 'This browser can’t record from a microphone here. Open Channels over https, or on the computer it runs on.',
};

// Words heard after words already there, with one space between.
export const joinWords = (base, heard) => {
  const more = `${heard ?? ''}`.trimStart();
  if (!base) return more;
  return more ? `${base.replace(/\s+$/, '')} ${more}` : base;
};

// A device's name as a person knows it: without the browser's "Default - " in front or the USB numbers behind.
export const micName = (label) => `${label ?? ''}`.replace(/^(Default|Communications) - /, '').replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '').trim();

// The microphones to pick from, and the name of the system's default one. Null until the browser has been let use a
// microphone: before that it names none.
export async function listMics(md = navigator.mediaDevices) {
  const all = (await md.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  if (!all.some((d) => d.label)) return null;
  return {
    fallback: micName(all.find((d) => d.deviceId === 'default')?.label),
    mics: all.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').map((d) => ({ id: d.deviceId, label: micName(d.label) })),
  };
}

// Why nothing was written down, naming the microphone that was listened to. `mic.level` is what it gave: 'silent'
// (no sound at all), 'sound', or 'unknown' (not listened to for long enough, or not measured).
export function unheard(mic) {
  if (!mic?.name) return WHY['no-speech'];
  if (mic.level === 'silent') return `No sound from “${mic.name}”. Pick another microphone with the arrow beside the microphone button.`;
  return `Heard no words from “${mic.name}”.`;
}

// Sound at the browser's rate made into what dictation takes: 16 kHz, 16-bit samples. Answers a function to give
// each stretch of sound to, in order; what is left over from one stretch goes into the next.
export function downsampler(rate, to = 16000) {
  const step = rate / to;
  let rest = new Float32Array(0);
  let at = 0;
  return (wave) => {
    const all = new Float32Array(rest.length + wave.length);
    all.set(rest);
    all.set(wave, rest.length);
    const n = Math.max(0, Math.floor((all.length - at) / step));
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(at + i * step);
      const b = Math.max(a + 1, Math.floor(at + (i + 1) * step));
      let sum = 0;
      for (let j = a; j < b; j++) sum += all[j];
      const v = Math.max(-1, Math.min(1, sum / (b - a)));
      out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    const used = at + n * step;
    rest = all.slice(Math.floor(used));
    at = used - Math.floor(used);
    return out;
  };
}

const QUIET = 0.002; // the loudest sample a dead or muted microphone gives; a live one in a quiet room is above it

// Opens the picked microphone ({ id, label }, or null for the system's default) and watches how loud it is. Answers
// { track, name, missing, level(), watch(cb), tap(cb), close() }; `missing` names a picked one that isn't there, with
// the default open in its place. `tap(cb)` gives cb what it hears from then on, as 16 kHz samples (Int16Array), and
// answers false where the browser can't.
export async function openMic(choice, { md = navigator.mediaDevices, Context = globalThis.AudioContext, every = 100 } = {}) {
  const get = (id) => md.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true });
  let stream = null;
  let missing = null;
  if (choice) {
    try { stream = await get(choice.id); } catch (e) {
      if (e?.name !== 'OverconstrainedError' && e?.name !== 'NotFoundError') throw e;
      // The browser can give the same device a new id: its name still finds it.
      const again = (await listMics(md))?.mics.find((m) => m.label === choice.label);
      if (again) stream = await get(again.id).catch(() => null);
      if (!stream) missing = choice.label;
    }
  }
  stream ??= await get(null);
  const track = stream.getAudioTracks()[0];
  let peak = 0;
  let heardFor = 0;
  let told = 'unknown';
  let timer = null;
  let ctx = null;
  let heard = () => {};
  let source = null;
  // Silence is only claimed once it has been listened to for a while.
  const level = (least = 1500) => (peak >= QUIET ? 'sound' : heardFor >= least ? 'silent' : 'unknown');
  try {
    ctx = new Context();
    ctx.resume?.()?.catch(() => {});
    const meter = ctx.createAnalyser();
    meter.fftSize = 8192;
    source = ctx.createMediaStreamSource(stream);
    source.connect(meter);
    const wave = new Float32Array(meter.fftSize);
    timer = setInterval(() => {
      if (ctx.state !== 'running') return;
      meter.getFloatTimeDomainData(wave);
      for (const v of wave) peak = Math.max(peak, Math.abs(v));
      heardFor += every;
      const now = level(3000);
      if (now !== told) { told = now; heard(now); }
    }, every);
  } catch { /* it can't be measured: nothing is claimed about it */ }
  return {
    track,
    name: micName(track.label),
    missing,
    level: () => level(),
    watch: (cb) => { heard = cb; },
    tap: (cb) => {
      if (!source || !ctx.createScriptProcessor) return false;
      const down = downsampler(ctx.sampleRate);
      const node = ctx.createScriptProcessor(4096, 1, 1);
      const mute = ctx.createGain(); // it only runs while it leads to the speakers: silently
      mute.gain.value = 0;
      node.onaudioprocess = (e) => { const pcm = down(e.inputBuffer.getChannelData(0)); if (pcm.length) cb(pcm); };
      source.connect(node);
      node.connect(mute);
      mute.connect(ctx.destination);
      return true;
    },
    close: () => {
      clearInterval(timer);
      ctx?.close?.()?.catch(() => {});
      for (const t of stream.getTracks()) t.stop();
    },
  };
}

// Starts listening. `onWords(final, interim)` is called as words arrive: `final` are settled, `interim` may still
// change. `onEnd({ final, error, mic })` is called once, when it stops for any reason (`error` is null, a code in WHY,
// the server's own line, 'cancelled', or 'unstarted' when stopped before the microphone was open; `mic` is
// { name, level } once one was open). `open` opens the microphone to listen to (openMic); `onMic({ name, missing,
// level })` is called when it opens and when it turns out silent or not. `send(op, { id, pcm })` asks the server:
// 'start' answers { id }, 'audio' (pcm: Int16Array) and 'stop' answer { text, interim, done }, each may hold `error`.
// Answers { stop, cancel }.
export function listen({ onWords, onEnd, onMic, open, send, every = 250 }) {
  let final = '';
  let error = null;
  let ended = false;
  let stopping = false;
  let mic = null;
  let id = null;
  let timer = null;
  let chunks = [];
  let chain = Promise.resolve();
  const end = () => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    const about = mic ? { name: mic.name, level: mic.level() } : null;
    mic?.close();
    onEnd({ final: final.trim(), error, ...(about ? { mic: about } : {}) });
  };
  const lost = () => { if (!ended) { error = 'network'; end(); } };
  const took = (r) => {
    if (ended || !r) return;
    if (typeof r.text === 'string') { final = r.text; if (!r.done) onWords(final, `${r.interim ?? ''}`); }
    if (r.error) error = r.error;
    if (r.error || r.done) end();
  };
  // What was heard since the last time, sent in order.
  const flush = () => {
    if (!id || !chunks.length) return;
    const pcm = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) { pcm.set(c, at); at += c.length; }
    chunks = [];
    chain = chain.then(() => (ended ? null : send('audio', { id, pcm }))).then(took, lost);
  };
  const finish = () => {
    clearInterval(timer);
    flush();
    chain = chain.then(() => (ended ? null : send('stop', { id }))).then((r) => took({ ...r, done: true }), lost);
  };
  (async () => {
    let got;
    try { got = await open(); } catch (e) {
      if (ended) return;
      error = { NotAllowedError: 'not-allowed', SecurityError: 'not-allowed', NotFoundError: 'audio-capture', NotReadableError: 'mic-busy' }[e?.name] ?? 'no-capture';
      end();
      return;
    }
    if (ended) { got.close(); return; }
    mic = got;
    const tell = (level) => { if (!ended) onMic?.({ name: got.name, missing: got.missing, level }); };
    got.watch(tell);
    got.track.addEventListener?.('ended', () => { if (!ended && !stopping) { error = 'mic-lost'; stopping = true; if (id) finish(); else end(); } });
    tell('unknown');
    // It listens from now: what is said while Claude Code starts is kept and sent once it has.
    if (!got.tap((pcm) => { if (!ended && !stopping) chunks.push(pcm); })) { error = 'no-capture'; end(); return; }
    let r;
    try { r = await send('start', {}); } catch { lost(); return; }
    if (ended) { if (r?.id) send('cancel', { id: r.id }).catch(() => {}); return; }
    if (r?.error || !r?.id) { error = r?.error ?? 'network'; end(); return; }
    id = r.id;
    if (stopping) { finish(); return; }
    timer = setInterval(flush, every);
  })();
  return {
    // Stopped while the microphone was still opening, there is nothing to wait for.
    stop: () => {
      if (ended || stopping) return;
      if (!mic) { error = 'unstarted'; end(); return; }
      stopping = true;
      if (id) finish(); // else it finishes as soon as Claude Code has started
    },
    cancel: () => {
      if (ended) return;
      error = 'cancelled';
      if (id) send('cancel', { id }).catch(() => {});
      end();
    },
  };
}
