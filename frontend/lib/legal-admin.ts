/**
 * ชนิดข้อมูลและป้ายของหมวด "ตั้งค่าเอกสาร" ใน /console — สิ่งที่ `/api/admin/legal-documents` ตอบกลับมา
 * ชื่อช่องตรงกับ `documentShape()` ใน backend/src/routes/admin-legal-documents.ts
 */
export type LegalScope = "ORGANIZATION_REGISTRATION" | "DATASET_REGISTRATION";

export type LegalVersionStatus = "DRAFT" | "PUBLISHED" | "SUPERSEDED" | "RETIRED";

export interface LegalVersionSummary {
  id: string;
  versionNumber: number;
  /** เลขที่ผู้ใช้เห็น — BDI กรอกเองตอนอัปโหลด (ข้อความอิสระ) */
  displayVersionNumber: string;
  /** จำนวนคำขอที่ผูกเวอร์ชันนี้ไว้ */
  usageCount: number;
  status: LegalVersionStatus;
  publishedAt: string | null;
  publishedBy: string | null;
}

export interface LegalDocument {
  code: string;
  name: string;
  shortname: string | null;
  legalNotice: string | null;
  isRequired: boolean;
  scope: LegalScope;
  displayOrder: number;
  status: "DRAFT" | "ACTIVE" | "RETIRED";
  /** เปิดใช้อยู่ = ผู้ใช้ที่นำส่งคำขอจากนี้ไปเห็นเอกสารนี้ */
  isActive: boolean;
  hasPublishedVersion: boolean;
  activeVersion: LegalVersionSummary | null;
  draftVersionCount: number;
  versionCount: number;
  /** คำขอที่ผูกเอกสารนี้ไว้ ทุกเวอร์ชันรวมกัน (นับคำขอไม่ซ้ำ) */
  usageCount: number;
  /** หลักฐานการยอมรับ ทุกเวอร์ชันรวมกัน */
  acceptanceCount: number;
  /** PDF ที่ระบบสร้างไว้ในคำขอจากเอกสารนี้ — ถ้าลบได้ คือไฟล์ของคำขอฉบับร่าง ถูกลบไปด้วย */
  requestFileCount: number;
  /** A0–A4 ที่ seed:masters สร้าง — ลบไม่ได้ */
  isSeeded: boolean;
}

export interface LegalVersionRow {
  id: string;
  versionNumber: number;
  displayVersionNumber: string;
  /** BDI ติ๊กให้หน่วยงานลงนามซ้ำตอนเผยแพร่ (A0–A3 เท่านั้น) */
  requiresReacceptance: boolean;
  status: LegalVersionStatus;
  /** true = ฉบับที่ใช้อยู่ตอนนี้ */
  isActive: boolean;
  usageCount: number;
  /** ลบถาวรได้ — ไม่ใช่ฉบับที่ใช้อยู่ ไม่มีคำขอผูก และไม่มีหลักฐานการยอมรับ */
  canDelete: boolean;
  filename: string;
  createdAt: string;
  createdBy: string | null;
  publishedAt: string | null;
  publishedBy: string | null;
  supersededAt: string | null;
}

/** หัวข้อของแต่ละ scope — ตรงกับ `SCOPE_LABELS` ฝั่ง backend */
export const SCOPE_ORDER: LegalScope[] = ["ORGANIZATION_REGISTRATION", "DATASET_REGISTRATION"];

export const SCOPE_TITLES: Record<LegalScope, string> = {
  ORGANIZATION_REGISTRATION: "เอกสารของคำขอลงทะเบียนหน่วยงาน",
  DATASET_REGISTRATION: "เอกสารของคำขอส่งชุดข้อมูล",
};

export const VERSION_META: Record<LegalVersionStatus, { label: string; className: string }> = {
  PUBLISHED: { label: "ใช้งานอยู่", className: "bg-success-bg text-success" },
  SUPERSEDED: { label: "ฉบับก่อน", className: "bg-navy-50 text-ink-muted" },
  DRAFT: { label: "ฉบับร่าง", className: "bg-warning-bg text-warning" },
  RETIRED: { label: "เก็บถาวร", className: "bg-navy-50 text-ink-muted" },
};

export const ACTIVE_META = { label: "ใช้งาน", className: "bg-success-bg text-success" };
export const INACTIVE_META = { label: "ปิดใช้", className: "bg-navy-50 text-ink-muted" };

/** ผลของการเริ่มงานลงนามเอกสารเวอร์ชันใหม่ (`startReacceptance()` ฝั่ง backend) */
export interface ReacceptanceSummary {
  organizations: number;
  skipped?: number;
  failed?: number;
  registrationsRefreshed: number;
  registrationsReopened: number;
  registrationsFailed?: number;
}
