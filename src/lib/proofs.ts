import "server-only";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { cleanFilename, extensionMatches, sniffFileType, type SniffedKind } from "@/lib/fileSniff";
import {
  BUCKETS,
  createSignedUpload,
  randomStoragePath,
  readPrivateFile,
  removePrivateFile,
} from "@/lib/storage";
import type { ProofDecisionSource, ProofStatus } from "@/generated/prisma/client";

export const PROOF_MAX_BYTES = 20 * 1024 * 1024;
export const PROOF_KINDS: SniffedKind[] = ["png", "jpeg", "webp", "pdf"];
export const PROOF_ACCEPT = ".png,.jpg,.jpeg,.webp,.pdf";
export const PROOF_COMMENT_MIN = 3;
export const PROOF_COMMENT_MAX = 2000;
export const PROOF_NOTE_MAX = 1000;

/** How a proof reads to people: its stored status, or "superseded" once a newer version exists. */
export type ProofDisplayStatus = ProofStatus | "SUPERSEDED";

export function displayStatus(proof: { status: ProofStatus; version: number }, latestVersion: number): ProofDisplayStatus {
  return proof.status === "PENDING" && proof.version < latestVersion ? "SUPERSEDED" : proof.status;
}

function latestVersionsByOrder(proofs: { orderId: string; version: number }[]): Map<string, number> {
  const latest = new Map<string, number>();
  for (const p of proofs) latest.set(p.orderId, Math.max(latest.get(p.orderId) ?? 0, p.version));
  return latest;
}

// ─── Customer side — always scoped by the session user's id ─────────────────

const proofWithOrder = {
  order: { select: { id: true, status: true, createdAt: true, items: { orderBy: { createdAt: "asc" as const } } } },
};

/** All proofs on the customer's orders, newest first, with "can I act on this?" worked out. */
export async function listCustomerProofs(userId: string) {
  const proofs = await prisma.proof.findMany({
    where: { order: { userId } },
    include: proofWithOrder,
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const latest = latestVersionsByOrder(proofs);
  return proofs.map((p) => {
    const shown = displayStatus(p, latest.get(p.orderId) ?? p.version);
    return { ...p, shownStatus: shown, actionable: shown === "PENDING" && p.order.status === "AWAITING_APPROVAL" };
  });
}

/** One of the customer's proofs plus every version on that order — or a 404 if it isn't theirs. */
export async function getCustomerProofOr404(userId: string, proofId: string) {
  if (typeof proofId !== "string" || proofId.length > 64) notFound();
  const proof = await prisma.proof.findFirst({ where: { id: proofId, order: { userId } }, include: proofWithOrder });
  if (!proof) notFound();
  const versions = await prisma.proof.findMany({
    where: { orderId: proof.orderId },
    orderBy: { version: "desc" },
    select: { id: true, version: true, status: true, createdAt: true, customerComment: true, decidedAt: true, decisionSource: true },
  });
  const latestVersion = versions[0]?.version ?? proof.version;
  const shownStatus = displayStatus(proof, latestVersion);
  return {
    proof,
    versions: versions.map((v) => ({ ...v, shownStatus: displayStatus(v, latestVersion) })),
    shownStatus,
    actionable: shownStatus === "PENDING" && proof.order.status === "AWAITING_APPROVAL",
  };
}

/** Proofs on one of the customer's orders (order detail page). The order must already be ownership-checked. */
export async function listProofsForOwnedOrder(userId: string, orderId: string) {
  const proofs = await prisma.proof.findMany({
    where: { orderId, order: { userId } },
    orderBy: { version: "desc" },
  });
  const latest = proofs[0]?.version ?? 0;
  return proofs.map((p) => ({ ...p, shownStatus: displayStatus(p, latest) }));
}

/** Where a customer's proof file lives — only if the proof is on one of their orders. */
export async function findCustomerProofFile(userId: string, proofId: string) {
  if (typeof proofId !== "string" || proofId.length > 64) return null;
  return prisma.proof.findFirst({
    where: { id: proofId, order: { userId } },
    select: { storagePath: true, mimeType: true, originalFilename: true },
  });
}

/** Orders waiting on the customer (for the nav badge). */
export async function countProofsAwaiting(userId: string): Promise<number> {
  return prisma.order.count({
    where: { userId, status: "AWAITING_APPROVAL", proofs: { some: { status: "PENDING" } } },
  });
}

// ─── Decisions ──────────────────────────────────────────────────────────────

export type DecisionResult = "ok" | "not_found" | "already_decided" | "superseded" | "not_awaiting";

/**
 * Approves or rejects one proof version. Decisions are final: the update only
 * matches a PENDING proof, so a double-click or a second tab can't decide
 * twice. The order row is locked for the duration, so a new version being
 * uploaded at the same moment can't race it.
 *
 * Pass `ownerUserId` for customer decisions — the proof must be on their order.
 */
export async function decideProof(input: {
  proofId: string;
  decision: "APPROVE" | "REJECT";
  comment?: string;
  actorUserId: string;
  source: ProofDecisionSource;
  ownerUserId?: string;
}): Promise<{ result: DecisionResult; orderId?: string }> {
  return prisma.$transaction(async (tx) => {
    const proof = await tx.proof.findFirst({
      where: { id: input.proofId, ...(input.ownerUserId && { order: { userId: input.ownerUserId } }) },
      select: { id: true, orderId: true, version: true },
    });
    if (!proof) return { result: "not_found" as const };

    await tx.$queryRaw`SELECT 1 FROM "Order" WHERE "id" = ${proof.orderId} FOR UPDATE`;

    const latest = await tx.proof.aggregate({ where: { orderId: proof.orderId }, _max: { version: true } });
    if (latest._max.version !== proof.version) return { result: "superseded" as const, orderId: proof.orderId };

    if (input.source === "CUSTOMER") {
      const order = await tx.order.findUnique({ where: { id: proof.orderId }, select: { status: true } });
      if (order?.status !== "AWAITING_APPROVAL") return { result: "not_awaiting" as const, orderId: proof.orderId };
    }

    const { count } = await tx.proof.updateMany({
      where: { id: proof.id, status: "PENDING" },
      data: {
        status: input.decision === "APPROVE" ? "APPROVED" : "REJECTED",
        customerComment: input.decision === "REJECT" ? input.comment : null,
        decidedAt: new Date(),
        decidedBy: input.actorUserId,
        decisionSource: input.source,
      },
    });
    if (count !== 1) return { result: "already_decided" as const, orderId: proof.orderId };

    await tx.order.update({
      where: { id: proof.orderId },
      data: { status: input.decision === "APPROVE" ? "APPROVED" : "AWAITING_PROOF" },
    });
    return { result: "ok" as const, orderId: proof.orderId };
  });
}

/**
 * When staff set an order to Approved by hand (e.g. the customer approved on
 * WhatsApp), record that against the latest pending proof so the history
 * shows who approved it and how.
 */
export async function recordStaffApprovalIfPending(orderId: string, staffUserId: string): Promise<void> {
  const latest = await prisma.proof.findFirst({
    where: { orderId },
    orderBy: { version: "desc" },
    select: { id: true, status: true },
  });
  if (latest?.status !== "PENDING") return;
  await decideProof({ proofId: latest.id, decision: "APPROVE", actorUserId: staffUserId, source: "STAFF_ON_BEHALF" });
}

// ─── Admin side ─────────────────────────────────────────────────────────────

export type UploadProofResult = { ok: true; version: number; proofId: string } | { ok: false; error: string };

export type ProofUploadTicket = { ok: true; path: string; token: string; contentType: string } | { ok: false; error: string };

const PROOF_PATH_PATTERN = /^orders\/([A-Za-z0-9_-]{1,64})\/[0-9a-f-]{36}\.(png|jpg|webp|pdf)$/;
const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  pdf: "application/pdf",
};

/**
 * Step 1 of a direct upload: pick a random path for the file and hand back a
 * one-time ticket. Nothing is saved on the order until finishProofUpload has
 * checked the bytes that actually arrived.
 */
export async function startProofUpload(orderId: string, filename: unknown, size: unknown): Promise<ProofUploadTicket> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
  if (!order) return { ok: false, error: "That order doesn't exist." };
  if (typeof filename !== "string" || typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
    return { ok: false, error: "Choose a file to upload." };
  }
  const mb = Math.round(PROOF_MAX_BYTES / 1024 / 1024);
  if (size > PROOF_MAX_BYTES) return { ok: false, error: `That file is too big. The limit is ${mb} MB.` };

  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const normalised = ext === "jpeg" ? "jpg" : ext;
  if (!normalised || !(normalised in CONTENT_TYPE_BY_EXT)) {
    return { ok: false, error: "That file type isn't supported. Use PNG, JPG, WebP or PDF." };
  }

  const storagePath = randomStoragePath(`orders/${orderId}`, normalised);
  const ticket = await createSignedUpload(BUCKETS.proofs, storagePath);
  return { ok: true, path: ticket.path, token: ticket.token, contentType: CONTENT_TYPE_BY_EXT[normalised] };
}

/**
 * Step 2: the browser has uploaded the file. Re-read it from Storage, check the
 * size and its real type from the bytes, then record it as the next proof
 * version. A file that fails any check is deleted.
 */
export async function finishProofUpload(
  orderId: string,
  storagePath: unknown,
  filename: unknown,
  staffUserId: string,
  staffNote: string | null = null,
): Promise<UploadProofResult> {
  const match = typeof storagePath === "string" ? PROOF_PATH_PATTERN.exec(storagePath) : null;
  // The path must be one we issued for this very order.
  if (!match || match[1] !== orderId || typeof storagePath !== "string") {
    return { ok: false, error: "That upload doesn't belong to this order. Please try again." };
  }
  if (await prisma.proof.findFirst({ where: { storagePath }, select: { id: true } })) {
    return { ok: false, error: "That file was already added as a proof." };
  }

  const bytes = await readPrivateFile(BUCKETS.proofs, storagePath);
  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, error: "The file didn't finish uploading. Please try again." };
  }

  const cleanName = cleanFilename(typeof filename === "string" ? filename : "proof");
  const sniffed = sniffFileType(bytes);
  const tooBig = bytes.byteLength > PROOF_MAX_BYTES;
  if (tooBig || !sniffed || !PROOF_KINDS.includes(sniffed.kind) || !extensionMatches(cleanName, sniffed)) {
    await removePrivateFile(BUCKETS.proofs, storagePath);
    return {
      ok: false,
      error: tooBig
        ? `That file is too big. The limit is ${Math.round(PROOF_MAX_BYTES / 1024 / 1024)} MB.`
        : "That file type isn't supported. Use PNG, JPG, WebP or PDF.",
    };
  }
  // The file was stored under the extension we issued; it must match its bytes too.
  if (match[2] !== sniffed.ext) {
    await removePrivateFile(BUCKETS.proofs, storagePath);
    return { ok: false, error: "That file type isn't supported. Use PNG, JPG, WebP or PDF." };
  }

  return saveProofRecord({
    orderId,
    storagePath,
    filename: cleanName,
    mimeType: sniffed.mime,
    sizeBytes: bytes.byteLength,
    staffUserId,
    staffNote,
  });
}

async function saveProofRecord(input: {
  orderId: string;
  storagePath: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  staffUserId: string;
  staffNote: string | null;
}): Promise<UploadProofResult> {
  const { orderId, storagePath } = input;
  try {
    const proof = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const latest = await tx.proof.aggregate({ where: { orderId }, _max: { version: true } });
      const created = await tx.proof.create({
        data: {
          orderId,
          version: (latest._max.version ?? 0) + 1,
          storagePath,
          originalFilename: input.filename,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          uploadedBy: input.staffUserId,
          staffNote: input.staffNote,
        },
      });
      await tx.order.update({ where: { id: orderId }, data: { status: "AWAITING_APPROVAL" } });
      return created;
    });
    return { ok: true, version: proof.version, proofId: proof.id };
  } catch (error) {
    await removePrivateFile(BUCKETS.proofs, storagePath);
    throw error;
  }
}

export type DeleteProofResult = "ok" | "not_found" | "already_decided";

/**
 * Removes a proof version nobody has decided on (e.g. an accidental double
 * upload), then closes the gap: every higher version moves down by one, so v2
 * becomes v1. Approved or rejected versions are history and stay.
 *
 * If the deleted one was the current proof the customer was looking at and no
 * pending proof is left, the order goes back to Awaiting Proof. The order row
 * is locked so this can't race an upload or a customer decision.
 */
export async function deleteProofVersion(proofId: string): Promise<{ result: DeleteProofResult; orderId?: string }> {
  const outcome = await prisma.$transaction(async (tx) => {
    const proof = await tx.proof.findUnique({
      where: { id: proofId },
      select: { id: true, orderId: true, version: true, status: true, storagePath: true },
    });
    if (!proof) return { result: "not_found" as const };

    await tx.$queryRaw`SELECT 1 FROM "Order" WHERE "id" = ${proof.orderId} FOR UPDATE`;

    // Re-read under the lock: a customer may have decided it a moment ago.
    const fresh = await tx.proof.findUnique({ where: { id: proof.id }, select: { status: true } });
    if (!fresh) return { result: "not_found" as const };
    if (fresh.status !== "PENDING") return { result: "already_decided" as const, orderId: proof.orderId };

    const before = await tx.proof.aggregate({ where: { orderId: proof.orderId }, _max: { version: true } });
    const wasLatest = before._max.version === proof.version;

    await tx.proof.delete({ where: { id: proof.id } });

    // One at a time, lowest first, so each version lands on a number that's already free.
    const higher = await tx.proof.findMany({
      where: { orderId: proof.orderId, version: { gt: proof.version } },
      orderBy: { version: "asc" },
      select: { id: true, version: true },
    });
    for (const p of higher) {
      await tx.proof.update({ where: { id: p.id }, data: { version: p.version - 1 } });
    }

    if (wasLatest) {
      const order = await tx.order.findUnique({ where: { id: proof.orderId }, select: { status: true } });
      if (order?.status === "AWAITING_APPROVAL") {
        const latest = await tx.proof.findFirst({
          where: { orderId: proof.orderId },
          orderBy: { version: "desc" },
          select: { status: true },
        });
        if (latest?.status !== "PENDING") {
          await tx.order.update({ where: { id: proof.orderId }, data: { status: "AWAITING_PROOF" } });
        }
      }
    }
    return { result: "ok" as const, orderId: proof.orderId, storagePath: proof.storagePath };
  });

  // The record is gone, so the file is orphaned; remove it (a failure is only logged).
  if (outcome.result === "ok") await removePrivateFile(BUCKETS.proofs, outcome.storagePath);
  return { result: outcome.result, orderId: outcome.orderId };
}

/** Every version for the admin Proofs panel, with uploader/decider emails. */
export async function listProofsForAdmin(orderId: string) {
  const proofs = await prisma.proof.findMany({ where: { orderId }, orderBy: { version: "desc" } });
  const ids = [...new Set(proofs.flatMap((p) => [p.uploadedBy, p.decidedBy]).filter((v): v is string => !!v))];
  const people = await prisma.profile.findMany({ where: { id: { in: ids } }, select: { id: true, email: true, firstName: true } });
  const nameOf = new Map(people.map((p) => [p.id, p.firstName || p.email]));
  const latest = proofs[0]?.version ?? 0;
  return proofs.map((p) => ({
    ...p,
    shownStatus: displayStatus(p, latest),
    uploadedByName: nameOf.get(p.uploadedBy) ?? "Staff",
    decidedByName: p.decidedBy ? (nameOf.get(p.decidedBy) ?? "Unknown") : null,
  }));
}

export async function findProofFileForStaff(proofId: string) {
  if (typeof proofId !== "string" || proofId.length > 64) return null;
  return prisma.proof.findUnique({
    where: { id: proofId },
    select: { storagePath: true, mimeType: true, originalFilename: true },
  });
}
