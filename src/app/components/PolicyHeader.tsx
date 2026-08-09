import { useEffect, useState } from "react";
import { formatCountdown, truncateHash } from "../../lib/format.ts";
import { Brand } from "./Brand.tsx";
import { ThemeToggle } from "./ThemeToggle.tsx";
import { SpeechOutputToggle } from "./SpeechOutputToggle.tsx";
import { ChainBadge } from "./ChainBadge.tsx";
import type { Policy } from "../../lib/types.ts";

interface Props {
  policy: Policy;
  explorerBase: string;
  contractAddress: string;
  connected: boolean;
  speechSupported: boolean;
  speechEnabled: boolean;
  speaking: boolean;
  onToggleSpeech: () => void;
}

export function PolicyHeader({
  policy,
  explorerBase,
  contractAddress,
  connected,
  speechSupported,
  speechEnabled,
  speaking,
  onToggleSpeech,
}: Props) {
  const [, forceTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const countdown = formatCountdown(policy.expiresAt);
  const expiringSoon = countdown !== "expired" && !countdown.includes(":");

  return (
    <header className="sticky top-0 z-10 border-b border-hairline bg-ink/85 backdrop-blur">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-3 gap-y-2 px-5 py-4 sm:px-6 lg:px-8">
        <Brand size="md" as="h1" />
        <ChainBadge explorerBase={explorerBase} contractAddress={contractAddress} />
        <span className="hidden h-4 w-px bg-hairline-strong sm:block" />
        <p className="min-w-0 flex-1 truncate text-sm text-text-secondary" title={policy.intent}>
          {policy.intent}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-tertiary">
          {!connected && (
            <span className="mono flex items-center gap-1.5 rounded-md bg-declined/15 px-2 py-1 font-medium text-declined">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-declined" />
              reconnecting…
            </span>
          )}
          {policy.txHash && (
            <a
              className="mono flex items-center gap-1 rounded-md px-2 py-1 text-text-secondary transition-colors hover:bg-surface-raised hover:text-text-primary"
              href={`${explorerBase}/tx/${policy.txHash}`}
              target="_blank"
              rel="noreferrer"
            >
              commit {truncateHash(policy.txHash)} ↗
            </a>
          )}
          {policy.blockNumber !== undefined && (
            <span className="mono">block {policy.blockNumber.toLocaleString()}</span>
          )}
          <span
            className={`mono rounded-md px-2 py-1 font-medium ${
              countdown === "expired"
                ? "bg-declined/15 text-declined"
                : expiringSoon
                  ? "bg-card/15 text-card"
                  : "bg-surface-raised text-text-secondary"
            }`}
          >
            expires {countdown}
          </span>
          <SpeechOutputToggle
            supported={speechSupported}
            enabled={speechEnabled}
            speaking={speaking}
            onToggle={onToggleSpeech}
          />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
