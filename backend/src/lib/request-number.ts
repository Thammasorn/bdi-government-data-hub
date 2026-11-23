/**
 * เลขที่อ้างอิงเชิงธุรกิจของแต่ละคำขอและของ dataset
 *
 * รูปแบบ ORG-REG-<ปี ค.ศ.>-<ลำดับ 4 หลัก> มาจากตัวอย่าง payload ใน sheet
 * `signature_confirmation` ("requestNumber": "ORG-REG-2026-0001")
 * ชุด dataset ใช้รูปเดียวกันเพื่อให้อ่านออกว่าเป็นคำขอชนิดไหนตั้งแต่ prefix
 *
 * **ออกเลขจากเลขที่สูงสุดของปีนั้น +1 ไม่ใช่จากจำนวนแถว +1**
 *
 * เดิมนับแถว ซึ่งเท่ากันก็ต่อเมื่อไม่มีแถวไหนหายไปเลย พอมีเส้นทางลบจริง จำนวนแถวก็ต่ำกว่า
 * เลขที่ออกไปแล้ว คำขอใบถัดไปจึงได้เลขที่มีเจ้าของอยู่แล้ว ชน unique แล้วตอบ 409 — และตอบ
 * แบบนั้นตลอดไป เพราะการสร้างที่ล้มไม่ทำให้จำนวนแถวเพิ่มขึ้น
 *
 * เส้นทางที่ลบแถวได้วันนี้เหลือสองทาง และทั้งคู่เป็นของผู้ดูแลระบบ:
 * `DELETE /api/admin/registrations/datasets/:id` (ลบคำขอชุดข้อมูลทั้งใบ) และ
 * `DELETE /api/admin/invitations/:id` (ลบคำขอกับหน่วยงานที่คำเชิญผิดใบสร้างค้างไว้)
 * — ปุ่มของหน่วยงานยกเลิกเสมอตั้งแต่ 2026-09-25 แถวจึงไม่หายไปจากทางนั้นอีก
 *
 * **เลขซ้ำได้ถ้าแถวที่ถูกลบถือเลขสูงสุดของปีนั้น** เพราะฟังก์ชันนี้อ่านเลขสูงสุดของแถวที่
 * **ยังเหลืออยู่** — เป็นแบบนี้มาตั้งแต่ต้นแล้ว ไม่ใช่ของใหม่ และยอมรับไว้โดยรู้ตัว: การลบเป็น
 * คำสั่งของผู้ดูแลระบบที่ต้องพิมพ์เหตุผลกำกับ ไม่ใช่สิ่งที่เกิดเอง ถ้าวันหนึ่งต้องกันจริง
 * ต้องมีตัวนับแยกตาราง ไม่ใช่การอ่านค่าสูงสุดของคอลัมน์
 *
 * ยังชนกันได้ในทางทฤษฎีถ้ามีสองคำขอเกิดพร้อมกันพอดี — คอลัมน์เป็น unique
 * จึงล้มด้วย constraint แทนที่จะออกเลขซ้ำเงียบ ๆ แล้ว retry ได้
 */
import { Prisma, type PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * ปีของเลขคำขอตามเวลาไทย — container เป็น UTC เลขที่ออกช่วง 00:00–07:00 ของวันที่ 1 มกราคมจึงเคยได้ปีเก่า (bug scan ข้อ 23)
 */
const year = () =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Bangkok", year: "numeric" }).format(new Date()));
const serial = (n: number) => String(n).padStart(4, "0");

/**
 * ลำดับถัดไปของ prefix — หาค่ามากที่สุด**เป็นตัวเลข**ในฐานข้อมูล
 *
 * เดิมเรียงด้วย string แล้วอ่านแถวบนสุด ซึ่งถูกเฉพาะเมื่อลำดับมีสี่หลัก: "10000" เรียงอยู่ใต้ "9999" พอเลยหมื่นไปแล้ว
 * ค่าที่อ่านได้จะเป็น 9999 ตลอด เลขถัดไปชน unique ทุกครั้ง (bug scan ข้อ 23) ชื่อตารางและคอลัมน์เป็นค่าคงที่ในไฟล์นี้
 */
async function nextSerial(db: Db, table: string, column: string, prefix: string): Promise<string> {
  // เข้าคิวต่อ prefix จนจบทรานแซกชันของผู้เรียก — สองคำสั่งที่สร้างคำขอ (หรืออนุมัติชุดข้อมูล) พร้อมกันเคยอ่านค่าสูงสุดเดียวกัน
  // แล้วคนที่สองชน unique ได้ 409 "ข้อมูลนี้มีอยู่ในระบบแล้ว" (bug scan ข้อ 24) คนที่สองรอจนคนแรก commit แล้วจึงอ่าน
  // คืนค่าเป็น text — ฟังก์ชันนี้คืน void ซึ่ง Prisma อ่านกลับไม่ได้
  await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${prefix}))::text AS locked`;
  const rows = await db.$queryRaw<Array<{ n: number | null }>>(Prisma.sql`
    SELECT max(substring(${Prisma.raw(column)} from ${prefix.length + 1}::int)::int) AS n
      FROM ${Prisma.raw(table)}
     WHERE left(${Prisma.raw(column)}, ${prefix.length}::int) = ${prefix}
       AND substring(${Prisma.raw(column)} from ${prefix.length + 1}::int) ~ '^[0-9]{1,9}$'
  `);
  return `${prefix}${serial((rows[0]?.n ?? 0) + 1)}`;
}

export async function nextOrganizationRequestNumber(db: Db): Promise<string> {
  return nextSerial(db, "organization.organization_registration_request", "request_number", `ORG-REG-${year()}-`);
}

export async function nextDatasetRequestNumber(db: Db): Promise<string> {
  return nextSerial(db, "dataset.dataset_registration_request", "request_number", `DS-REG-${year()}-`);
}

/** ORG-REP-<ปี ค.ศ.>-<ลำดับ 4 หลัก> — คำขอเปลี่ยนแปลงผู้แทนหน่วยงาน */
export async function nextRepresentativeChangeNumber(db: Db): Promise<string> {
  return nextSerial(db, "organization.representative_change_request", "request_number", `ORG-REP-${year()}-`);
}

/** dataset_code — sheet `dataset` เรียกว่า "Unique business identifier" */
export async function nextDatasetCode(db: Db): Promise<string> {
  return nextSerial(db, "dataset.dataset", "dataset_code", `DS-${year()}-`);
}

/**
 * organization_code — sheet ถามคำถามนี้ไว้เอง ("ปรึกษาพี่แก้ว มีรหัสหน่วยงานไหม ??")
 * ระหว่างรอคำตอบระบบออกให้เองในรูป ORG-<ปี>-<ลำดับ>
 * ถ้าได้รหัสราชการจริงมาแล้ว ให้รับค่าจากผู้ใช้แทนการ generate
 */
export async function nextOrganizationCode(db: Db): Promise<string> {
  const prefix = `ORG-${year()}-`;
  /**
   * ตัวเดียวในไฟล์นี้ที่ไม่ได้อ่านแค่แถวบนสุด — `organization_code` เป็นค่าที่ผู้ดูแล
   * ระบบกรอกเองได้ (`POST /api/admin/organizations` รับรหัสมา ไม่ได้ generate ให้)
   * รหัสอย่าง ORG-2026-NSO จึงมีได้จริง และมันเรียงอยู่**เหนือ**ตัวเลขทุกตัว
   * การอ่านแถวบนสุดแถวเดียวจะได้ NaN แล้วถอยไปเริ่มที่ 0001 ใหม่ทั้งที่มีคนใช้อยู่
   * หน่วยงานมีไม่กี่สิบแถวต่อปี การอ่านทั้งคอลัมน์ที่ขึ้นต้นด้วย prefix จึงถูกกว่าความเสี่ยง
   */
  const codes = await db.organization.findMany({
    where: { organizationCode: { startsWith: prefix } },
    select: { organizationCode: true },
  });
  const highest = codes
    .map((o) => Number.parseInt(o.organizationCode.slice(prefix.length), 10))
    .filter((n) => Number.isInteger(n))
    .reduce((a, b) => Math.max(a, b), 0);
  return `${prefix}${serial(highest + 1)}`;
}
