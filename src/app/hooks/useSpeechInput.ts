import { useCallback, useEffect, useRef, useState } from "react";

// The Web Speech API's SpeechRecognition isn't in TS's lib.dom.d.ts —
// minimal shape for what this hook actually uses, not a full type import.
interface SpeechRecognitionResultLike {
  0: { transcript: string };
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike {
  error: string;
}
interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Whether this browser has the Web Speech API's SpeechRecognition at all
 * — usable before mounting any hook, e.g. to decide whether priming mic
 * permission on load is worth doing. */
export function isSpeechInputSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

/** Wraps the browser's native SpeechRecognition (Web Speech API) — no
 * server round-trip, nothing added to this app's own infra. Support is
 * inconsistent across browsers (present in Chrome/Edge/Safari, absent in
 * Firefox), so callers must treat `supported: false` as "hide the
 * button," not an error state.
 *
 * `onEnd`, if given, fires once the recognition session has fully
 * finished (after its last `onResult`), with that final transcript passed
 * directly — not read back from whatever state `onResult` populated. A
 * caller that wants to act on the final transcript (e.g. auto-submit it)
 * must not rely on component state for that value: `onend` can fire
 * before React has committed the re-render from the last `onResult`'s
 * state update, so reading state at that point risks a stale value. The
 * transcript is tracked internally in a ref for exactly this reason.
 *
 * A `start()` while a previous session is still active (found live: a
 * stray second trigger, e.g. a spacebar keydown landing while a
 * click-started session was already listening) cleanly abandons the old
 * one rather than either blocking on it or running two at once — the new
 * session always wins immediately. Every callback below checks that the
 * firing recognition is still the current one before acting, so the
 * abandoned session's late-arriving `onend`/`onresult` (the browser can
 * take a moment to actually tear it down) can't clobber `listening` or
 * fire a stale auto-submit for a session the user already moved past.
 *
 * `start(continuous)` defaults to `true`. Found live: with `continuous`
 * false, Chrome's own end-of-speech silence detector stops the session
 * after roughly a second of pause — indistinguishable from "hold-to-talk
 * times out after a few seconds" to someone still holding Space mid-
 * sentence, since nothing tells them the browser (not the key) ended it.
 * `continuous: true` keeps the mic open regardless of pauses, stopping
 * only on an explicit `stop()` — correct for anything the user explicitly
 * starts and ends themselves (a held key, a second click). Pass `false`
 * only for a hands-free "auto-listen" session with no explicit stop
 * trigger of its own, where the browser's own end-of-speech detection is
 * exactly the signal that should end it.
 *
 * `onError`, if given, receives the browser's real error code (e.g.
 * "not-allowed", "no-speech", "audio-capture") — needed to tell apart a
 * genuinely denied/unavailable mic from a session that simply never got
 * permission *decided* in time, which callers auto-starting without a
 * click (see useEagerMicPermission) need to distinguish for a retry. */
export function useSpeechInput(
  onResult: (transcript: string) => void,
  onEnd?: (finalTranscript: string) => void,
  onError?: (error: string) => void,
) {
  const [listening, setListening] = useState(false);
  const [supported] = useState(isSpeechInputSupported);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const lastTranscriptRef = useRef("");

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Already stopped/never started — fine, nothing to unwind.
      }
      recognitionRef.current = null;
    };
  }, []);

  const start = useCallback((continuous = true) => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    if (recognitionRef.current) {
      // Abandon the still-active previous session rather than blocking on
      // or running alongside it — see the doc comment above.
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
    }
    const recognition = new Ctor();
    recognition.continuous = continuous;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    lastTranscriptRef.current = "";
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return; // superseded — ignore
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i]![0].transcript;
      }
      lastTranscriptRef.current = transcript;
      onResultRef.current(transcript);
    };
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setListening(false);
      onErrorRef.current?.(event.error);
    };
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setListening(false);
      onEndRef.current?.(lastTranscriptRef.current);
    };
    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      // A real browser can throw synchronously here (e.g. called again
      // before the previous session's teardown fully settled) — treat it
      // the same as the session never having started, rather than leaving
      // `listening` stuck true with nothing actually listening.
      recognitionRef.current = null;
      setListening(false);
    }
  }, []);

  const stop = useCallback(() => {
    // Reflects "not capturing more audio" in the UI immediately, rather
    // than waiting for the browser's own async `onend` — which still
    // fires afterward (for this same, not-yet-superseded recognition) to
    // deliver the final transcript via `onEnd` above. Also the only
    // guaranteed way to un-stick `listening` if a browser ever fails to
    // fire `onend` at all.
    setListening(false);
    try {
      recognitionRef.current?.stop();
    } catch {
      // Nothing to stop — fine.
    }
  }, []);

  return { supported, listening, start, stop };
}
