/**
 * สร้างเอกสารกฎหมายของคำขอหนึ่งใบ จาก template ที่เผยแพร่อยู่
 *
 * ถูกเรียกสามจุดในเส้นทาง B และทุกจุดใช้ทางเดินเดียวกัน ต่างกันแค่ว่าตอนนั้นมีลายมือชื่อ
 * ของใครแล้ว:
 *
 *   1. ผู้กรอกกด "ตรวจสอบและสร้าง PDF"  → ยังไม่มีลายมือชื่อทั้งสองฝ่าย
 *   2. ผู้มีอำนาจกระทำการแทนลงนาม        → มีลายมือชื่อฝ่ายหน่วยงาน
 *   3. ผู้อนุมัติ BDI ลงนาม              → มีทั้งสองฝ่าย พร้อมตราเห็นชอบ
 *
 * **ไม่ผูกกับ A0 ฉบับเดียวอีกต่อไป** เอกสารฉบับไหนที่มี placeholder จะถูก render ด้วยข้อมูล
 * ของคำขอนั้นและเก็บแยกไฟล์กัน (คีย์ด้วย legal_document_version_id) ฉบับที่ไม่มี placeholder
 * ใช้ไฟล์กลางของเวอร์ชันที่เผยแพร่ร่วมกันทุกหน่วยงาน เพราะผลลัพธ์เหมือนกันหมด
 *
 * แต่ละครั้งเขียนทับ slot ของเอกสารฉบับนั้นในคำขอ ซึ่ง storeAttachment() จะเปลี่ยนไฟล์เดิม
 * เป็น REPLACED ไม่ได้ลบ — ฉบับก่อนลงนามจึงยังตรวจย้อนได้ว่าหน่วยงานเห็นอะไรตอนกดนำส่ง
 *
 * **ลายมือชื่อไม่ได้คำนวณสดจากบัญชีผู้ใช้** แต่อ่านจาก signature.signature_confirmation
 * ที่บันทึกชื่อไว้ ณ เวลาลงนาม ถ้าผู้ใช้เปลี่ยนชื่อภายหลัง เอกสารที่ลงนามแล้วต้องไม่เปลี่ยนตาม
 */
import {
  AttachmentOwnerType,
  AttachmentStatus,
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
import {
  LEGAL_SCOPES,
  documentsForRequest,
  lastVoidSequence,
  publishedDocuments,
  templateDocx,
  type RenderedDocument,
} from "./legal.js";
import {
  agreementValues,
  bdiSignatureValues,
  documentValues,
  printValues,
  type AgreementInput,
} from "./legal-values.js";
import { NAME_FIELDS, fullNameTh } from "./person-name.js";
import { BDI_ORGANIZATION_ID } from "./system.js";

type Db = PrismaClient | Prisma.TransactionClient;

const OWNER = AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST;
const SUBJECT = SubjectType.ORGANIZATION_REGISTRATION_REQUEST;

/** รหัสเอกสารที่เป็นตัวข้อตกลงหลัก — ผนวก A1–A3 ไม่มีช่องให้เติมและไม่มีช่องลงนาม */
export const AGREEMENT_CODE = "A0";

/**
 * ข้อมูลคำขอในรูปที่ toApiShape() คืนมา
 *
 * เอาทุกช่องที่ตัวแปรของ template ใช้ได้ (ดู TEMPLATE_VARIABLES) ไม่ใช่เฉพาะที่ A0 ใช้ —
 * เอกสารฉบับใหม่หยิบช่องอื่นไปใช้ได้ทันทีโดยไม่ต้องแก้ไฟล์นี้
 */
export type AgreementRequest = Omit<
  AgreementInput,
  | "agreementDate"
  | "approverSignedName"
  | "approverSignedAt"
  | "bdiSignedName"
  | "bdiSignedFirstName"
  | "bdiSignedLastName"
  | "bdiSignedAt"
  | "officeName"
  | "officeEmail"
  | "officePhone"
  | "officePhoneExtension"
  | "printedByName"
  | "printedAt"
  | "documentVersionNumber"
  | "documentEffectiveAt"
> & { id: string };

/**
 * ลายมือชื่อที่มีอยู่แล้วของคำขอนี้ — ชื่อและเวลาตามที่บันทึกไว้ตอนลงนาม
 * `signature_confirmation` มีได้ฝ่ายละหนึ่งแถวต่อคำขอ (หนึ่งแถวต่อ review_task)
 */
async function signaturesOf(db: Db, subject: { subjectType: SubjectType; subjectId: string }) {
  const signed = await db.signatureConfirmation.findMany({
    where: { subjectType: subject.subjectType, subjectId: subject.subjectId },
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
   *
   * เฉพาะคำขอลงทะเบียนหน่วยงาน งานลงนามเอกสารเวอร์ชันใหม่ (`ORGANIZATION_LEGAL_APPROVAL`) มีกฎของตัวเองใน
   * lib/legal-reacceptance.ts ว่างานที่ถูกยกเลิกนับหรือไม่นับ และประวัติของมันยังต้องเปิดดูฉบับที่ลงนามไว้ได้
   */
  const lastVoid = subject.subjectType === SUBJECT ? await lastVoidSequence(db, subject) : null;
  const rows = signed.filter((r) => lastVoid === null || r.reviewTask.sequenceNumber > lastVoid);

  const pick = (type: ConfirmationType) => {
    const row = rows.filter((r) => r.confirmationType === type).at(-1);
    if (!row) return { name: null, firstName: null, lastName: null, at: null };
    const payload = row.confirmationPayloadJson as {
      signedName?: string;
      signedFirstName?: string;
      signedLastName?: string;
    } | null;
    // ชื่อที่ snapshot ไว้ใน payload มาก่อน displayName ปัจจุบันของบัญชี
    const name = payload?.signedName ?? fullNameTh(row.userAccount);
    /**
     * แถวที่ลงนามก่อนจะเริ่มเก็บชื่อ-นามสกุลแยกกัน มีแต่ชื่อเต็ม — แยกจากช่องว่าง
     * แบบดีที่สุดที่ทำได้ (ชื่อเต็มคือ "คำนำหน้า ชื่อ นามสกุล") ไม่ใช่ไปอ่านจากบัญชีสด
     * เพราะเอกสารที่ลงนามแล้วต้องไม่เปลี่ยนตามเมื่อผู้ใช้แก้โปรไฟล์
     */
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

/** เวอร์ชันที่เผยแพร่อยู่ของ A0 — เอกสารที่จะถูกเติมค่าในรอบนี้ */
export async function agreementVersion(db: Db) {
  const documents = await publishedDocuments(db, LEGAL_SCOPES.ORGANIZATION_REGISTRATION);
  const agreement = documents.find((d) => d.code === AGREEMENT_CODE);
  if (!agreement) {
    throw new DocumentRenderError(
      "agreement_not_published",
      `ยังไม่มีเอกสาร ${AGREEMENT_CODE} ที่เผยแพร่ในระบบ กรุณาแจ้งผู้ดูแลระบบให้อัปโหลดเอกสารต้นแบบ`,
      503,
    );
  }
  return agreement;
}

/** เอกสารหนึ่งฉบับที่จะ render — ต้องเป็นเวอร์ชันที่เผยแพร่อยู่ */
export interface AgreementDocumentVersion {
  code: string;
  nameTh: string;
  versionId: string;
  versionNumber: number;
  /** เลขที่ผู้ใช้เห็น — ค่าที่ {{document.version}} พิมพ์ */
  displayVersionNumber: string;
  effectiveAt: Date | null;
}

type SignatureSubject = { subjectType: SubjectType; subjectId: string };

/**
 * ค่าของทุกช่องในเอกสาร ณ ตอนนี้ (ยกเว้นบรรทัดพิมพ์และช่องของเวอร์ชัน) — ใช้สองที่:
 * เอกสารที่ยังไม่มีใครลงนาม (render สด) และตอนเก็บค่าตอนลงนาม (`snapshotAgreement()`)
 */
async function liveValues(db: Db, request: AgreementRequest, subject: SignatureSubject): Promise<TemplateValues> {
  const signatures = await signaturesOf(db, subject);
  // ข้อมูลสำนักงานมาจากแถว organization ของ BDI เอง ไม่ได้ hardcode ทั้งชุด —
  // ที่ยัง hardcode คือช่องที่ตารางไม่มี (ที่อยู่ ชื่อผู้อำนวยการ) ดู OFFICE_DEFAULTS
  const office = await db.organization.findUnique({
    where: { id: BDI_ORGANIZATION_ID },
    select: { nameTh: true, email: true, phone: true, phoneExtension: true },
  });
  const now = new Date();
  const values = agreementValues({
    ...request,
    // วันทำข้อตกลงคือวันที่หน่วยงานนำส่งคำขอ ไม่ใช่วันที่ render — ไม่อย่างนั้นเอกสาร
    // ฉบับที่ผู้อนุมัติเห็นจะลงวันที่คนละวันกับฉบับที่หน่วยงานกดนำส่ง
    agreementDate: request.submittedAt ?? now,
    approverSignedName: signatures.approver.name,
    approverSignedAt: signatures.approver.at,
    bdiSignedName: signatures.bdi.name,
    bdiSignedFirstName: signatures.bdi.firstName,
    bdiSignedLastName: signatures.bdi.lastName,
    bdiSignedAt: signatures.bdi.at,
    officeName: office?.nameTh ?? null,
    officeEmail: office?.email ?? null,
    officePhone: office?.phone ?? null,
    officePhoneExtension: office?.phoneExtension ?? null,
    printedByName: null,
    printedAt: now,
    documentVersionNumber: null,
    documentEffectiveAt: null,
  });
  return snapshotOf(values);
}

/**
 * เก็บค่าของเอกสารที่เพิ่งลงนาม (`legal.document_snapshot`) — เรียกใน transaction เดียวกับที่เขียนแถวลงนาม หลังเขียนแถวนั้น
 *
 * - ด่านผู้มีอำนาจของหน่วยงาน: ค่าทั้งฉบับจาก `request` ณ ตอนนี้ (สิ่งที่ผู้ลงนามเห็นในกล่องลงนาม) + ลายมือชื่อของเขา
 * - ด่าน BDI: ค่าที่หน่วยงานลงนามไว้ + ลายมือชื่อ BDI · ถ้าหน่วยงานลงนามก่อนมีตารางนี้ (ไม่มีแถว) ใช้ค่าจาก `request` ณ ตอนนี้
 */
export async function snapshotAgreement(
  db: Db,
  params: {
    subject: SignatureSubject;
    reviewTaskId: string;
    versionIds: string[];
    request: AgreementRequest | null;
    actorId: string;
  },
): Promise<void> {
  const task = await db.reviewTask.findUniqueOrThrow({ where: { id: params.reviewTaskId }, select: { taskType: true } });
  let live: TemplateValues | null | undefined;
  const liveOnce = async () => {
    if (live === undefined) live = params.request ? await liveValues(db, params.request, params.subject) : null;
    return live;
  };
  await saveSnapshots(db, {
    subject: params.subject,
    reviewTaskId: params.reviewTaskId,
    versionIds: params.versionIds,
    actorId: params.actorId,
    valuesFor: async (versionId) => {
      if (task.taskType === ReviewTaskType.BDI_FINAL_APPROVAL) {
        const signed = await snapshotValuesFor(db, params.subject, versionId);
        if (signed) {
          const bdi = (await signaturesOf(db, params.subject)).bdi;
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
      return liveOnce();
    },
  });
}

/**
 * เติมข้อมูลของคำขอลงในเอกสารแล้วคืนเป็น PDF — **ไม่เก็บเป็นไฟล์ของคำขอ**
 *
 * แยกออกมาจาก `renderLegalDocument()` เพราะมีผู้เรียกสองแบบที่ต้องการคนละอย่าง:
 * ตอนนำส่ง/ลงนามต้องได้ไฟล์ที่เก็บไว้เป็นหลักฐาน ส่วนตอน**เปิดอ่าน**ต้องได้แค่ PDF
 * ที่ประทับชื่อคนที่กำลังเปิดกับเวลาที่เปิด แล้วทิ้งไป (การ์ด "Document Print Date")
 *
 * **เวอร์ชันที่ลงนามแล้วใช้ค่าที่เก็บไว้ตอนลงนาม** (`legal.document_snapshot`, lib/document-snapshot.ts) — สดอยู่แค่บรรทัดพิมพ์
 * และช่องของเวอร์ชัน (ซึ่งมาจากแถวเวอร์ชันที่ไม่เปลี่ยน) ยังไม่มีใครลงนามจึง render สดจาก `request`
 */
export async function agreementPdf(
  db: Db,
  params: {
    request: AgreementRequest;
    document: AgreementDocumentVersion;
    /** ชื่อที่จะไปอยู่บรรทัด "พิมพ์จากระบบโดย" */
    printedByName: string | null;
    /** เวลาที่พิมพ์ — ค่าปริยายคือตอนนี้ */
    printedAt?: Date;
    /**
     * ลายมือชื่อของใคร — ค่าปริยายคือคำขอลงทะเบียนนี้ การลงนามเอกสารกฎหมายเวอร์ชันใหม่ส่งงานลงนามของตัวเอง
     * (subject ORGANIZATION_LEGAL_APPROVAL) เอกสารจึงพิมพ์ชื่อผู้ที่ลงนามเวอร์ชันนั้น ไม่ใช่ผู้ลงนามตอนลงทะเบียน
     */
    signatureSubject?: SignatureSubject;
  },
): Promise<Buffer> {
  const docx = await templateDocx(db, params.document.versionId);
  const subject = params.signatureSubject ?? { subjectType: SUBJECT, subjectId: params.request.id };
  const base =
    (await snapshotValuesFor(db, subject, params.document.versionId)) ?? (await liveValues(db, params.request, subject));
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

/**
 * เติมข้อมูลของคำขอลงในเอกสารฉบับหนึ่ง แล้วเก็บเป็นไฟล์ของคำขอ
 *
 * คืน attachment ในรูปที่ส่งออก API ได้เลย พร้อม id ของเวอร์ชันที่ใช้ render
 */
export async function renderLegalDocument(
  db: Db,
  params: {
    request: AgreementRequest;
    document: AgreementDocumentVersion;
    /** ชื่อคนที่ทำให้เอกสารฉบับนี้ถูกสร้าง — ไปอยู่บรรทัด "พิมพ์จากระบบโดย" */
    printedByName: string | null;
    actorId: string;
  },
) {
  const pdf = await agreementPdf(db, params);

  /**
   * A0 ที่ถูกสร้างก่อนมีคอลัมน์ legal_document_version_id เก็บไว้ที่ slot เดียวกันแต่
   * เวอร์ชันเป็น NULL ซึ่ง Postgres นับว่าเป็นอีก slot — ถ้าไม่ปลดออกจะมีสองฉบับ ACTIVE
   * พร้อมกัน และหน้าจอจะหยิบฉบับไหนก็ได้
   */
  if (params.document.code === AGREEMENT_CODE) {
    await db.attachment.updateMany({
      where: {
        ownerType: OWNER,
        ownerId: params.request.id,
        attachmentType: AttachmentType.GENERATED_FORM,
        legalDocumentVersionId: null,
        status: AttachmentStatus.ACTIVE,
      },
      data: { status: AttachmentStatus.REPLACED },
    });
  }

  const attachment = await storeAttachment(db, {
    ownerType: OWNER,
    ownerId: params.request.id,
    attachmentType: AttachmentType.GENERATED_FORM,
    legalDocumentVersionId: params.document.versionId,
    file: {
      buffer: pdf,
      originalname: `${params.document.code} ${params.document.nameTh}-${params.request.name ?? "หน่วยงาน"}.pdf`,
      mimetype: "application/pdf",
      size: pdf.length,
    },
    uploadedBy: params.actorId,
  });

  return { attachment: publicAttachment(attachment), versionId: params.document.versionId };
}

/**
 * render ทุกฉบับที่มี placeholder ของคำขอหนึ่งใบ
 *
 * ใช้หลังลงนามทุกครั้ง: ลายมือชื่อที่เพิ่มเข้ามาต้องไปปรากฏในทุกฉบับที่มีช่องลงนาม
 * ไม่ใช่แค่ A0 — เอกสารฉบับอื่นอาจมี {{org_approver.signature}} อยู่ด้วย
 */
export async function renderPlaceholderDocuments(
  db: Db,
  params: { request: AgreementRequest; printedByName: string | null; actorId: string },
): Promise<RenderedDocument[]> {
  const documents = await documentsForRequest(db, LEGAL_SCOPES.ORGANIZATION_REGISTRATION, {
    subjectType: SUBJECT,
    subjectId: params.request.id,
  });
  const rendered: RenderedDocument[] = [];
  for (const doc of documents) {
    if (!doc.hasPlaceholders) continue;
    const { attachment } = await renderLegalDocument(db, {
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
