import { Router } from "../lib/async-route.js";
import { z } from "zod";
import bcrypt from "bcryptjs";
import {
  OrganizationAccessStatus,
  OrganizationLegalApprovalStatus,
  OtpPurpose,
  RoleAssignmentStatus,
  SessionRevokeReason,
  UserAccountStatus,
  type IntegrationOperation,
  type OrganizationStatus,
} from "@prisma/client";
import type { Response } from "express";

import { prisma } from "../db.js";
import { fullNameTh } from "../lib/person-name.js";
import { env } from "../env.js";
import {
  SESSION_COOKIE,
  cookieOptions,
  generateOtp,
  hashPassword,
  verifyPassword,
} from "../lib/auth.js";
import { AuditAction, AuditSubject, diffFields, logAudit, sanitizeDiff } from "../lib/audit.js";
import {
  ActivationKeyUnusableError,
  activeRoleCodes,
  completeActivation,
  findUsableActivationKey,
  revokeActivationKey,
  ROLE_REPLACED_REASON,
  RoleConflictError,
  RoleOccupiedError,
  roleSeatTaken,
  usableActivationKeyById,
} from "../lib/iam.js";
import { isChangeRequestKey } from "../lib/representative-change.js";
import { captureError } from "../lib/error-capture.js";
import {
  ORGANIZATION_FROZEN,
  assertOrganizationOperable,
  frozenOrganizationMessage,
  isOrganizationFrozen,
} from "../lib/organization-freeze.js";
import { queueOtpEmail } from "../lib/email-queue.js";
import { stateOf as deliveryStateOf } from "../lib/delivery-view.js";
import { NotificationType } from "../lib/notify.js";
import {
  findUsablePasswordResetToken,
  type PasswordResetLookupFailure,
  type StaleResetToken,
} from "../lib/password-reset.js";
import { ROLE_LABELS } from "../lib/roles.js";
import {
  activeSessionsFor,
  createSession,
  resolveSession,
  revokeSession,
  revokeSessionsFor,
} from "../lib/session.js";
import { BDI_ORGANIZATION_ID, ORGANIZATION_SCOPED_ROLES, type RoleCode } from "../lib/system.js";
import {
  ThaidError,
  authorizeUrl,
  resolveIdentity,
  thaidConfigured,
  type ThaidIdentity,
} from "../lib/thaid.js";
import {
  claimThaidState,
  failThaidOperation,
  latestVerification,
  logThaidFailure,
  purposeOf,
  startThaidOperation,
  succeedThaidOperation,
  thaidCallbackErrorCode,
} from "../lib/thaid-flow.js";
import {
  emailSchema,
  formatZodError,
  passwordSchema,
  phoneExtensionSchema,
  phoneSchema,
} from "../lib/validation.js";
import { requireAuth } from "../middleware/auth.js";

export const authRouter = Router();

const ACTIVATION_FAILURE_MESSAGES: Record<string, string> = {
  expired: "ลิงก์คำเชิญหมดอายุแล้ว กรุณาติดต่อผู้ประสานงานของ BDI เพื่อขอลิงก์ใหม่",
  used: "ลิงก์คำเชิญนี้ถูกใช้ไปแล้ว หากคุณมีบัญชีอยู่แล้วให้เข้าสู่ระบบ",
  revoked: "ลิงก์คำเชิญนี้ถูกยกเลิกแล้ว กรุณาติดต่อผู้ประสานงานของ BDI",
  not_found: "ไม่พบลิงก์คำเชิญนี้ในระบบ",
};

/**
 * `LOGIN_OTP_ISSUED` เขียนหลังบันทึกรหัสและก่อนเข้าคิวอีเมล — อีเมลส่งโดย delivery-worker (คืน id ของแถว outbox ให้หน้าจอติดตาม)
 */
/** ช่วงที่รหัสค้างยังนับว่าเป็นของการเข้าสู่ระบบครั้งเดียวกัน และจำนวนครั้งที่ขอรหัสใหม่ได้ในช่วงนั้น */
const OTP_RESEND_WINDOW_MS = 30 * 60_000;
const OTP_MAX_RESENDS = 5;

async function issueOtp(
  email: string,
  purpose: OtpPurpose,
  audit: { userAccountId: string | null; resend: boolean },
  /** จำนวนครั้งที่เดาผิดไปแล้วกับรหัสใบก่อน — รหัสที่ขอใหม่รับช่วงต่อ ไม่ได้เริ่มนับศูนย์ */
  carriedAttempts = 0,
) {
  const code = generateOtp();
  // ยกเลิกรหัสเก่าที่ยังไม่ถูกใช้ ป้องกันมีรหัสใช้ได้หลายตัวพร้อมกัน
  await prisma.otpCode.updateMany({
    where: { email, purpose, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  const otp = await prisma.otpCode.create({
    data: {
      email,
      codeHash: await bcrypt.hash(code, 8),
      purpose,
      attempts: carriedAttempts,
      expiresAt: new Date(Date.now() + env.auth.otpTtlSeconds * 1000),
    },
  });
  await logAudit({
    action: AuditAction.LOGIN_OTP_ISSUED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: audit.userAccountId,
    actorType: "ANONYMOUS",
    // ไม่มีตัวรหัสหรือ hash ของมัน — id ของแถวพอให้จับคู่กับความพยายามที่ขั้น OTP ได้
    metadata: { resend: audit.resend, otp_code_id: otp.id, expires_at: otp.expiresAt },
  });
  // เข้า outbox (การ์ด "Send every email through the delivery worker") — worker ถูกปลุกตอน commit อีเมลออกในราววินาที
  // ไม่มีบัญชี (ส่งรหัสซ้ำของอีเมลที่หาบัญชีไม่เจอ) = ไม่มีผู้รับให้ผูกแถว outbox จึงไม่ส่ง — ขั้นรหัสผ่านไม่มีทางผ่านมาถึงแบบนั้น
  if (!audit.userAccountId) return null;
  return queueOtpEmail({ userAccountId: audit.userAccountId, otpId: otp.id, code, expiresAt: otp.expiresAt });
}

/** ปิดท้ายด้วยเลขสี่ตัวหลัง พอให้ผู้ใช้รู้ว่าต้องยืนยันด้วยบัตรใบไหน แต่ไม่เปิดเลขทั้งชุด */
function maskCid(cid: string | null): string | null {
  return cid ? `${"•".repeat(9)}${cid.slice(-4)}` : null;
}

/**
 * ช่องชื่อที่ระบบมีค่าอยู่แล้ว = ช่องที่เจ้าของบัญชีแก้ไม่ได้
 *
 * การ์ด "แก้ form user registration" สั่งว่าคำนำหน้า ชื่อ นามสกุล ให้ดึงจาก ThaID มา
 * เติมไว้และห้ามผู้ใช้เปลี่ยน บังคับที่ฝั่ง server ไม่ใช่แค่ `readOnly` บนหน้าเว็บ:
 * `POST /activate` ไม่ยอมให้ค่าใน body ทับค่าที่อยู่บนบัญชีแล้ว
 *
 * ค่าที่ "อยู่บนบัญชีแล้ว" มาได้สองทาง — claim จาก ThaID ที่ callback เขียนลงทันที
 * ที่เทียบเลขบัตรผ่าน และชื่อที่เจ้าหน้าที่กรอกไว้ตอนเชิญ (`ensureApproverAccount()`)
 * ทั้งสองทางไม่ใช่สิ่งที่เจ้าของบัญชีพิมพ์เอง จึงล็อกได้ด้วยเหตุผลเดียวกัน
 *
 * ช่องที่ยังว่างต้องปล่อยให้กรอก มิฉะนั้นเปิดใช้งานบัญชีไม่ได้เลย — **คำนำหน้าเป็น
 * เคสปกติของเรื่องนี้** เพราะ ThaID ไม่มี claim `title` ใน scope ที่ได้รับ (docs/07 §4.1)
 */
function lockedProfile(account: {
  prefixTh: string | null;
  firstnameTh: string | null;
  lastnameTh: string | null;
}) {
  return {
    prefix: Boolean(account.prefixTh?.trim()),
    firstName: Boolean(account.firstnameTh?.trim()),
    lastName: Boolean(account.lastnameTh?.trim()),
  };
}

/**
 * หน่วยงานของคำเชิญถูกระงับหรือยุติ — เปิดใช้บัญชีเข้าหน่วยงานนั้นไม่ได้ (การ์ด "ระงับหน่วยงาน" 2026-10-31)
 *
 * 409 ไม่ใช่ 410 และไม่ revoke คีย์ — เหตุผลเดียวกับ `role_occupied`: ลิงก์ไม่ได้เสีย พอผู้ดูแลระบบเปิดใช้หน่วยงาน
 * อีกครั้งแล้วกดลิงก์เดิมได้เลย เรียกหลังพบคีย์ที่ใช้ได้ทุกครั้ง (เปิดลิงก์ · เริ่ม ThaID · ตั้งรหัสผ่าน) และ
 * `POST /activate` ตรวจซ้ำใน transaction ด้วย `assertOrganizationOperable()`
 */
function refuseFrozenInvitation(res: Response, status: OrganizationStatus): boolean {
  if (!isOrganizationFrozen(status)) return false;
  res.status(409).json({ error: ORGANIZATION_FROZEN, message: frozenOrganizationMessage(status) });
  return true;
}

/**
 * บัญชีที่ถูกระงับเปิดใช้งานด้วยลิงก์คำเชิญไม่ได้ — ทางเดียวที่ปลดการระงับคือ `reinstate`
 *
 * `completeActivation()` ล้างค่าการระงับเพื่อให้การเชิญกลับพาบัญชีที่ `DEACTIVATED` กลับมาได้
 * ถ้าปล่อยให้บัญชี `SUSPENDED` เดินทางนี้ เจ้าตัวก็ปลดการระงับของตัวเองได้โดยไม่มีผู้ดูแลระบบสั่ง
 * และได้ role ตามคีย์ด้วย แม้ก่อนหน้านั้นจะถูกถอน role ไปแล้ว `resend` และ
 * `ensureApproverAccount()` ไม่ออกคีย์ให้บัญชีที่ถูกระงับแล้ว ตรงนี้คือตาข่ายสุดท้าย สำหรับคีย์ที่ออกไป
 * ก่อนหน้านั้น และทางออกคีย์ทางใหม่ในอนาคต
 *
 * คีย์ไม่ถูกเพิกถอน เหมือน `refuseFrozenInvitation()` ข้างบน
 */
function refuseSuspendedInvitation(res: Response, status: UserAccountStatus): boolean {
  if (status !== UserAccountStatus.SUSPENDED) return false;
  res.status(409).json({
    error: "account_suspended",
    message: "บัญชีนี้ถูกระงับการใช้งานอยู่ จึงใช้ลิงก์คำเชิญนี้ไม่ได้ กรุณาติดต่อผู้ดูแลระบบ",
  });
  return true;
}

// ---------------------------------------------------------------- ตรวจลิงก์เชิญ

authRouter.get("/invitation", async (req, res) => {
  const token = String(req.query.token ?? "");
  if (!token) {
    res.status(400).json({ error: "invalid", message: "ไม่พบ token" });
    return;
  }
  const { key, reason } = await findUsableActivationKey(token);
  if (!key) {
    res.status(410).json({ error: reason, message: ACTIVATION_FAILURE_MESSAGES[reason!] });
    return;
  }
  if (refuseFrozenInvitation(res, key.organization.status)) return;
  if (refuseSuspendedInvitation(res, key.userAccount.status)) return;

  /**
   * ที่นั่งของ role นี้ต้องยังว่างอยู่ — บอกตั้งแต่เปิดลิงก์ ไม่ใช่หลังยืนยัน ThaID เสร็จ
   *
   * `POST /activate` ดักเคสเดียวกันไว้เป็นตาข่ายสุดท้าย (`RoleOccupiedError`) แต่กว่าจะถึง
   * ตรงนั้นผู้ใช้ผ่านการสแกน ThaID และตั้งรหัสผ่านไปแล้ว ทั้งที่ระบบรู้ตั้งแต่ตอนนี้ว่า
   * ไปต่อไม่ได้ ลิงก์ไม่ถูกทำลาย (410 คือลิงก์ตาย — นี่ไม่ใช่) พอ BDI ระงับคนเดิมแล้ว
   * กดลิงก์เดิมซ้ำได้เลย
   */
  const roleCode = key.role.code as RoleCode;
  if (
    ORGANIZATION_SCOPED_ROLES.includes(roleCode) &&
    key.organizationId !== BDI_ORGANIZATION_ID &&
    !(await isChangeRequestKey(prisma, key.id))
  ) {
    const holder = await roleSeatTaken(prisma, {
      organizationId: key.organizationId,
      roleId: key.roleId,
      exceptUserAccountId: key.userAccountId,
    });
    if (holder) {
      res.status(409).json({
        error: "role_occupied",
        message:
          `หน่วยงาน ${key.organization.nameTh} มี "${ROLE_LABELS[roleCode]}" ที่ใช้งานอยู่แล้ว ` +
          `จึงยังเปิดใช้งานบัญชีนี้ในบทบาทเดียวกันไม่ได้ กรุณาติดต่อผู้ประสานงานของ BDI`,
      });
      return;
    }
  }

  // ยืนยัน ThaID ผ่านแล้วหรือยัง ตัดสินที่ฝั่ง server เสมอ — หน้าเว็บแค่แสดงตาม
  const verification = await latestVerification(key.id);

  res.json({
    email: key.userAccount.email,
    role: key.role.code,
    roleLabel: ROLE_LABELS[key.role.code as RoleCode] ?? key.role.nameTh,
    organizationId: key.organization.id,
    organizationName: key.organization.nameTh,
    expiresAt: key.expiresAt,
    /** บัญชีที่ไม่มีเลขบัตรในระบบยืนยันด้วย ThaID ไม่ได้ — หน้าเว็บต้องบอกให้ชัด */
    cidHint: maskCid(key.userAccount.cid),
    identityVerified: Boolean(verification),
    /**
     * ข้อมูลที่มีคนกรอกไว้ให้เจ้าของบัญชีนี้แล้ว — เอาไปเติมฟอร์มสร้างบัญชี
     *
     * ผู้มีอำนาจกระทำการแทนไม่ได้เป็นคนกรอกเรื่องตัวเองไว้ก่อน — เจ้าหน้าที่ของหน่วยงาน
     * กรอกชื่อ นามสกุล และเบอร์โทรของเขาไว้ตั้งแต่ตอนลงทะเบียนหน่วยงาน แล้ว
     * `ensureApproverAccount()` เขียนลง user_account ตอนสร้างบัญชี PENDING ให้
     * ถ้าไม่ส่งกลับไป เขาจะเจอฟอร์มเปล่าและต้องพิมพ์สิ่งที่ระบบรู้อยู่แล้วซ้ำอีกรอบ
     *
     * ปลอดภัยที่จะเปิดโดยไม่ต้องล็อกอิน เพราะความลับคือตัว token ในลิงก์ และค่าเหล่านี้
     * เป็นข้อมูลของเจ้าของลิงก์เอง — เลขบัตรยังปิดไว้เหมือนเดิม (cidHint)
     */
    profile: {
      prefix: key.userAccount.prefixTh,
      firstName: key.userAccount.firstnameTh,
      lastName: key.userAccount.lastnameTh,
      phone: key.userAccount.phoneNumber,
      phoneExtension: key.userAccount.phoneNumberExtension,
    },
    /** ช่องไหนล็อก ตัดสินที่นี่ที่เดียว หน้าเว็บแค่แสดงตาม — ดู lockedProfile() */
    profileLocked: lockedProfile(key.userAccount),
  });
});

// ---------------------------------------------------------------- ThaID

const startSchema = z.object({
  purpose: z.enum(["activate", "login"]),
  /** raw activation key — เฉพาะ purpose = activate */
  token: z.string().min(1).optional(),
});

/**
 * ขั้นที่ 1 ของ §2.4 — พาผู้ใช้ไปยืนยันตัวตนที่ ThaID
 *
 * คืน URL ให้เบราว์เซอร์พาไปเอง แทนที่จะ 302 จาก API เพราะหน้าเว็บเรียกด้วย fetch
 * (ตอบ 302 จะถูก follow แล้วชน CORS ของ imauthsbx.bora.dopa.go.th)
 */
authRouter.post("/thaid/start", async (req, res) => {
  const parsed = startSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  if (!thaidConfigured()) {
    res.status(501).json({
      error: "not_configured",
      message: "ระบบยังไม่ได้ตั้งค่าการเชื่อมต่อ ThaID กรุณาติดต่อผู้ดูแลระบบ",
    });
    return;
  }

  let subjectId: string | undefined;
  let organizationId: string | null = null;
  let userAccountId: string | null = null;

  if (parsed.data.purpose === "activate") {
    if (!parsed.data.token) {
      res.status(400).json({ error: "validation", fields: { token: "ไม่พบ activation key" } });
      return;
    }
    const { key, reason } = await findUsableActivationKey(parsed.data.token);
    if (!key) {
      res.status(410).json({ error: reason, message: ACTIVATION_FAILURE_MESSAGES[reason!] });
      return;
    }
    if (refuseFrozenInvitation(res, key.organization.status)) return;
    if (refuseSuspendedInvitation(res, key.userAccount.status)) return;
    // ไม่มีเลขบัตรบันทึกไว้ = ไม่มีอะไรให้เทียบ ปิดทางตั้งแต่ต้นดีกว่าปล่อยให้ผู้ใช้
    // เสียเวลาไปยืนยันกับ ThaID แล้วค่อยล้มตอนกลับมา
    if (!key.userAccount.cid) {
      res.status(409).json({
        error: "cid_missing",
        message:
          "บัญชีนี้ยังไม่มีเลขประจำตัวประชาชนบันทึกไว้ จึงเทียบกับ ThaID ไม่ได้ กรุณาติดต่อผู้ประสานงานของ BDI",
      });
      return;
    }
    subjectId = key.id;
    organizationId = key.organizationId;
    userAccountId = key.userAccountId;
  }

  const { state, nonce, operation } = await startThaidOperation({
    purpose: parsed.data.purpose,
    subjectId,
    organizationId,
  });
  await logAudit({
    action: AuditAction.IDENTITY_VERIFICATION_STARTED,
    subjectType: AuditSubject.INTEGRATION_JOB,
    subjectId: operation.id,
    organizationId,
    actorType: "ANONYMOUS",
    metadata: {
      purpose: parsed.data.purpose,
      ...(subjectId ? { activation_key_id: subjectId, user_account_id: userAccountId } : {}),
    },
  });

  res.json({ authorizeUrl: authorizeUrl(state, nonce) });
});

const callbackSchema = z.object({
  state: z.string().min(1),
  code: z.string().min(1).optional(),
  /** ThaID ส่ง error กลับมาทาง query string เมื่อผู้ใช้ไม่ยินยอมหรือยืนยันไม่ผ่าน */
  error: z.string().optional(),
  errorDescription: z.string().optional(),
});

/**
 * ขั้นที่ 2 ของ §2.4 — รับ authorization code แล้วเทียบเลขบัตร
 *
 * ทั้งขา activate และ login จบที่นี่ เพราะ ThaID รู้จัก redirect_uri เดียว
 * ตัวที่บอกว่าเป็นขาไหนคือแถว integration_operation ที่ผูกกับ state ไม่ใช่ค่าจากเบราว์เซอร์
 */
authRouter.post("/thaid/callback", async (req, res) => {
  const parsed = callbackSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  const { operation, reason, found } = await claimThaidState(parsed.data.state);
  if (!operation) {
    // ที่เดียวที่เขียน `state_*` — `claimThaidState()` ปิดแถวที่หมดเวลาโดยไม่ audit เพื่อไม่ให้ซ้ำ
    // และ `not_found` ไม่มีแถวให้ `failThaidOperation()` ปิดอยู่แล้ว
    await logThaidFailure(found, `state_${reason}`);
    res.status(400).json({
      error: `state_${reason}`,
      message:
        reason === "expired"
          ? "หมดเวลายืนยันตัวตน กรุณาเริ่มใหม่อีกครั้ง"
          : reason === "already_used"
            ? "การยืนยันนี้ถูกใช้ไปแล้ว กรุณาเริ่มใหม่อีกครั้ง"
            : "ไม่พบคำขอยืนยันตัวตนนี้ กรุณาเริ่มใหม่อีกครั้ง",
    });
    return;
  }

  if (parsed.data.error) {
    // มาจาก query string ผ่านเบราว์เซอร์ ใครก็ใส่อะไรก็ได้ — เก็บและตอบกลับเฉพาะค่าที่เป็นรูปรหัส
    const code = thaidCallbackErrorCode(parsed.data.error);
    await failThaidOperation(operation, code, parsed.data.errorDescription ?? "");
    res.status(400).json({
      error: code,
      message:
        code === "user_denied"
          ? "คุณไม่ได้ให้ความยินยอมกับ ThaID การยืนยันตัวตนจึงไม่สำเร็จ"
          : "ยืนยันตัวตนกับ ThaID ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง",
    });
    return;
  }
  if (!parsed.data.code) {
    await failThaidOperation(operation, "missing_code", "callback ไม่มี authorization code");
    res.status(400).json({ error: "missing_code", message: "ไม่พบผลการยืนยันจาก ThaID" });
    return;
  }

  const purpose = purposeOf(operation);

  let identity: ThaidIdentity;
  try {
    // nonce ที่บันทึกไว้ตอน start — เทียบกับ claim ใน id_token ข้างใน resolveIdentity()
    identity = await resolveIdentity(parsed.data.code, operation.requestNonce);
  } catch (err) {
    const code = err instanceof ThaidError ? err.code : "unexpected";
    // failThaidOperation() กวาดก่อนเขียนลง integration_operation — ที่นี่ไม่พิมพ์มันดิบ ๆ
    const detail = err instanceof Error ? err.message : String(err);
    // ข้อความเต็ม (error_description ของ DOPA, ข้อความของตัวตรวจ JWT) อยู่ในบรรทัด [capture] ถัดไปที่กวาดแล้ว
    console.error(`[thaid] ${code} — ดูบรรทัด [capture] ถัดไป`);
    /**
     * nonce ที่ไม่ตรงคือ id_token ที่ไม่ได้ออกให้คำขอนี้ — ผู้ใช้ไม่ได้ทำอะไรผิด แต่ก็ไม่ใช่ระบบเราล่ม เก็บเป็น warning
     * ที่เหลือ (ThaID ไม่ตอบ, แลก code ไม่ผ่าน, id_token เสีย) คือยืนยันตัวตนไม่ได้ทั้งที่ผู้ใช้ทำถูกทุกขั้น
     */
    captureError(err, {
      req,
      level: code === "nonce_mismatch" || code === "nonce_missing" ? "warning" : "error",
      tag: "thaid.resolve-identity",
    });
    await failThaidOperation(operation, code, detail);

    /**
     * nonce ไม่ตรง = id_token ใบนี้ไม่ได้ออกให้คำขอนี้ ปฏิเสธไปเลย
     *
     * **ไม่เพิกถอน activation key** ด้วยเหตุผลเดียวกับ `cid_unavailable`: ผู้ใช้ไม่ได้
     * ทำอะไรผิด สาเหตุอยู่ที่ฝั่งเราหรือฝั่งกรมการปกครอง (หรือมีคนพยายามยัด id_token
     * ซึ่งก็ยิ่งไม่ควรทำให้ลิงก์ของเหยื่อพัง — นั่นจะกลายเป็นวิธียกเลิกลิงก์ของคนอื่น)
     */
    if (code === "nonce_mismatch" || code === "nonce_missing") {
      res.status(403).json({
        error: code,
        message: "ผลการยืนยันจาก ThaID ไม่ตรงกับคำขอที่เริ่มไว้ กรุณาเริ่มยืนยันตัวตนใหม่อีกครั้ง",
      });
      return;
    }

    res.status(502).json({
      error: "thaid_error",
      message: "ติดต่อระบบ ThaID ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง",
    });
    return;
  }

  /**
   * ไม่มีเลขบัตร = เทียบไม่ได้ = ยืนยันตัวตนไม่ได้ ทั้ง §2.4 ตั้งอยู่บนการเทียบ
   *
   * จงใจไม่ยกเลิกคีย์ตรงนี้ ต่างจากกรณี "เลขไม่ตรง" — เลขบัตรที่หายไปหรืออ่านไม่ออก
   * แปลว่าฝั่งเราตั้งค่า claim ไว้ผิด (`THAID_USE_PID` / scope) ไม่ใช่ผู้ใช้ถือบัตรผิดใบ
   * ลงโทษลิงก์ของเขาเพราะเราตั้งค่าพลาดไม่ได้
   */
  if (!identity.pid) {
    const claim = env.thaid.usePid ? "pid" : "sub";
    await failThaidOperation(
      operation,
      "cid_unavailable",
      `claim ${claim} ไม่มา หรือไม่ใช่เลขประจำตัวประชาชนที่ถูกต้อง (THAID_USE_PID/scope ตั้งถูกหรือไม่)`,
    );
    console.error(`[thaid] ไม่ได้เลขบัตรจาก claim ${claim} — ตรวจ THAID_USE_PID และ THAID_SCOPE`);
    // ตั้งค่าผิดฝั่งเรา ผู้ใช้ทุกคนที่ผ่าน ThaID จะติดตรงนี้เหมือนกันหมด จึงต้องเป็น issue ที่มีคนเห็น
    captureError(new Error(`ThaID ไม่ส่งเลขประจำตัวประชาชนมาใน claim ${claim}`), {
      req,
      tag: "thaid.cid-unavailable",
      fingerprint: `thaid:cid-unavailable:${claim}`,
    });
    res.status(502).json({
      error: "cid_unavailable",
      message: "ระบบไม่ได้รับเลขประจำตัวประชาชนจาก ThaID จึงยืนยันตัวตนไม่ได้ กรุณาติดต่อผู้ดูแลระบบ",
    });
    return;
  }

  if (purpose === "login") {
    await thaidLogin(req, res, operation, identity);
    return;
  }

  // ---- ขา activate: เทียบเลขบัตรกับที่บันทึกไว้ตอนสร้างบัญชี
  const { key, reason: keyReason } = await usableActivationKeyById(operation.subjectId);
  if (!key) {
    await failThaidOperation(operation, `key_${keyReason}`, "activation key ใช้ไม่ได้แล้ว");
    res.status(410).json({ error: keyReason, message: ACTIVATION_FAILURE_MESSAGES[keyReason!] });
    return;
  }

  if (key.userAccount.cid !== identity.pid) {
    await revokeActivationKey(prisma, {
      activationKeyId: key.id,
      reason: "เลขประจำตัวประชาชนจาก ThaID ไม่ตรงกับที่บันทึกไว้",
    });
    // audit: false — แถวข้างล่างคือแถวของเหตุการณ์นี้ และมี thaid_subject ที่ hook ทั่วไปไม่มี
    await failThaidOperation(operation, "cid_mismatch", "เลขบัตรจาก ThaID ไม่ตรงกับบัญชี", {
      audit: false,
    });
    await logAudit({
      action: AuditAction.IDENTITY_VERIFICATION_FAILED,
      subjectType: AuditSubject.USER_ACTIVATION_KEY,
      subjectId: key.id,
      organizationId: key.organizationId,
      // ยังไม่มี session — ไม่ใช่ SYSTEM ซึ่งเป็นค่าตั้งต้นของ logAudit เมื่อไม่มี actor
      actorType: "ANONYMOUS",
      result: "FAILURE",
      metadata: {
        failure_reason: "CID_MISMATCH",
        user_account_id: key.userAccountId,
        // ไม่บันทึกเลขบัตรของทั้งสองฝั่งลง log — เก็บแค่ subject ที่ ThaID ออกให้
        thaid_subject: identity.subject,
        integration_operation_id: operation.id,
      },
    });
    res.status(403).json({
      error: "cid_mismatch",
      message:
        "เลขประจำตัวประชาชนที่ยืนยันผ่าน ThaID ไม่ตรงกับที่บันทึกไว้ในระบบ " +
        "ลิงก์นี้ถูกยกเลิกแล้วเพื่อความปลอดภัย กรุณาติดต่อผู้ประสานงานของ BDI เพื่อขอลิงก์ใหม่",
    });
    return;
  }

  await succeedThaidOperation(operation, identity.subject);
  await logAudit({
    action: AuditAction.IDENTITY_VERIFIED,
    subjectType: AuditSubject.USER_ACTIVATION_KEY,
    subjectId: key.id,
    organizationId: key.organizationId,
    actorType: "ANONYMOUS",
    metadata: {
      user_account_id: key.userAccountId,
      thaid_subject: identity.subject,
      integration_operation_id: operation.id,
      /** เลขบัตรที่เทียบมาจาก claim ไหน — ย้อนอ่าน log แล้วรู้ว่าตอนนั้นตั้งค่าไว้อย่างไร */
      cid_source: env.thaid.usePid ? "pid" : "sub",
    },
  });

  /**
   * เขียนชื่อจากบัตรลงบัญชีทันที ไม่ใช่รอให้หน้าเว็บส่งกลับมาตอนตั้งรหัสผ่าน
   *
   * การ์ดสั่งว่าผู้ใช้ห้ามเปลี่ยนชื่อที่ได้จาก ThaID — ค่าที่เดินทางผ่านเบราว์เซอร์แล้ว
   * ส่งกลับมาใน body บังคับแบบนั้นไม่ได้ ใครก็แก้ก่อนส่งได้ พอเก็บลงแถวบัญชีตรงนี้
   * แล้วให้ `POST /activate` อ่านจากแถวนั้น "ห้ามเปลี่ยน" จึงเป็นจริงทั้งเส้นทาง
   *
   * เขียนเฉพาะ claim ที่มาจริง: ThaID ไม่ส่ง `title` มาเลย (docs/07 §4.1) และ claim
   * ที่ว่างเปล่าต้องไม่ไปล้างชื่อที่เจ้าหน้าที่กรอกไว้ตอนเชิญทิ้ง
   */
  const fromCard = {
    ...(identity.titleTh ? { prefixTh: identity.titleTh } : {}),
    ...(identity.givenNameTh ? { firstnameTh: identity.givenNameTh } : {}),
    ...(identity.familyNameTh ? { lastnameTh: identity.familyNameTh } : {}),
  };
  if (Object.keys(fromCard).length > 0) {
    await prisma.userAccount.update({
      where: { id: key.userAccountId },
      data: { ...fromCard, updatedBy: key.userAccountId },
    });
    /**
     * ชื่อบนบัญชีเปลี่ยนโดยไม่มีใครพิมพ์ — ต้องบอกได้ว่าเปลี่ยนจากอะไรเป็นอะไร เพราะชื่อที่
     * เจ้าหน้าที่กรอกไว้ตอนเชิญผู้มีอำนาจฯ ถูกเขียนทับตรงนี้ และชื่อนี้คือชื่อที่จะไปอยู่บน A0
     * เขียนเฉพาะช่องที่ต่างจากเดิมจริง บัตรที่ตรงกับที่กรอกไว้แล้วไม่ได้แถว
     *
     * ผ่าน `sanitizeDiff()` แม้ตอนนี้มีแค่ชื่อ: ใครเติม `pid` ของบัตรลง `fromCard` วันหลังจะได้เลขที่ถูกปิด
     * เองโดยไม่ต้องรู้ว่าจุดนี้เคยเป็นข้อยกเว้น
     */
    const changed = sanitizeDiff(
      diffFields(
        {
          prefixTh: key.userAccount.prefixTh,
          firstnameTh: key.userAccount.firstnameTh,
          lastnameTh: key.userAccount.lastnameTh,
        },
        fromCard,
      ),
    );
    if (changed) {
      await logAudit({
        action: AuditAction.USER_ACCOUNT_UPDATED,
        subjectType: AuditSubject.USER_ACCOUNT,
        subjectId: key.userAccountId,
        organizationId: key.organizationId,
        actorType: "ANONYMOUS",
        before: changed.before,
        after: changed.after,
        metadata: { updated_via: "THAID", integration_operation_id: operation.id },
      });
    }
  }

  res.json({
    purpose: "activate",
    verified: true,
    email: key.userAccount.email,
    /**
     * สิ่งที่ ThaID ส่งมาในรอบนี้ — หน้าเว็บไม่ได้ใช้แล้ว แต่เก็บไว้ในคำตอบเพราะเป็น
     * ทางเดียวที่จะเห็นว่า DOPA ส่ง claim ไหนมาบ้างโดยไม่ต้องเปิด log ของ backend
     * (`fullName` / `firstNameEn` / `lastNameEn` ไม่มีที่เก็บในบัญชี)
     *
     * ชื่อที่ฟอร์มใช้จริงมาจาก `GET /invitation` ซึ่งอ่านจากแถวบัญชีที่เพิ่งเขียนไป
     * ข้างบน — ทางเดียวเท่านั้น มิฉะนั้นล็อกช่องชื่อไม่ได้จริง ดู lockedProfile()
     *
     * `prefix` / `fullName` มาจาก claim `title` / `name` ซึ่งไม่ได้อยู่ใน scope ที่ขอ
     * จึงเป็น null ตามปกติ — ปล่อยไว้เผื่อกรมการปกครองส่งมาให้เอง คำนำหน้าจึงตกมาที่
     * ค่าที่เจ้าหน้าที่กรอกไว้ตอนเชิญแทบทุกครั้ง (`docs/07` §4.1)
     */
    profile: {
      prefix: identity.titleTh ?? key.userAccount.prefixTh,
      firstName: identity.givenNameTh ?? key.userAccount.firstnameTh,
      lastName: identity.familyNameTh ?? key.userAccount.lastnameTh,
      firstNameEn: identity.givenNameEn,
      lastNameEn: identity.familyNameEn,
      fullName: identity.nameTh,
    },
  });
});

/** เข้าสู่ระบบด้วย ThaID — จับคู่บัญชีด้วยเลขบัตร ไม่ใช่อีเมล */
async function thaidLogin(
  req: import("express").Request,
  res: import("express").Response,
  operation: IntegrationOperation,
  identity: ThaidIdentity,
) {
  const matches = await prisma.userAccount.findMany({
    where: { cid: identity.pid, status: UserAccountStatus.ACTIVE },
    select: { id: true, email: true, externalSubject: true },
  });

  if (matches.length === 0) {
    // audit: false — ขา login ที่ไม่พบบัญชีคือการเข้าสู่ระบบที่ล้มเหลว เขียนเป็น LOGIN_FAILED ข้างล่าง
    await failThaidOperation(operation, "account_not_found", "ไม่มีบัญชีที่ผูกกับเลขบัตรนี้", {
      audit: false,
    });
    await logAudit({
      action: AuditAction.LOGIN_FAILED,
      subjectType: AuditSubject.USER_ACCOUNT,
      actorType: "ANONYMOUS",
      result: "FAILURE",
      metadata: { failure_reason: "THAID_NO_MATCHING_ACCOUNT", thaid_subject: identity.subject },
    });
    res.status(403).json({
      error: "account_not_found",
      message: "ไม่พบบัญชีที่ผูกกับเลขประจำตัวประชาชนนี้ กรุณาเปิดใช้งานบัญชีจากลิงก์คำเชิญก่อน",
    });
    return;
  }
  if (matches.length > 1) {
    // partial unique index กันไว้แค่ระดับ role ต่อหน่วยงาน ไม่ได้กันเลขบัตรซ้ำข้ามหน่วยงาน
    await failThaidOperation(operation, "ambiguous_account", "เลขบัตรนี้ผูกกับหลายบัญชี");
    res.status(409).json({
      error: "ambiguous_account",
      message: "เลขประจำตัวประชาชนนี้ผูกกับหลายบัญชี กรุณาเข้าสู่ระบบด้วยอีเมลและรหัสผ่าน",
    });
    return;
  }

  const user = matches[0]!;
  await prisma.userAccount.update({
    where: { id: user.id },
    data: {
      lastLoginAt: new Date(),
      // external_subject เป็น unique — เขียนเฉพาะตอนที่ยังว่าง ไม่ไปทับของคนอื่น
      ...(user.externalSubject ? {} : { externalSubject: identity.subject }),
      updatedBy: user.id,
    },
  });
  await succeedThaidOperation(operation, identity.subject);
  await logAudit({
    action: AuditAction.LOGIN_SUCCEEDED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: user.id,
    actorId: user.id,
    metadata: { method: "THAID" },
  });

  await issueSession(req, res, user.id, { purpose: "login", provider: "thaid" });
}

// ---------------------------------------------------------------- สร้างบัญชี (§2.5)

const activateSchema = z
  .object({
    token: z.string().min(1),
    /**
     * ช่องชื่อเป็น optional เพราะปกติมีอยู่บนบัญชีแล้ว (ดู lockedProfile) — body มีสิทธิ์
     * เติมได้เฉพาะช่องที่ยังว่าง ค่าที่ส่งมาทับช่องที่ล็อกไว้ถูกทิ้งเงียบ ๆ ไม่ตอบ error
     * เพราะแท็บที่เปิดค้างไว้ก่อนงานนี้ก็ยังส่งครบทุกช่องมาตามเดิม และค่าที่มันส่งมา
     * ก็เป็นค่าเดียวกับที่ถูกล็อกอยู่
     */
    prefix: z.string().trim().optional(),
    firstName: z.string().trim().optional(),
    lastName: z.string().trim().optional(),
    phone: phoneSchema,
    /** เลขต่อของเบอร์ข้างบน — ว่างได้ ตัวเลขล้วน (การ์ด "Field เบอร์โทร ให้เพิ่ม ต่อ-1232") */
    phoneExtension: phoneExtensionSchema,
    password: passwordSchema,
    confirmPassword: z.string().min(1, "กรุณากรอกรหัสผ่านอีกครั้งเพื่อยืนยัน"),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "รหัสผ่านทั้งสองช่องไม่ตรงกัน",
  });

/**
 * ขั้นสุดท้าย: ตั้งรหัสผ่านแล้วเปิดใช้งานบัญชี
 *
 * ไม่มีทางลัดมาถึงตรงนี้ — ต้องมีใบเสร็จ VERIFY_IDENTITY ที่สำเร็จและยังไม่หมดอายุ
 * ของ activation key ใบเดียวกัน มิฉะนั้นตอบ 409 ให้กลับไปยืนยันตัวตนก่อน
 *
 * หมายเหตุ: **ไม่แตะ organization.status** ที่นี่ หน่วยงานจะ ACTIVE เมื่อคำขอ
 * จดทะเบียนผ่าน BDI_FINAL_APPROVAL ตาม Journey B เท่านั้น (ตัดสินไว้ 2026-08-13)
 */
authRouter.post("/activate", async (req, res) => {
  const parsed = activateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  const { token, phone, phoneExtension, password } = parsed.data;

  const { key, reason } = await findUsableActivationKey(token);
  if (!key) {
    res.status(410).json({ error: reason, message: ACTIVATION_FAILURE_MESSAGES[reason!] });
    return;
  }
  if (refuseFrozenInvitation(res, key.organization.status)) return;
  if (refuseSuspendedInvitation(res, key.userAccount.status)) return;
  if (key.userAccount.status === UserAccountStatus.ACTIVE) {
    res.status(409).json({ error: "exists", message: "อีเมลนี้มีบัญชีอยู่แล้ว กรุณาเข้าสู่ระบบ" });
    return;
  }

  const verification = await latestVerification(key.id);
  if (!verification) {
    res.status(409).json({
      error: "identity_required",
      message: "กรุณายืนยันตัวตนด้วย ThaID ก่อนตั้งรหัสผ่าน",
    });
    return;
  }

  /**
   * ชื่อที่บันทึกจริงมาจากบัญชีก่อนเสมอ ค่าจาก body ใช้ได้เฉพาะช่องที่บัญชียังว่าง
   * — นี่คือจุดที่ "ห้าม user เปลี่ยน" ถูกบังคับ ไม่ใช่ `readOnly` บนหน้าเว็บ
   */
  const locked = lockedProfile(key.userAccount);
  const prefix = locked.prefix ? key.userAccount.prefixTh!.trim() : (parsed.data.prefix ?? "");
  const firstName = locked.firstName
    ? key.userAccount.firstnameTh!.trim()
    : (parsed.data.firstName ?? "");
  const lastName = locked.lastName
    ? key.userAccount.lastnameTh!.trim()
    : (parsed.data.lastName ?? "");

  // ช่องที่ไม่ได้ล็อกยังบังคับกรอก — ข้อความผูกกับช่องเดิมที่หน้าเว็บรู้จักอยู่แล้ว
  const blank: Record<string, string> = {};
  if (!prefix) blank.prefix = "กรุณาเลือกคำนำหน้า";
  if (!firstName) blank.firstName = "กรุณากรอกชื่อ";
  if (!lastName) blank.lastName = "กรุณากรอกนามสกุล";
  if (Object.keys(blank).length > 0) {
    res.status(400).json({ error: "validation", fields: blank });
    return;
  }

  /**
   * ผลของการมอบ role — คนที่ถูกแทนที่ และ id ของ assignment ที่ได้มา ทั้งสองอย่างใช้หลัง
   * transaction commit เท่านั้น audit และอีเมลเขียนผ่าน prisma ตัวหลัก ไม่ใช่ tx
   * จะเรียกจากในนั้นไม่ได้ (rollback แล้วจะเหลือหลักฐานของเหตุการณ์ที่ไม่เคยเกิด)
   */
  let activation: Awaited<ReturnType<typeof completeActivation>>;

  try {
    activation = await prisma.$transaction(async (tx) => {
      // หน่วยงานถูกระงับระหว่างที่ผู้ใช้ยืนยัน ThaID — 409 จากตัวจัดการท้าย index.ts คีย์ไม่ถูกแตะ
      await assertOrganizationOperable(tx, key.organizationId);
      await tx.userAccount.update({
        where: { id: key.userAccountId },
        data: {
          prefixTh: prefix,
          firstnameTh: firstName,
          lastnameTh: lastName,
          displayName: fullNameTh({ prefixTh: prefix, firstnameTh: firstName, lastnameTh: lastName }),
          phoneNumber: phone,
          // undefined = แท็บเก่าที่ไม่รู้จักช่องนี้ — อย่าลบเลขต่อที่เจ้าหน้าที่กรอกไว้ให้ผู้มีอำนาจ
          phoneNumberExtension: phoneExtension,
          passwordHash: await hashPassword(password),
          externalSubject: verification.externalReference,
          updatedBy: key.userAccountId,
        },
      });
      return completeActivation(tx, {
        activationKeyId: key.id,
        userAccountId: key.userAccountId,
        roleCode: key.role.code as RoleCode,
        organizationId: key.organizationId,
        // จำนวนถูกตรวจแล้วตอน BDI ยืนยันคำขอ ผู้ถูกเชิญต้องเปิดใช้งานได้แม้ผู้ดูแลระบบลดเพดานทีหลัง
        skipSeatCheck: await isChangeRequestKey(tx, key.id),
      });
    });
  } catch (err) {
    // external_subject ซ้ำ = ThaID คนเดียวกันเคยเปิดบัญชีอื่นไปแล้ว
    // (พูดถึง "บัญชี ThaID" ไม่ใช่ "เลขบัตร" เพราะเมื่อไม่ได้รับ scope pid ระบบไม่เคยเห็นเลขบัตร)
    if (typeof err === "object" && err && (err as { code?: string }).code === "P2002") {
      res.status(409).json({
        error: "identity_in_use",
        message: "บัญชี ThaID นี้ถูกใช้เปิดใช้งานบัญชีอื่นในระบบแล้ว กรุณาติดต่อผู้ประสานงานของ BDI",
      });
      return;
    }
    /**
     * ที่นั่งของ role นี้มีคนใช้งานอยู่แล้ว — ตั้งแต่ 2026-09-13 การเปิดใช้งานไม่เตะคนเดิม
     * ออกอีกแล้ว `POST /api/admin/invitations` ปฏิเสธตั้งแต่ตอนเชิญ จึงมาถึงตรงนี้ได้
     * เฉพาะคำเชิญที่ออกก่อนกฎนี้ หรือมีคนได้ที่นั่งไประหว่างที่ลิงก์ยังไม่ถูกกด
     * คีย์ยังใช้ได้ต่อ (ไม่ revoke) — พอ BDI ระงับคนเดิมแล้วเขากดลิงก์เดิมซ้ำได้เลย
     */
    if (err instanceof RoleOccupiedError) {
      res.status(409).json({
        error: "role_occupied",
        message:
          `หน่วยงานนี้มี "${ROLE_LABELS[err.roleCode]}" ที่ใช้งานอยู่แล้ว จึงเปิดใช้งานบัญชีของคุณ ` +
          `ในบทบาทนี้ไม่ได้ กรุณาติดต่อผู้ประสานงานของ BDI`,
      });
      return;
    }
    // บัญชีถือบทบาทอื่นที่ยังใช้งานอยู่ (ผู้ดูแลระบบมอบบทบาทไว้ก่อนเปิดใช้งาน) — ผู้ใช้หนึ่งคนมีได้บทบาทเดียว ตอบให้รู้ว่าต้องติดต่อใคร ไม่ใช่ 500
    if (err instanceof RoleConflictError) {
      res.status(409).json({
        error: "role_conflict",
        message: "บัญชีนี้มีบทบาทอื่นที่ใช้งานอยู่แล้ว จึงเปิดใช้งานในบทบาทของคำเชิญนี้ไม่ได้ กรุณาติดต่อผู้ดูแลระบบ",
      });
      return;
    }
    // คีย์ถูกเพิกถอนหรือถูกใช้ไประหว่างที่อ่านมากับตอนเขียน — ตอบเหมือนอ่านเจอสถานะนั้นตั้งแต่ต้น
    if (err instanceof ActivationKeyUnusableError) {
      res.status(410).json({ error: err.reason, message: ACTIVATION_FAILURE_MESSAGES[err.reason] });
      return;
    }
    throw err;
  }

  await logAudit({
    action: AuditAction.USER_ACCOUNT_ACTIVATED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: key.userAccountId,
    actorId: key.userAccountId,
    organizationId: key.organizationId,
    // `DEACTIVATED` = คนเดิมที่ถูกเชิญกลับเข้ามาในบัญชีเดิม (`POST /api/admin/users/:id/reinvite`) ไม่ใช่บัญชีใหม่
    metadata: { method: "THAID", activation_key_id: key.id, previous_status: key.userAccount.status },
  });
  // คีย์กับ role เปลี่ยนใน transaction เดียวกับบัญชี — บันทึกแยกแถวเพราะคนละ subject:
  // ประวัติของคีย์ใบนี้ต้องจบที่ USED และ assignment ต้องมีแถวเกิดของตัวเอง
  // before เป็น ISSUED เสมอ: `completeActivation()` พลิกได้เฉพาะคีย์ที่ยัง ISSUED ตอนเขียน ไม่ใช่ตอนที่อ่านไว้
  await logAudit({
    action: AuditAction.ACTIVATION_KEY_USED,
    subjectType: AuditSubject.USER_ACTIVATION_KEY,
    subjectId: key.id,
    actorId: key.userAccountId,
    organizationId: key.organizationId,
    before: { status: "ISSUED" },
    after: { status: "USED" },
    metadata: { user_account_id: key.userAccountId, role: key.role.code },
  });
  if (activation.roleAssignmentCreated) {
    await logAudit({
      action: AuditAction.ROLE_ASSIGNED,
      subjectType: AuditSubject.USER_ROLE_ASSIGNMENT,
      subjectId: activation.roleAssignmentId,
      actorId: key.userAccountId,
      organizationId: key.organizationId,
      after: { userAccountId: key.userAccountId, role: key.role.code, organizationId: key.organizationId },
      metadata: {
        assigned_via: "ACTIVATION",
        activation_key_id: key.id,
      },
    });
  }

  await issueSession(req, res, key.userAccountId);
});

// ---------------------------------------------------------------- ตั้งรหัสผ่านใหม่

const PASSWORD_RESET_FAILURE_MESSAGES: Record<PasswordResetLookupFailure, string> = {
  expired: "ลิงก์ตั้งรหัสผ่านใหม่หมดอายุแล้ว กรุณาติดต่อผู้ประสานงานของ BDI เพื่อขอลิงก์ใหม่",
  used: "ลิงก์นี้ถูกใช้ตั้งรหัสผ่านไปแล้ว กรุณาเข้าสู่ระบบด้วยรหัสผ่านใหม่",
  revoked: "ลิงก์นี้ถูกยกเลิกแล้วเพราะมีการส่งลิงก์ใหม่ให้ กรุณาใช้ลิงก์จากอีเมลฉบับล่าสุด",
  not_found: "ไม่พบลิงก์ตั้งรหัสผ่านใหม่นี้ในระบบ",
};

/**
 * ตรวจลิงก์ก่อนแสดงฟอร์ม — คู่กับ `GET /invitation` ของคำเชิญ
 *
 * ตอบอีเมลของบัญชีกลับไปให้หน้าจอบอกว่ากำลังตั้งรหัสของบัญชีไหน ปลอดภัยด้วยเหตุผลเดียวกับ
 * `GET /invitation`: ความลับคือโทเคนในลิงก์ และอีเมลนี้คือที่อยู่ที่ลิงก์ถูกส่งไปหาเอง
 * บัญชีที่ไม่ `ACTIVE` แล้ว (ถูกระงับหลังส่งลิงก์) ตอบ 409 ไม่ใช่ 410 — ลิงก์ไม่ได้เสีย
 * แต่บัญชีเข้าไม่ได้ ข้อความจึงต้องชี้ไปที่ BDI ไม่ใช่ให้ขอลิงก์ใหม่
 */
authRouter.get("/password-reset", async (req, res) => {
  const token = String(req.query.token ?? "");
  if (!token) {
    res.status(400).json({ error: "invalid", message: "ไม่พบ token" });
    return;
  }
  const { record, reason } = await findUsablePasswordResetToken(token);
  if (!record) {
    res.status(410).json({ error: reason, message: PASSWORD_RESET_FAILURE_MESSAGES[reason] });
    return;
  }
  if (record.userAccount.status !== UserAccountStatus.ACTIVE) {
    res.status(409).json({
      error: "inactive",
      message: "บัญชีนี้ถูกระงับการใช้งาน จึงตั้งรหัสผ่านใหม่ไม่ได้ กรุณาติดต่อผู้ประสานงานของ BDI",
    });
    return;
  }
  res.json({ email: record.userAccount.email, expiresAt: record.expiresAt });
});

const passwordResetSchema = z
  .object({
    token: z.string().min(1),
    password: passwordSchema,
    confirmPassword: z.string().min(1, "กรุณากรอกรหัสผ่านอีกครั้งเพื่อยืนยัน"),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "รหัสผ่านทั้งสองช่องไม่ตรงกัน",
  });

/**
 * ตั้งรหัสผ่านใหม่ด้วยลิงก์ที่ผู้ดูแลระบบสั่งออกให้ — การ์ด "API ให้ system admin reset
 * password ให้ user" (2026-09-18)
 *
 * ทำสามอย่างใน transaction เดียว: เขียน `password_hash`, เผาโทเคน (`used_at`), และ
 * **เพิกถอน session ทุกใบของบัญชีด้วย `PASSWORD_CHANGED`** — เหตุผลที่ `lib/session.ts`
 * เขียนรอไว้ตั้งแต่ 2026-08-16 ได้ผู้เรียกตัวแรกที่นี่ คนที่ขอรีเซ็ตมักขอเพราะสงสัยว่า
 * รหัสเดิมหลุด ใบที่ล็อกอินค้างอยู่ที่ไหนสักแห่งจึงต้องตายพร้อมรหัสเดิม
 *
 * **ไม่ออก session ให้** ต่างจาก `/activate` — การ์ดข้อ 4 สั่งให้กลับไปหน้าเข้าสู่ระบบ
 * และการเข้าสู่ระบบด้วยรหัสผ่านต้องผ่าน OTP ทางอีเมลเสมอ ถ้าออก session ตรงนี้เท่ากับ
 * เปิดทางเข้าระบบด้วยลิงก์ในอีเมลฉบับเดียวโดยข้ามชั้นที่สองไป
 */
authRouter.post("/password-reset", async (req, res) => {
  const parsed = passwordResetSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  /**
   * ลิงก์ที่ใช้ไม่ได้ก็บันทึก — เป็น COMPLETED ที่ `result = FAILURE` ไม่ใช่ action ใหม่ เพราะคือ
   * ความพยายามทำสิ่งเดียวกันที่ไม่สำเร็จ `failure_reason` เป็นรหัสเดียวกับ `error` ที่ตอบกลับไป
   * ผู้ถือลิงก์ยังไม่ได้พิสูจน์ว่าเป็นเจ้าของบัญชี (ไม่มี session) จึงเป็น ANONYMOUS ไม่ใช่ตัวบัญชี
   * — ต่างจากแถวที่สำเร็จ ซึ่งการตั้งรหัสได้คือการพิสูจน์นั้นแล้ว
   */
  const resetFailed = (failureReason: string, token: StaleResetToken | null) =>
    logAudit({
      action: AuditAction.PASSWORD_RESET_COMPLETED,
      subjectType: AuditSubject.USER_ACCOUNT,
      subjectId: token?.userAccountId ?? null,
      actorType: "ANONYMOUS",
      result: "FAILURE",
      metadata: { failure_reason: failureReason, password_reset_token_id: token?.id ?? null },
    });

  const { record, reason, stale } = await findUsablePasswordResetToken(parsed.data.token);
  if (!record) {
    await resetFailed(reason, stale);
    res.status(410).json({ error: reason, message: PASSWORD_RESET_FAILURE_MESSAGES[reason] });
    return;
  }
  if (record.userAccount.status !== UserAccountStatus.ACTIVE) {
    await resetFailed("inactive", record);
    res.status(409).json({
      error: "inactive",
      message: "บัญชีนี้ถูกระงับการใช้งาน จึงตั้งรหัสผ่านใหม่ไม่ได้ กรุณาติดต่อผู้ประสานงานของ BDI",
    });
    return;
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const revokedSessions = await prisma.$transaction(async (tx) => {
    // updateMany มีเงื่อนไข used_at IS NULL — สองคำขอที่มาพร้อมกันด้วยลิงก์เดียวกันจะมี
    // แค่ใบเดียวที่นับว่าเผาโทเคนได้ อีกใบตอบ "ใช้ไปแล้ว" แทนที่จะเขียนรหัสทับกันสองรอบ
    const burned = await tx.passwordResetToken.updateMany({
      where: { id: record.id, usedAt: null, revokedAt: null },
      data: { usedAt: new Date() },
    });
    if (burned.count === 0) return null;
    await tx.userAccount.update({
      where: { id: record.userAccountId },
      data: { passwordHash, updatedBy: record.userAccountId },
    });
    return revokeSessionsFor(tx, {
      userAccountId: record.userAccountId,
      reason: SessionRevokeReason.PASSWORD_CHANGED,
    });
  });
  if (revokedSessions === null) {
    // อีกคำขอที่ถือลิงก์เดียวกันเผาโทเคนไปก่อนหน้าเสี้ยววินาที — ลงเป็น used เหมือนที่ตอบ
    await resetFailed("used", record);
    res.status(410).json({ error: "used", message: PASSWORD_RESET_FAILURE_MESSAGES.used });
    return;
  }

  await logAudit({
    action: AuditAction.PASSWORD_RESET_COMPLETED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: record.userAccountId,
    actorId: record.userAccountId,
    metadata: {
      password_reset_token_id: record.id,
      requested_via: record.requestedVia,
      sessions_revoked: revokedSessions,
    },
  });

  /**
   * เบราว์เซอร์นี้ถือ cookie ของบัญชีที่เพิ่งถูกเพิกถอนอยู่ — ล้างให้เลย ไม่ต้องรอ 401
   * แต่ถ้าเป็น cookie ของ**คนอื่น** (เปิดลิงก์ของเพื่อนร่วมงานในเครื่องที่ตัวเองล็อกอินค้าง)
   * ปล่อยไว้ session ของเขาไม่ได้ถูกแตะ จึงไม่มีเหตุให้เขาหลุดออกจากระบบ
   */
  const presented = req.cookies?.[SESSION_COOKIE];
  if (presented) {
    const { session } = await resolveSession(presented);
    if (!session || session.userAccountId === record.userAccountId) {
      res.clearCookie(SESSION_COOKIE, { ...cookieOptions(), maxAge: undefined });
    }
  }
  res.json({ ok: true, email: record.userAccount.email });
});

// ---------------------------------------------------------------- เข้า/ออกระบบ

/**
 * ขั้นที่ 1 ของการเข้าสู่ระบบด้วยรหัสผ่าน — ถูกต้องแล้วส่ง OTP ทางอีเมล
 *
 * "login โดยวิธี password + otp จาก email หรือจะผ่าน ThaID ก็ได้" (Login Step ของสเปก)
 * จึงไม่ออก session ที่ขั้นนี้ ต้องผ่าน /login/verify-otp ก่อนเสมอ
 */
authRouter.post("/login", async (req, res) => {
  const schema = z.object({ email: emailSchema, password: z.string().min(1, "กรุณากรอกรหัสผ่าน") });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  const user = await prisma.userAccount.findUnique({ where: { email: parsed.data.email } });
  // ข้อความเดียวกันทุกกรณี ไม่บอกว่าอีเมลมีอยู่จริงหรือไม่
  const invalid = async () => {
    await logAudit({
      action: AuditAction.LOGIN_FAILED,
      subjectType: AuditSubject.USER_ACCOUNT,
      subjectId: user?.id ?? null,
      // ยังไม่มีใครล็อกอิน — ไม่ระบุไว้ logAudit จะลงเป็น SYSTEM ซึ่งเท่ากับบอกว่าระบบเป็นคนลอง
      actorType: "ANONYMOUS",
      result: "FAILURE",
      metadata: { failure_reason: "INVALID_CREDENTIAL", email: parsed.data.email },
    });
    res.status(401).json({ error: "invalid_credentials", message: "อีเมลหรือรหัสผ่านไม่ถูกต้อง" });
  };

  if (!user?.passwordHash || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
    await invalid();
    return;
  }
  if (user.status !== UserAccountStatus.ACTIVE) {
    // รหัสผ่านถูกแต่บัญชีเข้าไม่ได้ — แยกจาก INVALID_CREDENTIAL เพราะคนละความหมายทีเดียว:
    // ตัวนี้คือเจ้าของตัวจริง (หรือคนที่ถือรหัสของเขา) พยายามเข้าบัญชีที่ถูกระงับหรือยังไม่เปิดใช้
    await logAudit({
      action: AuditAction.LOGIN_FAILED,
      subjectType: AuditSubject.USER_ACCOUNT,
      subjectId: user.id,
      actorType: "ANONYMOUS",
      result: "FAILURE",
      metadata: { failure_reason: `ACCOUNT_${user.status}` },
    });
    res.status(403).json({
      error: "inactive",
      message:
        user.status === UserAccountStatus.PENDING
          ? "บัญชียังลงทะเบียนไม่เสร็จ กรุณาใช้ลิงก์คำเชิญที่ได้รับทางอีเมล"
          : "บัญชีนี้ถูกระงับการใช้งาน",
    });
    return;
  }

  const otpDeliveryId = await issueOtp(user.email, OtpPurpose.LOGIN, { userAccountId: user.id, resend: false });
  // otpDeliveryId: หน้าเข้าสู่ระบบถามสถานะการส่งได้ (`GET /api/auth/otp-delivery/:id`) — บอกผู้ใช้ถ้าส่งรหัสไม่สำเร็จ
  res.status(202).json({ email: user.email, nextStep: "verify_otp", otpDeliveryId });
});

/**
 * สถานะการส่งรหัส OTP — หน้าเข้าสู่ระบบถามซ้ำสั้น ๆ หลังกดเข้าสู่ระบบ เพื่อบอกผู้ใช้ถ้าส่งรหัสไม่สำเร็จ (การ์ด "Send every email through
 * the delivery worker" ข้อ 3.5) ยังไม่ล็อกอิน จึงตอบแค่สถานะ ไม่มีอีเมล ไม่มีรายละเอียด และเฉพาะแถว OTP ที่อายุไม่เกิน 15 นาที —
 * id ของแถวอื่น (คำเชิญ ลิงก์ตั้งรหัสผ่าน) ได้ 404 เหมือนไม่มีอยู่
 */
authRouter.get("/otp-delivery/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const row = id.success
    ? await prisma.notificationDelivery.findUnique({
        where: { id: id.data },
        select: { status: true, createdAt: true, notification: { select: { notificationType: true } } },
      })
    : null;
  if (!row || row.notification.notificationType !== NotificationType.LOGIN_OTP || row.createdAt < new Date(Date.now() - 15 * 60_000)) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ state: deliveryStateOf(row.status) });
});

/** ขั้นที่ 2 ของการเข้าสู่ระบบ — ตรวจ OTP แล้วออก session */
authRouter.post("/login/verify-otp", async (req, res) => {
  const schema = z.object({
    email: emailSchema,
    code: z.string().trim().length(6, "รหัสต้องมี 6 หลัก"),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }

  /**
   * ขั้น OTP ล้มเหลว — หาบัญชีจากอีเมล **เฉพาะในทางที่ล้มเหลวเท่านั้น** ทางที่สำเร็จอ่านบัญชี
   * อยู่แล้วข้างล่าง ไม่ต้องเพิ่ม query ให้ทุกการเข้าสู่ระบบ อีเมลที่พิมพ์มาเก็บไว้ด้วยเหมือน
   * INVALID_CREDENTIAL เพราะอีเมลที่ไม่มีบัญชีก็ยังต้องตอบได้ว่าถูกลองกี่ครั้ง
   *
   * query นี้มีไว้ให้ audit อย่างเดียว จึงกลืน error แบบเดียวกับ logAudit — ฐานข้อมูลสะดุด
   * ตรงนี้ได้แถวที่ไม่มี subject ไม่ใช่ 500 แทนคำตอบ "รหัสไม่ถูกต้อง" ที่ผู้ใช้ควรได้
   */
  const otpFailed = async (failureReason: string, extra: Record<string, unknown>) => {
    const account = await prisma.userAccount
      .findUnique({ where: { email: parsed.data.email }, select: { id: true } })
      .catch(() => null);
    await logAudit({
      action: AuditAction.LOGIN_FAILED,
      subjectType: AuditSubject.USER_ACCOUNT,
      subjectId: account?.id ?? null,
      actorType: "ANONYMOUS",
      result: "FAILURE",
      metadata: { failure_reason: failureReason, email: parsed.data.email, ...extra },
    });
  };

  const otp = await prisma.otpCode.findFirst({
    where: { email: parsed.data.email, purpose: OtpPurpose.LOGIN, consumedAt: null },
    orderBy: { createdAt: "desc" },
  });
  if (!otp || otp.expiresAt < new Date()) {
    // ผู้ใช้เห็นข้อความเดียวกันทั้งสองกรณี แต่ log แยก: "ไม่มีรหัสค้างอยู่เลย" (ใช้ไปแล้ว ถูกล็อกไปแล้ว
    // หรือไม่เคยผ่านขั้นรหัสผ่าน) ไม่ใช่เรื่องเดียวกับรหัสที่ออกให้จริงแล้วหมดเวลา
    await otpFailed(
      otp ? "OTP_EXPIRED" : "OTP_NOT_PENDING",
      otp ? { otp_code_id: otp.id, expires_at: otp.expiresAt } : {},
    );
    res.status(400).json({ error: "otp_expired", message: "รหัสหมดอายุแล้ว กรุณากดขอรหัสใหม่" });
    return;
  }
  /**
   * จองสิทธิ์เดา **ก่อน** เทียบรหัส ด้วย UPDATE ที่มีเงื่อนไขอยู่ใน WHERE
   *
   * เดิมอ่าน `attempts` มาเทียบก่อน แล้วค่อยบวกหลังเทียบรหัสผิด คำขอที่ยิงพร้อมกันหลายสิบตัว
   * จึงอ่านได้ค่าเดียวกัน ผ่านเงื่อนไข "ยังไม่ถึงห้าครั้ง" ทุกตัว และรหัสใบเดียวถูกเดาได้เกินห้าครั้ง
   * (bug scan 2026-11-15 ข้อ 6) แบบนี้ฐานข้อมูลเป็นคนนับ ผ่านได้ไม่เกิน `otpMaxAttempts` ตัว
   * รหัสที่ถูกก็นับเป็นหนึ่งครั้งด้วย ซึ่งไม่มีผลอะไร เพราะแถวถูกปิดทันทีหลังจากนั้น
   */
  const claimed = await prisma.otpCode.updateMany({
    where: { id: otp.id, consumedAt: null, attempts: { lt: env.auth.otpMaxAttempts } },
    data: { attempts: { increment: 1 } },
  });
  if (claimed.count === 0) {
    /**
     * จองไม่ได้มีสองเหตุ: เดาครบแล้ว หรือคำขออีกตัวเพิ่งใช้รหัสนี้ไปในเสี้ยววินาทีเดียวกัน
     *
     * ไม่ปิดแถว (`consumedAt`) ตรงนี้เหมือนเดิม: คำขอที่จองสิทธิ์ครั้งสุดท้ายได้และถือรหัสถูกอาจยัง
     * เทียบรหัสอยู่ ถ้าปิดแถวตัดหน้า เขาจะถูกปฏิเสธทั้งที่กรอกถูก แถวที่เดาครบแล้วใช้ต่อไม่ได้อยู่ดี
     * เพราะจองไม่ผ่าน และ `resend-otp` ไม่นับแถวแบบนี้เป็นรหัสที่ค้างอยู่
     */
    const row = await prisma.otpCode.findUnique({ where: { id: otp.id }, select: { consumedAt: true } });
    if (!row || row.consumedAt) {
      await otpFailed("OTP_NOT_PENDING", { otp_code_id: otp.id });
      res.status(400).json({ error: "otp_expired", message: "รหัสหมดอายุแล้ว กรุณากดขอรหัสใหม่" });
      return;
    }
    await otpFailed("OTP_LOCKED", { otp_code_id: otp.id, attempts: env.auth.otpMaxAttempts });
    res
      .status(429)
      .json({ error: "otp_locked", message: "กรอกรหัสผิดเกินจำนวนที่กำหนด กรุณาเข้าสู่ระบบด้วยรหัสผ่านอีกครั้ง" });
    return;
  }
  if (!(await bcrypt.compare(parsed.data.code, otp.codeHash))) {
    // ค่าที่อ่านมาตอนต้นอาจเก่าไปแล้วถ้ามีคำขอซ้อนกัน จึงอ่านจำนวนจริงหลังจองมาบอกผู้ใช้
    const now = await prisma.otpCode.findUnique({ where: { id: otp.id }, select: { attempts: true } });
    const left = env.auth.otpMaxAttempts - (now?.attempts ?? otp.attempts + 1);
    await otpFailed("OTP_INVALID", { otp_code_id: otp.id, attempts_left: Math.max(left, 0) });
    res.status(400).json({
      error: "otp_invalid",
      message: left > 0 ? `รหัสไม่ถูกต้อง เหลืออีก ${left} ครั้ง` : "รหัสไม่ถูกต้องครบจำนวนครั้งที่กำหนด กรุณาเข้าสู่ระบบด้วยรหัสผ่านอีกครั้ง",
    });
    return;
  }

  const user = await prisma.userAccount.findUnique({ where: { email: parsed.data.email } });
  if (!user || user.status !== UserAccountStatus.ACTIVE) {
    // รหัสถูก แต่บัญชีถูกระงับหรือหายไประหว่างสองขั้น — ช่วงนั้นยาวได้เท่าอายุ OTP
    await logAudit({
      action: AuditAction.LOGIN_FAILED,
      subjectType: AuditSubject.USER_ACCOUNT,
      subjectId: user?.id ?? null,
      actorType: "ANONYMOUS",
      result: "FAILURE",
      metadata: {
        failure_reason: "ACCOUNT_INACTIVE",
        account_status: user?.status ?? null,
        email: parsed.data.email,
        otp_code_id: otp.id,
      },
    });
    res.status(403).json({ error: "inactive", message: "บัญชีนี้เข้าสู่ระบบไม่ได้" });
    return;
  }

  // รหัสหนึ่งใบเปิด session ได้ครั้งเดียว — คำขอที่ซ้อนกันสองตัวซึ่งถือรหัสถูกทั้งคู่ ตัวที่ช้ากว่าไม่ได้ session
  const consumed = await prisma.otpCode.updateMany({
    where: { id: otp.id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  if (consumed.count === 0) {
    await otpFailed("OTP_NOT_PENDING", { otp_code_id: otp.id });
    res.status(400).json({ error: "otp_expired", message: "รหัสหมดอายุแล้ว กรุณากดขอรหัสใหม่" });
    return;
  }
  await prisma.userAccount.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date(), updatedBy: user.id },
  });
  await logAudit({
    action: AuditAction.LOGIN_SUCCEEDED,
    subjectType: AuditSubject.USER_ACCOUNT,
    subjectId: user.id,
    actorId: user.id,
    metadata: { method: "PASSWORD_OTP" },
  });

  await issueSession(req, res, user.id);
});

/**
 * ขอ OTP ใหม่ระหว่างเข้าสู่ระบบ
 *
 * ไม่รับรหัสผ่านซ้ำ แต่ต้องมี OTP ของรอบนี้ค้างอยู่ก่อน — เป็นหลักฐานว่าขั้นตอนแรก
 * ผ่านไปแล้ว มิฉะนั้น endpoint นี้จะกลายเป็นเครื่องยิงอีเมลให้ที่อยู่ใดก็ได้
 */
authRouter.post("/login/resend-otp", async (req, res) => {
  const parsed = z.object({ email: emailSchema }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation", fields: formatZodError(parsed.error) });
    return;
  }
  // รหัสที่ถูกเดาครบจำนวนแล้วไม่นับว่าค้างอยู่ — ต้องผ่านขั้นรหัสผ่านใหม่ เหมือนตอนที่การล็อกปิดแถวทิ้ง
  const pending = await prisma.otpCode.findFirst({
    where: {
      email: parsed.data.email,
      purpose: OtpPurpose.LOGIN,
      consumedAt: null,
      attempts: { lt: env.auth.otpMaxAttempts },
    },
  });
  if (!pending) {
    res.status(409).json({ error: "no_pending", message: "กรุณาเข้าสู่ระบบด้วยรหัสผ่านอีกครั้ง" });
    return;
  }
  /**
   * ขอรหัสใหม่ได้เฉพาะในช่วงของการเข้าสู่ระบบครั้งนั้น และจำนวนจำกัด (bug scan ข้อ 3)
   *
   * เดิมทางนี้ต้องการแค่อีเมลที่มีรหัสค้างอยู่ ไม่ดูอายุ ไม่จำกัดจำนวนครั้ง และรหัสใหม่ได้โควตาเดาใหม่ห้าครั้ง —
   * ใครรู้อีเมลก็ขอรหัสใหม่และเดาได้ไม่มีที่สิ้นสุด โดยไม่ต้องผ่านขั้นรหัสผ่านอีกเลย ตอนนี้:
   *   - รหัสค้างที่เก่ากว่า `OTP_RESEND_WINDOW_MS` ไม่นับ ต้องผ่านขั้นรหัสผ่านใหม่
   *   - ขอใหม่ได้ไม่เกิน `OTP_MAX_RESENDS` ครั้งในช่วงนั้น
   *   - จำนวนครั้งที่เดาผิดตามไปกับรหัสใหม่ (`carriedAttempts`) การเข้าสู่ระบบหนึ่งครั้งจึงเดาได้รวมไม่เกินเพดานเดิม
   */
  const windowStart = new Date(Date.now() - OTP_RESEND_WINDOW_MS);
  if (pending.createdAt < windowStart) {
    res.status(409).json({ error: "no_pending", message: "กรุณาเข้าสู่ระบบด้วยรหัสผ่านอีกครั้ง" });
    return;
  }
  const issuedRecently = await prisma.otpCode.count({
    where: { email: parsed.data.email, purpose: OtpPurpose.LOGIN, createdAt: { gte: windowStart } },
  });
  if (issuedRecently > OTP_MAX_RESENDS) {
    res.status(429).json({
      error: "otp_resend_limit",
      message: "ขอรหัสใหม่ครบจำนวนครั้งที่กำหนดแล้ว กรุณาเข้าสู่ระบบด้วยรหัสผ่านอีกครั้งในภายหลัง",
    });
    return;
  }
  // รหัสค้างอยู่ = ขั้นรหัสผ่านผ่านมาแล้ว บัญชีจึงมีอยู่จริง — อ่านมาเพื่อเป็น subject ของ audit
  // อย่างเดียว อ่านไม่ได้ก็ส่งรหัสใหม่ตามปกติ แถวแค่ไม่มี subject
  const account = await prisma.userAccount
    .findUnique({ where: { email: parsed.data.email }, select: { id: true } })
    .catch(() => null);
  const otpDeliveryId = await issueOtp(parsed.data.email, OtpPurpose.LOGIN, {
    userAccountId: account?.id ?? null,
    resend: true,
  }, pending.attempts);
  res.status(202).json({ ok: true, otpDeliveryId });
});

/**
 * ออกจากระบบบนอุปกรณ์นี้ — **เพิกถอนแถว session จริง ๆ** ไม่ใช่แค่ล้าง cookie
 *
 * ของเดิมล้าง cookie อย่างเดียว สำเนาที่ถูกคัดลอกออกไปก่อนหน้านั้นยังใช้ได้จนครบ 7 วัน
 * ตอนนี้ค่าใน cookie ใช้ไม่ได้อีกทันทีไม่ว่าจะอยู่ในมือใคร
 *
 * ไม่ผ่าน requireAuth: คนที่ถือ cookie ที่หมดอายุแล้วก็ควรล้าง cookie ได้ตามปกติ
 * ตอบ ok เสมอ ไม่บอกว่า cookie ที่ส่งมาใช้ได้อยู่หรือไม่
 */
authRouter.post("/logout", async (req, res) => {
  const presented = req.cookies?.[SESSION_COOKIE];
  if (presented) {
    const { session } = await resolveSession(presented);
    if (session) await revokeSession(prisma, session, SessionRevokeReason.LOGOUT);
  }
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(), maxAge: undefined });
  res.json({ ok: true });
});

/** ออกจากระบบทุกอุปกรณ์ รวมอุปกรณ์ที่กดเองด้วย — ใช้ตอนสงสัยว่า cookie หลุดออกไป */
authRouter.post("/logout-all", requireAuth, async (req, res) => {
  const count = await revokeSessionsFor(prisma, {
    userAccountId: req.session!.sub,
    reason: SessionRevokeReason.LOGOUT_ALL,
  });
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(), maxAge: undefined });
  res.json({ ok: true, revoked: count });
});

/**
 * session ที่ยังใช้ได้ของบัญชีตัวเอง — ตอบคำถาม "ตอนนี้ใครล็อกอินค้างอยู่บ้าง"
 *
 * ยังไม่มีหน้าจอ (การ์ด §8: ทำ API ก่อน) แต่ต้องมี API ให้พิสูจน์และให้สอบสวนได้
 * ไม่ส่ง `token_hash` ออกไปแม้จะเป็น hash — ไม่มีเหตุผลที่ผู้เรียกต้องรู้
 */
authRouter.get("/sessions", requireAuth, async (req, res) => {
  const sessions = await activeSessionsFor(req.session!.sub);
  res.json({
    sessions: sessions.map((s) => ({
      id: s.id,
      current: s.id === req.session!.sessionId,
      issuedAt: s.issuedAt,
      expiresAt: s.expiresAt,
      lastSeenAt: s.lastSeenAt,
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
    })),
  });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const user = await prisma.userAccount.findUnique({ where: { id: req.session!.sub } });
  if (!user) {
    res.status(401).json({ error: "unauthenticated" });
    return;
  }
  res.json({
    user: {
      ...publicUser(user, req.session!.roles, req.session!.organizationId),
      organization: await sessionOrganization(req.session!.organizationId),
      removedFromOrganization: await removedFromOrganization(
        req.session!.sub,
        req.session!.organizationId,
      ),
    },
  });
});

/**
 * หน่วยงานในรูปแบบที่หน้าเว็บใช้ — ชื่อหน่วยงานกับสถานะ ไม่ใช่แค่ id
 *
 * ทั้ง `/me` และ `issueSession` ต้องคืนก้อนนี้เหมือนกัน: หน้าแรกตัดสินจาก
 * `user.organization` ว่าจะพาดหัวด้วยชื่อหน่วยงานหรือด้วยข้อความของผู้มีอำนาจกระทำการแทน
 * ถ้าคำตอบของการล็อกอิน/เปิดใช้งานบัญชีไม่มีก้อนนี้ ผู้ใช้จะเห็นหน้าแรกของอีก role หนึ่ง
 * จนกว่าจะกดรีเฟรช
 */
async function sessionOrganization(organizationId: string | null) {
  if (!organizationId) return null;
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, nameTh: true, status: true, accessStatus: true },
  });
  if (!organization) return null;
  const locked = organization.accessStatus === OrganizationAccessStatus.LEGAL_DOCS_UPDATE_REQUIRED;
  return {
    id: organization.id,
    name: organization.nameTh,
    status: organization.status,
    /** LEGAL_DOCS_UPDATE_REQUIRED = ต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ก่อน (lib/legal-reacceptance.ts) — หน้าจอใช้วาดกล่องแจ้ง */
    accessStatus: organization.accessStatus,
    /**
     * ล็อกค้างอยู่ที่ด่านไหน — มีเฉพาะตอนล็อก กล่องแจ้งใช้เลือกข้อความตามบทบาทของผู้อ่าน (card "แก้คำเตือนเรื่องมีเอกสารกฎหมายเวอร์ชั่นใหม่")
     * ORGANIZATION = ยังมีเอกสารรอผู้มีอำนาจของหน่วยงานรับทราบ · BDI = รับทราบครบแล้ว รอ BDI อนุมัติ
     * นับเฉพาะงานที่ BDI เปิดตอนเผยแพร่ (`requestedByUserId: null`) — เงื่อนไขเดียวกับที่ปลดล็อกใน lib/legal-reacceptance.ts
     * งานขอเข้าร่วมเอกสาร optional ที่ผู้มีอำนาจเปิดเองไม่ได้ล็อกหน่วยงาน จึงไม่นับ
     */
    ...(locked && {
      legalLockStage:
        (await prisma.organizationLegalApproval.count({
          where: {
            organizationId: organization.id,
            status: OrganizationLegalApprovalStatus.PENDING_ORG_APPROVAL,
            requestedByUserId: null,
          },
        })) > 0
          ? ("ORGANIZATION" as const)
          : ("BDI" as const),
    }),
  };
}

/**
 * ผู้ใช้ที่ "หายไปจากหน่วยงาน" เพราะมีคนมารับหน้าที่แทน — ไม่ใช่ผู้ใช้ที่ยังไม่เคยมีหน่วยงาน
 *
 * `assignRole()` บังคับกติกา "หนึ่งหน่วยงานมี ORGANIZATION_USER / ORGANIZATION_APPROVER
 * ที่ ACTIVE ได้อย่างละคน" ด้วยการ **เพิกถอนคนเดิม** ไม่ใช่ปฏิเสธคนใหม่ คนเดิมจึงเสีย
 * หน่วยงานไปกลางคันโดยไม่มีใครบอก แล้วหน้าแรกก็อ่านว่า `organizationId` เป็น null เท่ากับ
 * "ยังไม่มีหน่วยงาน" และเชิญให้ไปสร้างใบใหม่ — ซึ่งสร้างหน่วยงานซ้ำขึ้นมาจริง ๆ
 * (เจอบน main เมื่อ 2026-08-24: บัญชีที่ถูกแทนที่ไปเปิด "หน่วยงานใหม่" ทับของเดิมที่
 * อนุมัติไปแล้ว ทั้งที่ noti "หน่วยงานได้รับอนุมัติแล้ว" ยังค้างอยู่ในกระดิ่ง)
 *
 * ตอบกลับไปให้หน้าเว็บแยกสองกรณีนี้ออกจากกันได้ ยังไม่มีการแจ้งเตือนทางอีเมลตอนถูกถอด
 * และ `revokeRoleAssignments()` ก็ยังไม่เขียน audit_event — ทั้งสองอย่างยังค้างอยู่
 */
async function removedFromOrganization(userAccountId: string, organizationId: string | null) {
  // ยังสังกัดหน่วยงานอยู่ (หรือย้ายไปที่ใหม่แล้ว) ก็ไม่มีอะไรต้องอธิบาย
  if (organizationId) return null;

  const removal = await prisma.userRoleAssignment.findFirst({
    where: {
      userAccountId,
      status: RoleAssignmentStatus.REVOKED,
      revocationReason: ROLE_REPLACED_REASON,
      organizationId: { not: null },
      role: { code: { in: [...ORGANIZATION_SCOPED_ROLES] } },
    },
    orderBy: { revokedAt: "desc" },
    select: {
      revokedAt: true,
      organizationId: true,
      organization: { select: { nameTh: true } },
      role: { select: { code: true } },
    },
  });
  if (!removal) return null;

  /**
   * ไม่บอกว่าใครมารับหน้าที่แทนอีกแล้ว (`replacedBy` เดิม) — BDI ให้หน้าจอบอกแค่ว่าถูกถอดออก
   * (2026-09-30) ชื่อของคนใหม่ไม่ใช่เรื่องที่คนที่ถูกถอดออกต้องรู้
   */
  return {
    organizationName: removal.organization?.nameTh ?? null,
    role: removal.role.code,
    roleLabel: ROLE_LABELS[removal.role.code as RoleCode] ?? removal.role.code,
    removedAt: removal.revokedAt,
  };
}

/**
 * ออก session ใหม่หนึ่งใบแล้วส่ง id ดิบกลับไปเป็น cookie
 *
 * cookie ไม่มีข้อมูลอยู่ในตัวแล้ว — role กับหน่วยงานที่ตอบกลับไปในนี้มีไว้ให้หน้าเว็บ
 * วาดเมนูรอบแรกเท่านั้น requireAuth อ่านใหม่จากฐานข้อมูลทุก request อยู่ดี
 *
 * **หมุนใบเสมอ**: ถ้าผู้เรียกถือ session ใบเก่ามาอยู่แล้ว ใบนั้นถูกเพิกถอนทิ้ง
 * (`ROTATED`) การเข้าสู่ระบบและการเปิดใช้งานบัญชีคือจุดที่สิทธิ์เปลี่ยนระดับ ปล่อยให้
 * ค่าเดิมใช้ต่อได้คือ session fixation — คนที่ยัด cookie ให้เหยื่อก่อนล็อกอินจะได้
 * session ที่ล็อกอินแล้วไปใช้ฟรี ๆ
 */
async function issueSession(
  req: import("express").Request,
  res: import("express").Response,
  userAccountId: string,
  extra?: object,
) {
  const user = await prisma.userAccount.findUniqueOrThrow({ where: { id: userAccountId } });
  const roles = await activeRoleCodes(prisma, userAccountId);
  /**
   * เรียงให้ role ระดับหน่วยงานมาก่อน ให้ตรงกับที่ requireAuth เลือก — ไม่งั้นคนที่ถือ
   * ทั้ง role ของหน่วยงานและของ BDI จะได้หน่วยงานคนละแห่งใน cookie กับในคำขอถัดไป
   */
  const assignments = await prisma.userRoleAssignment.findMany({
    where: {
      userAccountId,
      organizationId: { not: null },
      status: "ACTIVE",
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: new Date() } }],
    },
    select: { organizationId: true, role: { select: { code: true } } },
  });
  const organizationId =
    assignments.find((a) => ORGANIZATION_SCOPED_ROLES.includes(a.role.code as RoleCode))
      ?.organizationId ??
    assignments[0]?.organizationId ??
    null;

  const presented = req.cookies?.[SESSION_COOKIE];
  if (presented) {
    const { session } = await resolveSession(presented);
    if (session) await revokeSession(prisma, session, SessionRevokeReason.ROTATED);
  }

  const { sessionId } = await createSession(prisma, userAccountId);
  res.cookie(SESSION_COOKIE, sessionId, cookieOptions());
  res.json({
    user: {
      ...publicUser(user, roles, organizationId),
      organization: await sessionOrganization(organizationId),
      removedFromOrganization: await removedFromOrganization(userAccountId, organizationId),
    },
    ...extra,
  });
}

function publicUser(
  user: {
    id: string;
    email: string;
    prefixTh: string | null;
    firstnameTh: string | null;
    lastnameTh: string | null;
    phoneNumber: string | null;
    phoneNumberExtension: string | null;
    displayName: string;
  },
  roles: RoleCode[],
  organizationId: string | null,
) {
  return {
    id: user.id,
    email: user.email,
    prefix: user.prefixTh,
    firstName: user.firstnameTh,
    lastName: user.lastnameTh,
    phone: user.phoneNumber,
    phoneExtension: user.phoneNumberExtension,
    displayName: user.displayName,
    roles,
    organizationId,
  };
}
