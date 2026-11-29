"use client";

import Link from "next/link";

import { useSession, type SessionUser } from "@/components/SessionProvider";

type LockedOrganization = SessionUser["organization"];

/**
 * ข้อความที่ผู้อ่านคนนี้ต้องเห็น — ขึ้นกับบทบาทและด่านที่ล็อกค้างอยู่ (card "แก้คำเตือนเรื่องมีเอกสารกฎหมายเวอร์ชั่นใหม่")
 *
 * - ยังมีเอกสารรอผู้มีอำนาจของหน่วยงาน (`legalLockStage = ORGANIZATION`): ผู้มีอำนาจกดรับทราบเองได้ ไม่ต้องแจ้งใคร
 *   ผู้ประสานงานทำเองไม่ได้ จึงต้องแจ้งผู้มีอำนาจ
 * - ผู้มีอำนาจรับทราบครบแล้ว (`BDI`): หน่วยงานยังล็อกจน BDI อนุมัติ — บอกทั้งสองบทบาทว่ารอ BDI ไม่ใช่ให้ลงนามซ้ำ
 *
 * ไม่มี `legalLockStage` (backend เก่ากว่าหน้าเว็บระหว่าง deploy) = ถือว่ายังรอหน่วยงาน ซึ่งเป็นข้อความเดิม
 * ฝั่ง backend ตอบ 409 `legal_docs_update_required` ด้วยประโยคกลางที่จริงทั้งสองด่าน (lib/legal-reacceptance.ts)
 */
function lockCopy(roles: readonly string[], organization: LockedOrganization) {
  if (organization?.legalLockStage === "BDI") {
    return {
      heading: "รอ BDI อนุมัติเอกสารกฎหมายเวอร์ชันใหม่",
      body: "ผู้มีอำนาจอนุมัติของหน่วยงานรับทราบเอกสารกฎหมายเวอร์ชันใหม่แล้ว หน่วยงานจะทำรายการชุดข้อมูลได้อีกครั้งเมื่อ BDI อนุมัติ ดูสถานะได้ที่หน้า",
    };
  }
  if (roles.includes("ORGANIZATION_APPROVER")) {
    return {
      heading: "มีเอกสารกฎหมายเวอร์ชันใหม่ที่ต้องลงนาม",
      body: "หน่วยงานต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ก่อนจึงจะทำรายการชุดข้อมูลได้ กดรับทราบเอกสารได้ที่หน้า",
    };
  }
  return {
    heading: "มีเอกสารกฎหมายเวอร์ชันใหม่ที่ต้องลงนาม",
    body: "หน่วยงานต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ก่อนจึงจะทำรายการชุดข้อมูลได้ โปรดแจ้งผู้มีอำนาจอนุมัติของหน่วยงานให้เข้าไปอนุมัติที่หน้า",
  };
}

/**
 * "ต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่" — ทุกคนในหน่วยงานเห็น ทรงเดียวกับ `OrganizationFrozenNotice`
 * ถ้อยคำเลือกตามบทบาทของผู้อ่านและด่านที่ค้าง — ดู `lockCopy()`
 */
export function LegalLockNotice({ className = "mb-6" }: { className?: string }) {
  const { user } = useSession();
  const { heading, body } = lockCopy(user?.roles ?? [], user?.organization);
  return (
    <div role="status" className={`${className} rounded-xl border-l-[3px] border-warning bg-warning-bg p-5`}>
      <p className="text-[13px] font-semibold text-warning">{heading}</p>
      <p className="mt-1.5 text-[15px] leading-relaxed text-ink">
        {body}{" "}
        <Link href="/legal-documents" className="font-medium text-navy-700 underline underline-offset-2">
          เอกสารทางกฎหมาย
        </Link>
      </p>
    </div>
  );
}

/** toast ของหน้าแก้ไข/ดูตัวอย่างคำขอที่ถูกพากลับไปหน้ารายละเอียดเพราะหน่วยงานถูกล็อก — กติกาเดียวกับกล่องแจ้ง */
export function legalLockToast(roles: readonly string[], organization: LockedOrganization) {
  return {
    title: "หน่วยงานต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ก่อน จึงแก้ไขคำขอไม่ได้",
    detail: `${lockCopy(roles, organization).body}เอกสารทางกฎหมาย`,
  };
}

export const isLegalLocked = (organization: { accessStatus?: string } | null | undefined) =>
  organization?.accessStatus === "LEGAL_DOCS_UPDATE_REQUIRED";
