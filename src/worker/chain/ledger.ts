// Typed PolicyLedger contract client with the single-flight tx queue PRD §9
// requires: "one transaction in flight at a time, awaiting the receipt
// before releasing the next." That's stricter than §23.5's "don't
// waitForTransactionReceipt server-side" Workers guidance, but the two
// don't actually conflict: §23.5 is about not blocking a client-facing
// response on mining; this queue is an internal correctness requirement —
// `finalize()` reads reservation state that only exists once `reserve()`
// is mined, and predicting `reservationId` via simulation is only safe
// against confirmed state. Monad's ~0.6s finality (PRD §1) keeps the cost
// of waiting small; a short poll interval keeps the subrequest count low.
import { getContract, type Address } from "viem";
import { PolicyLedgerAbi } from "./abi";
import {
  getAgentWalletClient,
  getPublicClient,
  type ChainConfig,
  type PrivyAppConfig,
  type AgentWalletConfig,
} from "../wallets/privy";

export interface LedgerConfig extends ChainConfig, PrivyAppConfig, AgentWalletConfig {
  LEDGER_CONTRACT_ADDRESS: string;
}

export type Rail = "X402" | "CARD";
export type Outcome = "APPROVED" | "DECLINED" | "SETTLED" | "REFUNDED";

const RAIL_INDEX: Record<Rail, number> = { X402: 0, CARD: 1 };
const OUTCOME_INDEX: Record<Outcome, number> = { APPROVED: 0, DECLINED: 1, SETTLED: 2, REFUNDED: 3 };

class TxQueue {
  private tail: Promise<void> = Promise.resolve();

  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export class PolicyLedgerClient {
  private queue = new TxQueue();
  private walletClientPromise: ReturnType<typeof getAgentWalletClient>;
  private publicClient: ReturnType<typeof getPublicClient>;
  private address: Address;

  constructor(private config: LedgerConfig) {
    this.walletClientPromise = getAgentWalletClient(config);
    this.publicClient = getPublicClient(config);
    this.address = config.LEDGER_CONTRACT_ADDRESS as Address;
  }

  private async waitMined(hash: `0x${string}`) {
    return this.publicClient.waitForTransactionReceipt({ hash, pollingInterval: 200 });
  }

  async commitPolicy(args: {
    taskId: `0x${string}`;
    budgetCents: bigint;
    allowedMccs: number[];
    expiresAt: bigint;
    intent: string;
  }): Promise<{ txHash: `0x${string}`; blockNumber: bigint }> {
    return this.queue.enqueue(async () => {
      const walletClient = await this.walletClientPromise;
      const { request } = await this.publicClient.simulateContract({
        address: this.address,
        abi: PolicyLedgerAbi,
        functionName: "commitPolicy",
        args: [args.taskId, args.budgetCents, args.allowedMccs, args.expiresAt, args.intent],
        account: walletClient.account,
      });
      const txHash = await walletClient.writeContract(request);
      const receipt = await this.waitMined(txHash);
      return { txHash, blockNumber: receipt.blockNumber };
    });
  }

  async reserve(args: {
    taskId: `0x${string}`;
    amountCents: bigint;
    mcc: number;
    payeeLabel: string;
  }): Promise<{ reservationId: bigint; txHash: `0x${string}` }> {
    return this.queue.enqueue(async () => {
      const walletClient = await this.walletClientPromise;
      const { request, result } = await this.publicClient.simulateContract({
        address: this.address,
        abi: PolicyLedgerAbi,
        functionName: "reserve",
        args: [args.taskId, args.amountCents, args.mcc, args.payeeLabel],
        account: walletClient.account,
      });
      const txHash = await walletClient.writeContract(request);
      await this.waitMined(txHash);
      return { reservationId: result, txHash };
    });
  }

  async finalize(args: {
    taskId: `0x${string}`;
    reservationId: bigint;
    outcome: Outcome;
    finalAmountCents: bigint;
    detail: string;
  }): Promise<{ txHash: `0x${string}` }> {
    return this.queue.enqueue(async () => {
      const walletClient = await this.walletClientPromise;
      const { request } = await this.publicClient.simulateContract({
        address: this.address,
        abi: PolicyLedgerAbi,
        functionName: "finalize",
        args: [args.taskId, args.reservationId, OUTCOME_INDEX[args.outcome], args.finalAmountCents, args.detail],
        account: walletClient.account,
      });
      const txHash = await walletClient.writeContract(request);
      await this.waitMined(txHash);
      return { txHash };
    });
  }

  async getPolicy(taskId: `0x${string}`) {
    return getContract({ address: this.address, abi: PolicyLedgerAbi, client: this.publicClient }).read.getPolicy([
      taskId,
    ]);
  }

  async isAllowedMcc(taskId: `0x${string}`, mcc: number): Promise<boolean> {
    return getContract({
      address: this.address,
      abi: PolicyLedgerAbi,
      client: this.publicClient,
    }).read.isAllowedMcc([taskId, mcc]);
  }
}

export { RAIL_INDEX, OUTCOME_INDEX };
