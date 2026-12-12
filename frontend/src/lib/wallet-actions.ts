import type { ActivityEntry } from "./domain.js";

type Output = { readonly txHash: string; readonly outputIndex: number };
type Success = Pick<ActivityEntry, "title" | "detail" | "midnightProofStatus">;

export interface PendingTx {
  readonly hash: string;
  readonly submittedAtMs: number;
  readonly spent?: Output;
  readonly success?: Success;
}

export type ActionState =
  | { kind: "idle" }
  | { kind: "busy"; action: string }
  | { kind: "confirming"; tx: PendingTx };

export const pendingKey = "3scrow.preprod.pendingTx";
export const slowAfterMs = 120_000;
const txHash = /^[a-f0-9]{64}$/;

function readPending(): PendingTx | null {
  try {
    const tx = JSON.parse(localStorage.getItem(pendingKey) ?? "null");
    if (!tx || typeof tx.hash !== "string" || !txHash.test(tx.hash) ||
      !Number.isSafeInteger(tx.submittedAtMs) || tx.submittedAtMs <= 0 ||
      tx.submittedAtMs > Date.now()) return null;
    const { hash, submittedAtMs, spent } = tx;
    if (spent && typeof spent.txHash === "string" && txHash.test(spent.txHash) &&
      Number.isSafeInteger(spent.outputIndex) && spent.outputIndex >= 0) {
      return { hash, submittedAtMs, spent: { txHash: spent.txHash, outputIndex: spent.outputIndex } };
    }
    return { hash, submittedAtMs };
  } catch {
    return null;
  }
}

function persistPending(tx: PendingTx | null) {
  try {
    if (!tx) localStorage.removeItem(pendingKey);
    else {
      const { hash, submittedAtMs, spent } = tx;
      localStorage.setItem(pendingKey, JSON.stringify({ hash, submittedAtMs, spent }));
    }
  } catch {
    // Private browsing can disable storage. Keep the in-memory lock.
  }
}

export function initialActionState(): ActionState {
  const tx = readPending();
  return tx ? { kind: "confirming", tx } : { kind: "idle" };
}

export function createActionGate(initial: ActionState, update: (next: ActionState) => void) {
  let state = initial;
  function set(next: ActionState) {
    state = next;
    update(next);
  }
  return {
    get pending() {
      return state.kind === "confirming" ? state.tx : null;
    },
    begin(action: string) {
      if (state.kind !== "idle") return false;
      const pending = readPending();
      if (pending) {
        set({ kind: "confirming", tx: pending });
        return false;
      }
      set({ kind: "busy", action });
      return true;
    },
    finish() {
      if (state.kind === "busy") set({ kind: "idle" });
    },
    async submit(
      built: { readonly txHash: string; submit(): Promise<unknown> },
      success: Success,
      input?: Output,
    ) {
      if (state.kind !== "busy") throw new Error("A transaction is already pending.");
      const tx: PendingTx = {
        hash: built.txHash,
        submittedAtMs: Date.now(),
        spent: input && { txHash: input.txHash, outputIndex: input.outputIndex },
        success,
      };
      persistPending(tx);
      try {
        await built.submit();
      } catch (error) {
        // Mesh reports an ambiguous transport failure separately from a ledger rejection.
        if ((error as { code?: string })?.code !== "SUBMIT_FAILED") {
          persistPending(null);
          throw error;
        }
      }
      set({ kind: "confirming", tx });
    },
    clear(hash: string) {
      if (state.kind !== "confirming" || state.tx.hash !== hash) return false;
      if (readPending()?.hash === hash) persistPending(null);
      set(initialActionState());
      return true;
    },
  };
}

export async function observeTransaction(
  provider: { fetchTxInfo(hash: string): Promise<{ hash: string; block: string; validContract?: boolean }> },
  pending: PendingTx,
): Promise<"pending" | "failed" | "confirmed"> {
  try {
    const tx = await provider.fetchTxInfo(pending.hash);
    if (tx.hash === pending.hash && tx.block && typeof tx.validContract === "boolean") {
      return tx.validContract ? "confirmed" : "failed";
    }
  } catch {
    // A new transaction can return 404 until the block has been indexed.
  }
  return "pending";
}

export function stillUnspent(pending: PendingTx, outputs: readonly Output[]): boolean {
  const spent = pending.spent;
  return !!spent && outputs.some(o => o.txHash === spent.txHash && o.outputIndex === spent.outputIndex);
}

const reconnect = "Wallet account or network changed. Select your Preprod account and reconnect.";

export class WalletChangedError extends Error {
  constructor() {
    super(reconnect);
  }
}

export async function checkWallet(
  wallet: { getNetworkId(): Promise<number>; getChangeAddress(): Promise<string> },
  expectedAddress: string,
) {
  if (await wallet.getNetworkId() !== 0 || await wallet.getChangeAddress() !== expectedAddress) {
    throw new WalletChangedError();
  }
}

export function walletError(error: unknown): { message: string; disconnect: boolean } {
  let message = "";
  let current = error;
  let enableFailed = false;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current === "string") {
      message ||= current;
      break;
    }
    if (typeof current !== "object") break;
    if (current instanceof Error) {
      const wrapped = current.message.match(/^\[BrowserWallet\] An error occurred during enable: (.*)\.$/);
      if (wrapped) {
        enableFailed = true;
        try {
          current = JSON.parse(wrapped[1]);
          continue;
        } catch {
          break;
        }
      }
    }
    const { code, info, cause } = current as { code?: number; info?: unknown; cause?: unknown };
    if (current instanceof WalletChangedError || code === -4) {
      return { message: reconnect, disconnect: true };
    }
    if (code === -3) {
      return { message: "Wallet connection refused. Allow access and reconnect.", disconnect: true };
    }
    if (typeof info === "string" && info.trim()) message = info.trim();
    if ("message" in current && typeof current.message === "string") message ||= current.message;
    current = cause;
  }
  if (!message || message.includes("[object Object]")) {
    message = enableFailed
      ? "Unlock your wallet, select Preprod and allow access when connecting."
      : "Check the wallet and its Preprod connection.";
  }
  return { message, disconnect: enableFailed };
}
