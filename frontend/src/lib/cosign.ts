import type { BuiltTx } from "@meshsdk/core";
import {
  assetClassUnit,
  BPS_DENOMINATOR,
  calcMutualSplit,
  credentialFromAddress,
  credentialsEqual,
  decodeEscrowMintRedeemer,
  decodeEscrowSpendRedeemer,
  decodePayoutTag,
  ROLE_BROKER,
  ROLE_BUYER,
  ROLE_SELLER,
  ROLE_TREASURY,
  TERMINAL_MILESTONE_IDX,
  type Credential,
  type ParsedEscrowUtxo,
  type SeedUtxo,
} from "3scrow-off-chain";

export type PendingPartial = {
  dealId: string;
  partialTxHex: string;
  missingCount: number;
} & (
  | { action: "Mutual split"; buyerBps: number; input: SeedUtxo }
  | { action: "Resolve dispute" }
);

export interface CosignRequest {
  dealId: string;
  buyerBps: number;
  partialTxHex: string;
  reviewedHash?: string;
}

export interface SplitReview {
  txHash: string;
  fee: bigint;
  payouts: { role: string; address: string; amount: bigint; lovelace: bigint }[];
}

export type CosignSplit = (request: CosignRequest) => Promise<SplitReview | undefined>;

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

export function reviewMutualSplit(
  tx: BuiltTx,
  selected: SeedUtxo,
  current: ParsedEscrowUtxo | undefined,
  signer: Credential,
  policyId: string,
  request: CosignRequest,
): SplitReview {
  check(current && current.datum.dealId === request.dealId &&
    current.txHash === selected.txHash && current.outputIndex === selected.outputIndex &&
    current.datum.status.kind !== "AwaitingFunding", "Deal changed. Refresh before co-signing.");
  const { datum } = current;
  const { body } = tx.prototype;
  check(tx.network.name === "preprod" && tx.network.networkId === 0 && tx.prototype.is_valid &&
    body.network_id?.type !== "MAINNET" && !body.certs && !body.withdrawals &&
    !body.voting_procedures && !body.voting_proposals && !body.auxiliary_data_hash &&
    !body.donation && !body.current_treasury_value, "Expected a standalone Preprod settlement.");
  check(!request.reviewedHash || request.reviewedHash === tx.txHash, "Transaction changed. Review again.");

  const parties = [datum.buyer, datum.seller];
  const payer = parties.find(party => !credentialsEqual(party, signer));
  check(payer && payer.kind === "key" && signer.kind === "key" &&
    parties.some(p => credentialsEqual(p, signer)) && body.required_signers?.length === 2 &&
    parties.every(p => body.required_signers?.includes(p.hash)) &&
    tx.missing.length === 1 && tx.missing[0].keyHash === signer.hash &&
    tx.missing[0].roles.length === 1 && tx.missing[0].roles[0] === "guard",
    "Only the other party may co-sign a split already signed by the payer.");

  const fromPayer = ({ address }: { address: string }) =>
    credentialsEqual(credentialFromAddress(address), payer);
  const index = tx.inputs.findIndex(input =>
    input.txHash === current.txHash && input.outputIndex === current.outputIndex);
  check(index >= 0 && tx.inputs[index].address === current.utxo.output.address &&
    tx.inputs[index].value[policyId + datum.dealId] === 1n, "This transaction spends a different escrow.");
  check(tx.inputs.every((input, i) => i === index || fromPayer(input)) &&
    tx.collateral?.inputs.length && tx.collateral.inputs.every(fromPayer) &&
    (!tx.collateral.return || fromPayer(tx.collateral.return)),
    "The first signer must cover all inputs and collateral outside escrow.");

  const spend = tx.redeemers.find(r => r.tag === "SPEND" && r.index === index);
  const mint = tx.redeemers.find(r => r.tag === "MINT" && r.index === 0);
  check(spend && mint && tx.redeemers.length === 2, "Unexpected contract actions.");
  const action = decodeEscrowSpendRedeemer(spend.data);
  const burn = decodeEscrowMintRedeemer(mint.data);
  const { buyerBps } = request;
  check(action.kind === "MutualOverride" && action.buyerBps === buyerBps &&
    buyerBps >= 0 && buyerBps <= BPS_DENOMINATOR && action.sellerBps === BPS_DENOMINATOR - buyerBps,
    "Select the same buyer and seller percentages as the signed split.");
  check(burn.kind === "BurnDeal" && burn.dealId === datum.dealId &&
    body.mint?.[policyId]?.[datum.dealId] === "-1" && Object.keys(body.mint).length === 1 &&
    Object.keys(body.mint[policyId]).length === 1, "Expected only the selected deal beacon burn.");

  const unit = assetClassUnit(datum.stablecoin);
  const split = calcMutualSplit(current.remainingStablecoin, datum.protocolFeeBps, datum.broker, buyerBps);
  const expected = new Map([
    [ROLE_BUYER, { role: "Buyer", address: datum.buyerAddress, amount: split.buyerShare }],
    [ROLE_SELLER, { role: "Seller", address: datum.sellerAddress, amount: split.sellerNet }],
    [ROLE_BROKER, { role: "Broker", address: datum.broker?.address, amount: split.brokerFee }],
    [ROLE_TREASURY, { role: "Protocol", address: datum.feeTreasury, amount: split.protocolFee }],
  ]);
  const payouts: SplitReview["payouts"] = [];
  for (const output of tx.outputs) {
    check(!output.script, "Unexpected script in a settlement output.");
    if (!output.datum && fromPayer(output)) continue;
    check(output.datum?.type === "inline", "Unexpected payment outside the settlement.");
    const tag = decodePayoutTag(output.datum.data.content);
    const payment = expected.get(tag.roleTag);
    check(tag.dealId === datum.dealId && tag.milestoneIdx === TERMINAL_MILESTONE_IDX &&
      payment && payment.address === output.address && (output.value[unit] ?? 0n) === payment.amount &&
      Object.keys(output.value).every(key => key === "lovelace" || key === unit) &&
      (tag.roleTag === ROLE_BUYER ? output.value.lovelace >= datum.minAdaLovelace : payment.amount > 0n),
      "A settlement address, asset, amount or payout tag does not match the deal.");
    payouts.push({ ...payment, address: output.address, lovelace: output.value.lovelace });
    expected.delete(tag.roleTag);
  }
  check(!expected.has(ROLE_BUYER) && [...expected.values()].every(p => p.amount === 0n),
    "Missing settlement payout.");
  return { txHash: tx.txHash, fee: tx.fee, payouts };
}
