/**
 * Journey B — ลงทะเบียนหน่วยงาน
 *
 * โครงเปลี่ยนไปจากเดิมสองอย่างใหญ่ ๆ ตามดีไซน์ใน Excel:
 *
 * 1. **แยกสองตาราง** organization.organization เก็บสถานะปัจจุบันของหน่วยงาน
 *    (PENDING_REGISTRATION → ACTIVE) ส่วน organization_registration_request เก็บ
 *    snapshot ของคำขอพร้อมสถานะ workflow เจ็ดค่า ของเดิมยัดรวมไว้ในตารางเดียว
 *    `:id` ในทุก route คือ **id ของคำขอ** ไม่ใช่ของหน่วยงาน
 *
 * 2. **ด่านอนุมัติย้ายไป review.review_task** POST /:id/review ยังเป็นจุดตัดสินใจเดียว
 *    ของทุกด่านเหมือนเดิม แต่ตัดสินจาก active review_task แทนที่จะดูจาก status
 *
 * ลำดับด่านของ Journey นี้: BDI_OFFICER_REVIEW → ORGANIZATION_APPROVAL → BDI_FINAL_APPROVAL
 */
import { Router } from "../lib/async-route.js";
import multer from "multer";
import { z } from "zod";
import {
  AccountType,
  ActivationKeyStatus,
  AttachmentOwnerType,
  AttachmentStatus,
  AttachmentType,
  OrganizationStatus,
  Prisma,
  RequestStatus,
  ReviewResult,
  ReviewTaskStatus,
  ReviewTaskType,
  SubjectType,
  UserAccountStatus,
} from "@prisma/client";

import { prisma } from "../db.js";
import { isValidAddress, lookupZipcode, resolveAddressCodes, resolveAddressNames } from "../lib/address.js";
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
import {
  AcceptanceMethod,
  ConfirmationType,
  LegalDocumentVersionStatus,
} from "@prisma/client";
import {
  AuditAction,
  AuditSubject,
  blankAsNull,
  diffFields,
  logAudit,
  sanitizeDiff,
  sanitizeState,
  sentOnly,
} from "../lib/audit.js";
import { releaseApproverSeat, type ReleasedSeat } from "../lib/approver-seat.js";
import { clientIp } from "../lib/context.js";
import {
  activatedApprover,
  activeAssignmentWhere,
  assignRole,
  issueActivationKey,
  logKeysRevoked,
  revokeRoleAssignments,
  roleIdByCode,
  roleSeatTaken,
  type Db,
  type RevokedKey,
} from "../lib/iam.js";
import {
  sendActivated,
  sendFinalApprovalRequest,
  sendRevisionRequested,
  sendSubmittedToOfficers,
} from "../lib/mail.js";
import { queueInvitationEmail } from "../lib/email-queue.js";
import {
  NotificationType,
  announceProgress,
  bdiApproverIds,
  bdiOfficerIds,
  emailsOf,
  notifyUsers,
  organizationMemberIds,
  submitterIfMember,
} from "../lib/notify.js";
import {
  AGREEMENT_CODE,
  agreementVersion,
  agreementPdf,
  snapshotAgreement,
  renderLegalDocument,
  renderPlaceholderDocuments,
} from "../lib/organization-agreement.js";
import { DocumentRenderError } from "../lib/document-render.js";
import { captureError } from "../lib/error-capture.js";
import { versionBelongsToRequest, LEGAL_SCOPES, documentsAwaitingRender, pinRequestDocuments, requestDocuments } from "../lib/legal.js";
import { catchUpReacceptance, REGISTRATION_REOPEN_REASON } from "../lib/legal-reacceptance.js";
import {
  FROZEN_ORGANIZATION_STATUSES,
  assertOrganizationOperable,
  isOrganizationFrozen,
  organizationFrozenError,
  refuseIfOrganizationFrozen,
} from "../lib/organization-freeze.js";
import { NAME_FIELDS, accountNameTh, fullNameTh } from "../lib/person-name.js";
import {
  changedOnlyInForm,
  organizationDraftSchema as draftSchema,
  organizationRegistryRules,
  toRequestData,
} from "../lib/organization-form.js";
import { nextOrganizationRequestNumber } from "../lib/request-number.js";
import { buildJourneyProgress, summariseMany } from "../lib/journey-steps.js";
import { REVIEW_TASK_TYPE_LABELS, ROLE_LABELS, isBdiStaff, seesAllRequests } from "../lib/roles.js";
import {
  PLACEHOLDER_ORGANIZATION_NAME,
  BDI_ORGANIZATION_ID,
  ROLE_CODES,
  SYSTEM_USER_ID,
  type RoleCode,
} from "../lib/system.js";
import {
  emailSchema,
  draftEmailSchema,
  parseRequestSnapshot,
  formatZodError,
  isUuid,
  nationalIdSchema,
  normaliseThaiPhone,
  phoneExtensionSchema,
  phoneSchema,
  positionSchema,
} from "../lib/validation.js";
import {
  listOrderBy,
  myNodeKeys,
  parseFilterTokens,
  parsePaging,
  parseSort,
  requestIdsAtStage,
  journeySummary,
  nodeWhere,
} from "../lib/queue.js";
import {
  requestStateVersion,
  assertRequestEditable,
  lockRequestRow,
  mayCloseTask,
  ACTIVE_STATUSES,
  WorkflowError,
  activeTask,
  completeTask,
  deriveRequestStatus,
  openTask,
  startTask,
  latestTaskTouch,
  roleHolderId,
  stateVersionOf,
  taskHistory,
  taskOpeners,
} from "../lib/workflow.js";
import { requireAuth } from "../middleware/auth.js";

export const organizationRouter = Router();
organizationRouter.use(requireAuth);

/**
 * `:id` / `:attachmentId` เป็น UUID เสมอ — ตัดค่าที่ไม่ใช่ทิ้งตั้งแต่ต้นทาง
 *
 * ไม่อย่างนั้น path อย่าง /api/organizations/mine จะเข้ามาที่ GET /:id แล้ว Prisma
 * โยน P2023 ผลเป็น 500 ทั้งที่คำตอบที่ถูกคือ 404
 */
for (const name of ["id", "attachmentId"]) {
  organizationRouter.param(name, (_req, res, next, value: string) => {
    if (!isUuid(value)) {
      res.status(404).json({ error: "not_found", message: "ไม่พบรายการนี้" });
      return;
    }
    next();
  });
}

const SUBJECT = SubjectType.ORGANIZATION_REGISTRATION_REQUEST;

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = new Set(["application/pdf"]);

/**
 * ไม่ใช้ fileFilter ตรวจชนิดไฟล์ — มันทิ้งไฟล์เงียบ ๆ แล้ว req.file เป็น undefined
 *
 * ผลคือคนที่แนบไฟล์ผิดชนิดกับคนที่ลืมแนบไฟล์ได้ข้อความเดียวกัน แยกไม่ออกว่าพลาดตรงไหน
 * จึงตรวจใน handler แทน แบบเดียวกับ dataset-requests.ts
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

// ---------------------------------------------------------------- schemas

const submitSchema = z
  .object({
  organizationCode: z.string().trim().min(1, "กรุณากรอกรหัสหน่วยงาน").max(64),
  ...organizationRegistryRules,

  /**
   * "ระบุ" ไม่ใช่ "เลือก" — ตัวเลือกของผู้มีอำนาจกระทำการแทนเหลือ นาย/นาง/นางสาว/อื่น ๆ
   * และถ้าเป็นอื่น ๆ ผู้ใช้พิมพ์เอง ข้อความจึงต้องอ่านรู้เรื่องทั้งใต้ dropdown และใต้ช่องพิมพ์
   * (คู่ของข้อความนี้อยู่ที่ frontend/lib/organization-form.ts — แก้พร้อมกันเสมอ)
   */
  signatoryPrefix: z.string().trim().min(1, "กรุณาระบุคำนำหน้า"),
  signatoryFirstName: z.string().trim().min(1, "กรุณากรอกชื่อ"),
  signatoryLastName: z.string().trim().min(1, "กรุณากรอกนามสกุล"),
  signatoryPosition: positionSchema,
  signatoryEmail: emailSchema,
  signatoryNationalId: nationalIdSchema,
  signatoryPhone: phoneSchema,
  signatoryPhoneExtension: phoneExtensionSchema,

  contactPrefix: z.string().trim().min(1, "กรุณาเลือกคำนำหน้า"),
  contactFirstName: z.string().trim().min(1, "กรุณากรอกชื่อ"),
  contactLastName: z.string().trim().min(1, "กรุณากรอกนามสกุล"),
  contactPosition: positionSchema,
  contactDepartment: z.string().trim().min(1, "กรุณากรอกฝ่าย/กอง/สำนัก"),
  contactEmail: emailSchema,
  contactPhone: phoneSchema,
  contactPhoneExtension: phoneExtensionSchema,
  })
  /**
   * อีเมลหน่วยงานต้องไม่ใช่อีเมลของผู้มีอำนาจกระทำการแทน
   *
   * สองช่องนี้ทำคนละหน้าที่กัน และระบบใช้ต่างกันจริง ๆ — อีเมลผู้มีอำนาจกระทำการแทน
   * คือที่อยู่ที่ระบบ **ออกคำเชิญให้เข้ามาลงนาม** (ensureApproverAccount() เปิดบัญชี
   * ให้ที่อยู่นั้น) ส่วนอีเมลหน่วยงานเป็นช่องทางติดต่อกลางของหน่วยงาน กรอกซ้ำกันแล้ว
   * หน่วยงานจะเหลือช่องทางติดต่อเดียวที่ผูกกับตัวบุคคล พอคนนั้นย้ายงานก็ติดต่อ
   * หน่วยงานไม่ได้อีกเลย และอีเมลกลางของหน่วยงานซึ่งมักมีคนดูแลหลายคนจะกลายเป็น
   * ที่รับลิงก์เปิดใช้งานบัญชีส่วนบุคคล
   */
  .superRefine((value, ctx) => {
    if (value.email && value.email === value.signatoryEmail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["email"],
        message:
          "อีเมลหน่วยงานต้องไม่ใช่อีเมลเดียวกับผู้มีอำนาจกระทำการแทน กรุณากรอกอีเมลกลางของหน่วยงาน",
      });
    }

    /**
     * ผู้ดำเนินการกับผู้มีอำนาจกระทำการแทนต้องเป็นคนละคน — *หนึ่งผู้ใช้ = หนึ่งบทบาท* (2026-09-03)
     *
     * ช่องอีเมลผู้ดำเนินการไม่ได้ให้กรอก ระบบเติมจากบัญชีที่นำส่ง (`request.userEmail`)
     * กฎนี้จึงเท่ากับ "อย่ากรอกอีเมลตัวเองในช่องผู้มีอำนาจฯ" ปล่อยผ่านแล้วคนคนเดียว
     * จะนำส่งคำขอเอง แล้วลงนามรับรองคำขอของตัวเองที่ด่าน `ORGANIZATION_APPROVAL`
     *
     * `approverConflict()` ตอนนำส่งดักเคสนี้ได้อยู่แล้วทางบทบาทที่บัญชีนั้นถืออยู่ แต่ตอบ
     * เป็นข้อความกลาง ๆ ว่า "มีบทบาทอื่นในระบบอยู่แล้ว" ซึ่งไม่ได้บอกว่าไปชนกับช่องไหน
     * ที่นี่เทียบสองช่องตรง ๆ จึงชี้ที่ต้นเหตุได้ และเป็นกฎเดียวกับที่ฟอร์มบอกตั้งแต่ตอนกรอก
     */
    if (value.contactEmail && value.contactEmail === value.signatoryEmail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["signatoryEmail"],
        message:
          "อีเมลผู้มีอำนาจกระทำการแทนต้องไม่ใช่อีเมลของผู้ดำเนินการ เนื่องจากผู้ใช้หนึ่งคน" +
          "มีได้บทบาทเดียว กรุณากรอกอีเมลของผู้มีอำนาจกระทำการแทนโดยตรง",
      });
    }
  });

type RequestRow = Prisma.OrganizationRegistrationRequestGetPayload<{
  include: { organization: true };
}>;

// ---------------------------------------------------------------- mapping

/**
 * ค่าตั้งต้นของคำขอ คัดจากแถว organization ที่ admin สร้างไว้ล่วงหน้า
 *
 * เป็นการคัดลอก ไม่ใช่การอ้างอิง — คำขอเก็บ snapshot ตามดีไซน์ ผู้ใช้แก้ในคำขอได้
 * โดยไม่กระทบ master และ master จะถูกเขียนทับด้วย snapshot อีกทีตอนอนุมัติขั้นสุดท้าย
 */
function prefillFromOrganization(org: {
  organizationCode: string;
  organizationType: string | null;
  nameTh: string;
  nameEn: string | null;
  addressLine: string | null;
  road: string | null;
  provinceCode: string | null;
  districtCode: string | null;
  subDistrictCode: string | null;
  postalCode: string | null;
  phone: string | null;
  phoneExtension: string | null;
  email: string | null;
  websiteUrl: string | null;
}) {
  return {
    organizationCode: org.organizationCode,
    organizationType: org.organizationType,
    // ชื่อชั่วคราวที่ระบบตั้งให้เองไม่ใช่ข้อมูลจริง อย่าเอาไปเติมในฟอร์มให้ผู้ใช้ต้องมาลบ
    organizationNameTh: org.nameTh === PLACEHOLDER_ORGANIZATION_NAME ? null : org.nameTh,
    organizationNameEn: org.nameEn,
    organizationAddressLine: org.addressLine,
    organizationRoad: org.road,
    organizationProvinceCode: org.provinceCode,
    organizationDistrictCode: org.districtCode,
    organizationSubdistrictCode: org.subDistrictCode,
    organizationPostalCode: org.postalCode,
    organizationPhone: org.phone,
    organizationPhoneExtension: org.phoneExtension,
    organizationEmail: org.email,
    organizationWebsite: org.websiteUrl,
  };
}

/**
 * ตัด key ที่ไม่มีค่าออก เพื่อไม่ให้ body ที่ไม่ได้ส่งอะไรมาไปลบค่าที่ prefill ไว้
 *
 * ต้องตัด `null` ด้วยไม่ใช่แค่ `undefined` — `resolveAddressCodes()` คืน null (ไม่ใช่
 * undefined) เมื่อไม่ได้ส่งที่อยู่มา ถ้ากรองแค่ undefined รหัสจังหวัด/อำเภอ/ตำบล
 * ที่คัดลอกมาจากหน่วยงานจะถูกทับด้วย null ทันที (เจอตอน SIT รอบแรก ที่อยู่หายทั้งชุด)
 */
function providedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined && v !== null),
  ) as Partial<T>;
}

type ContactAccount = {
  prefixTh: string | null;
  firstnameTh: string | null;
  lastnameTh: string | null;
  email: string;
  phoneNumber: string | null;
  phoneNumberExtension: string | null;
};

const CONTACT_ACCOUNT_SELECT = {
  prefixTh: true,
  firstnameTh: true,
  lastnameTh: true,
  email: true,
  phoneNumber: true,
  phoneNumberExtension: true,
} as const;

/**
 * ตัวตนของ "ผู้ประสานงานของหน่วยงาน" (ส่วนที่ 3) เป็นของบัญชีผู้ประสานงานคนปัจจุบัน ไม่ใช่ของฟอร์ม
 * (ใครคือคนนั้น — ดู `contactAccount()`)
 *
 * ผู้กรอกคือคนที่ล็อกอินอยู่ ระบบรู้จักเขาอยู่แล้ว — คำนำหน้า ชื่อ นามสกุลผ่าน ThaID
 * และคำเชิญ ส่วนอีเมลคือตัวบัญชีเอง ให้กรอกใหม่ในฟอร์มมีแต่ทางเสีย: ได้ชื่อที่ไม่ตรงกับ
 * บัญชีที่ล็อกอินอยู่ ทั้งที่ชื่อนี้ถูกพิมพ์ลงเอกสารที่ลงนาม (การ์ด "แก้แบบฟอร์ม org
 * registration" หัวข้อ *แก้ไขเพิ่มเติม*)
 *
 * คืนเฉพาะช่องที่บัญชี**มีค่าจริง** — แบบเดียวกับ `lockedProfile()` ใน `routes/auth.ts`
 * ที่หน้า `/activate` ใช้ ThaID ไม่ส่ง claim `title` มา (`docs/07` §4.1) บัญชีที่เจ้าหน้าที่
 * ไม่ได้กรอกคำนำหน้าให้ตอนเชิญจึงยังไม่มีค่านี้ ถ้าล็อกตายตัวทั้งชุด คนกลุ่มนั้นจะกรอก
 * ฟอร์มไม่จบเลย เพราะ `submitSchema` บังคับ `contactPrefix`
 */
function contactFromAccount(account: ContactAccount | null) {
  const take = (value: string | null) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  };
  const phone = take(account?.phoneNumber ?? null);
  return {
    ...providedOnly({
      userPrefixTh: take(account?.prefixTh ?? null),
      userFirstnameTh: take(account?.firstnameTh ?? null),
      userLastnameTh: take(account?.lastnameTh ?? null),
      userEmail: take(account?.email ?? null),
      userPhoneNumber: phone,
    }),
    /**
     * เลขต่อเดินทางไปกับเบอร์ — บัญชีมีเบอร์เมื่อไร เลขต่อ (หรือการไม่มีเลขต่อ) ก็เป็นของ
     * บัญชีด้วย จึงอยู่นอก providedOnly(): null ที่นี่แปลว่า "เบอร์นี้ไม่มีเลขต่อ" และต้อง
     * ทับค่าที่ฟอร์มส่งมา ไม่ใช่ถูกกรองทิ้งแล้วปล่อยให้ snapshot เก็บเลขต่อที่ไม่ตรงกับบัญชี
     * บัญชีที่ยังไม่มีเบอร์ปล่อยทั้งคู่ให้ฟอร์มกรอก
     */
    ...(phone !== undefined
      ? { userPhoneNumberExtension: take(account?.phoneNumberExtension ?? null) ?? null }
      : {}),
  };
}

/**
 * บัญชีของผู้ประสานงานคนปัจจุบันของหน่วยงานเจ้าของคำขอ — `null` เมื่อคำขอไม่ได้อยู่ในมือหน่วยงาน
 * หรือที่นั่งว่าง
 *
 * เดิมอ่านจาก `request.createdBy` ซึ่งเป็นคนที่กดสร้างคำขอและเปลี่ยนไม่ได้อีก พอผู้ดูแลระบบ
 * เปลี่ยนตัวผู้ประสานงาน (ยุติบัญชีคนเดิม ปล่อยอีเมล เชิญคนใหม่) คนใหม่แก้คำขอได้ตาม `canEdit()`
 * แต่ส่วนที่ 3 ยังขึ้นชื่อคนเดิมกับอีเมล `released+…@invalid.local` ล็อกไว้แก้ไม่ได้ และการ
 * บันทึกร่างก็เขียนคนเดิมกลับลง snapshot ไปถึง A0 (Issue 261101-01) — คำขอเป็นของหน่วยงาน
 * ผู้ประสานงานจึงต้องเป็นคนที่นั่งที่นั่ง `ORGANIZATION_USER` ของหน่วยงานนั้นอยู่ตอนนี้ ซึ่งเป็น
 * คนเดียวกับที่ `canEdit()` ปล่อยให้แก้ (หนึ่งหน่วยงานมีได้คนเดียว — ดู `roleSeatTaken()`)
 *
 * **ไม่ถอยไปหา `createdBy`** เมื่อที่นั่งว่าง (คนเดิมถูกระงับ หรือยุติแล้วยังไม่มีคนใหม่) —
 * ถอยไปก็ได้อีเมลที่ถูกปล่อยกลับมาอีก `null` ทำให้ไม่มีช่องไหนถูกล็อกและหน้าจอแสดง snapshot
 *
 * อ่านเฉพาะตอนคำขอยังอยู่ในมือหน่วยงาน (DRAFT / RETURNED) คำขอที่นำส่งแล้วแสดง snapshot
 * ซึ่งคือสิ่งที่นำส่งจริงและพิมพ์ลง A0 แล้ว — ถ้าอ่านบัญชีต่อ การเปลี่ยนตัวระหว่างรอตรวจจะทำให้
 * หน้ารายละเอียดและ A0 ที่ render ใหม่ทุกครั้งที่เปิดอ่านเปลี่ยนชื่อผู้ยื่นไปเองทั้งที่ไม่มีใครแก้คำขอ
 */
async function contactAccount(request: { organizationId: string; status: RequestStatus }) {
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    return null;
  }
  const roleId = await roleIdByCode(prisma, ROLE_CODES.ORGANIZATION_USER);
  return prisma.userAccount.findFirst({
    where: {
      status: UserAccountStatus.ACTIVE,
      roleAssignments: {
        some: { roleId, organizationId: request.organizationId, ...activeAssignmentWhere() },
      },
    },
    select: CONTACT_ACCOUNT_SELECT,
  });
}

/**
 * ค่าของส่วนที่ 2 ที่บัญชีเป็นเจ้าของ — ว่างเปล่าจนกว่าผู้มีอำนาจฯ จะเปิดใช้งานบัญชี
 *
 * รูปเดียวกับ `contactFromAccount()`: คืนเฉพาะช่องที่บัญชีมีค่าจริง ผู้เรียก spread ทับ
 * snapshot ได้เลย (`PATCH /:id`) หรืออ่านเป็นค่าที่มาก่อน (`toApiShape()`)
 */
function approverFromAccount(account: { email: string; cid: string | null } | null) {
  return providedOnly({
    approverEmail: account?.email,
    approverCid: account?.cid ?? undefined,
  });
}

/**
 * รหัสหน่วยงานเป็นของระบบ ไม่ใช่ของผู้กรอก — คืนข้อความผิดพลาดถ้าฟอร์มพยายามเปลี่ยน
 *
 * เดิมช่อง "รหัสหน่วยงาน" บนฟอร์มแก้ได้ และค่าที่แก้ไหลลง snapshot ตรง ๆ ผลคือ
 * เจ้าหน้าที่หน่วยงานเปลี่ยนรหัสของหน่วยงานตัวเองเป็นอะไรก็ได้ ทั้งที่รหัสนี้เป็น
 * `@unique` ระดับตาราง เป็นสิ่งที่ `POST /api/admin/organizations` กำหนดไว้ล่วงหน้า
 * หรือ `nextOrganizationCode()` ออกให้ตามลำดับ และเป็นค่าที่เอกสาร A0 กับระบบอื่น
 * ใช้อ้างถึงหน่วยงานนี้ การให้ผู้ถูกตรวจสอบตั้งรหัสอ้างอิงของตัวเองได้ยังเปิดทางให้
 * ไปชนรหัสของหน่วยงานอื่น ซึ่งเดิมไปโผล่เป็น error ตอนอนุมัติขั้นสุดท้าย — คนละคน
 * คนละวันกับคนที่พิมพ์ผิด
 *
 * ตอบ 400 พร้อมบอกว่าทำไม แทนที่จะรับค่าแล้วทิ้งเงียบ ๆ เพราะแท็บที่เปิดค้างไว้ก่อน
 * การเปลี่ยนแปลงนี้ยังส่งช่องนั้นมาได้ และผู้ใช้ที่ตั้งใจแก้ต้องรู้ว่าค่าที่เขาพิมพ์
 * ไม่ได้ถูกบันทึก ค่าที่ส่งมา **ตรงกับของเดิม** ผ่านได้ตามปกติ ฟอร์มจึงยังส่งทั้งชุดได้
 */
function organizationCodeEdit(
  input: { organizationCode?: string },
  current: string | null | undefined,
): string | null {
  if (!input.organizationCode) return null;
  if (current && input.organizationCode === current) return null;
  return "รหัสหน่วยงานแก้ไขไม่ได้ — ระบบกำหนดให้อัตโนมัติ หากไม่ถูกต้องกรุณาแจ้งผู้ประสานงานของ BDI";
}

/**
 * ชื่อหน่วยงานตามที่ระบบมีอยู่ — null แปลว่าระบบยังไม่มีชื่อจริง ฟอร์มจึงเป็นคนกรอก
 *
 * ชื่อของหน่วยงานที่ BDI เปิดไว้ให้ล่วงหน้าเป็นข้อมูลของระบบ ไม่ใช่ของผู้กรอก — ฟอร์ม
 * ต้องแสดงชื่อนั้นและแก้ไม่ได้ (การ์ด "แก้แบบฟอร์ม org registration" ข้อ 1) มีสองกรณีที่
 * ยัง "ไม่มีชื่อจากระบบ" และผู้กรอกต้องเป็นคนตั้งเอง:
 *
 *   1. ผู้กรอกเป็นคนเปิดแถวหน่วยงานนั้นเอง (คำเชิญที่ไม่ผูกหน่วยงาน → POST /) — แถวนั้น
 *      `created_by` เป็นตัวผู้กรอก ส่วนหน่วยงานที่มาจากฝั่ง admin เป็น SYSTEM_USER_ID
 *   2. ชื่อยังเป็นชื่อชั่วคราวที่ระบบตั้งให้เอง (`หน่วยงานใหม่`)
 *
 * ทั้งสองกรณีตอบ null เหมือนกัน และเป็นเงื่อนไขเดียวกับที่ PATCH ใช้ตัดสินว่าจะให้ชื่อ
 * บนแถว master ตามฟอร์มไปด้วยหรือไม่ — ถ้าสองที่นี้ไม่ตรงกัน ช่องจะเปลี่ยนเป็นอ่าน
 * อย่างเดียวกลางคันหลังผู้ใช้กดบันทึกร่างครั้งแรก แล้วพิมพ์ผิดไว้ก็แก้ไม่ได้อีกเลย
 */
function systemOrganizationName(request: {
  createdBy: string;
  organization: { createdBy: string; nameTh: string };
}): string | null {
  if (nameOwnedByForm(request)) return null;
  return request.organization.nameTh === PLACEHOLDER_ORGANIZATION_NAME
    ? null
    : request.organization.nameTh;
}

/**
 * ฟอร์มเป็นเจ้าของชื่อหน่วยงานหรือไม่ — จริงเมื่อผู้สร้างคำขอเป็นคนเปิดแถวหน่วยงานนั้นเอง
 *
 * เป็นเงื่อนไข**ที่ไม่มีวันเปลี่ยน**ระหว่างที่ร่างถูกแก้ ต่างจาก "ชื่อบนแถว master ยังเป็น
 * placeholder อยู่ไหม" ซึ่งเปลี่ยนทันทีที่บันทึกร่างครั้งแรก ถ้าใช้อย่างหลังตัดสิน ช่องชื่อ
 * ของผู้ใช้ที่ได้คำเชิญแบบไม่ระบุหน่วยงาน (หน่วยงานเปล่าที่ระบบสร้างให้) จะกลายเป็นอ่าน
 * อย่างเดียวหลังกดบันทึกร่างครั้งแรก แล้วพิมพ์ผิดไว้ก็แก้ไม่ได้อีกเลย — เจอตอนทดสอบผ่านหน้าเว็บ
 *
 * ผลอีกด้านคือหน่วยงานเปล่าแบบนั้นจะยังชื่อ "หน่วยงานใหม่" บนแถว master จนกว่าคำขอจะได้รับ
 * อนุมัติขั้นสุดท้าย (ตอนนั้น snapshot จะถูกเขียนทับลง master อยู่แล้ว) — ตารางของเจ้าหน้าที่
 * อ่านชื่อจาก snapshot ก่อนเสมอ จึงไม่ได้รับผลกระทบ
 */
function nameOwnedByForm(request: {
  createdBy: string;
  organization: { createdBy: string };
}): boolean {
  return request.organization.createdBy === request.createdBy;
}

/**
 * ชื่อหน่วยงานที่ระบบมีอยู่แล้วแก้ผ่านฟอร์มไม่ได้ — คืนข้อความผิดพลาดถ้าฟอร์มพยายามเปลี่ยน
 *
 * เหตุผลและวิธีตอบเหมือน organizationCodeEdit() ทุกประการ: ค่าที่ส่งมาตรงกับของเดิม
 * ผ่านได้ตามปกติ (ฟอร์มจึงยังส่งทั้งชุดได้) ค่าที่ต่างออกไปตอบ 400 พร้อมบอกว่าทำไม
 * แทนที่จะรับแล้วทิ้งเงียบ ๆ
 */
function organizationNameEdit(
  input: { name?: string },
  current: string | null,
): string | null {
  if (!input.name || !current) return null;
  if (input.name === current) return null;
  return "ชื่อหน่วยงานแก้ไขไม่ได้ — ระบบดึงจากข้อมูลหน่วยงานที่ลงทะเบียนไว้ หากไม่ถูกต้องกรุณาแจ้งผู้ประสานงานของ BDI";
}

/**
 * แปลงกลับเป็นรูปที่ frontend และ zod ชุด submit เข้าใจ
 * คงชื่อฟิลด์เดิมไว้เพื่อไม่ให้ต้องแก้ฟอร์มทั้งหน้า
 */
async function toApiShape(request: RequestRow) {
  const systemName = systemOrganizationName(request);
  const contact = contactFromAccount(await contactAccount(request));
  const approver = approverFromAccount(await activatedApprover(prisma, request));
  const names = await resolveAddressNames(prisma, {
    provinceCode: request.organizationProvinceCode,
    districtCode: request.organizationDistrictCode,
    subDistrictCode: request.organizationSubdistrictCode,
  });

  return {
    id: request.id,
    requestNumber: request.requestNumber,
    status: request.status,
    organizationId: request.organizationId,
    organizationStatus: request.organization.status,
    // snapshot ของคำขอมาก่อน master — ผู้ใช้แก้รหัสในฟอร์มได้ และค่าจะไปทับ master ตอนอนุมัติ
    organizationCode: request.organizationCode ?? request.organization.organizationCode,

    /**
     * ชื่อหน่วยงานสลับกันกับรหัส: **master มาก่อน snapshot** เมื่อระบบเป็นเจ้าของชื่อ
     *
     * ฟอร์มแก้ชื่อไม่ได้แล้ว snapshot ที่ค้างอยู่จึงเป็นได้แค่ค่าที่เก่ากว่า (เช่น admin
     * แก้ชื่อหน่วยงานให้หลังจากเปิดร่างไว้แล้ว) การให้ค่าที่เก่ากว่าชนะเท่ากับพิมพ์ชื่อผิด
     * ลงเอกสาร A0 ที่ผู้มีอำนาจกำลังจะลงนาม
     */
    name: systemName ?? request.organizationNameTh,
    /** ช่องชื่อหน่วยงานเป็นแบบอ่านอย่างเดียวหรือไม่ — ฟอร์มใช้ตัดสินว่าจะส่ง `name` กลับมาไหม */
    nameLocked: systemName !== null,
    nameEn: request.organizationNameEn,
    organizationType: request.organizationType,
    addressLine: request.organizationAddressLine,
    road: request.organizationRoad,
    province: names.province,
    district: names.district,
    subdistrict: names.subdistrict,
    postalCode: request.organizationPostalCode,
    phone: request.organizationPhone,
    phoneExtension: request.organizationPhoneExtension,
    email: request.organizationEmail,
    websiteUrl: request.organizationWebsite,

    signatoryPrefix: request.approverPrefixTh,
    signatoryFirstName: request.approverFirstnameTh,
    signatoryLastName: request.approverLastnameTh,
    signatoryPosition: request.approverPositionTh,
    // เก็บลงคอลัมน์ตั้งแต่ต้นแต่ไม่เคยส่งกลับออกมา ฟอร์มจึงลืมค่าที่กรอกไว้ทุกครั้งที่โหลด
    // และ {{org_approver.department}} ในเอกสารก็ไม่มีค่าให้เติม
    signatoryDepartment: request.approverDepartmentTh,
    /**
     * อีเมลกับเลขบัตรของผู้มีอำนาจฯ: **บัญชีมาก่อน snapshot** เมื่อเขาเปิดใช้งานบัญชีแล้ว
     *
     * `generate-form` กับ `submit` ตรวจจากรูปนี้ แล้ว `approverConflict()` ก็ค้นบัญชีด้วย
     * ค่านี้ — ถ้าปล่อยให้ snapshot ที่เก็บตัวพิมพ์ต่างจากบัญชีชนะ บัญชีของคนเดิมจะค้น
     * ไม่เจอและถูกนับเป็น "คนอื่นนั่งที่นั่งอยู่" (การ์ด "BUG ส่งชื่อ approver ไม่ได้")
     */
    signatoryEmail: approver.approverEmail ?? request.approverEmail,
    signatoryNationalId: approver.approverCid ?? request.approverCid,
    signatoryPhone: request.approverPhoneNumber,
    signatoryPhoneExtension: request.approverPhoneNumberExtension,
    /**
     * ช่องไหนในส่วนที่ 2 เป็นแบบอ่านอย่างเดียว — ตัดสินที่นี่ที่เดียวเหมือน `contactLocked`
     * สองช่องล็อกพร้อมกันเสมอ (เป็นข้อเท็จจริงชุดเดียวกันของบัญชีที่ ThaID ยืนยันแล้ว)
     * แต่ส่งแยก key ให้หน้าเว็บอ่านทีละช่องได้แบบเดียวกับส่วนที่ 3
     */
    approverLocked: {
      email: approver.approverEmail !== undefined,
      nationalId: approver.approverCid !== undefined,
    },

    /**
     * ตัวตนของผู้กรอก: **บัญชีมาก่อน snapshot** เหมือนที่ชื่อหน่วยงานให้ master มาก่อน
     *
     * snapshot ที่ค้างอยู่เป็นได้แค่ค่าที่เก่ากว่า (ร่างที่เปิดไว้ก่อนที่ช่องเหล่านี้จะถูกล็อก
     * หรือเจ้าหน้าที่แก้ชื่อบนบัญชีให้หลังจากเปิดร่างแล้ว) การให้ค่าเก่าชนะเท่ากับพิมพ์ชื่อ
     * ผู้กรอกผิดลงเอกสาร A0 — `generate-form` กับ `submit` อ่านจากรูปนี้ทั้งคู่
     */
    contactPrefix: contact.userPrefixTh ?? request.userPrefixTh,
    contactFirstName: contact.userFirstnameTh ?? request.userFirstnameTh,
    contactLastName: contact.userLastnameTh ?? request.userLastnameTh,
    contactPosition: request.userPositionTh,
    contactDepartment: request.userDepartmentTh,
    contactNationalId: request.userCid,
    contactEmail: contact.userEmail ?? request.userEmail,
    contactPhone: contact.userPhoneNumber ?? request.userPhoneNumber,
    // ล็อกพร้อมเบอร์ (ดู contactFromAccount) — ไม่มี key แยกใน contactLocked ด้านล่าง
    contactPhoneExtension:
      contact.userPhoneNumber !== undefined
        ? (contact.userPhoneNumberExtension ?? null)
        : request.userPhoneNumberExtension,
    /**
     * ช่องไหนในส่วนที่ 3 เป็นแบบอ่านอย่างเดียว — ตัดสินที่นี่ที่เดียว หน้าเว็บแค่แสดงตาม
     * (แบบเดียวกับ `profileLocked` ของ `GET /api/auth/invitation`) ช่องที่บัญชียังไม่มีค่า
     * ยังกรอกได้และยังบังคับกรอก ไม่งั้นเจ้าของบัญชีที่ไม่มีคำนำหน้าจะนำส่งคำขอไม่ได้เลย
     */
    contactLocked: {
      prefix: contact.userPrefixTh !== undefined,
      firstName: contact.userFirstnameTh !== undefined,
      lastName: contact.userLastnameTh !== undefined,
      email: contact.userEmail !== undefined,
      phone: contact.userPhoneNumber !== undefined,
    },

    submittedAt: request.submittedAt,
    approvedAt: request.approvedAt,
    rejectedAt: request.rejectedAt,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
  };
}

// ---------------------------------------------------------------- helpers

/**
 * เปิดด่านนี้ไปแล้วจะมีคนทำไหม
 *
 * เดิมเป็น `pickAssignee()` ที่เลือกคนที่มี active task น้อยที่สุดมาใส่ `assigned_user_id`
 * ค่านั้นไม่เคยถูกใช้ตัดสินอะไรเลย — `canAction()` ดู role ล้วน ๆ, `lib/queue.ts` กรอง
 * "งานของฉัน" ด้วย role, และอีเมลแจ้งเตือนก็ส่งหาทุกคนที่ถือ role อยู่แล้ว (`bdiOfficerIds()`)
 * สิ่งเดียวที่มันทำได้จริงคือทำให้ไทม์ไลน์ขึ้นชื่อคนที่ไม่ได้เป็นคนกด — เกิดจริงบน production
 * 2026-09-04 จึงเหลือไว้แค่คำถามที่มันตอบได้จริง แล้วตอบด้วยการนับ ไม่ใช่ด้วยการเลือกคน
 *
 * เจ้าหน้าที่ BDI สังกัดหน่วยงาน BDI ตั้งแต่ 2026-08-16 — เดิม organization_id ของพวกเขา
 * เป็น NULL ผู้เรียกจึงส่ง `null` มาเพื่อหมายถึง "ฝั่ง BDI ไม่ผูกหน่วยงาน" ตอนนี้ตัวกรองนั้น
 * ไม่ตรงกับใครเลย ผลคือ submit ตอบ 503 no_reviewer ทั้งที่มีเจ้าหน้าที่อยู่ครบ
 * จึงต้องส่ง BDI_ORGANIZATION_ID มาแทน
 */
async function hasRoleHolder(roleCode: RoleCode, organizationId?: string | null): Promise<boolean> {
  return (await roleHolderId(prisma, roleCode, organizationId)) !== null;
}

/** คำนำหน้า ชื่อ นามสกุล ที่ต่อกันแล้ว ข้ามช่องที่ยังว่าง */
function fullName(prefix?: string | null, first?: string | null, last?: string | null): string {
  return [prefix, first, last].filter(Boolean).join(" ").trim();
}

/** ผู้ใช้เห็นคำขอนี้ได้ไหม */
/**
 * ใครแก้และนำส่งคำขอใบนี้ได้ — **คำขอเป็นของหน่วยงาน ไม่ใช่ของคนที่กดสร้าง**
 *
 * เดิมเกณฑ์คือ `request.createdBy === session.sub` ซึ่งทำให้งานติดตัวคนไป: ถ้าผู้ดำเนินการ
 * ย้ายหน่วยงานหรือถูกปิดบัญชี คำขอที่เขาสร้างไว้จะไม่มีใครแตะได้อีกเลย เพราะ `created_by`
 * เป็น NOT NULL ล้างไม่ได้ และคนที่ยังอยู่กับหน่วยงานก็ไม่ผ่านเกณฑ์นี้ — ขณะที่คนที่ย้าย
 * ออกไปแล้วยังแก้ของหน่วยงานเก่าได้อยู่ ซึ่งกลับด้านกับที่ควรเป็นทั้งสองทาง
 *
 * เปลี่ยนเป็น "เป็นผู้ดำเนินการที่ใช้งานอยู่ของหน่วยงานเจ้าของคำขอ" — งานจึงอยู่กับ
 * หน่วยงาน คนใหม่รับช่วงต่อได้ทันที และคนที่ย้ายออกก็หลุดจากงานเก่าโดยอัตโนมัติ
 * เพราะ `session.organizationId` คำนวณใหม่จาก role assignment ทุก request
 */
function canEdit(
  session: { roles: RoleCode[]; organizationId: string | null },
  request: { organizationId: string },
): boolean {
  return (
    session.organizationId === request.organizationId &&
    session.roles.includes(ROLE_CODES.ORGANIZATION_USER)
  );
}

function canView(
  session: { sub: string; roles: RoleCode[]; organizationId: string | null; email: string },
  request: { createdBy: string; organizationId: string; approverEmail: string | null },
): boolean {
  if (seesAllRequests(session.roles)) return true;
  if (session.organizationId === request.organizationId) return true;
  /**
   * ผู้มีอำนาจที่ยังไม่มี role — ถูกเชิญมาลงนามแต่ยังไม่ได้เปิดใช้งานบัญชี จึงยังไม่มี
   * assignment ให้ `session.organizationId` คำนวณจาก อีเมลบนคำขอเป็นทางเดียวที่เหลือ
   */
  return request.approverEmail?.toLowerCase() === session.email.toLowerCase();
}

/** สถานะของคำขอต้องตรงกับที่ derive จาก review_task เสมอ */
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
  return tx.organizationRegistrationRequest.update({
    where: { id: request.id },
    data: { status, updatedBy: SYSTEM_USER_ID },
  });
}

// ---------------------------------------------------------------- list

/**
 * ขอบเขตที่ผู้ใช้คนนี้มองเห็น — คืนเป็น clause เดียวเสมอ เพื่อให้ผู้เรียกเอาไป push
 * เข้า AND[] ได้โดยไม่ต้องรู้ว่าข้างในเป็น OR หรือไม่
 *
 * เดิม inline อยู่ในตัว handler และเขียนลง `where.OR` ตรง ๆ ซึ่งชนกับ `where.OR`
 * ของตัวกรองอื่นได้ทันทีที่มีตัวกรองที่สองที่เป็น OR — ซึ่งตัวกรองด่านคือตัวนั้น
 */
function visibilityFilter(session: {
  sub: string;
  roles: RoleCode[];
  organizationId: string | null;
  email: string;
}): Prisma.OrganizationRegistrationRequestWhereInput {
  if (seesAllRequests(session.roles)) return {};
  return {
    OR: [
      { createdBy: session.sub },
      ...(session.organizationId ? [{ organizationId: session.organizationId }] : []),
      { approverEmail: { equals: session.email, mode: "insensitive" as const } },
    ],
  };
}

/** ช่องที่การค้นหาไล่ดู */
const searchFilter = (search: string): Prisma.OrganizationRegistrationRequestWhereInput => ({
  OR: [
    { organizationNameTh: { contains: search, mode: "insensitive" } },
    { requestNumber: { contains: search, mode: "insensitive" } },
    { userEmail: { contains: search, mode: "insensitive" } },
    { approverEmail: { contains: search, mode: "insensitive" } },
  ],
});

/**
 * เงื่อนไขพื้นฐานของทั้งหน้ารายการและตัวเลขสรุป — เห็นอะไรได้ + ค้นหาอะไรอยู่
 *
 * ทุกตัวกรองเป็น **หนึ่ง element ของ AND[]** ไม่มีใครเขียนทับ where.OR / where.AND
 * ของใคร นี่คือกติกาการประกอบเงื่อนไขเพียงข้อเดียวของไฟล์นี้ และเป็นเหตุผลที่
 * ตัวกรองสองตัวที่ต่างจำกัด `id` (เช่นผู้เชี่ยวชาญที่กดแท็บ "ที่ต้องดำเนินการ")
 * ตัดกันถูกต้อง แทนที่จะเงียบ ๆ ทิ้งไปข้างหนึ่ง
 */
function baseFilters(
  session: { sub: string; roles: RoleCode[]; organizationId: string | null; email: string },
  q?: string,
): Prisma.OrganizationRegistrationRequestWhereInput[] {
  const and: Prisma.OrganizationRegistrationRequestWhereInput[] = [visibilityFilter(session)];
  // `?q=a&q=b` มาถึงเป็น array ทั้งที่ชนิดบอกว่า string — เดิม .trim() ของ array โยน error แล้วตอบ 500 (bug scan ข้อ 29)
  if (typeof q === "string" && q.trim()) and.push(searchFilter(q.trim()));
  return and;
}

organizationRouter.get("/", async (req, res) => {
  const session = req.session!;
  const { status, stage, scope, sort, q } = req.query as {
    status?: string;
    stage?: string;
    scope?: string;
    sort?: string;
    q?: string;
  };

  const and = baseFilters(session, q);

  /**
   * `stage` คือชื่อใหม่ `status` คือชื่อเดิม — รวมเป็นชุดเดียวกันแล้ว OR กัน
   * ไม่ใช่ AND กัน ลิงก์เก่า `?status=SUBMITTED,UNDER_REVIEW` จึงยังทำงาน และคนที่
   * มาจากลิงก์นั้นแล้วกดเม็ดกรองใหม่ก็ไม่ได้ผลลัพธ์ศูนย์แถวจากเงื่อนไขที่ขัดกันเอง
   */
  const tokens = [...parseFilterTokens(status), ...parseFilterTokens(stage)];
  const stageClause = await nodeWhere(prisma, SUBJECT, [...new Set(tokens)]);
  if (stageClause) and.push(stageClause);

  // แท็บ "ที่ต้องดำเนินการ" — ด่านที่ตำแหน่งของผู้เรียกเป็นคนทำ
  if (scope === "mine") {
    const mine = await nodeWhere(prisma, SUBJECT, myNodeKeys(SUBJECT, session.roles));
    /**
     * ผู้มีอำนาจกระทำการแทนที่ยังไม่ถูกผูก role แต่ถูกระบุชื่อไว้ในคำขอก็ปิดด่าน
     * ORGANIZATION_APPROVAL ได้ (ดู canAction ใน POST /:id/review) — คิวของเขา
     * จึงต้องรวมใบนั้นด้วย ไม่งั้นคนที่ถูกเชิญมาเซ็นโดยเฉพาะเปิดมาแล้วเห็นคิวว่าง
     */
    const asNamedApprover = {
      approverEmail: { equals: session.email, mode: "insensitive" as const },
      id: { in: await requestIdsAtStage(prisma, SUBJECT, ["ORGANIZATION_APPROVAL"]) },
    };
    and.push({ OR: mine ? [mine, asNamedApprover] : [asNamedApprover] });
  }

  const where: Prisma.OrganizationRegistrationRequestWhereInput = { AND: and };
  const paging = parsePaging(req.query);

  const [requests, total] = await prisma.$transaction([
    prisma.organizationRegistrationRequest.findMany({
      where,
      orderBy: listOrderBy(parseSort(sort)),
      skip: paging.skip,
      take: paging.take,
      select: {
        id: true,
        requestNumber: true,
        status: true,
        organizationNameTh: true,
        userEmail: true,
        userPrefixTh: true,
        userFirstnameTh: true,
        userLastnameTh: true,
        submittedAt: true,
        createdAt: true,
        updatedAt: true,
        organizationId: true,
        createdBy: true,
        organizationCode: true,
        organization: { select: { organizationCode: true } },
      },
    }),
    prisma.organizationRegistrationRequest.count({ where }),
  ]);

  /**
   * ด่านที่แต่ละคำขอค้างอยู่ — badge บนหน้าจอใช้ค่านี้แทน PENDING_* ที่หายไปจาก status
   *
   * ดึงประวัติทั้งหมด ไม่ใช่เฉพาะแถวที่ยัง active เพราะคอลัมน์ความคืบหน้าต้องรู้ว่าผ่านมาแล้ว
   * กี่ด่าน แถวที่ active ก็คัดออกมาจากชุดเดียวกันนี้ ไม่ต้องยิง query เพิ่ม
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
    },
  });
  const stageBySubject = new Map(
    tasks
      .filter(
        (t) =>
          t.status === ReviewTaskStatus.PENDING || t.status === ReviewTaskStatus.IN_PROGRESS,
      )
      .map((t) => [t.subjectId, t]),
  );
  const progressBySubject = summariseMany({ subjectType: SUBJECT, requests, tasks });

  /**
   * ชื่อหน่วยงานและชื่อผู้ยื่นในตารางต้องไม่ว่าง
   *
   * ทั้งสองคอลัมน์เคยอ่านจาก **snapshot ของคำขอ** อย่างเดียว ซึ่งยังเป็น null ทั้งแถวจนกว่า
   * ผู้ใช้จะเริ่มกรอกฟอร์ม คำขอฉบับร่างที่ระบบเตรียมไว้ให้ผู้ที่เพิ่งรับคำเชิญจึงขึ้นเป็น
   * ช่องว่างกับ "—" ในตารางของเจ้าหน้าที่ อ่านไม่ออกว่าเป็นของใคร
   * จึงถอยไปใช้ชื่อหน่วยงานจริงกับบัญชีผู้สร้างเมื่อ snapshot ยังว่าง
   */
  const organizations = new Map(
    (
      await prisma.organization.findMany({
        where: { id: { in: [...new Set(requests.map((r) => r.organizationId))] } },
        select: { id: true, nameTh: true },
      })
    ).map((o) => [o.id, o.nameTh]),
  );
  const creators = new Map(
    (
      await prisma.userAccount.findMany({
        where: { id: { in: [...new Set(requests.map((r) => r.createdBy))] } },
        select: { id: true, email: true, prefixTh: true, firstnameTh: true, lastnameTh: true },
      })
    ).map((u) => [u.id, u]),
  );

  res.json({
    organizations: requests.map((r) => {
      const creator = creators.get(r.createdBy);
      return {
        id: r.id,
        requestNumber: r.requestNumber,
        name: r.organizationNameTh ?? organizations.get(r.organizationId) ?? null,
        status: r.status,
        currentTaskType: stageBySubject.get(r.id)?.taskType ?? null,
        currentRound: stageBySubject.get(r.id)?.roundNumber ?? null,
        progress: progressBySubject.get(r.id) ?? null,
        submittedAt: r.submittedAt,
        createdAt: r.createdAt,
        // หน้ารายการใช้บอก "อัปเดตล่าสุด" ในกล่องรายละเอียดที่ขึ้นตอนชี้เมาส์
        updatedAt: r.updatedAt,
        organizationId: r.organizationId,
        // รหัสของคำขอมาก่อน — คำขอที่ยังไม่อนุมัติอาจถือรหัสที่ต่างจากหน่วยงานตั้งต้น
        organizationCode: r.organizationCode ?? r.organization?.organizationCode ?? null,
        createdBy: {
          email: r.userEmail ?? creator?.email ?? "",
          prefix: r.userPrefixTh ?? creator?.prefixTh ?? null,
          firstName: r.userFirstnameTh ?? creator?.firstnameTh ?? null,
          lastName: r.userLastnameTh ?? creator?.lastnameTh ?? null,
        },
      };
    }),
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
 * ต้องประกาศไว้ **เหนือ GET /:id** ไม่งั้น /summary จะถูกจับเป็น id แล้ว Prisma ตอบ 500
 */
organizationRouter.get("/summary", async (req, res) => {
  const session = req.session!;
  const { q } = req.query as { q?: string };
  const where: Prisma.OrganizationRegistrationRequestWhereInput = {
    AND: baseFilters(session, q),
  };

  const counts = await journeySummary({
    db: prisma,
    subjectType: SUBJECT,
    roles: session.roles,
    countAll: () => prisma.organizationRegistrationRequest.count({ where }),
    groupByStatus: () =>
      prisma.organizationRegistrationRequest
        .groupBy({ by: ["status"], where, _count: { _all: true } })
        .then((rows) => rows.map((r) => ({ status: r.status, _count: r._count }))),
    inflightIds: () =>
      prisma.organizationRegistrationRequest
        .findMany({
          where: {
            AND: [
              where,
              { status: { in: [RequestStatus.SUBMITTED, RequestStatus.UNDER_REVIEW] } },
            ],
          },
          select: { id: true },
        })
        .then((rows) => rows.map((r) => r.id)),
  });

  res.json(counts);
});

// ---------------------------------------------------------------- create draft

organizationRouter.post("/", async (req, res) => {
  const session = req.session!;
  if (isBdiStaff(session.roles)) {
    res.status(403).json({ error: "forbidden", message: "บัญชีฝั่ง BDI ไม่สามารถสร้างหน่วยงานได้" });
    return;
  }

  /**
   * คำขอจดทะเบียนเปิดได้เฉพาะ **ผู้ประสานงานของหน่วยงาน (ORGANIZATION_USER) ที่มีหน่วยงานแล้ว**
   * (ตัดสินใจ 2026-09-30) และเปิดให้หน่วยงานของตัวเองเท่านั้น — ไม่มีใครสร้างหน่วยงานใหม่ผ่าน
   * เส้นทางนี้อีกแล้ว
   *
   * หน่วยงานเกิดจากผู้ดูแลระบบเท่านั้น (`POST /api/admin/organizations`) แล้วเชิญผู้ประสานงาน
   * พร้อมหน่วยงาน (`POST /api/admin/invitations` บังคับ organizationId ให้ role ระดับหน่วยงาน)
   * ส่วนผู้มีอำนาจกระทำการแทนถูกเชิญผ่านคำขอจดทะเบียนของผู้ประสานงาน และมีหน้าที่ลงนาม
   * ไม่ใช่กรอกคำขอ บัญชีฝั่ง BDI ก็ไม่มีเหตุต้องมีหน่วยงานของตัวเอง
   *
   * เดิมผู้ใช้ที่ไม่มีหน่วยงานได้หน่วยงานใหม่ของตัวเองจากเส้นทางนี้ ทางนั้นคือทางที่บัญชีที่ถูก
   * แทนที่เคยเปิดหน่วยงานซ้ำทับของเดิมที่อนุมัติไปแล้ว (main 2026-08-24 — ดู
   * `removedFromOrganization()` ใน routes/auth.ts) และคำเชิญทุกแบบในวันนี้มีหน่วยงานติดมา
   * อยู่แล้ว จึงไม่เหลือใครที่ควรใช้ทางนั้น
   */
  if (!session.organizationId || !session.roles.includes(ROLE_CODES.ORGANIZATION_USER)) {
    res.status(403).json({
      error: "no_organization",
      message:
        "เฉพาะผู้ประสานงานของหน่วยงานที่ได้รับมอบหมายหน่วยงานแล้วจึงยื่นคำขอจดทะเบียนหน่วยงานได้ — กรุณาติดต่อผู้ดูแลระบบ BDI",
    });
    return;
  }
  const organizationId = session.organizationId;

  /**
   * หน่วยงานที่เปิดใช้งานแล้วยื่นคำขอจดทะเบียนอีกไม่ได้ (ตัดสินใจ 2026-09-13 — การ์ด
   * "แก้เรื่อง invite org user เพิ่ม": หนึ่งหน่วยงาน หนึ่งผู้ดำเนินการ หนึ่งผู้มีอำนาจอนุมัติ)
   *
   * คำขอจดทะเบียนคือทางที่หน่วยงานตั้งผู้มีอำนาจอนุมัติของตัวเอง ถ้ายื่นซ้ำได้หลังเปิดใช้งาน
   * ใบที่สองที่กรอกคนละคนจะกลายเป็นทางเปลี่ยนตัวผู้มีอำนาจฯ ที่ไม่ผ่านใครเลย — ก่อนหน้านี้
   * คนเดิมถูกถอน role ตอนผู้ประสานงานของ BDI กดผ่านด่านแรก ซึ่งเป็น "เชิญแล้วคนเก่าโดนเตะ"
   * แบบเดียวกับที่การ์ดสั่งให้เอาออก การเปลี่ยนตัวหลังเปิดใช้งานเป็นงานของ BDI ผ่าน admin API
   * (ระงับ/ยุติคนเดิม แล้วเชิญคนใหม่) หน้าแรกไม่แสดงปุ่มนี้ให้หน่วยงานที่ ACTIVE อยู่แล้ว
   * ตรงนี้คือกฎจริงสำหรับคนที่ยิง API ตรง
   */
  const organization = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!organization) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานของคุณ" });
    return;
  }
  if (organization.status === OrganizationStatus.ACTIVE) {
    res.status(409).json({
      error: "organization_active",
      message:
        "หน่วยงานของคุณเปิดใช้งานแล้ว จึงไม่ต้องยื่นคำขอจดทะเบียนอีก — " +
        "หากต้องการเปลี่ยนผู้ดำเนินการหรือผู้มีอำนาจอนุมัติของหน่วยงาน กรุณาติดต่อผู้ประสานงานของ BDI",
    });
    return;
  }
  /**
   * หน่วยงานที่ผู้ดูแลระบบระงับหรือยุติไว้ (`POST /api/admin/organizations/:id/{suspend,deactivate}`) เปิดคำขอใหม่ไม่ได้
   * — ไม่งั้นคำขอที่ผ่านด่านสุดท้ายจะตั้งหน่วยงานกลับเป็น ACTIVE เอง ซึ่งเท่ากับยกเลิกการระงับโดยไม่มีผู้ดูแลคนไหนสั่ง
   */
  if (organization.status !== OrganizationStatus.PENDING_REGISTRATION) {
    res.status(409).json({
      error: "organization_inactive",
      message:
        "หน่วยงานของคุณถูกระงับหรือยุติการใช้งาน จึงยื่นคำขอจดทะเบียนไม่ได้ — กรุณาติดต่อผู้ดูแลระบบ BDI",
    });
    return;
  }

  /**
   * คำขอที่ยังไม่จบ นับทั้งของที่ตัวเองสร้างและของหน่วยงานที่ตัวเองสังกัด
   *
   * ข้อหลังจำเป็นตั้งแต่มีคำเชิญที่ผูก `organization_id` มาให้: ผู้ใช้คนที่สองของหน่วยงาน
   * (เช่นผู้มีอำนาจลงนาม) ไม่ได้เป็นคนสร้างคำขอ ถ้าดูแค่ `createdBy` เขาจะได้คำขอใบใหม่
   * พร้อมหน่วยงานใหม่ทั้งที่หน่วยงานของเขามีอยู่แล้ว
   */
  const existing = await prisma.organizationRegistrationRequest.findFirst({
    where: {
      status: { notIn: [RequestStatus.APPROVED, RequestStatus.REJECTED, RequestStatus.CANCELLED] },
      OR: [{ createdBy: session.sub }, { organizationId }],
    },
  });
  if (existing) {
    // requestId ไม่ใช่ id ของหน่วยงาน — `:id` ทุกเส้นทางของ router นี้คือ id ของคำขอ
    res.status(409).json({ error: "exists", requestId: existing.id, message: "คุณมีคำขออยู่แล้ว" });
    return;
  }

  const parsed = draftSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  const snapshot = await toRequestData(parsed.data);

  /**
   * เปิดคำขอให้หน่วยงานของผู้ใช้ แล้วเติมฟอร์มด้วยสิ่งที่ admin บันทึกไว้
   * (การ์ด "Admin Prefill Organization Form" ข้อ 4)
   *
   * คัดลอกตอนนี้ ไม่ใช่ตอนออกคำเชิญ เพื่อให้ได้ค่าล่าสุดที่ admin แก้ไว้จนถึงวินาทีนี้
   */
  const codeEdit = organizationCodeEdit(parsed.data, organization.organizationCode);
  if (codeEdit) {
    res.status(400).json({ error: "validation", fields: { organizationCode: codeEdit } });
    return;
  }

  const nameEdit = organizationNameEdit(
    parsed.data,
    systemOrganizationName({ createdBy: session.sub, organization }),
  );
  if (nameEdit) {
    res.status(400).json({ error: "validation", fields: { name: nameEdit } });
    return;
  }

  const account = await prisma.userAccount.findUnique({ where: { id: session.sub } });
  const prefilled = await prisma.organizationRegistrationRequest.create({
    data: {
      requestNumber: await nextOrganizationRequestNumber(prisma),
      organizationId: organization.id,
      status: RequestStatus.DRAFT,
      ...prefillFromOrganization(organization),
      userCid: account?.cid ?? undefined,
      // ค่าที่ส่งมากับ body (ถ้ามี) ชนะค่าที่คัดลอกมา
      ...providedOnly(snapshot),
      /**
       * ...ยกเว้นตัวตนของผู้กรอก ซึ่งเป็นของบัญชีที่ ThaID ยืนยันมาแล้ว จึงมาทีหลังสุด
       * เพื่อทับค่าจาก body — นี่คือจุดที่ "ห้ามผู้ใช้แก้" ถูกบังคับ ไม่ใช่ `disabled`
       * บนหน้าเว็บ ซึ่งยิง API ตรงข้ามได้เสมอ
       */
      ...contactFromAccount(account),
      createdBy: session.sub,
      updatedBy: session.sub,
    },
    include: { organization: true },
  });

  /**
   * เปิดคำขอใบใหม่ ไม่ใช่แก้หน่วยงาน — แถวหน่วยงานไม่ถูกแตะเลย (เดิมเขียนเป็น ORGANIZATION_UPDATED)
   *
   * ทางนี้เหลือทางเดียวของ route ตั้งแต่ 2026-09-30: ทางที่ผู้ใช้ไม่มีหน่วยงานได้หน่วยงานใหม่
   * (`ORGANIZATION_CREATED` `created_via: WEB_FORM` → `REQUEST_CREATED` → `ROLE_ASSIGNED`
   * `assigned_via: ORGANIZATION_CREATED`) ถูกถอดไปพร้อมกฎนั้น แถวทั้งสามแบบจึงไม่เกิดจากที่นี่อีก
   * ส่วน 403 `no_organization` ข้างบนไม่มีแถว เหมือนการปฏิเสธ 4xx อื่นของเส้นทางธุรกิจ (docs/21)
   */
  await logAudit({
    action: AuditAction.REQUEST_CREATED,
    subjectType: AuditSubject.ORGANIZATION_REGISTRATION_REQUEST,
    subjectId: prefilled.id,
    organizationId: organization.id,
    after: { requestNumber: prefilled.requestNumber, name: prefilled.organizationNameTh },
    metadata: {
      prefilled_from: "ADMIN_ORGANIZATION",
      organization_code: organization.organizationCode,
    },
  });

  res.status(201).json({ organization: await toApiShape(prefilled) });
});

// ---------------------------------------------------------------- detail

/**
 * `:id` ของ router นี้คือ id ของ **คำขอจดทะเบียน** เสมอ — แต่สิ่งเดียวที่ session ถืออยู่
 * คือ id ของ **หน่วยงาน** เมนู "หน่วยงานของฉัน" กับลิงก์บนหน้าแรกจึงประกอบ URL จาก id
 * ของหน่วยงาน และได้ "ไม่พบหน่วยงานนี้" ทุกครั้งที่กด (ผู้ใช้หน่วยงานทุกคน ทุกหน้า)
 *
 * หน้ารายละเอียดจึงรับได้ทั้งสอง id: ถ้าไม่ใช่คำขอ ให้ตีความว่าเป็นหน่วยงาน แล้วเปิด
 * คำขอล่าสุดของหน่วยงานนั้น สิ่งที่ตอบกลับยังเป็นคำขอเสมอ (`id` ในผลลัพธ์คือ id ของคำขอ)
 * ลิงก์ "แก้ไข"/"ตรวจสอบ" ที่หน้านั้นสร้างต่อจึงชี้ถูกที่อยู่แล้ว และการตรวจสิทธิ์
 * ยังเป็น `canView` ตัวเดิมบนคำขอที่หาเจอ ไม่ได้เปิดช่องให้ใครเห็นเพิ่ม
 */
/**
 * คำขอลงทะเบียนที่อนุมัติแล้วของหน่วยงาน ในรูปที่ `agreementPdf()` ใช้
 *
 * การลงนามเอกสารกฎหมายเวอร์ชันใหม่ (lib/legal-reacceptance.ts) เติม A0 ด้วยข้อมูลชุดเดียวกับตอนลงทะเบียน
 * อยู่ที่นี่เพราะ `toApiShape()` เป็นของไฟล์นี้ — สำเนารูปของข้อมูลชุดที่สองจะหลุดกันเมื่อเพิ่มคอลัมน์
 */
export async function approvedAgreementRequest(organizationId: string) {
  const request = await prisma.organizationRegistrationRequest.findFirst({
    where: { organizationId, status: RequestStatus.APPROVED },
    include: { organization: true },
    orderBy: { approvedAt: "desc" },
  });
  return request ? toApiShape(request) : null;
}

/** ข้อมูลของคำขอลงทะเบียนใบหนึ่งในรูปที่เอกสารใช้ — สำหรับสคริปต์ `backfill:signed-document-values` */
export async function agreementRequestById(requestId: string) {
  const request = await prisma.organizationRegistrationRequest.findUnique({
    where: { id: requestId },
    include: { organization: true },
  });
  return request ? toApiShape(request) : null;
}

/**
 * ข้อมูลที่เอกสารเวอร์ชันใหม่จะพิมพ์ **ณ ตอนนี้** สำหรับงานลงนามเวอร์ชันใหม่ (ORGANIZATION_LEGAL_APPROVAL)
 *
 * คำขอลงทะเบียนเป็นข้อมูล ณ ตอนลงทะเบียน — หลังจากนั้นหน่วยงานเปลี่ยนชื่อ ที่อยู่ และผู้มีอำนาจได้ เวอร์ชันใหม่ต้องพิมพ์ของปัจจุบัน:
 * ข้อมูลหน่วยงานจากแถว organization (ที่ผู้ดูแลแก้ได้หลังเปิดใช้งาน) และผู้มีอำนาจจากบัญชีของคนที่ลงนาม
 * (`approverAccountId`) หรือผู้มีอำนาจที่ยังใช้งานอยู่ของหน่วยงานเมื่อยังไม่มีใครลงนาม (ตัวอย่างในกล่องลงนาม)
 * ค่าเหล่านี้ถูกเก็บตอนกดลงนาม (`legal.document_snapshot`) เปลี่ยนภายหลังก็ไม่กระทบเอกสารที่ลงนามแล้ว
 */
export async function currentAgreementRequest(organizationId: string, approverAccountId: string | null) {
  const base = await approvedAgreementRequest(organizationId);
  if (!base) return null;
  const organization = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!organization) return base;
  const names = await resolveAddressNames(prisma, {
    provinceCode: organization.provinceCode,
    districtCode: organization.districtCode,
    subDistrictCode: organization.subDistrictCode,
  });
  const approverRole = await roleIdByCode(prisma, ROLE_CODES.ORGANIZATION_APPROVER);
  const approver = await prisma.userAccount.findFirst({
    where: approverAccountId
      ? { id: approverAccountId }
      : {
          status: UserAccountStatus.ACTIVE,
          roleAssignments: { some: { roleId: approverRole, organizationId, ...activeAssignmentWhere() } },
        },
    orderBy: { activatedAt: "asc" },
    select: {
      prefixTh: true,
      firstnameTh: true,
      lastnameTh: true,
      positionTh: true,
      departmentTh: true,
      email: true,
      phoneNumber: true,
      phoneNumberExtension: true,
      cid: true,
    },
  });
  return {
    ...base,
    organizationCode: organization.organizationCode,
    name: organization.nameTh,
    nameEn: organization.nameEn,
    organizationType: organization.organizationType,
    addressLine: organization.addressLine,
    road: organization.road,
    province: names.province,
    district: names.district,
    subdistrict: names.subdistrict,
    postalCode: organization.postalCode,
    phone: organization.phone,
    phoneExtension: organization.phoneExtension,
    email: organization.email,
    websiteUrl: organization.websiteUrl,
    ...(approver
      ? {
          signatoryPrefix: approver.prefixTh,
          signatoryFirstName: approver.firstnameTh,
          signatoryLastName: approver.lastnameTh,
          signatoryPosition: approver.positionTh,
          signatoryDepartment: approver.departmentTh,
          signatoryEmail: approver.email,
          signatoryPhone: approver.phoneNumber,
          signatoryPhoneExtension: approver.phoneNumberExtension,
          signatoryNationalId: approver.cid,
        }
      : {}),
  };
}

async function findRequestByRequestOrOrganizationId(id: string) {
  const byRequest = await prisma.organizationRegistrationRequest.findUnique({
    where: { id },
    include: { organization: true },
  });
  if (byRequest) return byRequest;
  return prisma.organizationRegistrationRequest.findFirst({
    where: { organizationId: id },
    include: { organization: true },
    orderBy: { createdAt: "desc" },
  });
}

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
organizationRouter.get("/:id/state", async (req, res) => {
  const session = req.session!;
  /**
   * อ่านแถวเดียวแบบ select เจาะจง ไม่ใช่ `findRequestByRequestOrOrganizationId()`
   *
   * ตัวนั้นยอมให้ `:id` เป็น id ของหน่วยงานด้วย ซึ่งต้องค้นสองรอบทุกครั้งที่ไม่ตรง —
   * หน้าจอ poll ด้วย id ของ *คำขอ* ที่ได้จาก payload ตัวเต็มมาแล้ว จึงไม่ต้องเผื่อกรณีนั้น
   */
  const request = await prisma.organizationRegistrationRequest.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      status: true,
      updatedAt: true,
      createdBy: true,
      organizationId: true,
      approverEmail: true,
      organization: { select: { status: true } },
    },
  });
  if (!request || !canView(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานนี้" });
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

organizationRouter.get("/:id", async (req, res) => {
  const session = req.session!;
  const request = await findRequestByRequestOrOrganizationId(req.params.id);
  if (!request || !canView(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานนี้" });
    return;
  }

  const [attachments, tasks, active, creator] = await Promise.all([
    activeAttachments(prisma, AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST, request.id),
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

  // เหตุผลที่ผู้ตรวจส่งกลับ — หน้าฟอร์มมีกล่องแดงรออ่านช่องนี้อยู่ แต่ไม่เคยมีใครส่งให้
  // (ปัญหาเดียวกันกับฝั่งชุดข้อมูล) ผู้ใช้ที่ถูกส่งกลับจึงไม่เห็นว่าต้องแก้อะไร
  const lastReturned = [...tasks].reverse().find((t) => t.result === ReviewResult.RETURNED);
  const revisionNote =
    request.status === RequestStatus.RETURNED ? (lastReturned?.resultComment ?? null) : null;

  /**
   * ปุ่ม "ยกเลิกผลการตรวจสอบ" ของผู้ประสานงานของ BDI กดไม่ได้เพราะอะไร — null คือกดได้
   *
   * ถามฟังก์ชันเดียวกับที่ `POST /:id/review` ใช้ปฏิเสธจริง ไม่ใช่กฎที่หน้าจอเขียนซ้ำเอง
   * ถ้าคัดลอกเงื่อนไขไปไว้ฝั่ง frontend สองที่จะหลุดกันวันที่กฎเปลี่ยน แล้วปุ่มจะกดได้ทั้งที่
   * API ปฏิเสธ (หรือหายไปทั้งที่ยังกดได้) — แบบเดียวกับ `progress` ที่หน้าจอ "ถูกบอก"
   * ลำดับด่านมา ไม่ได้รู้เอง
   *
   * ผู้ใช้ที่ไม่ได้ถือ `BDI_OFFICER` ก็ได้ข้อความติดมาด้วย แต่ไม่มีหน้าจอไหนแสดงมัน — การ์ด
   * ที่มีปุ่มนี้ขึ้นเฉพาะผู้ประสานงานของ BDI ที่ด่าน `ORGANIZATION_APPROVAL` และสองข้อแรกของ
   * `recallRefusal()` ตัดจบก่อนแตะฐานข้อมูล คนอื่นจึงไม่จ่ายค่า query เพิ่มสักครั้ง
   */
  const recallBlockedReason = active
    ? ((await recallRefusal(session, active, request))?.message ?? null)
    : null;

  /**
   * ป้าย "เอกสารมีการเปลี่ยนแปลง ต้องอนุมัติใหม่อีกครั้ง" — ด่านของผู้มีอำนาจของหน่วยงานเปิดอยู่ หลังด่าน BDI ถูกปิด
   * เพราะเอกสารกฎหมายเปลี่ยน (lib/legal-reacceptance.ts) ด่านถัดไปผ่านแล้วป้ายก็หายเอง
   */
  // เฉพาะเมื่อด่านที่อยู่ก่อนด่านนี้พอดีคือด่าน BDI ที่ถูกปิดเพราะเอกสารเปลี่ยน — แถวแบบนั้นจากรอบก่อน ๆ ไม่นับ
  // ไม่งั้นคำขอที่เคยถูกย้อนครั้งหนึ่งจะขึ้นป้ายนี้ทุกรอบที่ผู้มีอำนาจต้องลงนาม แม้รอบนั้นไม่มีเอกสารเปลี่ยน (bug scan ข้อ 54)
  const gateBefore =
    active?.taskType === ReviewTaskType.ORGANIZATION_APPROVAL
      ? await prisma.reviewTask.findFirst({
          where: { subjectType: SUBJECT, subjectId: request.id, sequenceNumber: { lt: active.sequenceNumber } },
          orderBy: { sequenceNumber: "desc" },
          select: { taskType: true, status: true, cancellationReason: true },
        })
      : null;
  const legalDocsChanged =
    gateBefore?.taskType === ReviewTaskType.BDI_FINAL_APPROVAL &&
    gateBefore.status === "CANCELLED" &&
    gateBefore.cancellationReason === REGISTRATION_REOPEN_REASON;

  res.json({
    organization: {
      ...(await toApiShape(request)),
      revisionNote,
      legalDocsChanged,
      // หน้ารายละเอียดเขียนว่า "ยื่นโดย <ชื่อ>" และใช้ id ตัดสินว่าเป็นเจ้าของคำขอไหม
      // ตกหล่นไปตอนย้ายสคีมา เหลือแต่ createdBy ที่เป็น uuid เปล่า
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
      recallBlockedReason,
      // ค่าเดียวกับที่ GET /:id/state คืน — หน้าจอเทียบสองค่านี้เพื่อรู้ว่าที่ถืออยู่เก่าหรือยัง
      stateVersion: stateVersionOf(request.updatedAt, latestTaskTouch(tasks), request.organization.status),
      // เส้นทางทั้งเส้น ไม่ใช่แค่ด่านที่ค้างอยู่ — หน้าจอต้องบอกได้ว่ามีกี่ขั้น
      // ตอนนี้ขั้นไหน และขั้นต่อไปเป็นหน้าที่ของบทบาทใด
      progress: buildJourneyProgress({
        subjectType: SUBJECT,
        status: request.status,
        tasks,
        active,
        submittedAt: request.submittedAt,
      }),
      attachments: attachments.map(publicAttachment),
      // timeline มาจาก review_task แทน organization_events เดิม
      events: tasks.map((t) => ({
        id: t.id,
        taskType: t.taskType,
        sequenceNumber: t.sequenceNumber,
        roundNumber: t.roundNumber,
        status: t.status,
        result: t.result,
        note: t.resultComment,
        /**
         * ด่านนี้ถูกปิดด้วย "ยกเลิกผลการตรวจสอบ" ไม่ใช่เจ้าของด่านเป็นคนกด
         *
         * ถ้าไม่บอกหน้าจอ `taskEventLabel()` จะเดาผู้กระทำจาก `task_type` แล้วเขียนว่า
         * "ผู้มีอำนาจอนุมัติของหน่วยงานขอให้ปรับปรุง" ทั้งที่ชื่อผู้กระทำในบรรทัดเดียวกัน
         * เป็นผู้ประสานงานของ BDI — ประโยคขัดกับตัวเองอยู่ในบรรทัดเดียว
         */
        recalled:
          typeof t.resultDetailJson === "object" &&
          t.resultDetailJson !== null &&
          "recalledBy" in t.resultDetailJson,
        /**
         * ชื่อ**คนที่กด** ไม่ใช่ชื่อคนที่ถูกมอบหมาย
         *
         * เดิมอ่านจาก `assignedUser` ซึ่งเป็นแค่การเกลี่ยงานตอนเปิด task — ใครก็ตามที่ถือ
         * role นั้นปิดด่านได้ ชื่อที่ขึ้นจึงเป็นคนละคนกับคนที่ทำได้เสมอ และเป็นคนละคนจริง ๆ
         * บน production 2026-09-04 ตอนนี้ด่านฝั่ง BDI ไม่มีผู้รับมอบหมายแล้วด้วยซ้ำ
         *
         * `completed_by` ว่างได้สองแบบ: task ที่ยังไม่ปิด (ยังไม่มีใครทำ ไม่ควรมีชื่อ) และ
         * แถวเก่าที่ seed สร้างไว้ ซึ่งไม่มีคนกดจริง — ทั้งสองแบบไม่แสดงชื่อ ถูกต้องทั้งคู่
         */
        actor: t.completedByUser
          ? {
              id: t.completedByUser.id,
              name: fullNameTh(t.completedByUser),
              email: t.completedByUser.email,
            }
          : null,
        /**
         * ผู้ที่ทำให้ด่านนี้ถูกเปิด ไม่ใช่ผู้ที่ปิดมัน
         *
         * ไทม์ไลน์วาดบรรทัด "นำส่งคำขอ" จากแถว `BDI_OFFICER_REVIEW` — หนึ่งแถวคือการนำส่ง
         * หนึ่งครั้ง ค่านี้จึงเป็นชื่อผู้ประสานงานที่กดนำส่งในรอบนั้น (ดู `taskOpeners()`)
         */
        openedBy: openers.get(t.id) ?? null,
        /**
         * ด่าน BDI ที่ระบบปิดเพราะ BDI เปลี่ยนเวอร์ชันเอกสารกฎหมาย (lib/legal-reacceptance.ts) — ไม่มี result จึงไม่ถูกวาดตามกติกาปกติ
         * ประวัติต้องบอกว่าทำไมคำขอกลับไปที่ผู้มีอำนาจ (feedback 2026-11-22) · การยกเลิกแบบอื่น (reset ของผู้ดูแลระบบ) ไม่ใช่เหตุนี้
         */
        legalDocsChanged: t.status === "CANCELLED" && t.cancellationReason === REGISTRATION_REOPEN_REASON,
        cancelledAt: t.cancelledAt,
        assignedAt: t.assignedAt,
        startedAt: t.startedAt,
        completedAt: t.completedAt,
        createdAt: t.assignedAt,
      })),
    },
  });
});

// ---------------------------------------------------------------- save draft

organizationRouter.patch("/:id", async (req, res) => {
  const session = req.session!;
  const request = await prisma.organizationRegistrationRequest.findUnique({
    where: { id: req.params.id },
    include: { organization: true },
  });
  if (!request || !canEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({ error: "locked", message: "คำขออยู่ระหว่างการตรวจสอบ แก้ไขไม่ได้" });
    return;
  }

  const parsed = draftSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  const codeEdit = organizationCodeEdit(
    parsed.data,
    request.organizationCode ?? request.organization.organizationCode,
  );
  if (codeEdit) {
    res.status(400).json({ error: "validation", fields: { organizationCode: codeEdit } });
    return;
  }

  const systemName = systemOrganizationName(request);
  const nameEdit = organizationNameEdit(parsed.data, systemName);
  if (nameEdit) {
    res.status(400).json({ error: "validation", fields: { name: nameEdit } });
    return;
  }

  /**
   * ตัวตนของผู้กรอกมาทับค่าจาก body เสมอ — ทิ้งค่าที่ส่งมาเงียบ ๆ ไม่ตอบ error
   *
   * เหตุผลเดียวกับ `POST /api/auth/activate`: แท็บที่เปิดค้างไว้ก่อนงานนี้ยังส่งครบทุกช่อง
   * มาตามเดิม และค่าที่มันส่งก็เป็นค่าเดียวกับที่ถูกล็อกอยู่ ตอบ 400 จึงได้แต่ทำให้ฟอร์ม
   * ที่ไม่ได้ทำอะไรผิดบันทึกไม่ได้ ผลข้างเคียงที่ต้องการอีกอย่างคือ snapshot ที่ค้างค่าเก่า
   * อยู่ถูกเขียนให้ตรงกับบัญชีตั้งแต่การบันทึกร่างครั้งแรก
   *
   * แยกเก็บไว้เป็นก้อนเดียว เพราะ audit ข้างล่างต้องบอกได้ว่าช่องไหนเปลี่ยนเพราะบัญชี
   */
  const fromAccount = {
    ...contactFromAccount(await contactAccount(request)),
    /**
     * อีเมลกับเลขบัตรของผู้มีอำนาจฯ ที่เปิดใช้งานบัญชีแล้วก็ทับค่าจาก body แบบเดียวกัน —
     * ทั้งสองช่องผ่าน ThaID มาแล้ว การ "แก้" ได้แค่ทำให้ snapshot ไม่ตรงกับบัญชีที่จะมา
     * ลงนาม ส่วนการเปลี่ยนตัวคนเป็นงานของผู้ดูแลระบบ (ดู `recallRefusal()`) ตัดสินจาก
     * snapshot **ก่อน**เขียนทับ ไม่ใช่จาก body: ถ้า body พิมพ์อีเมลคนอื่นมา ที่นั่งยังเป็น
     * ของคนเดิม และค่าที่พิมพ์มาต้องถูกทิ้ง ไม่ใช่ปลดล็อกช่อง
     */
    ...approverFromAccount(await activatedApprover(prisma, request)),
  };
  const snapshot = { ...(await toRequestData(parsed.data)), ...fromAccount };

  /**
   * ชื่อหน่วยงานบน master ตามคำขอไปด้วย ตราบใดที่ยังไม่อนุมัติ — เฉพาะหน่วยงานที่ผู้กรอก
   * เปิดเอง ไม่ใช่แค่ "ยังไม่ถูกล็อก" เพราะการเขียนทับหน่วยงานที่ระบบเปิดให้จะทำให้
   * systemOrganizationName() เปลี่ยนคำตอบ แล้วช่องชื่อล็อกตัวเองกลางคัน (ดู nameOwnedByForm)
   *
   * แยกค่าออกมาก่อน transaction เพื่อให้ audit ข้างล่าง diff กับสิ่งที่เขียนจริงชุดเดียวกัน
   */
  const masterRename =
    parsed.data.name && nameOwnedByForm(request)
      ? {
          nameTh: parsed.data.name,
          nameEn: parsed.data.nameEn ?? null,
          organizationType: parsed.data.organizationType ?? null,
        }
      : null;

  const updated = await prisma.$transaction(async (tx) => {
    await assertRequestEditable(tx, SUBJECT, request.id);
    const next = await tx.organizationRegistrationRequest.update({
      where: { id: request.id },
      data: { ...snapshot, updatedBy: session.sub },
      include: { organization: true },
    });
    if (masterRename) {
      await tx.organization.update({
        where: { id: request.organizationId },
        data: { ...masterRename, updatedBy: session.sub },
      });
    }
    return next;
  });

  /**
   * ช่องไหนเปลี่ยนจากอะไรเป็นอะไร — เทียบแถวที่อ่านไว้ก่อนเขียนกับค่าที่ **เขียนลงจริง**
   *
   * ไม่ใช่กับ body: ฟอร์มนี้ส่งเฉพาะช่องที่ไม่ว่าง (บวกเลขต่อสองช่อง) และค่าตัวตนของผู้กรอก
   * กับผู้มีอำนาจฯ ที่เปิดบัญชีแล้วถูกเขียนทับจากบัญชี ไม่ใช่จากที่พิมพ์มา `sentOnly()` ตัดช่องที่
   * ไม่ได้ถูกเขียน แต่รหัสที่อยู่ที่ `resolveAddressCodes()` คืนเป็น null **ถูกเขียนจริง** จึงอยู่
   * ในการเทียบด้วย — ที่อยู่ที่ไม่เคยกรอกเทียบ null กับ null ไม่เกิดแถว ผลลัพธ์ตรงกับตาราง
   *
   * ผลที่ตามมาจากหน้าจอ: ล้างช่องข้อความช่องใดช่องหนึ่ง (นอกจากเลขต่อ) แล้วบันทึก ฟอร์มไม่ส่ง
   * ช่องนั้นมา ค่าเดิมจึงยังอยู่ในตาราง และ log ก็ไม่บันทึกว่าล้าง — ตรงกับสิ่งที่เกิดขึ้นจริง
   * ที่อยู่ไม่เป็นแบบนั้น: ล้างจังหวัดแล้วรหัสทั้งสามช่องถูกเขียนเป็น null จริง แถวจึงบันทึกไว้
   */
  const rawChanged = diffFields(
    blankAsNull(request) as Record<string, unknown>,
    blankAsNull(sentOnly(snapshot)) as Record<string, unknown>,
  );
  const changed = sanitizeDiff(rawChanged);
  /**
   * ช่องที่เปลี่ยนเพราะค่าจากบัญชี ไม่ใช่เพราะผู้กรอกพิมพ์ — แยกออกจาก `fields_changed`
   *
   * ช่องเหล่านี้ล็อกอยู่บนฟอร์ม ผู้กรอกแก้ไม่ได้ แต่ snapshot ที่ไม่ตรงกับบัญชี (ร่างที่เปิดไว้
   * ก่อนมีกฎนี้ บัญชีถูกแก้ชื่อหลังเปิดร่าง หรือผู้มีอำนาจฯ เพิ่งเปิดใช้งานบัญชี) จะถูกเขียนให้
   * ตรงตอนบันทึกครั้งถัดไป ถ้ารวมไว้ใน `fields_changed` แถวจะอ่านว่าผู้ประสานงานพิมพ์ค่าพวกนั้น
   * เอง ทั้งที่เขาไม่ได้แตะ (ร่างที่ `seed:demo` สร้างก็เป็นแบบนั้น — ชื่อกับเบอร์ของผู้ประสานงานว่าง)
   * ยังอยู่ใน before/after ครบ เพราะถูกเขียนลงตารางจริง และบันทึกครั้งนั้นยังเกิดแถวแม้ไม่ได้
   * พิมพ์อะไรเลย ไม่อย่างนั้น snapshot จะเปลี่ยนโดยไม่มีร่องรอย
   */
  const changedKeys = rawChanged ? Object.keys(rawChanged.after) : [];
  const syncedFromAccount = changedKeys.filter((key) => key in fromAccount);
  /**
   * ช่องที่เปลี่ยนแค่รูปเพราะการแปลงของ route เอง (อีเมลเป็นตัวพิมพ์เล็ก เบอร์เป็นตัวเลขล้วน ตัดช่องว่าง)
   * — แยกออกจาก `fields_changed` ด้วยเหตุผลเดียวกับกลุ่มข้างบน
   *
   * ร่างเก่าที่เก็บ "Saraban@DOL.go.th" หรือ "02-123-4567" ไว้ ฟอร์มแสดงตามนั้นแล้วส่งกลับมาตามนั้น
   * route เขียนลงเป็นรูปใหม่ ตารางเปลี่ยนจริงจึงยังอยู่ใน before/after แต่ถ้านับใน `fields_changed`
   * แถวจะอ่านว่าผู้ประสานงานแก้อีเมลและเบอร์ของหน่วยงานทั้งที่เขาไม่ได้แตะ (ลองกับ ORG-REG-2026-0002
   * แล้ว 2026-09-29) ตัดสินจากค่าเดิมหลังแปลงเทียบกับค่าที่เขียนลง ไม่ใช่จาก body — `changedOnlyInForm()`
   */
  const normalisedByRoute = changedKeys.filter(
    (key) =>
      !(key in fromAccount) && changedOnlyInForm(key, rawChanged!.before[key], rawChanged!.after[key]),
  );
  const masterChanged = masterRename
    ? sanitizeDiff(
        diffFields(
          blankAsNull(request.organization) as Record<string, unknown>,
          blankAsNull(masterRename) as Record<string, unknown>,
        ),
      )
    : null;

  if (changed || masterChanged) {
    await logAudit({
      action: AuditAction.REQUEST_DRAFT_SAVED,
      subjectType: AuditSubject.ORGANIZATION_REGISTRATION_REQUEST,
      subjectId: request.id,
      organizationId: request.organizationId,
      before: changed?.before,
      after: changed?.after,
      metadata: {
        saved_via: "WEB_FORM",
        request_number: request.requestNumber,
        status: request.status,
        fields_changed: changedKeys.filter(
          (key) => !(key in fromAccount) && !normalisedByRoute.includes(key),
        ),
        ...(syncedFromAccount.length ? { synced_from_account: syncedFromAccount } : {}),
        ...(normalisedByRoute.length ? { normalised_by_route: normalisedByRoute } : {}),
        // ชื่อบนแถว organization ที่ตามคำขอไปด้วย — คนละแถวกับ subject จึงไม่ปนกับ before/after
        ...(masterChanged ? { organization_master_changed: masterChanged } : {}),
      },
    });
  }

  res.json({ organization: await toApiShape(updated) });
});

// ---------------------------------------------------------------- attachments

organizationRouter.post("/:id/attachments", upload.single("file"), async (req, res) => {
  const session = req.session!;
  const kind = String(req.body?.kind ?? "");
  const attachmentType =
    kind === "APPOINTMENT_ORDER" || kind === AttachmentType.AUTHORIZED_REPRESENTATIVE_APPOINTMENT_ORDER
      ? AttachmentType.AUTHORIZED_REPRESENTATIVE_APPOINTMENT_ORDER
      : kind === "POWER_OF_ATTORNEY"
        ? AttachmentType.POWER_OF_ATTORNEY
        : null;

  if (!attachmentType) {
    res.status(400).json({ error: "validation", message: "ประเภทเอกสารไม่ถูกต้อง" });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: "validation", message: "กรุณาเลือกไฟล์" });
    return;
  }
  if (!ALLOWED_MIME.has(req.file.mimetype)) {
    res.status(400).json({
      error: "validation",
      message: "รองรับเฉพาะไฟล์ PDF ขนาดไม่เกิน 10 MB",
    });
    return;
  }

  const request = await prisma.organizationRegistrationRequest.findUnique({
    where: { id: req.params.id },
  });
  if (!request || !canEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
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
    res.status(409).json({ error: "locked", message: "คำขออยู่ระหว่างการตรวจสอบ แก้ไขไม่ได้" });
    return;
  }

  const attachment = await storeAttachment(prisma, {
    ownerType: AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
    ownerId: request.id,
    attachmentType,
    file: uploadedFile(req.file),
    uploadedBy: session.sub,
  });

  // คอลัมน์ FK บนคำขอชี้ไฟล์ปัจจุบันของแต่ละช่อง ตามที่ sheet กำหนดไว้สองคอลัมน์
  await prisma.organizationRegistrationRequest.update({
    where: { id: request.id },
    data:
      attachmentType === AttachmentType.AUTHORIZED_REPRESENTATIVE_APPOINTMENT_ORDER
        ? { authorizedRepresentativeAppointmentAttachmentId: attachment.id, updatedBy: session.sub }
        : { powerOfAttorneyAttachmentId: attachment.id, updatedBy: session.sub },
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

organizationRouter.get("/:id/attachments/:attachmentId", async (req, res) => {
  const session = req.session!;
  const request = await prisma.organizationRegistrationRequest.findUnique({
    where: { id: req.params.id },
  });
  if (!request || !canView(session, request)) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  const attachment = await prisma.attachment.findFirst({
    where: {
      id: req.params.attachmentId,
      ownerType: AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
      ownerId: request.id,
    },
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

  await streamAttachment(req, res, attachment);
});

/**
 * ลบไฟล์ที่แนบไว้ในช่องหนึ่งของฟอร์มออก
 *
 * เดิมไม่มี route นี้เลย ปุ่ม "ลบ" บน FileUpload จึงล้างแต่ state ในเบราว์เซอร์ ไฟล์ฝั่ง
 * เซิร์ฟเวอร์ยังเป็น ACTIVE อยู่ — กดบันทึกแบบร่างแล้วออกไปกลับเข้ามา `GET /:id` ก็อ่าน
 * จาก activeAttachments() ได้ไฟล์เดิมกลับมาตามเดิม (การ์ด "Bug ลบไฟล์ในฟอร์มแล้วไม่หาย")
 *
 * ที่หนักกว่าการแสดงผลคือ `POST /:id/submit` ตรวจไฟล์คำสั่งแต่งตั้งด้วย activeAttachment()
 * ตัวเดียวกัน ผู้ใช้ที่ลบไฟล์ผิดออกแล้วไม่ได้แนบใหม่จึงนำส่งผ่าน และผู้ตรวจได้ไฟล์ที่
 * เจ้าของคำขอเชื่อว่าลบไปแล้ว ไม่ใช่แค่เห็นชื่อไฟล์ค้างบนหน้าจอ
 *
 * ลบแบบ soft delete ตามกฎของ lib/attachment.ts — object ใน storage ไม่เคยถูกลบ
 */
const FORM_REMOVED_REASON = "ผู้กรอกลบไฟล์ออกจากฟอร์ม";

organizationRouter.delete("/:id/attachments/:attachmentId", async (req, res) => {
  const session = req.session!;
  const request = await prisma.organizationRegistrationRequest.findUnique({
    where: { id: req.params.id },
  });
  if (!request || !canEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  // เงื่อนไขเดียวกับ PATCH /:id — นำส่งไปแล้วห้ามถอนไฟล์ออกจากคำขอที่ผู้ตรวจกำลังอ่าน
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({ error: "locked", message: "คำขออยู่ระหว่างการตรวจสอบ แก้ไขไม่ได้" });
    return;
  }

  const attachment = await prisma.attachment.findFirst({
    where: {
      id: req.params.attachmentId,
      ownerType: AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
      ownerId: request.id,
    },
  });
  if (!attachment) {
    res.status(404).json({ error: "not_found", message: "ไม่พบไฟล์นี้" });
    return;
  }

  /**
   * ลบได้เฉพาะสองช่องที่ฟอร์มเป็นเจ้าของ — เอกสารข้อตกลง A0–A3 ที่ระบบ render เองเป็น
   * ไฟล์แนบของคำขอใบเดียวกัน และ id ของมันก็ส่งออกไปกับ `GET /:id` เหมือนกัน ถ้าไม่กั้น
   * ชนิดไว้ที่นี่ คำขอที่ยิงตรงจะลบเอกสารที่หน้าตรวจสอบก่อนนำส่งและการลงนามต้องใช้ได้
   */
  if (
    attachment.attachmentType !== AttachmentType.AUTHORIZED_REPRESENTATIVE_APPOINTMENT_ORDER &&
    attachment.attachmentType !== AttachmentType.POWER_OF_ATTORNEY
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
     *
     * "ยังชี้ไฟล์ใบนี้อยู่" อยู่ใน WHERE ไม่ใช่ใน if — อีกแท็บอัปโหลดไฟล์ใหม่แทรกเข้ามา
     * ระหว่างนี้ได้ ถ้าเกิดขึ้น คอลัมน์ชี้ไฟล์ใหม่แล้วและต้องไม่ถูกล้างทิ้งตามไฟล์เก่า
     */
    const appointmentOrder =
      attachment.attachmentType === AttachmentType.AUTHORIZED_REPRESENTATIVE_APPOINTMENT_ORDER;
    await tx.organizationRegistrationRequest.updateMany({
      where: appointmentOrder
        ? { id: request.id, authorizedRepresentativeAppointmentAttachmentId: attachment.id }
        : { id: request.id, powerOfAttorneyAttachmentId: attachment.id },
      data: appointmentOrder
        ? { authorizedRepresentativeAppointmentAttachmentId: null, updatedBy: session.sub }
        : { powerOfAttorneyAttachmentId: null, updatedBy: session.sub },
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

/** ขั้นตอนที่ 1 ข้อ 5 — ตรวจข้อมูลให้ผ่านก่อน แล้วสร้าง PDF จาก template ให้ผู้ใช้ดู */
organizationRouter.post("/:id/generate-form", async (req, res) => {
  const session = req.session!;
  const request = await prisma.organizationRegistrationRequest.findUnique({
    where: { id: req.params.id },
    include: { organization: true },
  });
  if (!request || !canEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  /**
   * สร้างเอกสารได้เฉพาะคำขอที่ยังแก้ได้ — ไฟล์ที่เก็บไว้ของคำขอที่นำส่งแล้วคือหลักฐานของสิ่งที่นำส่งและลงนาม
   * เดิมไม่มีการตรวจสถานะ ผู้ประสานงานเรียกทางนี้ตรง ๆ กับคำขอที่อนุมัติแล้วได้ แล้วไฟล์ที่ลงนามถูกแทนด้วยฉบับ render ใหม่
   * (bug scan ข้อ 45)
   */
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({ error: "locked", message: "คำขอนี้นำส่งไปแล้ว สร้างเอกสารใหม่ไม่ได้" });
    return;
  }

  const shape = await toApiShape(request);
  const parsed = parseRequestSnapshot(submitSchema, shape);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation",
      message: "ข้อมูลยังไม่ครบถ้วน กรุณาตรวจสอบอีกครั้ง",
      fields: formatZodError(parsed.error),
    });
    return;
  }
  if (!isValidAddress(shape.province!, shape.district!, shape.subdistrict!)) {
    res.status(400).json({
      error: "validation",
      fields: { subdistrict: "ที่อยู่ที่เลือกไม่ตรงกับข้อมูลในระบบ" },
    });
    return;
  }

  /**
   * ผู้มีอำนาจอนุมัติของหน่วยงานต้องใช้ได้จริง **ตั้งแต่กดตรวจสอบข้อมูล**
   *
   * เดิมกฎนี้เริ่มทำงานที่ `POST /:id/submit` ซึ่งเป็นปุ่มบนหน้าถัดไป คนกรอกจึงออกจาก
   * ฟอร์มไปแล้วตอนได้ยินว่าอีเมลหรือเลขบัตรใช้ไม่ได้ — ไม่มีช่องให้ทำเครื่องหมาย เหลือแต่
   * ข้อความชั่วคราวที่หายไปเอง (การ์ด "org officer กรอก invalid email/cid org approver":
   * "ไม่เอาขึ้น modal เพราะมันหายไป คนอ่านไม่ทัน ให้ validate ตั้งแต่ตอนกดตรวจสอบข้อมูล")
   *
   * ย้ายมาที่นี่แล้วยังต้องเช็คที่ submit และตอนอนุมัติเหมือนเดิม — ระหว่างสามจังหวะนั้น
   * คนอื่นจับจองอีเมล เลขบัตร หรือบทบาทไปก่อนได้
   */
  const conflict = await approverConflict(prisma, {
    email: parsed.data.signatoryEmail,
    cid: parsed.data.signatoryNationalId ?? null,
    organizationId: request.organizationId,
  });
  if (conflict) {
    res.status(400).json({
      error: "approver_conflict",
      message: `${conflict.reason} ${APPROVER_CONFLICT_CONTACT}`,
      fields: conflict.fields,
    });
    return;
  }

  const appointment = await activeAttachment(
    prisma,
    AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
    request.id,
    AttachmentType.AUTHORIZED_REPRESENTATIVE_APPOINTMENT_ORDER,
  );
  if (!appointment) {
    res.status(400).json({
      error: "validation",
      fields: { APPOINTMENT_ORDER: "กรุณาแนบคำสั่งแต่งตั้งผู้มีอำนาจอนุมัติของหน่วยงาน" },
    });
    return;
  }

  /**
   * สร้างเอกสารจาก template .docx ของฝ่ายกฎหมาย — **ทุกฉบับที่มี placeholder** ไม่ใช่แค่ A0
   *
   * ก่อนหน้านี้ตรงนี้เรียก renderOrganizationForm() ซึ่งวางเลย์เอาต์ "แบบฟอร์มขอสร้าง
   * หน่วยงานในระบบ" ขึ้นมาเอง เพราะตอนนั้นสเปกมีแต่ภาพตัวอย่าง ไม่มีไฟล์ template
   * ตอนนี้มีไฟล์จริงแล้ว เอกสารที่หน่วยงานลงนามจึงต้องเป็นฉบับนั้น ไม่ใช่ฉบับที่เราวาดเอง
   * ข้อมูลผู้กรอก เลขบัตร และเบอร์โทรยังตรวจได้จากหน้ารายละเอียดคำขอ ซึ่งแสดงครบทุกช่อง
   */
  const rendered = await renderPlaceholderDocuments(prisma, {
    request: { ...shape, submittedAt: request.submittedAt },
    printedByName: fullName(shape.contactPrefix, shape.contactFirstName, shape.contactLastName),
    actorId: session.sub,
  });
  if (rendered.length === 0) {
    res.status(503).json({
      error: "no_legal_documents",
      message: "ยังไม่มีเอกสารที่เกี่ยวข้องที่เผยแพร่ในระบบ กรุณาแจ้งผู้ดูแลระบบ",
    });
    return;
  }

  await logAudit({
    action: AuditAction.REQUEST_FORM_GENERATED,
    subjectType: AuditSubject.ORGANIZATION_REGISTRATION_REQUEST,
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

  const attachment = await activeAttachment(
    prisma,
    AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
    request.id,
    AttachmentType.GENERATED_FORM,
  );
  res.status(201).json({
    attachment: attachment ? publicAttachment(attachment) : null,
    /** รหัสเอกสารที่สร้างให้รอบนี้ — หน้าตรวจสอบก่อนนำส่งใช้ยืนยันว่าครบ */
    documents: rendered.map((d) => d.code),
  });
});

// ------------------------------------------------------- เอกสารกฎหมายของคำขอ

/**
 * เอกสารทั้งชุดที่ผู้อนุมัติต้องอ่าน — A0 ที่ render จากคำขอนี้ ตามด้วยผนวก A1–A3
 *
 * A0 เป็นไฟล์ของคำขอ (มีชื่อหน่วยงานและลายมือชื่ออยู่ในนั้น) ส่วนผนวกเป็นไฟล์กลางของ
 * เวอร์ชันที่เผยแพร่อยู่ ไม่ได้ copy ต่อคำขอ — เพราะไม่มีช่องให้เติมเลยแม้ช่องเดียว
 * สิ่งที่ผูกผนวกเข้ากับคำขอคือ legal.legal_acceptance ซึ่งชี้ไปที่ version id
 */
organizationRouter.get("/:id/legal-documents", async (req, res) => {
  const session = req.session!;
  /**
   * `:id` รับได้ทั้ง id ของคำขอและของหน่วยงาน เหมือน GET /:id
   *
   * เมนู "หน่วยงานของฉัน" ประกอบลิงก์จาก id ของ**หน่วยงาน** (AppShell.tsx) ผู้มีอำนาจ
   * กระทำการแทนที่เข้าหน้ารายละเอียดจากเมนูนั้นจึงยิงมาที่นี่ด้วย id ของหน่วยงาน
   */
  const request = await findRequestByRequestOrOrganizationId(req.params.id);
  if (!request || !canView(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานนี้" });
    return;
  }

  /**
   * ฉบับที่หน่วยงานกด "ไม่เกี่ยวข้อง" ไม่อยู่ใน `documents` — ด่านตรวจตอนลงนามตัดมันออก
   * อยู่แล้ว รายการที่แสดงจึงต้องตัดเหมือนกัน ไม่งั้นผู้อนุมัติ BDI จะอ่านเอกสารที่ไม่มีใคร
   * ฝั่งหน่วยงานยอมรับ แล้วนึกว่าตัวเองลงนามรับรองมันไปด้วย
   */
  const { documents, notApplicable } = await requestDocuments(
    prisma,
    LEGAL_SCOPES.ORGANIZATION_REGISTRATION,
    { subjectType: SUBJECT, subjectId: request.id },
  );

  const versions = await prisma.legalDocumentVersion.findMany({
    where: { id: { in: documents.map((d) => d.versionId) } },
    select: { id: true, publishedAt: true, legalDocumentId: true },
  });
  const publishedAt = new Map(versions.map((v) => [v.id, v.publishedAt]));

  /**
   * เวอร์ชันที่เผยแพร่อยู่ตอนนี้ ถ้าไม่ใช่ฉบับที่คำขอถือ — หน้ารายละเอียดบอกว่า "มีเวอร์ชันใหม่" ข้างเวอร์ชันที่ลงนามตอนลงทะเบียน
   * (card "[Enhance] Legal Document Management", feedback 2026-11-22) · การลงนามฉบับใหม่ทำที่หน้า "เอกสารทางกฎหมาย" ไม่ใช่ที่คำขอ
   */
  const documentOfVersion = new Map(versions.map((v) => [v.id, v.legalDocumentId]));
  const live = await prisma.legalDocumentVersion.findMany({
    where: { legalDocumentId: { in: versions.map((v) => v.legalDocumentId) }, status: "PUBLISHED" },
    select: { id: true, legalDocumentId: true, displayVersionNumber: true },
  });
  const liveByDocument = new Map(live.map((v) => [v.legalDocumentId, v]));
  const newerVersionOf = (versionId: string) => {
    const current = liveByDocument.get(documentOfVersion.get(versionId) ?? "");
    return current && current.id !== versionId ? { displayVersionNumber: current.displayVersionNumber } : null;
  };

  const accepted = await prisma.legalAcceptance.findMany({
    where: { subjectType: SUBJECT, subjectId: request.id },
    select: { legalDocumentVersionId: true, acceptedAt: true },
  });
  const acceptedAt = new Map(accepted.map((a) => [a.legalDocumentVersionId, a.acceptedAt]));

  /** ข้อมูลของคำขอ ประกอบเมื่อต้องใช้จริงเท่านั้น — การ render เป็นเรื่องที่ไม่เกิดบ่อย */
  let shape: Awaited<ReturnType<typeof toApiShape>> | null = null;
  const requestShape = async () => (shape ??= await toApiShape(request));

  const out: Array<{
    code: string;
    name: string;
    shortname: string | null;
    legalNotice: string | null;
    versionId: string;
    versionNumber: number;
    displayVersionNumber: string;
    fromRequest: boolean;
    fileUrl: string | null;
    acceptedAt: Date | null;
    /** false = ผู้มีอำนาจกด "ไม่เกี่ยวข้อง" ข้ามฉบับนี้ได้ */
    isRequired: boolean;
    /** เวอร์ชันที่เผยแพร่อยู่ตอนนี้ ถ้าใหม่กว่าฉบับของคำขอ — null = คำขอถือฉบับล่าสุดอยู่แล้ว */
    newerVersion: { displayVersionNumber: string } | null;
  }> = [];

  for (const doc of documents) {
    /**
     * ฉบับที่ไม่มี placeholder ใช้ไฟล์กลางของเวอร์ชันที่เผยแพร่ร่วมกันทุกหน่วยงาน
     * เพราะ render ออกมาเหมือนกันหมด ไม่มีเหตุให้ทำสำเนาต่อคำขอ
     */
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
        fileUrl: `/api/organizations/${request.id}/legal-documents/${doc.versionId}/file`,
        acceptedAt: acceptedAt.get(doc.versionId) ?? null,
        isRequired: doc.isRequired,
        newerVersion: newerVersionOf(doc.versionId),
      });
      continue;
    }

    /**
     * ฉบับที่มี placeholder ต้อง render ด้วยข้อมูลของคำขอนี้ และสร้างใหม่ให้เองถ้าไฟล์ที่มี
     * เก่ากว่า template ที่เผยแพร่อยู่ (หรือยังไม่มีไฟล์เลย)
     *
     * เคสที่ต้องกัน: หน่วยงานกดสร้าง PDF จาก v1 แล้วนำส่ง ต่อมาฝ่ายกฎหมายเผยแพร่ v2
     * ผู้มีอำนาจเปิดหน้านี้ รายการจะบอกว่าเอกสารคือ v2 และตอนกดลงนามระบบจะบันทึก
     * legal_acceptance เป็น v2 — แต่ไฟล์ที่เขาเพิ่งอ่านยัง render จาก v1 อยู่
     *
     * วนซ้ำไม่ได้ เพราะหลังสร้างเสร็จ uploadedAt จะใหม่กว่า publishedAt เสมอ
     * คำขอที่ยังไม่ได้นำส่งไม่สร้างให้ — ผู้กรอกเป็นคนกดสร้างเองที่หน้าตรวจสอบก่อนนำส่ง
     */
    let rendered = await activeRenderedDocument(
      prisma,
      AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
      request.id,
      doc.versionId,
    );

    // A0 ที่สร้างไว้ก่อนมีคอลัมน์ legal_document_version_id — ยอมรับไฟล์เดิมต่อไป
    // ไม่ต้อง render ใหม่ ไม่งั้นเอกสารที่อนุมัติแล้วจะเปลี่ยนบรรทัด "พิมพ์จากระบบ"
    if (!rendered && doc.code === AGREEMENT_CODE) {
      rendered = await prisma.attachment.findFirst({
        where: {
          ownerType: AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
          ownerId: request.id,
          attachmentType: AttachmentType.GENERATED_FORM,
          legalDocumentVersionId: null,
          status: "ACTIVE",
        },
      });
    }

    const published = publishedAt.get(doc.versionId) ?? null;
    const stale =
      request.submittedAt !== null &&
      (!rendered || (published !== null && rendered.uploadedAt < published));

    if (stale) {
      const data = await requestShape();
      const result = await renderLegalDocument(prisma, {
        request: { ...data, submittedAt: request.submittedAt },
        document: {
          code: doc.code,
          nameTh: doc.nameTh,
          versionId: doc.versionId,
          versionNumber: doc.versionNumber,
          displayVersionNumber: doc.displayVersionNumber,
          effectiveAt: doc.effectiveAt,
        },
        printedByName: fullName(data.contactPrefix, data.contactFirstName, data.contactLastName),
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
        ? `/api/organizations/${request.id}/legal-documents/${doc.versionId}/file`
        : null,
      acceptedAt: acceptedAt.get(doc.versionId) ?? null,
      isRequired: doc.isRequired,
      newerVersion: newerVersionOf(doc.versionId),
    });
  }

  res.json({
    documents: out,
    /**
     * บอกว่าหายไปไหน ไม่ใช่หายไปเฉย ๆ — ทั้งฝั่งหน่วยงานและฝั่ง BDI ควรเห็นว่าหน่วยงาน
     * ระบุฉบับไหนว่าไม่เกี่ยวข้อง แค่ไม่ต้องเอามาให้อ่านและลงนามอีก
     */
    notApplicable: notApplicable.map((doc) => ({
      code: doc.code,
      name: doc.nameTh,
      shortname: doc.shortname,
    })),
  });
});

/**
 * ไฟล์ PDF ของเอกสารฉบับหนึ่ง
 *
 * เส้นทางเดียวสำหรับทุกฉบับ ไม่ว่าจะเป็นไฟล์ที่ render ให้คำขอนี้หรือไฟล์กลางของเวอร์ชัน —
 * frontend จึงไม่ต้องรู้ว่าฉบับไหนมี placeholder และไม่ต้องมีสองรูปแบบ URL
 */
organizationRouter.get("/:id/legal-documents/:versionId/file", async (req, res) => {
  const session = req.session!;
  const request = await findRequestByRequestOrOrganizationId(req.params.id);
  if (!request || !canView(session, request)) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const versionId = req.params.versionId;
  if (!isUuid(versionId)) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  if (!(await versionBelongsToRequest(prisma, LEGAL_SCOPES.ORGANIZATION_REGISTRATION, { subjectType: SUBJECT, subjectId: request.id }, versionId))) {
    res.status(404).json({ error: "not_found", message: "เอกสารเวอร์ชันนี้ไม่ได้อยู่ในชุดเอกสารของคำขอ" });
    return;
  }

  // ฉบับที่ render ให้คำขอนี้มาก่อนไฟล์กลางเสมอ
  let file = await activeRenderedDocument(
    prisma,
    AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
    request.id,
    versionId,
  );

  // A0 ฉบับเก่าที่ยังไม่มี legal_document_version_id
  if (!file) {
    const primary = await agreementVersion(prisma);
    if (primary.versionId === versionId) {
      file = await prisma.attachment.findFirst({
        where: {
          ownerType: AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
          ownerId: request.id,
          attachmentType: AttachmentType.GENERATED_FORM,
          legalDocumentVersionId: null,
          status: "ACTIVE",
        },
      });
    }
  }

  /**
   * มีไฟล์ของคำขอนี้อยู่ = เอกสารฉบับนี้มี placeholder → **render สดทุกครั้งที่เปิดอ่าน**
   *
   * บรรทัด "พิมพ์จากระบบโดย" กับ "วันที่" ต้องเป็นชื่อคนที่กำลังเปิดและเวลาที่เปิด ไม่ใช่
   * คนที่ทำให้ไฟล์ถูกสร้างเมื่อหลายวันก่อน (การ์ด "Document Print Date" 2026-09-09)
   *
   * **ไม่เขียนทับไฟล์ที่เก็บไว้** ด้วยสามเหตุผล: ไฟล์นั้นคู่กับ legal_acceptance และ
   * signature_confirmation ในฐานะหลักฐาน ถ้าเปลี่ยนทุกครั้งที่มีคนเปิด หลักฐานจะเปลี่ยน
   * ตัวตนไปเรื่อย ๆ · `uq_active_attachment_per_slot` ยอมให้มี ACTIVE ใบเดียวต่อ slot
   * สองคนที่เปิดอ่านพร้อมกันจึงจะชนกันโดยไม่มีเหตุ · และท้ายเอกสารเขียนไว้เองว่าสิ่งที่
   * พิมพ์ออกจากระบบคือ "สำเนา" ส่วนฉบับอ้างอิงคือฉบับในระบบ
   *
   * ตัวไฟล์ที่เก็บไว้ยังมีประโยชน์อยู่: มันคือคำตอบว่าเอกสารฉบับนี้ "มีให้เปิดแล้วหรือยัง"
   * และเป็นที่มาของชื่อไฟล์ที่ผู้ใช้เห็นตอนดาวน์โหลด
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
      const pdf = await agreementPdf(prisma, {
        request: await toApiShape(request),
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

  // ไฟล์กลางของเวอร์ชัน — ฉบับที่ไม่มี placeholder ใช้ตัวนี้ และไม่มีอะไรให้ประทับ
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

// ---------------------------------------------------------------- submit

organizationRouter.post("/:id/submit", async (req, res) => {
  const session = req.session!;
  const request = await prisma.organizationRegistrationRequest.findUnique({
    where: { id: req.params.id },
    include: { organization: true },
  });
  if (!request || !canEdit(session, request)) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานนี้" });
    return;
  }
  if (await refuseIfOrganizationFrozen(res, request.organizationId)) return;
  if (request.status !== RequestStatus.DRAFT && request.status !== RequestStatus.RETURNED) {
    res.status(409).json({ error: "locked", message: "คำขอนี้นำส่งไปแล้ว" });
    return;
  }

  const shape = await toApiShape(request);
  const parsed = parseRequestSnapshot(submitSchema, shape);
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  /**
   * รหัสหน่วยงานเป็น unique ที่ระดับตาราง — ถ้าปล่อยให้ผู้ใช้ส่งรหัสของหน่วยงานอื่นเข้ามา
   * จะไปพังตอนอนุมัติขั้นสุดท้าย (P2002) ซึ่งเป็นคนละคนและคนละเวลา บอกตั้งแต่ตอนนำส่งดีกว่า
   */
  const codeOwner = await prisma.organization.findUnique({
    where: { organizationCode: parsed.data.organizationCode },
    select: { id: true },
  });
  if (codeOwner && codeOwner.id !== request.organizationId) {
    res.status(400).json({
      error: "validation",
      fields: { organizationCode: "รหัสหน่วยงานนี้ถูกใช้กับหน่วยงานอื่นแล้ว" },
    });
    return;
  }

  /**
   * ผู้มีอำนาจกระทำการแทนต้องใช้ได้จริงตั้งแต่ตอนนำส่ง ไม่ใช่ไปรู้ตอน BDI กดอนุมัติ
   *
   * เช็คตอนนำส่งไม่ได้แปลว่ายังว่างอยู่ตอนอนุมัติ (คนอื่นอาจจับจองไปก่อนได้)
   * `ensureApproverAccount()` จึงยังเช็คซ้ำอีกครั้งตอนนั้น
   */
  const conflict = await approverConflict(prisma, {
    email: parsed.data.signatoryEmail,
    cid: parsed.data.signatoryNationalId ?? null,
    organizationId: request.organizationId,
  });
  if (conflict) {
    res.status(400).json({
      error: "approver_conflict",
      message: `${conflict.reason} ${APPROVER_CONFLICT_CONTACT}`,
      fields: conflict.fields,
    });
    return;
  }

  const form = await activeAttachment(
    prisma,
    AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
    request.id,
    AttachmentType.GENERATED_FORM,
  );
  if (!form) {
    res.status(400).json({ error: "no_form", message: "กรุณากดตรวจสอบข้อมูลเพื่อสร้างเอกสารก่อนนำส่ง" });
    return;
  }

  /**
   * เอกสารที่เก็บไว้ต้องสร้างจากข้อมูลชุดที่กำลังจะนำส่ง — แบบเดียวกับ `form_outdated` ของคำขอชุดข้อมูล (bug scan ข้อ 19, 44)
   *
   * `POST /generate-form` ไม่เขียนแถวคำขอ ส่วนการบันทึกร่าง การแนบ/ลบไฟล์ และการส่งกลับแก้ไขเขียนทั้งหมด
   * `updated_at` ที่ใหม่กว่าไฟล์จึงแปลว่ามีอะไรเปลี่ยนหลังจากที่ผู้กรอกเห็นเอกสารครั้งล่าสุด ให้กลับไปกดตรวจสอบข้อมูลอีกครั้ง
   */
  if (request.updatedAt > form.uploadedAt) {
    res.status(409).json({
      error: "form_outdated",
      message:
        "ข้อมูลคำขอถูกแก้ไขหลังจากที่สร้างเอกสาร กรุณากลับไปที่แบบฟอร์ม " +
        "กด “ตรวจสอบข้อมูล” เพื่อสร้างและตรวจสอบเอกสารอีกครั้ง แล้วนำส่งใหม่",
    });
    return;
  }

  /**
   * เอกสารที่นำส่งคือเวอร์ชันล่าสุด ณ วินาทีที่กดปุ่มนี้ และจะคงเป็นเวอร์ชันนั้นไปตลอดเรื่อง — ผู้กรอกจึงต้องเคยเห็นมันมาแล้ว
   * ถ้าฝ่ายกฎหมายเผยแพร่ฉบับใหม่หลังจากที่กดตรวจสอบข้อมูล ให้กลับไปสร้างเอกสารใหม่ก่อน
   */
  const awaiting = await documentsAwaitingRender(
    prisma,
    LEGAL_SCOPES.ORGANIZATION_REGISTRATION,
    AttachmentOwnerType.ORGANIZATION_REGISTRATION_REQUEST,
    request.id,
  );
  if (awaiting.length > 0) {
    res.status(409).json({
      error: "documents_changed",
      message:
        `เอกสาร ${awaiting.join(" ")} มีการปรับปรุงหลังจากที่คุณตรวจสอบข้อมูล ` +
        "กรุณากดตรวจสอบข้อมูลเพื่อสร้างเอกสารฉบับล่าสุดอีกครั้ง แล้วนำส่งใหม่",
    });
    return;
  }

  if (!(await hasRoleHolder(ROLE_CODES.BDI_OFFICER, BDI_ORGANIZATION_ID))) {
    res.status(503).json({
      error: "no_reviewer",
      message: "ยังไม่มีผู้ประสานงานของ BDI ในระบบ กรุณาติดต่อผู้ดูแล",
    });
    return;
  }

  const updated = await prisma.$transaction(async (tx) => {
    await assertRequestEditable(tx, SUBJECT, request.id);
    // หน่วยงานถูกระงับระหว่างที่ผู้ใช้กดนำส่ง — 409 จากตัวจัดการท้าย index.ts
    await assertOrganizationOperable(tx, request.organizationId);
    await tx.organizationRegistrationRequest.update({
      where: { id: request.id },
      data: { submittedAt: new Date(), updatedBy: session.sub },
    });
    // ชุดเอกสารของการนำส่งครั้งนี้ — จากนี้ไปทุกจุดอ่านชุดนี้ ไม่ใช่เวอร์ชันล่าสุด (lib/legal.ts documentsForRequest)
    await pinRequestDocuments(tx, LEGAL_SCOPES.ORGANIZATION_REGISTRATION, {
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
    return syncStatus(tx, { ...request, submittedAt: new Date() });
  });

  await logAudit({
    action: AuditAction.REQUEST_SUBMITTED,
    subjectType: AuditSubject.ORGANIZATION_REGISTRATION_REQUEST,
    subjectId: request.id,
    organizationId: request.organizationId,
    after: { requestNumber: request.requestNumber },
  });

  const submitter = [shape.contactPrefix, shape.contactFirstName, shape.contactLastName]
    .filter(Boolean)
    .join(" ");
  // อีเมลไม่ได้ส่งตรงนี้แล้ว — notifyUsers เขียนแถวลง notification_delivery
  // แล้ว worker เป็นคนประกอบเนื้อและส่ง (src/workers/delivery.ts)
  void submitter;
  await notifyUsers(await bdiOfficerIds(), {
    type: NotificationType.REQUEST_SUBMITTED,
    title: "มีคำขอลงทะเบียนหน่วยงานใหม่",
    // เลขคำขอไม่ได้ช่วยให้ผู้อ่านรู้ว่าเรื่องอะไร และลิงก์ในแจ้งเตือนพาไปที่คำขอใบนั้นอยู่แล้ว
    message: `${shape.name} นำส่งคำขอลงทะเบียนหน่วยงาน`,
    subjectType: SUBJECT,
    subjectId: request.id,
    organizationId: request.organizationId,
  });

  res.json({ organization: await toApiShape({ ...request, ...updated, organization: request.organization }) });
});

// ---------------------------------------------------------------- review

/**
 * การลงนามอิเล็กทรอนิกส์ที่แนบมากับการอนุมัติ
 *
 * `acknowledgedVersionIds` คือเอกสารที่ผู้ลงนามกด "เห็นชอบ" ทีละฉบับก่อนถึงหน้าลงนาม
 * (ขั้นตอนที่ 3 ของการ์ด) ส่งเป็น version id ไม่ใช่รหัส A0/A1 เพราะสิ่งที่ต้องบันทึกว่า
 * ยอมรับคือ "ฉบับไหน" ถ้าฝ่ายกฎหมายอัปโหลดเวอร์ชันใหม่ระหว่างที่ผู้อนุมัติเปิดหน้าอยู่
 * รายการที่ส่งกลับมาจะไม่ตรงกับที่เผยแพร่ และต้องให้อ่านใหม่ ไม่ใช่ผ่านไปเงียบ ๆ
 *
 * `confirmationText` คือข้อความที่ผู้ใช้เห็นตอนกดลงนาม เก็บลง
 * signature_confirmation.confirmation_text ตามที่ sheet กำหนด — หลักฐานว่า
 * เขายืนยันอะไร ต้องเป็นข้อความจริงที่แสดง ณ เวลานั้น ไม่ใช่ข้อความที่โค้ดเดาย้อนหลัง
 */
const signatureSchema = z.object({
  /**
   * เอกสารที่ผู้ลงนามยืนยันว่าอ่านแล้ว พร้อมเวลาที่ยืนยันของแต่ละฉบับ
   *
   * ส่งเป็น version id ไม่ใช่รหัส A0/A1 เพราะสิ่งที่ต้องบันทึกคือยอมรับ**ฉบับไหน**
   * และเวลาแยกต่อฉบับ เพราะผู้ลงนามติ๊กยืนยันทีละฉบับตอนอ่าน ไม่ได้ติ๊กรวดเดียวตอนท้าย
   */
  acknowledgements: z
    .array(
      z.object({
        versionId: z.string(),
        attestedAt: z.string().datetime(),
      }),
    )
    .min(1),
  /**
   * ข้อความที่ผู้ลงนามติ๊กยืนยันต่อเอกสารแต่ละฉบับ
   *
   * เก็บข้อความจริงที่แสดง ณ เวลานั้น ไม่ใช่ให้โค้ดเดาย้อนหลัง — ถ้าวันหนึ่งถ้อยคำนี้
   * ถูกแก้ หลักฐานเก่าต้องไม่เปลี่ยนความหมายตามไปด้วย ฝ่าย BDI ลงนามรวดเดียวโดยไม่มี
   * การยืนยันรายฉบับ (การ์ดข้อ 4) จึงไม่มีค่านี้มา
   */
  /**
   * เอกสารที่ผู้มีอำนาจกด "ไม่เกี่ยวข้อง" — ใช้ได้เฉพาะฉบับที่แอดมินตั้งเป็นไม่บังคับ
   *
   * แยกจาก `acknowledgements` เพราะความหมายต่างกันคนละเรื่อง: อันบนคือ "อ่านแล้วเห็นชอบ"
   * ซึ่งลง `legal_acceptance` เป็นหลักฐานว่าหน่วยงานยอมรับเงื่อนไข ส่วนอันนี้คือ
   * "ฉบับนี้ไม่เกี่ยวกับหน่วยงานเรา" ซึ่งไม่ใช่การยอมรับ จึงไม่ลงตารางนั้น แต่ต้องเก็บไว้
   * ใน `confirmation_payload_json` ไม่งั้นย้อนหลังจะแยกไม่ออกระหว่าง "ตั้งใจข้าม"
   * กับ "ตอนนั้นยังไม่มีเอกสารฉบับนี้"
   */
  notApplicable: z.array(z.object({ versionId: z.string() })).default([]),
  attestationText: z.string().trim().min(1).max(500).optional(),
  confirmationText: z.string().trim().min(1).max(2000),
});

const reviewSchema = z.object({
  action: z.enum(["approve", "request_revision", "reject", "recall"]),
  note: z.string().trim().optional(),
  signature: signatureSchema.optional(),
});

/** ด่านที่การอนุมัติคือการลงนามบนเอกสาร จึงต้องมี signature มาด้วย */
const SIGNING_TASKS: Record<string, ConfirmationType> = {
  [ReviewTaskType.ORGANIZATION_APPROVAL]: ConfirmationType.ORGANIZATION_APPROVAL,
  [ReviewTaskType.BDI_FINAL_APPROVAL]: ConfirmationType.BDI_FINAL_APPROVAL,
};

/**
 * จุดตัดสินใจเดียวสำหรับทุกด่าน — ใครทำได้ขึ้นกับ **active review_task** ไม่ใช่ status
 *
 * ลำดับด่าน: BDI_OFFICER_REVIEW → ORGANIZATION_APPROVAL → BDI_FINAL_APPROVAL
 * ผลที่ใช้ได้ต่อด่านถูกบังคับใน lib/workflow.ts ตามตารางในภาพของ sheet `review_task`
 */
organizationRouter.post("/:id/review", async (req, res, next) => {
  /** ทรานแซกชันของด่าน commit แล้ว — ความล้มเหลวหลังจากนี้ (audit, แจ้งเตือน) ต้องไม่ตอบ 500 ให้คำสั่งที่สำเร็จไปแล้ว */
  let committed = false;
  try {
    const session = req.session!;
    const parsed = reviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
      return;
    }
    const { action, note, signature } = parsed.data;

    if (action !== "approve" && (note?.length ?? 0) < 10) {
      res.status(400).json({
        error: "validation",
        fields: { note: "กรุณาระบุสิ่งที่ต้องแก้ไขอย่างน้อย 10 ตัวอักษร" },
      });
      return;
    }

    const request = await prisma.organizationRegistrationRequest.findUnique({
      where: { id: req.params.id },
      include: { organization: true },
    });
    if (!request) {
      res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานนี้" });
      return;
    }
    // หน่วยงานที่ถูกระงับหรือยุติ — ทุกด่าน ทุกผล recall ด้วย ตรวจซ้ำใน transaction อีกชั้น (`lib/organization-freeze.ts`)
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

    // ใครมีสิทธิ์ปิด task นี้ — role ที่ตรงกับด่าน หรือเป็นผู้รับมอบหมายโดยตรง
    // ตารางเดียวกับที่ lib/queue.ts ใช้ตอบว่า "ใบไหนเป็นงานของตำแหน่งฉัน" — เดิมเขียนซ้ำไว้ตรงนี้
    // ถ้าสองที่ไม่ตรงกัน หน้ารายการจะโชว์ใบที่กดต่อไม่ได้ หรือซ่อนใบที่กดได้
    /**
     * ผู้ใช้คนนี้ปิดด่านชนิดนี้ของคำขอนี้ได้ไหม — **ตัดสินจาก role** และด่านของฝั่งหน่วยงาน
     * ต้องเป็นคนของหน่วยงานเจ้าของคำขอด้วย (`mayCloseTask()`)
     *
     * เดิมด่าน `ORGANIZATION_APPROVAL` มีทางที่สองต่อท้ายด้วย OR: อีเมลของผู้ใช้ตรงกับ
     * `request.approverEmail` ที่กรอกไว้ในฟอร์ม ก็ปิดด่านได้โดยไม่ต้องมี role
     * ผู้ดำเนินการของหน่วยงานจึงกรอกอีเมลตัวเองในช่องผู้มีอำนาจกระทำการแทน แล้วลงนาม
     * รับรองคำขอที่ตัวเองนำส่งได้ — **โดยไม่ต้องมีบทบาทที่สองด้วยซ้ำ** กฎ
     * *หนึ่งผู้ใช้ = หนึ่งบทบาท* จึงปิดรูนี้ไม่ได้ ต้องตัดทางที่สองทิ้งคู่กัน (2026-09-03)
     *
     * ไม่มีเคสที่ผู้มีอำนาจฯ ตัวจริงเสีย: `ensureApproverAccount()` มอบ
     * `ORGANIZATION_APPROVER` ให้ตั้งแต่ตอนที่ด่านนี้ถูกเปิด ถ้าบัญชีเขา ACTIVE อยู่แล้ว
     * หรือออก activation key ให้ แล้ว `completeActivation()` มอบ role ตอนเปิดใช้งาน —
     * พอถึงเวลาที่กดได้ เขาถือ role นั้นเสมอ อีเมลที่กรอกในฟอร์มไม่ใช่หลักฐานของสิทธิ์
     */
    const canAction = (taskType: ReviewTaskType) =>
      mayCloseTask(session, taskType, request.organizationId);

    /**
     * `recall` — ทางออกเดียวของคำขอที่ค้างอยู่กับผู้มีอำนาจฯ ที่เข้าระบบไม่ได้
     *
     * ไม่ได้เพิ่ม `BDI_OFFICER` ลงใน `TASK_TYPE_ROLES` เพราะ `ROLE_TASK_TYPES` คำนวณ
     * จากตารางนั้นด้วยการกลับด้าน ด่านของผู้มีอำนาจฯ จะไปโผล่ในคิว "งานของฉัน" ของ
     * ผู้ประสานงานของ BDI ทุกคนทันที ทั้งที่กฎที่ต้องการแคบกว่านั้นมาก — ดู recallRefusal()
     */
    if (action === "recall") {
      const refusal = await recallRefusal(session, task, request);
      if (refusal) {
        res.status(refusal.status).json({ error: refusal.error, message: refusal.message });
        return;
      }
    } else if (!canAction(task.taskType)) {
      /**
       * "ไม่มีสิทธิ์" กับ "คำขอเดินไปแล้ว" ไม่ใช่เรื่องเดียวกัน และเดิมตอบเหมือนกันหมด
       *
       * เคสที่เกิดจริงบ่อยกว่า: ผู้มีอำนาจกระทำการแทนเปิดหน้าไว้ ระหว่างนั้นคำขอถูกปิดด่าน
       * ของเขาไปแล้ว (คนอื่นทำ หรือเขาเองทำจากอีกแท็บ) พอกดลงนาม active task กลายเป็น
       * ด่านของ BDI ซึ่งเขาแตะไม่ได้ ระบบเลยตอบว่า "คุณไม่มีสิทธิ์ดำเนินการขั้นตอนนี้"
       * ทั้งที่เขามีสิทธิ์เต็มที่ในด่านของตัวเอง — ข้อความนั้นส่งเขาไปหาปัญหาเรื่องสิทธิ์
       * ที่ไม่มีอยู่จริง แทนที่จะบอกว่าหน้าจอที่ถืออยู่เป็นข้อมูลเก่า
       *
       * แยกโดยถามว่า "ด่านที่เขาทำได้ของคำขอนี้ ปิดไปแล้วหรือยัง" ถ้าปิดแล้ว = เดินไปแล้ว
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

    const result =
      action === "approve"
        ? task.taskType === ReviewTaskType.BDI_OFFICER_REVIEW
          ? ReviewResult.PASSED
          : ReviewResult.APPROVED
        : action === "reject"
          ? ReviewResult.REJECTED
          : ReviewResult.RETURNED;

    /**
     * สองด่านสุดท้ายอนุมัติด้วยการลงนามบนเอกสาร ไม่ใช่กดปุ่มผ่านเฉย ๆ
     *
     * ตรวจให้จบก่อนเปิด transaction: ถ้ารายการเอกสารที่ผู้ใช้กดเห็นชอบไม่ครบหรือไม่ตรงกับ
     * ที่เผยแพร่อยู่ ต้องให้กลับไปอ่านใหม่ ไม่ใช่ปิด task ไปแล้วค่อยพบว่าหลักฐานไม่ครบ
     */
    const confirmationType = SIGNING_TASKS[task.taskType];
    let signedVersionIds: string[] = [];
    let notApplicableVersionIds: string[] = [];
    /** ชุดเอกสารที่ตรวจกับผู้ลงนามก่อนเปิด transaction — ตรวจซ้ำข้างในหลังล็อกแถวคำขอ */
    let checkedVersionIds: string[] | null = null;

    if (confirmationType && result === ReviewResult.APPROVED) {
      if (!signature) {
        res.status(400).json({
          error: "signature_required",
          message: "ขั้นตอนนี้ต้องลงนามบนเอกสารข้อตกลง กรุณาอ่านเอกสารให้ครบทุกฉบับแล้วกดลงนาม",
        });
        return;
      }

      /**
       * ชุดเดียวกับที่หน้าจอเพิ่งแสดงให้เขาอ่าน — ฉบับที่ฝั่งหน่วยงานเคยกด "ไม่เกี่ยวข้อง"
       * ไม่ถูกถามซ้ำที่ด่านของ BDI เพราะ BDI ต้องเห็นชอบเฉพาะชุดที่หน่วยงานยอมรับจริง
       *
       * ตอนที่ผู้มีอำนาจของหน่วยงานเป็นคนกดเอง task ใบนี้ยังเป็น PENDING อยู่ `requestDocuments`
       * จึงคืนทั้งชุดมาให้เขาเลือกใหม่ ไม่ได้ยึดการกดข้ามของรอบก่อนไว้
       */
      const { documents: expected, notApplicable: alreadySkipped } = await requestDocuments(
        prisma,
        LEGAL_SCOPES.ORGANIZATION_REGISTRATION,
        { subjectType: SUBJECT, subjectId: request.id },
      );
      if (expected.length + alreadySkipped.length === 0) {
        res.status(503).json({
          error: "no_legal_documents",
          message: "ยังไม่มีเอกสารที่เกี่ยวข้องที่เผยแพร่ในระบบ กรุณาแจ้งผู้ดูแลระบบ",
        });
        return;
      }

      const acknowledged = new Set(signature.acknowledgements.map((a) => a.versionId));
      const skipped = new Set(signature.notApplicable.map((d) => d.versionId));

      /**
       * ข้ามได้เฉพาะฉบับที่ไม่บังคับ — ฉบับบังคับที่ถูกส่งมาใน `notApplicable`
       * ต้องถูกปฏิเสธ ไม่ใช่เงียบ ๆ ยอมรับ ไม่งั้นหน้าเว็บที่ผิดพลาดจะข้ามเอกสารบังคับได้
       */
      const skippedRequired = expected.filter((doc) => doc.isRequired && skipped.has(doc.versionId));
      if (skippedRequired.length > 0) {
        res.status(400).json({
          error: "required_document_skipped",
          message:
            `เอกสาร ${skippedRequired.map((d) => d.code).join(" ")} เป็นเอกสารบังคับ ` +
            `จึงกด "ไม่เกี่ยวข้อง" ไม่ได้ ต้องอ่านและเห็นชอบ`,
        });
        return;
      }

      const missing = expected.filter(
        (doc) => !acknowledged.has(doc.versionId) && !(doc.isRequired === false && skipped.has(doc.versionId)),
      );
      if (missing.length > 0) {
        res.status(400).json({
          error: "documents_not_acknowledged",
          message:
            `ยังมีเอกสารที่ยังไม่ได้เห็นชอบ: ${missing.map((d) => d.code).join(" ")} — ` +
            "เอกสารอาจถูกปรับปรุงเป็นฉบับใหม่ระหว่างที่เปิดหน้านี้อยู่ กรุณาโหลดหน้าใหม่แล้วอ่านอีกครั้ง",
        });
        return;
      }

      // ลงนามเฉพาะฉบับที่เห็นชอบจริง ฉบับที่ข้ามไม่นับเป็นการยอมรับ
      checkedVersionIds = expected.map((d) => d.versionId).sort();
      signedVersionIds = expected.filter((doc) => !skipped.has(doc.versionId)).map((d) => d.versionId);
      notApplicableVersionIds = expected
        .filter((doc) => skipped.has(doc.versionId))
        .map((d) => d.versionId);
    }

    /** ผู้ถือ role เดิมที่เสียสิทธิ์ตอนผูกผู้มีอำนาจ — ประกาศหลัง commit */
    /** ที่นั่งผู้มีอำนาจฯ ที่ recall ปล่อยคืน — เขียน audit หลัง commit */
    let releasedSeat: ReleasedSeat | null = null;
    /** ผู้มีอำนาจฯ ที่ด่านถัดไปเปิดให้ และเพิ่งได้รับคำเชิญหรือไม่ — ใช้จัดลำดับอีเมลหลัง commit */
    let approverToNotify: ApproverToNotify | null = null;
    /** บัญชี คีย์ และ role ที่ `ensureApproverAccount()` เพิ่งทำ — เขียน audit หลัง commit */
    let approverAccount: ApproverAccountOutcome | null = null;
    /** ค่าที่อนุมัติขั้นสุดท้ายเขียนทับทะเบียนหน่วยงาน — `ORGANIZATION_ACTIVATED` หลัง commit */
    let activatedMaster: Partial<RequestRow["organization"]> | null = null;

    const outcome = await prisma.$transaction(async (tx) => {
      await lockRequestRow(tx, SUBJECT, request.id);
      // FOR SHARE — การระงับที่เข้ามาระหว่างนี้ต้องรอ transaction นี้ commit ก่อน
      await assertOrganizationOperable(tx, request.organizationId);
      /**
       * ชุดเอกสารที่ลงนามต้องยังเป็นชุดของคำขอ ณ วินาทีที่ปิดด่าน (bug scan ข้อ 40)
       *
       * ชุดเอกสารถูกอ่านก่อน transaction นี้ ถ้า BDI เผยแพร่เวอร์ชันใหม่เข้ามาพอดีในช่วงนั้น คำขอจะได้ชุดเอกสารใหม่
       * แต่ลายมือชื่อเป็นของเวอร์ชันเก่า แล้วเดินต่อจนหน่วยงาน ACTIVE โดยไม่เคยถูกขอให้ลงนามเวอร์ชันใหม่
       * ล็อกแถวคำขอ (คู่กับ `applyToOpenRegistrations()` ที่ล็อกแถวเดียวกัน) แล้วอ่านชุดเอกสารซ้ำ
       */
      if (checkedVersionIds) {
        const current = await requestDocuments(tx, LEGAL_SCOPES.ORGANIZATION_REGISTRATION, {
          subjectType: SUBJECT,
          subjectId: request.id,
        });
        const now = current.documents.map((d) => d.versionId).sort();
        if (now.length !== checkedVersionIds.length || now.some((id, i) => id !== checkedVersionIds![i])) {
          throw new WorkflowError(
            "stale_documents",
            "เอกสารมีเวอร์ชันใหม่ระหว่างที่เปิดหน้านี้อยู่ กรุณาโหลดหน้าและอ่านอีกครั้ง",
            400,
          );
        }
      }
      /**
       * recall ไม่เรียก `startTask()` — ด่านนี้ไม่เคยมีใครเปิด การประทับ `started_at`
       * ให้มันตอนที่ผู้ประสานงานของ BDI กดยกเลิก จะทำให้ timeline เล่าว่าผู้มีอำนาจฯ เคยเปิดอ่าน
       * ทั้งที่เขายังเข้าระบบไม่ได้ด้วยซ้ำ — `completeTask()` ปิด task ที่ยัง PENDING ได้อยู่แล้ว
       */
      if (action !== "recall") await startTask(tx, task.id, session.sub);
      await completeTask(tx, {
        taskId: task.id,
        result,
        comment: note ?? null,
        commentVisibility: "ORGANIZATION",
        actorId: session.sub,
        ...(action === "recall" ? { resultDetail: { recalledBy: ROLE_CODES.BDI_OFFICER } } : {}),
      });

      if (action === "recall") {
        releasedSeat = await releaseApproverSeat(tx, {
          email: request.approverEmail,
          organizationId: request.organizationId,
          taskIds: [task.id],
          actorId: session.sub,
          reason: note ?? "ยกเลิกผลการตรวจสอบ",
        });
      }

      /**
       * หลักฐานการลงนาม เขียนใน transaction เดียวกับการปิด task
       *
       * ชื่อผู้ลงนามถูก snapshot ลง confirmation_payload_json ด้วย ไม่ได้พึ่ง displayName
       * ของบัญชีตอนอ่าน — เอกสารที่ลงนามแล้วต้องไม่เปลี่ยนชื่อตามเมื่อผู้ใช้แก้โปรไฟล์
       *
       * legal_acceptance เขียนเฉพาะฝ่ายหน่วยงาน: ตารางนี้คือ "ใครยอมรับเอกสารฉบับใด"
       * ซึ่งคือหน่วยงานผู้ลงทะเบียน การลงนามของ BDI เป็นการเห็นชอบของสำนักงาน
       * ไม่ใช่การยอมรับเงื่อนไข จึงมีแต่ signature_confirmation
       */
      if (confirmationType && signature && result === ReviewResult.APPROVED) {
        /**
         * ชื่อที่ปรากฏบนเอกสาร
         *
         * session ถือแค่ id กับอีเมล (ตั้งใจให้เบา) จึงต้องอ่านชื่อจากฐานข้อมูล
         * ฝ่ายหน่วยงานใช้ชื่อจาก snapshot ของคำขอก่อนชื่อบนบัญชี เพราะชื่อในคำขอคือชื่อที่
         * หน่วยงานกรอกว่าเป็นผู้มีอำนาจกระทำการแทน และเป็นชื่อที่ปรากฏในย่อหน้าคู่สัญญา
         * ข้างบนของเอกสารฉบับเดียวกัน — สองที่ต้องเป็นชื่อเดียวกัน
         */
        const account = await tx.userAccount.findUnique({
          where: { id: session.sub },
          select: NAME_FIELDS,
        });
        const isOrgSide = confirmationType === ConfirmationType.ORGANIZATION_APPROVAL;
        const signedFirst = isOrgSide ? request.approverFirstnameTh : (account?.firstnameTh ?? null);
        const signedLast = isOrgSide ? request.approverLastnameTh : (account?.lastnameTh ?? null);
        // ตกกลับไปที่อีเมลได้ที่นี่ที่เดียว — ลายมือชื่อต้องมีอะไรสักอย่างเสมอ
        const signedName =
          fullNameTh(
            isOrgSide
              ? {
                  prefixTh: request.approverPrefixTh,
                  firstnameTh: signedFirst,
                  lastnameTh: signedLast,
                }
              : account,
          ) || session.email;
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
              /**
               * เก็บชื่อกับนามสกุลแยกด้วย เพราะเอกสารบางฉบับมีช่อง "ชื่อ" กับ "นามสกุล"
               * แยกกัน ({{bdi_approver.firstName}} / {{bdi_approver.lastName}}) แยกจากชื่อเต็มย้อนหลัง
               * ทำได้แค่เดาจากช่องว่าง จึงเก็บตอนที่ยังรู้แน่ดีกว่า
               */
              signedFirstName: signedFirst,
              signedLastName: signedLast,
              documentVersionIds: signedVersionIds,
              notApplicableVersionIds,
            },
            ipAddress: clientIp(req),
            userAgent: req.get("user-agent") ?? null,
            createdBy: session.sub,
          },
        });
        // เก็บค่าของทุกช่องในเอกสาร ณ ตอนลงนาม — เปิดอ่านภายหลังได้เนื้อหาเดิม ยกเว้นบรรทัดพิมพ์
        await snapshotAgreement(tx, {
          subject: { subjectType: SUBJECT, subjectId: request.id },
          reviewTaskId: task.id,
          versionIds: signedVersionIds,
          request: await toApiShape(request),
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
              /**
               * ติ๊กยืนยันว่าอ่านครบทีละฉบับ ไม่ใช่กดปุ่มเดียวรวบทุกฉบับ —
               * sheet แยกสองวิธีนี้ไว้ และตอนนี้ตรงกับ CHECKBOX จริง ๆ
               */
              acceptanceMethod: AcceptanceMethod.CHECKBOX,
              // เวลาที่ติ๊กของฉบับนั้น ไม่ใช่เวลาที่กดลงนามตอนท้าย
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

      if (result === ReviewResult.PASSED && task.taskType === ReviewTaskType.BDI_OFFICER_REVIEW) {
        const approver = await ensureApproverAccount(tx, request);
        approverToNotify = { id: approver.id, invited: approver.invited };
        approverAccount = approver;
        await openTask(tx, {
          subjectType: SUBJECT,
          subjectId: request.id,
          taskType: ReviewTaskType.ORGANIZATION_APPROVAL,
          assignedUserId: approver.id,
          assignedRole: ROLE_CODES.ORGANIZATION_APPROVER,
          assignedById: session.sub,
          actorId: session.sub,
        });
      }

      if (result === ReviewResult.APPROVED && task.taskType === ReviewTaskType.ORGANIZATION_APPROVAL) {
        if (!(await hasRoleHolder(ROLE_CODES.BDI_FINAL_APPROVER, BDI_ORGANIZATION_ID))) {
          throw new WorkflowError(
            "no_reviewer",
            "ยังไม่มีผู้อนุมัติ BDI ในระบบ กรุณาติดต่อผู้ดูแล",
            503,
          );
        }
        await openTask(tx, {
          subjectType: SUBJECT,
          subjectId: request.id,
          taskType: ReviewTaskType.BDI_FINAL_APPROVAL,
          assignedRole: ROLE_CODES.BDI_FINAL_APPROVER,
          assignedById: session.sub,
          actorId: session.sub,
        });
      }

      // อนุมัติขั้นสุดท้าย — หน่วยงานเปิดใช้งานจริง
      if (result === ReviewResult.APPROVED && task.taskType === ReviewTaskType.BDI_FINAL_APPROVAL) {
        await tx.organizationRegistrationRequest.update({
          where: { id: request.id },
          data: { approvedAt: new Date(), updatedBy: session.sub },
        });
        const master = {
          status: OrganizationStatus.ACTIVE,
          // รหัสที่ผู้ใช้ยืนยันในฟอร์มมีน้ำหนักกว่าที่ admin กรอกไว้ตอนสร้าง
          organizationCode: request.organizationCode ?? request.organization.organizationCode,
          /**
           * ระบบเป็นเจ้าของชื่อ (หน่วยงานที่ admin สร้างไว้ก่อน) — ใช้ชื่อบนทะเบียน ไม่ใช่ snapshot ของคำขอ
           *
           * ฟอร์มไม่ส่งชื่อที่ล็อกอยู่ snapshot จึงค้างค่าตอนเปิดร่าง ส่วนหน้าจอและ A0 ที่ผู้มีอำนาจลงนามอ่านชื่อจากทะเบียน
           * (`toApiShape()`) ถ้า admin แก้ชื่อระหว่างทาง การอนุมัติจะเขียนชื่อเก่ากลับทับทะเบียน แล้ว A0 ที่ลงนามไปแล้ว
           * จะ render ด้วยชื่อที่ไม่มีใครลงนาม (bug scan ข้อ 48)
           */
          nameTh: systemOrganizationName(request) ?? request.organizationNameTh ?? request.organization.nameTh,
          nameEn: request.organizationNameEn,
          addressLine: request.organizationAddressLine,
          road: request.organizationRoad,
          provinceCode: request.organizationProvinceCode,
          districtCode: request.organizationDistrictCode,
          subDistrictCode: request.organizationSubdistrictCode,
          postalCode: request.organizationPostalCode,
          phone: request.organizationPhone,
          phoneExtension: request.organizationPhoneExtension,
          email: request.organizationEmail,
          websiteUrl: request.organizationWebsite,
        };
        /**
         * เขียนแบบมีเงื่อนไข ไม่ใช่ update ตรง ๆ — หน่วยงานที่ถูกระงับหรือยุติต้องไม่กลับเป็น ACTIVE เพราะคำขอที่ค้างอยู่
         * ผ่านด่านสุดท้าย (ข้อสังเกต P-03) ด่านที่หัว handler กับใน transaction กันไว้แล้ว ตรงนี้คือตาข่ายชั้นสุดท้าย:
         * ไม่มีแถวไหนถูกเขียน = ทั้งการอนุมัติ rollback
         */
        /**
         * รหัสหน่วยงานถูกตรวจว่าไม่ซ้ำตอนนำส่งเท่านั้น — ถ้าระหว่างทางรหัสนี้ไปอยู่กับหน่วยงานอื่น การเขียนข้างล่างจะชน unique
         * แล้วผู้มีอำนาจของ BDI ได้แค่ "ข้อมูลนี้มีอยู่ในระบบแล้ว" โดยไม่รู้ว่าอะไรซ้ำ บอกให้ชัดว่าต้องให้ผู้ดูแลระบบแก้รหัส (ข้อ 48)
         */
        const codeOwner = await tx.organization.findUnique({
          where: { organizationCode: master.organizationCode },
          select: { id: true },
        });
        if (codeOwner && codeOwner.id !== request.organizationId) {
          throw new WorkflowError(
            "organization_code_taken",
            `รหัสหน่วยงาน ${master.organizationCode} ถูกใช้กับหน่วยงานอื่นแล้ว จึงอนุมัติไม่ได้ กรุณาแจ้งผู้ดูแลระบบให้แก้รหัสของหน่วยงานนี้ก่อน`,
            409,
          );
        }
        const activated = await tx.organization.updateMany({
          where: { id: request.organizationId, status: { notIn: [...FROZEN_ORGANIZATION_STATUSES] } },
          data: {
            ...master,
            activatedAt: new Date(),
            activatedBy: session.sub,
            updatedBy: session.sub,
          },
        });
        if (activated.count === 0) {
          const current = await tx.organization.findUniqueOrThrow({
            where: { id: request.organizationId },
            select: { status: true },
          });
          throw organizationFrozenError(current.status);
        }
        activatedMaster = master;
      }

      if (result === ReviewResult.REJECTED) {
        await tx.organizationRegistrationRequest.update({
          where: { id: request.id },
          data: { rejectedAt: new Date(), updatedBy: session.sub },
        });
      }

      return syncStatus(tx, request);
    });
    committed = true;

    await logAudit({
      action:
        result === ReviewResult.REJECTED
          ? AuditAction.REQUEST_REJECTED
          : result === ReviewResult.RETURNED
            ? AuditAction.REQUEST_RETURNED
            : outcome.status === RequestStatus.APPROVED
              ? AuditAction.REQUEST_APPROVED
              : AuditAction.REQUEST_SUBMITTED,
      subjectType: AuditSubject.ORGANIZATION_REGISTRATION_REQUEST,
      subjectId: request.id,
      organizationId: request.organizationId,
      after: { taskType: task.taskType, result, note },
    });

    /**
     * ทะเบียนหน่วยงานเปลี่ยนจากอะไรเป็นอะไร — diff กับแถวหน่วยงานที่อ่านมาพร้อมคำขอก่อน transaction
     * (ค่าที่ admin กรอกไว้ตอนสร้าง หรือค่าตั้งต้นตอนผู้ใช้เปิดหน่วยงานเอง) ไม่ใช่กับคำขอ
     * ตัวแปรถูกตั้งใน callback ของ transaction ซึ่ง TS ตามไม่เห็น — แบบเดียวกับ `releasedSeat` ข้างล่าง
     */
    if (activatedMaster) {
      const master: Partial<RequestRow["organization"]> = activatedMaster;
      const diff = sanitizeDiff(diffFields(request.organization, master));
      await logAudit({
        action: AuditAction.ORGANIZATION_ACTIVATED,
        subjectType: AuditSubject.ORGANIZATION,
        subjectId: request.organizationId,
        organizationId: request.organizationId,
        before: diff?.before,
        after: diff?.after,
        metadata: {
          activated_via: "REVIEW_API",
          request_number: request.requestNumber,
          fields_changed: Object.keys(diff?.after ?? {}),
        },
      });
      /**
       * หน่วยงานเพิ่ง ACTIVE — ถ้าเอกสารกฎหมายฉบับใดเผยแพร่เวอร์ชันใหม่ไปแล้วโดยที่คำขอนี้ลงนามเวอร์ชันก่อนหน้า
       * (การเผยแพร่ชนกับการลงนาม หรือเผยแพร่ระหว่างที่คำขอรอ BDI โดยผู้มีอำนาจข้ามฉบับนั้นไม่ได้) เปิดงานลงนามให้ทันที
       * การเผยแพร่เลือกเฉพาะหน่วยงานที่ ACTIVE ณ ตอนนั้น หน่วยงานนี้จึงไม่มีทางถูกเลือก (bug scan ข้อ 40)
       */
      await catchUpReacceptance({ organizationId: request.organizationId, actorId: session.sub });
    }

    if (confirmationType && result === ReviewResult.APPROVED) {
      await logAudit({
        action: AuditAction.DOCUMENT_SIGNED,
        subjectType: AuditSubject.ORGANIZATION_REGISTRATION_REQUEST,
        subjectId: request.id,
        organizationId: request.organizationId,
        after: { confirmationType, documentVersionIds: signedVersionIds },
      });
    }

    /**
     * ผลของการกดผ่านด่านแรกต่อบัญชีผู้มีอำนาจฯ — แถวละเหตุการณ์ตาม subject ของมัน
     *
     * บัญชี PENDING กับคีย์เกิดพร้อมกันตอนยังไม่มีบัญชี ส่วนบัญชี PENDING เดิม (เคยถูกเชิญแล้วยังไม่เปิด)
     * ได้คีย์ใบใหม่แทนใบเก่า และบัญชีที่เปิดแล้วได้ role แทนคีย์ รหัส `ACTIVATION_KEY_ISSUED` มีอยู่ก่อน
     * การ์ด activity log แต่ทางนี้เพิ่งเขียนครั้งแรก จึงปิดเลขบัตรตามกติกาของ diff ใหม่ (`sanitizeState()`)
     * ต่างจากแถวของ `POST /api/admin/invitations` ที่ยังเก็บแบบเดิมรอ BDI ตัดสิน
     */
    if (approverAccount) {
      const approver: ApproverAccountOutcome = approverAccount;
      if (approver.accountCreated) {
        await logAudit({
          action: AuditAction.USER_ACCOUNT_CREATED,
          subjectType: AuditSubject.USER_ACCOUNT,
          subjectId: approver.id,
          organizationId: request.organizationId,
          after: sanitizeState(approver.account),
          metadata: {
            created_via: "REVIEW_API",
            request_number: request.requestNumber,
            activation_key_id: approver.activationKeyId,
            role: ROLE_CODES.ORGANIZATION_APPROVER,
          },
        });
      }
      if (approver.activationKeyId) {
        await logKeysRevoked(approver.revokedKeys, {
          revokedVia: "REVIEW_API",
          replacedByKeyId: approver.activationKeyId,
        });
        await logAudit({
          action: AuditAction.ACTIVATION_KEY_ISSUED,
          subjectType: AuditSubject.USER_ACTIVATION_KEY,
          subjectId: approver.activationKeyId,
          organizationId: request.organizationId,
          // key ชุดเดียวกับแถวของ `POST /api/admin/invitations` ต่างกันที่เลขบัตรถูกปิด
          after: sanitizeState({
            email: approver.account.email,
            cid: approver.account.cid,
            role: ROLE_CODES.ORGANIZATION_APPROVER,
            name: approver.account.displayName,
            userAccountId: approver.id,
          }),
          metadata: {
            issued_via: "REVIEW_API",
            reason: "APPROVER_INVITATION",
            request_number: request.requestNumber,
          },
        });
        // หลัง commit และหลังแถว audit — คำขอความเห็นชอบเข้าคิวช้ากว่านี้หนึ่งนาที (SIGNATORY_REQUEST_DELAY_MS) ลำดับจึงยังเหมือนเดิม
        if (approver.invitation) {
          await queueInvitationEmail({
            userAccountId: approver.id,
            activationKeyId: approver.activationKeyId,
            rawKey: approver.invitation.rawKey,
            expiresAt: approver.invitation.expiresAt,
            organizationId: request.organizationId,
            organizationName: approver.invitation.organizationName,
          });
        }
      }
      if (approver.roleAssignmentId) {
        await logAudit({
          action: AuditAction.ROLE_ASSIGNED,
          subjectType: AuditSubject.USER_ROLE_ASSIGNMENT,
          subjectId: approver.roleAssignmentId,
          organizationId: request.organizationId,
          after: {
            userAccountId: approver.id,
            role: ROLE_CODES.ORGANIZATION_APPROVER,
            organizationId: request.organizationId,
          },
          metadata: {
            assigned_via: "REVIEW_API",
            request_number: request.requestNumber,
          },
        });
      }
    }

    /**
     * เขียนหลัง commit และเขียนแยกจาก REQUEST_RETURNED ข้างบน — สองเหตุการณ์นี้ตอบ
     * คนละคำถาม ("คำขอถูกส่งกลับ" กับ "คำเชิญไปหาที่อยู่ไหนและถูกยกเลิกไปแล้ว")
     * และแถวนี้คือหลักฐานเดียวที่เหลือเมื่อบัญชี PENDING ถูกลบทิ้งไปด้วย
     */
    if (releasedSeat) {
      const seat: ReleasedSeat = releasedSeat;
      await logAudit({
        action: AuditAction.APPROVER_INVITATION_RECALLED,
        subjectType: AuditSubject.ORGANIZATION_REGISTRATION_REQUEST,
        subjectId: request.id,
        organizationId: request.organizationId,
        before: { email: seat.email, cid: seat.cid, displayName: seat.displayName, status: seat.status },
        after: { accountDeleted: seat.accountDeleted, keptBecause: seat.keptBecause ?? undefined },
        metadata: { note, recalled_via: "REVIEW_API" },
      });
      // บัญชีที่ลบไม่ได้ถูกเพิกถอนคำเชิญแทน — บัญชีที่ถูกลบไม่มีรายการนี้ (คีย์หายไปพร้อมบัญชี)
      await logKeysRevoked(seat.revokedKeys, { revokedVia: "REVIEW_API" });
    }

    await dispatchReviewNotifications(request, task.taskType, result, note, approverToNotify);

    const fresh = await prisma.organizationRegistrationRequest.findUniqueOrThrow({
      where: { id: request.id },
      include: { organization: true },
    });

    /**
     * ลงนามแล้ว — สร้าง A0 ทับด้วยฉบับที่มีลายมือชื่อ (และตราเห็นชอบเมื่อเป็นด่านสุดท้าย)
     *
     * ทำนอก transaction โดยตั้งใจ ตามแบบเดียวกับ dataset-requests.ts: การเรนเดอร์เอกสาร
     * ต้องคุยกับ LibreOffice และเขียนลง object storage ซึ่งใช้เวลาเป็นวินาที ไม่ควรถือ
     * transaction ของฐานข้อมูลไว้ (ค่า timeout ปกติของ Prisma คือ 5 วินาที) และถ้าขั้นนี้ล้ม
     * การลงนามที่บันทึกไปแล้วต้องไม่ถูกย้อน — หลักฐานอยู่ใน signature_confirmation
     * เรียบร้อยแล้ว เอกสารสร้างซ้ำได้จากหลักฐานนั้นเสมอ
     *
     * ฉบับก่อนหน้ากลายเป็น REPLACED ไม่ได้ถูกลบ จึงยังตรวจย้อนได้ว่าผู้ลงนามเห็นอะไร
     */
    let agreementRendered = true;
    if (confirmationType && result === ReviewResult.APPROVED) {
      try {
        const shape = await toApiShape(fresh);
        // ทุกฉบับที่มี placeholder ไม่ใช่แค่ A0 — ฉบับอื่นอาจมีช่องลงนามของตัวเองด้วย
        await renderPlaceholderDocuments(prisma, {
          request: { ...shape, submittedAt: fresh.submittedAt },
          printedByName: fullName(shape.contactPrefix, shape.contactFirstName, shape.contactLastName),
          actorId: session.sub,
        });
      } catch (err) {
        agreementRendered = false;
        console.error("[organizations] สร้างเอกสารข้อตกลงฉบับลงนามไม่สำเร็จ — ดูบรรทัด [capture] ถัดไป");
        // การลงนาม commit ไปแล้ว คำขอตอบ 200 — ถ้าไม่เก็บตรงนี้ เอกสารฉบับลงนามที่ขาดไปจะไม่มีใครเห็นนอกจาก docker logs
        captureError(err, { req, tag: "render.agreement-after-commit" });
      }
    }

    res.json({ organization: await toApiShape(fresh), agreementRendered });
  } catch (err) {
    // ให้ตัวจัดการท้าย index.ts ตอบ — คำตอบหน้าตาเดิม และ 5xx (ตัวแปลงล่มระหว่างเรนเดอร์ก่อน commit) ถูกเก็บเป็น issue
    if (err instanceof DocumentRenderError) {
      next(err);
      return;
    }
    /**
     * ด่านถูกปิดและ commit ไปแล้ว แต่ขั้นหลัง commit ล้ม (ฐานข้อมูลสะดุดตอนเขียนแจ้งเตือน เป็นต้น) — bug scan ข้อ 11
     * เดิมผู้กดได้ 500 ทั้งที่คำสั่งสำเร็จ กดซ้ำก็ได้ 409 จึงไม่รู้ว่าเกิดอะไรขึ้น ตอบ 200 พร้อมคำเตือน และเก็บ error ไว้ให้ผู้ดูแลตามต่อ
     */
    if (committed) {
      captureError(err, { req, tag: "review.after-commit" });
      const again = await prisma.organizationRegistrationRequest
        .findUnique({ where: { id: req.params.id }, include: { organization: true } })
        .catch(() => null);
      res.json({
        organization: again ? await toApiShape(again).catch(() => null) : null,
        agreementRendered: false,
        warnings: ["ดำเนินการสำเร็จแล้ว แต่ระบบแจ้งผู้เกี่ยวข้องไม่ครบ กรุณาแจ้งผู้ดูแลระบบให้ตรวจสอบการแจ้งเตือนของคำขอนี้"],
      });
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
 * ผู้มีอำนาจกระทำการแทนต้องมี user_account ก่อน เพราะ review_task.assigned_user_id
 * เป็น NOT NULL — สร้างบัญชี PENDING พร้อม activation key ให้ถ้ายังไม่มี
 * (ขั้นที่ 1–3 ของ "Suggested lifecycle" ใน sheet `activation_key`)
 */
/**
 * ผู้มีอำนาจกระทำการแทนที่กรอกมา ใช้กับหน่วยงานนี้ได้หรือไม่
 *
 * เดิมกฎพวกนี้อยู่ใน `ensureApproverAccount()` ที่เดียว ซึ่งทำงานตอน **ผู้ประสานงานของ BDI
 * กด PASSED** — คนละคนและห่างจากตอนกรอกฟอร์มหลายวัน คนที่เห็น error จึงแก้ไม่ได้
 * และคนที่แก้ได้ก็ไม่เห็น ตอนนี้ย้ายมาเรียกตั้งแต่ตอนนำส่ง (`POST /:id/submit`) ด้วย
 * โดยยังคงไว้ที่เดิมเป็น backstop เพราะระหว่างนำส่งกับอนุมัติ คนอื่นอาจจับจอง
 * เลขบัตรหรือ role ไปก่อนได้
 *
 * **ข้อความที่ตอบกลับต่างกันสองฝั่ง**: ฝั่งฟอร์ม (ผู้ใช้) บอกแค่ว่าใช้ค่านี้ไม่ได้ ห้าม
 * เอ่ยชื่อหน่วยงาน อีเมล หรือตัวตนของเจ้าของข้อมูลเดิม เพราะคนกรอกฟอร์มเป็นใครก็ได้
 * การบอกว่าเลขบัตรนี้เป็นของใครคือการยืนยันข้อมูลส่วนบุคคลให้คนนอก — รายละเอียด
 * ไปอยู่ใน audit แทน ส่วนฝั่ง admin API ไม่ mask เพราะเรียกได้เฉพาะผู้ประสานงานของ BDI
 */
/**
 * ประโยคปิดท้ายของทุกเคส — ทางออกเมื่อผู้กรอกแก้เองไม่ได้
 *
 * ข้อความฝั่งฟอร์มบอกได้แค่ว่า "ค่านี้ใช้ไม่ได้" ห้ามบอกว่าเป็นของใคร (ดูคอมเมนต์ของ
 * `approverConflict()`) ผู้กรอกจึงมีโอกาสเจอทางตัน เช่นผู้มีอำนาจฯ คนเดิมถูกผูกไว้กับ
 * หน่วยงานอื่นด้วยความเข้าใจผิด — คนที่แก้ได้คือผู้ประสานงานของ BDI ซึ่งเห็นข้อมูล
 * ที่ไม่ mask ผ่าน admin API การ์ด "org officer กรอก invalid email/cid org approver"
 * สั่งให้บอกทางนั้นไว้ทุกครั้ง
 */
const APPROVER_CONFLICT_CONTACT =
  "หากตรวจสอบแล้วยังดำเนินการต่อไม่ได้ กรุณาติดต่อผู้ประสานงานของ BDI";

interface ApproverConflict {
  /** ข้อความใต้ **ทั้งสองช่อง** — ปัญหาเป็นเรื่องของคู่อีเมล/เลขบัตร แก้ได้ทั้งสองทาง */
  fields: { signatoryEmail: string; signatoryNationalId: string };
  /** สรุปเหตุผลหนึ่งประโยค ใช้เป็นหัวเรื่องของกล่องเตือนบนฟอร์ม และของ WorkflowError */
  reason: string;
}

function conflictOf(
  reason: string,
  fields: { signatoryEmail: string; signatoryNationalId: string },
): ApproverConflict {
  return { reason, fields };
}

async function approverConflict(
  db: Db,
  params: { email: string; cid: string | null; organizationId: string },
): Promise<ApproverConflict | null> {
  const { cid, organizationId } = params;
  // ทุกทางที่เขียน user_account.email เขียนตัวพิมพ์เล็ก (emailSchema · draftEmailSchema ·
  // migration 20260918160000) ค้นด้วยตัวพิมพ์เล็กจึงเจอบัญชีเดิมแม้ผู้เรียกส่งค่าดิบมา
  const email = params.email.toLowerCase();

  const existing = await db.userAccount.findUnique({
    where: { email },
    select: { id: true, cid: true },
  });

  /**
   * ที่นั่งผู้มีอำนาจอนุมัติของหน่วยงานนี้ต้องว่าง หรือเป็นของคนที่กรอกมานี่เอง
   * (2026-09-13 — กติกาเดียวกับ `POST /api/admin/invitations`)
   *
   * เกิดได้เมื่อคำขอใบก่อนเดินไปถึงด่านลงนามแล้ว (ผู้มีอำนาจฯ เปิดใช้งานบัญชีและถือ role
   * แล้ว) แต่จบลงที่ปฏิเสธ หน่วยงานจึงยังไม่ ACTIVE และยื่นใบใหม่ได้ ถ้าใบใหม่กรอกคนละคน
   * ของเดิม `assignRole()` จะเตะคนแรกออกตอนผู้ประสานงานของ BDI กดผ่าน ตอนนี้
   * `assignRole()` ปฏิเสธแทน จึงต้องบอกตั้งแต่ตอนกรอก ไม่ใช่ให้เจ้าหน้าที่เจอ 409 แทน
   * คนกรอกหลายวันให้หลัง — ข้อความ mask เหมือนเคสอื่นในฟังก์ชันนี้ ไม่บอกว่าคนเดิมคือใคร
   */
  const seatRoleId = await roleIdByCode(db, ROLE_CODES.ORGANIZATION_APPROVER);
  const seatHolder = await roleSeatTaken(db, {
    organizationId,
    roleId: seatRoleId,
    exceptUserAccountId: existing?.id,
  });
  if (seatHolder) {
    return conflictOf(
      "หน่วยงานนี้มีผู้มีอำนาจอนุมัติที่ใช้งานอยู่แล้ว ระบบไม่เปลี่ยนตัวผ่านคำขอจดทะเบียน — " +
        "การเปลี่ยนตัวต้องยุติบัญชีคนเดิมก่อน",
      {
        signatoryEmail: "หน่วยงานนี้มีผู้มีอำนาจอนุมัติที่ใช้งานอยู่แล้ว กรอกเป็นคนอื่นไม่ได้",
        signatoryNationalId: "หน่วยงานนี้มีผู้มีอำนาจอนุมัติที่ใช้งานอยู่แล้ว กรอกเป็นคนอื่นไม่ได้",
      },
    );
  }

  if (!existing) {
    // อีเมลนี้ยังไม่มีบัญชี — เลขบัตรจึงต้องว่างด้วย ไม่งั้นเป็นของคนอื่น
    if (cid) {
      const sameCid = await db.userAccount.findUnique({ where: { cid }, select: { id: true } });
      if (sameCid) {
        return conflictOf(
          "เลขบัตรประชาชนนี้มีบัญชีอื่นในระบบใช้อยู่แล้ว แต่อีเมลที่กรอกยังไม่มีบัญชี จึงไม่ใช่คนเดียวกัน",
          {
            signatoryNationalId: "เลขบัตรประชาชนนี้มีบัญชีอื่นในระบบใช้อยู่แล้ว",
            signatoryEmail: "อีเมลนี้ยังไม่มีบัญชีในระบบ จึงไม่ใช่เจ้าของเลขบัตรที่กรอก",
          },
        );
      }
    }
    return null;
  }

  /**
   * อีเมลมีบัญชีอยู่แล้ว แต่เลขบัตรที่กรอกไม่ตรงกับของบัญชีนั้น
   *
   * เดิมเคสนี้ผ่านไปเงียบ ๆ เพราะ `existing ?? create` ใช้บัญชีเดิมโดยไม่เคยอ่าน
   * `approverCid` ที่กรอกมาเลย — กรอกอีเมลของคนหนึ่งกับเลขบัตรของอีกคนจึงผ่าน
   * แล้วระบบเก็บเลขของเจ้าของอีเมลไว้ ThaID ก็ไปเทียบกับเลขนั้น ทั้งที่ฟอร์มบอกอีกอย่าง
   */
  if (cid && existing.cid && existing.cid !== cid) {
    return conflictOf(
      "อีเมลนี้มีบัญชีในระบบอยู่แล้ว และบัญชีนั้นผูกกับเลขบัตรประชาชนคนละเลขกับที่กรอก",
      {
        signatoryEmail: "อีเมลนี้ผูกกับเลขบัตรประชาชนคนละเลขกับที่กรอก",
        signatoryNationalId: "เลขบัตรประชาชนไม่ตรงกับบัญชีที่ใช้อีเมลนี้",
      },
    );
  }

  /**
   * หนึ่งบัญชี = หนึ่งหน่วยงาน (2026-08-30) และ **หนึ่งผู้ใช้ = หนึ่งบทบาท** (2026-09-03)
   *
   * เงื่อนไขคือ "ถือบทบาทอื่นใดอยู่หรือไม่" ไม่ใช่ "อยู่หน่วยงานอื่นหรือไม่" อีกแล้ว
   * ของเดิมกันแค่ role ระดับหน่วยงานของ **หน่วยงานอื่น** ซึ่งเปิดช่องไว้สองทาง:
   * ผู้ดำเนินการของหน่วยงานนี้เองกรอกอีเมลตัวเองในช่องผู้มีอำนาจฯ ได้ (แล้วนำส่งคำขอ
   * เองและลงนามรับรองคำขอของตัวเอง) และผู้ประสานงานของ BDI ก็ถูกกรอกได้ เพราะบทบาทฝั่ง
   * BDI ไม่อยู่ใน ORGANIZATION_SCOPED_ROLES
   *
   * ที่ยกเว้นคือผู้มีอำนาจฯ **ของหน่วยงานนี้เอง** — คนเดิมที่ถูกกรอกซ้ำในคำขอถัดไป
   * ต้องผ่านได้ ไม่งั้นหน่วยงานยื่นคำขอใบที่สองไม่ได้เลย (`assignRole()` มองว่าเป็น no-op)
   */
  const approverRoleId = await roleIdByCode(db, ROLE_CODES.ORGANIZATION_APPROVER);
  const heldElsewhere = await db.userRoleAssignment.findFirst({
    where: {
      userAccountId: existing.id,
      NOT: { roleId: approverRoleId, organizationId },
      ...activeAssignmentWhere(),
    },
    select: { id: true },
  });
  if (heldElsewhere) {
    return conflictOf(
      "อีเมลนี้มีบทบาทอื่นในระบบอยู่แล้ว และผู้ใช้หนึ่งคนมีได้บทบาทเดียว",
      {
        signatoryEmail:
          "อีเมลนี้มีบทบาทอื่นในระบบอยู่แล้ว ใช้เป็นผู้มีอำนาจอนุมัติของหน่วยงานไม่ได้",
        signatoryNationalId:
          "หากแก้อีเมล กรุณากรอกเลขบัตรประชาชนของบุคคลเดียวกันให้ตรงกันด้วย",
      },
    );
  }

  return null;
}

/**
 * สิ่งที่ `ensureApproverAccount()` ทำลงฐานข้อมูล — ออกมากับผลของ transaction ให้ route เขียน audit
 * หลัง commit (ข้างในเขียนไม่ได้: audit ใช้ prisma ตัวหลัก rollback แล้วจะเหลือแถวของบัญชีที่ไม่เคยเกิด)
 * เดิมไม่มีอะไรออกมาเลย บัญชี คีย์ และ role ที่เกิดตอนผู้ประสานงานของ BDI กดผ่านจึงไม่มีแถว audit สักแถว
 */
interface ApproverAccountOutcome {
  id: string;
  invited: boolean;
  /** บัญชีของผู้มีอำนาจฯ ตามที่อยู่ในฐานข้อมูลตอนจบ transaction — ค่าที่แถว audit เก็บ */
  account: {
    email: string;
    cid: string | null;
    displayName: string;
    accountType: AccountType;
    status: UserAccountStatus;
  };
  /** บัญชีเพิ่งถูกสร้างในรอบนี้ (อีเมลนี้ยังไม่เคยมีบัญชี) */
  accountCreated: boolean;
  /** คีย์ใบใหม่ของคำเชิญ — null ถ้าบัญชี ACTIVE แล้ว (ได้ role แทน) */
  activationKeyId: string | null;
  /** assignment ที่มอบใหม่จริง — null ถ้าไม่ได้มอบ หรือ `assignRole()` เป็น no-op */
  roleAssignmentId: string | null;
  /** คีย์ใบเก่าของบัญชี PENDING เดิมที่ถูกแทนที่ด้วยใบใหม่ */
  revokedKeys: RevokedKey[];
  /**
   * คีย์ดิบของคำเชิญที่ต้องเข้าคิวอีเมลหลัง commit — null ถ้าไม่ได้ออกคีย์ ถือได้แค่ในหน่วยความจำของคำขอนี้ ไม่ลงฐานข้อมูลแบบอ่านได้
   * (แถว outbox เก็บแบบเข้ารหัส) เดิมอีเมลถูกส่งจากใน transaction ทันที ส่งออกไปได้แม้ transaction จะ rollback ทีหลัง
   */
  invitation: { rawKey: string; expiresAt: Date; organizationName: string } | null;
}

async function ensureApproverAccount(
  tx: Prisma.TransactionClient,
  request: RequestRow,
): Promise<ApproverAccountOutcome> {
  /**
   * ตัวพิมพ์เล็กเสมอ — บัญชีที่สร้างตรงนี้คือบัญชีที่ล็อกอิน (`emailSchema`) และ
   * `approverConflict()` จะค้นหาด้วยตัวพิมพ์เล็ก ร่างเก่าที่เก็บ "Somchai@x.go.th" ไว้
   * เคยกลายเป็นบัญชีที่ค้นไม่เจอทั้งสองทาง (การ์ด "BUG ส่งชื่อ approver ไม่ได้")
   */
  const email = request.approverEmail?.toLowerCase();
  if (!email) {
    throw new WorkflowError("no_approver", "คำขอนี้ยังไม่ได้ระบุอีเมลผู้มีอำนาจกระทำการแทน");
  }

  /**
   * บัญชีที่เพิ่งสร้างให้ผู้มีอำนาจยังไม่ activate — ถ้าฟอร์มไม่ได้กรอกชื่อไทยมา
   * `display_name` จะเป็นค่าว่าง ไม่ใช่อีเมล เพราะอีเมลไปโผล่บนเอกสารข้อตกลงไม่ได้
   * (ดู lib/person-name.ts) ชื่อจริงจะถูกเติมตอน activate อยู่แล้ว
   */
  const displayName = fullNameTh({
    prefixTh: request.approverPrefixTh,
    firstnameTh: request.approverFirstnameTh,
    lastnameTh: request.approverLastnameTh,
  });

  const existing = await tx.userAccount.findUnique({ where: { email } });

  /**
   * `user_account.cid` เป็น unique — หนึ่งเลขบัตรหนึ่งบัญชี
   *
   * เกิดได้จริงเมื่อผู้มีอำนาจคนเดียวกันถูกกรอกด้วยอีเมลคนละใบในสองคำขอ หรือกรอก
   * เลขบัตรผิดไปตรงกับของคนอื่น ถ้าปล่อยให้ create ชน P2002 คนกรอกฟอร์มจะเห็นแค่
   * ข้อผิดพลาดรวม ๆ ตอนกดนำส่ง โดยไม่รู้ว่าต้องกลับไปแก้ช่องไหน
   */
  /**
   * backstop — กฎเดียวกับที่ `POST /:id/submit` เช็คไปแล้ว
   *
   * ห้ามถอดออกแม้จะเช็คตอนนำส่งแล้ว เพราะระหว่างนำส่งกับอนุมัติห่างกันหลายวัน
   * คนอื่นจับจองเลขบัตรหรือ role ระดับหน่วยงานไปก่อนได้
   */
  const conflict = await approverConflict(tx, {
    email,
    cid: request.approverCid,
    organizationId: request.organizationId,
  });
  if (conflict) {
    throw new WorkflowError("approver_conflict", conflict.reason, 409);
  }

  /**
   * ผู้มีอำนาจที่ถูกระงับอยู่ — หยุดที่ด่านนี้ ไม่ออกคีย์ให้
   *
   * คีย์ใบนั้นใช้ไม่ได้ (`refuseSuspendedInvitation()` ใน routes/auth.ts) และหลัง `reinstate`
   * ก็ยังใช้ไม่ได้เพราะบัญชี ACTIVE แล้ว คำขอจะค้างรอลงนามโดยไม่มีใครถือ role ตอบที่นี่
   * ทรานแซกชันจึงย้อนกลับ คำขออยู่ที่ด่านเดิม เจ้าหน้าที่คุยกับผู้ดูแลระบบ แล้วกดผ่านอีกครั้ง
   * หรือส่งกลับให้หน่วยงานระบุคนใหม่
   *
   * ไม่ใส่ใน `approverConflict()` เพราะตัวนั้นตอบหน่วยงานตอนนำส่งด้วย สถานะบัญชีของคนอื่น
   * ไม่ใช่เรื่องที่ผู้กรอกฟอร์มควรรู้
   */
  // DEACTIVATED ที่ยังมี `suspended_at` = ถูกระงับอยู่ตอนถูกยุติ — ออกคีย์ให้เท่ากับยกการระงับโดยไม่ผ่านผู้ดูแลระบบ (ข้อ 49)
  if (
    existing?.status === UserAccountStatus.SUSPENDED ||
    (existing?.status === UserAccountStatus.DEACTIVATED && existing.suspendedAt)
  ) {
    throw new WorkflowError(
      "approver_suspended",
      `บัญชีผู้มีอำนาจ (${email}) ถูกระงับอยู่ กรุณาติดต่อผู้ดูแลระบบ ` +
        `หรือส่งกลับให้หน่วยงานระบุคนใหม่`,
      409,
    );
  }

  const account =
    existing ??
    (await tx.userAccount.create({
      data: {
        email,
        cid: request.approverCid,
        prefixTh: request.approverPrefixTh,
        firstnameTh: request.approverFirstnameTh,
        lastnameTh: request.approverLastnameTh,
        phoneNumber: request.approverPhoneNumber,
        phoneNumberExtension: request.approverPhoneNumberExtension,
        positionTh: request.approverPositionTh,
        departmentTh: request.approverDepartmentTh,
        displayName,
        accountType: AccountType.ORGANIZATION,
        status: UserAccountStatus.PENDING,
        createdBy: SYSTEM_USER_ID,
        updatedBy: SYSTEM_USER_ID,
      },
    }));

  /** ออกคำเชิญให้ในรอบนี้หรือไม่ — ผู้เรียกใช้ตัดสินว่าต้องหน่วงอีเมลฉบับถัดไป */
  let invited = false;
  let activationKeyId: string | null = null;
  let invitation: ApproverAccountOutcome["invitation"] = null;
  let roleAssignmentId: string | null = null;
  let revokedKeys: RevokedKey[] = [];

  if (account.status === UserAccountStatus.ACTIVE) {
    // มีบัญชีอยู่แล้ว — ผูก role ผู้มีอำนาจให้กับหน่วยงานนี้ ผู้ถือคนเดิม (ถ้ามี) เสียสิทธิ์
    // ตรงนี้ ผู้เรียกต้องแจ้งเขาหลัง transaction commit
    const assignment = await assignRole(tx, {
      userAccountId: account.id,
      roleCode: ROLE_CODES.ORGANIZATION_APPROVER,
      organizationId: request.organizationId,
      actorId: SYSTEM_USER_ID,
    });
    if (assignment.created) roleAssignmentId = assignment.id;
  } else {
    // ยังไม่มีบัญชีใช้งานได้ — ออก activation key ให้ไปสมัคร
    const issued = await issueActivationKey(tx, {
      userAccountId: account.id,
      organizationId: request.organizationId,
      roleCode: ROLE_CODES.ORGANIZATION_APPROVER,
    });
    activationKeyId = issued.record.id;
    revokedKeys = issued.revokedKeys;
    // อีเมลเข้าคิวหลัง commit (ผู้เรียก) — ชื่อที่หน่วยงานกรอกในคำขอมาก่อนชื่อในทะเบียน เป็นชื่อที่ผู้รับเพิ่งเห็นในฟอร์ม
    invitation = {
      rawKey: issued.key,
      expiresAt: issued.record.expiresAt,
      organizationName: request.organizationNameTh ?? request.organization.nameTh,
    };
    invited = true;
  }

  return {
    id: account.id,
    invited,
    account: {
      email: account.email,
      cid: account.cid,
      displayName: account.displayName,
      accountType: account.accountType,
      status: account.status,
    },
    accountCreated: !existing,
    activationKeyId,
    roleAssignmentId,
    revokedKeys,
    invitation,
  };
}

/**
 * ผู้ประสานงานของ BDI กด "ยกเลิกผลการตรวจสอบ" กับคำขอนี้ได้หรือไม่ — คืนเหตุผลเมื่อไม่ได้
 *
 * ทางนี้ปิดด่านของคนอื่นแทนเขา จึงแคบไว้สี่ชั้น ให้เหลือเฉพาะกรณีที่เจ้าของด่านทำเองไม่ได้จริง ๆ:
 *
 *   1. ต้องถือ `BDI_OFFICER` — เป็นคนที่กดผ่านจนคำเชิญถูกส่งออกไป จึงเป็นคนที่ถอนคืนได้
 *   2. ต้องเป็นด่าน `ORGANIZATION_APPROVAL` — ด่านอื่นเจ้าของยังกดเองได้ทั้งหมด
 *   3. task ต้องยังเป็น `PENDING` — ถ้ามีคนเปิดแล้วแปลว่าเขาเข้าถึงคำขอได้ ให้เขาส่งกลับเอง
 *   4. บัญชีผู้มีอำนาจฯ ต้องยังไม่ `ACTIVE` — เปิดใช้งานแล้วแปลว่าอีเมลส่งถึงจริงและ ThaID
 *      ยืนยันเลขบัตรไปแล้ว ข้อมูลสองช่องนั้นจึงไม่ผิด ที่เหลือคือการ "เปลี่ยนตัวคน" ซึ่งเป็น
 *      การถอดผู้ใช้จริงออกจากหน่วยงาน — คำสั่งของผู้ดูแลระบบ ไม่ใช่ของเจ้าหน้าที่ตรวจสอบ
 */
async function recallRefusal(
  session: { roles: RoleCode[] },
  task: { taskType: ReviewTaskType; status: ReviewTaskStatus },
  request: { approverEmail: string | null },
): Promise<{ status: number; error: string; message: string } | null> {
  if (!session.roles.includes(ROLE_CODES.BDI_OFFICER)) {
    return {
      status: 403,
      error: "forbidden",
      message: "เฉพาะผู้ประสานงานของ BDI เท่านั้นที่ยกเลิกผลการตรวจสอบได้",
    };
  }

  if (task.taskType !== ReviewTaskType.ORGANIZATION_APPROVAL) {
    return {
      status: 409,
      error: "invalid_state",
      message:
        `ยกเลิกผลการตรวจสอบได้เฉพาะตอนที่คำขอรอผู้มีอำนาจอนุมัติของหน่วยงานลงนาม — ` +
        `ตอนนี้คำขออยู่ขั้น "${REVIEW_TASK_TYPE_LABELS[task.taskType]}"`,
    };
  }

  if (task.status !== ReviewTaskStatus.PENDING) {
    return {
      status: 409,
      error: "already_started",
      message:
        "ผู้มีอำนาจอนุมัติของหน่วยงานเปิดคำขอนี้แล้ว จึงยกเลิกผลการตรวจสอบแทนเขาไม่ได้ — " +
        "ให้เขาเป็นผู้กดส่งกลับแก้ไขเอง",
    };
  }

  if (request.approverEmail) {
    const account = await prisma.userAccount.findUnique({
      where: { email: request.approverEmail.toLowerCase() },
      select: { status: true },
    });
    if (account?.status === UserAccountStatus.ACTIVE) {
      return {
        status: 409,
        error: "approver_active",
        message:
          "ผู้มีอำนาจอนุมัติของหน่วยงานเปิดใช้งานบัญชีแล้ว อีเมลและเลขบัตรประชาชนจึงยืนยันแล้วว่าถูกต้อง " +
          "ถ้าชื่อหรือตำแหน่งผิด ให้เขากดส่งกลับแก้ไขเอง และถ้าหน่วยงานต้องการเปลี่ยนตัวผู้มีอำนาจอนุมัติ " +
          "ให้แจ้งผู้ดูแลระบบ",
      };
    }
  }

  return null;
}

/** ผู้มีอำนาจฯ ที่ต้องได้รับคำขอความเห็นชอบ และเพิ่งถูกออกคำเชิญให้ในรอบเดียวกันหรือไม่ */
interface ApproverToNotify {
  id: string;
  invited: boolean;
}

/**
 * ระยะห่างระหว่างอีเมลคำเชิญเข้าใช้งานระบบกับอีเมลขอความเห็นชอบ เมื่อสองฉบับเกิดจากการกดครั้งเดียว
 *
 * คำเชิญส่งเองทันทีจาก `ensureApproverAccount()` (ถือ raw key) ส่วนคำขอความเห็นชอบเดินผ่าน
 * outbox — ถ้าไม่หน่วง ทั้งสองถึงกล่องจดหมายในวินาทีเดียวกันและเรียงสลับกันได้ ผู้รับเห็น
 * "ขอความเห็นชอบ" ก่อน "คำเชิญ" ทั้งที่ยังไม่มีบัญชี (feedback 2026-09-21) ตัดสินใจหน่วงหนึ่งนาที
 * แทนการรอจนเขาลงทะเบียนเสร็จ เพราะพอเขา login เข้ามาก็เจอหน้าที่บอกให้เห็นชอบอยู่แล้ว
 * การรอจึงทำให้ฉบับที่สองไม่มีความหมาย
 */
const SIGNATORY_REQUEST_DELAY_MS = 60_000;

async function dispatchReviewNotifications(
  request: RequestRow,
  taskType: ReviewTaskType,
  result: ReviewResult,
  note: string | undefined,
  approver: ApproverToNotify | null = null,
) {
  const name = request.organizationNameTh ?? request.organization.nameTh;
  /** ชื่อกับรหัสเดินทางไปกับอีเมลด้วยกันเสมอ — snapshot ของคำขอมาก่อน แล้วค่อยถอยไปที่หน่วยงาน */
  const org = { name, code: request.organizationCode ?? request.organization.organizationCode };
  const members = await organizationMemberIds(request.organizationId);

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
    subjectLabel: `${name} — ${request.requestNumber}`,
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

  if (taskType === ReviewTaskType.BDI_OFFICER_REVIEW && approver) {
    /**
     * ผ่าน outbox ไม่ใช่ `sendSignatoryRequest()` ตรง ๆ — คิวมี `scheduled_at` ให้จัดลำดับ
     * ตามคำเชิญได้ และผู้มีอำนาจฯ ได้ notification ในระบบด้วย (บัญชี PENDING รับได้ ตาม sheet)
     * ตัวอีเมลประกอบตอนส่งใน workers/render.ts จากด่านที่เปิดอยู่จริง จึงพา progress ไปเอง
     */
    await notifyUsers([approver.id], {
      type: NotificationType.REQUEST_SUBMITTED,
      title: "มีคำขอลงทะเบียนหน่วยงานรอความเห็นชอบจากคุณ",
      message: name,
      subjectType: SUBJECT,
      subjectId: request.id,
      organizationId: request.organizationId,
      scheduledAt: approver.invited ? new Date(Date.now() + SIGNATORY_REQUEST_DELAY_MS) : undefined,
    });
    return;
  }

  if (taskType === ReviewTaskType.ORGANIZATION_APPROVAL) {
    await notifyUsers(await bdiApproverIds(), {
      type: NotificationType.REQUEST_SUBMITTED,
      title: "มีคำขอรออนุมัติขั้นสุดท้าย",
      message: name,
      subjectType: SUBJECT,
      subjectId: request.id,
      organizationId: request.organizationId,
    });
    return;
  }

  if (taskType === ReviewTaskType.BDI_FINAL_APPROVAL) {
    await notifyUsers([...members.users, ...members.approvers, submitterIfMember(request.createdBy, members)], {
      type: NotificationType.REQUEST_APPROVED,
      title: "หน่วยงานได้รับอนุมัติแล้ว",
      message: `${name} เปิดใช้งานเรียบร้อย`,
      subjectType: SUBJECT,
      subjectId: request.id,
      organizationId: request.organizationId,
    });
  }
}
