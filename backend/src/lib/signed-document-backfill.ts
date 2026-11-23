/**
 * เก็บค่าของเอกสาร (`legal.document_snapshot`) ให้การลงนามที่ยังไม่มีค่า — ใช้โดยสคริปต์ `backfill:signed-document-values`
 * และท้าย `seed:demo` / `seed:legal-reacceptance` (seed เขียนแถวลงนามเองโดยไม่ผ่านด่าน จึงต้องเก็บค่าให้เหมือนการลงนามจริง)
 * รายละเอียดอยู่ที่ src/scripts/backfill-signed-document-values.ts
 */
import { ConfirmationType, SubjectType, type Prisma } from "@prisma/client";

import { prisma } from "../db.js";
import { snapshotDatasetDocuments } from "./dataset-document.js";
import { snapshotAgreement } from "./organization-agreement.js";
import { datasetDocumentRequestById } from "../routes/dataset-requests.js";
import { agreementRequestById, currentAgreementRequest } from "../routes/organizations.js";

const rowSelect = {
  reviewTaskId: true,
  subjectType: true,
  subjectId: true,
  confirmationType: true,
  userAccountId: true,
  organizationId: true,
  confirmationPayloadJson: true,
} as const;
type Row = Prisma.SignatureConfirmationGetPayload<{ select: typeof rowSelect }>;

/** เวอร์ชันที่ยังมีอยู่ในฐานข้อมูล (คงลำดับเดิม) */
async function existing(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const found = new Set((await prisma.legalDocumentVersion.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((v) => v.id));
  return [...new Set(ids)].filter((id) => found.has(id));
}

/**
 * เวอร์ชันที่ลงนามในด่านนั้น — ลองทีละแหล่ง เอาแหล่งแรกที่ชี้เวอร์ชันที่**ยังมีอยู่**:
 * payload → legal_acceptance ของด่าน → ของการลงนามฝั่งหน่วยงานล่าสุด (ฝั่ง BDI) → ชุดที่คำขอนำส่งรอบล่าสุด
 *
 * ต้องกรองเวอร์ชันที่ไม่มีแล้ว: production ล้างเวอร์ชันเก่าไปสองรอบก่อนเปิดใช้ (2026-09-10, 2026-09-20 — ดู CLAUDE.md
 * "Production carries exactly one version per document") ย้าย legal_acceptance ไปชี้เวอร์ชันที่เหลือ แต่ไม่ได้แก้
 * `documentVersionIds` ใน payload ของการลงนาม — payload ของการลงนามช่วงนั้นจึงชี้เวอร์ชันที่ถูกลบไปแล้ว
 */
async function versionIdsOf(row: Row): Promise<string[]> {
  const fromPayload = (row.confirmationPayloadJson as { documentVersionIds?: unknown } | null)?.documentVersionIds;
  const payloadIds = await existing(Array.isArray(fromPayload) ? fromPayload.filter((v): v is string => typeof v === "string") : []);
  if (payloadIds.length > 0) return payloadIds;

  const accepted = await existing(
    (await prisma.legalAcceptance.findMany({ where: { reviewTaskId: row.reviewTaskId }, select: { legalDocumentVersionId: true } })).map(
      (a) => a.legalDocumentVersionId,
    ),
  );
  if (accepted.length > 0) return accepted;

  const org = await prisma.legalAcceptance.findMany({
    where: { subjectType: row.subjectType, subjectId: row.subjectId },
    orderBy: { acceptedAt: "desc" },
    select: { legalDocumentVersionId: true, reviewTaskId: true },
  });
  const latestTask = org[0]?.reviewTaskId;
  const fromOrg = await existing(org.filter((a) => a.reviewTaskId === latestTask).map((a) => a.legalDocumentVersionId));
  if (fromOrg.length > 0) return fromOrg;

  // ไม่มีหลักฐานรายฉบับเลย (แถวที่ seed เขียนเอง) — ใช้ชุดเอกสารที่คำขอนำส่งรอบล่าสุด
  const pinned = await prisma.requestDocumentSnapshot.findMany({
    where: { subjectType: row.subjectType, subjectId: row.subjectId },
    orderBy: { submissionNo: "desc" },
    select: { submissionNo: true, legalDocumentVersionId: true },
  });
  const latestSubmission = pinned[0]?.submissionNo;
  return existing(pinned.filter((p) => p.submissionNo === latestSubmission).map((p) => p.legalDocumentVersionId));
}

export async function backfillSignedDocumentValues(write: boolean, log: (line: string) => void = console.log) {
  const rows = await prisma.signatureConfirmation.findMany({
    where: {
      subjectType: {
        in: [SubjectType.ORGANIZATION_REGISTRATION_REQUEST, SubjectType.ORGANIZATION_LEGAL_APPROVAL, SubjectType.DATASET_REGISTRATION_REQUEST],
      },
    },
    orderBy: { confirmedAt: "asc" },
    select: rowSelect,
  });
  const done = new Set(
    (await prisma.documentSnapshot.findMany({ select: { reviewTaskId: true }, distinct: ["reviewTaskId"] })).map((r) => r.reviewTaskId),
  );
  const pending = rows.filter((r) => !done.has(r.reviewTaskId));
  log(`การลงนามทั้งหมด ${rows.length} · ยังไม่มีค่าของเอกสาร ${pending.length}`);

  let written = 0;
  let skipped = 0;
  for (const row of pending) {
    const versionIds = await versionIdsOf(row);
    const subject = { subjectType: row.subjectType, subjectId: row.subjectId };
    let ready = false;
    if (row.subjectType === SubjectType.DATASET_REGISTRATION_REQUEST) {
      const request = await datasetDocumentRequestById(row.subjectId);
      if (request && versionIds.length > 0) {
        ready = true;
        if (write) {
          await prisma.$transaction((tx) =>
            snapshotDatasetDocuments(tx, { request, reviewTaskId: row.reviewTaskId, versionIds, actorId: row.userAccountId }),
          );
        }
      }
    } else {
      let request = null;
      if (row.subjectType === SubjectType.ORGANIZATION_REGISTRATION_REQUEST) {
        request = await agreementRequestById(row.subjectId);
      } else if (row.organizationId) {
        const orgSigner =
          row.confirmationType === ConfirmationType.ORGANIZATION_APPROVAL
            ? row.userAccountId
            : ((
                await prisma.signatureConfirmation.findFirst({
                  where: { ...subject, confirmationType: ConfirmationType.ORGANIZATION_APPROVAL },
                  orderBy: { confirmedAt: "desc" },
                  select: { userAccountId: true },
                })
              )?.userAccountId ?? null);
        request = await currentAgreementRequest(row.organizationId, orgSigner);
      }
      if (request && versionIds.length > 0) {
        ready = true;
        if (write) {
          await prisma.$transaction((tx) =>
            snapshotAgreement(tx, { subject, reviewTaskId: row.reviewTaskId, versionIds, request, actorId: row.userAccountId }),
          );
        }
      }
    }
    if (ready) written++;
    else {
      skipped++;
      log(`  ข้าม ${row.subjectType} ${row.subjectId} (ด่าน ${row.reviewTaskId}) — ไม่พบข้อมูลคำขอหรือเวอร์ชันที่ลงนาม`);
    }
  }
  log(write ? `เก็บแล้ว ${written} ด่าน · ข้าม ${skipped}` : `จะเก็บ ${written} ด่าน · ข้าม ${skipped} (ยังไม่ได้เขียน — ใส่ --write)`);
    return { written, skipped };
}
