import { useState } from "react";
import type { DisputeEvidencePayload } from "3scrow-midnight";
import {
  MAX_DISPUTE_FILE_BYTES, openDisputeEvidence, sealDisputeEvidence,
  type ParsedEscrowUtxo, type SealedDisputeEvidence,
} from "3scrow-off-chain";
import { downloadCaseFile } from "../lib/dispute.js";
import { digestAttachment } from "../lib/midnight-store.js";

interface PortableEvidenceProps {
  input: ParsedEscrowUtxo;
  party: "buyer" | "seller" | null;
  isArbiter: boolean;
  busy: boolean;
  onOpen: (packet: SealedDisputeEvidence) => Promise<void>;
}

type Step =
  | { kind: "write" }
  | { kind: "verify"; backup?: SealedDisputeEvidence }
  | { kind: "review"; evidence: DisputeEvidencePayload; packet?: SealedDisputeEvidence };

const field = "mt-1 block w-full min-w-0 border border-zinc-200 bg-white p-2 text-sm font-normal";
const primary = "min-h-11 bg-zinc-950 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-40";
const secondary = "min-h-11 text-sm text-blue-700 hover:underline disabled:opacity-40";
const referenceLimitMiB = 16;

export function PortableEvidence({ input, party, isArbiter, busy, onOpen }: PortableEvidenceProps) {
  const status = input.datum.status;
  const disputed = status.kind === "Disputed";
  const [step, setStep] = useState<Step>(disputed ? { kind: "verify" } : { kind: "write" });
  const backup = step.kind === "verify" ? step.backup : undefined;
  const [summary, setSummary] = useState("");
  const [narrative, setNarrative] = useState("");
  const [attachment, setAttachment] = useState<File>();
  const [file, setFile] = useState<File>();
  const [code, setCode] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  if (status.kind === "AwaitingFunding") return null;
  if (!party && !(disputed && isArbiter)) {
    return <p className="text-sm text-zinc-600">{disputed
      ? "Connect the buyer, seller or arbiter wallet to verify evidence."
      : "Connect the buyer or seller wallet to open a dispute."}</p>;
  }

  function show(next: Step) {
    setStep(next);
    setError("");
    setFile(undefined);
    setCode("");
  }

  async function prepare() {
    if (!party || disputed) return;
    if (attachment && attachment.size > referenceLimitMiB * 1024 * 1024) {
      setError(`Choose a reference file up to ${referenceLimitMiB} MiB or remove it to continue.`);
      return;
    }
    setWorking(true);
    setError("");
    try {
      const backup = await sealDisputeEvidence(input, party, {
        summary: summary.trim(), narrative: narrative.trim(),
        attachmentDigests: attachment ? [await digestAttachment(attachment)] : undefined,
      });
      show({ kind: "verify", backup });
    } catch {
      setError("Could not encrypt this statement. Check the details and any reference file, then try again.");
    } finally {
      setWorking(false);
    }
  }

  async function verify() {
    if (step.kind !== "verify" || !file) return;
    if (!file.size || file.size > MAX_DISPUTE_FILE_BYTES) {
      setError(`Choose the encrypted JSON file from 3scrow, up to ${MAX_DISPUTE_FILE_BYTES / 1024} KiB.`);
      return;
    }
    setWorking(true);
    setError("");
    try {
      const fileText = await file.text();
      const { evidence, evidenceRoot } = await openDisputeEvidence(input, fileText, code.trim());
      if (disputed) {
        show({ kind: "review", evidence });
      } else if (evidence.submittedBy !== party) {
        setError("This statement belongs to the other party. Use your own file or switch wallets.");
      } else if (backup && evidenceRoot !== backup.evidenceRoot) {
        setError("Select the file you just prepared. For an earlier draft, choose Edit statement and then Use saved evidence.");
      } else {
        show({ kind: "review", evidence, packet: { fileText, code: code.trim(), evidenceRoot } });
      }
    } catch {
      setError("Could not verify this statement. Check the deal, encrypted file and recovery code.");
    } finally {
      setWorking(false);
    }
  }

  async function sign() {
    if (step.kind !== "review" || !step.packet || disputed || step.evidence.submittedBy !== party) return;
    setWorking(true);
    setError("");
    try {
      await onOpen(step.packet);
    } catch {
      setError("Could not open the dispute. Your verified statement is still here.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <fieldset disabled={busy || working} className="min-w-0 space-y-3 border-t border-zinc-200 pt-4 text-sm">
      {step.kind === "write" && (
        <>
          <h3 className="font-medium">Open a dispute as the {party}</h3>
          <p className="text-zinc-600">Describe what went wrong. Cardano records who opened the dispute and a fingerprint of the encrypted file. Your statement stays private.</p>
          <label className="block font-medium">Dispute summary
            <input className={field} autoComplete="off" spellCheck={false} maxLength={256}
              value={summary} onChange={event => setSummary(event.target.value)} />
          </label>
          <label className="block font-medium">Evidence details
            <textarea className={field} autoComplete="off" spellCheck={false} rows={4} maxLength={8192}
              value={narrative} onChange={event => setNarrative(event.target.value)} />
          </label>
          {attachment ? (
            <div className="flex items-center justify-between gap-3 border-b border-zinc-200">
              <span className="break-all">{attachment.name}</span>
              <button type="button" className={secondary} onClick={() => { setAttachment(undefined); setError(""); }}>Remove</button>
            </div>
          ) : (
            <label className="block font-medium">Reference file (optional)
              <input type="file" className={field} onChange={event => setAttachment(event.target.files?.[0])} />
            </label>
          )}
          <p className="text-xs leading-5 text-zinc-600">Up to {referenceLimitMiB} MiB. Only the name, type and fingerprint are included. Keep the original to share privately.</p>
          <div className="flex flex-wrap items-center gap-x-5">
            <button type="button" className={primary} disabled={!summary.trim() || !narrative.trim()} onClick={prepare}>
              {working ? "Encrypting…" : "Prepare evidence"}
            </button>
            <button type="button" className={secondary} onClick={() => show({ kind: "verify" })}>Use saved evidence</button>
          </div>
        </>
      )}
      {step.kind === "verify" && (
        <>
          {backup && (
            <div className="space-y-2 border-b border-zinc-200 pb-4">
              <h3 className="font-medium">Save both parts before signing</h3>
              <p className="text-zinc-600">Download the file and keep its code somewhere separate. 3scrow cannot recover them.</p>
              <button type="button" className={primary} onClick={() => downloadCaseFile(backup.fileText, input.datum.dealId, "evidence")}>
                Download encrypted file
              </button>
              <label className="block font-medium">Save recovery code
                <textarea aria-label="Save recovery code" className={`${field} break-all font-mono`} autoComplete="off" spellCheck={false}
                  readOnly rows={3} value={backup.code} onFocus={event => event.target.select()} />
              </label>
            </div>
          )}
          <h3 className="font-medium">{disputed ? "Check the opening statement" : "Reopen your saved evidence"}</h3>
          <p className="text-zinc-600">{disputed
            ? "Use the file and code shared privately by the person who opened this dispute. We’ll check the file against Cardano."
            : "Select the saved file and enter its code to review your statement before you sign."}</p>
          <label className="block font-medium">Encrypted evidence file
            <input className={field} type="file" accept=".json,application/json" onChange={event => setFile(event.target.files?.[0])} />
          </label>
          <label className="block font-medium">Recovery code
            <input className={field} type="password" autoComplete="off" maxLength={128}
              value={code} onChange={event => setCode(event.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-x-5">
            <button type="button" className={primary} disabled={!file || !code.trim()} onClick={verify}>
              {working ? "Checking…" : "Verify evidence"}
            </button>
            {!disputed && <button type="button" className={secondary} onClick={() => show({ kind: "write" })}>Edit statement</button>}
          </div>
        </>
      )}
      {step.kind === "review" && (
        <>
          <h3 role="status" className="font-medium">{disputed ? "Evidence matches this dispute" : "Backup verified"}</h3>
          <div className="space-y-2 break-words border-y border-zinc-200 py-3">
            <p className="text-xs text-zinc-600">Statement from the {step.evidence.submittedBy}</p>
            <p className="font-medium">{step.evidence.summary}</p>
            <p className="whitespace-pre-wrap">{step.evidence.narrative}</p>
            {step.evidence.attachmentDigests?.map(({ filename, sha256Hex }, index) => (
              <div key={index} className="text-xs text-zinc-600">
                <p>{filename} · SHA-256</p>
                <p className="break-all font-mono">{sha256Hex}</p>
              </div>
            ))}
          </div>
          {!disputed && (
            <>
              <p className="text-zinc-600">Once confirmed, the dispute freezes the remaining funds. Send the file and code to the arbiter through separate private channels.</p>
              <button type="button" className={primary} onClick={sign}>Open dispute on Preprod</button>
            </>
          )}
          <div>
            <button type="button" className={secondary} onClick={() => show({ kind: disputed ? "verify" : "write" })}>
              {disputed ? "Close statement" : "Back to statement"}
            </button>
          </div>
        </>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </fieldset>
  );
}
