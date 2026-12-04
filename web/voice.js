// Talking in place of typing: the browser's own speech recogniser turns what the microphone hears into words.
// Nothing here knows about the page; the app gives it callbacks and puts the words in a message box.

// Why listening stopped or never began, in words for the person, by the recogniser's error code.
export const WHY = {
  'not-allowed': 'The browser hasn’t let Channels use the microphone. Allow it from the address bar, then try again.',
  'service-not-allowed': 'The browser hasn’t let Channels use the microphone. Allow it from the address bar, then try again.',
  'audio-capture': 'No microphone found.',
  'mic-busy': 'The microphone couldn’t be opened. Another app may be holding it.',
  'mic-lost': 'The microphone was disconnected.',
  'no-speech': 'Heard nothing.',
  network: 'The browser’s speech service can’t be reached right now.',
  unsupported: 'This browser can’t turn speech into words. Chrome, Edge and Safari can.',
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
  if (mic?.takes === false) return 'Heard nothing. This browser only listens to the system’s default microphone.';
  if (!mic?.name) return WHY['no-speech'];
  if (mic.level === 'silent') return `No sound from “${mic.name}”. Pick another microphone with the arrow beside the microphone button.`;
  return `Heard no words from “${mic.name}”.`;
}

const QUIET = 0.002; // the loudest sample a dead or muted microphone gives; a live one in a quiet room is above it

// Opens the picked microphone ({ id, label }, or null for the system's default) and watches how loud it is. Answers
// { track, name, missing, level(), watch(cb), close() }; `missing` names a picked one that isn't there, with the
// default open in its place.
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
  // Silence is only claimed once it has been listened to for a while.
  const level = (least = 1500) => (peak >= QUIET ? 'sound' : heardFor >= least ? 'silent' : 'unknown');
  try {
    ctx = new Context();
    ctx.resume?.()?.catch(() => {});
    const meter = ctx.createAnalyser();
    meter.fftSize = 8192;
    ctx.createMediaStreamSource(stream).connect(meter);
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
    close: () => {
      clearInterval(timer);
      ctx?.close?.()?.catch(() => {});
      for (const t of stream.getTracks()) t.stop();
    },
  };
}

// Whether a recogniser can be handed the microphone to listen to. One that can't ignores what start() is given and
// listens to the system's default; one that can refuses something that isn't a microphone's track.
const takes = new WeakMap();
function startedAnyway(rec, Recogniser) {
  try { rec.start({}); } catch (e) {
    if (e?.name !== 'TypeError') throw e;
    takes.set(Recogniser, true);
    return false;
  }
  takes.set(Recogniser, false);
  return true; // it is listening now, to the default
}
export function takesTrack(Recogniser) {
  if (!takes.has(Recogniser)) {
    const rec = new Recogniser();
    if (startedAnyway(rec, Recogniser)) rec.abort();
  }
  return takes.get(Recogniser);
}

// Starts listening. `onWords(final, interim)` is called as words arrive: `final` are settled, `interim` may still
// change. `onEnd({ final, error, mic })` is called once, when it stops for any reason (`error` is null, a recogniser
// code, 'cancelled', or 'unstarted' when stopped before it was listening; `mic` is { name, level, takes } where one
// was asked for). `open` opens the microphone to listen to (openMic), used where the browser can be handed one;
// `onMic({ name, missing, level })` is called when it opens and when it turns out silent or not.
// Answers { stop, cancel }, or null when the browser has no recogniser.
export function listen({ lang = 'en-US', onWords, onEnd, onMic, open, Recogniser = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition }) {
  if (!Recogniser) return null;
  const rec = new Recogniser();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = lang;
  let final = '';
  let error = null;
  let ended = false;
  let started = false;
  let mic = null;
  const end = () => {
    if (ended) return;
    ended = true;
    const about = mic ? { name: mic.name, level: mic.level(), takes: true } : open && takes.get(Recogniser) === false ? { takes: false } : null;
    mic?.close();
    onEnd({ final: final.trim(), error, ...(about ? { mic: about } : {}) });
  };
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) final += r[0].transcript; else interim += r[0].transcript;
    }
    if (!ended) onWords(final, interim);
  };
  rec.onerror = (e) => { if (error !== 'cancelled') error = e.error === 'aborted' ? error : e.error; };
  rec.onend = end;
  const begin = (track) => {
    try { if (track) rec.start(track); else rec.start(); started = true; } catch { error = 'not-allowed'; end(); }
  };
  const withMic = async () => {
    let got;
    try { got = await open(); } catch (e) {
      if (ended) return;
      const why = { NotAllowedError: 'not-allowed', SecurityError: 'not-allowed', NotFoundError: 'audio-capture', NotReadableError: 'mic-busy' }[e?.name];
      if (why) { error = why; end(); } else begin(); // no way to open one here: the recogniser's own default
      return;
    }
    if (ended) { got.close(); return; }
    mic = got;
    const tell = (level) => { if (!ended) onMic?.({ name: got.name, missing: got.missing, level }); };
    got.watch(tell);
    got.track.addEventListener?.('ended', () => { if (!ended) { error = 'mic-lost'; rec.stop(); } });
    tell('unknown');
    begin(got.track);
  };
  if (!open || takes.get(Recogniser) === false) begin();
  else {
    try {
      if (takes.get(Recogniser) || !startedAnyway(rec, Recogniser)) withMic(); else started = true;
    } catch { error = 'not-allowed'; end(); }
  }
  return {
    // Stopped while the microphone was still opening, there is nothing to wait for.
    stop: () => { if (!started) { error = 'unstarted'; end(); return; } try { rec.stop(); } catch { end(); } },
    cancel: () => { error = 'cancelled'; try { rec.abort(); } catch { /* ended below */ } end(); },
  };
}
