interface Props {
  supported: boolean;
  listening: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export function MicButton({ supported, listening, disabled, onClick }: Props) {
  if (!supported) return null;

  return (
    <button
      type="button"
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md border transition-colors ${
        listening
          ? "border-declined/60 text-declined"
          : "border-hairline text-text-secondary hover:border-hairline-strong hover:text-text-primary"
      }`}
      onClick={onClick}
      disabled={disabled}
      aria-label={listening ? "Stop voice input" : "Speak instead of typing, or hold Space"}
      title={listening ? "Stop voice input" : "Speak instead of typing, or hold Space"}
    >
      {listening ? (
        <span className="h-2 w-2 animate-pulse rounded-full bg-current" />
      ) : (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z" />
          <path d="M19 10v2a7 7 0 01-14 0v-2" />
          <path d="M12 19v4M8 23h8" />
        </svg>
      )}
    </button>
  );
}
