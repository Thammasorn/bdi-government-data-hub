/**
 * เติมข้อมูลลง template .docx แล้วแปลงเป็น PDF
 *
 * ทำไมต้องเดินทาง .docx -> LibreOffice -> PDF แทนการวาดเอกสารเองด้วยโค้ด:
 *
 * 1. **เอกสารกฎหมายต้องแก้ได้โดยไม่แก้โค้ด** A0–A3 เป็นเอกสารที่ฝ่ายกฎหมาย BDI เป็น
 *    เจ้าของ ไม่ใช่ทีมพัฒนา เขาแก้ใน Word แล้วอัปโหลดเวอร์ชันใหม่เข้าระบบ ถ้าเนื้อความ
 *    อยู่ในโค้ด ทุกการแก้ถ้อยคำจะกลายเป็นงาน deploy
 * 2. **เลย์เอาต์ต้องไม่เปลี่ยน** LibreOffice จัดหน้าจากไฟล์ต้นฉบับ ฟอนต์ ระยะ ย่อหน้า
 *    และการตัดบรรทัดจึงเป็นของ template เอง ไม่ใช่สิ่งที่เราพยายามเลียนแบบ
 * 3. **ค่าที่เติมต้องไหลไปกับข้อความ** ชื่อหน่วยงานยาว ๆ ดันบรรทัดถัดไปเองตามที่ควรเป็น
 *    วิธี "วาดข้อความทับ PDF ตามพิกัด" ทำข้อนี้ไม่ได้ และพิกัดจะใช้ไม่ได้ทันทีที่มีคน
 *    อัปโหลด template ใหม่ — ซึ่งเป็นสิ่งที่ข้อ 1 บอกว่าจะเกิดขึ้นเป็นปกติ
 *
 * ตัวแปลงคือ gotenberg (LibreOffice ที่ห่อด้วย HTTP API) เป็นบริการแยกใน compose
 * เรียก soffice ตรง ๆ จาก process นี้ก็ได้ แต่ต้องจัดการ user profile ที่ชนกันเมื่อมี
 * หลาย request พร้อมกัน กับ process ที่ค้างเอง
 */
import { inflateRawSync } from "node:zlib";

import Docxtemplater from "docxtemplater";
import PizZip from "pizzip";

import {
  CHOICE_FIELD_KEYS,
  allCodes,
  choiceTickVariables,
} from "./dataset-choices.js";
import { env } from "../env.js";
import { addBreadcrumb } from "./context.js";

/** `{{ }}` ไม่ใช่ `{ }` ของ docxtemplater — วงเล็บเดี่ยวชนกับข้อความในเอกสารกฎหมายเอง */
const DELIMITERS = { start: "{{", end: "}}" } as const;

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g;

export class DocumentRenderError extends Error {
  /**
   * `options.cause` — error ต้นทางที่ทำให้เกิด (fetch ที่ต่อ gotenberg ไม่ติด ฯลฯ) ติดไปกับ error event ใน log store
   * (`error.causes`) โดยข้อความที่ผู้ใช้เห็นยังเป็นภาษาไทยของเราเหมือนเดิม
   */
  constructor(
    readonly code: string,
    message: string,
    readonly status = 500,
    readonly fields?: Record<string, string>,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** กลุ่มของตัวแปร ใช้จัดหมวดในเอกสารคู่มือและในผลลัพธ์ของ API */
export const VARIABLE_GROUPS = {
  agreement: "วันที่ทำข้อตกลง",
  dataset: "ชุดข้อมูลที่ขอลงทะเบียน",
  tick: "ช่องติ๊กตามตัวเลือกในแบบฟอร์ม",
  request: "คำขอลงทะเบียน",
  org: "หน่วยงานที่ลงทะเบียน",
  org_approver: "ผู้มีอำนาจอนุมัติของหน่วยงาน",
  org_officer: "ผู้ประสานงานของหน่วยงาน",
  signature: "ลายมือชื่อและตราเห็นชอบ",
  bdi: "สำนักงาน (BDI)",
  document: "ตัวเอกสารและเวอร์ชัน",
  system: "ระบบและการพิมพ์เอกสาร",
} as const;

export type VariableGroup = keyof typeof VARIABLE_GROUPS;

/**
 * flow ที่ตัวแปรนี้มีค่าให้เติม
 *
 * เอกสารของเส้นทางลงทะเบียนหน่วยงานกับของเส้นทางลงทะเบียนชุดข้อมูลดึงข้อมูลคนละชุด
 * `{{org_approver.position}}` ไม่มีความหมายในแบบนำส่งข้อมูล และ `{{dataset.title}}` ไม่มี
 * ความหมายในข้อตกลง — ตรวจตอนอัปโหลดตาม scope ของเอกสาร จะได้รู้ตั้งแต่ตอนนั้น
 * ไม่ใช่ไปเจอช่องว่างเปล่าในเอกสารที่หน่วยงานลงนามแล้ว
 */
export type VariableScope = "both" | "organization" | "dataset";

export interface TemplateVariableSpec {
  group: VariableGroup;
  scope?: VariableScope;
  description: string;
  /** ตัวอย่างค่าที่ render ออกมา — ใช้ในคู่มือ ไม่ได้ใช้ตอน render */
  example: string;
}

/**
 * ชื่อระบบที่เอกสารทุกฉบับพิมพ์ออกมา — เปลี่ยนที่นี่ที่เดียว
 *
 * ตั้งชื่อไว้ที่โมดูลนี้เพราะมันเป็นเจ้าของรายการตัวแปรของ template ทั้งชุด ทั้ง
 * legal-values (เส้นทางหน่วยงาน) และ dataset-values (เส้นทางชุดข้อมูล) จึงหยิบตัวเดียวกันไปเติม
 * ค่าให้ `{{system.name}}` และตัวอย่างในตารางข้างล่างก็เป็นค่าจริงเสมอ ก่อนหน้านี้ชื่อระบบถูก
 * พิมพ์ซ้ำไว้สามที่และเริ่มไม่ตรงกัน (การ์ด "แก้ชื่อระบบ" 2026-09-06)
 */
export const SYSTEM_NAME = "ระบบกลางเพื่อการแบ่งปันข้อมูลดิจิทัล (D2)";

/**
 * ชื่อตัวแปรทั้งหมดที่ template เรียกใช้ได้ — **สัญญาระหว่างเอกสารกับระบบ**
 *
 * นี่คือเส้นแบ่งของ "แก้ได้โดยไม่ต้องแก้โค้ด": ผู้ดูแลเอกสารย้าย ลบ หรือใช้ placeholder
 * ตัวไหนซ้ำกี่ที่ก็ได้ และเอกสารฉบับใหม่หยิบตัวไหนไปใช้ก็ได้จากรายการนี้ แต่การ
 * **เพิ่มชื่อใหม่**ต้องมีคนต่อค่าให้มันใน lib/legal-values.ts ก่อน
 *
 * ตอนอัปโหลด template ระบบตรวจชื่อทั้งหมดแล้วปฏิเสธถ้ามีตัวที่ไม่รู้จัก — ไม่ปล่อยให้ไป
 * โป๊ะตอน render ซึ่งเป็นอีกวันและอีกคน
 *
 * รายการนี้กว้างกว่าที่เอกสาร A0 ใช้โดยตั้งใจ เพราะเอกสารฉบับต่อไป (ผนวกที่ต้องเติมข้อมูล
 * หรือแบบฟอร์มอื่นของหน่วยงาน) จะหยิบข้อมูลชุดอื่นไปใช้ได้ทันทีโดยไม่ต้องแก้โค้ด
 * คู่มือสำหรับผู้เขียนเอกสารอยู่ที่ docs/18-document-template-variables.md
 */
export const TEMPLATE_VARIABLES = {
  // ── วันที่ทำข้อตกลง ────────────────────────────────────────────
  "agreement.day": { scope: "organization", group: "agreement", description: "วันที่ทำข้อตกลง", example: "19" },
  "agreement.month": { scope: "organization", group: "agreement", description: "เดือนที่ทำข้อตกลง (ชื่อเดือนภาษาไทย)", example: "สิงหาคม" },
  "agreement.year": { scope: "organization", group: "agreement", description: "ปีที่ทำข้อตกลง (พ.ศ.)", example: "2569" },
  "agreement.date": { scope: "organization", group: "agreement", description: "วันที่ทำข้อตกลงแบบเต็ม สำหรับเอกสารที่มีช่องเดียว", example: "19 สิงหาคม 2569" },

  // ── คำขอ ─────────────────────────────────────────────────────
  requestNumber: { group: "request", description: "เลขที่คำขอลงทะเบียนหน่วยงาน", example: "ORG-REG-2026-0009" },
  "request.submittedDate": { group: "request", description: "วันที่หน่วยงานนำส่งคำขอ — ว่างถ้ายังไม่นำส่ง", example: "18 สิงหาคม 2569" },
  "request.approvedDate": { group: "request", description: "วันที่คำขอได้รับอนุมัติขั้นสุดท้าย — ว่างถ้ายังไม่อนุมัติ", example: "19 สิงหาคม 2569" },

  // ── หน่วยงานที่ลงทะเบียน ────────────────────────────────────────
  "org.name": { group: "org", description: "ชื่อหน่วยงาน (ภาษาไทย)", example: "กรมส่งเสริมการปกครองท้องถิ่น" },
  "org.nameEn": { group: "org", description: "ชื่อหน่วยงาน (ภาษาอังกฤษ) — ว่างถ้าไม่ได้กรอก", example: "Department of Local Administration" },
  "org.code": { group: "org", description: "รหัสหน่วยงาน", example: "DLA" },
  "org.type": { group: "org", description: "ประเภทหน่วยงาน — เป็นรหัสภายในระบบ ไม่ใช่คำอ่านภาษาไทย", example: "GOVERNMENT_AGENCY" },
  "org.addressNo": { group: "org", description: "ที่อยู่หน่วยงาน ส่วนเลขที่/อาคาร/ซอย", example: "578" },
  "org.road": { group: "org", description: "ถนน — ว่างได้ ที่อยู่ราชการหลายแห่งไม่มีชื่อถนน", example: "ศรีจันทร์" },
  "org.subdistrict": { group: "org", description: "แขวง/ตำบล", example: "ในเมือง" },
  "org.district": { group: "org", description: "เขต/อำเภอ", example: "เมืองขอนแก่น" },
  "org.province": { group: "org", description: "จังหวัด", example: "ขอนแก่น" },
  "org.postalCode": { group: "org", description: "รหัสไปรษณีย์", example: "40000" },
  "org.address": { group: "org", description: "ที่อยู่หน่วยงานทั้งบรรทัด ประกอบให้แล้ว สำหรับเอกสารที่มีช่องที่อยู่ช่องเดียว", example: "578 ถนนศรีจันทร์ ตำบลในเมือง อำเภอเมืองขอนแก่น จังหวัดขอนแก่น 40000" },
  "org.phone": { group: "org", description: "เบอร์โทรศัพท์หน่วยงาน — เฉพาะตัวเบอร์ ไม่รวมเลขต่อ", example: "043236789" },
  /**
   * เลขต่อเป็นตัวแปรแยกจากเบอร์ ไม่ได้ต่อท้ายให้ใน `*.phone` — แบบฟอร์มราชการมีช่อง
   * "โทรศัพท์ ____ ต่อ ____" แยกกันอยู่แล้ว และ template ที่พิมพ์เบอร์อยู่ก่อนต้องไม่เปลี่ยนค่า
   * เพราะมีคนเพิ่มเลขต่อในระบบ ว่างเมื่อไม่มีเลขต่อ ซึ่งเป็นกรณีปกติ
   */
  "org.phoneExtension": { group: "org", description: "เลขต่อของเบอร์โทรศัพท์หน่วยงาน — ว่างถ้าไม่มี", example: "1232" },
  "org.email": { group: "org", description: "อีเมลหน่วยงาน", example: "saraban@dla.go.th" },
  "org.website": { group: "org", description: "เว็บไซต์หน่วยงาน — ว่างถ้าไม่ได้กรอก", example: "https://www.dla.go.th" },

  // ── ผู้มีอำนาจกระทำการแทน ───────────────────────────────────────
  "org_approver.fullName": { scope: "organization", group: "org_approver", description: "ชื่อผู้มีอำนาจกระทำการแทน (คำนำหน้า ชื่อ นามสกุล)", example: "นาย อนุชา พัฒนา" },
  "org_approver.prefix": { scope: "organization", group: "org_approver", description: "คำนำหน้าชื่อผู้มีอำนาจกระทำการแทน", example: "นาย" },
  "org_approver.firstName": { scope: "organization", group: "org_approver", description: "ชื่อผู้มีอำนาจกระทำการแทน", example: "อนุชา" },
  "org_approver.lastName": { scope: "organization", group: "org_approver", description: "นามสกุลผู้มีอำนาจกระทำการแทน", example: "พัฒนา" },
  "org_approver.position": { scope: "organization", group: "org_approver", description: "ตำแหน่งผู้มีอำนาจกระทำการแทน", example: "ผู้อำนวยการ" },
  "org_approver.department": { scope: "organization", group: "org_approver", description: "ฝ่าย/กอง/สำนักของผู้มีอำนาจกระทำการแทน — ว่างถ้าไม่ได้กรอก", example: "สำนักบริหารกลาง" },
  "org_approver.email": { scope: "organization", group: "org_approver", description: "อีเมลผู้มีอำนาจกระทำการแทน", example: "director@dla.go.th" },
  "org_approver.phone": { scope: "organization", group: "org_approver", description: "เบอร์โทรศัพท์ผู้มีอำนาจกระทำการแทน — เฉพาะตัวเบอร์ ไม่รวมเลขต่อ", example: "0812345678" },
  "org_approver.phoneExtension": { scope: "organization", group: "org_approver", description: "เลขต่อของเบอร์โทรศัพท์ผู้มีอำนาจกระทำการแทน — ว่างถ้าไม่มี", example: "1232" },
  "org_approver.nationalId": { scope: "organization", group: "org_approver", description: "เลขบัตรประชาชนผู้มีอำนาจกระทำการแทน (คั่นด้วยขีด)", example: "1-1017-00207-03-0" },

  // ── ผู้ประสานงานของหน่วยงาน ───────────────────────────────────
  "org_officer.fullName": { group: "org_officer", description: "ชื่อผู้ประสานงานของหน่วยงาน (คำนำหน้า ชื่อ นามสกุล)", example: "นางสาว พิมพ์ชนก สังคมดี" },
  "org_officer.prefix": { group: "org_officer", description: "คำนำหน้าชื่อผู้ประสานงานของหน่วยงาน", example: "นางสาว" },
  "org_officer.firstName": { group: "org_officer", description: "ชื่อผู้ประสานงานของหน่วยงาน", example: "พิมพ์ชนก" },
  "org_officer.lastName": { group: "org_officer", description: "นามสกุลผู้ประสานงานของหน่วยงาน", example: "สังคมดี" },
  "org_officer.position": { group: "org_officer", description: "ตำแหน่งผู้ประสานงานของหน่วยงาน", example: "นักวิเคราะห์นโยบายและแผน" },
  "org_officer.department": { group: "org_officer", description: "ฝ่าย/กอง/สำนักของผู้ประสานงานของหน่วยงาน", example: "กลุ่มงานข้อมูลสารสนเทศ" },
  "org_officer.email": { group: "org_officer", description: "อีเมลผู้ประสานงานของหน่วยงาน", example: "user@dla.go.th" },
  "org_officer.phone": { group: "org_officer", description: "เบอร์โทรศัพท์ผู้ประสานงานของหน่วยงาน — เฉพาะตัวเบอร์ ไม่รวมเลขต่อ", example: "0820000000" },
  "org_officer.phoneExtension": { group: "org_officer", description: "เลขต่อของเบอร์โทรศัพท์ผู้ประสานงานของหน่วยงาน — ว่างถ้าไม่มี", example: "1232" },
  "org_officer.nationalId": { group: "org_officer", description: "เลขบัตรประชาชนผู้ประสานงานของหน่วยงาน (คั่นด้วยขีด)", example: "1-1017-00207-03-0" },

  // ── ชุดข้อมูลที่ขอลงทะเบียน (เส้นทาง C) ──
  "dataset.title": { scope: "dataset", group: "dataset", description: "ชื่อชุดข้อมูล (ภาษาไทย)", example: "ปริมาณน้ำฝนรายวัน" },
  "dataset.nameEn": { scope: "dataset", group: "dataset", description: "ชื่อชุดข้อมูล (ภาษาอังกฤษ)", example: "Daily Rainfall" },
  "dataset.dataFields": { scope: "dataset", group: "dataset", description: "รายการข้อมูล (ฟิลด์ข้อมูล) ที่ประสงค์จะนำส่ง", example: "รหัสสถานี, วันที่ตรวจวัด, ปริมาณน้ำฝน (มม.), พิกัดละติจูด, พิกัดลองจิจูด" },
  "dataset.maintainer": { scope: "dataset", group: "dataset", description: "ชื่อผู้ติดต่อของชุดข้อมูล", example: "กลุ่มงานข้อมูลสารสนเทศ" },
  "dataset.maintainerEmail": { scope: "dataset", group: "dataset", description: "อีเมลผู้ติดต่อของชุดข้อมูล", example: "data@dla.go.th" },
  "dataset.tags": { scope: "dataset", group: "dataset", description: "คำสำคัญหรือคำค้น คั่นด้วยจุลภาค", example: "น้ำฝน, อุทกภัย" },
  "dataset.notes": { scope: "dataset", group: "dataset", description: "รายละเอียดชุดข้อมูล", example: "ข้อมูลปริมาณน้ำฝนรายวันจากสถานีตรวจวัด" },
  "dataset.objective": { scope: "dataset", group: "dataset", description: "วัตถุประสงค์ที่เลือก (ข้อ 8 เลือกได้หลายข้อ) เป็นป้ายคั่นด้วยจุลภาค — ข้อที่เลือกยังพิมพ์ ✔ ผ่าน {{tick.objective.<รหัส>}} ด้วย", example: "ยุทธศาสตร์ชาติ, เพื่อการให้บริการประชาชน" },
  "dataset.objectiveOther": { scope: "dataset", group: "dataset", description: "วัตถุประสงค์อื่น ๆ ที่ระบุเอง — ว่างถ้าไม่ได้เลือก \"อื่น ๆ\"", example: "โครงการนำร่องเมืองอัจฉริยะ" },
  "dataset.dataSource": { scope: "dataset", group: "dataset", description: "แหล่งที่มาของข้อมูล", example: "สถานีตรวจวัดของกรม" },
  "dataset.dataTopicOther": { scope: "dataset", group: "dataset", description: "ประเด็นอื่น ๆ ที่ระบุเอง — ว่างถ้าไม่ได้เลือก \"อื่น ๆ\"", example: "การเกษตร" },
  "dataset.dataFormatOther": { scope: "dataset", group: "dataset", description: "ชื่อระบบเชื่อมโยงข้อมูลอื่น — ว่างถ้าไม่ได้เลือกข้อนั้น", example: "GDX" },
  "dataset.geoCoverageOther": { scope: "dataset", group: "dataset", description: "ความละเอียดเชิงภูมิศาสตร์ที่ระบุเอง — ว่างถ้าไม่ได้เลือก \"อื่น ๆ\"", example: "ลุ่มน้ำ" },
  "dataset.transformedSharingPlatforms": { scope: "dataset", group: "dataset", description: "ระบบเชื่อมโยงข้อมูลที่อนุญาตให้ส่งต่อข้อมูลดิบแปลงสภาพไป (ข้อ 16.1) — ว่างแปลว่าอนุญาตทุกระบบ", example: "Linkage Center, data.go.th" },
  "dataset.updateFrequencyInterval": { scope: "dataset", group: "dataset", description: "ค่าความถี่ของการปรับปรุงข้อมูลต้นทาง", example: "1" },
  "dataset.personalDataTypes": { scope: "dataset", group: "dataset", description: "ประเภทของข้อมูลส่วนบุคคล — ว่างถ้าไม่มีข้อมูลส่วนบุคคล", example: "ชื่อ-นามสกุล, เลขบัตรประชาชน" },
  "dataset.dataSubjectCategories": { scope: "dataset", group: "dataset", description: "กลุ่มหรือประเภทของเจ้าของข้อมูลส่วนบุคคล", example: "ประชาชนผู้ขอรับบริการ" },
  "dataset.personalDataPeriodYear": { scope: "dataset", group: "dataset", description: "ระยะเวลาประมวลผลข้อมูลส่วนบุคคล จำนวนปี", example: "5" },
  "dataset.personalDataPeriodMonth": { scope: "dataset", group: "dataset", description: "ระยะเวลาประมวลผลข้อมูลส่วนบุคคล จำนวนเดือน", example: "6" },
  "dataset.requestNumber": { scope: "dataset", group: "dataset", description: "เลขที่คำขอลงทะเบียนชุดข้อมูล", example: "DS-REG-2026-0004" },

  // ── ลายมือชื่อ ──────────────────────────────────────────────
  "org_approver.signature": { group: "signature", description: "ลายมือชื่อฝ่ายหน่วยงาน — ว่างจนกว่าผู้มีอำนาจจะลงนาม", example: "นาย อนุชา พัฒนา" },
  "org_approver.signedDate": { group: "signature", description: "วันที่ฝ่ายหน่วยงานลงนาม — ว่างจนกว่าจะลงนาม", example: "19 สิงหาคม 2569" },
  "bdi_approver.signature": { group: "signature", description: "ลายมือชื่อฝ่ายสำนักงาน — ว่างจนกว่าผู้อนุมัติ BDI จะลงนาม", example: "นาง สุดารัตน์ อนุมัติ" },
  "bdi_approver.signedDate": { group: "signature", description: "วันที่ฝ่ายสำนักงานลงนาม — ว่างจนกว่าจะลงนาม", example: "19 สิงหาคม 2569" },
  "bdi_approver.firstName": { group: "signature", description: "ชื่อผู้ลงนามฝ่ายสำนักงาน (ไม่รวมคำนำหน้าและนามสกุล)", example: "สุดารัตน์" },
  "bdi_approver.lastName": { group: "signature", description: "นามสกุลผู้ลงนามฝ่ายสำนักงาน", example: "อนุมัติ" },
  "bdi_approver.endorsement": { group: "signature", description: 'ตราเห็นชอบของสำนักงาน — ว่างจนกว่าจะอนุมัติขั้นสุดท้าย แล้วขึ้นเป็น "เห็นชอบ" พร้อมขึ้นบรรทัดใหม่', example: "เห็นชอบ" },

  // ── สำนักงาน (BDI) ─────────────────────────────────────────
  "bdi.name": { group: "bdi", description: "ชื่อสำนักงาน", example: "สถาบันข้อมูลขนาดใหญ่ (องค์การมหาชน)" },
  "bdi.address": { group: "bdi", description: "ที่อยู่สำนักงานทั้งบรรทัด", example: "234/432 ซอยลาดพร้าว 12 ถนนลาดพร้าว แขวงจอมพล เขตจตุจักร กรุงเทพมหานคร 10900" },
  "bdi.email": { group: "bdi", description: "อีเมลสำนักงาน — ว่างถ้ายังไม่ได้บันทึกไว้ในระบบ", example: "saraban@bdi.or.th" },
  "bdi.phone": { group: "bdi", description: "เบอร์โทรศัพท์สำนักงาน — เฉพาะตัวเบอร์ ว่างถ้ายังไม่ได้บันทึกไว้ในระบบ", example: "021421444" },
  "bdi.phoneExtension": { group: "bdi", description: "เลขต่อของเบอร์โทรศัพท์สำนักงาน — ว่างถ้าไม่มีหรือยังไม่ได้บันทึก", example: "1232" },
  "bdi.directorName": { group: "bdi", description: "ชื่อผู้อำนวยการสถาบัน — เป็นค่าตั้งไว้ในโค้ด ต้องแก้เมื่อเปลี่ยนผู้อำนวยการ", example: "ศาสตราจารย์ธีรณี อจลากุล" },
  "bdi.directorPosition": { group: "bdi", description: "ตำแหน่งผู้ลงนามฝ่ายสำนักงาน", example: "ผู้อำนวยการสถาบันข้อมูลขนาดใหญ่" },

  // ── ตัวเอกสารเอง ────────────────────────────────────────────
  /**
   * เอกสารบอกได้ว่าตัวมันเองเป็นฉบับไหน — ชุด template 2026-08-31 ทำเครื่องหมายช่องนี้
   * ไว้ที่ท้ายเอกสาร (`legal_document_version.version_number` / `.effective_at`)
   *
   * ค่ามาจากแถว `legal.legal_document_version` ที่ถูกหยิบมา render รอบนั้น ไม่ใช่จากคำขอ
   * จึงเป็นตัวแปรชุดเดียวที่ **เอกสารคนละฉบับในคำขอเดียวกันได้ค่าไม่เท่ากัน** — ผนวกที่
   * เผยแพร่คนละวันกับข้อตกลงหลักย่อมมีเลขเวอร์ชันของตัวเอง
   */
  "document.version": { group: "document", description: "เลขเวอร์ชันของเอกสารฉบับนี้", example: "2" },
  "document.effectiveDate": { group: "document", description: "วันที่เอกสารเวอร์ชันนี้เริ่มมีผล — ว่างถ้ายังไม่ได้เผยแพร่", example: "31 สิงหาคม 2569" },

  // ── ระบบ ────────────────────────────────────────────────────
  "system.name": { group: "system", description: "ชื่อระบบ", example: SYSTEM_NAME },
  printedBy: { group: "system", description: "ชื่อผู้ที่ทำให้เอกสารฉบับนี้ถูกสร้าง", example: "นางสาว พิมพ์ชนก สังคมดี" },
  printedAt: { group: "system", description: "วันที่พิมพ์เอกสารจากระบบ", example: "19 สิงหาคม 2569" },
  printedDateTime: { group: "system", description: "วันที่และเวลาที่พิมพ์เอกสารจากระบบ (เวลาไทย)", example: "19 สิงหาคม 2569 15:27" },
} as const satisfies Record<string, TemplateVariableSpec>;

/**
 * ชื่อเดิมของ placeholder ที่ยังเติมค่าให้ได้ — **ชื่อที่ถูกต้องอยู่ใน TEMPLATE_VARIABLES**
 *
 * ชื่อชุดเดิมบอกไม่ตรงกับบทบาทในระบบ (`signatory` กับ `approver` เป็นคนเดียวกัน ส่วน
 * `bdi` เป็นได้ทั้งผู้ลงนามและตัวสำนักงาน) จึงเปลี่ยนเป็น `org_approver` · `org_officer` ·
 * `bdi_approver` · `bdi` เมื่อ 2026-08-24
 *
 * **ลบตารางนี้ทิ้งไม่ได้ทันที** — template ที่ใช้งานจริงเป็นแถวใน
 * `legal.legal_document_version` ไม่ใช่ไฟล์ใน repo เอกสารที่ฝ่ายกฎหมายอัปโหลดไว้ก่อน
 * วันนั้นยังใช้ชื่อเดิม ถ้าตัดชื่อเดิมออกพร้อมกับการ deploy เอกสารเหล่านั้นจะ render
 * เป็นช่องว่างเปล่าโดยไม่มีใครรู้ตัว จนกว่าจะมีคนเปิด PDF ที่ลงนามไปแล้วดู
 *
 * ชื่อเดิมจึงยังเติมค่าให้ตอน render และยังผ่านการตรวจตอนอัปโหลด แต่ไม่ปรากฏในคู่มือ
 * และในผลลัพธ์ของ API อีกแล้ว — ปิดทางไม่ให้เอกสารฉบับใหม่หยิบไปใช้ ตารางนี้จะว่างลง
 * เองเมื่อทุก template ถูกอัปโหลดใหม่ด้วยชื่อใหม่ แล้วค่อยลบทั้งก้อน
 */
export const DEPRECATED_PLACEHOLDERS: Readonly<Record<string, TemplateVariable>> = {
  "signatory.fullName": "org_approver.fullName",
  "signatory.prefix": "org_approver.prefix",
  "signatory.firstName": "org_approver.firstName",
  "signatory.lastName": "org_approver.lastName",
  "signatory.position": "org_approver.position",
  "signatory.department": "org_approver.department",
  "signatory.email": "org_approver.email",
  "signatory.phone": "org_approver.phone",
  "signatory.nationalId": "org_approver.nationalId",

  "contact.fullName": "org_officer.fullName",
  "contact.prefix": "org_officer.prefix",
  "contact.firstName": "org_officer.firstName",
  "contact.lastName": "org_officer.lastName",
  "contact.position": "org_officer.position",
  "contact.department": "org_officer.department",
  "contact.email": "org_officer.email",
  "contact.phone": "org_officer.phone",
  "contact.nationalId": "org_officer.nationalId",

  "approver.signature": "org_approver.signature",
  "approver.signedDate": "org_approver.signedDate",

  // `bdi.` ชุดลายมือชื่อกลายเป็น `bdi_approver.` — ระวังว่าชื่อใหม่ของสำนักงานก็ขึ้นต้น
  // ด้วย `bdi.` เหมือนกัน แต่คนละชื่อกัน จึงไม่ทับกัน
  "bdi.signature": "bdi_approver.signature",
  "bdi.signedDate": "bdi_approver.signedDate",
  "bdi.firstName": "bdi_approver.firstName",
  "bdi.lastName": "bdi_approver.lastName",
  "bdi.endorsement": "bdi_approver.endorsement",

  "office.name": "bdi.name",
  "office.address": "bdi.address",
  "office.email": "bdi.email",
  "office.phone": "bdi.phone",
  "office.directorName": "bdi.directorName",
  "office.directorPosition": "bdi.directorPosition",
};

/**
 * ช่องติ๊กเป็น "ตระกูล" ไม่ใช่ชื่อเดี่ยว — `{{tick.<ฟิลด์>.<รหัส>}}`
 *
 * ไม่ไล่เขียนทีละชื่อลง TEMPLATE_VARIABLES เพราะมีเกือบร้อยช่อง และจะกลายเป็นสำเนาที่สอง
 * ของ code list ที่ต้องคอยแก้ให้ตรงกัน — สร้างจาก code list ตรง ๆ แอดมินเพิ่มตัวเลือกใหม่
 * ผ่าน `/api/admin/dataset-choices` แล้วช่องติ๊กใหม่ใช้ได้ทันที โดยไม่ต้องแตะไฟล์นี้และ
 * ไม่ต้อง deploy (แต่ยังต้องมีบรรทัดให้มันในไฟล์ .docx — ดู docs/18)
 *
 * ตระกูลที่เป็น boolean ไม่ได้มาจาก code list จึงยังอยู่ในโค้ด: backend เก็บช่องเหล่านี้
 * เป็น Boolean ไม่ใช่รหัส รหัสของมันจึงเป็น `true` / `false` เสมอ
 */
const BOOLEAN_TICK_FIELDS: Record<string, readonly string[]> = {
  containsPersonalData: ["true", "false"],
  allowOriginalRawDataRetention: ["true", "false"],
  allowOriginalRawDataSharing: ["true", "false"],
  allowTransformedRawDataSharing: ["true", "false"],
  allowTransformedRawDataGdxSharing: ["true", "false"],
  allowAggregatedDataSharing: ["true", "false"],
  authorizePersonalDataAnonymization: ["true", "false"],
};

/**
 * ช่องติ๊กทั้งหมดคู่กับรหัสของมัน — **เป็นฟังก์ชัน ไม่ใช่ค่าคงที่**
 *
 * ครึ่งที่มาจาก code list อ่านจาก `lib/dataset-choices.ts` ซึ่งอ่านจากฐานข้อมูล ค่าคงที่
 * ระดับโมดูลจะถูกประเมินตอน import ซึ่งเกิดก่อนที่ cache จะถูกโหลด และจะค้างเป็นภาพ
 * ก่อนโหลดไปตลอดอายุโปรเซส
 *
 * ใช้ `allCodes()` ที่รวมรหัสที่ปิดอยู่ด้วย — คำขอเก่าที่เลือกตัวเลือกซึ่งภายหลังถูกปิด
 * ยังต้องพิมพ์ ✔ ตรงข้อนั้นได้ ไม่ใช่กลายเป็นช่องว่างบนเอกสารที่มีคนลงนามไปแล้ว
 */
export function tickFields(): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const fieldKey of CHOICE_FIELD_KEYS) out[fieldKey] = [...allCodes(fieldKey)];
  return { ...out, ...BOOLEAN_TICK_FIELDS };
}

const BOOLEAN_TICK_VARIABLES: ReadonlySet<string> = new Set(
  Object.entries(BOOLEAN_TICK_FIELDS).flatMap(([field, codes]) =>
    codes.map((c) => `tick.${field}.${c}`),
  ),
);

/** ชื่อช่องติ๊กนี้ใช้ได้ไหม เช่น `tick.dataType.1` — ดูคอมเมนต์ของ tickFields() */
export function isTickVariable(name: string): boolean {
  return BOOLEAN_TICK_VARIABLES.has(name) || choiceTickVariables().has(name);
}

/**
 * ชื่อที่ถูกต้องของ placeholder ตัวนี้ — คืนชื่อเดิมถ้ามันเป็นชื่อปัจจุบันอยู่แล้ว
 * แปลงให้เมื่อเป็นชื่อชุดเก่า และคืน null เมื่อไม่รู้จักเลย
 */
export function canonicalPlaceholder(name: string): string | null {
  if (isTickVariable(name)) return name;
  if (name in TEMPLATE_VARIABLES) return name;
  return DEPRECATED_PLACEHOLDERS[name] ?? null;
}

/** ตัวแปรนี้ใช้ได้กับ flow นี้ไหม — ชื่อชุดเก่าถือว่าใช้ได้เท่ากับชื่อใหม่ของมัน */
export function variableAllowed(name: string, scope: VariableScope): boolean {
  const canonical = canonicalPlaceholder(name);
  if (!canonical) return false;
  if (isTickVariable(canonical)) return scope === "dataset" || scope === "both";
  const spec = (TEMPLATE_VARIABLES as Record<string, TemplateVariableSpec | undefined>)[canonical];
  if (!spec) return false;
  const declared = spec.scope ?? "both";
  return declared === "both" || scope === "both" || declared === scope;
}

/** ชื่อชุดเก่าที่เอกสารฉบับนี้ยังใช้อยู่ — ใช้เตือนคนอัปโหลด ไม่ใช่เหตุให้ปฏิเสธไฟล์ */
export function deprecatedPlaceholdersIn(docx: Buffer): string[] {
  return placeholdersIn(docx).filter((name) => name in DEPRECATED_PLACEHOLDERS);
}

export type TemplateVariable = keyof typeof TEMPLATE_VARIABLES;
export type TemplateValues = Partial<Record<TemplateVariable, string>>;

/** ชื่อตัวแปรทุกตัวที่ปรากฏใน .docx — อ่านจาก XML ทุกส่วนที่ Word เก็บข้อความไว้ */
export function placeholdersIn(docx: Buffer): string[] {
  const zip = openDocx(docx);
  const found = new Set<string>();
  for (const name of Object.keys(zip.files)) {
    if (!/^word\/.*\.xml$/.test(name)) continue;
    const xml = zip.file(name)?.asText() ?? "";
    // Word ตัดข้อความเป็นหลาย run ได้ทุกที่ ({{org.name}} อาจถูกผ่าเป็นสามชิ้น)
    // จึงต้องดึงข้อความออกมาต่อกันก่อน แล้วค่อยหา placeholder
    for (const m of textOf(xml).matchAll(PLACEHOLDER)) {
      if (m[1]) found.add(m[1]);
    }
  }
  return [...found].sort();
}

/**
 * ปฏิเสธ template ที่เรียกตัวแปรซึ่งไม่มีใครต่อค่าให้
 * โยน DocumentRenderError ที่ status 400 เพราะเป็นความผิดของไฟล์ที่อัปโหลดมา
 */
export function assertKnownPlaceholders(docx: Buffer, scope: VariableScope = "both"): string[] {
  const used = placeholdersIn(docx);
  const unknown = used.filter((name) => !variableAllowed(name, scope));
  if (unknown.length > 0) {
    /**
     * ไม่ไล่ชื่อตัวแปรทั้ง 81 ตัวลงในข้อความ — ยาวเกินกว่าจะอ่านบนหน้าจอ
     * บอกตัวที่ผิด แล้วเสนอตัวที่ชื่อใกล้กันในกลุ่มเดียวกัน ซึ่งมักเป็นตัวที่เขาตั้งใจพิมพ์
     */
    const suggestions = unknown
      .map((name) => {
        const prefix = name.includes(".") ? `${name.split(".")[0]}.` : "";
        const near = prefix
          ? Object.keys(TEMPLATE_VARIABLES).filter((v) => v.startsWith(prefix)).slice(0, 6)
          : [];
        return near.length > 0 ? `{{${name}}} (ในกลุ่มนี้มี ${near.map((v) => `{{${v}}}`).join(" ")})` : `{{${name}}}`;
      })
      .join(" · ");

    throw new DocumentRenderError(
      "unknown_placeholder",
      `เอกสารอ้างถึงตัวแปรที่ระบบไม่รู้จัก: ${suggestions} — ` +
        `ดูรายชื่อตัวแปรที่ใช้ได้ทั้งหมดได้จาก GET /api/admin/legal-documents ` +
        `หรือ docs/18-document-template-variables.md`,
      400,
      { file: `ตัวแปรที่ระบบไม่รู้จัก: ${unknown.join(", ")}` },
    );
  }
  return used;
}

/** ข้อความล้วนของ XML หนึ่งไฟล์ โดยไม่สนใจว่า Word ผ่า run ไว้กี่ชิ้น */
function textOf(xml: string): string {
  return xml.replace(/<[^>]*>/g, "");
}

/** เพดานของ .docx หลังคลายการบีบอัด — เอกสารจริงของฝ่ายกฎหมายคลายแล้วไม่ถึง 5 MB และมีไม่ถึง 100 ไฟล์ย่อย */
const MAX_DOCX_ENTRIES = 2000;
const MAX_DOCX_UNPACKED_BYTES = 100 * 1024 * 1024;

/** สิ่งที่ PizZip เก็บไว้ต่อไฟล์ย่อยหลังอ่านสารบัญของ zip — ยังไม่ได้คลายเนื้อไฟล์ */
type ZipEntryData = {
  uncompressedSize?: number;
  compressedSize?: number;
  compressionMethod?: string;
  getCompressedContent?: () => string | Uint8Array;
};

const DEFLATE = "\x08\x00";

function docxTooLarge(): DocumentRenderError {
  return new DocumentRenderError(
    "docx_too_large",
    "ไฟล์นี้มีขนาดหลังคลายการบีบอัดใหญ่เกินกว่าที่ระบบรับได้ กรุณาตรวจสอบไฟล์แล้วอัปโหลดใหม่",
    400,
    { file: "ไฟล์มีขนาดหลังคลายการบีบอัดใหญ่เกินไป" },
  );
}

/**
 * ปฏิเสธ .docx ที่คลายออกมาแล้วใหญ่ผิดปกติ **ก่อน** จะมีใครอ่านเนื้อไฟล์
 *
 * อัปโหลดถูกจำกัดที่ 20 MB แต่ .docx คือ zip ไฟล์ขนาดไม่กี่ร้อย KB คลายออกมาเป็นหลาย GB ได้
 * และ PizZip คลายทั้งก้อนลงหน่วยความจำบน thread ของ request (bug scan 2026-11-15 ข้อ 21)
 *
 * ตรวจสองชั้น: ขนาดที่สารบัญของ zip ประกาศไว้ แล้วคลายจริงด้วย zlib โดยตั้งเพดานไว้ที่ขนาดที่ประกาศ
 * เพราะสารบัญเป็นสิ่งที่คนสร้างไฟล์เขียนเอง จะประกาศเล็กกว่าจริงเท่าไรก็ได้ ชั้นที่สองใช้หน่วยความจำ
 * ไม่เกินเพดานรวม และทิ้งผลไปทีละไฟล์ย่อย
 */
function assertDocxUnpacksSafely(zip: PizZip): void {
  const entries = Object.values(zip.files as Record<string, { dir?: boolean; _data?: ZipEntryData }>);
  if (entries.length > MAX_DOCX_ENTRIES) throw docxTooLarge();

  let total = 0;
  for (const entry of entries) {
    total += entry._data?.uncompressedSize ?? 0;
    if (total > MAX_DOCX_UNPACKED_BYTES) throw docxTooLarge();
  }

  for (const entry of entries) {
    const data = entry._data;
    if (!data?.getCompressedContent || data.compressionMethod !== DEFLATE || !data.compressedSize) continue;
    const packed = data.getCompressedContent();
    try {
      inflateRawSync(typeof packed === "string" ? Buffer.from(packed, "binary") : Buffer.from(packed), {
        maxOutputLength: (data.uncompressedSize ?? 0) + 1,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") throw docxTooLarge();
      // เนื้อไฟล์เสียแบบอื่น — ปล่อยให้ผู้อ่านตัวจริงข้างล่างเป็นคนรายงานตามเดิม
    }
  }
}

function openDocx(docx: Buffer): PizZip {
  let zip: PizZip;
  try {
    zip = new PizZip(docx);
  } catch {
    throw new DocumentRenderError(
      "not_a_docx",
      "ไฟล์นี้ไม่ใช่เอกสาร Word (.docx) ที่อ่านได้",
      400,
      { file: "รองรับเฉพาะไฟล์ .docx" },
    );
  }
  assertDocxUnpacksSafely(zip);
  return zip;
}

/**
 * ค่าชุดเดียวกัน แต่ใส่ชื่อชุดเก่าเพิ่มเข้าไปด้วย
 *
 * ตัวสร้างค่า (lib/legal-values.ts, lib/dataset-values.ts) รู้จักแต่ชื่อปัจจุบัน — ที่นี่
 * เป็นที่เดียวที่รู้เรื่องชื่อเดิม เอกสารเก่าจึงยังเติมค่าได้โดยไม่ต้องมีตารางชื่อสองชุด
 * กระจายอยู่ในไฟล์ที่ต่อค่า
 */
function withDeprecatedNames(values: TemplateValues): Record<string, string> {
  const out: Record<string, string> = { ...(values as Record<string, string>) };
  for (const [old, current] of Object.entries(DEPRECATED_PLACEHOLDERS)) {
    const value = (values as Record<string, string | undefined>)[current];
    if (value !== undefined) out[old] = value;
  }
  return out;
}

/**
 * ตัวคั่นที่ครอบค่าที่เติม เพื่อให้ `highlightMarkedRuns()` รู้ว่าช่วงไหนของข้อความมาจาก template — อักขระ private use ที่ไม่มีใครพิมพ์ลงเอกสาร
 */
const HL_OPEN = "\uE000";
const HL_CLOSE = "\uE001";

export interface FillOptions {
  /** true = ไฮไลต์เหลืองเฉพาะข้อความที่ถูกเติมจาก placeholder — ใช้กับตัวอย่าง preview ในหน้า /console ไม่ใช้กับเอกสารจริง */
  highlight?: boolean;
}

/**
 * เติมค่าลง placeholder แล้วคืน .docx ที่เติมแล้ว
 *
 * ค่าที่ไม่ได้ส่งมาจะกลายเป็นค่าว่าง ไม่ใช่ข้อความ "undefined" — ตั้งใจ เพราะเอกสาร
 * ฉบับก่อนลงนามต้องมีช่องลายมือชื่อว่างไว้ให้เห็นว่ายังไม่มีใครลงนาม
 */
export function fillTemplate(docx: Buffer, values: TemplateValues, options: FillOptions = {}): Buffer {
  const zip = openDocx(docx);
  const marked = options.highlight
    ? (Object.fromEntries(
        Object.entries(values).map(([k, v]) => [k, v ? `${HL_OPEN}${v}${HL_CLOSE}` : v]),
      ) as TemplateValues)
    : values;
  const filled = withDeprecatedNames(marked);
  let doc: Docxtemplater;
  try {
    doc = new Docxtemplater(zip, {
      delimiters: DELIMITERS,
      // ค่าที่มี \n ต้องกลายเป็นการขึ้นบรรทัดจริงใน Word ไม่ใช่ช่องว่าง —
      // ตราเห็นชอบอยู่บรรทัดเหนือบรรทัดลงนามในช่องเดียวกันของตาราง
      linebreaks: true,
      paragraphLoop: true,
      nullGetter: () => "",
      // อักขระควบคุมที่ XML ไม่รับ (เช่น vertical tab ที่ติดมากับข้อความที่วางจาก Word/PDF) — ตัดทิ้งแทนที่จะโยน error
      // ที่บอกผู้กรอกว่า "เอกสารต้นแบบมีรูปแบบ placeholder ที่ผิด" ทั้งที่ต้นเหตุคือค่าที่กรอก (bug scan ข้อ 47)
      stripInvalidXMLChars: true,
    });
    doc.render(filled);
  } catch (err) {
    // docxtemplater รวมทุกปัญหาของ template ไว้ใน error เดียว (แท็กไม่ปิด ซ้อนกันผิด)
    // ข้อความของมันเป็นภาษาอังกฤษเชิงเทคนิค แต่คนที่เห็นคือคนอัปโหลดเอกสาร
    const detail = describeTemplateError(err);
    throw new DocumentRenderError(
      "template_invalid",
      `เอกสารต้นแบบมีรูปแบบ placeholder ที่ผิด: ${detail}`,
      400,
      { file: `placeholder ในเอกสารผิดรูปแบบ: ${detail}` },
    );
  }
  const out = doc.getZip();
  if (options.highlight) highlightMarkedRuns(out);
  return out.generate({ type: "nodebuffer", compression: "DEFLATE" }) as Buffer;
}

/** `<w:highlight>` ต้องอยู่ใน `<w:rPr>` ของ run — ไม่มี rPr ก็สร้างให้ */
function withHighlight(rPr: string): string {
  const mark = '<w:highlight w:val="yellow"/>';
  if (!rPr) return `<w:rPr>${mark}</w:rPr>`;
  if (rPr.includes("<w:highlight")) return rPr;
  return rPr.replace("</w:rPr>", `${mark}</w:rPr>`);
}

/**
 * แยก run ที่มีตัวคั่น (HL_OPEN/HL_CLOSE) ออกเป็นหลาย run แล้วใส่ไฮไลต์เฉพาะช่วงที่ถูกเติม
 *
 * run หนึ่งอาจมีข้อความของ template ปนกับค่าที่เติม ("เลขที่ {{request.number}} ลงวันที่ …") ไฮไลต์ทั้ง run จึงเกินจริง —
 * ต้องแยกที่ตัวคั่น ค่าหลายบรรทัดที่ docxtemplater แทรก `<w:br/>` ไว้ก็ยังอยู่ในช่วงเดียวกัน run ที่มีรูปวาด/กล่องข้อความไม่แตะ
 * (run ซ้อน run ทำให้จับคู่ `</w:r>` ผิด) แค่ลอกตัวคั่นออก
 */
function highlightRun(run: string): string {
  if (!run.includes(HL_OPEN) && !run.includes(HL_CLOSE)) return run;
  const strip = (xml: string) => xml.split(HL_OPEN).join("").split(HL_CLOSE).join("");
  if (/<w:drawing|<mc:AlternateContent|<w:pict/.test(run)) return strip(run);
  const m = run.match(/^(<w:r(?:\s[^>]*)?>)(<w:rPr>[\s\S]*?<\/w:rPr>)?([\s\S]*)<\/w:r>$/);
  if (!m) return strip(run);
  const [, open = "", rPr = "", body = ""] = m;

  const chunks: Array<{ hl: boolean; xml: string }> = [];
  const push = (xml: string, hl: boolean) => {
    if (!xml) return;
    const last = chunks.at(-1);
    if (last && last.hl === hl) last.xml += xml;
    else chunks.push({ hl, xml });
  };

  let inside = false;
  for (const part of body.split(/(<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>)/)) {
    const t = part.match(/^<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>$/);
    if (!t) {
      push(part, inside);
      continue;
    }
    for (const seg of t[1]!.split(/([\uE000\uE001])/)) {
      if (seg === HL_OPEN) inside = true;
      else if (seg === HL_CLOSE) inside = false;
      else if (seg !== "") push(`<w:t xml:space="preserve">${seg}</w:t>`, inside);
    }
  }
  return chunks.map(({ hl, xml }) => `${open}${hl ? withHighlight(rPr) : rPr}${xml}</w:r>`).join("");
}

function highlightMarkedRuns(zip: PizZip): void {
  for (const name of Object.keys(zip.files)) {
    if (!/^word\/(?:document|header\d*|footer\d*)\.xml$/.test(name)) continue;
    const xml = zip.file(name)!.asText();
    if (!xml.includes(HL_OPEN)) continue;
    zip.file(name, xml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, highlightRun));
  }
}

function describeTemplateError(err: unknown): string {
  const e = err as { properties?: { errors?: Array<{ properties?: { explanation?: string } }> } };
  const explanations = e.properties?.errors
    ?.map((inner) => inner.properties?.explanation)
    .filter(Boolean);
  if (explanations?.length) return explanations.join("; ");
  return err instanceof Error ? err.message : String(err);
}

/**
 * ค่าจัดชิดขอบที่ LibreOffice ไม่รู้จัก แล้วตกไปเป็น**ชิดซ้าย**
 *
 * `thaiDistribute` คือปุ่ม "กระจายแบบไทย" ที่ฝ่ายกฎหมายกดจัดเต็มบรรทัดใน Word — ทุกย่อหน้า
 * เนื้อหาของ A0–A4 ถือค่านี้มา ค่า kashida เป็นของที่ Word ทิ้งไว้เมื่อกดจัดเต็มบรรทัดซ้ำ ๆ
 * ใน Word เห็นเต็มบรรทัดทั้งหมด แต่ PDF ที่ออกจากระบบขอบขวาขรุขระ (BDI แจ้ง 2026-09-20 และ
 * อีกครั้ง 2026-10-01 หลังอัปโหลดชุด version_01_25691005 ตรงจาก Word)
 *
 * `both` คือจัดเต็มบรรทัดธรรมดา บรรทัดสุดท้ายของย่อหน้าชิดซ้าย — ตรงกับที่ Word แสดง
 * ไม่ใช้ `distribute` เพราะตัวนั้นยืดบรรทัดสุดท้ายของทุกย่อหน้าออกจนเต็มด้วย
 */
const UNSUPPORTED_JC = /<w:jc w:val="(?:thaiDistribute|lowKashida|mediumKashida|highKashida)"\/>/g;

/**
 * แปลงค่าจัดชิดขอบข้างบนเป็น `both` ก่อนส่งให้ LibreOffice
 *
 * เดิมงานนี้อยู่ที่ docs/tools/normalise-template.py ซึ่งต้องจำไปรันก่อนอัปโหลดทุกครั้ง —
 * ชุด 2026-10-01 ขึ้นระบบโดยไม่ได้ผ่านสคริปต์ และเอกสารที่ระบบสร้างก็กลับไปชิดซ้ายทันที
 * ทำตรงนี้แทนเพราะเป็นทางเดียวที่ทุกเอกสารผ่านก่อนเป็น PDF: template ที่อัปโหลดดิบจาก Word
 * ก็ได้ผลเดียวกัน และเวอร์ชันที่อยู่ในฐานข้อมูลแล้วไม่ต้องอัปโหลดใหม่ ไฟล์ต้นฉบับที่เก็บไว้
 * ไม่ถูกแก้ ฝ่ายกฎหมายดาวน์โหลดไปแก้ต่อใน Word ได้ตามเดิม
 */
export function justifyForLibreOffice(docx: Buffer): Buffer {
  const zip = openDocx(docx);
  let changed = false;
  for (const name of Object.keys(zip.files)) {
    // document / header / footer / styles — ค่านี้อยู่ได้ทั้งในย่อหน้าและใน paragraph style
    if (!/^word\/[^/]+\.xml$/.test(name)) continue;
    const xml = zip.file(name)?.asText() ?? "";
    const fixed = xml.replace(UNSUPPORTED_JC, '<w:jc w:val="both"/>');
    if (fixed !== xml) {
      zip.file(name, fixed);
      changed = true;
    }
  }
  if (!changed) return docx;
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" }) as Buffer;
}

// ---------------------------------------------------------------- จัดรูป template ตอนเผยแพร่

/**
 * ย่อหน้าหนึ่งย่อหน้า — ไม่จับ `<w:p …/>` ที่ปิดในตัว (ย่อหน้าว่าง) ไม่งั้น `.*?` จะกลืนย่อหน้าถัดไปเข้ามาด้วย
 * แล้วการเขียนใหม่จะทิ้งแท็กเปิดที่ปิดในตัวไว้หน้า `</w:p>` กลายเป็น XML ที่ Word เปิดไม่ได้
 * (สคริปต์ Python ต้นทางมีช่องนี้อยู่ แต่ไฟล์ที่เคยผ่านมันไม่มีย่อหน้าว่างแบบนั้นหน้าบรรทัดตัวเลือก)
 */
const PARAGRAPH = /<w:p(?: [^>]*[^/])?>[\s\S]*?<\/w:p>/g;
const TEXT_NODE = /<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g;
const HIGHLIGHT = /<w:highlight w:val="[^"]*"\/>/g;
const TICK_PREFIX = /^\s*(\{\{tick\.[A-Za-z0-9_]+\.[A-Za-z0-9_]+\}\})\s*/;

/** pPr ของรายการตัวเลือก — ตัวเดียวกับที่ docs/tools/build-a4-template.py ทิ้งไว้ในทุกบรรทัดตัวเลือก */
const OPTION_PPR =
  "<w:pPr>" +
  '<w:pStyle w:val="ListParagraph"/>' +
  '<w:ind w:left="1440"/>' +
  "<w:rPr>" +
  '<w:rFonts w:ascii="TH SarabunPSK" w:eastAsia="TH Sarabun PSK" w:hAnsi="TH SarabunPSK" w:cs="TH SarabunPSK"/>' +
  '<w:color w:val="000000" w:themeColor="text1"/>' +
  '<w:sz w:val="32"/><w:szCs w:val="32"/>' +
  "</w:rPr>" +
  "</w:pPr>";

/** เครื่องหมายใน run ของตัวเอง ฟอนต์และขนาดตายตัว — เหตุผลอยู่ใน CLAUDE.md ("The mark gets a `<w:r>` of its own") */
const tickRun = (mark: string) =>
  "<w:r><w:rPr>" +
  '<w:rFonts w:ascii="DejaVu Sans" w:hAnsi="DejaVu Sans" w:cs="DejaVu Sans"/>' +
  '<w:sz w:val="28"/><w:szCs w:val="28"/>' +
  "</w:rPr>" +
  `<w:t xml:space="preserve">${mark} </w:t></w:r>`;

const textRun = (text: string) =>
  "<w:r><w:rPr>" +
  '<w:rFonts w:ascii="TH SarabunPSK" w:eastAsia="TH Sarabun PSK" w:hAnsi="TH SarabunPSK" w:cs="TH SarabunPSK"/>' +
  '<w:color w:val="000000" w:themeColor="text1"/>' +
  '<w:sz w:val="32"/><w:szCs w:val="32"/>' +
  "</w:rPr>" +
  `<w:t xml:space="preserve">${text}</w:t></w:r>`;

export interface NormaliseResult {
  docx: Buffer;
  /** ย่อหน้าตัวเลือก (`{{tick.…}}`) ที่ถูกเขียนใหม่เป็นรูปมาตรฐาน */
  optionParagraphs: number;
  /** ไฮไลต์ที่ถูกลบ */
  highlights: number;
}

/**
 * จัดรูป template ที่ฝ่ายกฎหมายแก้ใน Word ให้เป็นรูปที่ระบบต้องการ — งานของ docs/tools/normalise-template.py ที่ย้ายมาทำ
 * ตอนเผยแพร่ (`publishVersion()`) ไม่ต้องมีใครจำไปรันก่อนอัปโหลดอีก (คำขอจากหน้า /console 2026-10-09: "ดู ux ไม่ดี")
 *
 * สองอย่าง ตามสคริปต์เดิม:
 *   - **ทุกย่อหน้าที่ขึ้นต้นด้วย `{{tick.<ช่อง>.<รหัส>}}`** ถูกเขียนใหม่ทั้งย่อหน้า: pPr ของรายการตัวเลือก + run ของเครื่องหมาย
 *     (DejaVu Sans 14pt — TH SarabunPSK ไม่มี glyph ของ ○ ✔ แล้ว fontconfig เลือกฟอนต์แทนทีละบรรทัด วงกลมจึงโตไม่เท่ากัน)
 *     + run เดียวของข้อความที่เหลือใน TH SarabunPSK 16pt ย่อหน้าอื่นไม่แตะ
 *   - **ไฮไลต์ทั้งไฟล์** ที่ฝ่ายกฎหมายใช้ทำเครื่องหมายตอนร่าง — ไม่งั้นค่าที่ระบบเติมมีแถบเหลืองติดไปบนเอกสารที่ต้องลงนาม
 *
 * การจัดชิดขอบแบบไทย (ขั้นที่สามของสคริปต์) **ไม่ทำที่นี่**: `justifyForLibreOffice()` ทำตอนแปลงเป็น PDF ทุกครั้งอยู่แล้ว
 * และการคง `thaiDistribute` ไว้ในไฟล์ที่เก็บทำให้ฝ่ายกฎหมายดาวน์โหลดไปแก้ต่อใน Word แล้วเห็นแบบที่ตัวเองจัดไว้
 *
 * ทำซ้ำได้: ไฟล์ที่ผ่านแล้ว (หรือผ่านสคริปต์มาแล้ว) ได้ผลเหมือนเดิม ย่อหน้าตัวเลือกถูกเขียนเป็นรูปเดียวกันทุกครั้ง
 * ไฟล์ที่ไม่มีอะไรต้องแก้คืน buffer เดิม — ค่า `content_hash` ของเวอร์ชันจึงไม่เปลี่ยนโดยไม่จำเป็น
 */
export function normaliseTemplate(docx: Buffer): NormaliseResult {
  const zip = openDocx(docx);
  const xml = zip.file("word/document.xml")?.asText();
  if (!xml) return { docx, optionParagraphs: 0, highlights: 0 };

  let optionParagraphs = 0;
  let next = xml.replace(PARAGRAPH, (seg) => {
    // ข้อความตามที่อยู่ใน XML (ยัง escape อยู่) ต่อกันไม่ว่า Word จะผ่าเป็นกี่ run — เขียนกลับไปทั้งที่ยัง escape จึงถูกต้อง
    const text = [...seg.matchAll(TEXT_NODE)].map((m) => m[1]).join("");
    const prefix = TICK_PREFIX.exec(text);
    if (!prefix) return seg;
    optionParagraphs += 1;
    const openTag = seg.slice(0, seg.indexOf(">") + 1);
    return openTag + OPTION_PPR + tickRun(prefix[1]!) + textRun(text.slice(prefix[0].length)) + "</w:p>";
  });
  let highlights = 0;
  next = next.replace(HIGHLIGHT, () => {
    highlights += 1;
    return "";
  });

  if (next === xml) return { docx, optionParagraphs: 0, highlights: 0 };
  zip.file("word/document.xml", next);
  return {
    docx: zip.generate({ type: "nodebuffer", compression: "DEFLATE" }) as Buffer,
    optionParagraphs,
    highlights,
  };
}

/**
 * .docx -> PDF ผ่าน gotenberg
 *
 * ฟอนต์ TH SarabunPSK ถูกฝังไว้ใน image ของ gotenberg ไม่ใช่ในไฟล์ .docx —
 * LibreOffice คำนวณการตัดบรรทัดและการแบ่งหน้าจากฟอนต์ที่ติดตั้งในเครื่อง ถ้าไม่มี
 * มันจะแทนด้วยฟอนต์อื่นแล้วเลย์เอาต์เลื่อนทั้งฉบับ (ดู gotenberg/Dockerfile)
 */
export async function docxToPdf(docx: Buffer, filename: string): Promise<Buffer> {
  docx = justifyForLibreOffice(docx);
  const form = new FormData();
  form.append(
    "files",
    new Blob([new Uint8Array(docx)], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
    // นามสกุลเป็นสิ่งที่ gotenberg ใช้เลือก filter ของ LibreOffice จึงต้องเป็น .docx
    filename.endsWith(".docx") ? filename : `${filename}.docx`,
  );

  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(`${env.gotenberg.url}/forms/libreoffice/convert`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(env.gotenberg.timeoutMs),
    });
  } catch (err) {
    addBreadcrumb("render", `แปลง .docx → PDF — ติดต่อตัวแปลงไม่ได้ (${Date.now() - started} ms)`, false);
    // ไม่มี fallback โดยตั้งใจ — ปล่อย PDF ที่เลย์เอาต์เพี้ยนออกไปให้ลงนาม
    // แย่กว่าบอกตรง ๆ ว่าตัวแปลงเอกสารไม่พร้อม · error ของ fetch ติดไปเป็น cause ให้เห็นว่าต่อไม่ติดหรือหมดเวลา
    throw new DocumentRenderError(
      "converter_unavailable",
      "ตัวแปลงเอกสารเป็น PDF ไม่ตอบสนอง กรุณาลองอีกครั้ง หากยังเป็นเหมือนเดิมโปรดแจ้งผู้ดูแลระบบ",
      503,
      undefined,
      { cause: err },
    );
  }

  if (!res.ok) {
    addBreadcrumb("render", `แปลง .docx → PDF — HTTP ${res.status} (${Date.now() - started} ms)`, false);
    const body = await res.text().catch(() => "");
    throw new DocumentRenderError(
      "conversion_failed",
      `แปลงเอกสารเป็น PDF ไม่สำเร็จ (${res.status}) ${body.slice(0, 300)}`.trim(),
      502,
    );
  }

  addBreadcrumb("render", `แปลง .docx → PDF สำเร็จ (${Date.now() - started} ms)`);
  return Buffer.from(await res.arrayBuffer());
}

/** เติมค่าแล้วแปลงเป็น PDF ในขั้นตอนเดียว — ทางเดินปกติของทุกเอกสารกฎหมาย */
export async function renderTemplateToPdf(
  docx: Buffer,
  values: TemplateValues,
  filename: string,
): Promise<Buffer> {
  return docxToPdf(fillTemplate(docx, values), filename);
}

/** ใช้ตรวจว่าไฟล์ที่อัปโหลดมาเปิดเป็นเอกสาร Word ได้จริง ไม่ใช่แค่มีนามสกุลถูก */
export function assertReadableDocx(docx: Buffer): void {
  const zip = openDocx(docx);
  if (!zip.file("word/document.xml")) {
    throw new DocumentRenderError(
      "not_a_docx",
      "ไฟล์นี้ไม่ใช่เอกสาร Word (.docx) — ไม่พบ word/document.xml ข้างใน",
      400,
      { file: "รองรับเฉพาะไฟล์ .docx" },
    );
  }
}
