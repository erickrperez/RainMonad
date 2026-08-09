/** The mark is a tiny two-tone split — the same cyan/amber duality as the
 * budget meter — rather than a gradient wordmark; it's meant to read as
 * "this app is about a line split between two rails" at a glance. */
export function Brand({ size = "lg", as = "span" }: { size?: "lg" | "md"; as?: "span" | "h1" }) {
  const text = size === "lg" ? "text-lg" : "text-base";
  const Wordmark = as;
  return (
    <span className="inline-flex items-center gap-2">
      <span
        className="h-4 w-4 shrink-0 rounded-[5px] border border-hairline-strong"
        style={{ background: "linear-gradient(135deg, var(--color-x402) 50%, var(--color-card) 50%)" }}
        aria-hidden="true"
      />
      <Wordmark className={`font-display font-bold tracking-tight text-text-primary ${text}`}>LEDGERLINE</Wordmark>
    </span>
  );
}
