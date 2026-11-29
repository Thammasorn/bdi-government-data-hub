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
  updatedAt: string;
  cancellationReason: string | null;
  removals: RemovalItem[];
  additions: AdditionItem[];
  attachment: { id: string; filename: string; sizeBytes: number } | null;
  timeline: OrgEvent[];
  progress: JourneyProgress;
  createdBy: TimelineCreator | null;
  createdAt: string;
  /** null = ฝั่งหน่วยงาน ซึ่งไม่เห็นจำนวนหลังดำเนินการ */
  headcount: HeadcountRow[] | null;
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
