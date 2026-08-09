import { useCallback, useEffect, useRef, useState } from "react";
import type { TranscriptEntry } from "../../lib/types.ts";

function isSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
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
