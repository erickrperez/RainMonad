import { useEffect } from "react";
import { isSpeechInputSupported } from "./useSpeechInput.ts";

/** Requests microphone permission once, as early as possible (page load),
 * instead of lazily on first use — so by the time a presenter clicks the
 * mic or holds Space, the browser's permission prompt is already resolved
 * rather than interrupting the interaction. Only bothers on a browser that
 * actually has SpeechRecognition (no point prompting where the mic
 * controls stay hidden regardless); silently no-ops on denial, no device,
 * or a permissions-policy block — the mic controls simply fall back to
 * the browser's own lazy prompt on first real use either way. */
export function useEagerMicPermission() {
  useEffect(() => {
    if (!isSpeechInputSupported()) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        for (const track of stream.getTracks()) track.stop();
      })
      .catch(() => {
        // Denied/unavailable — fine, see doc comment above.
      });
  }, []);
}
