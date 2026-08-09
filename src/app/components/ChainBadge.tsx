import { truncateHash } from "../../lib/format.ts";

/** Monad's brand purple — the one spot in the palette that isn't drawn from
 * the app's own semantic tokens, since it's identifying a specific chain
 * rather than a rail or outcome. */
const MONAD_PURPLE = "#836ef9";

interface Props {
  explorerBase: string;
  contractAddress: string;
}

/** Always-visible chain identity, independent of any run. The rest of the
 * chain UI (commit tx link, block number) only appears once a policy exists;
 * this is the one thing that should read "Monad" even on the empty landing
 * screen. Links to the contract itself, not a tx, since that's the thing
 * whose code — not any single call — is the actual guarantee. */
export function ChainBadge({ explorerBase, contractAddress }: Props) {
  return (
    <a
      className="mono flex shrink-0 items-center gap-1.5 rounded-md border border-hairline px-2 py-1 text-xs font-medium text-text-secondary transition-colors hover:border-hairline-strong hover:text-text-primary"
      href={`${explorerBase}/address/${contractAddress}`}
      target="_blank"
      rel="noreferrer"
      title={`PolicyLedger.sol on Monad testnet (${contractAddress}) — reserve() gates every spend on-chain before either rail moves money, and can revert; finalize() records the outcome and never does.`}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: MONAD_PURPLE }} aria-hidden="true" />
      Monad testnet
      <span className="hidden text-text-tertiary sm:inline">{truncateHash(contractAddress)}</span>
    </a>
  );
}
