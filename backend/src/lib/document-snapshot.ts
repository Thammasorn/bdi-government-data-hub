/**
 * ค่าของเอกสารที่ลงนามแล้ว (`legal.document_snapshot`) — เอกสารที่ลงนามแล้วพิมพ์จากที่นี่ ไม่อ่านข้อมูลปัจจุบัน
 *
 * กติกา (card "[Enhance] Legal Document Management" 2026-11-23, กรณีทดสอบชุด J ใน docs/26): PDF ของเวอร์ชันที่ลงนามแล้ว
 * เปิดเมื่อไรก็ได้เนื้อหาเดิมทุกช่อง — ชื่อหน่วยงาน ที่อยู่ ผู้มีอำนาจ ตำแหน่ง วันที่ลงนาม ผู้อนุมัติ BDI — ยกเว้นบรรทัด
 * "พิมพ์จากระบบโดย … เมื่อ …" (ของคนที่เปิด) และช่องของเวอร์ชัน (มาจากแถวเวอร์ชันซึ่งไม่เปลี่ยนหลังเผยแพร่)
 *
 * เขียนทุกครั้งที่ลงนาม หนึ่งแถวต่อ (ด่านที่ลงนาม, เวอร์ชันเอกสาร):
 *   - ผู้มีอำนาจของหน่วยงานลงนาม → ค่าทั้งฉบับ ณ ตอนนั้น (สิ่งที่เขาเห็นในกล่องลงนาม) + ลายมือชื่อของเขา
 *   - BDI อนุมัติ → ค่าที่หน่วยงานลงนามไว้ + ลายมือชื่อ BDI (BDI อนุมัติสิ่งที่หน่วยงานลงนาม แม้ข้อมูลเปลี่ยนระหว่างรอ)
 * อ่าน: แถวล่าสุดของเวอร์ชันนั้นในรอบที่ยังมีผล — ยังไม่มีใครลงนามจึง render สดจากข้อมูลปัจจุบัน
 *
 * งานของคำขอ (ลงทะเบียนหน่วยงาน · ลงทะเบียนชุดข้อมูล) ที่ถูกส่งกลับ/รีเซ็ต/ย้อนเพราะเอกสารเปลี่ยน: แถวของรอบที่ถูกยกเลิก
 * ไม่นับ (กติกาเดียวกับ `skippedDocumentCodes()` ใน lib/legal.ts) เพราะเอกสารกลับไปเป็นร่างที่หน่วยงานกำลังแก้
 * งานลงนามเวอร์ชันใหม่ (ORGANIZATION_LEGAL_APPROVAL) ไม่มีการส่งกลับ — งานที่ถูกยกเลิกยังแสดงสิ่งที่หน่วยงานลงนามไว้
 */
import { ReviewResult, ReviewTaskStatus, SubjectType, type Prisma, type PrismaClient } from "@prisma/client";

import type { TemplateValues } from "./document-render.js";
import { UNFROZEN_VALUE_KEYS } from "./legal-values.js";

type Db = PrismaClient | Prisma.TransactionClient;

export type SnapshotSubject = { subjectType: SubjectType; subjectId: string };

/** ตัดช่องที่ไม่ถูกเก็บออก (บรรทัดพิมพ์ · ช่องของเวอร์ชัน) */
export function snapshotOf(values: TemplateValues | Record<string, string>): TemplateValues {
  return Object.fromEntries(Object.entries(values).filter(([key]) => !UNFROZEN_VALUE_KEYS.has(key))) as TemplateValues;
}

/** ค่าที่เก็บไว้ตอนลงนามของเวอร์ชันนี้ — null = ยังไม่มีใครลงนามเวอร์ชันนี้ในรอบที่ยังมีผล */
export async function snapshotValuesFor(db: Db, subject: SnapshotSubject, versionId: string): Promise<TemplateValues | null> {
  const rows = await db.documentSnapshot.findMany({
    where: { subjectType: subject.subjectType, subjectId: subject.subjectId, templateVersionId: versionId },
    orderBy: { createdAt: "desc" },
    select: { snapshotData: true, reviewTask: { select: { sequenceNumber: true } } },
  });
  if (rows.length === 0) return null;
  const lastVoid =
    subject.subjectType === SubjectType.ORGANIZATION_LEGAL_APPROVAL
      ? null
      : await db.reviewTask.findFirst({
          where: {
            subjectType: subject.subjectType,
            subjectId: subject.subjectId,
            OR: [{ result: ReviewResult.RETURNED }, { status: ReviewTaskStatus.CANCELLED }],
          },
          orderBy: { sequenceNumber: "desc" },
          select: { sequenceNumber: true },
        });
  const live = rows.find((r) => !lastVoid || r.reviewTask.sequenceNumber > lastVoid.sequenceNumber);
  const data = live?.snapshotData;
  return data && typeof data === "object" && !Array.isArray(data) ? (data as TemplateValues) : null;
}

/**
 * เก็บค่าของเอกสารทุกเวอร์ชันที่ลงนามในด่านนี้ — เรียกใน transaction เดียวกับที่เขียนแถวลงนาม
 *
 * `valuesFor` คืนค่าของเวอร์ชันหนึ่ง (ทุกเวอร์ชันของคำขอเดียวกันได้ค่าชุดเดียวกัน ต่างกันแค่ช่องของเวอร์ชันซึ่งไม่ถูกเก็บ)
 */
export async function saveSnapshots(
  db: Db,
  params: {
    subject: SnapshotSubject;
    reviewTaskId: string;
    versionIds: string[];
    actorId: string;
    valuesFor: (versionId: string) => Promise<TemplateValues | null>;
  },
): Promise<void> {
  if (params.versionIds.length === 0) return;
  const versions = await db.legalDocumentVersion.findMany({
    where: { id: { in: params.versionIds } },
    select: { id: true, legalDocument: { select: { documentCode: true } } },
  });
  const data: Prisma.DocumentSnapshotCreateManyInput[] = [];
  for (const version of versions) {
    const values = await params.valuesFor(version.id);
    if (!values) continue;
    data.push({
      subjectType: params.subject.subjectType,
      subjectId: params.subject.subjectId,
      documentType: version.legalDocument.documentCode,
      templateVersionId: version.id,
      snapshotData: snapshotOf(values) as Prisma.InputJsonValue,
      reviewTaskId: params.reviewTaskId,
      createdBy: params.actorId,
    });
  }
  if (data.length > 0) await db.documentSnapshot.createMany({ data, skipDuplicates: true });
}
