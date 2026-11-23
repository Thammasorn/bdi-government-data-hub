/**
 * สร้างเอกสารของคำขอลงทะเบียนชุดข้อมูล (A4 แบบนำส่งข้อมูล) จาก template ที่เผยแพร่อยู่
 *
 * โครงเหมือน lib/organization-agreement.ts ของเส้นทาง B ทุกอย่าง ต่างกันแค่ scope ของ
 * เอกสารกับชุดข้อมูลที่เอาไปเติม — ฉบับไหนมี placeholder ก็ถูก render ต่อคำขอและเก็บ
 * แยกไฟล์กัน (คีย์ด้วย legal_document_version_id) ฉบับที่ไม่มีใช้ไฟล์กลางร่วมกัน
 *
 * ลายมือชื่ออ่านจาก signature.signature_confirmation ที่ snapshot ชื่อไว้ ณ เวลาลงนาม
 * ไม่ใช่จากบัญชีผู้ใช้สด ๆ — เอกสารที่ลงนามแล้วต้องไม่เปลี่ยนตามเมื่อผู้ใช้แก้โปรไฟล์
 */
import {
  AttachmentOwnerType,
  AttachmentType,
  ConfirmationType,
  ReviewTaskType,
  SubjectType,
  type Prisma,
  type PrismaClient,
} from "@prisma/client";

import { publicAttachment, storeAttachment } from "./attachment.js";
import { DocumentRenderError, renderTemplateToPdf, type TemplateValues } from "./document-render.js";
import { saveSnapshots, snapshotOf, snapshotValuesFor } from "./document-snapshot.js";
import { bdiSignatureValues, documentValues, printValues } from "./legal-values.js";
import { datasetDocumentValues, type DatasetDocumentInput } from "./dataset-values.js";
import {
  LEGAL_SCOPES,
  documentsForRequest,
  lastVoidSequence,
  publishedDocuments,
  templateDocx,
  type RenderedDocument,
} from "./legal.js";
import { NAME_FIELDS, fullNameTh } from "./person-name.js";

type Db = PrismaClient | Prisma.TransactionClient;

const OWNER = AttachmentOwnerType.DATASET_REGISTRATION_REQUEST;
const SUBJECT = SubjectType.DATASET_REGISTRATION_REQUEST;

/** รหัสเอกสารหลักของเส้นทางนี้ — แบบนำส่งข้อมูล */
export const DATASET_FORM_CODE = "A4";

export type DatasetDocumentRequest = Omit<
  DatasetDocumentInput,
  | "approverSignedName"
  | "approverSignedAt"
  | "bdiSignedName"
  | "bdiSignedFirstName"
  | "bdiSignedLastName"
  | "bdiSignedAt"
  | "printedByName"
  | "printedAt"
  | "documentVersionNumber"
  | "documentEffectiveAt"
> & { id: string };

async function signaturesOf(db: Db, requestId: string) {
  const signed = await db.signatureConfirmation.findMany({
    where: { subjectType: SUBJECT, subjectId: requestId },
    orderBy: { confirmedAt: "asc" },
    include: {
      userAccount: { select: NAME_FIELDS },
      reviewTask: { select: { sequenceNumber: true } },
    },
  });
  /**
   * ใบลงนามของรอบที่ถูกส่งกลับหรือถูกยกเลิกไม่นับ — เนื้อหาที่เขาลงนามไม่ใช่เนื้อหาที่กำลังพิมพ์
   *
   * เดิมหยิบใบล่าสุดของแต่ละฝ่ายโดยไม่ดูรอบ คำขอที่ BDI ส่งกลับหลังลงนามแล้วถูกแก้ไข เอกสารของ
   * เนื้อหาใหม่จึงพิมพ์ชื่อและวันที่ลงนามของรอบเก่า (bug scan 2026-11-15 ข้อ 8)
   */
  const lastVoid = await lastVoidSequence(db, { subjectType: SUBJECT, subjectId: requestId });
  const rows = signed.filter((r) => lastVoid === null || r.reviewTask.sequenceNumber > lastVoid);

  const pick = (type: ConfirmationType) => {
    const row = rows.filter((r) => r.confirmationType === type).at(-1);
    if (!row) return { name: null, firstName: null, lastName: null, at: null };
    const payload = row.confirmationPayloadJson as {
      signedName?: string;
      signedFirstName?: string;
      signedLastName?: string;
    } | null;
    const name = payload?.signedName ?? fullNameTh(row.userAccount);
    const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
    return {
      name,
      firstName: payload?.signedFirstName ?? (parts.length >= 2 ? parts.at(-2)! : null),
      lastName: payload?.signedLastName ?? (parts.length >= 2 ? parts.at(-1)! : null),
      at: row.confirmedAt,
    };
  };

  return {
    approver: pick(ConfirmationType.ORGANIZATION_APPROVAL),
    bdi: pick(ConfirmationType.BDI_FINAL_APPROVAL),
  };
}

/** เวอร์ชันที่เผยแพร่อยู่ของ A4 */
export async function datasetFormVersion(db: Db) {
  const documents = await publishedDocuments(db, LEGAL_SCOPES.DATASET_REGISTRATION);
  const form = documents.find((d) => d.code === DATASET_FORM_CODE);
  if (!form) {
    throw new DocumentRenderError(
      "form_not_published",
      `ยังไม่มีเอกสาร ${DATASET_FORM_CODE} ที่เผยแพร่ในระบบ กรุณาแจ้งผู้ดูแลระบบให้อัปโหลดเอกสารต้นแบบ`,
      503,
    );
  }
  return form;
}

/** เอกสารหนึ่งฉบับที่จะ render — ต้องเป็นเวอร์ชันที่เผยแพร่อยู่ */
export interface DatasetDocumentVersion {
  code: string;
  nameTh: string;
  versionId: string;
  versionNumber: number;
  displayVersionNumber: string;
  effectiveAt: Date | null;
}

/** ค่าของทุกช่องในเอกสาร ณ ตอนนี้ (ยกเว้นบรรทัดพิมพ์และช่องของเวอร์ชัน) — ใช้ตอนยังไม่มีใครลงนาม และตอนเก็บค่าตอนลงนาม */
async function liveValues(db: Db, request: DatasetDocumentRequest): Promise<TemplateValues> {
  const signatures = await signaturesOf(db, request.id);
  return snapshotOf(
    datasetDocumentValues({
      ...request,
      approverSignedName: signatures.approver.name,
      approverSignedAt: signatures.approver.at,
      bdiSignedName: signatures.bdi.name,
      bdiSignedFirstName: signatures.bdi.firstName,
      bdiSignedLastName: signatures.bdi.lastName,
      bdiSignedAt: signatures.bdi.at,
      printedByName: null,
      printedAt: new Date(),
      documentVersionNumber: null,
      documentEffectiveAt: null,
    }),
  );
}

/**
 * เก็บค่าของเอกสารที่เพิ่งลงนาม (`legal.document_snapshot`) — คู่แฝดของ `snapshotAgreement()` เรียกใน transaction เดียวกับแถวลงนาม
 * ผู้มีอำนาจของหน่วยงาน: ค่าทั้งฉบับ ณ ตอนนี้ · BDI: ค่าที่หน่วยงานลงนามไว้ + ลายมือชื่อ BDI
 */
export async function snapshotDatasetDocuments(
  db: Db,
  params: { request: DatasetDocumentRequest; reviewTaskId: string; versionIds: string[]; actorId: string },
): Promise<void> {
  const subject = { subjectType: SUBJECT, subjectId: params.request.id };
  const task = await db.reviewTask.findUniqueOrThrow({ where: { id: params.reviewTaskId }, select: { taskType: true } });
  let live: TemplateValues | undefined;
  await saveSnapshots(db, {
    subject,
    reviewTaskId: params.reviewTaskId,
    versionIds: params.versionIds,
    actorId: params.actorId,
    valuesFor: async (versionId) => {
      if (task.taskType === ReviewTaskType.BDI_FINAL_APPROVAL) {
        const signed = await snapshotValuesFor(db, subject, versionId);
        if (signed) {
          const bdi = (await signaturesOf(db, params.request.id)).bdi;
          return {
            ...signed,
            ...bdiSignatureValues({
              bdiSignedName: bdi.name,
              bdiSignedFirstName: bdi.firstName,
              bdiSignedLastName: bdi.lastName,
              bdiSignedAt: bdi.at,
            }),
          };
        }
      }
      return (live ??= await liveValues(db, params.request));
    },
  });
}

/**
 * เติมข้อมูลของคำขอลงในเอกสารแล้วคืนเป็น PDF — **ไม่เก็บเป็นไฟล์ของคำขอ**
 *
 * คู่แฝดของ `agreementPdf()` ในเส้นทางลงทะเบียนหน่วยงาน แยกออกมาด้วยเหตุผลเดียวกัน:
 * ตอนเปิดอ่านต้องได้ PDF ที่ประทับชื่อคนที่กำลังเปิด ไม่ใช่ไฟล์ที่เก็บไว้เป็นหลักฐาน
 * เวอร์ชันที่ลงนามแล้วพิมพ์จากค่าที่เก็บไว้ตอนลงนาม (`legal.document_snapshot`) — สดแค่บรรทัดพิมพ์และช่องของเวอร์ชัน
 */
export async function datasetPdf(
  db: Db,
  params: {
    request: DatasetDocumentRequest;
    document: DatasetDocumentVersion;
    printedByName: string | null;
    /** เวลาที่พิมพ์ — ค่าปริยายคือตอนนี้ */
    printedAt?: Date;
  },
): Promise<Buffer> {
  const docx = await templateDocx(db, params.document.versionId);
  const base =
    (await snapshotValuesFor(db, { subjectType: SUBJECT, subjectId: params.request.id }, params.document.versionId)) ??
    (await liveValues(db, params.request));
  const values: TemplateValues = {
    ...base,
    ...documentValues({
      documentVersionNumber: params.document.displayVersionNumber,
      documentEffectiveAt: params.document.effectiveAt,
    }),
    ...printValues({ printedByName: params.printedByName, printedAt: params.printedAt ?? new Date() }),
  };
  return renderTemplateToPdf(docx, values, `${params.document.code}.docx`);
}

/** เติมข้อมูลของคำขอลงในเอกสารฉบับหนึ่ง แล้วเก็บเป็นไฟล์ของคำขอ */
export async function renderDatasetDocument(
  db: Db,
  params: {
    request: DatasetDocumentRequest;
    document: DatasetDocumentVersion;
    printedByName: string | null;
    actorId: string;
  },
) {
  const pdf = await datasetPdf(db, params);

  const attachment = await storeAttachment(db, {
    ownerType: OWNER,
    ownerId: params.request.id,
    attachmentType: AttachmentType.GENERATED_FORM,
    legalDocumentVersionId: params.document.versionId,
    file: {
      buffer: pdf,
      originalname: `${params.document.code} ${params.document.nameTh}-${params.request.requestNumber ?? "คำขอ"}.pdf`,
      mimetype: "application/pdf",
      size: pdf.length,
    },
    uploadedBy: params.actorId,
  });

  return { attachment: publicAttachment(attachment), versionId: params.document.versionId };
}

/** render ทุกฉบับของ scope นี้ที่มี placeholder — คืนรหัส เวอร์ชัน และไฟล์ของแต่ละฉบับที่สร้าง */
export async function renderDatasetDocuments(
  db: Db,
  params: { request: DatasetDocumentRequest; printedByName: string | null; actorId: string },
): Promise<RenderedDocument[]> {
  const documents = await documentsForRequest(db, LEGAL_SCOPES.DATASET_REGISTRATION, {
    subjectType: SUBJECT,
    subjectId: params.request.id,
  });
  const rendered: RenderedDocument[] = [];
  for (const doc of documents) {
    if (!doc.hasPlaceholders) continue;
    const { attachment } = await renderDatasetDocument(db, {
      request: params.request,
      document: {
        code: doc.code,
        nameTh: doc.nameTh,
        versionId: doc.versionId,
        versionNumber: doc.versionNumber,
        displayVersionNumber: doc.displayVersionNumber,
        effectiveAt: doc.effectiveAt,
      },
      printedByName: params.printedByName,
      actorId: params.actorId,
    });
    rendered.push({ code: doc.code, versionId: doc.versionId, attachmentId: attachment.id });
  }
  return rendered;
}
