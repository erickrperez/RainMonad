interface Props {
  supported: boolean;
  enabled: boolean;
  speaking: boolean;
  onToggle: () => void;
}

export function SpeechOutputToggle({ supported, enabled, speaking, onToggle }: Props) {
  if (!supported) return null;

  return (
    <button
      type="button"
      onClick={onToggle}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors ${
        enabled
          ? "border-brand/60 text-brand"
          : "border-hairline text-text-secondary hover:border-hairline-strong hover:text-text-primary"
      }`}
      aria-pressed={enabled}
      aria-label={enabled ? "Mute spoken responses" : "Speak agent responses aloud"}
      title={enabled ? "Mute spoken responses" : "Speak agent responses aloud"}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={speaking ? "animate-pulse" : ""}
      >
        <path d="M11 5 6 9H2v6h4l5 4V5z" />
        {enabled ? (
          <>
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            <path d="M18.36 5.64a9 9 0 0 1 0 12.73" />
          </>
        ) : (
          <>
            <line x1="23" y1="9" x2="17" y2="15" />
            <line x1="17" y1="9" x2="23" y2="15" />
          </>
        )}
      </svg>
    </button>
  );
}
