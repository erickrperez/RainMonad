import { useCallback, useEffect, useRef, useState } from "react";

// The Web Speech API's SpeechRecognition isn't in TS's lib.dom.d.ts —
// minimal shape for what this hook actually uses, not a full type import.
interface SpeechRecognitionResultLike {
  0: { transcript: string };
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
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
 * transcript is tracked internally in a ref for exactly this reason. */
export function useSpeechInput(onResult: (transcript: string) => void, onEnd?: (finalTranscript: string) => void) {
  const [listening, setListening] = useState(false);
  const [supported] = useState(isSpeechInputSupported);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const lastTranscriptRef = useRef("");

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const start = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    const recognition = new Ctor();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    lastTranscriptRef.current = "";
    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i]![0].transcript;
      }
      lastTranscriptRef.current = transcript;
      onResultRef.current(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => {
      setListening(false);
      onEndRef.current?.(lastTranscriptRef.current);
    };
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
    setListening(false);
  }, []);

  return { supported, listening, start, stop };
}
