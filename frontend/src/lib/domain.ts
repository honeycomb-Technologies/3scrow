import type { BrowserWallet } from "@meshsdk/core";
import type {
  Credential,
  EscrowDatum,
  KycCheckout,
  ParsedEscrowUtxo,
  ParsedVestingHoldback,
  VestingDatum,
} from "3scrow-off-chain";
import type {
  DealLedgerSnapshot,
  DealPartyCommitments,
  DisputeEvidenceEnvelope,
  MidnightAttestation,
  MidnightProofStatus,
  PartyRole,
  SelectiveDisclosureBundle,
  VerdictRuling,
} from "3scrow-midnight";

export type AppMode = "live" | "demo";
export type AppTab = "dashboard" | "vault" | "create" | "dispute" | "privacy";
export type DemoRole = "buyer" | "seller" | "arbiter";

export interface WalletBalances {
  readonly lovelace: bigint;
  readonly tUsdcx: bigint;
  readonly usdcx: bigint;
}

export interface DetectedWallet {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly version: string;
}

export type WalletConnectionState =
  | { readonly status: "disconnected" }
  | { readonly status: "connecting"; readonly walletName: string }
  | {
      readonly status: "connected";
      readonly walletId: string;
      readonly walletName: string;
      readonly walletIcon?: string;
      readonly address: string;
      readonly networkId: number;
      readonly credential: Credential;
      readonly balances: WalletBalances;
      readonly wallet: BrowserWallet;
    };

export interface DealPartySecrets {
  readonly buyerSecretHex: string;
  readonly sellerSecretHex: string;
  readonly arbiterSecretHex: string;
}

export interface DealKycMerkleAudit {
  readonly issuerRootHex: string;
  readonly depth: number;
  readonly capacity: number;
  readonly leafCount: number;
  readonly buyerLeafIndex: number;
  readonly sellerLeafIndex: number;
  readonly buyerLeafHashHex: string;
  readonly sellerLeafHashHex: string;
}

export interface DealPrivateVault {
  readonly dealId: string;
  readonly bundle: SelectiveDisclosureBundle;
  readonly viewingKeys: Readonly<Record<PartyRole, string>>;
  readonly partySecrets: DealPartySecrets;
  readonly partyCommitments: DealPartyCommitments;
  readonly kycMerkle: DealKycMerkleAudit;
  readonly evidenceEnvelopes: readonly DisputeEvidenceEnvelope[];
  readonly verdictRuling: VerdictRuling | null;
  readonly attestations: readonly MidnightAttestation[];
  readonly ledgerSnapshot: DealLedgerSnapshot;
}

export type SettledOutcomeKind =
  | "ApprovedFinal"
  | "AutoReleased"
  | "DisputeResolved"
  | "MutualOverride"
  | "TimeoutRefunded"
  | "ArbiterTimeoutFallback"
  | "Cancelled";

export interface SettledOutcome {
  readonly kind: SettledOutcomeKind;
  readonly settledAtMs: number;
  readonly txHash: string;
  readonly summary: string;
}

export interface UnifiedDeal {
  readonly dealId: string;
  readonly datum: EscrowDatum;
  readonly remainingStablecoin: bigint;
  readonly lovelace: bigint;
  readonly txHash: string;
  readonly outputIndex: number;
  readonly source: "live" | "demo";
  readonly parsedUtxo?: ParsedEscrowUtxo;
  readonly settledOutcome?: SettledOutcome;
  readonly privateVault: DealPrivateVault | null;
  readonly kycCheckout?: KycCheckout;
}

export interface UnifiedVestingHoldback {
  readonly id: string;
  readonly txHash: string;
  readonly outputIndex: number;
  readonly datum: VestingDatum;
  readonly currentLockedAmount: bigint;
  readonly source: "live" | "demo";
  readonly dealTitle?: string;
  readonly parsedHoldback?: ParsedVestingHoldback;
}

export interface ActivityEntry {
  readonly id: string;
  readonly timestampMs: number;
  readonly kind: "success" | "info" | "error";
  readonly title: string;
  readonly detail: string;
  readonly txHash?: string;
  readonly isLiveTx: boolean;
  readonly midnightProofStatus?: MidnightProofStatus;
}

export interface MilestoneDraft {
  readonly title: string;
  readonly deliverables: string;
  readonly acceptanceCriteria: string;
  readonly amountUsd: string;
  readonly deadlineDays: number;
}

export interface CreateDealFormInput {
  readonly title: string;
  readonly description: string;
  readonly ndaText: string;
  readonly governingLaw: string;
  readonly buyerLegalName: string;
  readonly sellerLegalName: string;
  readonly sellerAddress: string;
  readonly arbiterAddress: string;
  readonly enableBroker: boolean;
  readonly brokerAddress: string;
  readonly brokerFeeBps: number;
  readonly stablecoinSymbol: "tUSDCx" | "USDCx";
  readonly milestones: readonly MilestoneDraft[];
  readonly inspectionPeriodHours: number;
  readonly enableHoldback: boolean;
  readonly holdbackBps: number;
  readonly holdbackDurationDays: number;
  readonly requireMidnightKyc: boolean;
}
