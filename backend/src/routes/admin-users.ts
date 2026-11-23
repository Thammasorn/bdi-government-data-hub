/**
 * จัดการบัญชีที่เปิดใช้งานแล้ว — `/api/admin/users` (ไม่มี UI ยิง API ด้วย `x-admin-token`)
 *
 * คู่กับ `admin.ts` ที่ดูแล "คำเชิญ" คือบัญชีที่ยัง `PENDING` ยังไม่เคยเข้าระบบ เส้นแบ่ง
 * ระหว่างสองไฟล์คือสถานะบัญชี ไม่ใช่ชนิดของงาน:
 *
 *   PENDING  → `DELETE /admin/invitations/:id` ลบแถวจริง คืนทั้งอีเมลและเลขบัตร
 *   ACTIVE ↑ → ที่นี่ ไม่มีการลบจริงเลย มีแต่ `DEACTIVATED`
 *
 * **ลบบัญชีที่เปิดใช้งานแล้วไม่ได้ และเปิดให้ทำก็ไม่ได้** ฐานข้อมูลกันไว้เองด้วย FK สามใบ:
 * `legal.legal_acceptance` · `signature.signature_confirmation` ·
 * `review.review_task.assigned_user_id` ทั้งหมดเป็น `ON DELETE RESTRICT` คนที่เคยยอมรับ
 * เอกสาร เคยลงนาม หรือเคยถูกมอบหมายงานในสายอนุมัติ ลบด้วย SQL ตรง ๆ ยังไม่ผ่าน
 *
 * ### เลขบัตรกับอีเมลเป็นตัวระบุคนละชนิด
 *
 * `cid` คือ **คน** — ถาวร ไม่ซ้ำทั้งประเทศ เป็นของคนอื่นไม่ได้ จึงไม่มีคำสั่งไหนปล่อยคืน
 * `email` คือ **กล่องจดหมาย** — เปลี่ยนมือได้จริง (อีเมลกลางของฝ่ายถูกส่งต่อให้เจ้าหน้าที่
 * คนใหม่) จึงปล่อยคืนได้ แต่ต้องเป็นคำสั่งที่ตั้งใจเรียก ไม่ใช่ผลข้างเคียงของการปิดบัญชี
 *
 * ผลคือ "สร้างบัญชีใหม่ด้วยเลขบัตรเดิม" ไม่มีอยู่ในระบบ — คนเดิมที่กลับเข้ามาใช้
 * `reinvite` แถวเดิม เพราะ `legal_acceptance` กับ `signature` ชี้มาที่บัญชี ถ้าแตกคนคนเดียว
 * เป็นสองแถว ระบบจะตอบไม่ได้ว่าใครลงนามเอกสาร A0–A3 ฉบับนั้น
 *
 * ### ไม่ mask ข้อมูล
 *
 * ทุก endpoint ในไฟล์นี้ตอบข้อมูลจริงโดยไม่ปิดบัง ต่างจากฝั่งฟอร์มจดทะเบียนที่ปิด
 * เพราะที่นั่นคนกรอกเป็นใครก็ได้ ส่วน `x-admin-token` อยู่ใน `.env` ผู้ประสานงานของ BDI
 * เท่านั้นที่เรียกได้ และเขาต้องรู้ว่าต้องไปแก้ที่บัญชีใบไหน
 */
import { Router } from "../lib/async-route.js";
import { z } from "zod";
import {
  AccountType,
  ActivationKeyStatus,
  Prisma,
  RequestStatus,
  RoleAssignmentStatus,
  SessionRevokeReason,
  SubjectType,
  UserAccountStatus,
  type OrganizationStatus,
} from "@prisma/client";

import { prisma } from "../db.js";
import { env } from "../env.js";
import { adminActorId, currentContext } from "../lib/context.js";
import { thaiDuration } from "../lib/duration.js";
import { NAME_FIELDS, fullNameTh } from "../lib/person-name.js";
import { AuditAction, AuditSubject, diffFields, logAudit, sanitizeState } from "../lib/audit.js";
import {
  activeAssignmentWhere,
  assignRole,
  derivedAssignmentStatus,
  issueActivationKey,
  logKeysRevoked,
  pendingInvitationFor,
  revokeIssuedKeys,
  revokeRoleAssignments,
  roleIdByCode,
  roleSeatTaken,
  type Db,
} from "../lib/iam.js";
import { invitationTarget } from "../lib/invitation-target.js";
import { queueInvitationEmail, queuePasswordResetEmail } from "../lib/email-queue.js";
import { DELIVERY_SELECT, latestBySubject, viewOf as deliveryViewOf } from "../lib/delivery-view.js";
import { NotificationType, notifyUsers } from "../lib/notify.js";
import { PASSWORD_RESET_VIA_ADMIN, issuePasswordResetToken } from "../lib/password-reset.js";
import { ORGANIZATION_FROZEN, isOrganizationFrozen } from "../lib/organization-freeze.js";
import {
  OPEN_REGISTRATION_STATUSES,
  cancelOpenRegistrations,
  recordCancelledRegistration,
  type CancelledRegistration,
} from "../lib/organization-request-cancel.js";
import { ORGANIZATION_STATUS_LABELS, ROLE_LABELS } from "../lib/roles.js";
import { activeSessionsFor, revokeSessionsFor } from "../lib/session.js";
import { ACTIVE_STATUSES, cancelActiveTask } from "../lib/workflow.js";
import {
  BDI_ORGANIZATION_ID,
  ORGANIZATION_SCOPED_ROLES,
  ROLE_CODES,
  type RoleCode,
} from "../lib/system.js";
import {
  emailSchema,
  formatZodError,
  nationalIdSchema,
  phoneExtensionSchema,
  uuidSchema,
} from "../lib/validation.js";
import { requireAdmin } from "../middleware/auth.js";

export const adminUserRouter = Router();
adminUserRouter.use(requireAdmin);

/**
 * เหตุผลบังคับทุกคำสั่งที่ตัดสิทธิ์คน
 *
 * ไม่ใช่พิธีกรรม — `revocation_reason` กับ `suspension_reason` เป็นสิ่งเดียวที่คนถูก
 * กระทำได้เห็น (`removedFromOrganization()` อ่านมันกลับไปอธิบายให้เขาฟัง) และเป็น
 * สิ่งเดียวที่ตอบได้ว่าทำไม เมื่อมีคนมาถามย้อนหลังหลายเดือน
 */
const reasonSchema = z
  .string({ error: "ต้องระบุ reason — เหตุผลนี้ถูกบันทึกลง audit และแจ้งให้เจ้าตัวทราบ" })
  .trim()
  .min(10, "กรุณาระบุเหตุผลอย่างน้อย 10 ตัวอักษร — เหตุผลนี้ถูกบันทึกและแจ้งให้เจ้าตัวทราบ")
  .max(500);

const roleEnum = z.enum(Object.values(ROLE_CODES) as [RoleCode, ...RoleCode[]], {
  error: "role ไม่ถูกต้อง",
});

// ---------------------------------------------------------------- ตัวช่วยร่วม

/** รูปแบบเดียวที่ทุก endpoint ในไฟล์นี้คืนบัญชีกลับไป */
const accountSelect = {
  id: true,
  email: true,
  cid: true,
  prefixTh: true,
  firstnameTh: true,
  lastnameTh: true,
  displayName: true,
  phoneNumber: true,
  phoneNumberExtension: true,
  positionTh: true,
  departmentTh: true,
  accountType: true,
  status: true,
  lastLoginAt: true,
  activatedAt: true,
  suspendedAt: true,
  suspendedBy: true,
  suspensionReason: true,
  deactivatedAt: true,
  createdAt: true,
} satisfies Prisma.UserAccountSelect;

async function findAccount(id: string) {
  if (!z.string().uuid().safeParse(id).success) return null;
  return prisma.userAccount.findUnique({ where: { id }, select: accountSelect });
}

function notFound(res: import("express").Response) {
  res.status(404).json({ error: "not_found", message: "ไม่พบบัญชีที่ระบุ" });
}

/**
 * บัญชีที่ยุติแล้วซึ่งมีคำเชิญกลับรออยู่ (`POST /:id/reinvite`) — `release-identity` ต้องรอ
 *
 * ระหว่างนั้น `release-identity` จะทิ้งลิงก์ที่ยังใช้ได้ไว้บนบัญชีที่ไม่มีอีเมลใช้งานได้ ทางออกคือ
 * ให้เจ้าตัวเปิดใช้ทางลิงก์ หรือเพิกถอน / ลบคำเชิญก่อน
 */
async function refusePendingReinvite(res: import("express").Response, accountId: string, action: string): Promise<boolean> {
  const pending = await prisma.activationKey.findFirst({
    where: { userAccountId: accountId, status: ActivationKeyStatus.ISSUED, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (!pending) return false;
  res.status(409).json({
    error: "reinvite_pending",
    message:
      `บัญชีนี้มีคำเชิญกลับรอเจ้าตัวเปิดใช้งานอยู่ จึง${action}ไม่ได้ — ให้เจ้าตัวยืนยันตัวตนด้วย ThaID ทางลิงก์ในอีเมล ` +
      `หรือเพิกถอนคำเชิญนั้นก่อน (POST /api/admin/invitations/${pending.id}/revoke)`,
    activationKeyId: pending.id,
  });
  return true;
}

/** role ระดับหน่วยงานที่ยังใช้งานได้ของบัญชีนี้ พร้อมชื่อหน่วยงาน */
async function activeOrgAssignments(db: Db, userAccountId: string) {
  return db.userRoleAssignment.findMany({
    where: {
      userAccountId,
      role: { code: { in: [...ORGANIZATION_SCOPED_ROLES] } },
      ...activeAssignmentWhere(),
    },
    select: {
      id: true,
      organizationId: true,
      role: { select: { code: true } },
      organization: { select: { id: true, nameTh: true } },
    },
  });
}

/**
 * กฎ *หนึ่งบัญชี = หนึ่งหน่วยงาน* — ครอบทั้งสอง role ระดับหน่วยงานและข้ามบทบาท
 *
 * `assignRole()` บังคับแค่ทางเดียวคือ "หนึ่งหน่วยงานมีคนเดียวต่อ role" ส่วนทางกลับ
 * ไม่เคยมีอะไรกันไว้ ตรวจตรงนี้ก่อนมอบ role หรือ reactivate เสมอ และต้องตรวจ
 * **ณ ตอนที่ทำ** ไม่ใช่เชื่อสิ่งที่จริงตอนเขาจากไป
 */
async function organizationClash(db: Db, userAccountId: string, organizationId: string) {
  if (organizationId === BDI_ORGANIZATION_ID) return null;
  const held = await activeOrgAssignments(db, userAccountId);
  return held.find((a) => a.organizationId !== organizationId) ?? null;
}

/**
 * กฎ *หนึ่งผู้ใช้ = หนึ่งบทบาท* — ครอบทุก role ทั้งฝั่งหน่วยงานและฝั่ง BDI (2026-09-03)
 *
 * `organizationClash()` ข้างบนตอบคนละคำถาม (คนนี้อยู่หน่วยงานอื่นอยู่ไหม) และปล่อย
 * หน่วยงาน BDI ผ่านเสมอ ตัวนี้จึงกว้างกว่าและไม่มีข้อยกเว้น — คู่ (role, หน่วยงาน)
 * ที่กำลังจะมอบเท่านั้นที่ไม่นับ เพราะมอบซ้ำของเดิมยังเป็น no-op เหมือนเดิม
 *
 * ตรวจที่นี่เพื่อให้ได้ 409 พร้อมชื่อบทบาทและทางออก แทนที่จะไปโดน `RoleConflictError`
 * ที่ `assignRole()` โยนกลางทรานแซกชัน (ซึ่งยังคงไว้เป็นตาข่ายชั้นสุดท้าย)
 */
async function roleClash(
  db: Db,
  userAccountId: string,
  roleCode: RoleCode,
  organizationId: string,
) {
  const roleId = await roleIdByCode(db, roleCode);
  return db.userRoleAssignment.findFirst({
    where: { userAccountId, NOT: { roleId, organizationId }, ...activeAssignmentWhere() },
    select: {
      id: true,
      organizationId: true,
      role: { select: { code: true } },
      organization: { select: { nameTh: true } },
    },
  });
}

/**
 * ที่นั่ง (หน่วยงาน, role) นี้ว่างให้บัญชีนี้หรือไม่ — คืน payload 409 เมื่อไม่ว่าง
 *
 * กติกา *หนึ่งหน่วยงานมีผู้ดำเนินการหนึ่งคน ผู้มีอำนาจอนุมัติหนึ่งคน* ฉบับ 2026-09-13 ที่
 * **ปฏิเสธคนใหม่** แทนการเตะคนเดิม (ดู `assignRole()`) — เช็คล่วงหน้าตรงนี้เพื่อให้ได้
 * 409 พร้อมบอกว่าใครนั่งอยู่และต้องทำอะไรก่อน แทนที่จะโดน `RoleOccupiedError` กลาง
 * ทรานแซกชัน คำเชิญที่ยังค้างอยู่นับเป็นจองที่นั่งด้วย เหตุผลเดียวกับ `POST /invitations`
 *
 * หน่วยงาน BDI ไม่มีที่นั่ง — เจ้าหน้าที่หลายคนต่อ role เป็นเรื่องปกติ
 */
async function seatConflict(
  db: Db,
  params: { userAccountId: string; roleCode: RoleCode; organizationId: string },
) {
  if (params.organizationId === BDI_ORGANIZATION_ID) return null;
  if (!ORGANIZATION_SCOPED_ROLES.includes(params.roleCode)) return null;
  const roleId = await roleIdByCode(db, params.roleCode);
  const label = ROLE_LABELS[params.roleCode];

  const holder = await roleSeatTaken(db, {
    organizationId: params.organizationId,
    roleId,
    exceptUserAccountId: params.userAccountId,
  });
  if (holder) {
    return {
      error: "role_occupied",
      message:
        `หน่วยงานนี้มี "${label}" ครบตามจำนวนที่กำหนดแล้ว (เช่น ${holder.userAccount.email}) — ` +
        `ระบบไม่เปลี่ยนตัวให้เอง ต้องยุติบัญชีคนเดิมก่อน (POST /api/admin/users/:id/deactivate)`,
      holderUserAccountId: holder.userAccountId,
      holderEmail: holder.userAccount.email,
    };
  }

  const pending = await pendingInvitationFor(db, {
    organizationId: params.organizationId,
    roleId,
    exceptUserAccountId: params.userAccountId,
  });
  if (pending) {
    return {
      error: "invitation_pending",
      message:
        `หน่วยงานนี้มีคำเชิญ "${label}" ค้างอยู่ (${pending.userAccount.email}) — ` +
        `หากต้องการสร้างใหม่ กรุณายกเลิกคำเชิญก่อนหน้าด้วย DELETE /api/admin/invitations/${pending.id} ก่อน`,
      activationKeyId: pending.id,
      userAccountId: pending.userAccountId,
      pendingEmail: pending.userAccount.email,
    };
  }
  return null;
}

/**
 * กันไม่ให้ระงับ/ปิดเจ้าหน้าที่ BDI คนสุดท้ายของ role นั้น
 *
 * ถ้าไม่เหลือ `BDI_FINAL_APPROVER` เลยสักคน คำขอทุกใบที่เดินมาถึงด่านสุดท้ายจะค้าง
 * โดยไม่มีใครปลดได้ และคนที่ปลดได้ก็คือคนที่เพิ่งถูกปิดไป — กู้คืนได้ทางเดียวคือแก้
 * ฐานข้อมูลด้วยมือ ซึ่ง `docs/08-database-access.md` ห้ามไว้
 */
async function lastBdiHolder(db: Db, userAccountId: string) {
  const held = await db.userRoleAssignment.findMany({
    where: { userAccountId, organizationId: BDI_ORGANIZATION_ID, ...activeAssignmentWhere() },
    select: { roleId: true, role: { select: { code: true } } },
  });

  for (const assignment of held) {
    const others = await db.userRoleAssignment.count({
      where: {
        roleId: assignment.roleId,
        organizationId: BDI_ORGANIZATION_ID,
        userAccountId: { not: userAccountId },
        userAccount: { status: UserAccountStatus.ACTIVE },
        ...activeAssignmentWhere(),
      },
    });
    if (others === 0) return assignment.role.code;
  }
  return null;
}

/**
 * ผู้ดูแลระบบสั่งกับบัญชีของตัวเองผ่านหน้า /console — ตอบ 409 `self_action` แล้วคืน true
 *
 * ระงับ ยุติ ถอนบทบาท ย้าย เปลี่ยนอีเมล/เลขบัตร หรือปิด session ของตัวเอง ล้วนตัดสิทธิ์ที่ใช้สั่งอยู่ ณ ตอนนั้นทิ้ง
 * กลางคำสั่ง และไม่มีทางย้อนจากหน้าเว็บ (คนที่จะเปิดคืนให้คือผู้ดูแลอีกคน) ทาง token ไม่มีตัวตนให้เทียบ จึงไม่ถูกกัน
 */
function refuseSelfAction(res: import("express").Response, accountId: string): boolean {
  const ctx = currentContext();
  if (ctx?.adminVia !== "SESSION" || ctx.actorId !== accountId) return false;
  res.status(409).json({
    error: "self_action",
    message: "ทำกับบัญชีของตัวเองไม่ได้ — ให้ผู้ดูแลระบบอีกคนดำเนินการแทน",
  });
  return true;
}

/**
 * หน่วยงานที่ระงับหรือยุติไว้รับคนเพิ่มไม่ได้ — มอบ role หรือย้ายเข้าไม่ได้ (การ์ด "ระงับหน่วยงาน" 2026-10-31)
 * กฎเดียวกับ `POST /api/admin/invitations` ส่วนการระงับ ยุติ และถอน role ของคนที่อยู่ในนั้นแล้วยังทำได้ — นั่นคือทางออก
 */
function refuseFrozenTarget(
  res: import("express").Response,
  organization: { nameTh: string; status: OrganizationStatus },
): boolean {
  if (!isOrganizationFrozen(organization.status)) return false;
  res.status(409).json({
    error: ORGANIZATION_FROZEN,
    message:
      `หน่วยงาน "${organization.nameTh}" อยู่สถานะ "${ORGANIZATION_STATUS_LABELS[organization.status]}" ` +
      `จึงมอบบทบาทหรือย้ายผู้ใช้เข้าไม่ได้ — เปิดใช้หน่วยงานอีกครั้งก่อน`,
    organizationStatus: organization.status,
  });
  return true;
}

/**
 * ตอบ 409 `last_holder` ถ้าบัญชีนี้ถือบทบาทของ BDI ที่ไม่มีบัญชีอื่นที่ใช้งานอยู่ถือ แล้วคืน false — คืน true ถ้าทำต่อได้
 * `verb` คือคำสั่งที่กำลังจะทำ ใส่ในข้อความให้ผู้ดูแลรู้ว่าอะไรถูกกัน
 */
async function refuseLastHolder(
  res: import("express").Response,
  accountId: string,
  verb: string,
): Promise<boolean> {
  const stranded = await lastBdiHolder(prisma, accountId);
  if (!stranded) return true;
  res.status(409).json({
    error: "last_holder",
    message:
      `บัญชีนี้เป็น${ROLE_LABELS[stranded as RoleCode] ?? stranded} คนสุดท้ายที่ใช้งานอยู่ — ` +
      `${verb}แล้วจะไม่มีใครทำหน้าที่นี้ได้เลย กรุณาเชิญหรือเปิดใช้งานบัญชีอื่นในบทบาทนี้ก่อน`,
    roleCode: stranded,
  });
  return false;
}

// ---------------------------------------------------------------- ค้นหาและดู

const listQuerySchema = z.object({
  /** ค้นบางส่วนของอีเมลหรือชื่อที่แสดง */
  q: z.string().trim().min(1).optional(),
  /**
   * เลขบัตรค้นแบบตรงตัวเต็มเท่านั้น
   *
   * ค้นบางส่วนได้เท่ากับเปิดให้ไล่เดาเลขบัตรทีละหลักผ่าน endpoint นี้ ซึ่งเจ้าหน้าที่
   * ไม่ต้องการอยู่แล้ว เขาถือเลขเต็มจากเอกสารที่หน่วยงานส่งมา
   */
  cid: nationalIdSchema.optional(),
  status: z.enum(Object.values(UserAccountStatus) as [string, ...string[]]).optional(),
  role: roleEnum.optional(),
  organizationId: uuidSchema("organizationId ต้องเป็น UUID").optional(),
  /**
   * `includeFormer=1` ร่วมกับ `organizationId` — รวมบัญชีที่**เคย**ถือบทบาทในหน่วยงานนั้นแต่ถูกถอนไปแล้ว
   * (ยุติการใช้งาน ถอนบทบาท ย้ายหน่วยงาน) หน้า "สมาชิก" ของหน่วยงานใน /console ใช้ เพื่อให้หน่วยงานที่คนถูกยุติไปหมด
   * ไม่ขึ้นว่าง ๆ เหมือนไม่เคยมีใคร (การ์ด Issue 2026-10-25) ไม่มี organizationId → ไม่มีผล
   */
  includeFormer: z.enum(["1", "true"]).optional(),
  /**
   * `includeInvited=1` ร่วมกับ `organizationId` — รวมบัญชีที่มีคำเชิญเข้าหน่วยงานนั้น ไม่ว่าคำเชิญจะยังใช้ได้ ใช้แล้ว
   * หมดอายุ หรือถูกยกเลิก และส่งคำเชิญล่าสุดของหน่วยงานนั้นมาในแถว (`activationKeys`)
   *
   * คนที่ได้รับเชิญแต่ยังไม่เปิดใช้งานยังไม่มีบทบาท (บทบาทเกิดตอนเปิดใช้งาน) รายชื่อที่กรองด้วยบทบาทอย่างเดียวจึงไม่มีทาง
   * เห็นเขา หน้าหน่วยงานเคยบอก "ไม่มีสมาชิก" ทั้งที่ผู้ประสานงานได้รับเชิญไปแล้ว (การ์ด Issue 20261031-04)
   */
  includeInvited: z.enum(["1", "true"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------------------------------------------------------------- ตั้งรหัสผ่านใหม่

/**
 * ส่งลิงก์ตั้งรหัสผ่านใหม่ให้เจ้าของบัญชีทางอีเมล — การ์ด "API ให้ system admin reset
 * password ให้ user" (2026-09-18)
 *
 * ระบุบัญชีด้วย **อีเมล** ไม่ใช่ id ตามที่การ์ดเขียน: คนที่โทรมาบอกว่าลืมรหัสผ่านบอกอีเมล
 * ของตัวเองได้ แต่ไม่รู้ UUID ของแถวตัวเอง อยู่ก่อน `/:id` และไม่ชนกัน (คนละจำนวน segment)
 *
 * แอดมิน**ไม่ได้ตั้งรหัสให้** — ระบบส่งลิงก์ครั้งเดียว อายุ `PASSWORD_RESET_TTL_SECONDS`
 * ไปที่อีเมลของบัญชี แล้วเจ้าตัวตั้งเองที่ `/reset-password` แอดมินจึงไม่เคยรู้รหัสผ่าน
 * ของใคร และการตอบกลับก็ไม่มีโทเคนอยู่ในนั้น (ตอน SMTP ยังไม่ตั้ง mailer พิมพ์ลิงก์ลง log
 * ให้ทดสอบเหมือนคำเชิญ)
 *
 * รับเฉพาะบัญชี `ACTIVE`: `PENDING` ยังไม่มีรหัสผ่านให้รีเซ็ต ต้องใช้ลิงก์คำเชิญ (resend ได้
 * ที่ `POST /api/admin/invitations/:id/resend`) ส่วน `SUSPENDED`/`DEACTIVATED` ตั้งรหัสใหม่
 * ไปก็เข้าระบบไม่ได้อยู่ดี ต้อง reinstate/reactivate ก่อน — บอกทางออกในข้อความทุกกรณี
 * ตอบ 404 ตรง ๆ เมื่อไม่พบอีเมล เพราะฝั่งแอดมินไม่ปิดบังข้อมูล (ดูหัวไฟล์)
 */
adminUserRouter.post("/password-reset", async (req, res) => {
  const parsed = z.object({ email: emailSchema }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  const account = await prisma.userAccount.findUnique({
    where: { email: parsed.data.email },
    select: { id: true, email: true, status: true, ...NAME_FIELDS },
  });
  if (!account) {
    res.status(404).json({ error: "not_found", message: `ไม่พบบัญชีที่ใช้อีเมล ${parsed.data.email}` });
    return;
  }
  if (account.status !== UserAccountStatus.ACTIVE) {
    const wayOut =
      account.status === UserAccountStatus.PENDING
        ? "บัญชียังไม่ได้เปิดใช้งาน จึงยังไม่มีรหัสผ่านให้ตั้งใหม่ — ส่งลิงก์คำเชิญซ้ำด้วย POST /api/admin/invitations/:id/resend แทน"
        : account.status === UserAccountStatus.SUSPENDED
          ? "บัญชีถูกระงับอยู่ ตั้งรหัสผ่านใหม่ไปก็เข้าระบบไม่ได้ — คืนสถานะด้วย POST /api/admin/users/:id/reinstate ก่อน"
          : "บัญชีถูกยุติการใช้งานแล้ว — เชิญกลับด้วย POST /api/admin/users/:id/reinvite ก่อน";
    res.status(409).json({ error: "invalid_state", message: wayOut, status: account.status });
    return;
  }

  const { token, record } = await issuePasswordResetToken(prisma, account.id, PASSWORD_RESET_VIA_ADMIN);
  // audit ก่อนอีเมล: การส่งทำ inline (ลิงก์มีโทเคนดิบ) และ throw ได้ เดิมแถวอยู่หลังการส่ง SMTP ที่ล้ม
  // จึงพาแถวหายไปด้วยทั้งที่โทเคนถูกออกไปแล้ว — แถวนี้บอกแค่ว่า "สั่งออก" ไม่ได้บอกว่า "ส่งถึง"
  await logAudit({
    action: AuditAction.PASSWORD_RESET_REQUESTED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    metadata: {
      email: account.email,
      password_reset_token_id: record.id,
      expires_at: record.expiresAt.toISOString(),
      requested_via: PASSWORD_RESET_VIA_ADMIN,
    },
  });
  // เข้า outbox — worker ส่ง (มี retry) และหน้าจอติดตามสถานะด้วย deliveryId
  const deliveryId = await queuePasswordResetEmail({
    userAccountId: account.id,
    tokenId: record.id,
    rawToken: token,
    expiresAt: record.expiresAt,
  });

  res.status(202).json({
    deliveryId,
    userAccountId: account.id,
    email: account.email,
    expiresAt: record.expiresAt,
    message: `เข้าคิวส่งลิงก์ตั้งรหัสผ่านใหม่ไปที่ ${account.email} แล้ว ลิงก์ใช้ได้ ${thaiDuration(env.auth.passwordResetTtlSeconds)}`,
  });
});

adminUserRouter.get("/", async (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  const { q, cid, status, role, organizationId, includeFormer, includeInvited, page, pageSize } = parsed.data;
  const withFormer = Boolean(organizationId && includeFormer);
  const withInvited = Boolean(organizationId && includeInvited);

  const assignmentFilter =
    role || organizationId
      ? {
          roleAssignments: {
            some: {
              ...(role ? { role: { code: role } } : {}),
              ...(organizationId ? { organizationId } : {}),
              // อดีตสมาชิก = เคยมีแถว assignment ของหน่วยงานนี้ สถานะอะไรก็ได้ — บทบาท (`role`) ยังนับเฉพาะที่ใช้งานอยู่
              ...(withFormer ? {} : activeAssignmentWhere()),
            },
          },
        }
      : {};

  /**
   * แถว assignment ที่ส่งกลับ: ปกติเฉพาะที่ใช้งานอยู่ แต่เมื่อขออดีตสมาชิกของหน่วยงาน ต้องส่งแถวที่ถูกถอนของ**หน่วยงานนั้น**
   * มาด้วย (พร้อมวันที่และเหตุผล) ไม่งั้นหน้าจอรู้แค่ว่า "เคยอยู่" แต่บอกไม่ได้ว่าออกเมื่อไร — แถวของหน่วยงานอื่นยังเป็น
   * active-only จึงเห็นได้ว่าคนที่ย้ายไปแล้วตอนนี้อยู่ที่ไหน
   */
  const assignmentRows: Prisma.UserRoleAssignmentWhereInput = withFormer
    ? { OR: [activeAssignmentWhere(), { organizationId }] }
    : activeAssignmentWhere();

  // ผู้ได้รับเชิญเข้าหน่วยงานนี้ไม่มีแถว assignment ให้ assignmentFilter จับ — จึงเป็น "หรือ" กับคำเชิญของหน่วยงานนี้
  const membershipFilter: Prisma.UserAccountWhereInput = withInvited
    ? { OR: [assignmentFilter, { activationKeys: { some: { organizationId } } }] }
    : assignmentFilter;

  // AND ไม่ใช่ spread: ทั้งตัวกรองสมาชิกและช่องค้นหามี OR ของตัวเอง spread สองตัวลงอ็อบเจกต์เดียว ตัวหลังทับตัวแรกเงียบ ๆ
  const where: Prisma.UserAccountWhereInput = {
    ...(cid ? { cid } : {}),
    ...(status ? { status: status as UserAccountStatus } : {}),
    AND: [
      membershipFilter,
      q
        ? {
            OR: [
              { email: { contains: q, mode: "insensitive" as const } },
              { displayName: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {},
    ],
  };

  const [total, users] = await prisma.$transaction([
    prisma.userAccount.count({ where }),
    prisma.userAccount.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        ...accountSelect,
        roleAssignments: {
          where: assignmentRows,
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            status: true,
            revokedAt: true,
            revocationReason: true,
            role: { select: { code: true } },
            organization: { select: { id: true, nameTh: true } },
          },
        },
        // คำเชิญล่าสุดเข้าหน่วยงานนี้ใบเดียว — พอบอกได้ว่ารอเปิดใช้งานอยู่หรือคำเชิญตกไปแล้ว ประวัติทุกใบอยู่ที่หน้าผู้ใช้
        ...(withInvited
          ? {
              activationKeys: {
                where: { organizationId },
                orderBy: { createdAt: "desc" as const },
                take: 1,
                select: {
                  id: true,
                  status: true,
                  issuedAt: true,
                  expiresAt: true,
                  usedAt: true,
                  revokedAt: true,
                  role: { select: { code: true, nameTh: true } },
                },
              },
            }
          : {}),
      },
    }),
  ]);

  // ป้ายสถานะอีเมลคำเชิญของคีย์ที่แนบมากับแต่ละคน (หน้าสมาชิกและคำเชิญ, `includeInvited`)
  const keyIds = users.flatMap((u) => ("activationKeys" in u ? (u.activationKeys as Array<{ id: string }>).map((k) => k.id) : []));
  const deliveries = await latestBySubject(prisma, NotificationType.USER_ACTIVATION_INVITATION, keyIds);
  res.json({
    users: users.map((u) =>
      "activationKeys" in u
        ? {
            ...u,
            activationKeys: (u.activationKeys as Array<{ id: string }>).map((k) => ({
              ...k,
              emailDelivery: deliveries.get(k.id) ?? null,
            })),
          }
        : u,
    ),
    total,
    page,
    pageSize,
  });
});

adminUserRouter.get("/:id", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }

  const [assignments, keys, sessions, audit] = await Promise.all([
    // ทั้งที่ใช้งานได้และที่ถูกถอนไปแล้ว — ประวัติคือเหตุผลหลักที่เปิดหน้านี้
    prisma.userRoleAssignment.findMany({
      where: { userAccountId: account.id },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        status: true,
        effectiveFrom: true,
        effectiveUntil: true,
        revokedAt: true,
        revocationReason: true,
        role: { select: { code: true, nameTh: true } },
        organization: { select: { id: true, nameTh: true } },
      },
    }),
    prisma.activationKey.findMany({
      where: { userAccountId: account.id },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, issuedAt: true, expiresAt: true, usedAt: true },
    }),
    activeSessionsFor(account.id),
    prisma.auditEvent.findMany({
      where: { subjectType: AuditSubject.USER_ACCOUNT, subjectId: account.id },
      orderBy: { occurredAt: "desc" },
      take: 20,
      select: {
        id: true,
        action: true,
        occurredAt: true,
        actorId: true,
        beforeSummaryJson: true,
        afterSummaryJson: true,
        metadataJson: true,
      },
    }),
  ]);

  /**
   * คำขอลงทะเบียนที่จะถูกยกเลิกถ้าเอาบัญชีนี้ออกจากที่นั่งผู้ประสานงาน (ยุติบัญชี · ถอนบทบาท · ย้าย) — กล่องยืนยันของทั้งสาม
   * ปุ่มบอกเลขที่ไว้ก่อนกด ชุดสถานะเดียวกับ `cancelOpenRegistrations()` สิ่งที่หน้าจอบอกกับสิ่งที่เกิดจึงตรงกัน
   */
  const coordinatorOf = await coordinatorOrganizationIds(prisma, account.id);
  const openRegistrations =
    coordinatorOf.length === 0
      ? []
      : await prisma.organizationRegistrationRequest.findMany({
          where: { organizationId: { in: coordinatorOf }, status: { in: OPEN_REGISTRATION_STATUSES } },
          orderBy: { createdAt: "asc" },
          select: { id: true, requestNumber: true, status: true, organizationId: true },
        });

  // สถานะอีเมลของคีย์แต่ละใบ และลิงก์ตั้งรหัสผ่านฉบับล่าสุด — ป้ายบนหน้าผู้ใช้ (การ์ด "Send every email through the delivery worker")
  const [keyDeliveries, resetRow] = await Promise.all([
    latestBySubject(prisma, NotificationType.USER_ACTIVATION_INVITATION, keys.map((k) => k.id)),
    prisma.notificationDelivery.findFirst({
      where: { notification: { notificationType: NotificationType.PASSWORD_RESET, recipientUserId: account.id } },
      orderBy: { createdAt: "desc" },
      select: DELIVERY_SELECT,
    }),
  ]);

  res.json({
    user: account,
    roleAssignments: assignments.map((a) => ({ ...a, derivedStatus: derivedAssignmentStatus(a) })),
    activationKeys: keys.map((k) => ({ ...k, emailDelivery: keyDeliveries.get(k.id) ?? null })),
    passwordResetDelivery: resetRow ? deliveryViewOf(resetRow) : null,
    openRegistrations,
    sessions: sessions.map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
    })),
    // ค่าก่อน/หลังขึ้นจอในแท็บประวัติแล้ว (feedback "features 1 full" แถว 14) — แถวเปลี่ยนตัวตนของ admin เขียนเลขบัตรเต็ม
    // มาตั้งแต่ก่อนการ์ด activity log และ CLAUDE.md ห้ามแก้ payload ที่จุดเขียนเดิม จึงปิดตอนส่งออกแทน กฎเดียวกับ sanitizeDiff()
    recentAudit: audit.map((a) => ({
      ...a,
      beforeSummaryJson: summaryForScreen(a.beforeSummaryJson),
      afterSummaryJson: summaryForScreen(a.afterSummaryJson),
    })),
  });
});

/** before/after ของแถว audit ที่จะส่งให้หน้าจอ — เฉพาะ object (แถวเก่าบางแถวไม่มีหรือเป็นค่าอื่น) และปิดเลขบัตรเสมอ */
function summaryForScreen(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? sanitizeState(value) : null;
}

// ---------------------------------------------------------------- แก้ข้อมูล

const profileSchema = z
  .object({
    prefixTh: z.string().trim().max(64).nullable().optional(),
    firstnameTh: z.string().trim().max(255).nullable().optional(),
    lastnameTh: z.string().trim().max(255).nullable().optional(),
    displayName: z.string().trim().min(1).max(255).optional(),
    phoneNumber: z.string().trim().max(32).nullable().optional(),
    phoneNumberExtension: phoneExtensionSchema,
    positionTh: z.string().trim().max(255).nullable().optional(),
    departmentTh: z.string().trim().max(255).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { error: "ไม่มีฟิลด์ให้แก้" });

/**
 * แก้ได้เฉพาะโปรไฟล์ — `email` กับ `cid` ไม่อยู่ในนี้โดยตั้งใจ
 *
 * สองค่านั้นเป็น identity anchor: อีเมลคือตัวล็อกอิน เลขบัตรคือค่าที่ ThaID §2.4
 * เอาไปเทียบตอนเปิดใช้งาน การแก้จึงต้องผ่าน `POST /:id/identity` ซึ่งบังคับเหตุผล
 * ปิด session ทิ้ง เขียน audit before/after และทางหน้า /console รับเฉพาะบัญชีที่ยังไม่เคยเปิดใช้งาน
 */
adminUserRouter.patch("/:id", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  const parsed = profileSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  const changed = diffFields(account as Record<string, unknown>, parsed.data);
  if (!changed) {
    res.json({ user: account, changed: false });
    return;
  }

  /**
   * `display_name` ต้องตามชื่อเสมอ — การค้นหาผู้ใช้ใน /console อ่านคอลัมน์นี้ และทุกทางที่เขียนชื่อประกอบมันด้วย `fullNameTh()`
   * ทางนี้เป็นทางเดียวที่ลืม: แก้นามสกุลแล้วค้นด้วยนามสกุลใหม่ไม่เจอ (bug scan ข้อ 61) ผู้เรียกที่ส่ง `displayName` มาเองยังได้ค่านั้น
   */
  const nameTouched = ["prefixTh", "firstnameTh", "lastnameTh"].some((k) => k in parsed.data);
  const derivedName =
    nameTouched && parsed.data.displayName === undefined
      ? fullNameTh({
          prefixTh: parsed.data.prefixTh !== undefined ? parsed.data.prefixTh : account.prefixTh,
          firstnameTh: parsed.data.firstnameTh !== undefined ? parsed.data.firstnameTh : account.firstnameTh,
          lastnameTh: parsed.data.lastnameTh !== undefined ? parsed.data.lastnameTh : account.lastnameTh,
        })
      : undefined;
  const updated = await prisma.userAccount.update({
    where: { id: account.id },
    data: { ...parsed.data, ...(derivedName !== undefined ? { displayName: derivedName } : {}), updatedBy: adminActorId() },
    select: accountSelect,
  });

  await logAudit({
    action: AuditAction.USER_ACCOUNT_UPDATED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    before: changed.before,
    after: changed.after,
    metadata: { updated_via: "ADMIN_API" },
  });

  res.json({ user: updated, changed: true });
});

const identitySchema = z
  .object({
    email: emailSchema.optional(),
    cid: nationalIdSchema.optional(),
    reason: reasonSchema,
  })
  .refine((v) => v.email !== undefined || v.cid !== undefined, {
    error: "ต้องระบุ email หรือ cid อย่างน้อยหนึ่งอย่าง",
  });

/**
 * แก้อีเมล / เลขบัตรของบัญชี — ทางหน้า /console ได้เฉพาะบัญชีที่ **ยังไม่เคยเปิดใช้งาน** (แก้คำเชิญที่กรอกผิด)
 *
 * **บัญชีที่เคยเปิดใช้งานแล้ว (`activatedAt` มีค่า) แก้จากหน้า /console ไม่ได้อีก** ทาง session ตอบ 409
 * `identity_locked` (Admin Action Effect › Issue "ปิดการแก้ไข email และบัตรประชาชน ใน admin console หลังจาก
 * user เปิดใช้งานแล้ว", 2026-11-09) เพราะการเปิดใช้งานพิสูจน์ทั้งสองค่าแล้ว — ลิงก์ไปถึงกล่องจดหมายนั้นจริง
 * และ ThaID ยืนยันว่าเลขบัตรเป็นของคนที่กดลิงก์ การแก้หลังจากนั้นคือการเขียนทับตัวตนที่ยืนยันแล้วด้วยค่าที่
 * ไม่มีใครยืนยัน และเลขบัตรที่เปลี่ยนจะทำให้ลายมือชื่อที่บัญชีนี้เคยลงไว้ชี้ไปที่คนอื่น `activatedAt`
 * ไม่เคยถูกล้าง บัญชีที่ยุติแล้วจึงยังล็อกอยู่ด้วย กล่องจดหมายที่เปลี่ยนจริงไปทาง "ยุติ → เชิญกลับ"
 * (`POST /:id/reinvite`) ซึ่งพิสูจน์อีเมลใหม่ด้วยลิงก์และเลขบัตรเดิมด้วย ThaID อีกรอบ
 *
 * **ทาง `x-admin-token` ยังแก้ได้** ตามแบบเดียวกับ `PUT /api/admin/registrations/*` ที่ข้ามล็อกของฟอร์ม —
 * เป็นทางออกของผู้ประสานงานที่ถือ token เมื่อทางเชิญกลับใช้ไม่ได้ (ThaID ยังกลับมาที่โดเมนสาธารณะไม่ได้
 * คู่มือผู้ทดสอบ `docs/12` ข้อ 4 จึงยังต้องเปลี่ยนอีเมลของบัญชีตัวอย่างทางนี้) คำตอบแนบ `warnings`
 * และ audit จด `after_activation: true` ให้เห็นว่าเขียนทับตัวตนที่ยืนยันแล้ว
 *
 * ปิด session ทุกใบหลังแก้ เพราะอีเมลคือตัวล็อกอิน — ใบที่ค้างอยู่ผูกกับตัวตนเดิม
 */
adminUserRouter.post("/:id/identity", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  if (refuseSelfAction(res, account.id)) return;
  const afterActivation = account.activatedAt !== null;
  if (afterActivation && currentContext()?.adminVia === "SESSION") {
    res.status(409).json({
      error: "identity_locked",
      message:
        "บัญชีนี้เปิดใช้งานแล้ว อีเมลและเลขบัตรประชาชนผ่านการยืนยันตอนเปิดใช้งาน (ลิงก์ทางอีเมลและ ThaID) จึงแก้ไม่ได้อีก — " +
        "ถ้ากล่องจดหมายของเจ้าของบัญชีเปลี่ยน ให้ยุติการใช้งานแล้วเชิญกลับเข้ามาด้วยอีเมลใหม่",
      activatedAt: account.activatedAt,
    });
    return;
  }
  const parsed = identitySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  const { email, cid, reason } = parsed.data;

  if (email && email !== account.email) {
    const taken = await prisma.userAccount.findUnique({
      where: { email },
      select: { id: true, email: true },
    });
    if (taken) {
      res.status(409).json({
        error: "email_exists",
        message: `อีเมล ${email} เป็นของบัญชีอื่นอยู่แล้ว`,
        userAccountId: taken.id,
      });
      return;
    }
  }
  if (cid && cid !== account.cid) {
    const taken = await prisma.userAccount.findUnique({
      where: { cid },
      select: { id: true, email: true },
    });
    if (taken) {
      res.status(409).json({
        error: "cid_exists",
        message: `เลขบัตรประชาชนนี้เป็นของบัญชี ${taken.email} อยู่แล้ว — หนึ่งเลขบัตรมีได้หนึ่งบัญชี`,
        userAccountId: taken.id,
      });
      return;
    }
  }

  const changed = diffFields(account as Record<string, unknown>, { email, cid });
  if (!changed) {
    res.json({ user: account, changed: false });
    return;
  }

  let identityRevokedKeys: Awaited<ReturnType<typeof revokeIssuedKeys>> = [];
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.userAccount.update({
      where: { id: account.id },
      data: {
        ...(email !== undefined ? { email } : {}),
        ...(cid !== undefined ? { cid } : {}),
        updatedBy: adminActorId(),
      },
      select: accountSelect,
    });
    await revokeSessionsFor(tx, {
      userAccountId: account.id,
      reason: SessionRevokeReason.ROTATED,
    });
    /**
     * คำเชิญที่ออกไปก่อนแก้ต้องใช้ไม่ได้อีก (bug scan ข้อ 61) — ลิงก์นั้นไปอยู่ในกล่องจดหมายเดิม และใบยืนยัน ThaID ที่ผูกกับคีย์
     * ยืนยันเลขบัตร**เดิม**: ถ้าผู้ถือลิงก์ผ่าน ThaID ไว้ก่อนที่ผู้ดูแลจะแก้เลขบัตร เขายังเปิดใช้งานบัญชีได้ด้วยเลขบัตรใหม่ที่ไม่มีใครยืนยัน
     * ผู้ดูแลกด "ส่งคำเชิญอีกครั้ง" เพื่อออกใบใหม่ไปยังอีเมลปัจจุบัน (ทางนั้นรับคีย์ที่ถูกเพิกถอนแล้ว)
     */
    identityRevokedKeys = await revokeIssuedKeys(
      tx,
      { userAccountId: account.id },
      { actorId: adminActorId(), reason: "อีเมลหรือเลขบัตรประชาชนของบัญชีถูกแก้ไข" },
    );
    return row;
  });
  await logKeysRevoked(identityRevokedKeys, { revokedVia: "ADMIN_API" });

  await logAudit({
    action: AuditAction.USER_ACCOUNT_UPDATED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    before: changed.before,
    after: changed.after,
    metadata: {
      updated_via: "ADMIN_API",
      identity_change: true,
      reason,
      ...(afterActivation ? { after_activation: true } : {}),
    },
  });

  res.json({
    user: updated,
    changed: true,
    sessionsRevoked: true,
    invitationsRevoked: identityRevokedKeys.length,
    ...(afterActivation || identityRevokedKeys.length > 0
      ? {
          warnings: [
            ...(afterActivation
              ? ["บัญชีนี้เปิดใช้งานแล้ว ค่าใหม่ไม่ผ่านการยืนยันจากลิงก์ทางอีเมลหรือ ThaID — หน้า /console ไม่เปิดให้แก้แบบนี้"]
              : []),
            ...(identityRevokedKeys.length > 0
              ? ["คำเชิญที่ส่งไปก่อนหน้านี้ถูกยกเลิกแล้ว กด “ส่งคำเชิญอีกครั้ง” เพื่อส่งไปยังอีเมลปัจจุบัน"]
              : []),
          ],
        }
      : {}),
  });
});

/**
 * ถอดอีเมลออกจากบัญชี เพื่อให้เชิญคนใหม่ด้วยอีเมลนี้ได้ — ใช้กับกล่องจดหมายที่เปลี่ยนมือจริง ๆ
 * (หน้าคอนโซลเรียกปุ่มนี้ว่า "ถอดอีเมลออก เพื่อเชิญคนใหม่")
 *
 * **ไม่มีตัวเลือกปล่อยเลขบัตร** เลขบัตรคือคน ไม่ใช่ตำแหน่ง — เป็นของคนอื่นไม่ได้เลย
 * ส่วนอีเมลกลางของฝ่าย (`it@agency.go.th`) ถูกส่งต่อให้เจ้าหน้าที่คนใหม่ได้จริง
 *
 * อีเมลเดิมถูกแทนที่ด้วยค่าที่ล็อกอินไม่ได้และไม่มีทางชนกับใคร แล้วเก็บของเดิมไว้ใน
 * `before` ของ audit ซึ่งหลังจากนี้เป็นหลักฐานเดียวที่เหลือว่าแถวนี้เคยเป็นอีเมลใด
 */
adminUserRouter.post("/:id/release-identity", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  if (refuseSelfAction(res, account.id)) return;
  const parsed = z
    .object({ releaseEmail: z.literal(true), reason: reasonSchema })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "validation",
      fields: formatZodError(parsed.error),
      message: "ถอดออกได้เฉพาะอีเมล (releaseEmail: true) — เลขบัตรประชาชนถอดออกจากบัญชีไม่ได้",
    });
    return;
  }

  if (account.status !== UserAccountStatus.DEACTIVATED) {
    res.status(409).json({
      error: "not_deactivated",
      message:
        `ถอดอีเมลออกได้เฉพาะบัญชีที่ยุติการใช้งานแล้ว — บัญชีนี้อยู่สถานะ ${account.status} ` +
        (account.activatedAt
          ? `ถ้ากล่องจดหมายของบัญชีที่เปิดใช้งานแล้วเปลี่ยน ให้ยุติการใช้งานแล้วเชิญกลับด้วยอีเมลใหม่ (POST /api/admin/users/:id/reinvite)`
          : `ถ้าตั้งใจจะแก้อีเมลของคำเชิญที่ยังไม่เปิดใช้งาน ให้ใช้ POST /api/admin/users/:id/identity แทน`),
    });
    return;
  }

  if (await refusePendingReinvite(res, account.id, "ถอดอีเมลออก")) return;

  const released = `released+${account.id}@invalid.local`;
  const updated = await prisma.userAccount.update({
    where: { id: account.id },
    data: { email: released, updatedBy: adminActorId() },
    select: accountSelect,
  });

  await logAudit({
    action: AuditAction.USER_IDENTITY_RELEASED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    before: { email: account.email },
    after: { email: released },
    metadata: { released_via: "ADMIN_API", reason: parsed.data.reason, cid_retained: true },
  });

  res.json({
    user: updated,
    releasedEmail: account.email,
    message: `ถอดอีเมล ${account.email} ออกจากบัญชีแล้ว ส่งคำเชิญถึงคนใหม่ด้วยอีเมลนี้ได้ — เลขบัตรประชาชนยังผูกกับบัญชีนี้ตามเดิม`,
  });
});

// ---------------------------------------------------------------- สถานะบัญชี

/** ระงับชั่วคราว — role ยังอยู่ครบ เพราะตั้งใจให้กลับมาใช้ได้ */
adminUserRouter.post("/:id/suspend", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  if (refuseSelfAction(res, account.id)) return;
  const parsed = z.object({ reason: reasonSchema }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  if (account.status !== UserAccountStatus.ACTIVE) {
    res.status(409).json({
      error: "invalid_state",
      message: `ระงับได้เฉพาะบัญชีที่ใช้งานอยู่ — บัญชีนี้อยู่สถานะ ${account.status}`,
    });
    return;
  }

  if (!(await refuseLastHolder(res, account.id, "ระงับ"))) return;

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.userAccount.update({
      where: { id: account.id },
      data: {
        status: UserAccountStatus.SUSPENDED,
        suspendedAt: new Date(),
        suspendedBy: adminActorId(),
        suspensionReason: parsed.data.reason,
        updatedBy: adminActorId(),
      },
      select: accountSelect,
    });
    await revokeSessionsFor(tx, {
      userAccountId: account.id,
      reason: SessionRevokeReason.ACCOUNT_SUSPENDED,
    });
    return row;
  });

  await logAudit({
    action: AuditAction.USER_ACCOUNT_SUSPENDED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    before: { status: account.status },
    after: { status: UserAccountStatus.SUSPENDED },
    metadata: { reason: parsed.data.reason, suspended_via: "ADMIN_API" },
  });

  res.json({ user: updated, message: "ระงับบัญชีแล้ว สิทธิ์ (role) ยังอยู่ครบ" });
});

/** คืนสถานะให้บัญชีที่ถูกระงับ — ใช้กับ DEACTIVATED ไม่ได้ นั่นคือ reactivate */
adminUserRouter.post("/:id/reinstate", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  if (account.status !== UserAccountStatus.SUSPENDED) {
    res.status(409).json({
      error: "invalid_state",
      message:
        account.status === UserAccountStatus.DEACTIVATED
          ? "บัญชีนี้ยุติการใช้งานไปแล้ว ไม่ใช่ถูกระงับ — ใช้ POST /api/admin/users/:id/reinvite แทน"
          : `คืนสถานะได้เฉพาะบัญชีที่ถูกระงับ — บัญชีนี้อยู่สถานะ ${account.status}`,
    });
    return;
  }

  const updated = await prisma.userAccount.update({
    where: { id: account.id },
    data: {
      status: UserAccountStatus.ACTIVE,
      suspendedAt: null,
      suspendedBy: null,
      suspensionReason: null,
      updatedBy: adminActorId(),
    },
    select: accountSelect,
  });

  await logAudit({
    action: AuditAction.USER_ACCOUNT_REINSTATED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    before: { status: account.status, suspensionReason: account.suspensionReason },
    after: { status: UserAccountStatus.ACTIVE },
    metadata: { reinstated_via: "ADMIN_API" },
  });

  res.json({ user: updated, message: "คืนสถานะบัญชีแล้ว" });
});

/**
 * ยุติการใช้งานบัญชี — นี่คือ "ลบ" ของระบบนี้
 *
 * ถอน role ทุกใบ ปิด session ทุกใบ และยกเลิกคำเชิญที่ยังใช้ได้ แต่ **แถวยังอยู่**
 * พร้อมอีเมลและเลขบัตรเดิม เพราะ `legal_acceptance` `signature_confirmation`
 * และ `review_task` ชี้มาที่บัญชีนี้ ประวัติจึงต้องอ่านกลับได้ตลอดไป
 */
adminUserRouter.post("/:id/deactivate", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  if (refuseSelfAction(res, account.id)) return;
  const parsed = z.object({ reason: reasonSchema }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  if (account.status === UserAccountStatus.DEACTIVATED) {
    res.status(409).json({ error: "invalid_state", message: "บัญชีนี้ยุติการใช้งานไปแล้ว" });
    return;
  }

  if (!(await refuseLastHolder(res, account.id, "ยุติการใช้งาน"))) return;

  const result = await prisma.$transaction(async (tx) => {
    const coordinatorOf = await coordinatorOrganizationIds(tx, account.id);
    /**
     * คำขอที่ค้างรอเขาลงนามกลับเป็นร่างให้หน่วยงานระบุคนใหม่ — เหมือน `transfer` ทุกอย่าง
     *
     * เดิมมีแต่ `transfer` ที่เรียก ยุติบัญชีผู้มีอำนาจฯ จึงทิ้งด่านลงนามไว้กับบัญชีที่เข้าระบบไม่ได้แล้ว
     * ไม่มีคำเตือน และเชิญผู้มีอำนาจฯ คนใหม่ก็ไม่ได้เพราะหน่วยงานยังไม่ ACTIVE (bug scan 2026-11-15 ข้อ 13)
     * ต้องอ่านหน่วยงานของเขา**ก่อน**ถอนบทบาท เหตุผลเดียวกับ `coordinatorOf`
     */
    const reverted = await revertStrandedWork(tx, {
      userAccountId: account.id,
      email: account.email,
      organizationIds: await memberOrganizationIds(tx, account.id),
      reason: `ผู้รับผิดชอบถูกยุติการใช้งานบัญชี — ${parsed.data.reason}`,
    });
    const revoked = await revokeRoleAssignments(tx, {
      userAccountId: account.id,
      actorId: adminActorId(),
      reason: parsed.data.reason,
    });
    const cancelled = await cancelOpenRegistrations(tx, {
      organizationIds: coordinatorOf,
      reason: coordinatorChangeReason(parsed.data.reason),
    });
    // คีย์ที่ถูกเพิกถอนออกมากับผลของ transaction — `ACTIVATION_KEY_REVOKED` เขียนได้หลัง commit เท่านั้น
    const revokedKeys = await revokeIssuedKeys(
      tx,
      { userAccountId: account.id },
      { actorId: adminActorId(), reason: "บัญชียุติการใช้งาน" },
    );
    await revokeSessionsFor(tx, {
      userAccountId: account.id,
      reason: SessionRevokeReason.ACCOUNT_SUSPENDED,
    });
    const row = await tx.userAccount.update({
      where: { id: account.id },
      data: {
        status: UserAccountStatus.DEACTIVATED,
        deactivatedAt: new Date(),
        updatedBy: adminActorId(),
      },
      select: accountSelect,
    });
    return { row, revoked, revokedKeys, cancelled, reverted };
  });

  await logAudit({
    action: AuditAction.USER_ACCOUNT_DEACTIVATED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    before: { status: account.status, email: account.email, cid: account.cid },
    after: { status: UserAccountStatus.DEACTIVATED },
    metadata: {
      reason: parsed.data.reason,
      deactivated_via: "ADMIN_API",
      roles_revoked: result.revoked.length,
      registrations_cancelled: result.cancelled.map((c) => c.request.requestNumber),
      requests_reverted_to_draft: result.reverted.map((r) => r.requestNumber),
    },
  });
  await logKeysRevoked(result.revokedKeys, { revokedVia: "ADMIN_API" });
  await recordCoordinatorChangeCancels(result.cancelled, {
    reason: parsed.data.reason,
    trigger: "DEACTIVATE",
    coordinatorId: account.id,
  });
  await recordStrandedReverts(result.reverted, {
    reason: parsed.data.reason,
    resetVia: "ADMIN_DEACTIVATE",
    account,
  });

  res.json({
    user: result.row,
    rolesRevoked: result.revoked.length,
    registrationsCancelled: cancelledShape(result.cancelled),
    requestsRevertedToDraft: revertedShape(result.reverted),
    message:
      "ยุติการใช้งานบัญชีแล้ว — อีเมลและเลขบัตรประชาชนยังผูกกับบัญชีนี้ไว้เพื่อให้ประวัติอ่านกลับได้ " +
      "ถ้าคนเดิมกลับเข้ามาใหม่ ให้ใช้ reinvite ไม่ใช่สร้างบัญชีใหม่" +
      revertedSentence(result.reverted) +
      (result.cancelled.length > 0
        ? ` · คำขอลงทะเบียนหน่วยงาน ${result.cancelled.map((c) => c.request.requestNumber).join(" ")} ถูกยกเลิก ` +
          "เพราะผู้ประสานงานเปลี่ยน — เชิญผู้ประสานงานคนใหม่ให้หน่วยงาน แล้วเขาจะเริ่มคำขอใบใหม่ได้"
        : ""),
  });
});

const reinviteSchema = z
  .object({
    email: emailSchema,
    role: roleEnum,
    organizationId: uuidSchema("organizationId ต้องเป็น UUID ของหน่วยงานที่มีอยู่แล้ว").optional(),
    reason: reasonSchema,
  })
  .superRefine((value, ctx) => {
    if (ORGANIZATION_SCOPED_ROLES.includes(value.role) && !value.organizationId) {
      ctx.addIssue({
        code: "custom",
        path: ["organizationId"],
        message: `role "${value.role}" เป็น role ระดับหน่วยงาน จึงต้องระบุ organizationId`,
      });
    }
    // ค่าที่ release-identity เขียนไว้ — ล็อกอินไม่ได้ และเป็นของบัญชีนี้เท่านั้น
    if (value.email.endsWith("@invalid.local")) {
      ctx.addIssue({
        code: "custom",
        path: ["email"],
        message: "กรุณาระบุอีเมลจริงที่เจ้าตัวใช้อยู่ตอนนี้ — ลิงก์เปิดใช้งานจะส่งไปที่อีเมลนี้",
      });
    }
  });

/**
 * เชิญคนเดิมที่ถูกยุติการใช้งานไปแล้วกลับเข้ามา **ในบัญชีเดิม** (การ์ด Admin Action Effect › Issue
 * "เชิญคนที่เคยยุติไปแล้วกลับมา" 2026-10-31)
 *
 * เคสจริง: เจ้าหน้าที่ย้ายจากหน่วยงานเก่าไปหน่วยงานใหม่ บัญชีที่หน่วยงานเก่าถูกยุติ และอีเมลกลางของหน่วยงานถูกถอด
 * ไปให้คนใหม่ใช้ เลขบัตรยังผูกกับบัญชีเดิม (หนึ่งเลขบัตรหนึ่งบัญชี และประวัติลงนาม/พิจารณาชี้บัญชีนี้) จึงเชิญด้วย
 * `POST /api/admin/invitations` ไม่ได้ — ตรงนั้นตอบ 409 `cid_deactivated` แล้วชี้มาที่นี่
 *
 * **เป็นทางเดียวที่พาบัญชีที่ยุติแล้วกลับมา** (`reactivate` ถูกลบเมื่อ 2026-11-04 เพราะพาบัญชีกลับมาโดยไม่ยืนยันตัวตน)
 * บัญชี **ยัง DEACTIVATED** หลังเชิญ
 * (ล็อกอินไม่ได้ ตั้งรหัสผ่านใหม่ไม่ได้) จนเจ้าตัวกดลิงก์ ยืนยัน ThaID ให้ตรงเลขบัตรเดิม แล้วตั้งรหัสผ่านใหม่ —
 * `POST /api/auth/activate` ตัวเดียวกับคำเชิญปกติ ซึ่งพลิกเป็น ACTIVE และมอบบทบาทใน transaction เดียว
 *
 * ด่านหน่วยงานปลายทางเหมือนคำเชิญปกติทุกข้อ (`invitationTarget()` + `seatConflict()`) คำเชิญใบอื่นของบัญชีนี้ที่ยัง
 * ใช้ได้ถูกเพิกถอนทั้งหมด เพื่อไม่ให้มีลิงก์สองใบพาไปคนละหน่วยงาน
 */
adminUserRouter.post("/:id/reinvite", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  const parsed = reinviteSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  const { email, role, reason } = parsed.data;

  if (account.status !== UserAccountStatus.DEACTIVATED) {
    res.status(409).json({
      error: "invalid_state",
      message:
        `เชิญกลับได้เฉพาะบัญชีที่ยุติการใช้งานแล้ว — บัญชีนี้อยู่สถานะ ${account.status} ` +
        (account.status === UserAccountStatus.PENDING
          ? `ถ้าต้องการส่งลิงก์ใหม่ ใช้ส่งคำเชิญซ้ำ (POST /api/admin/invitations/:id/resend)`
          : `ถ้าต้องการย้ายหน่วยงาน ใช้ POST /api/admin/users/:id/transfer`),
      accountStatus: account.status,
    });
    return;
  }

  if (email !== account.email) {
    const taken = await prisma.userAccount.findUnique({ where: { email }, select: { id: true, status: true } });
    if (taken) {
      res.status(409).json({
        error: "email_exists",
        message:
          taken.status === UserAccountStatus.DEACTIVATED
            ? `อีเมล ${email} ยังผูกกับบัญชีอื่นที่ยุติการใช้งานแล้ว — ถอดอีเมลออกจากบัญชีนั้นก่อน แล้วจึงเชิญกลับ`
            : `อีเมล ${email} เป็นของบัญชีอื่นอยู่แล้ว`,
        userAccountId: taken.id,
      });
      return;
    }
  }

  const isOrgScoped = ORGANIZATION_SCOPED_ROLES.includes(role);
  const organizationId = isOrgScoped ? parsed.data.organizationId! : BDI_ORGANIZATION_ID;
  const target = await invitationTarget(prisma, { role, organizationId });
  if (target.refusal) {
    res.status(target.refusal.status).json(target.refusal.body);
    return;
  }
  const { organization } = target;

  const seat = await seatConflict(prisma, { userAccountId: account.id, roleCode: role, organizationId });
  if (seat) {
    res.status(409).json(seat);
    return;
  }

  const accountType = isOrgScoped ? AccountType.ORGANIZATION : AccountType.BDI;
  const result = await prisma.$transaction(async (tx) => {
    // คำเชิญเก่าทุกใบของบัญชีนี้ — `issueActivationKey()` เพิกถอนเฉพาะใบของหน่วยงานและบทบาทเดียวกัน
    const replaced = await revokeIssuedKeys(
      tx,
      { userAccountId: account.id },
      { actorId: adminActorId(), reason: "เชิญกลับเข้าระบบด้วยคำเชิญใบใหม่" },
    );
    // สถานะไม่แตะ — ยัง DEACTIVATED จนกว่าเจ้าตัวจะยืนยัน ThaID ที่ลิงก์
    const row = await tx.userAccount.update({
      where: { id: account.id },
      data: { email, accountType, updatedBy: adminActorId() },
      select: accountSelect,
    });
    const issued = await issueActivationKey(tx, {
      userAccountId: account.id,
      organizationId,
      roleCode: role,
      actorId: adminActorId(),
    });
    return { row, key: issued.key, record: issued.record, revokedKeys: [...replaced, ...issued.revokedKeys] };
  });

  // audit ก่อนอีเมลที่ส่ง inline และ throw ได้ — เหตุผลเดียวกับ `POST /api/admin/invitations`
  await logAudit({
    action: AuditAction.USER_ACCOUNT_REINVITED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    organizationId,
    before: sanitizeState({ email: account.email, accountType: account.accountType, status: account.status }),
    after: sanitizeState({ email, accountType, role, organizationId }),
    metadata: { reason, reinvited_via: "ADMIN_API", activation_key_id: result.record.id },
  });
  await logKeysRevoked(result.revokedKeys, { revokedVia: "ADMIN_API", replacedByKeyId: result.record.id });
  await logAudit({
    action: AuditAction.ACTIVATION_KEY_ISSUED,
    subjectType: AuditSubject.USER_ACTIVATION_KEY,
    subjectId: result.record.id,
    organizationId,
    // site ใหม่ของ code เดิม จึงผ่าน `sanitizeState()` (CLAUDE.md → Audit log)
    after: sanitizeState({ email, cid: account.cid, role, name: account.displayName, userAccountId: account.id }),
    metadata: { issued_via: "ADMIN_API", reason: "REINVITE" },
  });

  const deliveryId = await queueInvitationEmail({
    userAccountId: account.id,
    activationKeyId: result.record.id,
    rawKey: result.key,
    expiresAt: result.record.expiresAt,
    organizationId,
  });

  res.status(201).json({
    reinvited: true,
    deliveryId,
    user: result.row,
    activationKeyId: result.record.id,
    userAccountId: account.id,
    email,
    previousEmail: account.email,
    role,
    roleLabel: ROLE_LABELS[role],
    organizationId,
    expiresAt: result.record.expiresAt,
    message:
      `เข้าคิวส่งคำเชิญกลับเข้าระบบไปที่ ${email} แล้ว — บัญชียังปิดอยู่จนกว่าเจ้าตัวจะกดลิงก์ ` +
      `ยืนยันตัวตนด้วย ThaID ให้ตรงเลขบัตรเดิม และตั้งรหัสผ่านใหม่`,
  });
});

// ---------------------------------------------------------------- session

adminUserRouter.get("/:id/sessions", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  const sessions = await activeSessionsFor(account.id);
  res.json({
    sessions: sessions.map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
    })),
  });
});

/** บังคับออกจากระบบทุกเครื่องโดยไม่ต้องระงับบัญชี — ใช้ตอนสงสัยว่า session ถูกขโมย */
adminUserRouter.delete("/:id/sessions", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  if (refuseSelfAction(res, account.id)) return;
  const parsed = z.object({ reason: reasonSchema }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  const revoked = await revokeSessionsFor(prisma, {
    userAccountId: account.id,
    reason: SessionRevokeReason.LOGOUT_ALL,
  });

  await logAudit({
    action: AuditAction.SESSION_REVOKED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    metadata: {
      reason: SessionRevokeReason.LOGOUT_ALL,
      admin_reason: parsed.data.reason,
      revoked_via: "ADMIN_API",
    },
  });

  res.json({ revoked, message: `ปิด session แล้ว ${revoked} ใบ` });
});

// ---------------------------------------------------------------- สิทธิ์และหน่วยงาน

/**
 * งานของหน่วยงานเดิมที่ค้างอยู่กับคนที่กำลังจะย้าย — ดันกลับเป็นร่าง
 *
 * เจ้าของงานสั่งไว้ว่า "ย้ายหน่วยงานแล้ว ห้ามเอางานหน่วยงานเก่าไปด้วย" ทั้งกรณีที่เขา
 * เป็นผู้ดำเนินการและกรณีที่เป็นผู้มีอำนาจ — คำขอที่ค้างอยู่กับเขาจึงถูกดันกลับเป็น `DRAFT`
 * ให้หน่วยงานเดิมรับช่วงต่อ ไม่ใช่ค้างรอคนที่ไม่อยู่แล้ว
 *
 * สามอย่างที่ต้องทำพร้อมกัน ไม่งั้นคำขอจะค้างในสภาพครึ่ง ๆ กลาง ๆ:
 *   1. ปิด task ที่ยัง active เป็น `CANCELLED` (ยกเลิกโดยไม่เกิดผล)
 *   2. ล้าง `submittedAt` — `deriveRequestStatus()` อ่านค่านี้เป็น `hasSubmitted`
 *      ถ้าไม่ล้าง สถานะจะคำนวณออกมาเป็น SUBMITTED ทั้งที่ไม่มี task ไหนเปิดอยู่
 *   3. ถ้าเขาคือผู้มีอำนาจของใบนั้น ล้าง `approverEmail` ทิ้ง — คำขอกลับเป็นร่างก็เพราะ
 *      ผู้มีอำนาจของมันหายไป หน่วยงานเดิมต้องกรอกคนใหม่ และการล้างยังตัดสิทธิ์
 *      การมองเห็นของคนที่ย้ายไปแล้วด้วย (`canView()` ยอมให้ผ่านถ้าอีเมลตรงกับช่องนี้)
 *      ชื่อกับนามสกุลเก็บไว้ เพื่อให้คนกรอกเห็นว่าเดิมเป็นใคร
 */
async function revertStrandedWork(
  tx: Prisma.TransactionClient,
  params: { userAccountId: string; email: string; organizationIds: string[]; reason: string },
) {
  if (params.organizationIds.length === 0) return [];

  /**
   * `review_task` เป็น polymorphic — `subject_id` ไม่ใช่ FK จริง (คอมเมนต์ในสคีมาบอกไว้)
   * จึงหาจาก task ก่อนแล้วค่อยดึงคำขอตาม id ที่ได้ ไม่มี relation ให้ join ตรง ๆ
   */
  const openTasks = await tx.reviewTask.findMany({
    where: {
      assignedUserId: params.userAccountId,
      subjectType: SubjectType.ORGANIZATION_REGISTRATION_REQUEST,
      status: { in: ACTIVE_STATUSES },
    },
    select: { subjectId: true },
  });
  if (openTasks.length === 0) return [];

  const stranded = await tx.organizationRegistrationRequest.findMany({
    where: {
      id: { in: [...new Set(openTasks.map((t) => t.subjectId))] },
      organizationId: { in: params.organizationIds },
      submittedAt: { not: null },
    },
    select: {
      id: true,
      requestNumber: true,
      organizationId: true,
      approverEmail: true,
      status: true,
      submittedAt: true,
    },
  });

  /**
   * `before` คือสถานะก่อนถูกดัน — ผู้เรียกเขียน `REQUEST_RESET_TO_DRAFT` ต่อใบหลัง commit
   * (เดิมเหลือแค่รายการเลขคำขอใน metadata ของ `ROLE_ASSIGNED` ของคนที่ย้าย ค้นจากคำขอไม่เจอ)
   */
  const reverted: Array<{
    id: string;
    requestNumber: string;
    organizationId: string;
    approverCleared: boolean;
    before: { status: RequestStatus; submittedAt: Date | null };
  }> = [];
  for (const request of stranded) {
    /**
     * ใบนั้นนับว่าถูกดันกลับก็ต่อเมื่อ*การเรียกครั้งนี้*เป็นคนปิดด่านเอง
     *
     * การอ่านข้างบนบอกได้แค่ว่า "ตอนที่อ่าน ด่านยังเปิด" — การย้ายสองครั้งที่ซ้อนกันเห็นด่านเปิดทั้งคู่
     * แต่ updateMany ใน `cancelActiveTask()` ปล่อยผ่านได้ฝั่งเดียว อีกฝั่งได้ `null` กลับมา ใบนั้นจึงเป็น
     * ของทรานแซกชันที่ปิดด่านไปก่อน (อาจเป็นการย้ายอีกครั้ง หรือผู้มีอำนาจกดอนุมัติไปแล้วก็ได้) เดิมโค้ด
     * ไม่ดูค่าที่คืนมา ฝั่งที่แพ้จึงเขียนคำขอซ้ำแล้วได้ `REQUEST_RESET_TO_DRAFT` อีกแถว อ้างว่า
     * SUBMITTED→DRAFT ด้วยเหตุผลของตัวเอง ทั้งที่ด่านถือเหตุผลของอีกฝั่ง — และถ้าคนที่ปิดคือการอนุมัติ
     * ก็จะดันใบที่เดินหน้าไปด่านถัดไปแล้วกลับเป็นร่าง
     */
    const cancelled = await cancelActiveTask(tx, {
      subjectType: SubjectType.ORGANIZATION_REGISTRATION_REQUEST,
      subjectId: request.id,
      actorId: adminActorId(),
      reason: params.reason,
    });
    if (!cancelled) continue;
    const approverCleared =
      request.approverEmail?.toLowerCase() === params.email.toLowerCase();
    await tx.organizationRegistrationRequest.update({
      where: { id: request.id },
      data: {
        submittedAt: null,
        status: RequestStatus.DRAFT,
        ...(approverCleared ? { approverEmail: null } : {}),
        updatedBy: adminActorId(),
      },
    });
    reverted.push({
      id: request.id,
      requestNumber: request.requestNumber,
      organizationId: request.organizationId,
      approverCleared,
      before: { status: request.status, submittedAt: request.submittedAt },
    });
  }
  return reverted;
}

type RevertedRequest = Awaited<ReturnType<typeof revertStrandedWork>>[number];

/** หน่วยงาน (ที่ไม่ใช่ BDI) ที่บัญชีนี้ถือบทบาทอยู่ — ขอบเขตของ `revertStrandedWork()` ตอนยุติบัญชี */
async function memberOrganizationIds(db: Db, userAccountId: string): Promise<string[]> {
  const rows = await db.userRoleAssignment.findMany({
    where: { userAccountId, organizationId: { not: BDI_ORGANIZATION_ID }, ...activeAssignmentWhere() },
    select: { organizationId: true },
  });
  /**
   * รวมหน่วยงานของคำเชิญที่ยังใช้ได้ด้วย — ผู้มีอำนาจฯ ที่ถูกเชิญแต่ยังไม่เปิดใช้งานไม่มี role assignment (ได้ตอนเปิดใช้งาน)
   * แต่ด่านลงนามของคำขอผูกกับบัญชีเขาแล้ว ยุติบัญชีแบบนั้นโดยดูแค่ role คำขอจะค้างที่ด่านลงนามเหมือนก่อนแก้ข้อ 13
   * (bug scan ข้อ 46) ต้องอ่านก่อนเพิกถอนคีย์ เหตุผลเดียวกับที่อ่าน role ก่อนถอน
   */
  const keys = await db.activationKey.findMany({
    where: { userAccountId, organizationId: { not: BDI_ORGANIZATION_ID }, status: ActivationKeyStatus.ISSUED },
    select: { organizationId: true },
  });
  return [...new Set([...rows, ...keys].map((r) => r.organizationId).filter((id): id is string => Boolean(id)))];
}

/**
 * ครึ่งหลัง commit ของคำขอที่ถูกดันกลับเป็นร่างเพราะผู้มีอำนาจฯ ถูกยุติบัญชีหรือถูกถอนบทบาท
 *
 * แถว `REQUEST_RESET_TO_DRAFT` รูปเดียวกับของ `transfer` ต่างกันที่ `reset_via` และบอกคนที่ยังอยู่กับ
 * หน่วยงานว่าคำขอกลับมาเป็นร่างเพราะอะไร ไม่งั้นเขาจะเห็นคำขอเปลี่ยนสถานะเองโดยไม่มีใครบอก
 */
async function recordStrandedReverts(
  reverted: RevertedRequest[],
  params: {
    reason: string;
    resetVia: "ADMIN_DEACTIVATE" | "ADMIN_ROLE_REVOKED";
    account: { id: string; email: string } & Parameters<typeof fullNameTh>[0];
  },
) {
  for (const request of reverted) {
    await logAudit({
      action: AuditAction.REQUEST_RESET_TO_DRAFT,
      subjectType: AuditSubject.ORGANIZATION_REGISTRATION_REQUEST,
      subjectId: request.id,
      organizationId: request.organizationId,
      before: request.before,
      after: { status: RequestStatus.DRAFT },
      metadata: {
        reason: params.reason,
        reset_via: params.resetVia,
        request_number: request.requestNumber,
        removed_user_account_id: params.account.id,
        approver_cleared: request.approverCleared,
      },
    });
    await notifyUsers(await remainingStaff(prisma, request.organizationId, params.account.id), {
      type: NotificationType.ROLE_ASSIGNMENT_CHANGED,
      title: "คำขอถูกปรับกลับเป็นฉบับร่าง",
      message:
        `${fullNameTh(params.account) || params.account.email} ไม่ได้เป็นผู้มีอำนาจอนุมัติของหน่วยงานแล้ว ` +
        `คำขอ ${request.requestNumber} ที่รอลงนามจึงถูกปรับกลับเป็นฉบับร่าง ` +
        `กรุณาระบุผู้มีอำนาจอนุมัติของหน่วยงานคนใหม่แล้วนำส่งอีกครั้ง — เหตุผล: ${params.reason}`,
      organizationId: request.organizationId,
    });
  }
}

/** รูปเดียวกับที่ `transfer` ตอบ — หน้าคอนโซลนับและบอกผู้ดูแลระบบจากรายการนี้ */
function revertedShape(reverted: RevertedRequest[]) {
  return reverted.map(({ id, requestNumber, approverCleared }) => ({ id, requestNumber, approverCleared }));
}

function revertedSentence(reverted: RevertedRequest[]) {
  return reverted.length > 0
    ? ` · คำขอ ${reverted.map((r) => r.requestNumber).join(" ")} ที่รอบัญชีนี้ลงนามถูกปรับกลับเป็นฉบับร่าง ` +
        "และแจ้งหน่วยงานให้ระบุผู้มีอำนาจอนุมัติคนใหม่แล้ว"
    : "";
}

/**
 * หน่วยงานที่บัญชีนี้เป็นผู้ประสานงานอยู่ — ถ้าบัญชีถูกเอาออกจากที่นั่งนั้น คำขอลงทะเบียนที่ยังไม่จบของหน่วยงานจะถูกยกเลิก
 * (`cancelOpenRegistrations()`) ต้องอ่าน**ก่อน**ถอนบทบาท เพราะหลังถอนแล้วหาไม่เจอว่าเขาเคยนั่งที่ไหน
 */
async function coordinatorOrganizationIds(db: Db, userAccountId: string): Promise<string[]> {
  const rows = await db.userRoleAssignment.findMany({
    where: {
      userAccountId,
      role: { code: ROLE_CODES.ORGANIZATION_USER },
      organizationId: { not: BDI_ORGANIZATION_ID },
      ...activeAssignmentWhere(),
    },
    select: { organizationId: true },
  });
  return [...new Set(rows.map((r) => r.organizationId).filter((id): id is string => Boolean(id)))];
}

/** เหตุผลที่เขียนลง `cancellation_reason` ของคำขอ — หน้าคำขอแสดงข้อความนี้ จึงต้องบอกต้นเหตุ ไม่ใช่แค่เหตุผลที่พิมพ์ */
function coordinatorChangeReason(reason: string) {
  return `ผู้ดูแลระบบเปลี่ยนผู้ประสานงานของหน่วยงาน — ${reason}`;
}

/**
 * ครึ่งหลัง commit ของคำขอที่ถูกยกเลิกเพราะเปลี่ยนผู้ประสานงาน — รหัส `REQUEST_CANCELLED` เดียวกับปุ่มยกเลิกคำขอ
 * ต่างกันที่ `cancelled_via` และบอกว่าใครคือผู้ประสานงานที่ออกไป คนที่ไล่ประวัติของคำขอจะได้ไม่ต้องไปค้นแถวของบัญชีนั้น
 */
async function recordCoordinatorChangeCancels(
  cancelled: CancelledRegistration[],
  params: { reason: string; trigger: "DEACTIVATE" | "ROLE_REVOKED" | "TRANSFER"; coordinatorId: string },
) {
  for (const outcome of cancelled) {
    await recordCancelledRegistration(outcome, {
      reason: coordinatorChangeReason(params.reason),
      via: "ADMIN_COORDINATOR_CHANGE",
      recalledVia: "ADMIN_COORDINATOR_CHANGE",
      metadata: { coordinator_user_account_id: params.coordinatorId, coordinator_change: params.trigger },
      includeApprovers: true,
      message:
        `คำขอ ${outcome.request.requestNumber} ถูกยกเลิก เพราะผู้ดูแลระบบเปลี่ยนผู้ประสานงานของหน่วยงาน ` +
        `ผู้ประสานงานคนใหม่เริ่มคำขอลงทะเบียนใบใหม่ได้ — เหตุผล: ${params.reason}`,
    });
  }
}

/** รูปที่คำตอบของทั้งสามคำสั่งส่งกลับ — หน้าคอนโซลนับและบอกผู้ดูแลระบบจากรายการนี้ */
function cancelledShape(cancelled: CancelledRegistration[]) {
  return cancelled.map((c) => ({
    id: c.request.id,
    requestNumber: c.request.requestNumber,
    organizationId: c.request.organizationId,
    previousStatus: c.request.status,
  }));
}

/** คนที่ยังอยู่กับหน่วยงานนั้นและควรรู้ว่ามีคนย้ายออก */
async function remainingStaff(db: Db, organizationId: string, exceptUserAccountId: string) {
  const rows = await db.userRoleAssignment.findMany({
    where: {
      organizationId,
      userAccountId: { not: exceptUserAccountId },
      role: { code: { in: [...ORGANIZATION_SCOPED_ROLES] } },
      userAccount: { status: UserAccountStatus.ACTIVE },
      ...activeAssignmentWhere(),
    },
    select: { userAccountId: true },
  });
  return [...new Set(rows.map((r) => r.userAccountId))];
}

const roleGrantSchema = z.object({
  role: roleEnum,
  organizationId: uuidSchema("organizationId ต้องเป็น UUID ของหน่วยงานที่มีอยู่แล้ว").optional(),
  reason: reasonSchema,
});

adminUserRouter.post("/:id/roles", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  const parsed = roleGrantSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  const { role, reason } = parsed.data;

  if (account.status !== UserAccountStatus.ACTIVE) {
    res.status(409).json({
      error: "invalid_state",
      message: `มอบสิทธิ์ได้เฉพาะบัญชีที่ใช้งานอยู่ — บัญชีนี้อยู่สถานะ ${account.status}`,
    });
    return;
  }

  const isOrgScoped = ORGANIZATION_SCOPED_ROLES.includes(role);
  const organizationId = isOrgScoped ? parsed.data.organizationId : BDI_ORGANIZATION_ID;
  if (isOrgScoped && !organizationId) {
    res.status(400).json({
      error: "validation",
      fields: { organizationId: `role "${role}" เป็น role ระดับหน่วยงาน จึงต้องระบุ organizationId` },
    });
    return;
  }

  const organization = await prisma.organization.findUnique({
    where: { id: organizationId! },
    select: { id: true, nameTh: true, status: true },
  });
  if (!organization) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานที่ระบุ" });
    return;
  }
  if (refuseFrozenTarget(res, organization)) return;

  const clash = await organizationClash(prisma, account.id, organization.id);
  if (clash) {
    res.status(409).json({
      error: "organization_clash",
      message:
        `บัญชีนี้ถือสิทธิ์ระดับหน่วยงานของ "${clash.organization?.nameTh}" อยู่แล้ว — ` +
        `หนึ่งบัญชีอยู่ได้หน่วยงานเดียว ถ้าต้องการย้ายให้ใช้ POST /api/admin/users/:id/transfer ` +
        `ซึ่งถอนของเดิมและมอบของใหม่ในคำสั่งเดียว`,
      currentOrganizationId: clash.organizationId,
    });
    return;
  }

  const held = await roleClash(prisma, account.id, role, organization.id);
  if (held) {
    const heldRole = held.role.code as RoleCode;
    res.status(409).json({
      error: "role_clash",
      message:
        `บัญชีนี้ถือบทบาท "${ROLE_LABELS[heldRole]}" ` +
        `${held.organization ? `ของหน่วยงาน "${held.organization.nameTh}" ` : ""}อยู่แล้ว — ` +
        `ผู้ใช้หนึ่งคนมีได้บทบาทเดียว ถ้าเป็นการย้ายหน่วยงานหรือเปลี่ยนบทบาทระดับหน่วยงาน ` +
        `ใช้ POST /api/admin/users/:id/transfer ซึ่งถอนของเดิมและมอบของใหม่ในคำสั่งเดียว ` +
        `ถ้าเป็นบทบาทฝั่ง BDI ให้ถอนของเดิมด้วย DELETE /api/admin/users/:id/roles/:assignmentId ก่อน`,
      currentAssignmentId: held.id,
      currentRole: heldRole,
      currentOrganizationId: held.organizationId,
    });
    return;
  }

  const seat = await seatConflict(prisma, {
    userAccountId: account.id,
    roleCode: role,
    organizationId: organization.id,
  });
  if (seat) {
    res.status(409).json(seat);
    return;
  }

  await prisma.$transaction((tx) =>
    assignRole(tx, {
      userAccountId: account.id,
      roleCode: role,
      organizationId: organization.id,
      actorId: adminActorId(),
    }),
  );

  await logAudit({
    action: AuditAction.ROLE_ASSIGNED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    organizationId: organization.id,
    after: { role, organizationId: organization.id },
    metadata: { reason, assigned_via: "ADMIN_API" },
  });

  await notifyUsers([account.id], {
    type: NotificationType.ROLE_ASSIGNMENT_CHANGED,
    title: "คุณได้รับสิทธิ์ใหม่ในระบบ",
    message: `คุณได้รับบทบาท "${ROLE_LABELS[role]}" ของหน่วยงาน ${organization.nameTh}`,
    organizationId: organization.id,
  });

  res.status(201).json({
    role,
    roleLabel: ROLE_LABELS[role],
    organization,
  });
});

adminUserRouter.delete("/:id/roles/:assignmentId", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  if (refuseSelfAction(res, account.id)) return;
  const parsed = z.object({ reason: reasonSchema }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  const assignment = await prisma.userRoleAssignment.findFirst({
    where: { id: req.params.assignmentId, userAccountId: account.id, ...activeAssignmentWhere() },
    select: { id: true, organizationId: true, role: { select: { code: true } } },
  });
  if (!assignment) {
    res.status(404).json({ error: "not_found", message: "ไม่พบสิทธิ์ที่ใช้งานอยู่ตามที่ระบุ" });
    return;
  }
  // ถอนบทบาทของ BDI จากคนสุดท้ายที่ถืออยู่ = ด่านนั้นไม่มีใครปิดได้ (หรือไม่เหลือผู้ดูแลระบบเลย) เหมือนระงับบัญชี
  if (assignment.organizationId === BDI_ORGANIZATION_ID) {
    if (!(await refuseLastHolder(res, account.id, "ถอนบทบาท"))) return;
  }

  const { cancelled, reverted } = await prisma.$transaction(async (tx) => {
    // ถอนบทบาทผู้มีอำนาจฯ = คำขอที่รอเขาลงนามไม่มีใครปิดได้อีก — กลับเป็นร่างเหมือน `transfer` และ `deactivate`
    const reverted =
      assignment.role.code === ROLE_CODES.ORGANIZATION_APPROVER && assignment.organizationId
        ? await revertStrandedWork(tx, {
            userAccountId: account.id,
            email: account.email,
            organizationIds: [assignment.organizationId],
            reason: `ผู้รับผิดชอบถูกถอนบทบาท — ${parsed.data.reason}`,
          })
        : [];
    await tx.userRoleAssignment.update({
      where: { id: assignment.id },
      data: {
        status: RoleAssignmentStatus.REVOKED,
        revokedAt: new Date(),
        revokedBy: adminActorId(),
        revocationReason: parsed.data.reason,
        updatedBy: adminActorId(),
      },
    });
    // ถอนที่นั่งผู้ประสานงาน = เปลี่ยนผู้ประสานงาน คำขอลงทะเบียนที่ยังไม่จบของหน่วยงานนั้นถูกยกเลิก
    const cancelled =
      assignment.role.code === ROLE_CODES.ORGANIZATION_USER && assignment.organizationId
        ? await cancelOpenRegistrations(tx, {
            organizationIds: [assignment.organizationId],
            reason: coordinatorChangeReason(parsed.data.reason),
          })
        : [];
    return { cancelled, reverted };
  });

  await logAudit({
    action: AuditAction.ROLE_REVOKED,
    subjectType: AuditSubject.USER_ROLE_ASSIGNMENT,
    subjectId: assignment.id,
    organizationId: assignment.organizationId,
    before: { userAccountId: account.id, role: assignment.role.code, status: "ACTIVE" },
    after: { status: RoleAssignmentStatus.REVOKED },
    metadata: {
      reason: parsed.data.reason,
      revoked_via: "ADMIN_API",
      registrations_cancelled: cancelled.map((c) => c.request.requestNumber),
      requests_reverted_to_draft: reverted.map((r) => r.requestNumber),
    },
  });
  await recordCoordinatorChangeCancels(cancelled, {
    reason: parsed.data.reason,
    trigger: "ROLE_REVOKED",
    coordinatorId: account.id,
  });
  await recordStrandedReverts(reverted, {
    reason: parsed.data.reason,
    resetVia: "ADMIN_ROLE_REVOKED",
    account,
  });

  await notifyUsers([account.id], {
    type: NotificationType.ROLE_ASSIGNMENT_CHANGED,
    title: "สิทธิ์ของคุณถูกเปลี่ยนแปลง",
    message: `บทบาท "${ROLE_LABELS[assignment.role.code as RoleCode]}" ของคุณถูกถอน — ${parsed.data.reason}`,
    organizationId: assignment.organizationId,
  });

  res.json({
    ok: true,
    registrationsCancelled: cancelledShape(cancelled),
    requestsRevertedToDraft: revertedShape(reverted),
  });
});

const transferSchema = z.object({
  organizationId: uuidSchema("organizationId ต้องเป็น UUID ของหน่วยงานปลายทาง"),
  role: roleEnum,
  reason: reasonSchema,
});

/**
 * ย้ายหน่วยงาน หรือเปลี่ยนบทบาทระดับหน่วยงานอยู่กับที่ — ถอนของเดิมและมอบของใหม่ในคำสั่งเดียว
 *
 * ตั้งแต่มีกฎ *หนึ่งผู้ใช้ = หนึ่งบทบาท* (2026-09-03) คำสั่งนี้จบลงที่ "บัญชีนี้เหลือบทบาท
 * เดียวตามที่ระบุ" เสมอ จึงเป็นทางเดียวที่เปลี่ยนบทบาทให้คนที่อยู่หน่วยงานนั้นอยู่แล้วได้
 *
 * ต้องเป็นคำสั่งเดียว ไม่ใช่ให้แอดมินเรียก DELETE แล้ว POST เอง เพราะกฎ
 * *หนึ่งบัญชี = หนึ่งหน่วยงาน* จะปฏิเสธถ้ามอบก่อนถอน และถ้าแยกสองคำสั่งแล้วคำสั่ง
 * ที่สองล้ม เขาจะค้างอยู่แบบไม่สังกัดหน่วยงานไหนเลย
 *
 * ย้ายได้เสมอ ไม่บล็อกแม้มีงานค้างหรือแม้หน่วยงานเดิมจะไม่เหลือใคร — แต่ตอบกลับมา
 * ให้ครบว่าเกิดอะไรขึ้นบ้าง เพราะแอดมินต้องรู้ว่าต้องไปเชิญคนใหม่ให้หน่วยงานเดิม
 */
adminUserRouter.post("/:id/transfer", async (req, res) => {
  const account = await findAccount(req.params.id);
  if (!account) {
    notFound(res);
    return;
  }
  if (refuseSelfAction(res, account.id)) return;
  const parsed = transferSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  const { organizationId, role, reason } = parsed.data;

  if (account.status !== UserAccountStatus.ACTIVE) {
    res.status(409).json({
      error: "invalid_state",
      message: `ย้ายได้เฉพาะบัญชีที่ใช้งานอยู่ — บัญชีนี้อยู่สถานะ ${account.status}`,
    });
    return;
  }
  if (!ORGANIZATION_SCOPED_ROLES.includes(role)) {
    res.status(400).json({
      error: "validation",
      fields: {
        role: `role "${role}" ไม่ใช่ role ระดับหน่วยงาน จึงไม่มีหน่วยงานให้ย้าย — ใช้ POST /roles แทน`,
      },
    });
    return;
  }

  // ย้ายเจ้าหน้าที่ BDI ออกไปเป็นบทบาทของหน่วยงาน = ถอนบทบาท BDI ทั้งหมดของเขา — กฎเดียวกับระงับบัญชี
  if (!(await refuseLastHolder(res, account.id, "ย้าย"))) return;

  const target = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, nameTh: true, status: true },
  });
  if (!target) {
    res.status(404).json({ error: "not_found", message: "ไม่พบหน่วยงานปลายทางที่ระบุ" });
    return;
  }
  if (refuseFrozenTarget(res, target)) return;

  const current = await activeOrgAssignments(prisma, account.id);
  const sourceIds = [...new Set(current.map((a) => a.organizationId))].filter(
    (id): id is string => Boolean(id) && id !== target.id,
  );
  /**
   * "อยู่ที่นั่นอยู่แล้ว" ต้องหมายถึงบทบาทเดียวกันด้วย ไม่ใช่แค่หน่วยงานเดียวกัน
   *
   * ตั้งแต่มีกฎ *หนึ่งผู้ใช้ = หนึ่งบทบาท* endpoint นี้เป็นทางเดียวที่เปลี่ยนบทบาท
   * ระดับหน่วยงานให้คนที่อยู่หน่วยงานนั้นอยู่แล้วได้ (ผู้ดำเนินการ → ผู้มีอำนาจฯ ของ
   * หน่วยงานเดิม) ถ้ายังตัดจบแค่ "หน่วยงานตรงกัน" การเปลี่ยนบทบาทในที่เดิมจะทำไม่ได้เลย
   */
  if (current.some((a) => a.organizationId === target.id && a.role.code === role)) {
    res.status(409).json({
      error: "already_there",
      message: `บัญชีนี้เป็น "${ROLE_LABELS[role]}" ของหน่วยงาน ${target.nameTh} อยู่แล้ว`,
    });
    return;
  }

  const seat = await seatConflict(prisma, {
    userAccountId: account.id,
    roleCode: role,
    organizationId: target.id,
  });
  if (seat) {
    res.status(409).json(seat);
    return;
  }

  // ต้องอ่านไว้ก่อนย้าย — หลังถอนสิทธิ์แล้วจะหาคนที่ "ยังอยู่" ของหน่วยงานเดิมไม่เจอ
  const notifyPerSource = new Map<string, string[]>();
  for (const sourceId of sourceIds) {
    notifyPerSource.set(sourceId, await remainingStaff(prisma, sourceId, account.id));
  }

  const outcome = await prisma.$transaction(async (tx) => {
    /**
     * ที่นั่งผู้ประสานงานที่เขากำลังจะลุก — ทุกที่ ไม่ใช่เฉพาะ `sourceIds` เพราะเปลี่ยนบทบาทอยู่กับที่
     * (ผู้ประสานงาน → ผู้มีอำนาจฯ ของหน่วยงานเดิม) ก็คือการเปลี่ยนผู้ประสานงานเหมือนกัน ส่วนกรณีที่ปลายทางเป็น
     * ผู้ประสานงานของหน่วยงานเดิมเอง `already_there` ตัดไปแล้วข้างบน
     */
    const coordinatorOf = await coordinatorOrganizationIds(tx, account.id);
    const reverted = await revertStrandedWork(tx, {
      userAccountId: account.id,
      email: account.email,
      organizationIds: sourceIds,
      reason: `ผู้รับผิดชอบย้ายไปหน่วยงานอื่น — ${reason}`,
    });

    /**
     * ถอน **ทุก** บทบาทที่ถืออยู่ ไม่ใช่เฉพาะของหน่วยงานต้นทาง
     *
     * กฎ *หนึ่งผู้ใช้ = หนึ่งบทบาท* แปลว่าคำสั่งนี้ต้องจบลงที่ "บัญชีนี้เหลือบทบาทเดียว
     * ตามที่ระบุ" ถ้าถอนแค่ของหน่วยงานต้นทาง บทบาทฝั่ง BDI หรือบทบาทอื่นในหน่วยงาน
     * ปลายทางเองจะค้างอยู่ แล้ว `assignRole()` ข้างล่างจะโยน RoleConflictError
     * กลางทรานแซกชัน — ผู้เรียกจะได้ 500 แทนที่จะได้การย้ายที่สำเร็จ
     */
    await revokeRoleAssignments(tx, {
      userAccountId: account.id,
      actorId: adminActorId(),
      reason,
    });

    await assignRole(tx, {
      userAccountId: account.id,
      roleCode: role,
      organizationId: target.id,
      actorId: adminActorId(),
    });

    // สิทธิ์เปลี่ยนระดับ — ออกใบใหม่ตามธรรมเนียมของ SessionRevokeReason.ROTATED
    await revokeSessionsFor(tx, {
      userAccountId: account.id,
      reason: SessionRevokeReason.ROTATED,
    });

    const cancelled = await cancelOpenRegistrations(tx, {
      organizationIds: coordinatorOf,
      reason: coordinatorChangeReason(reason),
    });

    return { reverted, cancelled };
  });

  await logAudit({
    action: AuditAction.ROLE_ASSIGNED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: account.id,
    organizationId: target.id,
    before: { organizationIds: sourceIds },
    after: { organizationId: target.id, role },
    metadata: {
      reason,
      transferred_via: "ADMIN_API",
      requests_reverted_to_draft: outcome.reverted.map((r) => r.requestNumber),
      registrations_cancelled: outcome.cancelled.map((c) => c.request.requestNumber),
    },
  });
  await recordCoordinatorChangeCancels(outcome.cancelled, { reason, trigger: "TRANSFER", coordinatorId: account.id });

  /**
   * คำขอที่ถูกดันกลับเป็นร่างได้แถวของตัวเอง รหัสเดียวกับการสั่งกลับเป็นร่างของ
   * `/api/admin/registrations/.../reset` เพราะผลกับคำขอเหมือนกันทุกอย่าง ต่างกันที่ต้นเหตุ
   * (`reset_via`) — คนที่ไล่ประวัติของคำขอใบหนึ่งต้องเห็นว่ามันกลับเป็นร่างเพราะอะไร โดยไม่ต้องรู้ว่า
   * ต้องไปค้นแถวของ*คนที่ย้าย*
   */
  for (const request of outcome.reverted) {
    await logAudit({
      action: AuditAction.REQUEST_RESET_TO_DRAFT,
      subjectType: AuditSubject.ORGANIZATION_REGISTRATION_REQUEST,
      subjectId: request.id,
      organizationId: request.organizationId,
      before: request.before,
      after: { status: RequestStatus.DRAFT },
      metadata: {
        reason,
        reset_via: "ADMIN_TRANSFER",
        request_number: request.requestNumber,
        transferred_user_account_id: account.id,
        approver_cleared: request.approverCleared,
      },
    });
  }

  // ไม่มีหน่วยงานต้นทาง = เปลี่ยนบทบาทอยู่กับที่ ไม่ใช่การย้าย — อย่าบอกเขาว่าถูกย้าย
  const movedOrganization = sourceIds.length > 0;
  await notifyUsers([account.id], {
    type: NotificationType.ROLE_ASSIGNMENT_CHANGED,
    title: movedOrganization ? "คุณถูกย้ายหน่วยงาน" : "บทบาทของคุณถูกเปลี่ยน",
    message: movedOrganization
      ? `คุณถูกย้ายมาอยู่หน่วยงาน ${target.nameTh} ในบทบาท "${ROLE_LABELS[role]}" — ${reason} ` +
        `งานที่ค้างอยู่กับหน่วยงานเดิมไม่ได้ย้ายตามมาด้วย`
      : `บทบาทของคุณในหน่วยงาน ${target.nameTh} ถูกเปลี่ยนเป็น "${ROLE_LABELS[role]}" — ${reason} ` +
        `งานที่ค้างอยู่ที่ด่านของบทบาทเดิมไม่ได้ตามมาด้วย`,
    organizationId: target.id,
  });

  /**
   * คนที่ยังอยู่กับหน่วยงานเดิมต้องรู้ทั้งสองเรื่องในข้อความเดียว: มีคนย้ายออก และ
   * คำขอที่เคยนำส่งไปแล้วกลับมาเป็นร่างให้แก้ต่อ ไม่งั้นเขาจะเห็นคำขอเปลี่ยนสถานะเอง
   * โดยไม่มีใครบอกว่าทำไม
   */
  for (const [sourceId, recipients] of notifyPerSource) {
    const back = outcome.reverted.filter(() => true).map((r) => r.requestNumber);
    await notifyUsers(recipients, {
      type: NotificationType.ROLE_ASSIGNMENT_CHANGED,
      title: "ผู้รับผิดชอบของหน่วยงานย้ายออก",
      message:
        `${fullNameTh(account) || account.email} ย้ายไปหน่วยงานอื่นแล้ว` +
        (back.length > 0
          ? ` และคำขอ ${back.join(" ")} ถูกปรับกลับเป็นฉบับร่างให้หน่วยงานดำเนินการต่อ` +
            ` กรุณาตรวจสอบข้อมูลผู้มีอำนาจอนุมัติของหน่วยงานแล้วนำส่งใหม่`
          : ""),
      organizationId: sourceId,
    });
  }

  const vacancies = [];
  for (const sourceId of sourceIds) {
    const left = await remainingStaff(prisma, sourceId, account.id);
    if (left.length === 0) vacancies.push(sourceId);
  }

  res.json({
    ok: true,
    from: sourceIds,
    to: target,
    role,
    roleLabel: ROLE_LABELS[role],
    // รูปเดิมของคำตอบ — `organizationId` กับ `before` มีไว้ให้ audit ข้างบน
    requestsRevertedToDraft: outcome.reverted.map(({ id, requestNumber, approverCleared }) => ({
      id,
      requestNumber,
      approverCleared,
    })),
    registrationsCancelled: cancelledShape(outcome.cancelled),
    organizationsLeftWithoutStaff: vacancies,
    message:
      // เหตุผลเดียวกับ title ของ notification ข้างบน — ไม่มีหน่วยงานต้นทางคือเปลี่ยนบทบาทอยู่กับที่
      (movedOrganization
        ? `ย้ายไปหน่วยงาน ${target.nameTh} แล้ว`
        : `เปลี่ยนบทบาทในหน่วยงาน ${target.nameTh} เป็น "${ROLE_LABELS[role]}" แล้ว`) +
      (outcome.reverted.length > 0
        ? ` · คำขอ ${outcome.reverted.length} ใบถูกปรับกลับเป็นฉบับร่างและแจ้งหน่วยงานเดิมแล้ว`
        : "") +
      (outcome.cancelled.length > 0
        ? ` · คำขอลงทะเบียนหน่วยงาน ${outcome.cancelled.length} ใบถูกยกเลิก เพราะผู้ประสานงานเปลี่ยน`
        : "") +
      (vacancies.length > 0
        ? ` · หน่วยงานเดิมไม่เหลือผู้รับผิดชอบแล้ว กรุณาเชิญคนใหม่`
        : ""),
  });
});

export { adminUserRouter as default };
