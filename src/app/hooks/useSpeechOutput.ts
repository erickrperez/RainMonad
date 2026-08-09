import { useCallback, useEffect, useRef, useState } from "react";
import type { TranscriptEntry } from "../../lib/types.ts";

function isSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

// Chrome/Edge/Safari all ship several en-US voices of visibly different
// quality — the default picked with no preference is often the flattest,
// most robotic-sounding one available, not the best one actually installed.
// Preferring a named "Natural"/"Premium"/cloud-backed voice (where the
// platform has one) is the single biggest, zero-infra lever on perceived
// voice quality: no server round-trip, no new vendor/API key, just asking
// the same browser API for a better voice than its own default pick.
let cachedVoice: SpeechSynthesisVoice | null | undefined;

function pickBestVoice(): SpeechSynthesisVoice | null {
  if (!isSupported()) return null;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return null;
  const enUS = voices.filter((v) => v.lang === "en-US" || v.lang.startsWith("en-US"));
  const pool = enUS.length > 0 ? enUS : voices.filter((v) => v.lang.startsWith("en"));
  const candidates = pool.length > 0 ? pool : voices;
  const byName = (needle: string) => candidates.find((v) => v.name.toLowerCase().includes(needle));
  return (
    byName("natural") ??
    byName("premium") ??
    byName("enhanced") ??
    byName("google us english") ??
    // A non-local (cloud-backed) voice is usually a higher-quality neural
    // voice than the on-device fallback, where the platform offers one.
    candidates.find((v) => !v.localService) ??
    candidates[0] ??
    null
  );
}

/** Voices can load asynchronously (Chrome in particular: `getVoices()`
 * often returns `[]` on the very first call, populating only after
 * `voiceschanged` fires) — cache lazily and retry once that event lands,
 * rather than permanently settling for `null` from an early call. */
function getBestVoice(): SpeechSynthesisVoice | null {
  if (cachedVoice !== undefined) return cachedVoice;
  const voice = pickBestVoice();
  if (voice) {
    cachedVoice = voice;
  } else if (isSupported()) {
    window.speechSynthesis.addEventListener(
      "voiceschanged",
      () => {
        cachedVoice = pickBestVoice();
      },
      { once: true },
    );
  }
  return voice ?? null;
}

/** Speaks new assistant transcript entries aloud via the browser's native
 * SpeechSynthesis (Web Speech API) — no server round-trip, nothing added
 * to this app's own infra. The output-direction counterpart to
 * useSpeechInput's voice-to-text, so the run can be followed by ear as
 * well as read. Off by default (unsolicited audio is bad UX); enabling it
 * starts speaking from whatever comes next, not the run's entire past
 * transcript. */
export function useSpeechOutput(transcript: TranscriptEntry[]) {
  const [supported] = useState(isSupported);
  const [enabled, setEnabled] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const lastSpokenSeqRef = useRef(0);

  const toggle = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      if (next) {
        lastSpokenSeqRef.current = transcript.length > 0 ? transcript[transcript.length - 1]!.seq : 0;
      } else if (supported) {
        window.speechSynthesis.cancel();
      }
      return next;
    });
  }, [transcript, supported]);

  /** Idempotent turn-on, distinct from toggle — used to auto-enable voice
   * output the moment voice input is used, since a presenter speaking to
   * the app almost certainly wants to hear it back too. A no-op if
   * already enabled (never flips it back off, unlike toggle). */
  const enable = useCallback(() => {
    setEnabled((prev) => {
      if (prev) return prev;
      lastSpokenSeqRef.current = transcript.length > 0 ? transcript[transcript.length - 1]!.seq : 0;
      return true;
    });
  }, [transcript]);

  useEffect(() => {
    if (!supported || !enabled) return;
    const unspoken = transcript.filter((t) => t.role === "assistant" && t.seq > lastSpokenSeqRef.current);
    if (unspoken.length === 0) return;
    for (const entry of unspoken) {
      const utterance = new SpeechSynthesisUtterance(entry.text);
      const voice = getBestVoice();
      if (voice) utterance.voice = voice;
      // A hair faster than the 1.0 default reads as more natural, less
      // deliberate/robotic, for the short conversational lines this app
      // speaks — tuned by ear, not a platform requirement.
      utterance.rate = 1.05;
      utterance.onstart = () => setSpeaking(true);
      utterance.onend = () => setSpeaking(false);
      utterance.onerror = () => setSpeaking(false);
      window.speechSynthesis.speak(utterance);
    }
    lastSpokenSeqRef.current = unspoken[unspoken.length - 1]!.seq;
  }, [transcript, enabled, supported]);

  // Stop immediately on unmount (navigating away, starting a new run)
  // rather than letting a queued utterance keep talking over a fresh run.
  useEffect(() => {
    return () => {
      if (supported) window.speechSynthesis.cancel();
    };
  }, [supported]);

  return { supported, enabled, toggle, enable, speaking };
}
