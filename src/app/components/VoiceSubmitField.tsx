import { useEffect, useRef, useState } from "react";
import { useSpeechInput } from "../hooks/useSpeechInput.ts";
import { useHoldToTalk } from "../hooks/useHoldToTalk.ts";
import { MicButton } from "./MicButton.tsx";

interface Props {
  /** Short uppercase label to the left of the field (e.g. "Reply", "Inject"). */
  label: string;
  /** "hostile" for the adversarial-injection beat (red); "neutral" for a
   * legitimate conversational reply — matches the transcript's own tone
   * styling elsewhere, so this field visually reads the same way. */
  tone: "hostile" | "neutral";
  defaultText: string;
  placeholder: string;
  submitLabel: string;
  sendingLabel: string;
  disabled: boolean;
  onSubmit: (text: string) => Promise<void>;
  /** Called the moment voice input starts listening — used to auto-enable
   * spoken responses too, since a presenter talking to the app almost
   * certainly wants to hear it talk back. */
  onVoiceInputUsed?: () => void;
  /** Starts listening the instant this field mounts, and auto-submits on
   * the browser's own end-of-speech detection — the hands-free "Alexa"
   * experience for a reply the agent is actively waiting on, where the
   * user shouldn't have to click or hold anything to answer. Only makes
   * sense for a field that appears *because* something is waiting on the
   * user (a "Reply" instance, not "Inject" — an unprompted hostile
   * injection auto-listening on its own would just be surprising). */
  autoListen?: boolean;
}

const TONE_CLASSES = {
  hostile: {
    label: "text-declined",
    input: "border-declined/25 focus-visible:outline-declined",
    button: "border-declined/40 text-declined hover:border-declined hover:bg-declined/10",
  },
  neutral: {
    label: "text-brand",
    input: "border-brand/25 focus-visible:outline-brand",
    button: "border-brand/40 text-brand hover:border-brand hover:bg-brand/10",
  },
};

/** A self-contained labeled text field with its own voice input (click the
 * mic, or hold Space to talk with release-to-send) and submit button.
 * Deliberately fully self-contained — its own text/sending state, its own
 * SpeechRecognition session — rather than one field whose meaning/label
 * changes depending on run state: sharing a single field between "Inject"
 * and "Reply" left stale text (a hostile default, or a half-dictated
 * reply) bleeding across the mode switch, since both purposes shared the
 * exact same state. Two of these, rendered mutually exclusively by the
 * caller based on state, is the actual fix. */
export function VoiceSubmitField({
  label,
  tone,
  defaultText,
  placeholder,
  submitLabel,
  sendingLabel,
  disabled,
  onSubmit,
  onVoiceInputUsed,
  autoListen,
}: Props) {
  const [text, setText] = useState(defaultText);
  const [sending, setSending] = useState(false);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const sendingRef = useRef(sending);
  sendingRef.current = sending;

  const submit = async (override?: string) => {
    const value = override ?? text;
    if (!value.trim() || disabledRef.current || sendingRef.current) return;
    setSending(true);
    try {
      await onSubmit(value);
    } finally {
      setSending(false);
    }
  };

  // Auto-submit-on-end is tracked separately from `listening` because the
  // same underlying recognition session is used for every trigger path —
  // only spacebar hold-to-talk and hands-free auto-listen auto-send the
  // moment the session ends; a manual mic-button click leaves the
  // transcript in the field for review, same as typing.
  const autoSubmitOnEndRef = useRef(false);
  // Auto-listen retry state — see the onError callback below for why.
  const autoListenAttemptRef = useRef(false);
  const autoListenRetriesRef = useRef(0);
  const autoListenRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const {
    supported: speechSupported,
    listening,
    start: startRaw,
    stop,
  } = useSpeechInput(
    setText,
    (finalTranscript) => {
      autoListenAttemptRef.current = false;
      if (!autoSubmitOnEndRef.current) return;
      autoSubmitOnEndRef.current = false;
      void submit(finalTranscript);
    },
    (errorCode) => {
      if (!autoListenAttemptRef.current) return; // a manual/hold-to-talk session's own error — nothing to retry
      autoListenAttemptRef.current = false;
      // Found live: "the mic doesn't automatically activate." The eager
      // permission request on page load (useEagerMicPermission) can still
      // be an unanswered dialog the instant this auto-listen effect fires
      // — with no fresh user gesture of its own, the browser can't show a
      // second prompt, so start() fails immediately (errorCode is
      // typically "not-allowed"). One bounded retry after a beat catches
      // permission resolving a moment later, without retrying forever if
      // the mic is genuinely denied/unavailable.
      if (autoListenRetriesRef.current < 2) {
        autoListenRetriesRef.current += 1;
        autoListenRetryTimeoutRef.current = setTimeout(() => {
          autoListenAttemptRef.current = true;
          autoSubmitOnEndRef.current = true;
          startRaw(false);
        }, 1200);
      }
    },
  );
  // continuous=true for anything the user explicitly starts and ends
  // themselves (a held key, a second click) — continuous=false is only
  // for the hands-free auto-listen effect below, where the browser's own
  // end-of-speech detection is the only thing that ends the session. See
  // useSpeechInput's doc comment for why.
  const start = (continuous: boolean, autoSubmit: boolean) => {
    autoSubmitOnEndRef.current = autoSubmit;
    startRaw(continuous);
    onVoiceInputUsed?.();
  };
  useHoldToTalk(speechSupported, () => start(true, true), stop);

  const onVoiceInputUsedRef = useRef(onVoiceInputUsed);
  onVoiceInputUsedRef.current = onVoiceInputUsed;
  useEffect(() => {
    if (!autoListen || !speechSupported || disabled) return;
    autoListenRetriesRef.current = 0;
    autoListenAttemptRef.current = true;
    autoSubmitOnEndRef.current = true;
    startRaw(false);
    onVoiceInputUsedRef.current?.();
    return () => {
      autoListenAttemptRef.current = false;
      if (autoListenRetryTimeoutRef.current) clearTimeout(autoListenRetryTimeoutRef.current);
      stop();
    };
    // startRaw/stop are the stable useSpeechInput callbacks (empty dep
    // arrays there) — safe to depend on directly, unlike the local `start`
    // wrapper above, which is a fresh closure every render and would
    // otherwise re-fire this effect on every keystroke of the transcript.
  }, [autoListen, speechSupported, disabled, startRaw, stop]);

  const classes = TONE_CLASSES[tone];

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2.5">
        <span className={`mono hidden shrink-0 text-[11px] font-medium uppercase sm:block ${classes.label}`}>
          {label}
        </span>
        <input
          className={`field-input ${classes.input}`}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={disabled}
          placeholder={listening ? "Listening…" : placeholder}
        />
        <MicButton
          supported={speechSupported}
          listening={listening}
          disabled={disabled}
          onClick={() => (listening ? stop() : start(true, false))}
        />
        <button
          className={`btn shrink-0 ${classes.button}`}
          onClick={() => void submit()}
          disabled={disabled || !text.trim() || sending}
        >
          {sending ? sendingLabel : submitLabel}
        </button>
      </div>
      {speechSupported && (
        <p className="text-[11px] text-text-tertiary">
          {autoListen
            ? listening
              ? "Listening — just say your answer, it sends automatically when you're done talking."
              : "Click the mic to try listening again, or type your answer."
            : "Click the mic to dictate, or hold "}
          {!autoListen && (
            <>
              <kbd className="mono rounded border border-hairline px-1 py-0.5">Space</kbd> (when not typing in the
              field above) to talk — releasing it sends immediately, no click needed.
            </>
          )}
        </p>
      )}
    </div>
  );
}
