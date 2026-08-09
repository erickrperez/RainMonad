import { useCallback, useEffect, useRef, useState } from "react";
import type { TranscriptEntry } from "../../lib/types.ts";
import { api } from "../api.ts";

function hasBrowserTTS(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

function isSupported(): boolean {
  // HTMLAudioElement (for ElevenLabs playback) is essentially universal —
  // browser speechSynthesis is the narrower, no-longer-limiting check.
  return typeof window !== "undefined" && (typeof Audio !== "undefined" || hasBrowserTTS());
}

// Chrome/Edge/Safari all ship several en-US voices of visibly different
// quality — the default picked with no preference is often the flattest,
// most robotic-sounding one available, not the best one actually installed.
// Preferring a named "Natural"/"Premium"/cloud-backed voice (where the
// platform has one) is the best zero-infra lever on perceived voice
// quality when falling back to browser speechSynthesis (ElevenLabs, tried
// first below, is the real quality upgrade — this only matters when that
// call is unavailable or fails).
let cachedVoice: SpeechSynthesisVoice | null | undefined;

function pickBestVoice(): SpeechSynthesisVoice | null {
  if (!hasBrowserTTS()) return null;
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
  } else if (hasBrowserTTS()) {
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

/** Speaks new assistant transcript entries aloud — the output-direction
 * counterpart to useSpeechInput's voice-to-text, so the run can be
 * followed by ear as well as read. Off by default (unsolicited audio is
 * bad UX); enabling it starts speaking from whatever comes next, not the
 * run's entire past transcript.
 *
 * Tries ElevenLabs (server-proxied via /api/speak — real neural TTS,
 * meaningfully better than any browser voice) first for every line, and
 * falls back to the browser's native SpeechSynthesis only when that call
 * is unavailable (no key configured) or fails (network, quota, rate
 * limit) — voice output should never just go silent because a paid API
 * hiccuped. Entries are spoken strictly one at a time through a queue: an
 * Audio element, unlike SpeechSynthesis, doesn't queue automatically, so
 * firing several playbacks at once would overlap them. */
export function useSpeechOutput(transcript: TranscriptEntry[]) {
  const [supported] = useState(isSupported);
  const [enabled, setEnabled] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const lastSpokenSeqRef = useRef(0);
  const queueRef = useRef<TranscriptEntry[]>([]);
  const drainingRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // The active playback's own cleanup/resolve, so an external stop() can
  // unblock the in-flight await in speakOne without waiting on an 'ended'
  // event that a manual pause()/cancel() doesn't reliably fire.
  const pendingStopRef = useRef<(() => void) | null>(null);

  const stopAll = useCallback(() => {
    queueRef.current = [];
    if (hasBrowserTTS()) window.speechSynthesis.cancel();
    audioRef.current?.pause();
    audioRef.current = null;
    pendingStopRef.current?.();
    pendingStopRef.current = null;
  }, []);

  const playBlob = useCallback((blob: Blob): Promise<void> => {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audioRef.current = audio;
      const cleanup = () => {
        URL.revokeObjectURL(url);
        if (audioRef.current === audio) audioRef.current = null;
        if (pendingStopRef.current === cleanup) pendingStopRef.current = null;
        resolve();
      };
      pendingStopRef.current = cleanup;
      audio.onended = cleanup;
      audio.onerror = cleanup;
      audio.play().catch(cleanup);
    });
  }, []);

  const speakViaBrowser = useCallback((text: string): Promise<void> => {
    return new Promise((resolve) => {
      if (!hasBrowserTTS()) {
        resolve();
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      const voice = getBestVoice();
      if (voice) utterance.voice = voice;
      // A hair faster than the 1.0 default reads as more natural, less
      // deliberate/robotic, for the short conversational lines this app
      // speaks — tuned by ear, not a platform requirement.
      utterance.rate = 1.05;
      const cleanup = () => {
        if (pendingStopRef.current === cleanup) pendingStopRef.current = null;
        resolve();
      };
      pendingStopRef.current = cleanup;
      utterance.onend = cleanup;
      utterance.onerror = cleanup;
      window.speechSynthesis.speak(utterance);
    });
  }, []);

  const speakOne = useCallback(
    async (text: string) => {
      const blob = await api.speak(text);
      if (blob) {
        await playBlob(blob);
        return;
      }
      await speakViaBrowser(text);
    },
    [playBlob, speakViaBrowser],
  );

  const drainQueue = useCallback(async () => {
    if (drainingRef.current) return; // a drain is already in flight — it'll pick up the new items
    drainingRef.current = true;
    setSpeaking(true);
    try {
      while (queueRef.current.length > 0) {
        const entry = queueRef.current.shift()!;
        await speakOne(entry.text);
      }
    } finally {
      drainingRef.current = false;
      setSpeaking(false);
    }
  }, [speakOne]);

  const toggle = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      if (next) {
        lastSpokenSeqRef.current = transcript.length > 0 ? transcript[transcript.length - 1]!.seq : 0;
      } else {
        stopAll();
      }
      return next;
    });
  }, [transcript, stopAll]);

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
    lastSpokenSeqRef.current = unspoken[unspoken.length - 1]!.seq;
    queueRef.current.push(...unspoken);
    void drainQueue();
  }, [transcript, enabled, supported, drainQueue]);

  // Stop immediately on unmount (navigating away, starting a new run)
  // rather than letting a queued line keep talking over a fresh run.
  useEffect(() => stopAll, [stopAll]);

  return { supported, enabled, toggle, enable, speaking };
}
