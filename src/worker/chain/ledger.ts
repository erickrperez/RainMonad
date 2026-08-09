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
import { PolicyLedgerAbi } from "./abi.ts";
import {
  getAgentWalletClient,
  getPublicClient,
  type ChainConfig,
  type PrivyAppConfig,
  type AgentWalletConfig,
} from "../wallets/privy.ts";

export interface LedgerConfig extends ChainConfig, PrivyAppConfig, AgentWalletConfig {
  LEDGER_CONTRACT_ADDRESS: string;
  LEDGER_DEPLOY_BLOCK: string;
}

export type Rail = "X402" | "CARD";
export type Outcome = "APPROVED" | "DECLINED" | "SETTLED" | "REFUNDED";

const RAIL_INDEX: Record<Rail, number> = { X402: 0, CARD: 1 };
const OUTCOME_INDEX: Record<Outcome, number> = { APPROVED: 0, DECLINED: 1, SETTLED: 2, REFUNDED: 3 };
const RAIL_LABELS: Rail[] = ["X402", "CARD"];
const OUTCOME_LABELS: Outcome[] = ["APPROVED", "DECLINED", "SETTLED", "REFUNDED"];

export interface CategoryCap {
  mcc: number;
  capCents: bigint;
}

export interface ChainPolicy {
  operator: Address;
  budgetCents: bigint;
  /** MCCs with an explicit per-category cap. Empty = category-unrestricted
   * (v1's only mode); non-empty = whitelist, same semantics as v1's
   * allowedMccs. Per-cap amounts are looked up separately via
   * getCategoryCap, since the contract's PolicyCommitted event carries them
   * as a parallel array, not inline on the Policy struct. */
  categoryMccs: number[];
  categoryCaps: CategoryCap[];
  expiresAt: bigint;
  intent: string;
  txHash: `0x${string}`;
  blockNumber: bigint;
}

export interface ChainReceipt {
  seq: number;
  rail: Rail;
  outcome: Outcome;
  amountCents: bigint;
  payeeLabel: string;
  mcc: number;
  spentToDate: bigint;
  detail: string;
  txHash: `0x${string}`;
}

class TxQueue {
  private tail: Promise<void> = Promise.resolve();

  /**
   * Enqueues a function to run after all previously enqueued functions
   * complete (success or failure). Uses .then(fn, fn) — passing fn as both
   * fulfillment and rejection handler — so the queue always advances
   * regardless of whether the previous step threw. Note: if fn throws
   * synchronously (before returning a promise), it will be invoked twice
   * (once as fulfillment handler, once as rejection handler). All queued
   * functions in this codebase are async and return promises, so this is
   * safe in practice, but it's a subtlety worth knowing when adding new
   * callers.
   */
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
  private deployBlock: bigint;

  constructor(config: LedgerConfig) {
    this.walletClientPromise = getAgentWalletClient(config);
    this.publicClient = getPublicClient(config);
    this.address = config.LEDGER_CONTRACT_ADDRESS as Address;
    this.deployBlock = BigInt(config.LEDGER_DEPLOY_BLOCK);
  }

  private async waitMined(hash: `0x${string}`) {
    return this.publicClient.waitForTransactionReceipt({ hash, pollingInterval: 200 });
  }

  async commitPolicy(args: {
    taskId: `0x${string}`;
    budgetCents: bigint;
    categoryCaps: CategoryCap[];
    expiresAt: bigint;
    intent: string;
  }): Promise<{ txHash: `0x${string}`; blockNumber: bigint }> {
    return this.queue.enqueue(async () => {
      const walletClient = await this.walletClientPromise;
      const { request } = await this.publicClient.simulateContract({
        address: this.address,
        abi: PolicyLedgerAbi,
        functionName: "commitPolicy",
        args: [
          args.taskId,
          args.budgetCents,
          args.categoryCaps.map((c) => ({ mcc: c.mcc, capCents: c.capCents })),
          args.expiresAt,
          args.intent,
        ],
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

  /**
   * Rebuilds a task's policy + receipts purely from on-chain event logs
   * (PRD §11/§23: "the projection rebuilds from chain logs on boot ... a
   * restart loses nothing"). Used by `LedgerRoom.resyncFromChain()` — the
   * chain, not the DO's own memory, is the source of truth for money and
   * outcomes.
   *
   * Monad testnet's RPC caps `eth_getLogs` to a 100-block range per call, so
   * this walks backward from the latest block in 100-block chunks rather
   * than one call across the full history since `LEDGER_DEPLOY_BLOCK`. A
   * task's `PolicyCommitted` event is always its earliest — every receipt
   * necessarily comes after it — so the walk stops the moment it's found;
   * everything before that block is provably irrelevant to this task.
   * Bounded to `MAX_CHUNKS` to stay well inside Workers' 50-external-
   * subrequest budget (two calls per chunk here): this recovers a task
   * evicted recently, not one from arbitrarily far in the contract's past.
   */
  async getTaskEvents(taskId: `0x${string}`): Promise<{ policy: ChainPolicy | null; receipts: ChainReceipt[] }> {
    const CHUNK = 100n;
    const MAX_CHUNKS = 20;

    const latest = await this.publicClient.getBlockNumber();
    let policy: ChainPolicy | null = null;
    // Confirmed (non-pending) logs always carry non-null block/tx fields;
    // the broader viem `Log` type only allows null for mempool logs.
    interface ReceiptLog {
      args: {
        seq: bigint;
        rail: number;
        outcome: number;
        amountCents: bigint;
        payeeLabel: string;
        mcc: number;
        spentToDate: bigint;
        detail: string;
      };
      blockNumber: bigint;
      logIndex: number;
      transactionHash: `0x${string}`;
    }
    const receiptLogs: ReceiptLog[] = [];

    let toBlock = latest;
    for (let i = 0; i < MAX_CHUNKS && toBlock >= this.deployBlock; i++) {
      const fromBlock = toBlock - CHUNK + 1n > this.deployBlock ? toBlock - CHUNK + 1n : this.deployBlock;

      const [committedChunk, receiptChunk] = await Promise.all([
        policy
          ? Promise.resolve([])
          : this.publicClient.getContractEvents({
              address: this.address,
              abi: PolicyLedgerAbi,
              eventName: "PolicyCommitted",
              args: { taskId },
              fromBlock,
              toBlock,
            }),
        this.publicClient.getContractEvents({
          address: this.address,
          abi: PolicyLedgerAbi,
          eventName: "ReceiptRecorded",
          args: { taskId },
          fromBlock,
          toBlock,
        }),
      ]);
      receiptLogs.push(...(receiptChunk as unknown as ReceiptLog[]));

      const committed = committedChunk[0];
      if (committed) {
        const categoryMccs = [...(committed.args.categoryMccs ?? [])];
        const categoryCapCents = [...(committed.args.categoryCapCents ?? [])];
        policy = {
          operator: committed.args.operator!,
          budgetCents: committed.args.budgetCents!,
          categoryMccs,
          categoryCaps: categoryMccs.map((mcc, i) => ({ mcc, capCents: categoryCapCents[i] ?? 0n })),
          expiresAt: committed.args.expiresAt!,
          intent: committed.args.intent!,
          txHash: committed.transactionHash,
          blockNumber: committed.blockNumber,
        };
        break; // every receipt for this task is at or after this block, and we've already scanned down to it
      }

      if (fromBlock === this.deployBlock) break;
      toBlock = fromBlock - 1n;
    }

    const receipts: ChainReceipt[] = receiptLogs
      .sort((a, b) => {
        const byBlock = a.blockNumber - b.blockNumber;
        if (byBlock !== 0n) return byBlock < 0n ? -1 : 1;
        return a.logIndex - b.logIndex;
      })
      .map((log) => ({
        seq: Number(log.args.seq!),
        rail: RAIL_LABELS[log.args.rail!] ?? "X402",
        outcome: OUTCOME_LABELS[log.args.outcome!] ?? "DECLINED",
        amountCents: log.args.amountCents!,
        payeeLabel: log.args.payeeLabel!,
        mcc: log.args.mcc!,
        spentToDate: log.args.spentToDate!,
        detail: log.args.detail!,
        txHash: log.transactionHash,
      }));

    return { policy, receipts };
  }

  async isAllowedMcc(taskId: `0x${string}`, mcc: number): Promise<boolean> {
    return getContract({
      address: this.address,
      abi: PolicyLedgerAbi,
      client: this.publicClient,
    }).read.isAllowedMcc([taskId, mcc]);
  }

  /** capCents/isCapped/spentCents/reservedCents for one MCC under one task —
   * isCapped false means this MCC is gated by the aggregate budget alone
   * (either the policy is fully unrestricted, or this MCC just isn't one of
   * the capped categories). */
  async getCategoryCap(
    taskId: `0x${string}`,
    mcc: number,
  ): Promise<{ capCents: bigint; isCapped: boolean; spentCents: bigint; reservedCents: bigint }> {
    const [capCents, isCapped, spentCents, reservedCents] = await getContract({
      address: this.address,
      abi: PolicyLedgerAbi,
      client: this.publicClient,
    }).read.getCategoryCap([taskId, mcc]);
    return { capCents, isCapped, spentCents, reservedCents };
  }

  async getCategoryMccs(taskId: `0x${string}`): Promise<number[]> {
    const mccs = await getContract({
      address: this.address,
      abi: PolicyLedgerAbi,
      client: this.publicClient,
    }).read.getCategoryMccs([taskId]);
    return [...mccs];
  }
}

export { RAIL_INDEX, OUTCOME_INDEX };
