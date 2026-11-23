/**
 * ข้อมูลคำขอลงทะเบียนหน่วยงาน -> ค่าของ placeholder ในเอกสารกฎหมาย
 *
 * เอกสารเป็นภาษาราชการ ปีจึงเป็น พ.ศ. แต่ **ตัวเลขเป็นเลขอารบิกทั้งฉบับ** — เดิมทุกค่า
 * ถูกแปลงเป็นเลขไทยตอน render ตาม page number ที่ template A0 ตั้งไว้ BDI ขอให้เลิกใช้
 * เมื่อ 2026-09-04 (Feedback 20260904 #2) เพราะเลขบัตรประชาชนกับเบอร์โทรที่เป็นเลขไทย
 * อ่านยากและคัดลอกไปใช้ต่อไม่ได้ ตัวเลขจึงไม่ผ่านตัวแปลงใด ๆ อีก
 *
 * ค่าที่ยังไม่เกิดขึ้น (ลายมือชื่อที่ยังไม่มีใครลงนาม) ถูกส่งเป็นค่าว่างโดยตั้งใจ
 * ไม่ใช่ขีดเส้นหรือ "-" — ช่องลายมือชื่อที่ว่างคือสิ่งที่บอกว่ายังไม่มีการลงนาม
 */
import { SYSTEM_NAME, type TemplateValues } from "./document-render.js";
import { fullNameTh } from "./person-name.js";

const thaiMonth = (month: number) => THAI_MONTHS[month - 1] ?? "";

const THAI_MONTHS = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
];

/** วัน เดือน ปี พ.ศ. แยกช่อง เพราะ template มีสามช่องแยกกัน */
function bangkokParts(date: Date) {
  // เขียนเวลาเป็นเขตเวลาไทยเสมอ ไม่ใช่ UTC — เอกสารลงวันที่ผิดวันได้ถ้าลงนามดึก ๆ
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { day: get("day"), month: get("month"), year: get("year") };
}

/** เช่น "19 สิงหาคม 2569 15:27" — วันที่พร้อมเวลาไทย สำหรับบรรทัดที่พิมพ์จากระบบ */
export function thaiLongDateTime(date: Date): string {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  return `${thaiLongDate(date)} ${time}`;
}

/** เช่น "19 สิงหาคม 2569" — รูปแบบวันที่ในเอกสารราชการ */
export function thaiLongDate(date: Date): string {
  const { day, month, year } = bangkokParts(date);
  return `${day} ${thaiMonth(month)} ${year + 543}`;
}

/**
 * ข้อมูลที่เอกสารต้องใช้ — structural type ไม่ผูกกับ Prisma model
 *
 * กว้างกว่าที่ A0 ใช้โดยตั้งใจ เพราะเอกสารฉบับต่อไปหยิบข้อมูลชุดอื่นไปใช้ได้ทันที
 * ทุกช่องมาจาก toApiShape() ของคำขอ ยกเว้นลายมือชื่อกับข้อมูลสำนักงานที่ระบุไว้ข้างล่าง
 */
export interface AgreementInput {
  requestNumber: string | null;

  organizationCode: string | null;
  name: string | null;
  nameEn: string | null;
  organizationType: string | null;
  addressLine: string | null;
  road: string | null;
  province: string | null;
  district: string | null;
  subdistrict: string | null;
  postalCode: string | null;
  phone: string | null;
  phoneExtension: string | null;
  email: string | null;
  websiteUrl: string | null;

  signatoryPrefix: string | null;
  signatoryFirstName: string | null;
  signatoryLastName: string | null;
  signatoryPosition: string | null;
  signatoryDepartment: string | null;
  signatoryEmail: string | null;
  signatoryPhone: string | null;
  signatoryPhoneExtension: string | null;
  signatoryNationalId: string | null;

  contactPrefix: string | null;
  contactFirstName: string | null;
  contactLastName: string | null;
  contactPosition: string | null;
  contactDepartment: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  contactPhoneExtension: string | null;
  contactNationalId: string | null;

  /** วันที่ที่ถือเป็นวันทำข้อตกลง — วันที่นำส่งคำขอ ถ้ายังไม่นำส่งใช้วันนี้ */
  agreementDate: Date;
  submittedAt: Date | null;
  approvedAt: Date | null;

  /** ลงนามฝ่ายหน่วยงาน — มาจาก signature_confirmation ที่บันทึกไว้ ไม่ใช่คำนวณสด */
  approverSignedName: string | null;
  approverSignedAt: Date | null;

  /** ลงนามฝ่ายสำนักงาน (BDI) พร้อมตราเห็นชอบ */
  bdiSignedName: string | null;
  bdiSignedFirstName: string | null;
  bdiSignedLastName: string | null;
  bdiSignedAt: Date | null;

  /** ข้อมูลสำนักงานจากตาราง organization ของ BDI — ว่างได้ถ้ายังไม่ได้บันทึก */
  officeName: string | null;
  officeEmail: string | null;
  officePhone: string | null;
  officePhoneExtension: string | null;

  /** คนที่กดสร้างเอกสารครั้งนี้ */
  printedByName: string | null;
  printedAt: Date;

  /**
   * เวอร์ชันของ **เอกสารฉบับที่กำลัง render** ไม่ใช่ของคำขอ
   *
   * คำขอหนึ่งใบมีเอกสารหลายฉบับที่เผยแพร่คนละรอบกัน ค่าคู่นี้จึงต่างกันได้ในคำขอเดียวกัน
   * และเป็นเหตุผลที่มันมาเป็น argument ต่อการ render ไม่ได้อยู่ในข้อมูลของคำขอ
   */
  documentVersionNumber: string | null;
  documentEffectiveAt: Date | null;
}

/**
 * ข้อมูลสำนักงานที่ไม่มีช่องเก็บในฐานข้อมูล
 *
 * ที่อยู่และชื่อผู้อำนวยการถูกคัดมาจากตัวเนื้อความของ A0 เอง ซึ่งเป็นแหล่งที่เชื่อถือได้ที่สุด
 * ที่มีอยู่ **ต้องแก้ที่นี่เมื่อย้ายที่ทำการหรือเปลี่ยนผู้อำนวยการ** — ตาราง organization
 * ของ BDI ไม่มีคอลัมน์สำหรับชื่อผู้อำนวยการ และแถวนั้นยังไม่ได้กรอกที่อยู่ไว้
 * (ถ้าวันหนึ่งกรอกแล้ว ค่าจากฐานข้อมูลจะถูกใช้ก่อนค่าตั้งต้นนี้)
 */
export const OFFICE_DEFAULTS = {
  name: "สถาบันข้อมูลขนาดใหญ่ (องค์การมหาชน)",
  address:
    "234/432 ซอยลาดพร้าว 12 ถนนลาดพร้าว แขวงจอมพล เขตจตุจักร กรุงเทพมหานคร 10900",
  directorName: "ศาสตราจารย์ธีรณี อจลากุล",
  directorPosition: "ผู้อำนวยการสถาบันข้อมูลขนาดใหญ่",
} as const;

/** ข้อความในตราเห็นชอบของสำนักงาน — เก็บเป็นค่าคงที่เพราะต้องตรงกันทุกฉบับ */
export const ENDORSEMENT_TEXT = "เห็นชอบ";

export function agreementValues(input: AgreementInput): TemplateValues {
  const { day, month, year } = bangkokParts(input.agreementDate);
  const date = (d: Date | null) => (d ? thaiLongDate(d) : "");

  return {
    // ── วันที่ทำข้อตกลง ──
    "agreement.day": String(day),
    "agreement.month": thaiMonth(month),
    "agreement.year": String(year + 543),
    "agreement.date": thaiLongDate(input.agreementDate),

    // ── คำขอ ──
    requestNumber: input.requestNumber ?? "",
    "request.submittedDate": date(input.submittedAt),
    "request.approvedDate": date(input.approvedAt),

    // ── หน่วยงาน ──
    "org.name": input.name ?? "",
    "org.nameEn": input.nameEn ?? "",
    "org.code": input.organizationCode ?? "",
    "org.type": input.organizationType ?? "",
    "org.addressNo": input.addressLine ?? "",
    "org.road": input.road ?? "",
    "org.subdistrict": input.subdistrict ?? "",
    "org.district": input.district ?? "",
    "org.province": input.province ?? "",
    "org.postalCode": input.postalCode ?? "",
    "org.address": organizationAddress(input),
    "org.phone": input.phone ?? "",
    "org.phoneExtension": input.phoneExtension ?? "",
    "org.email": input.email ?? "",
    "org.website": input.websiteUrl ?? "",

    // ── ผู้มีอำนาจกระทำการแทน ──
    "org_approver.fullName": fullNameTh({
      prefixTh: input.signatoryPrefix,
      firstnameTh: input.signatoryFirstName,
      lastnameTh: input.signatoryLastName,
    }),
    "org_approver.prefix": input.signatoryPrefix ?? "",
    "org_approver.firstName": input.signatoryFirstName ?? "",
    "org_approver.lastName": input.signatoryLastName ?? "",
    "org_approver.position": input.signatoryPosition ?? "",
    "org_approver.department": input.signatoryDepartment ?? "",
    "org_approver.email": input.signatoryEmail ?? "",
    "org_approver.phone": input.signatoryPhone ?? "",
    "org_approver.phoneExtension": input.signatoryPhoneExtension ?? "",
    "org_approver.nationalId": formatNationalId(input.signatoryNationalId),

    // ── ผู้ประสานงานของหน่วยงาน ──
    "org_officer.fullName": fullNameTh({
      prefixTh: input.contactPrefix,
      firstnameTh: input.contactFirstName,
      lastnameTh: input.contactLastName,
    }),
    "org_officer.prefix": input.contactPrefix ?? "",
    "org_officer.firstName": input.contactFirstName ?? "",
    "org_officer.lastName": input.contactLastName ?? "",
    "org_officer.position": input.contactPosition ?? "",
    "org_officer.department": input.contactDepartment ?? "",
    "org_officer.email": input.contactEmail ?? "",
    "org_officer.phone": input.contactPhone ?? "",
    "org_officer.phoneExtension": input.contactPhoneExtension ?? "",
    "org_officer.nationalId": formatNationalId(input.contactNationalId),

    // ── ลายมือชื่อ ──
    "org_approver.signature": input.approverSignedName ?? "",
    "org_approver.signedDate": date(input.approverSignedAt),
    ...bdiSignatureValues(input),

    // ── สำนักงาน ──
    "bdi.name": input.officeName || OFFICE_DEFAULTS.name,
    "bdi.address": OFFICE_DEFAULTS.address,
    "bdi.email": input.officeEmail ?? "",
    "bdi.phone": input.officePhone ?? "",
    "bdi.phoneExtension": input.officePhoneExtension ?? "",
    "bdi.directorName": OFFICE_DEFAULTS.directorName,
    "bdi.directorPosition": OFFICE_DEFAULTS.directorPosition,

    // ── ระบบ ──
    "system.name": SYSTEM_NAME,

    // ── ตัวเอกสารเอง + บรรทัดพิมพ์ ──
    ...documentValues(input),
    ...printValues(input),
  };
}

/**
 * ช่องลายมือชื่อฝ่าย BDI — แยกออกมาเพราะการลงนามของ BDI ต่อท้ายค่าที่ฝ่ายหน่วยงานลงนามไว้แล้ว
 * (`attachFrozenValues()` ใน lib/organization-agreement.ts) ไม่ได้คำนวณเอกสารทั้งฉบับใหม่
 */
export function bdiSignatureValues(input: {
  bdiSignedName: string | null;
  bdiSignedFirstName: string | null;
  bdiSignedLastName: string | null;
  bdiSignedAt: Date | null;
}): TemplateValues {
  return {
    "bdi_approver.signature": input.bdiSignedName ?? "",
    "bdi_approver.signedDate": input.bdiSignedAt ? thaiLongDate(input.bdiSignedAt) : "",
    "bdi_approver.firstName": input.bdiSignedFirstName ?? "",
    "bdi_approver.lastName": input.bdiSignedLastName ?? "",
    // \n กลายเป็นการขึ้นบรรทัดจริงใน Word (docxtemplater ตั้ง linebreaks: true)
    // ตราจึงอยู่บรรทัดเหนือบรรทัดลงนามในช่องเดียวกันของตาราง
    "bdi_approver.endorsement": input.bdiSignedAt ? `${ENDORSEMENT_TEXT}\n` : "",
  };
}

/** ช่องของเวอร์ชันเอกสารที่กำลัง render — อ่านจากแถวเวอร์ชัน (ไม่เปลี่ยนหลังเผยแพร่) */
export function documentValues(input: { documentVersionNumber: string | null; documentEffectiveAt: Date | null }): TemplateValues {
  return {
    "document.version": input.documentVersionNumber ?? "",
    "document.effectiveDate": input.documentEffectiveAt ? thaiLongDate(input.documentEffectiveAt) : "",
  };
}

/** บรรทัด "พิมพ์จากระบบโดย … เมื่อ …" — ช่องเดียวที่เปลี่ยนทุกครั้งที่เปิดเอกสารที่ลงนามแล้ว */
export function printValues(input: { printedByName: string | null; printedAt: Date }): TemplateValues {
  return {
    printedBy: input.printedByName ?? "",
    printedAt: thaiLongDate(input.printedAt),
    printedDateTime: thaiLongDateTime(input.printedAt),
  };
}

/** คีย์ที่ไม่ถูกแช่แข็งตอนลงนาม: บรรทัดพิมพ์ (ของคนที่เปิด) และช่องของเวอร์ชัน (มาจากแถวเวอร์ชันเสมอ) */
export const UNFROZEN_VALUE_KEYS: ReadonlySet<string> = new Set([
  "printedBy",
  "printedAt",
  "printedDateTime",
  "document.version",
  "document.effectiveDate",
]);

/** ที่อยู่หน่วยงานทั้งบรรทัด สำหรับเอกสารที่มีช่องที่อยู่ช่องเดียว */
function organizationAddress(input: AgreementInput): string {
  return [
    input.addressLine,
    input.road ? `ถนน${input.road}` : null,
    input.subdistrict ? `ตำบล/แขวง${input.subdistrict}` : null,
    input.district ? `อำเภอ/เขต${input.district}` : null,
    input.province ? `จังหวัด${input.province}` : null,
    input.postalCode || null,
  ]
    .filter(Boolean)
    .join(" ");
}

function formatNationalId(id?: string | null): string {
  if (!id) return "";
  const d = id.replace(/\D/g, "");
  if (d.length !== 13) return id;
  return `${d[0]}-${d.slice(1, 5)}-${d.slice(5, 10)}-${d.slice(10, 12)}-${d[12]}`;
}
