import type { OrgEvent, TimelineCreator } from "@/components/organization/Timeline";
import type { ActivationKeyStatus } from "./admin";
import type { DeliveryView } from "./deliveries";
import {
  containsThai,
  isValidEmail,
  isValidPhoneExtension,
  isValidThaiNationalId,
  isValidThaiPhone,
  PHONE_EXTENSION_MESSAGE,
  PHONE_MESSAGE,
} from "./organization-form";
import { REQUEST_STATUS_META, TASK_TYPE_META, type OrganizationStatus } from "./status";
import type { JourneyProgress } from "./types";

/** คำขอเปลี่ยนแปลงผู้แทนหน่วยงาน — รูปข้อมูลของ `routes/representative-changes.ts` */
export type ChangeStatus =
  | "DRAFT"
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "RETURNED"
  | "CONFIRMED"
  | "PROCESSING"
  | "COMPLETED"
  | "PROCESSING_FAILED"
  | "REJECTED"
  | "CANCELLED";

/** คำและสีชุดเดียวกับคำขออื่น — สถานะที่คำขออื่นไม่มีเท่านั้นที่ตั้งเอง */
export const CHANGE_STATUS_META: Record<ChangeStatus, { label: string; className: string }> = {
  DRAFT: REQUEST_STATUS_META.DRAFT,
  SUBMITTED: TASK_TYPE_META.BDI_OFFICER_REVIEW,
  UNDER_REVIEW: TASK_TYPE_META.BDI_OFFICER_REVIEW,
  RETURNED: REQUEST_STATUS_META.RETURNED,
  CONFIRMED: { label: "กำลังดำเนินการ", className: "bg-navy-100 text-navy-600" },
  PROCESSING: { label: "กำลังดำเนินการ", className: "bg-navy-100 text-navy-600" },
  COMPLETED: { label: "ดำเนินการเสร็จสิ้น", className: "bg-success-bg text-success" },
  PROCESSING_FAILED: { label: "ดำเนินการไม่สำเร็จ", className: "bg-danger-bg text-danger" },
  REJECTED: REQUEST_STATUS_META.REJECTED,
  CANCELLED: REQUEST_STATUS_META.CANCELLED,
};

/** ข้อความหลังผ่านการตรวจสอบ — พูดถึงเฉพาะสิ่งที่คำขอใบนี้ทำจริง */
export function confirmMessage(removals: number, additions: number, failedEmails: string[]): string {
  const removed = "ได้ทำการ Deactivate ผู้แทนเดิม";
  const sent = "นำส่ง activation key ไปยังผู้แทนใหม่";
  if (failedEmails.length > 0) {
    const failed = `ส่ง activation key ไปยัง ${failedEmails.join(", ")} ไม่สำเร็จ กรุณากดลองใหม่`;
    return removals > 0 ? `${removed}แล้ว แต่${failed}` : failed;
  }
  if (removals > 0 && additions > 0) return `${removed} และ${sent} เรียบร้อยแล้ว`;
  return removals > 0 ? `${removed} เรียบร้อยแล้ว` : `ได้${sent} เรียบร้อยแล้ว`;
}

export interface Representative {
  kind: "HOLDER" | "INVITED";
  accountStatus: string;
  userRoleAssignmentId: string | null;
  activationKeyId: string | null;
  userAccountId: string;
  prefixTh: string | null;
  firstnameTh: string | null;
  lastnameTh: string | null;
  name: string;
  positionTh: string | null;
  departmentTh: string | null;
  email: string | null;
  phoneNumber: string | null;
  phoneNumberExtension: string | null;
  roleCode: string;
  roleLabel: string;
  openRequests: string[];
  organization?: { id: string; nameTh: string };
}

/** คำเชิญหนึ่งใบของผู้แทน — `GET /representatives/:userAccountId/invitations` (การ์ด feedback_261126_01) */
export interface RepresentativeInvitation {
  id: string;
  status: ActivationKeyStatus;
  issuedAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  remindedAt: string | null;
  roleCode: string;
  roleLabel: string;
  emailDelivery: DeliveryView | null;
}

export interface SeatSummary {
  roleCode: string;
  roleLabel: string;
  current: number;
  max: number;
  over: boolean;
}

export interface ChangeRow {
  id: string;
  requestNumber: string;
  status: ChangeStatus;
  submittedAt: string | null;
  updatedAt: string;
  organization: { id: string; nameTh: string; status: OrganizationStatus };
  removalCount: number;
  additionCount: number;
  documentName: string | null;
}

export interface HeadcountRow {
  roleCode: string;
  roleLabel: string;
  current: number;
  removed: number;
  added: number;
  after: number;
  min: number;
  max: number;
  changed: boolean;
  problem: string | null;
  remedy: string | null;
  /** คำเตือนที่ไม่ขวางการยืนยัน — API เป็นคนตัดสิน หน้าจอแค่แสดง */
  notice?: string | null;
}

export interface RemovalItem {
  id: string;
  status: string;
  userRoleAssignmentId: string | null;
  activationKeyId: string | null;
  pendingInvitee: boolean;
  name: string;
  positionTh: string | null;
  departmentTh: string | null;
  roleCode: string | null;
  roleLabel: string | null;
}

export interface AdditionForm {
  id?: string;
  roleCode: string;
  prefixTh: string;
  firstnameTh: string;
  lastnameTh: string;
  cid: string;
  email: string;
  phoneNumber: string;
  phoneNumberExtension: string;
  positionTh: string;
  departmentTh: string;
}

export interface AdditionItem extends Omit<AdditionForm, "id"> {
  id: string;
  status: string;
  roleLabel: string;
}

export interface ChangeDetail {
  id: string;
  requestNumber: string;
  status: ChangeStatus;
  organization: { id: string; nameTh: string; status: OrganizationStatus };
  submittedAt: string | null;
  confirmedAt: string | null;
  rejectedAt: string | null;
  cancelledAt: string | null;
  updatedAt: string;
  cancellationReason: string | null;
  removals: RemovalItem[];
  additions: AdditionItem[];
  attachment: { id: string; filename: string; sizeBytes: number } | null;
  timeline: OrgEvent[];
  progress: JourneyProgress;
  createdBy: TimelineCreator | null;
  createdAt: string;
  /**
   * ตารางจำนวน — ทั้งหน่วยงานและ BDI เห็น ใบที่ยังเปิดคำนวณจากข้อมูลตอนนี้ ใบที่ปิดแล้วเป็นตารางที่บันทึกไว้ตอนปิด
   * null = ใบที่ปิดก่อนระบบเริ่มบันทึกตาราง
   */
  headcount: HeadcountRow[] | null;
  /** `headcount` เป็นตารางที่บันทึกไว้ตอนคำขอปิด ไม่ใช่ตัวเลขตอนนี้ */
  headcountFrozen: boolean;
  review: {
    accountChecks: { additionId: string; name: string; state: string; ok: boolean; message: string }[];
    overlaps: { name: string; requestNumber: string }[];
    blockers: string[];
    returnReasons: string[];
  } | null;
  canEdit: boolean;
  canReview: boolean;
  canRetry: boolean;
}

export const ROLE_OPTIONS = [
  { value: "ORGANIZATION_APPROVER", label: "ผู้มีอำนาจของหน่วยงาน" },
  { value: "ORGANIZATION_USER", label: "ผู้ประสานงานของหน่วยงาน" },
];

export const emptyAddition = (): AdditionForm => ({
  roleCode: "",
  prefixTh: "",
  firstnameTh: "",
  lastnameTh: "",
  cid: "",
  email: "",
  phoneNumber: "",
  phoneNumberExtension: "",
  positionTh: "",
  departmentTh: "",
});

/** สำเนาของ `additionSubmitSchema` — ฟอร์มบอกได้ก่อนกดส่ง backend ตัดสินจริง */
export function validateAddition(a: AdditionForm): Partial<Record<keyof AdditionForm, string>> {
  const errors: Partial<Record<keyof AdditionForm, string>> = {};
  if (!a.roleCode) errors.roleCode = "กรุณาเลือกบทบาท";
  if (!a.prefixTh) errors.prefixTh = "กรุณาเลือกคำนำหน้า";
  if (!a.firstnameTh.trim()) errors.firstnameTh = "กรุณากรอกชื่อ";
  if (!a.lastnameTh.trim()) errors.lastnameTh = "กรุณากรอกนามสกุล";
  if (!isValidThaiNationalId(a.cid.trim())) errors.cid = "เลขบัตรประชาชนไม่ถูกต้อง";
  // ตำแหน่งกับฝ่าย/กอง/สำนักต้องมีภาษาไทย — positionSchema / departmentSchema ฝั่ง API
  if (!a.positionTh.trim()) errors.positionTh = "กรุณากรอกตำแหน่ง";
  else if (!containsThai(a.positionTh))
    errors.positionTh =
      "ตำแหน่งต้องเป็นชื่อเต็มภาษาไทย (มีภาษาอังกฤษปนได้ เช่น ผู้อำนวยการศูนย์เทคโนโลยีสารสนเทศและการสื่อสาร (ICT))";
  if (!a.departmentTh.trim()) errors.departmentTh = "กรุณากรอกฝ่าย/กอง/สำนัก";
  else if (!containsThai(a.departmentTh))
    errors.departmentTh =
      "ฝ่าย/กอง/สำนักต้องเป็นชื่อเต็มภาษาไทย (มีภาษาอังกฤษปนได้ เช่น ศูนย์เทคโนโลยีสารสนเทศและการสื่อสาร (ICT))";
  if (!a.email.trim()) errors.email = "กรุณากรอกอีเมล";
  else if (!isValidEmail(a.email)) errors.email = "รูปแบบอีเมลไม่ถูกต้อง";
  // phoneSchema ฝั่ง API ตรวจรูปแบบเบอร์ไทยจริง ไม่ใช่แค่นับหลัก — ถ้าตรงนี้หลวมกว่า ฟอร์มจะผ่านแล้วไปล้มตอนนำส่ง
  if (!a.phoneNumber.trim()) errors.phoneNumber = "กรุณากรอกเบอร์โทรศัพท์";
  else if (!isValidThaiPhone(a.phoneNumber)) errors.phoneNumber = PHONE_MESSAGE;
  if (a.phoneNumberExtension.trim() && !isValidPhoneExtension(a.phoneNumberExtension.trim()))
    errors.phoneNumberExtension = PHONE_EXTENSION_MESSAGE;
  return errors;
}

const SECTION_REMOVALS = 'ส่วนที่ 1 "ยกเลิกรายชื่อผู้แทนเดิม"';
const SECTION_ADDITIONS = 'ส่วนที่ 2 "เพิ่มรายชื่อผู้แทนใหม่"';

/** สำเนาของ `overLimitRemedy()` ใน backend/src/lib/representative-change.ts — ข้อความต้องตรงกัน */
function overLimitRemedy(used: number, removed: number, added: number, after: number, limit: number) {
  const excess = used > limit ? after - used + 1 : after - limit;
  const more = removed > 0 ? "เพิ่มอีก" : "";
  const removeMore = `เลือกคนเดิม${more} ${excess} คนใน${SECTION_REMOVALS} เพื่อยกเลิกพร้อมกันในคำขอนี้`;
  const addFewer = `ลดคนที่ขอเพิ่มลง ${excess} คนใน${SECTION_ADDITIONS}`;
  const canRemove = used - removed >= excess;
  const canAddFewer = added >= excess;
  if (canRemove && canAddFewer) {
    return `ถ้าต้องการเปลี่ยนตัว ต้อง${removeMore} ถ้าไม่ได้ต้องการเปลี่ยนตัว ต้อง${addFewer}`;
  }
  if (canRemove) return `ต้อง${removeMore}`;
  if (canAddFewer) return `ต้อง${addFewer}`;
  return `ต้องยกเลิกคนเดิมใน${SECTION_REMOVALS} และลดคนที่ขอเพิ่มใน${SECTION_ADDITIONS} รวมกันอีก ${excess} คน`;
}

/**
 * ตารางจำนวนระหว่างกรอกคำขอ — สำเนาของ `computeHeadcount()` ใน backend/src/lib/representative-change.ts
 *
 * ฟอร์มต้องขยับตัวเลขทันทีที่เลือกคนหรือเปลี่ยนบทบาท จึงถาม API ทุกครั้งไม่ได้ ตัวเลขที่นับจริงยังเป็นของ server
 * (หน้าตรวจสอบก่อนนำส่ง หน้ารายละเอียด และตอนเจ้าหน้าที่ยืนยัน) สำเนาที่ไม่ตรงจึงเป็นแค่ข้อบกพร่องของหน้าจอ
 * แก้กติกาฝั่งใดต้องแก้อีกฝั่งด้วย
 *
 * `summary` คือ "ปัจจุบัน/สูงสุด" จากหัวรายชื่อผู้แทน (`roleSeatUsage()` ตัวเดียวกับ server) และ `roster` คือรายชื่อ
 * ชุดเดียวกัน คนที่เลือกยกเลิกแต่ไม่อยู่ในรายชื่อแล้ว (ถูกยุติหรือคำเชิญหมดอายุไปก่อน) ไม่นับ ตรงกับ `removalStillValid()`
 */
export function previewHeadcount(
  summary: SeatSummary[],
  roster: Representative[],
  removalKeys: string[],
  additions: { roleCode: string }[],
): HeadcountRow[] {
  const keyOf = (p: Representative) => p.userRoleAssignmentId ?? p.activationKeyId ?? "";
  const leaving = new Set(removalKeys);
  return summary.map((seat) => {
    const inRole = roster.filter((p) => p.roleCode === seat.roleCode);
    const removed = inRole.filter((p) => leaving.has(keyOf(p))).length;
    const added = additions.filter((a) => a.roleCode === seat.roleCode).length;
    const used = seat.current;
    const limit = seat.max;
    const after = used - removed + added;
    const changed = removed > 0 || added > 0;
    const label = seat.roleLabel;

    let problem: string | null = null;
    let remedy: string | null = null;
    if (changed) {
      if (after < 1) {
        problem = `หลังดำเนินการจะไม่เหลือ${label} ต้องมีอย่างน้อย 1 คน`;
        remedy = `ต้องเพิ่ม${label}คนใหม่ใน${SECTION_ADDITIONS}ของคำขอนี้ หรือกด "เอาออก" อย่างน้อย 1 คนใน${SECTION_REMOVALS}`;
      } else if (after > limit && !(used > limit && after < used)) {
        problem = `หลังดำเนินการจะมี${label} ${after} คน เกินที่กำหนด ${limit} คน`;
        remedy = overLimitRemedy(used, removed, added, after, limit);
      }
    }
    let notice: string | null = null;
    if (changed && !problem) {
      const active = inRole.filter((p) => p.kind === "HOLDER" && p.accountStatus === "ACTIVE");
      if (active.length > 0 && active.every((p) => leaving.has(keyOf(p)))) {
        notice =
          added > 0
            ? `หลังดำเนินการ หน่วยงานจะไม่มี${label}ที่ใช้งานระบบได้ จนกว่าผู้ที่ได้รับเชิญจะเปิดใช้งานบัญชี ` +
              `— คนเดิมถูกยุติการใช้งานทันทีที่คำขอได้รับการยืนยัน`
            : `หลังดำเนินการ หน่วยงานจะไม่มี${label}ที่ใช้งานระบบได้ — คำขอนี้ไม่ได้เพิ่มคนใหม่ ` +
              `และผู้ที่เหลืออยู่ในบทบาทนี้ยังใช้งานไม่ได้ (ถูกระงับ หรือยังไม่เปิดใช้งานบัญชี)`;
      }
    }
    return { roleCode: seat.roleCode, roleLabel: label, current: used, removed, added, after, min: 1, max: limit, changed, problem, remedy, notice };
  });
}
