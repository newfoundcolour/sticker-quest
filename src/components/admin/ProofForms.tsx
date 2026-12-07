"use client";

import { useActionState, useRef, useState } from "react";
import {
  approveOnBehalfAction,
  deleteProofAction,
  finishProofUploadAction,
  startProofUploadAction,
  type ProofActionState,
} from "@/app/actions/proofs";
import { createClient } from "@/lib/supabase/client";
import { AdminIcon, PRIMARY_BUTTON, SMALL_SECONDARY_BUTTON } from "@/components/admin/ui";

const MAX_BYTES = 20 * 1024 * 1024;
const NOTE_MAX = 1000; // keep in step with PROOF_NOTE_MAX in lib/proofs.ts

function Message({ state }: { state: ProofActionState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`text-sm font-medium ${state.ok ? "text-trail-teal" : "text-coral-signal"}`}>
      {state.message}
    </p>
  );
}

/**
 * Upload a new proof version. The file goes straight from the browser to
 * private Storage (a server action can't take a large body on Vercel); the
 * server then re-reads it and re-checks size and file type from the bytes.
 */
export function ProofUploadForm({ orderId, accept }: { orderId: string; accept: string }) {
  const [state, setState] = useState<ProofActionState>(undefined);
  const [pending, setPending] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [tooBig, setTooBig] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const file = data.get("file");
    const note = String(data.get("note") ?? "");
    if (!(file instanceof File) || file.size === 0) {
      setState({ ok: false, message: "Choose a file to upload." });
      return;
    }
    setPending(true);
    setState(undefined);
    try {
      const ticket = await startProofUploadAction(orderId, file.name, file.size);
      if (!ticket.ok) {
        setState({ ok: false, message: ticket.message });
        return;
      }
      const { error } = await createClient()
        .storage.from("proofs")
        .uploadToSignedUrl(ticket.path, ticket.token, file, { contentType: ticket.contentType });
      if (error) {
        setState({ ok: false, message: "The upload didn't go through. Check your connection and try again." });
        return;
      }
      const result = await finishProofUploadAction(orderId, ticket.path, file.name, note);
      setState(result);
      if (result?.ok) formRef.current?.reset();
    } catch {
      setState({ ok: false, message: "The upload didn't go through. Check your connection and try again." });
    } finally {
      setPending(false);
    }
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className="flex flex-col gap-3">
      <label className="flex flex-col gap-2 rounded-xl border border-dashed border-admin-line bg-admin-canvas/50 px-4 py-4 text-sm text-admin-muted transition-colors hover:border-grape/40">
        <span className="flex items-center gap-2 font-medium text-admin-ink">
          <AdminIcon name="upload" className="size-4 text-grape" />
          New proof
          <span className="font-normal text-admin-muted">PNG, JPG, WebP or PDF, up to 20 MB</span>
        </span>
        <input
          type="file"
          name="file"
          accept={accept}
          required
          onChange={(e) => setTooBig((e.target.files?.[0]?.size ?? 0) > MAX_BYTES)}
          className="text-sm text-admin-ink file:mr-3 file:h-8 file:cursor-pointer file:rounded-lg file:border file:border-solid file:border-admin-line file:bg-white file:px-3 file:text-xs file:font-semibold file:text-admin-ink hover:file:bg-admin-canvas"
        />
      </label>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium text-admin-ink">
          Note for the customer <span className="font-normal text-admin-muted">(optional, shown with this version)</span>
        </span>
        <textarea
          name="note"
          rows={3}
          maxLength={NOTE_MAX}
          placeholder="e.g. We've added a 2 mm bleed and moved the logo away from the edge."
          className="w-full rounded-lg border border-admin-line bg-white px-3 py-2 text-sm text-admin-ink placeholder:text-admin-faint focus:border-grape focus:outline-none"
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending || tooBig} className={PRIMARY_BUTTON}>
          {pending ? "Uploading…" : "Upload & send to customer"}
        </button>
        {tooBig && (
          <p role="alert" className="text-sm font-medium text-coral-signal">
            That file is over 20 MB.
          </p>
        )}
        <Message state={state} />
      </div>
    </form>
  );
}

/** Deletes an undecided version (e.g. uploaded twice by mistake); higher versions move down by one. */
export function DeleteProofButton({ proofId, version }: { proofId: string; version: number }) {
  const [state, action, pending] = useActionState<ProofActionState>(deleteProofAction.bind(null, proofId), undefined);
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <>
        <button type="button" onClick={() => setConfirming(true)} className={SMALL_SECONDARY_BUTTON}>
          Delete
        </button>
        <Message state={state} />
      </>
    );
  }

  return (
    <form action={action} className="flex flex-wrap items-center gap-2 rounded-lg bg-admin-canvas px-3 py-2">
      <span className="text-sm text-admin-ink">Delete version {version}? Later versions move down by one.</span>
      <button
        type="submit"
        disabled={pending}
        className="inline-flex h-8 items-center rounded-lg bg-coral-signal px-3 text-xs font-semibold text-white disabled:opacity-50"
      >
        {pending ? "Deleting…" : "Yes, delete"}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="px-2 text-xs font-medium text-admin-muted hover:text-admin-ink"
      >
        Cancel
      </button>
    </form>
  );
}

/** Records an approval the customer gave outside the site (WhatsApp, email). */
export function ApproveOnBehalfButton({ proofId }: { proofId: string }) {
  const [state, action, pending] = useActionState<ProofActionState>(approveOnBehalfAction.bind(null, proofId), undefined);
  const [confirming, setConfirming] = useState(false);

  if (state?.ok) return <Message state={state} />;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {!confirming ? (
        <button type="button" onClick={() => setConfirming(true)} className={SMALL_SECONDARY_BUTTON}>
          <AdminIcon name="check" className="size-3.5" />
          Approve on customer&apos;s behalf
        </button>
      ) : (
        <form action={action} className="flex flex-wrap items-center gap-2 rounded-lg bg-admin-canvas px-3 py-2">
          <span className="text-sm text-admin-ink">Customer approved elsewhere (e.g. WhatsApp)?</span>
          <button
            type="submit"
            disabled={pending}
            className="inline-flex h-8 items-center rounded-lg bg-trail-teal px-3 text-xs font-semibold text-admin-ink disabled:opacity-50"
          >
            {pending ? "Saving…" : "Yes, record approval"}
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            className="px-2 text-xs font-medium text-admin-muted hover:text-admin-ink"
          >
            Cancel
          </button>
        </form>
      )}
      <Message state={state} />
    </div>
  );
}
