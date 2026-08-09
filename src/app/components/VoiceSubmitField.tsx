import { useRef, useState } from "react";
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

  // Started-via-spacebar is tracked separately from `listening` because
  // the same underlying recognition session is used for both trigger
  // paths — only the spacebar (push-to-talk) path auto-sends on release;
  // a manual mic-button click leaves the transcript in the field for
  // review, same as typing.
  const startedViaSpacebarRef = useRef(false);
  const { supported: speechSupported, listening, start: startRaw, stop } = useSpeechInput(setText, (finalTranscript) => {
    if (!startedViaSpacebarRef.current) return;
    startedViaSpacebarRef.current = false;
    void submit(finalTranscript);
  });
  const start = (viaSpacebar: boolean) => {
    startedViaSpacebarRef.current = viaSpacebar;
    startRaw();
    onVoiceInputUsed?.();
  };
  useHoldToTalk(speechSupported, () => start(true), stop);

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
          onClick={() => (listening ? stop() : start(false))}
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
          Click the mic to dictate, or hold{" "}
          <kbd className="mono rounded border border-hairline px-1 py-0.5">Space</kbd> (when not typing in the field
          above) to talk — releasing it sends immediately, no click needed.
        </p>
      )}
    </div>
  );
}
