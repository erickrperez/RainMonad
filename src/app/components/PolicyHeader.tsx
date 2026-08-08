import { useEffect, useState } from "react";
import { formatCountdown, truncateHash } from "../../lib/format.ts";
import type { Policy } from "../../lib/types.ts";

interface Props {
  policy: Policy;
  explorerBase: string;
}

export function PolicyHeader({ policy, explorerBase }: Props) {
  const [, forceTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <header className="policy-header">
      <div className="brand">LEDGERLINE</div>
      <div className="policy-meta">
        <span>{policy.intent}</span>
        <span className="policy-meta-sep">·</span>
        {policy.txHash && (
          <a className="mono" href={`${explorerBase}/tx/${policy.txHash}`} target="_blank" rel="noreferrer">
            policy committed → {truncateHash(policy.txHash)} ↗
          </a>
        )}
        {policy.blockNumber !== undefined && (
          <>
            <span className="policy-meta-sep">·</span>
            <span className="mono">block {policy.blockNumber.toLocaleString()}</span>
          </>
        )}
        <span className="policy-meta-sep">·</span>
        <span className="mono">expires {formatCountdown(policy.expiresAt)}</span>
      </div>
    </header>
  );
}
