// Talking in place of typing: the browser's own speech recogniser turns what the microphone hears into words.
// Nothing here knows about the page; the app gives it callbacks and puts the words in a message box.

// Why listening stopped or never began, in words for the person, by the recogniser's error code.
export const WHY = {
  'not-allowed': 'The browser hasn’t let Channels use the microphone. Allow it from the address bar, then try again.',
  'service-not-allowed': 'The browser hasn’t let Channels use the microphone. Allow it from the address bar, then try again.',
  'audio-capture': 'No microphone found.',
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

// Starts listening. `onWords(final, interim)` is called as words arrive: `final` are settled, `interim` may still
// change. `onEnd({ final, error })` is called once, when it stops for any reason (`error` is null, a recogniser
// code, or 'cancelled'). Answers { stop, cancel }, or null when the browser has no recogniser.
export function listen({ lang = 'en-US', onWords, onEnd, Recogniser = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition }) {
  if (!Recogniser) return null;
  const rec = new Recogniser();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = lang;
  let final = '';
  let error = null;
  let ended = false;
  const end = () => { if (ended) return; ended = true; onEnd({ final: final.trim(), error }); };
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
  try { rec.start(); } catch { error = 'not-allowed'; end(); }
  return {
    stop: () => { try { rec.stop(); } catch { end(); } },
    cancel: () => { error = 'cancelled'; try { rec.abort(); } catch { /* ended below */ } end(); },
  };
}
