/**
 * Journey C — ขอลงทะเบียนชุดข้อมูล
 *
 * โครงตามดีไซน์ใน Excel (ภาพใน sheet `dataset_registration_request`):
 *
 *   dataset_registration_request  1:1  dataset_registration_metadata
 *              │ หลังอนุมัติ
 *              ▼
 *          dataset            1:1  dataset_metadata
 *
 * ลำดับด่านใน review.review_task:
 *   BDI_OFFICER_REVIEW → ORGANIZATION_APPROVAL → BDI_FINAL_APPROVAL
 *
 * เท่ากับเส้นทางหน่วยงานทุกด่าน หลังการยกเลิกสองอย่างเมื่อ 2026-08-30:
 * ด่าน "ตรวจซ้ำ" ของผู้ประสานงานของ BDI หลังการลงนาม (ลงนามแล้วส่งให้ผู้อนุมัติ BDI ทันที) และ
 * **ด่านของผู้เชี่ยวชาญด้านข้อมูล** ซึ่งกลายเป็นการ "ขอความเห็น" ที่ไม่ย้ายด่าน — ชื่อ
 * ผู้เชี่ยวชาญอยู่ในคอลัมน์ `assigned_specialist_id` ของคำขอ ไม่ใช่ใน review_task และ
 * ผู้ประสานงานของ BDI เป็นผู้ตัดสิน "ผ่าน/ส่งกลับ" อยู่คนเดียวตลอดด่านนั้น (ดู POST /:id/assign)
 */
import { Router } from "../lib/async-route.js";
import multer from "multer";
import { z } from "zod";
import {
  AttachmentOwnerType,
  AttachmentStatus,
  AttachmentType,
  CommentVisibility,
  DatasetStatus,
  IntegrationType,
  OrganizationStatus,
  Prisma,
  RequestStatus,
  ReviewResult,
  ReviewTaskStatus,
  ReviewTaskType,
  ConfirmationType,
  AcceptanceMethod,
  SubjectType,
  UserAccountStatus,
} from "@prisma/client";

import { prisma } from "../db.js";
import {
  activeAttachment,
  activeAttachments,
  activeRenderedDocument,
  publicAttachment,
  storeAttachment,
  sendRenderedPdf,
  softDeleteAttachment,
  streamAttachment,
  uploadedFile,
} from "../lib/attachment.js";
import { AuditAction, AuditSubject, blankAsNull, diffFields, logAudit, sanitizeDiff } from "../lib/audit.js";
import { clientIp, correlationId } from "../lib/context.js";
import {
  DATASET_ALLOWED_MIME,
  DATASET_MAX_UPLOAD_BYTES,
  EMPTY_METADATA,
  datasetDraftSchema,
  datasetSubmitSchema,
  fromMetadataRow,
  mergeMetadata,
  normaliseMetadata,
  toMetadataColumns,
} from "../lib/dataset.js";
import {
  sendDatasetApproved,
  sendDatasetRejected,
  sendDatasetRevisionRequested,
  sendDatasetSubmitted,
  sendDatasetPendingBdiApproval,
  sendDatasetPendingOrgApprover,
  sendDatasetSignedPendingApproval,
} from "../lib/mail.js";
import {
  NotificationType,
  announceProgress,
  bdiApproverIds,
  bdiOfficerIds,
  notifyUsers,
  organizationMemberIds,
  submitterIfMember,
} from "../lib/notify.js";
import {
  DATASET_FORM_CODE,
  datasetFormVersion,
  datasetPdf,
  renderDatasetDocument,
  renderDatasetDocuments,
  snapshotDatasetDocuments,
} from "../lib/dataset-document.js";
import { DocumentRenderError } from "../lib/document-render.js";
import { captureError } from "../lib/error-capture.js";
import {
  versionBelongsToRequest,
  LEGAL_SCOPES,
  documentsAwaitingRender,
  documentsForRequest,
  pinRequestDocuments,
} from "../lib/legal.js";
import { nextDatasetCode, nextDatasetRequestNumber } from "../lib/request-number.js";
import { buildJourneyProgress, summariseMany } from "../lib/journey-steps.js";
import { endJiraLinks, endReasonForOfficerResult, jiraOnAssign, jiraStatusForRequest } from "../lib/jira.js";
import { REVIEW_TASK_TYPE_LABELS, isBdiStaff, isSpecialistOnly, seesAllRequests } from "../lib/roles.js";
import {
  BDI_ORGANIZATION_ID,
  ROLE_CODES,
  SYSTEM_USER_ID,
  type RoleCode,
} from "../lib/system.js";
import { formatZodError, isUuid, parseRequestSnapshot } from "../lib/validation.js";
import {
  advisoryCommentedIds,
  listOrderBy,
  myNodeKeys,
  parseAdvisoryToken,
  parseFilterTokens,
  parsePaging,
  parseSort,
  journeySummary,
  nodeWhere,
} from "../lib/queue.js";
import {
  requestStateVersion,
  assertRequestEditable,
  lockRequestRow,
  mayCloseTask,
  ACTIVE_STATUSES,
  TASK_TAKEN_MESSAGE,
  WorkflowError,
  activeTask,
  cancelActiveTask,
  completeTask,
  deriveRequestStatus,
  openTask,
  recordAdvisoryNote,
  startTask,
  latestTaskTouch,
  roleHolderId,
  stateVersionOf,
  taskHistory,
  taskOpeners,
} from "../lib/workflow.js";
import { requireAuth } from "../middleware/auth.js";
import {
  assertOrganizationOperable,
  frozenOrganizationMessage,
  isOrganizationFrozen,
  organizationFrozenError,
  refuseIfOrganizationFrozen,
} from "../lib/organization-freeze.js";
import { NAME_FIELDS, accountNameTh, fullNameTh } from "../lib/person-name.js";
import { LEGAL_LOCK_MESSAGE, refuseIfLegalLocked } from "../lib/legal-reacceptance.js";

export const datasetRequestRouter = Router();
datasetRequestRouter.use(requireAuth);

/** เหมือน organizationRouter — id ที่ไม่ใช่ UUID คือ 404 ไม่ใช่ 500 */
for (const name of ["id", "attachmentId"]) {
  datasetRequestRouter.param(name, (_req, res, next, value: string) => {
    if (!isUuid(value)) {
      res.status(404).json({ error: "not_found", message: "ไม่พบรายการนี้" });
      return;
    }
    next();
  });
}

const SUBJECT = SubjectType.DATASET_REGISTRATION_REQUEST;
const OWNER = AttachmentOwnerType.DATASET_REGISTRATION_REQUEST;

interface Session {
  sub: string;
  email: string;
  roles: RoleCode[];
  organizationId: string | null;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DATASET_MAX_UPLOAD_BYTES },
});

// ---------------------------------------------------------------- helpers

const requestInclude = {
  metadata: true,
  organization: { select: { id: true, nameTh: true, organizationCode: true, status: true } },
  // ผู้เชี่ยวชาญที่ถูกขอความเห็น — คอลัมน์บนคำขอ ไม่ใช่ด่านใน review_task (ดู POST /:id/assign)
  assignedSpecialist: {
    select: { id: true, email: true, prefixTh: true, firstnameTh: true, lastnameTh: true },
  },
} satisfies Prisma.DatasetRegistrationRequestInclude;

type RequestRow = Prisma.DatasetRegistrationRequestGetPayload<{ include: typeof requestInclude }>;

/**
 * ขอบเขตที่ผู้ใช้แต่ละ role มองเห็น — ตาราง §4.7
 *
 * ผู้เชี่ยวชาญข้อมูลเห็น **เฉพาะคำขอที่ถูกมอบหมายให้ตนเอง** ไม่ใช่ทั้งระบบเหมือน BDI
 * role อื่น เดิม `isBdiStaff` เหมารวมเขาไปด้วย หน้าที่พาดหัวว่า "คำขอที่คุณได้รับมอบหมาย"
 * จึงแสดงคำขอของทุกหน่วยงาน และเปิดดูรายละเอียดใบไหนก็ได้
 *
 * "ถูกมอบหมายให้ตนเอง" อ่านจากคอลัมน์ `assigned_specialist_id` บนคำขอตรง ๆ ตั้งแต่
 * 2026-08-30 — เดิมต้องไล่หา review_task ของด่านผู้เชี่ยวชาญ เพราะการมอบหมายคือการเปิด
 * ด่าน ตอนนี้การมอบหมายไม่ใช่ด่านแล้ว และคำขอเดินหน้าต่อได้โดยที่ชื่อเขายังอยู่
 * เจ้าหน้าที่ที่ถอนการมอบหมายจึงเป็นสิ่งเดียวที่ทำให้คำขอหายไปจากรายการของเขา
 */
async function visibilityFilter(
  session: Session,
): Promise<Prisma.DatasetRegistrationRequestWhereInput> {
  if (isSpecialistOnly(session.roles)) return { assignedSpecialistId: session.sub };
  if (seesAllRequests(session.roles)) return {};
  if (session.organizationId) return { organizationId: session.organizationId };
  return { createdBy: session.sub };
}

/**
 * ผู้เชี่ยวชาญในรูปแบบที่หน้าเว็บใช้ — ก้อนเดียวกันทั้งหน้ารายการและหน้ารายละเอียด
 */
const publicSpecialist = (r: RequestRow) =>
  r.assignedSpecialist
    ? {
        id: r.assignedSpecialist.id,
        email: r.assignedSpecialist.email,
        prefix: r.assignedSpecialist.prefixTh,
        firstName: r.assignedSpecialist.firstnameTh,
        lastName: r.assignedSpecialist.lastnameTh,
      }
    : null;

const datasetLabel = (r: RequestRow) =>
  r.metadata?.title?.trim() || r.proposedTitle?.trim() || `คำขอ ${r.requestNumber}`;

async function personNameOf(userId: string): Promise<string> {
  const user = await prisma.userAccount.findUnique({
    where: { id: userId },
    select: NAME_FIELDS,
  });
  // ไม่ตกกลับไปใช้อีเมล — ชื่อนี้ไปโผล่ในอีเมลแจ้งเตือนและบนหน้าจอของคนอื่น
  return fullNameTh(user) || "ไม่ทราบชื่อ";
}

/**
 * เงื่อนไขก่อนสร้างคำขอ (§4.1) — คืนข้อความอธิบายเมื่อยังไม่ครบ
 * ใช้ทั้งตอนสร้างจริงและตอนให้หน้าเว็บรู้ว่าจะเปิดปุ่มได้หรือยัง
 */
async function prerequisiteError(session: Session): Promise<string | null> {
  if (!session.roles.includes(ROLE_CODES.ORGANIZATION_USER)) {
    return "เฉพาะผู้ใช้จากหน่วยงานเท่านั้นที่ยื่นคำขอลงทะเบียนชุดข้อมูลได้";
  }
  if (!session.organizationId) return "กรุณาสร้างหน่วยงานของคุณให้เรียบร้อยก่อน";

  const org = await prisma.organization.findUnique({
    where: { id: session.organizationId },
    select: { status: true, accessStatus: true },
  });
  if (!org) return "ไม่พบหน่วยงานของคุณ";
  // ถูกระงับหรือยุติ — บอกเหตุผลจริง ไม่ใช่ "ต้องผ่านการอนุมัติก่อน" ซึ่งอ่านเหมือนหน่วยงานไม่เคยได้รับอนุมัติ
  if (isOrganizationFrozen(org.status)) return frozenOrganizationMessage(org.status);
  if (org.status !== OrganizationStatus.ACTIVE) {
    return "หน่วยงานของคุณต้องผ่านการอนุมัติและเปิดใช้งานก่อนจึงจะลงทะเบียนชุดข้อมูลได้";
  }
  // ปุ่มสร้างคำขอและกล่องเหตุผลในหน้ารายการอ่านจากที่นี่ — การล็อกจึงแสดงผลโดยไม่ต้องแก้หน้าจอ
  if (org.accessStatus === "LEGAL_DOCS_UPDATE_REQUIRED") return LEGAL_LOCK_MESSAGE;

  const members = await organizationMemberIds(session.organizationId);
  if (members.users.length === 0) return "หน่วยงานต้องมีผู้ใช้ที่เปิดใช้งานแล้วอย่างน้อยหนึ่งคน";
  if (members.approvers.length === 0) {
    return "หน่วยงานต้องมีผู้มีอำนาจอนุมัติของหน่วยงานที่เปิดใช้งานบัญชีแล้ว จึงจะลงทะเบียนชุดข้อมูลได้";
  }
  return null;
}

function mayEdit(session: Session, request: { organizationId: string; createdBy: string }): boolean {
  if (isBdiStaff(session.roles)) return false;
  // ตัดสินจากหน่วยงานปัจจุบันของผู้ใช้เท่านั้น — เดิมผู้สร้างคำขอแก้และนำส่งได้ตลอดไป แม้ถูกย้ายไปหน่วยงานอื่นแล้ว (bug scan ข้อ 14)
  return session.organizationId !== null && session.organizationId === request.organizationId;
}

async function syncStatus(
  tx: Prisma.TransactionClient,
  request: { id: string; submittedAt: Date | null; cancelledAt: Date | null },
) {
  const status = await deriveRequestStatus(tx, {
    subjectType: SUBJECT,
    subjectId: request.id,
    hasSubmitted: Boolean(request.submittedAt),
    cancelled: Boolean(request.cancelledAt),
  });
  return tx.datasetRegistrationRequest.update({
    where: { id: request.id },
    data: { status, updatedBy: SYSTEM_USER_ID },
  });
}

/**
 * ข้อความ 409 ของทุกเส้นทางที่แก้ไขคำขอได้เฉพาะตอนคำขออยู่ในมือหน่วยงาน
 *
 * ตั้งแต่การปิดคำขอกลายเป็นการยกเลิกทั้งหมด (2026-09-25) ใบที่ **ยังไม่เคยนำส่ง** ก็เป็น
 * `CANCELLED` ได้ และมันยังนอนอยู่ในรายการของหน่วยงานให้กดเข้าไปได้ — ข้อความเดิมที่บอกว่า
 * "อยู่ระหว่างการตรวจสอบ" จึงกลายเป็นคำโกหกสำหรับใบที่ไม่มีใครนอกหน่วยงานเคยเห็น
 */
function editLockedMessage(status: RequestStatus): string {
  switch (status) {
    case RequestStatus.CANCELLED:
      return "คำขอนี้ถูกยกเลิกแล้ว แก้ไขไม่ได้";
    case RequestStatus.APPROVED:
      return "คำขอนี้ได้รับอนุมัติแล้ว แก้ไขไม่ได้";
    case RequestStatus.REJECTED:
      return "คำขอนี้ไม่ได้รับอนุมัติ แก้ไขไม่ได้";
    default:
      return "คำขออยู่ระหว่างการตรวจสอบ แก้ไขไม่ได้";
  }
}

/** รูปข้อมูลที่ frontend และ zod ชุด submit ใช้ */
function toApiShape(request: RequestRow, extra?: Record<string, unknown>) {
  const metadata = fromMetadataRow(request.metadata);

  return {
    id: request.id,
    requestNumber: request.requestNumber,
    status: request.status,
    organizationId: request.organizationId,
    // status — หน้าจอใช้แสดง banner ของหน่วยงานที่ถูกระงับและซ่อนทุกปุ่มที่เปลี่ยนคำขอ
    organization: {
      id: request.organization.id,
      name: request.organization.nameTh,
      status: request.organization.status,
    },
    createdById: request.createdBy,
    createdDatasetId: request.createdDatasetId,
    submittedAt: request.submittedAt,
    approvedAt: request.approvedAt,
    rejectedAt: request.rejectedAt,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
    /**
     * ผู้เชี่ยวชาญที่ถูกขอความเห็น — อยู่ในก้อนกลางเพราะทุกคำตอบต้องมีเหมือนกัน รวมถึง
     * คำตอบของ POST /:id/assign เองที่หน้าเว็บเอาไปวางทับ state ทันทีหลังกดบันทึก
     */
    assignedSpecialist: publicSpecialist(request),
    assignedAt: request.assignedSpecialistAt,
    ...metadata,
    ...extra,
  };
}

// ---------------------------------------------------------------- list

/** ช่องที่การค้นหาไล่ดู */
const searchFilter = (search: string): Prisma.DatasetRegistrationRequestWhereInput => ({
  OR: [
    { requestNumber: { contains: search, mode: "insensitive" } },
    { proposedTitle: { contains: search, mode: "insensitive" } },
    { metadata: { title: { contains: search, mode: "insensitive" } } },
    { metadata: { name: { contains: search, mode: "insensitive" } } },
  ],
});

/**
 * เงื่อนไขพื้นฐานของทั้งหน้ารายการและตัวเลขสรุป — เห็นอะไรได้ + ค้นหาอะไรอยู่
 *
 * ทุกตัวกรองเป็น **หนึ่ง element ของ AND[]** เดิมการค้นหา assign ทับ `where.OR`
 * ซึ่งจะล้าง OR ที่ visibilityFilter() คืนมา — วันนี้ยังไม่ระเบิดเพราะ visibilityFilter
 * ไม่เคยคืน OR แต่ตัวกรองด่านที่เพิ่มเข้ามาเป็น OR อีกก้อน กติกาข้อเดียวนี้จึงเป็น
 * สิ่งที่ทำให้ตัวกรองสองตัวที่ต่างจำกัด `id` (ผู้เชี่ยวชาญที่กดแท็บ "ที่ต้องดำเนินการ")
 * ตัดกันถูกต้อง แทนที่จะเงียบ ๆ ทิ้งไปข้างหนึ่ง
 */
async function baseFilters(
  session: Session,
  q?: string,
): Promise<Prisma.DatasetRegistrationRequestWhereInput[]> {
  const and: Prisma.DatasetRegistrationRequestWhereInput[] = [await visibilityFilter(session)];
  // `?q=a&q=b` มาถึงเป็น array ทั้งที่ชนิดบอกว่า string — เดิม .trim() ของ array โยน error แล้วตอบ 500 (bug scan ข้อ 29)
  if (typeof q === "string" && q.trim()) and.push(searchFilter(q.trim()));
  return and;
}

datasetRequestRouter.get("/", async (req, res) => {
  const session = req.session! as Session;
  const { status, stage, scope, sort, q } = req.query as {
    status?: string;
    stage?: string;
    scope?: string;
    sort?: string;
    q?: string;
  };
  const isBdi = seesAllRequests(session.roles);

  const and = await baseFilters(session, q);

  /**
   * `stage` คือชื่อใหม่ `status` คือชื่อเดิม — รวมเป็นชุดเดียวกันแล้ว OR กัน ไม่ใช่ AND
   * ลิงก์เก่า `?status=SUBMITTED,UNDER_REVIEW` จึงยังทำงาน และคนที่มาจากลิงก์นั้นแล้ว
   * กดเม็ดกรองใหม่ก็ไม่ได้ผลลัพธ์ศูนย์แถวจากเงื่อนไขที่ขัดกันเอง
   */
  const tokens = [...parseFilterTokens(status), ...parseFilterTokens(stage)];
  const stageClause = await nodeWhere(prisma, SUBJECT, [...new Set(tokens)]);
  if (stageClause) and.push(stageClause);

  // แท็บ "ที่ต้องดำเนินการ" — ด่านที่ตำแหน่งของผู้เรียกเป็นคนทำ
  if (scope === "mine") {
    const mine = await nodeWhere(prisma, SUBJECT, myNodeKeys(SUBJECT, session.roles));
    // ไม่มีด่านเป็นของตัวเองเลย (เช่น ผู้ดูแลระบบ) = คิวว่าง ไม่ใช่ "ไม่กรอง"
    and.push(mine ?? { id: { in: [] } });
  }

  /**
   * ตัวกรอง "ความเห็นของผู้เชี่ยวชาญ" — มิติที่สอง AND กับโหนดและแท็บ (ดู lib/queue.ts)
   *
   * ประกอบ where ที่นี่ไม่ใช่ใน queue.ts เพราะ `assigned_specialist_id` เป็นคอลัมน์ของ
   * โมเดลนี้เท่านั้น ส่วนไฟล์นั้นใช้ร่วมกับเส้นทางหน่วยงานซึ่งไม่มีผู้เชี่ยวชาญ
   *
   * ฝั่งหน่วยงานส่ง `?advisory=` มาก็ถูกมองข้าม — ทั้งความเห็นและตัวผู้เชี่ยวชาญเป็นเรื่อง
   * ภายในของ BDI และกติกาเดิมของหน้านี้คือโทเคนที่ใช้ไม่ได้ถูกทิ้งเงียบ ไม่ใช่ตอบ error
   */
  const advisory = isBdi ? parseAdvisoryToken(req.query.advisory) : null;
  if (advisory) {
    // `notIn: []` ใช้ได้ปกติ — "ยังไม่มีใบไหนมีความเห็นเลย" ไม่ใช่กรณีพิเศษ
    const commented = await advisoryCommentedIds(prisma, SUBJECT, { includeInternal: true });
    if (advisory === "with") and.push({ id: { in: commented } });
    if (advisory === "awaiting")
      and.push({ assignedSpecialistId: { not: null }, id: { notIn: commented } });
    if (advisory === "none") and.push({ assignedSpecialistId: null });
  }

  const where: Prisma.DatasetRegistrationRequestWhereInput = { AND: and };
  const paging = parsePaging(req.query);

  const [requests, total] = await prisma.$transaction([
    prisma.datasetRegistrationRequest.findMany({
      where,
      orderBy: listOrderBy(parseSort(sort)),
      skip: paging.skip,
      take: paging.take,
      include: requestInclude,
    }),
    prisma.datasetRegistrationRequest.count({ where }),
  ]);

  /**
   * ประวัติทั้งหมด ไม่ใช่เฉพาะแถวที่ยัง active — คอลัมน์ความคืบหน้าต้องบอกได้ว่าแต่ละขั้น
   * ผ่านไปแล้วหรือยัง ซึ่งอ่านจากแถวที่ค้างอยู่แถวเดียวไม่ได้
   *
   * คิวรีนี้กับอีกสองอันข้างล่างคีย์ด้วย id ของหน้าปัจจุบัน จึงเล็กลงตาม pageSize เอง
   */
  const tasks = await prisma.reviewTask.findMany({
    where: { subjectType: SUBJECT, subjectId: { in: requests.map((r) => r.id) } },
    select: {
      id: true,
      subjectId: true,
      taskType: true,
      sequenceNumber: true,
      roundNumber: true,
      status: true,
      result: true,
      completedAt: true,
      cancellationReason: true,
      assignedUserId: true,
      // ป้าย "มีความเห็นแล้ว" ในแถว — อ่านจากชุดนี้ที่ดึงมาอยู่แล้ว ไม่มีคิวรีเพิ่ม
      resultComment: true,
      commentVisibility: true,
    },
  });

  /**
   * เวลาที่ผู้เชี่ยวชาญบันทึกความเห็นล่าสุดของแต่ละใบ — null เมื่อยังไม่มี
   *
   * ฝั่งหน่วยงานไม่เห็นความเห็นที่เป็น BDI_INTERNAL (ค่าเริ่มต้นของทุกความเห็นวันนี้)
   * กติกาเดียวกับไทม์ไลน์ในหน้ารายละเอียด — ตัดสินที่ server ที่เดียว หน้าเว็บไม่ต้องรู้
   */
  const commentAtBySubject = new Map<string, Date>();
  for (const t of tasks) {
    if (t.taskType !== ReviewTaskType.DATASET_SPECIALIST_REVIEW) continue;
    if (!t.resultComment?.trim()) continue;
    if (!isBdi && t.commentVisibility === CommentVisibility.BDI_INTERNAL) continue;
    const at = t.completedAt ?? null;
    if (!at) continue;
    const seen = commentAtBySubject.get(t.subjectId);
    if (!seen || at > seen) commentAtBySubject.set(t.subjectId, at);
  }
  const activeTasks = tasks.filter(
    (t) => t.status === ReviewTaskStatus.PENDING || t.status === ReviewTaskStatus.IN_PROGRESS,
  );
  const stage_ = new Map(activeTasks.map((t) => [t.subjectId, t]));
  const progressBySubject = summariseMany({ subjectType: SUBJECT, requests, tasks });

  // เอกสารที่ระบบสร้าง — หน้าแรกทำปุ่มดาวน์โหลดในรายการได้โดยไม่ต้องเปิดคำขอทีละใบ
  const forms = await prisma.attachment.findMany({
    where: {
      ownerType: OWNER,
      ownerId: { in: requests.map((r) => r.id) },
      attachmentType: AttachmentType.GENERATED_FORM,
      status: AttachmentStatus.ACTIVE,
    },
    select: { id: true, ownerId: true, originalFileName: true },
  });
  const formByRequest = new Map(forms.map((f) => [f.ownerId, f]));

  res.json({
    requests: requests.map((r) => ({
      ...toApiShape(r),
      // ผู้เชี่ยวชาญที่ BDI ขอความเห็นเป็นเรื่องภายในของ BDI — ฝั่งหน่วยงานไม่ได้รับชื่อและอีเมลของเขา (bug scan ข้อ 57)
      ...(isBdi ? {} : { assignedSpecialist: null, assignedAt: null }),
      currentTaskType: stage_.get(r.id)?.taskType ?? null,
      currentRound: stage_.get(r.id)?.roundNumber ?? null,
      progress: progressBySubject.get(r.id) ?? null,
      specialistCommentAt: commentAtBySubject.get(r.id) ?? null,
      generatedForm: formByRequest.has(r.id)
        ? { id: formByRequest.get(r.id)!.id, filename: formByRequest.get(r.id)!.originalFileName }
        : null,
    })),
    page: {
      page: paging.page,
      pageSize: paging.pageSize,
      total,
      pageCount: Math.max(1, Math.ceil(total / paging.pageSize)),
    },
  });
});

/**
 * ตัวเลขของแถบสรุปและป้ายแท็บ
 *
 * แยก endpoint เพราะขอบเขตของมันคือขอบเขตที่ **ไม่เปลี่ยน** ตอนกดเม็ดกรอง เปลี่ยนหน้า
 * หรือสลับแท็บ — ถ้าคิดรวมมากับรายการ ตัวเลขบนแท็บจะขยับทุกครั้งที่กดอะไรในแท็บนั้น
 *
 * ต้องประกาศไว้ **เหนือ GET /:id** เหมือน /eligibility และ /specialists
 */
datasetRequestRouter.get("/summary", async (req, res) => {
  const session = req.session! as Session;
  const { q } = req.query as { q?: string };
  const where: Prisma.DatasetRegistrationRequestWhereInput = {
    AND: await baseFilters(session, q),
  };

  const counts = await journeySummary({
    db: prisma,
    subjectType: SUBJECT,
    roles: session.roles,
    countAll: () => prisma.datasetRegistrationRequest.count({ where }),
    groupByStatus: () =>
      prisma.datasetRegistrationRequest
        .groupBy({ by: ["status"], where, _count: { _all: true } })
        .then((rows) => rows.map((r) => ({ status: r.status, _count: r._count }))),
    inflightIds: () =>
      prisma.datasetRegistrationRequest
        .findMany({
          where: {
            AND: [where, { status: { in: [RequestStatus.SUBMITTED, RequestStatus.UNDER_REVIEW] } }],
          },
          select: { id: true },
        })
        .then((rows) => rows.map((r) => r.id)),
  });

  res.json(counts);
});

datasetRequestRouter.get("/eligibility", async (req, res) => {
  const reason = await prerequisiteError(req.session! as Session);
  res.json({ eligible: reason === null, reason });
});

/** รายชื่อผู้เชี่ยวชาญให้ BDI Officer เลือก assign (§4.4) */
datasetRequestRouter.get("/specialists", async (req, res) => {
  const session = req.session! as Session;
  if (!session.roles.includes(ROLE_CODES.BDI_OFFICER)) {
    res.status(403).json({ error: "forbidden", message: "เฉพาะผู้ประสานงานของ BDI เท่านั้น" });
    return;
  }
  const assignments = await prisma.userRoleAssignment.findMany({
    where: {
      role: { code: ROLE_CODES.BDI_DATASET_SPECIALIST, isActive: true },
      status: "ACTIVE",
      userAccount: { status: UserAccountStatus.ACTIVE },
    },
    select: {
      userAccount: {
        select: { id: true, email: true, prefixTh: true, firstnameTh: true, lastnameTh: true },
      },
    },
  });
  res.json({
    specialists: assignments.map((a) => ({
      id: a.userAccount.id,
      email: a.userAccount.email,
      prefix: a.userAccount.prefixTh,
      firstName: a.userAccount.firstnameTh,
      lastName: a.userAccount.lastnameTh,
    })),
  });
});

// ---------------------------------------------------------------- create draft

datasetRequestRouter.post("/", async (req, res) => {
  const session = req.session! as Session;
  // หน่วยงานที่ต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่สร้างคำขอไม่ได้ (lib/legal-reacceptance.ts)
  if (session.organizationId && (await refuseIfLegalLocked(res, session.organizationId))) return;
  const reason = await prerequisiteError(session);
  if (reason) {
    res.status(403).json({ error: "not_eligible", message: reason });
    return;
  }

  const parsed = datasetDraftSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  const { columns, extra } = toMetadataColumns(mergeMetadata(EMPTY_METADATA, parsed.data));

  const created = await prisma.$transaction(async (tx) => {
    const request = await tx.datasetRegistrationRequest.create({
      data: {
        requestNumber: await nextDatasetRequestNumber(tx),
        organizationId: session.organizationId!,
        status: RequestStatus.DRAFT,
        proposedTitle: parsed.data.title ?? null,
        createdBy: session.sub,
        updatedBy: session.sub,
        metadata: {
          create: {
            ...columns,
            // ชีทเขียนว่า owner_org fixed เป็นหน่วยงานที่กรอกข้อมูล — คัดลอกมา ไม่ให้ผู้ใช้เลือก
            ownerOrgId: session.organizationId!,
            additionalMetadataJson: extra as Prisma.InputJsonValue,
            createdBy: session.sub,
            updatedBy: session.sub,
          },
        },
      },
      include: requestInclude,
    });
    return request;
  });

  await logAudit({
    action: AuditAction.REQUEST_CREATED,
    subjectType: AuditSubject.DATASET_REGISTRATION_REQUEST,
    subjectId: created.id,
    organizationId: created.organizationId,
    after: { requestNumber: created.requestNumber },
  });

  res.status(201).json({ request: toApiShape(created) });
});

// ---------------------------------------------------------------- detail

/**
 * สถานะย่อของคำขอ สำหรับหน้าจอที่เปิดค้างไว้ถามเป็นระยะว่า "มีอะไรเปลี่ยนไหม"
 *
 * ทุกด่านเปิดให้ทุกคนที่ถือ role นั้นกดได้ เจ้าหน้าที่หลายคนจึงเปิดคำขอใบเดียวกันพร้อมกันได้
 * และคนที่ไม่ได้กดต้องรู้ว่าคำขอเดินไปแล้ว ไม่ใช่รู้ตอนกดปุ่มแล้วเจอ error
 *
 * **แยก endpoint เพราะ `GET /:id` แพงเกินกว่าจะ poll** — ตัวนั้นดึงไทม์ไลน์ทั้งเส้น ไฟล์แนบ
 * ความคืบหน้า และ (ฝั่งหน่วยงาน) ชื่อจังหวัด/อำเภอ/ตำบล รวมสิบกว่า SELECT ต่อครั้ง
 * ตัวนี้ตอบเฉพาะสิ่งที่ใช้ตัดสินว่าเปลี่ยนหรือยัง แล้วให้หน้าจอไปโหลดตัวเต็มเองเมื่อเปลี่ยนจริง
 *
 * `updatedAt` เอาค่ามากสุดของแถวคำขอกับ review_task ของมัน — `syncStatus()` เขียนแถวคำขอ
 * ทุกครั้งที่มี transition ก็จริง แต่ความเห็นของผู้เชี่ยวชาญ (`recordAdvisoryNote()`)
 * เขียนแค่ review_task ถ้าดูแค่แถวคำขอ ไทม์ไลน์จะขยับโดยที่ไม่มีใครรู้
 */
datasetRequestRouter.get("/:id/state", async (req, res) => {
  const session = req.session! as Session;
  // AND ไม่ใช่ spread — เหตุผลเดียวกับใน GET /:id ตัวกรองของผู้เชี่ยวชาญมี `id` ของตัวเอง
  const request = await prisma.datasetRegistrationRequest.findFirst({
    where: { AND: [{ id: req.params.id }, await visibilityFilter(session)] },
    select: { id: true, status: true, updatedAt: true, organization: { select: { status: true } } },
  });
  if (!request) {
    res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
    return;
  }

  const [active, tasks] = await Promise.all([
    prisma.reviewTask.findFirst({
      where: { subjectType: SUBJECT, subjectId: request.id, status: { in: ACTIVE_STATUSES } },
      select: { id: true, taskType: true, roundNumber: true },
    }),
    prisma.reviewTask.aggregate({
      where: { subjectType: SUBJECT, subjectId: request.id },
      _max: { updatedAt: true },
    }),
  ]);

  res.json({
    state: {
      status: request.status,
      currentTaskType: active?.taskType ?? null,
      stateVersion: stateVersionOf(request.updatedAt, tasks._max.updatedAt, request.organization.status),
      // ให้หน้าจอบอกได้ว่าที่เปลี่ยนคือหน่วยงานถูกระงับ ไม่ใช่มีใครกดอะไร (`describeState()`)
      organizationStatus: request.organization.status,
    },
  });
});

datasetRequestRouter.get("/:id", async (req, res) => {
  const session = req.session! as Session;
  const request = await prisma.datasetRegistrationRequest.findFirst({
    // AND ไม่ใช่ spread — ตัวกรองของผู้เชี่ยวชาญเป็น `id: { in: [...] }` ซึ่งถ้ากระจายเข้าไป
    // จะไปทับ `id` ของ path param แล้วคืนคำขอใบอื่นที่เขามีสิทธิ์เห็นแทนใบที่ขอมา
    where: { AND: [{ id: req.params.id }, await visibilityFilter(session)] },
    include: requestInclude,
  });
  if (!request) {
    res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
    return;
  }

  const [attachments, tasks, active, creator] = await Promise.all([
    activeAttachments(prisma, OWNER, request.id),
    taskHistory(prisma, SUBJECT, request.id),
    activeTask(prisma, SUBJECT, request.id),
    // created_by เป็นคอลัมน์ uuid เปล่า ไม่ใช่ relation จึงต้องอ่านเอง
    prisma.userAccount.findUnique({
      where: { id: request.createdBy },
      select: { id: true, email: true, prefixTh: true, firstnameTh: true, lastnameTh: true },
    }),
  ]);

  // ชื่อผู้ที่เปิดแต่ละด่าน — ของ BDI_OFFICER_REVIEW คือผู้ที่กดนำส่งคำขอในรอบนั้น
  const openers = await taskOpeners(prisma, tasks);

  const isOrgSide = !seesAllRequests(session.roles);
  // การ์ด Jira ของผู้เชี่ยวชาญ — ฝั่ง BDI เท่านั้น เหมือนความเห็นของผู้เชี่ยวชาญที่หน่วยงานไม่เห็น
  const jira = isOrgSide ? null : await jiraStatusForRequest(prisma, request.id);

  /**
   * เหตุผลที่ผู้ตรวจส่งกลับ — หน้าฟอร์มมีกล่องแดง "สิ่งที่ต้องแก้ไขตามที่ผู้ตรวจสอบระบุ"
   * รออ่านช่องนี้อยู่ แต่ไม่มี route ไหนเคยส่งมันออกไป กล่องนั้นจึงไม่เคยขึ้นเลย
   * ผู้ใช้ที่ถูกส่งกลับมาแก้จึงไม่เห็นว่าให้แก้อะไร ต้องไปอ่านเอาเองจากไทม์ไลน์
   * ความเห็นที่ตั้งเป็น BDI_INTERNAL ยังถูกซ่อนจากฝั่งหน่วยงานเหมือนในไทม์ไลน์
   */
  const lastReturned = [...tasks].reverse().find((t) => t.result === ReviewResult.RETURNED);
  const revisionNote =
    request.status === RequestStatus.RETURNED &&
    lastReturned &&
    !(isOrgSide && lastReturned.commentVisibility === CommentVisibility.BDI_INTERNAL)
      ? lastReturned.resultComment
      : null;

  /**
   * ใครเป็นคนอนุมัติ/ไม่อนุมัติ และไม่อนุมัติเพราะอะไร
   *
   * การ์ดสีเขียวและสีแดงบนหัวหน้ารายละเอียดอ่านสามช่องนี้ แต่ไม่มีใครส่งมาให้
   * ("โดย —" และกล่องเหตุผลที่ว่างเปล่า) — ทั้งสามค่าอยู่ในไทม์ไลน์ที่โหลดมาแล้ว
   */
  const decided = [...tasks]
    .reverse()
    .find((t) => t.result === ReviewResult.APPROVED || t.result === ReviewResult.REJECTED);
  const approvedByName =
    decided?.result === ReviewResult.APPROVED ? (fullNameTh(decided.completedByUser) || null) : null;
  const rejectedByName =
    decided?.result === ReviewResult.REJECTED ? (fullNameTh(decided.completedByUser) || null) : null;
  const rejectionReason =
    decided?.result === ReviewResult.REJECTED ? (decided.resultComment ?? null) : null;

  res.json({
    request: toApiShape(request, {
      ...(isOrgSide ? { assignedSpecialist: null, assignedAt: null } : {}),
      revisionNote,
      approvedByName,
      rejectedByName,
      rejectionReason,
      // หัวข้อหน้ารายละเอียดเขียนว่า "ยื่นโดย <ชื่อ>" — ตกหล่นไปตอนย้ายสคีมา
      createdBy: creator
        ? {
            id: creator.id,
            email: creator.email,
            prefix: creator.prefixTh,
            firstName: creator.firstnameTh,
            lastName: creator.lastnameTh,
          }
        : null,
      currentTaskType: active?.taskType ?? null,
      currentRound: active?.roundNumber ?? null,
      jira,
      // ค่าเดียวกับที่ GET /:id/state คืน — หน้าจอเทียบสองค่านี้เพื่อรู้ว่าที่ถืออยู่เก่าหรือยัง
      stateVersion: stateVersionOf(request.updatedAt, latestTaskTouch(tasks), request.organization.status),
      // เส้นทางทั้งเส้น ไม่ใช่แค่ด่านที่ค้างอยู่ — ดู lib/journey-steps.ts
      progress: buildJourneyProgress({
        subjectType: SUBJECT,
        status: request.status,
        tasks,
        active,
        submittedAt: request.submittedAt,
      }),
      attachments: attachments.map(publicAttachment),
      // timeline มาจาก review_task แทน dataset_request_events เดิม
      // ความเห็นที่ตั้งไว้เป็น BDI_INTERNAL ถูกซ่อนจากฝั่งหน่วยงาน
      events: tasks.map((t) => ({
        id: t.id,
        taskType: t.taskType,
        sequenceNumber: t.sequenceNumber,
        roundNumber: t.roundNumber,
        status: t.status,
        result: t.result,
        note:
          isOrgSide && t.commentVisibility === CommentVisibility.BDI_INTERNAL
            ? null
            : t.resultComment,
        /**
         * ชื่อ**คนที่กด** ไม่ใช่ชื่อคนที่ถูกมอบหมาย — เหตุผลเดียวกับใน organizations.ts
         */
        actor: t.completedByUser
          ? {
              id: t.completedByUser.id,
              name: fullNameTh(t.completedByUser),
              email: t.completedByUser.email,
            }
          : null,
        /**
         * ผู้ที่ทำให้ด่านนี้ถูกเปิด ไม่ใช่ผู้ที่ปิดมัน — เหตุผลเดียวกับใน organizations.ts
         */
        openedBy: openers.get(t.id) ?? null,
        assignedAt: t.assignedAt,
        startedAt: t.startedAt,
        completedAt: t.completedAt,
        createdAt: t.assignedAt,
      })),
    }),
  });
});

// ---------------------------------------------------------------- save draft

datasetRequestRouter.patch("/:id", async (req, res) => {
  const session = req.session! as Session;
  const request = await prisma.datasetRegistrationRequest.findUnique({
    where: { id: req.params.id },
    include: requestInclude,
  });
  if (!request || !mayEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  if (await refuseIfLegalLocked(res, request.organizationId)) return;
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({ error: "locked", message: editLockedMessage(request.status) });
    return;
  }

  const parsed = datasetDraftSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  // รวมกับค่าที่บันทึกไว้เดิมก่อนเสมอ กฎในชีท conditions ตัดสินจากคำตอบทั้งใบ
  // ไม่ใช่เฉพาะช่องที่เพิ่งแก้ (เปลี่ยนหมวดหมู่ข้อมูลอย่างเดียวก็เปลี่ยนค่าอีกหกช่องได้)
  const previous = fromMetadataRow(request.metadata);
  const values = mergeMetadata(previous, parsed.data);
  const { columns, extra } = toMetadataColumns(values, request.metadata?.additionalMetadataJson);
  const updated = await prisma.$transaction(async (tx) => {
    await assertRequestEditable(tx, SUBJECT, request.id);
    await tx.datasetRegistrationMetadata.upsert({
      where: { datasetRegistrationRequestId: request.id },
      update: { ...columns, additionalMetadataJson: extra as Prisma.InputJsonValue, updatedBy: session.sub },
      create: {
        datasetRegistrationRequestId: request.id,
        ...columns,
        ownerOrgId: request.organizationId,
        additionalMetadataJson: extra as Prisma.InputJsonValue,
        createdBy: session.sub,
        updatedBy: session.sub,
      },
    });
    return tx.datasetRegistrationRequest.update({
      where: { id: request.id },
      data: {
        proposedTitle: values.title ?? request.proposedTitle,
        updatedBy: session.sub,
      },
      include: requestInclude,
    });
  });

  /**
   * เทียบค่าทั้งใบก่อนบันทึกกับค่าที่เขียนลงจริงหลัง `mergeMetadata()` — ไม่ใช่กับ body
   *
   * ฟอร์มนี้ส่งครบทุกช่องทุกครั้ง (ช่องว่างเป็น null) body จึงบอกไม่ได้ว่าผู้กรอกแตะอะไร
   * และค่าที่กฎในชีท conditions ล้างหรือบังคับให้เองก็ถูกเขียนลงตารางเหมือนกัน จึงต้องอยู่ใน
   * diff ด้วย `proposedTitle` ไม่ได้เทียบแยก เพราะมันตามช่อง `title` เสมอ (การล้างชื่อไม่แตะมัน)
   */
  const changed = sanitizeDiff(
    diffFields(
      blankAsNull(previous) as unknown as Record<string, unknown>,
      blankAsNull(values) as unknown as Record<string, unknown>,
    ),
  );
  if (changed) {
    await logAudit({
      action: AuditAction.REQUEST_DRAFT_SAVED,
      subjectType: AuditSubject.DATASET_REGISTRATION_REQUEST,
      subjectId: request.id,
      organizationId: request.organizationId,
      before: changed.before,
      after: changed.after,
      metadata: {
        saved_via: "WEB_FORM",
        request_number: request.requestNumber,
        status: request.status,
        fields_changed: Object.keys(changed.after),
      },
    });
  }

  res.json({ request: toApiShape(updated) });
});

// ------------------------------------------------------------- ยกเลิกคำขอ

/**
 * ยกเลิกคำขอของตัวเอง — ฝั่งหน่วยงาน **ไม่มีเส้นทางลบแถวทิ้งอีกต่อไป**
 *
 * `POST /` สร้างแถวใหม่ทุกครั้งที่กด ไม่เคยใช้ร่างเดิมซ้ำ มือลั่นกดสองทีจึงได้ร่างเปล่า
 * สองใบ ปุ่มนี้เกิดมาเพื่อเก็บกวาดใบที่เกินมา และเคย **ลบทิ้งจริง** เมื่อคำขอยังไม่เคย
 * นำส่ง (2026-09-16) ต่อมาแยกเป็นสองทางตาม `submitted_at` (2026-09-23) และตั้งแต่
 * 2026-09-25 เหลือทางเดียวคือ **ยกเลิกเสมอ** ไม่ว่าจะกดตั้งแต่ร่างแรกที่ยังไม่เคยนำส่ง
 * หรือกดตอนที่ถูกส่งกลับมาแก้ — แถวไม่หายออกจากระบบอีกแล้ว
 *
 * สิ่งที่แลกไปคือร่างเปล่าที่กดพลาดจะค้างอยู่ในรายการในสถานะ "ยกเลิกแล้ว" ตลอดไป ซึ่ง
 * ตรงข้ามกับเหตุผลที่ปุ่มนี้เกิดมา การ์ด 2026-09-25 ยอมรับข้อแลกเปลี่ยนนี้แล้ว และทางออก
 * ของความรกย้ายไปอยู่ที่ `DELETE /api/admin/registrations/datasets/:id` ซึ่งเป็นเส้นทาง
 * เดียวที่ลบแถวออกจากระบบได้จริง — อยู่ในมือผู้ดูแลระบบ ไม่ใช่ในมือผู้ใช้
 *
 * ยกเลิกได้เฉพาะตอนที่คำขออยู่ในมือหน่วยงาน คือ `DRAFT` หรือ `RETURNED` (ตัดสิน
 * 2026-09-23 ยืนยันอีกครั้ง 2026-09-25) — `SUBMITTED` / `UNDER_REVIEW` คือใบที่ค้างอยู่ที่
 * ด่านของ BDI มีคนกำลังอ่านมันอยู่ การดึงกลับระหว่างนั้นคือการปิดด่านของคนอื่นใต้มือเขา
 * ส่วนสถานะปลายทางไม่มีอะไรให้ยกเลิกแล้ว ถ้าจำเป็นต้องปิดใบที่ค้างอยู่ที่ BDI จริง ๆ
 * มี `POST /api/admin/registrations/datasets/:id/cancel` ให้ผู้ดูแลระบบสั่งข้ามด่าน
 *
 * **เฉพาะผู้ประสานงานของหน่วยงาน** (`ORGANIZATION_USER`) ผู้มีอำนาจอนุมัติของหน่วยงานอยู่ใน
 * หน่วยงานเดียวกันจึงผ่าน `mayEdit` เหมือนกัน (ยังแก้ไขและนำส่งร่างได้) แต่การปิดคำขอทิ้ง
 * เป็นงานของฝ่ายที่กรอกคำขอ ไม่ใช่ของฝ่ายที่ลงนาม ด่าน role จึงอยู่ในเส้นทางนี้เส้นทางเดียว
 * ไม่ใช่ใน `mayEdit` ซึ่งอีกห้าเส้นทางในไฟล์นี้ใช้ร่วมกันอยู่
 */

/**
 * เหตุผลที่เขียนลง `cancellation_reason` และลงด่านที่ปิด เมื่อหน่วยงานถอนคำขอของตัวเอง
 *
 * เป็นข้อความคงที่ ไม่ได้ให้ผู้ใช้พิมพ์ — feedback ที่สั่งงานนี้ขอแค่ให้ใบที่ปิดไปโผล่ใน
 * ตัวกรอง "ยกเลิกแล้ว" ไม่ได้ขอช่องกรอกเหตุผล ส่วนเส้นทางของผู้ดูแลระบบบังคับให้พิมพ์
 * เหตุผลสิบตัวอักษร เพราะ admin token ไม่ใช่ตัวบุคคล ที่นี่ `cancelled_by` เป็น uuid ของ
 * คนที่กดจริง ประวัติจึงตอบได้อยู่แล้วว่าใครถอน
 */
const CANCELLED_BY_ORGANIZATION_REASON = "หน่วยงานยกเลิกคำขอเอง";

/** ข้อความปฏิเสธที่ตรงกับสถานะจริง — ของเดิมตอบ "BDI กำลังตรวจ" กับทุกสถานะที่ปิดไม่ได้ */
function cancelRefusal(status: RequestStatus): string {
  if (status === RequestStatus.CANCELLED) return "คำขอนี้ถูกยกเลิกไปแล้ว";
  if (status === RequestStatus.APPROVED)
    return "คำขอนี้ได้รับอนุมัติแล้ว ยกเลิกไม่ได้ — กรุณาติดต่อผู้ประสานงานของ BDI";
  if (status === RequestStatus.REJECTED) return "คำขอนี้สิ้นสุดแล้ว ไม่ต้องยกเลิกอีก";
  return "คำขอนี้อยู่ระหว่างการตรวจสอบของ BDI ยกเลิกไม่ได้ — กรุณาติดต่อผู้ประสานงานของ BDI";
}

datasetRequestRouter.delete("/:id", async (req, res, next) => {
  const session = req.session! as Session;
  const request = await prisma.datasetRegistrationRequest.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      organizationId: true,
      createdBy: true,
      status: true,
      submittedAt: true,
      requestNumber: true,
    },
  });
  // 404 ไม่ใช่ 403 เหมือนทุกเส้นทางฝั่งหน่วยงานในไฟล์นี้ — ไม่บอกคนนอกว่าคำขอนี้มีอยู่
  if (!request || !mayEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  // หน่วยงานต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ — งานชุดข้อมูลทุกอย่างของหน่วยงานหยุด รวมทั้งการยกเลิกคำขอเอง
  if (await refuseIfLegalLocked(res, request.organizationId)) return;
  // 403 ไม่ใช่ 404 ตรงนี้ และไม่ขัดกับบรรทัดบน: คนนอกหน่วยงานถูกตัดไปตั้งแต่ด่านแรกแล้ว
  // คนที่มาถึงบรรทัดนี้เห็นคำขอใบนี้อยู่ในรายการของตัวเอง การบอกว่า "ไม่พบ" จึงเป็นคำโกหก
  // ไม่ใช่การปกปิด — และไม่บอกด้วยว่าต้องเป็นใครถึงจะยกเลิกได้
  if (!session.roles.includes(ROLE_CODES.ORGANIZATION_USER)) {
    res.status(403).json({
      error: "forbidden",
      message: "เฉพาะผู้ประสานงานของหน่วยงานเท่านั้นที่ยกเลิกคำขอได้",
    });
    return;
  }
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({ error: "locked", message: cancelRefusal(request.status) });
    return;
  }

  const cancelledAt = new Date();
  try {
    await prisma.$transaction(async (tx) => {
      await assertRequestEditable(tx, SUBJECT, request.id, "คำขอนี้เปลี่ยนสถานะไปแล้ว จึงยกเลิกไม่ได้ กรุณาโหลดหน้าใหม่");
      /**
       * ปิดด่านที่ค้างก่อน แล้วค่อยให้ `syncStatus()` คำนวณสถานะใหม่
       *
       * ร่างที่ไม่เคยนำส่งและใบที่ `RETURNED` ไม่มีด่านเปิดอยู่ `cancelActiveTask()` จึงคืน
       * null เป็นปกติ ที่ต้องเรียกเพราะใบที่ถูก admin reset มาเป็น `DRAFT` ยังเปิดด่านค้างได้
       */
      await cancelActiveTask(tx, {
        subjectType: SUBJECT,
        subjectId: request.id,
        actorId: session.sub,
        reason: CANCELLED_BY_ORGANIZATION_REASON,
      });

      // เงื่อนไขอยู่ใน WHERE ไม่ใช่ใน if ข้างบนอย่างเดียว — อีกแท็บกดนำส่งแทรกเข้ามาได้
      const { count } = await tx.datasetRegistrationRequest.updateMany({
        where: {
          id: request.id,
          cancelledAt: null,
          status: { in: [RequestStatus.DRAFT, RequestStatus.RETURNED] },
        },
        data: {
          cancelledAt,
          cancelledBy: session.sub,
          cancellationReason: CANCELLED_BY_ORGANIZATION_REASON,
          updatedBy: session.sub,
        },
      });
      if (count === 0) throw new WorkflowError("locked", TASK_TAKEN_MESSAGE, 409);

      // สถานะไม่ได้เขียนด้วยมือ — `requestStatusFor()` อ่าน cancelledAt แล้วตอบ CANCELLED
      // ทั้งใบที่เคยนำส่งและร่างที่ไม่เคยนำส่ง (workflow.ts: เช็ค cancelled ก่อน hasSubmitted)
      await syncStatus(tx, { ...request, cancelledAt });
    });
  } catch (err) {
    if (err instanceof WorkflowError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    next(err);
    return;
  }

  await logAudit({
    action: AuditAction.REQUEST_CANCELLED,
    subjectType: AuditSubject.DATASET_REGISTRATION_REQUEST,
    subjectId: request.id,
    organizationId: request.organizationId,
    before: { status: request.status, submittedAt: request.submittedAt?.toISOString() ?? null },
    after: { status: RequestStatus.CANCELLED, reason: CANCELLED_BY_ORGANIZATION_REASON },
    // `had_submitted` คือเส้นแบ่งที่เคยตัดสินว่าใบนี้จะถูกลบหรือถูกยกเลิก — เก็บไว้เพราะหลัง
    // 2026-09-25 มันไม่เปลี่ยนผลอีกแล้ว แต่ยังตอบได้ว่าใบไหนเคยเดินผ่านการตรวจมาก่อน
    metadata: {
      request_number: request.requestNumber,
      cancelled_via: "ORGANIZATION",
      had_submitted: Boolean(request.submittedAt),
    },
  });

  // 200 ไม่ใช่ 204 — ผู้เรียกต้องแยกออกว่าใบนี้ถูกยกเลิกไว้ ไม่ได้หายไป
  res.status(200).json({ outcome: "cancelled", status: RequestStatus.CANCELLED });
});

// ---------------------------------------------------------------- attachments

datasetRequestRouter.post("/:id/attachments", upload.single("file"), async (req, res) => {
  const session = req.session! as Session;
  const kind = String(req.body?.kind ?? "");
  if (kind !== "DATA_DICTIONARY" && kind !== "EXAMPLE_DATA") {
    res.status(400).json({ error: "validation", message: "ประเภทเอกสารไม่ถูกต้อง" });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: "validation", message: "กรุณาเลือกไฟล์" });
    return;
  }
  if (!DATASET_ALLOWED_MIME[kind].includes(req.file.mimetype)) {
    res.status(400).json({ error: "validation", message: "ชนิดไฟล์นี้ไม่รองรับ" });
    return;
  }

  const request = await prisma.datasetRegistrationRequest.findUnique({
    where: { id: req.params.id },
  });
  if (!request || !mayEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  if (await refuseIfLegalLocked(res, request.organizationId)) return;
  /**
   * เงื่อนไขเดียวกับ PATCH /:id และ DELETE /:id/attachments/:attachmentId
   *
   * เดิมที่นี่ดูแต่สิทธิ์ ไม่ดูสถานะ ผู้ใช้ของหน่วยงานจึงอัปโหลดทับไฟล์แนบของคำขอที่
   * **นำส่งไปแล้วและผู้ตรวจกำลังอ่านอยู่** ได้ — storeAttachment() เปลี่ยนไฟล์เดิมเป็น
   * REPLACED แล้วชี้ไฟล์ปัจจุบันไปที่ใบใหม่ เอกสารที่ผู้ตรวจเห็นจึงเปลี่ยนใต้มือเขา
   * โดยไม่มีอะไรบนหน้าจอบอก และไม่ต้องเดินผ่านการส่งกลับมาแก้เลย
   *
   * เจอระหว่างตรวจการ์ด "Bug ลบไฟล์ในฟอร์มแล้วไม่หาย" — ตอนที่เส้นทางลบถูกกั้นด้วย
   * สถานะแล้ว การอัปโหลดทับที่ยังไม่ถูกกั้นก็ให้ผลเดียวกันคือเปลี่ยนไฟล์ของคำขอที่ล็อกอยู่
   */
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({ error: "locked", message: editLockedMessage(request.status) });
    return;
  }

  const attachmentType =
    kind === "DATA_DICTIONARY" ? AttachmentType.DATA_DICTIONARY : AttachmentType.EXAMPLE_DATA;

  const attachment = await storeAttachment(prisma, {
    ownerType: OWNER,
    ownerId: request.id,
    attachmentType,
    file: uploadedFile(req.file),
    uploadedBy: session.sub,
  });

  await prisma.datasetRegistrationRequest.update({
    where: { id: request.id },
    data:
      kind === "DATA_DICTIONARY"
        ? { dataDictionaryAttachmentId: attachment.id, updatedBy: session.sub }
        : { exampleDataAttachmentId: attachment.id, updatedBy: session.sub },
  });

  await logAudit({
    action: attachment.replacedAttachmentId
      ? AuditAction.ATTACHMENT_REPLACED
      : AuditAction.ATTACHMENT_UPLOADED,
    subjectType: AuditSubject.ATTACHMENT,
    subjectId: attachment.id,
    organizationId: request.organizationId,
    after: { attachmentType, filename: attachment.originalFileName },
  });

  res.status(201).json({ attachment: publicAttachment(attachment) });
});

datasetRequestRouter.get("/:id/attachments/:attachmentId", async (req, res) => {
  const session = req.session! as Session;
  const request = await prisma.datasetRegistrationRequest.findFirst({
    // AND ไม่ใช่ spread — ตัวกรองของผู้เชี่ยวชาญเป็น `id: { in: [...] }` ซึ่งถ้ากระจายเข้าไป
    // จะไปทับ `id` ของ path param แล้วคืนคำขอใบอื่นที่เขามีสิทธิ์เห็นแทนใบที่ขอมา
    where: { AND: [{ id: req.params.id }, await visibilityFilter(session)] },
    select: { id: true, requestNumber: true, organizationId: true },
  });
  if (!request) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  const attachment = await prisma.attachment.findFirst({
    where: { id: req.params.attachmentId, ownerType: OWNER, ownerId: request.id },
  });
  if (!attachment) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  await logAudit({
    action: AuditAction.DOCUMENT_DOWNLOADED,
    subjectType: AuditSubject.ATTACHMENT,
    subjectId: attachment.id,
    organizationId: request.organizationId,
    after: { filename: attachment.originalFileName },
  });

  // ค่าปกติเป็น inline เพราะหน้ารายละเอียดฝัง PDF ไว้ใน <iframe>
  // ปุ่ม "ดาวน์โหลด" ในรายการส่ง ?download=1 มาเพื่อให้เบราว์เซอร์บันทึกไฟล์แทนที่จะเปิดดู
  await streamAttachment(req, res, attachment, "download" in req.query ? "attachment" : "inline");
});

/**
 * ลบไฟล์ที่แนบไว้ในช่องหนึ่งของฟอร์มออก — เหมือน `DELETE /organizations/:id/attachments/:attachmentId`
 *
 * บั๊กเดียวกันกับเส้นทางหน่วยงาน และเจอจากการ์ด "Bug ลบไฟล์ในฟอร์มแล้วไม่หาย" ใบเดียวกัน:
 * ปุ่ม "ลบ" บน FileUpload ล้างแต่ state ในเบราว์เซอร์ ไฟล์ฝั่งเซิร์ฟเวอร์ยังเป็น ACTIVE
 * จึงกลับมาทั้งที่หน้าฟอร์มและที่ `POST /:id/submit` ซึ่งตรวจพจนานุกรมข้อมูลด้วย
 * activeAttachment() ตัวเดียวกัน
 *
 * ผลข้างเคียงที่ได้มาด้วยคือปุ่ม "ตรวจสอบคำขอ" ที่ปิดตัวเองเมื่อไม่มีพจนานุกรมข้อมูล
 * (การ์ด "Disable ปุ่มตรวจสอบคำขอ ถ้าไม่แนบไฟล์ data dict") พูดความจริงแล้ว — ก่อนหน้านี้
 * มันปิดตามสิ่งที่หน้าเว็บคิดว่าเกิดขึ้น ขณะที่เซิร์ฟเวอร์ยังเก็บไฟล์อยู่
 */
const FORM_REMOVED_REASON = "ผู้กรอกลบไฟล์ออกจากฟอร์ม";

datasetRequestRouter.delete("/:id/attachments/:attachmentId", async (req, res) => {
  const session = req.session! as Session;
  const request = await prisma.datasetRegistrationRequest.findUnique({
    where: { id: req.params.id },
    select: { id: true, organizationId: true, createdBy: true, status: true },
  });
  if (!request || !mayEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  if (await refuseIfLegalLocked(res, request.organizationId)) return;
  // เงื่อนไขเดียวกับ PATCH /:id — นำส่งไปแล้วห้ามถอนไฟล์ออกจากคำขอที่ผู้ตรวจกำลังอ่าน
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({ error: "locked", message: editLockedMessage(request.status) });
    return;
  }

  const attachment = await prisma.attachment.findFirst({
    where: { id: req.params.attachmentId, ownerType: OWNER, ownerId: request.id },
  });
  if (!attachment) {
    res.status(404).json({ error: "not_found", message: "ไม่พบไฟล์นี้" });
    return;
  }

  /**
   * ลบได้เฉพาะสองช่องที่ฟอร์มเป็นเจ้าของ — แบบฟอร์มลงทะเบียนชุดข้อมูลกับเอกสารข้อตกลง
   * ที่ระบบ render เองเป็นไฟล์แนบของคำขอใบเดียวกัน และ id ของมันส่งออกไปกับ `GET /:id`
   * เหมือนกัน ถ้าไม่กั้นชนิดไว้ที่นี่ คำขอที่ยิงตรงจะลบเอกสารที่การลงนามต้องใช้ได้
   */
  if (
    attachment.attachmentType !== AttachmentType.DATA_DICTIONARY &&
    attachment.attachmentType !== AttachmentType.EXAMPLE_DATA
  ) {
    res.status(409).json({
      error: "locked",
      message: "เอกสารฉบับนี้ระบบสร้างขึ้นเอง ลบจากฟอร์มไม่ได้",
    });
    return;
  }

  // กดสองทีหรือลบซ้ำจากอีกแท็บ — ไฟล์หายไปแล้วจริง ๆ ตอบว่าสำเร็จ ไม่ใช่ 404 ที่ดูเหมือนพัง
  if (attachment.status !== AttachmentStatus.ACTIVE) {
    res.status(204).end();
    return;
  }

  await prisma.$transaction(async (tx) => {
    await softDeleteAttachment(tx, attachment.id, {
      deletedBy: session.sub,
      reason: FORM_REMOVED_REASON,
    });
    /**
     * คอลัมน์ FK ต้องว่างตามไปด้วย ไม่งั้นมันยังชี้ว่าไฟล์ที่ถูกลบคือไฟล์ปัจจุบันของช่อง
     * และตอนอนุมัติ ค่านั้นถูก copy ต่อไปที่แถว `dataset` (ดู materialiseDataset())
     *
     * "ยังชี้ไฟล์ใบนี้อยู่" อยู่ใน WHERE ไม่ใช่ใน if — อีกแท็บอัปโหลดไฟล์ใหม่แทรกเข้ามา
     * ระหว่างนี้ได้ ถ้าเกิดขึ้น คอลัมน์ชี้ไฟล์ใหม่แล้วและต้องไม่ถูกล้างทิ้งตามไฟล์เก่า
     */
    const dictionary = attachment.attachmentType === AttachmentType.DATA_DICTIONARY;
    await tx.datasetRegistrationRequest.updateMany({
      where: dictionary
        ? { id: request.id, dataDictionaryAttachmentId: attachment.id }
        : { id: request.id, exampleDataAttachmentId: attachment.id },
      data: dictionary
        ? { dataDictionaryAttachmentId: null, updatedBy: session.sub }
        : { exampleDataAttachmentId: null, updatedBy: session.sub },
    });
  });

  await logAudit({
    action: AuditAction.ATTACHMENT_DELETED,
    subjectType: AuditSubject.ATTACHMENT,
    subjectId: attachment.id,
    organizationId: request.organizationId,
    before: {
      attachmentType: attachment.attachmentType,
      filename: attachment.originalFileName,
    },
  });

  res.status(204).end();
});

// ---------------------------------------------------------------- generate PDF

/** §4.3 ข้อ 4 — ต้องผ่าน validation ทั้งฉบับก่อน แล้วจึงสร้าง PDF ให้ตรวจ */
datasetRequestRouter.post("/:id/generate-form", async (req, res) => {
  const session = req.session! as Session;
  const request = await prisma.datasetRegistrationRequest.findUnique({
    where: { id: req.params.id },
    include: requestInclude,
  });
  if (!request || !mayEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  if (await refuseIfLegalLocked(res, request.organizationId)) return;
  // สร้าง PDF ได้เฉพาะคำขอที่ยังแก้ได้ — ไฟล์ของคำขอที่นำส่งแล้วคือหลักฐานของสิ่งที่นำส่ง (bug scan ข้อ 25, 45)
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({ error: "locked", message: "คำขอนี้นำส่งไปแล้ว สร้างเอกสารใหม่ไม่ได้" });
    return;
  }

  const shape = toApiShape(request);
  const parsed = parseRequestSnapshot(datasetSubmitSchema, shape);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation",
      message: "ข้อมูลยังไม่ครบถ้วน กรุณาตรวจสอบอีกครั้ง",
      fields: formatZodError(parsed.error),
    });
    return;
  }
  /**
   * ไม่มีพจนานุกรมข้อมูลก็สร้างเอกสารไม่ได้ — ตอนนำส่งก็บังคับข้อนี้อยู่แล้ว การปล่อยให้
   * สร้างเอกสารก่อนแปลว่าผู้กรอกเดินไปจนถึงหน้าตรวจสอบแล้วจึงถูกตีกลับ ห่างจากช่องที่ต้องแก้
   * ไปหลายหน้าจอ · ปุ่ม "ตรวจสอบคำขอ" ในหน้ากรอกถูกปิดไว้ด้วย นี่คือกฎฝั่งเซิร์ฟเวอร์ของมัน
   * ไม่ใช่การตรวจซ้ำเฉย ๆ — แท็บที่เปิดค้างไว้ยังยิงเข้ามาได้
   */
  const dictionary = await activeAttachment(
    prisma,
    OWNER,
    request.id,
    AttachmentType.DATA_DICTIONARY,
  );
  if (!dictionary) {
    res.status(400).json({
      error: "validation",
      message: "ข้อมูลยังไม่ครบถ้วน กรุณาตรวจสอบอีกครั้ง",
      fields: { DATA_DICTIONARY: "กรุณาแนบพจนานุกรมข้อมูล (Data Dictionary)" },
    });
    return;
  }

  /**
   * เอกสารที่สร้างคือ A4 (แบบนำส่งข้อมูล) ฉบับจริงจาก template ของฝ่ายกฎหมาย
   *
   * ก่อนหน้านี้ตรงนี้เรียก renderDatasetRegistrationForm() ซึ่งวางเลย์เอาต์ขึ้นมาเองด้วย
   * PDFKit เพราะตอนนั้นยังไม่ได้เอา template เข้าระบบ — เหมือนที่เส้นทาง B เคยวาด
   * "แบบฟอร์มขอสร้างหน่วยงานในระบบ" ขึ้นมาเอง ตอนนี้เอกสารที่หน่วยงานลงนามคือฉบับจริง
   * ซึ่งมีช่องติ๊กตามตัวเลือกที่ผู้กรอกเลือกไว้
   */
  const rendered = await renderDatasetDocuments(prisma, {
    request: datasetDocumentRequestOf(request),
    printedByName: await submitterNameOf(request),
    actorId: session.sub,
  });
  if (rendered.length === 0) {
    res.status(503).json({
      error: "no_legal_documents",
      message: "ยังไม่มีแบบนำส่งข้อมูลที่เผยแพร่ในระบบ กรุณาแจ้งผู้ดูแลระบบ",
    });
    return;
  }

  /**
   * ข้อมูลถูกบันทึกจากอีกแท็บระหว่างที่ PDF กำลังถูกสร้าง (ราวครึ่งวินาที) — PDF ที่เพิ่งเก็บทำจากข้อมูลชุดก่อน (bug scan ข้อ 55)
   * เวลาเก็บไฟล์ใหม่กว่าเวลาบันทึก ด่าน `form_outdated` ตอนนำส่งจึงมองไม่เห็น แตะแถว metadata ให้เวลาบันทึกใหม่กว่าไฟล์
   * แล้วบอกให้สร้างอีกครั้ง
   */
  if (request.metadata) {
    const latest = await prisma.datasetRegistrationMetadata.findUnique({
      where: { datasetRegistrationRequestId: request.id },
      select: { updatedAt: true },
    });
    if (latest && latest.updatedAt.getTime() !== request.metadata.updatedAt.getTime()) {
      await prisma.datasetRegistrationMetadata.update({
        where: { datasetRegistrationRequestId: request.id },
        data: { updatedBy: session.sub },
      });
      res.status(409).json({
        error: "form_outdated",
        message: "ข้อมูลคำขอถูกแก้ไขระหว่างที่ระบบสร้าง PDF กรุณากด “ตรวจสอบคำขอ” อีกครั้ง",
      });
      return;
    }
  }

  await logAudit({
    action: AuditAction.REQUEST_FORM_GENERATED,
    subjectType: AuditSubject.DATASET_REGISTRATION_REQUEST,
    subjectId: request.id,
    organizationId: request.organizationId,
    metadata: {
      request_number: request.requestNumber,
      documents: rendered.map((d) => ({
        code: d.code,
        version_id: d.versionId,
        attachment_id: d.attachmentId,
      })),
    },
  });

  const attachment = await activeAttachment(prisma, OWNER, request.id, AttachmentType.GENERATED_FORM);
  res.status(201).json({
    attachment: attachment ? publicAttachment(attachment) : null,
    documents: rendered.map((d) => d.code),
  });
});

/** ข้อมูลของคำขอในรูปที่ตัวสร้างเอกสารรับ */
/** ข้อมูลของคำขอใบหนึ่งในรูปที่เอกสาร A4 ใช้ — สำหรับสคริปต์ `backfill:signed-document-values` */
export async function datasetDocumentRequestById(requestId: string) {
  const request = await prisma.datasetRegistrationRequest.findUnique({ where: { id: requestId }, include: requestInclude });
  return request ? datasetDocumentRequestOf(request) : null;
}

function datasetDocumentRequestOf(request: RequestRow) {
  const metadata = fromMetadataRow(request.metadata);
  return {
    ...metadata,
    id: request.id,
    requestNumber: request.requestNumber,
    organizationName: request.organization.nameTh,
    submittedAt: request.submittedAt,
    approvedAt: request.approvedAt,
  };
}

/** ชื่อผู้ยื่นคำขอ ณ เวลาที่สร้างเอกสาร — ไปอยู่บรรทัด "พิมพ์จากระบบโดย" ถ้า template มีช่องนั้น */
async function submitterNameOf(request: RequestRow): Promise<string | null> {
  const account = await prisma.userAccount.findUnique({
    where: { id: request.createdBy },
    select: NAME_FIELDS,
  });
  return fullNameTh(account) || null;
}


// ---------------------------------------------------------------- submit

datasetRequestRouter.post("/:id/submit", async (req, res) => {
  const session = req.session! as Session;
  const request = await prisma.datasetRegistrationRequest.findUnique({
    where: { id: req.params.id },
    include: requestInclude,
  });
  if (!request || !mayEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  if (await refuseIfLegalLocked(res, request.organizationId)) return;
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({
      error: "locked",
      message:
        request.status === RequestStatus.CANCELLED
          ? "คำขอนี้ถูกยกเลิกแล้ว นำส่งไม่ได้"
          : "คำขอนี้นำส่งไปแล้ว",
    });
    return;
  }

  const parsed = parseRequestSnapshot(datasetSubmitSchema, toApiShape(request));
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  const dictionary = await activeAttachment(prisma, OWNER, request.id, AttachmentType.DATA_DICTIONARY);
  if (!dictionary) {
    res.status(400).json({
      error: "validation",
      fields: { DATA_DICTIONARY: "กรุณาแนบพจนานุกรมข้อมูล (Data Dictionary)" },
    });
    return;
  }
  const form = await activeAttachment(prisma, OWNER, request.id, AttachmentType.GENERATED_FORM);
  if (!form) {
    res.status(400).json({ error: "no_form", message: "กรุณาสร้างและตรวจสอบ PDF ก่อนนำส่ง" });
    return;
  }
  /**
   * แบบฟอร์มที่เก็บไว้ต้องสร้างจากข้อมูลชุดที่กำลังนำส่ง
   *
   * เดิมเช็คแค่ว่า "มีไฟล์" ผู้กรอกที่สร้าง PDF แล้วกลับไปบันทึกร่างใหม่ (หรือบันทึกจากอีกแท็บ)
   * แล้วกดนำส่ง จึงได้คำขอที่ PDF เป็นค่าเก่าแต่ข้อมูลเป็นค่าใหม่ (bug scan 2026-11-15 ข้อ 19)
   * ปุ่ม "ตรวจสอบคำขอ" บันทึกก่อนแล้วจึงสร้าง PDF ไฟล์จึงใหม่กว่าข้อมูลเสมอในเส้นทางปกติ
   * ไม่ render ใหม่ให้เองตรงนี้ เพราะเอกสารที่นำส่งต้องเป็นฉบับที่ผู้กรอกเห็นแล้ว
   */
  // คำขอหนึ่งใบมีไฟล์ที่ render ไว้ได้หลายฉบับ (หนึ่งฉบับต่อเวอร์ชันเอกสาร) — เทียบกับฉบับที่สร้างล่าสุด
  const newestForm = await prisma.attachment.findFirst({
    where: {
      ownerType: OWNER,
      ownerId: request.id,
      attachmentType: AttachmentType.GENERATED_FORM,
      status: AttachmentStatus.ACTIVE,
    },
    orderBy: { uploadedAt: "desc" },
    select: { uploadedAt: true },
  });
  if (request.metadata && newestForm && request.metadata.updatedAt > newestForm.uploadedAt) {
    res.status(409).json({
      error: "form_outdated",
      message:
        "ข้อมูลคำขอถูกแก้ไขหลังจากที่สร้าง PDF กรุณากลับไปที่แบบฟอร์ม " +
        "กด “ตรวจสอบคำขอ” เพื่อสร้างและตรวจสอบ PDF อีกครั้ง แล้วนำส่งใหม่",
    });
    return;
  }

  // เหตุผลเดียวกับ POST /api/organizations/:id/submit — เอกสารที่นำส่งต้องเป็นฉบับที่ผู้กรอกเพิ่งเห็น
  const awaiting = await documentsAwaitingRender(prisma, LEGAL_SCOPES.DATASET_REGISTRATION, OWNER, request.id);
  if (awaiting.length > 0) {
    res.status(409).json({
      error: "documents_changed",
      message:
        `เอกสาร ${awaiting.join(" ")} มีการปรับปรุงหลังจากที่คุณสร้าง PDF ` +
        "กรุณาสร้างและตรวจสอบ PDF อีกครั้ง แล้วนำส่งใหม่",
    });
    return;
  }

  if (!(await roleHolderId(prisma, ROLE_CODES.BDI_OFFICER, BDI_ORGANIZATION_ID))) {
    res
      .status(503)
      .json({ error: "no_reviewer", message: "ยังไม่มีผู้ประสานงานของ BDI ในระบบ กรุณาติดต่อผู้ดูแล" });
    return;
  }

  await prisma.$transaction(async (tx) => {
    await assertRequestEditable(tx, SUBJECT, request.id);
    // หน่วยงานถูกระงับระหว่างที่ผู้ใช้กดนำส่ง — 409 จากตัวจัดการท้าย index.ts
    await assertOrganizationOperable(tx, request.organizationId);
    await tx.datasetRegistrationRequest.update({
      where: { id: request.id },
      data: { submittedAt: new Date(), updatedBy: session.sub },
    });
    await pinRequestDocuments(tx, LEGAL_SCOPES.DATASET_REGISTRATION, {
      subjectType: SUBJECT,
      subjectId: request.id,
    });
    await openTask(tx, {
      subjectType: SUBJECT,
      subjectId: request.id,
      taskType: ReviewTaskType.BDI_OFFICER_REVIEW,
      assignedRole: ROLE_CODES.BDI_OFFICER,
      actorId: session.sub,
    });
    await syncStatus(tx, { ...request, submittedAt: new Date() });
  });

  const officers = await bdiOfficerIds();
  const info = {
    requestNumber: request.requestNumber,
    datasetName: datasetLabel(request),
    organizationName: request.organization.nameTh,
    organizationCode: request.organization.organizationCode,
    submitter: await personNameOf(session.sub),
    id: request.id,
  };
  await notifyUsers(officers, {
    type: NotificationType.REQUEST_SUBMITTED,
    // เลขคำขอไม่ได้ช่วยให้ผู้อ่านรู้ว่าเรื่องอะไร และลิงก์ในแจ้งเตือนพาไปที่คำขอใบนั้นอยู่แล้ว
    title: "มีคำขอลงทะเบียนชุดข้อมูลใหม่",
    message: `${info.organizationName} — ${info.datasetName}`,
    subjectType: SUBJECT,
    subjectId: request.id,
    organizationId: request.organizationId,
  });

  await logAudit({
    action: AuditAction.REQUEST_SUBMITTED,
    subjectType: AuditSubject.DATASET_REGISTRATION_REQUEST,
    subjectId: request.id,
    organizationId: request.organizationId,
    after: { requestNumber: request.requestNumber },
  });

  const fresh = await prisma.datasetRegistrationRequest.findUniqueOrThrow({
    where: { id: request.id },
    include: requestInclude,
  });
  res.json({ request: toApiShape(fresh) });
});

// ---------------------------------------------------------------- assign specialist

const assignSchema = z.object({ specialistId: z.string().uuid().nullable() });

/**
 * ขอความเห็นจากผู้เชี่ยวชาญด้านข้อมูล / ถอนการขอ (§4.4 ข้อ 2 — ไม่บังคับ)
 *
 * **การมอบหมายไม่ใช่ด่าน** — คำขอยังค้างอยู่ที่ `BDI_OFFICER_REVIEW` ตลอด ผู้ประสานงานของ BDI
 * กด "ส่งต่อ" หรือ "ต้องปรับปรุง" ได้ตลอดเวลาโดยไม่ต้องรอผู้เชี่ยวชาญและไม่ต้องถอนก่อน
 * ผู้เชี่ยวชาญเข้ามาอ่านข้อมูล คุยกับเจ้าหน้าที่นอกระบบ และบันทึกความเห็นไว้ในไทม์ไลน์ได้
 * เท่านั้น (ตัดสินใจ 2026-08-30 — การ์ด Make Data Specialist Review Advisory)
 *
 * ของเดิมเปิด `DATASET_SPECIALIST_REVIEW` เป็น active task แทนด่านของเจ้าหน้าที่ ซึ่งแปลว่า
 * เจ้าหน้าที่กดอะไรไม่ได้เลยจนกว่าผู้เชี่ยวชาญจะลงมือ และผู้เชี่ยวชาญกดส่งกลับหน่วยงานเองได้
 * ทั้งสองอย่างไม่ใช่สิ่งที่ flow ต้องการ
 */
datasetRequestRouter.post("/:id/assign", async (req, res, next) => {
  try {
    const session = req.session! as Session;
    if (!session.roles.includes(ROLE_CODES.BDI_OFFICER)) {
      res.status(403).json({ error: "forbidden", message: "เฉพาะผู้ประสานงานของ BDI เท่านั้น" });
      return;
    }
    const parsed = assignSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
      return;
    }

    const request = await prisma.datasetRegistrationRequest.findUnique({
      where: { id: req.params.id },
      include: requestInclude,
    });
    if (!request) {
      res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
      return;
    }
    if (isOrganizationFrozen(request.organization.status)) {
      throw organizationFrozenError(request.organization.status);
    }

    /**
     * ขอความเห็นได้เฉพาะช่วงที่คำขออยู่ในมือผู้ประสานงานของ BDI — หลังส่งต่อไปแล้วการเพิ่มชื่อ
     * ผู้เชี่ยวชาญไม่มีความหมาย เพราะไม่มีใครที่ฝั่ง BDI ต้องตัดสินใจอะไรอีกในรอบนั้น
     */
    const current = await activeTask(prisma, SUBJECT, request.id);
    if (current?.taskType !== ReviewTaskType.BDI_OFFICER_REVIEW) {
      res.status(409).json({
        error: "invalid_state",
        message: "มอบหมายผู้เชี่ยวชาญได้เฉพาะช่วงที่คำขออยู่ระหว่างการตรวจสอบของผู้ประสานงานของ BDI",
      });
      return;
    }

    const { specialistId } = parsed.data;

    // ต้องเป็นผู้เชี่ยวชาญจริง ๆ ไม่ใช่ uuid ของผู้ใช้คนไหนก็ได้ที่ FK ยอมรับ
    if (specialistId) {
      const holdsRole = await prisma.userRoleAssignment.findFirst({
        where: {
          userAccountId: specialistId,
          role: { code: ROLE_CODES.BDI_DATASET_SPECIALIST, isActive: true },
          status: "ACTIVE",
          userAccount: { status: UserAccountStatus.ACTIVE },
        },
        select: { id: true },
      });
      if (!holdsRole) {
        res.status(400).json({
          error: "validation",
          fields: { specialistId: "บัญชีนี้ไม่ใช่ผู้เชี่ยวชาญด้านข้อมูลที่เปิดใช้งานอยู่" },
        });
        return;
      }
    }

    const changed = (request.assignedSpecialistId ?? null) !== specialistId;

    /**
     * การ์ด Jira เข้าคิวใน transaction เดียวกับการมอบหมาย (`lib/jira.ts`) — ไม่เรียก Jira ที่นี่ Jira ล่มจึงไม่ทำให้การมอบหมายล้ม
     * บันทึกคนเดิมซ้ำไม่แตะการ์ด
     */
    await prisma.$transaction(async (tx) => {
      await tx.datasetRegistrationRequest.update({
        where: { id: request.id },
        data: {
          assignedSpecialistId: specialistId,
          assignedSpecialistAt: specialistId ? new Date() : null,
          assignedSpecialistById: specialistId ? session.sub : null,
          updatedBy: session.sub,
        },
      });
      if (changed) {
        await jiraOnAssign(tx, {
          request: { id: request.id, organizationId: request.organizationId, requestNumber: request.requestNumber },
          specialistId,
          actorId: session.sub,
        });
      }
    });

    // ก่อนแจ้งเตือนและก่อนอีเมล inline ข้างล่าง — SMTP ที่ throw ต้องไม่ทำให้การมอบหมาย
    // ที่ commit ไปแล้วหายจาก log (เงื่อนไขเดียวกับการแจ้ง: กดซ้ำคนเดิมไม่ใช่การมอบหมาย)
    if (changed) {
      // วันนี้มีแค่ uuid ไม่มีอะไรให้ปิด แต่ diff ที่เพิ่มในการ์ดนี้ผ่าน sanitizeDiff() ทุกตัว —
      // ใครเติมช่องลงมาทีหลังจะได้ไม่ต้องรู้ว่าตรงนี้เคยได้รับยกเว้น
      const assigned = sanitizeDiff({
        before: { assignedSpecialistId: request.assignedSpecialistId ?? null },
        after: { assignedSpecialistId: specialistId },
      });
      await logAudit({
        action: AuditAction.REQUEST_ASSIGNED,
        subjectType: AuditSubject.DATASET_REGISTRATION_REQUEST,
        subjectId: request.id,
        organizationId: request.organizationId,
        before: assigned?.before,
        after: assigned?.after,
        metadata: { request_number: request.requestNumber },
      });
    }

    // แจ้งเฉพาะตอนที่ชื่อเปลี่ยนจริง — กดบันทึกซ้ำคนเดิมไม่ควรส่งอีเมลซ้ำ
    if (specialistId && changed) {
      // ผ่าน outbox เหมือนอีเมลอื่น (การ์ด "Send every email through the delivery worker") — `workers/render.ts` มี branch ของ
      // SPECIALIST_ASSIGNED แล้ว จึงได้อีเมลฉบับจริงฉบับเดียว ไม่ใช่ฉบับกลางซ้ำคู่กับฉบับที่ส่ง inline แบบที่เคยเป็น
      await notifyUsers([specialistId], {
        type: NotificationType.SPECIALIST_ASSIGNED,
        title: "ขอความเห็นของคุณต่อชุดข้อมูล",
        message: datasetLabel(request),
        subjectType: SUBJECT,
        subjectId: request.id,
        organizationId: request.organizationId,
      });
    }

    const fresh = await prisma.datasetRegistrationRequest.findUniqueOrThrow({
      where: { id: request.id },
      include: requestInclude,
    });
    res.json({ request: toApiShape(fresh) });
  } catch (err) {
    if (err instanceof WorkflowError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    next(err);
  }
});

// ------------------------------------------------------- เอกสารของคำขอ

/**
 * เอกสารทั้งชุดที่ผู้อนุมัติต้องอ่าน — โครงเดียวกับเส้นทาง B
 *
 * เส้นทางนี้มีเอกสารฉบับเดียว (A4 แบบนำส่งข้อมูล) และมี placeholder จึงถูก render
 * ด้วยข้อมูลของคำขอนี้เสมอ ฉบับที่ไม่มี placeholder จะใช้ไฟล์กลางของเวอร์ชัน
 * (ยังไม่มีในเส้นทางนี้ แต่รองรับไว้ เพราะเอกสารฉบับใหม่เพิ่มได้โดยไม่ต้องแก้โค้ด)
 */
datasetRequestRouter.get("/:id/legal-documents", async (req, res) => {
  const session = req.session! as Session;
  const request = await prisma.datasetRegistrationRequest.findFirst({
    where: { AND: [{ id: req.params.id }, await visibilityFilter(session)] },
    include: requestInclude,
  });
  if (!request) {
    res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
    return;
  }

  const documents = await documentsForRequest(prisma, LEGAL_SCOPES.DATASET_REGISTRATION, {
    subjectType: SUBJECT,
    subjectId: request.id,
  });
  const versions = await prisma.legalDocumentVersion.findMany({
    where: { id: { in: documents.map((d) => d.versionId) } },
    select: { id: true, publishedAt: true },
  });
  const publishedAt = new Map(versions.map((v) => [v.id, v.publishedAt]));

  const accepted = await prisma.legalAcceptance.findMany({
    where: { subjectType: SUBJECT, subjectId: request.id },
    select: { legalDocumentVersionId: true, acceptedAt: true },
  });
  const acceptedAt = new Map(accepted.map((a) => [a.legalDocumentVersionId, a.acceptedAt]));

  const out = [];
  for (const doc of documents) {
    if (!doc.hasPlaceholders) {
      out.push({
        code: doc.code,
        name: doc.nameTh,
        shortname: doc.shortname,
        legalNotice: doc.legalNotice,
        versionId: doc.versionId,
        versionNumber: doc.versionNumber,
        displayVersionNumber: doc.displayVersionNumber,
        fromRequest: false,
        fileUrl: `/api/dataset-requests/${request.id}/legal-documents/${doc.versionId}/file`,
        acceptedAt: acceptedAt.get(doc.versionId) ?? null,
      });
      continue;
    }

    /**
     * สร้างใหม่ให้เองถ้าไฟล์ที่มีเก่ากว่า template ที่เผยแพร่อยู่ (หรือยังไม่มีไฟล์)
     * คำขอที่ยังไม่ได้นำส่งไม่สร้างให้ — ผู้กรอกเป็นคนกดสร้างเองที่หน้าตรวจสอบก่อนนำส่ง
     */
    let rendered = await activeRenderedDocument(prisma, OWNER, request.id, doc.versionId);
    const published = publishedAt.get(doc.versionId) ?? null;
    const stale =
      request.submittedAt !== null &&
      (!rendered || (published !== null && rendered.uploadedAt < published));

    if (stale) {
      const result = await renderDatasetDocument(prisma, {
        request: datasetDocumentRequestOf(request),
        document: {
          code: doc.code,
          nameTh: doc.nameTh,
          versionId: doc.versionId,
          versionNumber: doc.versionNumber,
          displayVersionNumber: doc.displayVersionNumber,
          effectiveAt: doc.effectiveAt,
        },
        printedByName: await submitterNameOf(request),
        actorId: session.sub,
      });
      rendered = await prisma.attachment.findUniqueOrThrow({ where: { id: result.attachment.id } });
    }

    out.push({
      code: doc.code,
      name: doc.nameTh,
      shortname: doc.shortname,
      legalNotice: doc.legalNotice,
      versionId: doc.versionId,
      versionNumber: doc.versionNumber,
      displayVersionNumber: doc.displayVersionNumber,
      fromRequest: true,
      fileUrl: rendered
        ? `/api/dataset-requests/${request.id}/legal-documents/${doc.versionId}/file`
        : null,
      acceptedAt: acceptedAt.get(doc.versionId) ?? null,
    });
  }

  res.json({ documents: out });
});

/** ไฟล์ PDF ของเอกสารฉบับหนึ่ง — ฉบับที่ render ให้คำขอนี้มาก่อนไฟล์กลางเสมอ */
datasetRequestRouter.get("/:id/legal-documents/:versionId/file", async (req, res) => {
  const session = req.session! as Session;
  const request = await prisma.datasetRegistrationRequest.findFirst({
    where: { AND: [{ id: req.params.id }, await visibilityFilter(session)] },
    include: requestInclude,
  });
  if (!request) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const versionId = req.params.versionId;
  if (!isUuid(versionId)) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  if (!(await versionBelongsToRequest(prisma, LEGAL_SCOPES.DATASET_REGISTRATION, { subjectType: SUBJECT, subjectId: request.id }, versionId))) {
    res.status(404).json({ error: "not_found", message: "เอกสารเวอร์ชันนี้ไม่ได้อยู่ในชุดเอกสารของคำขอ" });
    return;
  }

  let file = await activeRenderedDocument(prisma, OWNER, request.id, versionId);

  /**
   * มีไฟล์ของคำขอนี้อยู่ = เอกสารฉบับนี้มี placeholder → **render สดทุกครั้งที่เปิดอ่าน**
   * เพื่อประทับชื่อคนที่กำลังเปิดกับเวลาที่เปิด — เหตุผลทั้งชุดอยู่ในเส้นทางเดียวกันของ
   * `routes/organizations.ts` สองที่นี้ต้องทำเหมือนกันเสมอ
   */
  if (file) {
    const version = await prisma.legalDocumentVersion.findUnique({
      where: { id: versionId },
      include: { legalDocument: { select: { documentCode: true, nameTh: true } } },
    });
    if (version) {
      await logAudit({
        action: AuditAction.DOCUMENT_DOWNLOADED,
        subjectType: AuditSubject.ATTACHMENT,
        subjectId: file.id,
        organizationId: request.organizationId,
        after: { filename: file.originalFileName, legalDocumentVersionId: versionId },
      });
      const pdf = await datasetPdf(prisma, {
        request: datasetDocumentRequestOf(request),
        document: {
          code: version.legalDocument.documentCode,
          nameTh: version.legalDocument.nameTh,
          versionId: version.id,
          versionNumber: version.versionNumber,
          displayVersionNumber: version.displayVersionNumber,
          effectiveAt: version.effectiveAt,
        },
        printedByName: await accountNameTh(prisma, session.sub),
      });
      sendRenderedPdf(res, pdf, file.originalFileName);
      return;
    }
  }

  file ??= await activeAttachment(
    prisma,
    AttachmentOwnerType.LEGAL_DOCUMENT_VERSION,
    versionId,
    AttachmentType.GENERATED_FORM,
  );
  if (!file) {
    res.status(404).json({ error: "not_found", message: "ยังไม่มีไฟล์ของเอกสารฉบับนี้" });
    return;
  }

  await logAudit({
    action: AuditAction.DOCUMENT_DOWNLOADED,
    subjectType: AuditSubject.ATTACHMENT,
    subjectId: file.id,
    organizationId: request.organizationId,
    after: { filename: file.originalFileName, legalDocumentVersionId: versionId },
  });

  await streamAttachment(req, res, file);
});

// ---------------------------------------------------------------- review

/**
 * การลงนามอิเล็กทรอนิกส์ที่แนบมากับการอนุมัติ — โครงเดียวกับเส้นทาง B
 *
 * เส้นทางนี้มีเอกสารฉบับเดียว (A4) จึงไม่มีการเดินอ่านทีละฉบับ แต่ยังต้องติ๊กยืนยันว่า
 * อ่านครบก่อนกดยืนยัน (ตัดสินไว้ 2026-08-20) และยังบันทึกว่ายอมรับ **เวอร์ชันไหน**
 */
const signatureSchema = z.object({
  acknowledgements: z
    .array(z.object({ versionId: z.string(), attestedAt: z.string().datetime() }))
    .min(1),
  attestationText: z.string().trim().min(1).max(500).optional(),
  confirmationText: z.string().trim().min(1).max(2000),
});

const reviewSchema = z.object({
  action: z.enum(["approve", "forward", "confirm", "comment", "request_revision", "reject"]),
  note: z.string().trim().optional(),
  signature: signatureSchema.optional(),
});

/**
 * ด่านที่การอนุมัติคือการลงนามบนเอกสาร
 *
 * ด่านผู้เชี่ยวชาญข้อมูลไม่อยู่ในนี้โดยตั้งใจ — อ่านเอกสารได้แต่ไม่ลงนาม
 * ตามที่การ์ดกำหนด (ตัดสินไว้ 2026-08-20)
 */
const SIGNING_TASKS: Partial<Record<ReviewTaskType, ConfirmationType>> = {
  [ReviewTaskType.ORGANIZATION_APPROVAL]: ConfirmationType.ORGANIZATION_APPROVAL,
  [ReviewTaskType.BDI_FINAL_APPROVAL]: ConfirmationType.BDI_FINAL_APPROVAL,
};

/**
 * จุดตัดสินใจเดียวของทุกด่าน — ตัดสินจาก active review_task ไม่ใช่จาก status
 * ผลที่ใช้ได้ต่อ task_type ถูกบังคับใน lib/workflow.ts ตามตารางในภาพของ sheet `review_task`
 */
datasetRequestRouter.post("/:id/review", async (req, res, next) => {
  /** ทรานแซกชันของด่าน commit แล้ว — ความล้มเหลวหลังจากนี้ต้องไม่ตอบ 500 ให้คำสั่งที่สำเร็จไปแล้ว (bug scan ข้อ 11) */
  let committed = false;
  try {
    const session = req.session! as Session;
    const parsed = reviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
      return;
    }
    const { action, note, signature } = parsed.data;

    if ((action === "request_revision" || action === "reject") && (note?.length ?? 0) < 10) {
      res.status(400).json({
        error: "validation",
        fields: { note: "กรุณาระบุเหตุผลอย่างน้อย 10 ตัวอักษร" },
      });
      return;
    }

    const request = await prisma.datasetRegistrationRequest.findUnique({
      where: { id: req.params.id },
      include: requestInclude,
    });
    if (!request) {
      res.status(404).json({ error: "not_found", message: "ไม่พบคำขอนี้" });
      return;
    }
    // หน่วยงานที่ถูกระงับหรือยุติ — ทุกด่านและความเห็นของผู้เชี่ยวชาญ ตรวจซ้ำใน transaction อีกชั้น (`lib/organization-freeze.ts`)
    if (isOrganizationFrozen(request.organization.status)) {
      throw organizationFrozenError(request.organization.status);
    }

    const task = await activeTask(prisma, SUBJECT, request.id);
    if (!task) {
      res
        .status(409)
        .json({ error: "invalid_state", message: "สถานะปัจจุบันไม่รองรับการดำเนินการนี้" });
      return;
    }

    /**
     * หน้าที่ผู้กดเปิดไว้ต้องเป็นสถานะปัจจุบันของคำขอ (bug scan ข้อ 9)
     *
     * คำสั่งนี้มีแค่ action กับหมายเหตุ ไม่ได้บอกว่ากดจากรอบไหน — ผู้ตรวจที่เปิดหน้าค้างไว้ตั้งแต่ก่อนคำขอถูกส่งกลับและนำส่งใหม่
     * จึงอนุมัติเนื้อหาที่ตัวเองไม่เคยเห็นได้ หน้าจอส่ง `stateVersion` ที่โหลดมา ถ้าไม่ตรงกับของตอนนี้ให้โหลดใหม่ก่อน
     * (สคริปต์ที่ไม่ส่งค่านี้ทำงานตามเดิม)
     */
    const seenVersion = typeof req.body?.stateVersion === "string" ? req.body.stateVersion : null;
    if (seenVersion && seenVersion !== (await requestStateVersion(prisma, SUBJECT, request))) {
      res.status(409).json({
        error: "task_closed",
        message: "คำขอนี้มีการเปลี่ยนแปลงหลังจากที่คุณเปิดหน้านี้ กรุณาตรวจสอบข้อมูลล่าสุดอีกครั้งก่อนดำเนินการ",
      });
      return;
    }
    /**
     * "ไม่อนุมัติ" เป็นของด่านอนุมัติขั้นสุดท้ายของ BDI เท่านั้น — หน้าจอไม่เคยมีปุ่มนี้ให้ผู้ประสานงานของ BDI หรือผู้มีอำนาจของหน่วยงาน
     * แต่ API รับ action นี้ที่ทุกด่าน ผู้มีอำนาจของหน่วยงานจึงปิดคำขอของหน่วยงานตัวเองแบบถาวรได้ด้วยการเรียกตรง (bug scan ข้อ 26)
     */
    if (action === "reject" && task.taskType !== ReviewTaskType.BDI_FINAL_APPROVAL) {
      res.status(403).json({
        error: "forbidden",
        message: "ขั้นตอนนี้ไม่อนุมัติคำขอไม่ได้ ใช้ “ส่งกลับแก้ไข” แทน",
      });
      return;
    }

    // ด่านของหน่วยงานถูกล็อกเมื่อเอกสารกฎหมายเวอร์ชันใหม่ยังไม่ได้ลงนาม — ด่านของ BDI เดินตามปกติ
    if (task.taskType === ReviewTaskType.ORGANIZATION_APPROVAL && (await refuseIfLegalLocked(res, request.organizationId))) return;

    /**
     * บันทึกความเห็นโดยไม่แตะด่าน — ผู้เชี่ยวชาญที่ถูกขอความเห็นกับคำขอใบนี้เท่านั้น
     *
     * ตรวจก่อนตารางสิทธิ์ข้างล่างโดยตั้งใจ: ตั้งแต่ 2026-08-30 ผู้เชี่ยวชาญไม่ได้ถือ task
     * ไหนอยู่เลย ด่านที่ค้างอยู่เป็นของผู้ประสานงานของ BDI เสมอ เขาจึงไม่มีวันผ่าน
     * TASK_TYPE_ROLES ได้ และสิทธิ์ของเขามาจากคอลัมน์ `assigned_specialist_id` แทน
     */
    if (action === "comment") {
      if (request.assignedSpecialistId !== session.sub) {
        res.status(403).json({
          error: "forbidden",
          message: "บันทึกความเห็นได้เฉพาะผู้เชี่ยวชาญที่ได้รับมอบหมายกับคำขอนี้",
        });
        return;
      }
      if (task.taskType !== ReviewTaskType.BDI_OFFICER_REVIEW) {
        res.status(409).json({
          error: "invalid_state",
          message: "บันทึกความเห็นได้เฉพาะช่วงที่คำขออยู่ระหว่างการตรวจสอบของผู้ประสานงานของ BDI",
        });
        return;
      }
      if (!note) {
        res.status(400).json({ error: "validation", fields: { note: "กรุณากรอกความเห็น" } });
        return;
      }
      /**
       * ด่านของเจ้าหน้าที่ **ไม่ถูกแตะ** — ความเห็นเป็นแถวที่ปิดตั้งแต่เกิด เพื่อให้ไทม์ไลน์
       * ซึ่งเรนเดอร์จาก review_task ล้วน ๆ ยังเห็นมัน โดยที่คำขอไม่ขยับไปไหน
       *
       * **แต่แถวคำขอต้องถูกแตะ** — `syncStatus()` ต่อท้ายในทรานแซกชันเดียวกัน
       *
       * `updated_at` คือคำตอบของคอลัมน์ "วันที่เปลี่ยนแปลงล่าสุด" และของการเรียงตามคอลัมน์
       * นั้น ซึ่งเรียงใน SQL จึงอ่านคอลัมน์เดียวได้เท่านั้น — max() ข้าม review_task
       * ตอนแสดงผลจะทำให้หน้าที่ 2 ไม่ต่อจากหน้าที่ 1 ความเห็นของผู้เชี่ยวชาญเป็น**ทางเดียว**
       * ที่เขียน review_task โดยไม่ผ่าน syncStatus() (เส้นทางอื่นทั้งหมดจบที่ POST /:id/submit
       * หรือ POST /:id/review ซึ่งเรียกให้แล้ว) ถ้าไม่แตะตรงนี้ คำขอที่เพิ่งได้ความเห็นจะ
       * จมอยู่ท้ายรายการทั้งที่เพิ่งขยับ — และการ์ดระบุ "การบันทึก comment ของ specialist"
       * ไว้เป็นการเปลี่ยนแปลงข้อหนึ่งโดยตรง
       *
       * สถานะไม่มีทางเปลี่ยนจากความเห็น (แถวนี้ไม่เคย active ด่านที่ค้างยังเป็นของเจ้าหน้าที่)
       * `syncStatus()` จึงเป็น no-op เชิงความหมาย และถูกใช้แทนที่จะเขียน update เปล่า ๆ เอง
       * เพราะกติกา "ทุกทางที่เขียน review_task จบด้วย syncStatus()" มีข้อยกเว้นแล้วจะพังเงียบ
       */
      await prisma.$transaction(async (tx) => {
        await assertOrganizationOperable(tx, request.organizationId);
        await recordAdvisoryNote(tx, {
          subjectType: SUBJECT,
          subjectId: request.id,
          taskType: ReviewTaskType.DATASET_SPECIALIST_REVIEW,
          assignedUserId: session.sub,
          assignedRole: ROLE_CODES.BDI_DATASET_SPECIALIST,
          comment: note,
          actorId: session.sub,
        });
        await syncStatus(tx, request);
      });

      await logAudit({
        action: AuditAction.SPECIALIST_COMMENT_RECORDED,
        subjectType: AuditSubject.DATASET_REGISTRATION_REQUEST,
        subjectId: request.id,
        organizationId: request.organizationId,
        after: { taskType: ReviewTaskType.DATASET_SPECIALIST_REVIEW, note },
      });

      /**
       * ความเห็นต้องเดินกลับไปหาคนที่ขอมันไว้
       *
       * ถึง **ผู้ประสานงานที่กดขอความเห็นใบนี้ + ผู้ประสานงานของ BDI ทุกคน** — สอดคล้องกับ
       * กติกาที่ด่านฝั่ง BDI ไม่มีผู้รับมอบหมาย ใครถือ role ก็กดปิดด่านได้ (`ROLE_TASK_TYPES`)
       * คนที่กดขอจึงอาจไม่ใช่คนที่ตัดสิน `notifyUsers()` ตัด id ซ้ำและค่าว่างให้เอง
       *
       * ปล่อย `email` เป็นค่าเริ่มต้น = ผ่าน outbox ตามปกติ **ไม่ส่งอินไลน์ที่นี่** ขา assign
       * ต้องส่งเองเพราะ worker ไม่มี branch ให้ (การ์ด "Data specialist got Double
       * notification email") รอบนี้ worker มี branch แล้ว (`workers/render.ts`)
       *
       * ตัวความเห็นถูกเก็บลง `message` เหมือนที่ `REQUEST_RETURNED` เก็บเหตุผลไว้ — กระดิ่ง
       * ในระบบอ่านจากตาราง notification ตรง ๆ และอีเมลก็เล่าความเห็นรอบนี้จากค่าเดียวกัน
       * ไม่ใช่รอบล่าสุด ณ เวลาที่ worker หยิบไปส่ง
       */
      /**
       * ผู้ที่มอบหมายได้รับเฉพาะเมื่อยังเป็นผู้ประสานงานของ BDI อยู่ — `notifyUsers()` เลือกผู้รับจาก id อย่างเดียว
       * คนที่ถูกระงับ ยุติ หรือย้ายไปบทบาทอื่นแล้วจะได้ข้อความของความเห็นภายในทั้งในกระดิ่งและอีเมล (bug scan ข้อ 57)
       * `bdiOfficerIds()` มีเขาอยู่แล้วถ้ายังถือบทบาท
       */
      await notifyUsers(await bdiOfficerIds(), {
        type: NotificationType.SPECIALIST_COMMENTED,
        title: "ผู้เชี่ยวชาญให้ความเห็นต่อคำขอ",
        message: note,
        subjectType: SUBJECT,
        subjectId: request.id,
        organizationId: request.organizationId,
      });

      const fresh = await prisma.datasetRegistrationRequest.findUniqueOrThrow({
        where: { id: request.id },
        include: requestInclude,
      });
      res.json({ request: toApiShape(fresh) });
      return;
    }

    // ตารางเดียวกับที่ lib/queue.ts ใช้ตอบว่า "ใบไหนเป็นงานของตำแหน่งฉัน" — เดิมเขียนซ้ำไว้ตรงนี้
    // ถ้าสองที่ไม่ตรงกัน หน้ารายการจะโชว์ใบที่กดต่อไม่ได้ หรือซ่อนใบที่กดได้
    /** ผู้ใช้คนนี้ปิดด่านชนิดนี้ของคำขอนี้ได้ไหม — ด่านของหน่วยงานต้องเป็นคนของหน่วยงานนั้นด้วย */
    const canAction = (taskType: ReviewTaskType) =>
      mayCloseTask(session, taskType, request.organizationId);

    if (!canAction(task.taskType)) {
      /**
       * "ไม่มีสิทธิ์" กับ "คำขอเดินไปแล้ว" ไม่ใช่เรื่องเดียวกัน — สาขาเดียวกับ organizations.ts
       *
       * เส้นทางนี้เคยตอบ 403 forbidden เปล่า ๆ ให้ทั้งสองกรณี ทั้งที่เคสที่เกิดบ่อยกว่าคือ
       * เจ้าหน้าที่เปิดหน้าไว้แล้วมีคนอื่นกดไปก่อน พอเขากดบ้าง active task กลายเป็นด่านของ
       * ตำแหน่งอื่นไปแล้ว ระบบเลยบอกว่าเขาไม่มีสิทธิ์ ทั้งที่เขามีสิทธิ์เต็มที่ในด่านของตัวเอง
       *
       * เดิมมี fallback ว่า "หรือเป็นผู้รับมอบหมาย" ด้วย ซึ่งถอดออกแล้ว: ด่านฝั่ง BDI ไม่มี
       * ผู้รับมอบหมายอีกต่อไป และ role คือสิ่งเดียวที่ตัดสินสิทธิ์อยู่แล้ว
       */
      const ownStage = await prisma.reviewTask.findFirst({
        where: {
          subjectType: SUBJECT,
          subjectId: request.id,
          status: ReviewTaskStatus.COMPLETED,
          taskType: { in: Object.values(ReviewTaskType).filter(canAction) },
        },
        orderBy: { completedAt: "desc" },
      });

      if (ownStage) {
        res.status(409).json({
          error: "stage_completed",
          message:
            `ขั้นตอนของคุณในคำขอนี้ดำเนินการเรียบร้อยแล้ว ` +
            `ตอนนี้คำขออยู่ที่ขั้น "${REVIEW_TASK_TYPE_LABELS[task.taskType]}" — ` +
            `หน้าจอที่เปิดอยู่เป็นข้อมูลก่อนหน้านั้น กรุณาโหลดหน้าใหม่`,
        });
        return;
      }

      res.status(403).json({ error: "forbidden", message: "คุณไม่มีสิทธิ์ดำเนินการขั้นตอนนี้" });
      return;
    }

    const advance = action === "approve" || action === "forward" || action === "confirm";
    const result: ReviewResult =
      action === "reject"
        ? ReviewResult.REJECTED
        : action === "request_revision"
          ? ReviewResult.RETURNED
          : task.taskType === ReviewTaskType.ORGANIZATION_APPROVAL ||
              task.taskType === ReviewTaskType.BDI_FINAL_APPROVAL
            ? ReviewResult.APPROVED
            : ReviewResult.PASSED;

    /**
     * สองด่านสุดท้ายอนุมัติด้วยการลงนามบนเอกสาร ไม่ใช่กดปุ่มผ่านเฉย ๆ
     *
     * ตรวจให้จบก่อนเปิด transaction: ถ้าเอกสารที่ผู้ใช้ยืนยันไม่ตรงกับเวอร์ชันที่เผยแพร่อยู่
     * ต้องให้โหลดหน้าใหม่ ไม่ใช่ปิด task ไปแล้วค่อยพบว่าหลักฐานไม่ครบ
     */
    const confirmationType = SIGNING_TASKS[task.taskType];
    let signedVersionIds: string[] = [];

    if (confirmationType && result === ReviewResult.APPROVED) {
      if (!signature) {
        res.status(400).json({
          error: "signature_required",
          message: "ขั้นตอนนี้ต้องยืนยันแบบนำส่งข้อมูล กรุณาอ่านเอกสารแล้วกดยืนยัน",
        });
        return;
      }
      const published = await documentsForRequest(prisma, LEGAL_SCOPES.DATASET_REGISTRATION, {
        subjectType: SUBJECT,
        subjectId: request.id,
      });
      if (published.length === 0) {
        res.status(503).json({
          error: "no_legal_documents",
          message: "ยังไม่มีแบบนำส่งข้อมูลที่เผยแพร่ในระบบ กรุณาแจ้งผู้ดูแลระบบ",
        });
        return;
      }
      const acknowledged = new Set(signature.acknowledgements.map((a) => a.versionId));
      const missing = published.filter((doc) => !acknowledged.has(doc.versionId));
      if (missing.length > 0) {
        res.status(400).json({
          error: "documents_not_acknowledged",
          message:
            `ยังมีเอกสารที่ยังไม่ได้ยืนยัน: ${missing.map((d) => d.code).join(" ")} — ` +
            "เอกสารอาจถูกปรับปรุงเป็นฉบับใหม่ระหว่างที่เปิดหน้านี้อยู่ กรุณาโหลดหน้าใหม่แล้วอ่านอีกครั้ง",
        });
        return;
      }
      signedVersionIds = published.map((doc) => doc.versionId);
    }

    /**
     * ชุดข้อมูลที่เพิ่งเกิดจากการอนุมัติขั้นสุดท้าย — กำหนดค่าใน transaction อ่านหลัง commit
     *
     * audit เขียนใน callback ของ `$transaction` ไม่ได้ (ต้องหลัง commit และห้าม throw) จึงพา
     * id ออกมาทางตัวแปรข้างนอก ไม่มีมันแถว `REQUEST_APPROVED` ของด่านสุดท้ายบอกไม่ได้ว่า
     * อนุมัติแล้วได้ dataset ตัวไหน และงานส่ง DII แถวไหนรออยู่ (`as` กันไม่ให้ TypeScript
     * ตีค่าเป็น null ตายตัว — มันมองไม่เห็นการกำหนดค่าใน callback)
     */
    let materialised = null as MaterialisedDataset | null;

    await prisma.$transaction(async (tx) => {
      await lockRequestRow(tx, SUBJECT, request.id);
      // FOR SHARE — การระงับที่เข้ามาระหว่างนี้ต้องรอ transaction นี้ commit ก่อน
      await assertOrganizationOperable(tx, request.organizationId);
      await startTask(tx, task.id, session.sub);
      await completeTask(tx, {
        taskId: task.id,
        result,
        comment: note ?? null,
        commentVisibility: CommentVisibility.ORGANIZATION,
        actorId: session.sub,
      });

      /**
       * คำขอออกจากมือผู้ประสานงานของ BDI — การ์ด Jira ของผู้เชี่ยวชาญที่ยังไม่ Done ถูกปิด (comment + Archived) และเลิกติดตาม
       * หน้าจอถามยืนยันผู้ประสานงานไปแล้วก่อนกด (การ์ด "[Enhance] JIRA integration")
       */
      if (task.taskType === ReviewTaskType.BDI_OFFICER_REVIEW) {
        await endJiraLinks(
          tx,
          { id: request.id, organizationId: request.organizationId, requestNumber: request.requestNumber },
          endReasonForOfficerResult(result),
        );
      }

      /**
       * หลักฐานการลงนาม เขียนใน transaction เดียวกับการปิด task
       *
       * legal_acceptance เขียนเฉพาะฝ่ายหน่วยงาน: ตารางนี้คือ "ใครยอมรับเอกสารฉบับใด"
       * ซึ่งคือหน่วยงานผู้นำส่งข้อมูล การอนุมัติของ BDI เป็นการเห็นชอบของสำนักงาน
       */
      if (confirmationType && signature && result === ReviewResult.APPROVED) {
        const account = await tx.userAccount.findUnique({
          where: { id: session.sub },
          select: NAME_FIELDS,
        });
        const signedFirst = account?.firstnameTh ?? null;
        const signedLast = account?.lastnameTh ?? null;
        // ตกกลับไปที่อีเมลได้ที่นี่ที่เดียว — ลายมือชื่อต้องมีอะไรสักอย่างเสมอ และผู้ที่มาถึง
        // ขั้นลงนามได้ผ่าน activate มาแล้ว จึงมีชื่อไทยครบ ทางนี้จึงเป็นตาข่ายที่ไม่ควรได้ใช้
        const signedName = fullNameTh(account) || session.email;

        const confirmation = await tx.signatureConfirmation.create({
          data: {
            reviewTaskId: task.id,
            subjectType: SUBJECT,
            subjectId: request.id,
            userAccountId: session.sub,
            organizationId: request.organizationId,
            confirmationType,
            confirmationText: signature.confirmationText,
            confirmationPayloadJson: {
              signedName,
              signedFirstName: signedFirst,
              signedLastName: signedLast,
              documentVersionIds: signedVersionIds,
            },
            ipAddress: clientIp(req),
            userAgent: req.get("user-agent") ?? null,
            createdBy: session.sub,
          },
        });
        // เก็บค่าของทุกช่องในเอกสาร ณ ตอนลงนาม — เปิดอ่านภายหลังได้เนื้อหาเดิม ยกเว้นบรรทัดพิมพ์
        await snapshotDatasetDocuments(tx, {
          request: datasetDocumentRequestOf(request),
          reviewTaskId: task.id,
          versionIds: signedVersionIds,
          actorId: session.sub,
        });

        if (confirmationType === ConfirmationType.ORGANIZATION_APPROVAL) {
          const attestedAt = new Map(
            signature.acknowledgements.map((a) => [a.versionId, new Date(a.attestedAt)]),
          );
          await tx.legalAcceptance.createMany({
            data: signedVersionIds.map((versionId) => ({
              legalDocumentVersionId: versionId,
              userAccountId: session.sub,
              organizationId: request.organizationId,
              subjectType: SUBJECT,
              subjectId: request.id,
              reviewTaskId: task.id,
              signatureConfirmationId: confirmation.id,
              acceptanceMethod: AcceptanceMethod.CHECKBOX,
              acceptedAt: attestedAt.get(versionId) ?? new Date(),
              acceptanceContextJson: signature.attestationText
                ? { attestationText: signature.attestationText }
                : undefined,
              ipAddress: clientIp(req),
              userAgent: req.get("user-agent") ?? null,
              createdBy: session.sub,
            })),
          });
        }
      }

      if (advance) {
        materialised = await nextStageAfter(tx, request, task.taskType, session.sub);
      }

      if (result === ReviewResult.REJECTED) {
        await tx.datasetRegistrationRequest.update({
          where: { id: request.id },
          data: { rejectedAt: new Date(), updatedBy: session.sub },
        });
      }

      await syncStatus(tx, request);
    });
    committed = true;

    await logAudit({
      action:
        result === ReviewResult.REJECTED
          ? AuditAction.REQUEST_REJECTED
          : result === ReviewResult.RETURNED
            ? AuditAction.REQUEST_RETURNED
            : AuditAction.REQUEST_APPROVED,
      subjectType: AuditSubject.DATASET_REGISTRATION_REQUEST,
      subjectId: request.id,
      organizationId: request.organizationId,
      after: { taskType: task.taskType, result, note },
      metadata: materialised
        ? {
            dataset_id: materialised.datasetId,
            integration_operation_id: materialised.integrationOperationId,
          }
        : undefined,
    });

    // รูปเดียวกับของเส้นทาง B (organizations.ts) — ค้นการลงนามของทั้งสองเส้นทางด้วยรหัสเดียว
    if (confirmationType && result === ReviewResult.APPROVED) {
      await logAudit({
        action: AuditAction.DOCUMENT_SIGNED,
        subjectType: AuditSubject.DATASET_REGISTRATION_REQUEST,
        subjectId: request.id,
        organizationId: request.organizationId,
        after: { confirmationType, documentVersionIds: signedVersionIds },
      });
    }

    await dispatchDatasetNotifications(request, task.taskType, result, note, session.sub);

    const fresh = await prisma.datasetRegistrationRequest.findUniqueOrThrow({
      where: { id: request.id },
      include: requestInclude,
    });

    /**
     * ลงนามหรืออนุมัติแล้ว — สร้างเอกสารทับด้วยฉบับที่มีลายมือชื่อและวันที่อนุมัติ
     *
     * เดิมสร้างใหม่เฉพาะตอนอนุมัติขั้นสุดท้าย ทำให้ฉบับที่ผู้อนุมัติ BDI เปิดอ่านยังเป็นฉบับ
     * ก่อนหน่วยงานลงนาม ตอนนี้สร้างทุกครั้งที่มีการลงนามเพิ่ม ฉบับเดิมกลายเป็น REPLACED
     * ตามกลไกของ storeAttachment (ประวัติยังตรวจย้อนได้)
     *
     * ทำนอก transaction โดยตั้งใจ: การเรนเดอร์ต้องคุยกับ LibreOffice และเขียนลง object
     * storage ซึ่งใช้เวลาเป็นวินาที (transaction timeout ปกติของ Prisma คือ 5 วินาที)
     * ถ้าขั้นนี้ล้ม การลงนามที่บันทึกไปแล้วต้องไม่ถูกย้อน — หลักฐานอยู่ใน
     * signature_confirmation แล้ว และเอกสารสร้างซ้ำได้จากหลักฐานนั้นเสมอ
     */
    let documentRendered = true;
    if (confirmationType && result === ReviewResult.APPROVED) {
      try {
        await renderDatasetDocuments(prisma, {
          request: datasetDocumentRequestOf(fresh),
          printedByName: await submitterNameOf(fresh),
          actorId: session.sub,
        });
      } catch (err) {
        documentRendered = false;
        console.error("[dataset] สร้างแบบนำส่งข้อมูลฉบับลงนามไม่สำเร็จ — ดูบรรทัด [capture] ถัดไป");
        // การลงนาม commit ไปแล้ว คำขอตอบ 200 — ถ้าไม่เก็บตรงนี้ เอกสารฉบับลงนามที่ขาดไปจะไม่มีใครเห็นนอกจาก docker logs
        captureError(err, { req, tag: "render.dataset-document-after-commit" });
      }
    }

    res.json({ request: toApiShape(fresh), documentRendered });
  } catch (err) {
    if (committed) {
      captureError(err, { req, tag: "review.after-commit" });
      res.json({ request: null, documentRendered: false, warnings: ["ดำเนินการสำเร็จแล้ว แต่ระบบแจ้งผู้เกี่ยวข้องไม่ครบ กรุณาแจ้งผู้ดูแลระบบให้ตรวจสอบการแจ้งเตือนของคำขอนี้"] });
      return;
    }
    if (err instanceof WorkflowError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    next(err);
  }
});

/**
 * ด่านถัดไปหลังปิด task หนึ่ง
 *
 * ลำดับเป็นเส้นตรงตั้งแต่ด่านตรวจซ้ำถูกยกเลิก — ไม่ต้องอ่านประวัติเพื่อตัดสินอะไรอีก
 * ผลที่ตามมาซึ่งตั้งใจให้เป็นแบบนี้: ใบที่ถูกส่งกลับ **หลัง** หน่วยงานลงนามไปแล้ว เมื่อ
 * นำส่งใหม่จะเดินผ่านการลงนามอีกครั้ง เพราะเนื้อหาที่ผู้มีอำนาจลงนามไว้ไม่ใช่ฉบับนี้แล้ว
 */
async function nextStageAfter(
  tx: Prisma.TransactionClient,
  request: RequestRow,
  completed: ReviewTaskType,
  actorId: string,
): Promise<MaterialisedDataset | null> {
  const open = async (taskType: ReviewTaskType, roleCode: RoleCode, orgScope?: string | null) => {
    const holder = await roleHolderId(tx, roleCode, orgScope ?? BDI_ORGANIZATION_ID);
    if (!holder) {
      throw new WorkflowError(
        "no_reviewer",
        `ยังไม่มีผู้รับผิดชอบขั้นตอน ${taskType} ในระบบ กรุณาติดต่อผู้ดูแล`,
        503,
      );
    }
    await openTask(tx, {
      subjectType: SUBJECT,
      subjectId: request.id,
      taskType,
      /**
       * ไม่มีด่านไหนมีเจ้าของ — ใครถือ role นั้นก็ทำได้ และทุกคนได้อีเมลแจ้ง ด่านของหน่วยงานเคยผูกกับ
       * ผู้มีอำนาจคนเดียว แต่ตั้งแต่หน่วยงานมีผู้มีอำนาจได้หลายคน คนใดคนหนึ่งลงนามก็ปิดด่านได้
       * ชื่อบนเอกสารและไทม์ไลน์มาจากคนที่ลงนามจริง (`completed_by`) `holder` ใช้เช็คว่ามีคนทำได้อยู่จริง
       */
      assignedUserId: null,
      assignedRole: roleCode,
      assignedById: actorId,
      actorId,
    });
  };

  switch (completed) {
    case ReviewTaskType.BDI_OFFICER_REVIEW:
      await open(
        ReviewTaskType.ORGANIZATION_APPROVAL,
        ROLE_CODES.ORGANIZATION_APPROVER,
        request.organizationId,
      );
      return null;

    case ReviewTaskType.ORGANIZATION_APPROVAL:
      // §4.5 — ลงนามแล้วส่งให้ผู้อนุมัติ BDI ทันที ไม่มีด่านตรวจซ้ำคั่นอีกต่อไป
      await open(ReviewTaskType.BDI_FINAL_APPROVAL, ROLE_CODES.BDI_FINAL_APPROVER);
      return null;

    case ReviewTaskType.BDI_FINAL_APPROVAL:
      return materialiseDataset(tx, request, actorId);

    default:
      return null;
  }
}

/** สิ่งที่การอนุมัติขั้นสุดท้ายสร้างขึ้น — ผู้เรียกใช้ใส่ใน audit หลัง commit */
interface MaterialisedDataset {
  datasetId: string;
  integrationOperationId: string;
}

/**
 * "การ Copy ข้อมูลเมื่ออนุมัติ" — ภาพใน sheet `dataset_registration_request`
 *
 *   1. ปิด BDI Final Approval Task        (ทำไปแล้วที่ผู้เรียก)
 *   2. เปลี่ยน request.status = APPROVED  (syncStatus() ที่ผู้เรียก)
 *   3. สร้าง dataset
 *   4. Copy approved request metadata ไป dataset_metadata
 *   5. Copy หรือเชื่อม attachment ที่ได้รับอนุมัติ
 *   6. บันทึก dataset_id กลับใน registration request
 *   7. สร้าง integration operation สำหรับส่ง DII
 *   8. Commit
 */
async function materialiseDataset(
  tx: Prisma.TransactionClient,
  request: RequestRow,
  actorId: string,
): Promise<MaterialisedDataset> {
  // ชุดข้อมูลใหม่ของหน่วยงานที่ถูกระงับหรือยุติต้องไม่เกิด — ผู้เรียกตอนนี้ตรวจไว้แล้วใน transaction เดียวกัน
  await assertOrganizationOperable(tx, request.organizationId);
  await tx.datasetRegistrationRequest.update({
    where: { id: request.id },
    data: { approvedAt: new Date(), updatedBy: actorId },
  });

  const dataset = await tx.dataset.create({
    data: {
      datasetCode: await nextDatasetCode(tx),
      organizationId: request.organizationId,
      status: DatasetStatus.ACTIVE,
      // เชื่อม attachment เดิม ไม่ copy object ใหม่ (ทางเลือก A ในภาพของ sheet)
      dataDictionaryAttachmentId: request.dataDictionaryAttachmentId,
      exampleDataAttachmentId: request.exampleDataAttachmentId,
      sourceDatasetRegistrationRequestId: request.id,
      activatedAt: new Date(),
      activatedBy: actorId,
      createdBy: actorId,
      updatedBy: actorId,
    },
  });

  const m = request.metadata;
  if (m) {
    // สองตารางมีคอลัมน์ชุดเดียวกันทั้งหมด ต่างแค่ FK ที่ผูก — คัดลอกทั้งแถวโดยตัดคอลัมน์
    // ที่เป็นของแถวเดิมออก ถ้าไล่เขียนทีละช่อง คอลัมน์ที่เพิ่มทีหลังจะเงียบหายตอนอนุมัติ
    const { id, datasetRegistrationRequestId, createdAt, createdBy, updatedAt, updatedBy, ...copied } = m;
    await tx.datasetMetadata.create({
      data: {
        ...copied,
        datasetId: dataset.id,
        additionalMetadataJson: m.additionalMetadataJson ?? Prisma.DbNull,
        createdBy: actorId,
        updatedBy: actorId,
      },
    });
  }

  await tx.datasetRegistrationRequest.update({
    where: { id: request.id },
    data: { createdDatasetId: dataset.id, updatedBy: actorId },
  });

  // ขั้นที่ 7 — งานส่ง Dataset Reference ไปยัง DII รอ worker หยิบไปทำ
  // docs/01-user-journey.md §6 ระบุว่า DII ยังเป็น [Next Phase] จึงมีแค่แถวรอไว้
  const operation = await tx.integrationOperation.create({
    data: {
      integrationType: IntegrationType.DII,
      operation: "PUBLISH_DATASET_REFERENCE",
      subjectType: "DATASET",
      subjectId: dataset.id,
      organizationId: request.organizationId,
      idempotencyKey: `DII:PUBLISH_DATASET_REFERENCE:${dataset.id}`,
      correlationId: correlationId(),
    },
    select: { id: true },
  });

  return { datasetId: dataset.id, integrationOperationId: operation.id };
}

async function dispatchDatasetNotifications(
  request: RequestRow,
  taskType: ReviewTaskType,
  result: ReviewResult,
  note: string | undefined,
  actorId: string,
) {
  const members = await organizationMemberIds(request.organizationId);
  const actorName = await personNameOf(actorId);
  const info = {
    requestNumber: request.requestNumber,
    datasetName: datasetLabel(request),
    organizationName: request.organization.nameTh,
    organizationCode: request.organization.organizationCode,
    id: request.id,
  };

  /**
   * ฝั่งหน่วยงานได้ยินทุกครั้งที่คำขอขยับ ไม่ใช่แค่ตอนถูกส่งกลับหรืออนุมัติจบ
   * announceProgress() เงียบเองเมื่อไม่มีด่านใหม่เปิดขึ้น จึงเรียกก่อนแล้วปล่อยให้
   * การแจ้ง "คนต่อไปที่ต้องทำ" ด้านล่างทำงานตามเดิม — คนละกลุ่มผู้รับ ไม่ทับกัน
   */
  const progress = await announceProgress({
    subjectType: SUBJECT,
    subjectId: request.id,
    organizationId: request.organizationId,
    createdBy: request.createdBy,
    subjectLabel: `${info.datasetName} — ${request.requestNumber}`,
  });

  if (result === ReviewResult.RETURNED) {
    await notifyUsers([...members.users, submitterIfMember(request.createdBy, members)], {
      type: NotificationType.REQUEST_RETURNED,
      title: "คำขอถูกส่งกลับให้แก้ไข",
      message: note ?? "",
      subjectType: SUBJECT,
      subjectId: request.id,
      organizationId: request.organizationId,
    });
    return;
  }

  if (result === ReviewResult.REJECTED) {
    await notifyUsers([...members.users, submitterIfMember(request.createdBy, members)], {
      type: NotificationType.REQUEST_REJECTED,
      title: "คำขอไม่ได้รับอนุมัติ",
      message: note ?? "",
      subjectType: SUBJECT,
      subjectId: request.id,
      organizationId: request.organizationId,
    });
    return;
  }

  if (taskType === ReviewTaskType.BDI_OFFICER_REVIEW) {
    await notifyUsers(members.approvers, {
      type: NotificationType.REQUEST_SUBMITTED,
      title: "มีคำขอรอคุณลงนาม",
      message: info.datasetName,
      subjectType: SUBJECT,
      subjectId: request.id,
      organizationId: request.organizationId,
    });
    return;
  }

  /**
   * หน่วยงานลงนามแล้ว → ด่านอนุมัติของ BDI เปิดขึ้นทันที
   *
   * ผู้รับคือ **ผู้อนุมัติ BDI** ไม่ใช่เจ้าหน้าที่ — เดิมด่านนี้ส่งต่อไปให้เจ้าหน้าที่ตรวจซ้ำ
   * ก่อน ซึ่งถูกยกเลิกไปแล้ว
   *
   * ฉบับนี้เคยถูกส่งอินไลน์ตรงนี้ด้วย `sendDatasetSignedPendingApproval()` เพราะเป็นฉบับ
   * เดียวที่บอก **ชื่อผู้ลงนาม** ได้ ซึ่ง template กลางของ worker ไม่รู้จัก — **เลิกทำแล้ว
   * เมื่อ 2026-09-22 อย่าเอากลับมา**: `sendMany()` เปิด SMTP connection หนึ่งเส้นต่อผู้รับ
   * หนึ่งคนพร้อมกันทั้งหมด ส่วน Office 365 จำกัดไว้ราวสามเส้นต่อกล่อง พอจำนวนผู้อนุมัติ BDI
   * โตขึ้นจึงได้ `432 4.3.2 Concurrent connections limit exceeded` กลับมาเกือบทุกครั้ง
   *
   * และเพราะมันอยู่ **หลัง** transaction ที่ปิดด่านไปแล้ว error จึงลอยไปถึงตะแกรงสุดท้ายใน
   * index.ts กลายเป็น 500 "เกิดข้อผิดพลาดภายในระบบ" บนหน้าจอของผู้ลงนาม ทั้งที่ลายมือชื่อ
   * commit ไปเรียบร้อย — แล้วเขากดยืนยันซ้ำไม่ได้อีกเพราะด่านปิดแล้ว (ตอบ 409)
   *
   * ตอนนี้เดินผ่าน outbox เหมือนฉบับอื่น worker ส่งทีละปลายทางและ retry ให้เอง ราคาที่จ่าย
   * คือจดหมายไม่มีแถว "ผู้ลงนามเห็นชอบ" อีกต่อไป — ชื่อผู้ลงนามดูได้จากไทม์ไลน์ของคำขอ
   * และหลักฐานยังอยู่ครบใน signature_confirmation
   */
  if (taskType === ReviewTaskType.ORGANIZATION_APPROVAL && result === ReviewResult.APPROVED) {
    const approvers = await bdiApproverIds();
    await notifyUsers(approvers, {
      type: NotificationType.REQUEST_SUBMITTED,
      title: "มีคำขอรออนุมัติขั้นสุดท้าย",
      message: info.datasetName,
      subjectType: SUBJECT,
      subjectId: request.id,
      organizationId: request.organizationId,
    });
    return;
  }

  if (taskType === ReviewTaskType.BDI_FINAL_APPROVAL && result === ReviewResult.APPROVED) {
    await notifyUsers([...members.users, ...members.approvers, submitterIfMember(request.createdBy, members)], {
      type: NotificationType.REQUEST_APPROVED,
      title: "คำขอได้รับอนุมัติแล้ว",
      message: info.datasetName,
      subjectType: SUBJECT,
      subjectId: request.id,
      organizationId: request.organizationId,
    });
  }
}
