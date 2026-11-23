"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { LegalLockNotice, isLegalLocked } from "@/components/legal/LegalLockNotice";
import { LegalDocumentsCard, useLegalDocuments } from "@/components/organization/LegalDocuments";
import { SigningDialog } from "@/components/organization/SigningDialog";
import { Timeline } from "@/components/organization/Timeline";
import { ApprovalSteps } from "@/components/review/ApprovalSteps";
import { OrganizationFrozenNotice } from "@/components/review/OrganizationFrozenNotice";
import { RequestMovedNotice } from "@/components/review/RequestMovedNotice";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader, StatusBadge } from "@/components/ui/Card";
import { TextAreaField } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/components/ui/Toast";
import { api, ApiError } from "@/lib/api";
import { useRequireAuth } from "@/lib/require-auth";
import { formatThaiDate, isOrganizationFrozen } from "@/lib/status";
import { useOrganizationRegistration } from "@/lib/use-organization-registration";
import { describeState, movedMessage, useRequestWatch } from "@/lib/use-request-watch";
import {
  ATTACHMENT_LABELS,
  fullName,
  phoneWithExtension,
  sortAttachments,
  type Organization,
} from "@/lib/types";

/** ผู้ใช้ปัจจุบันตัดสินใจกับคำขอนี้ได้หรือไม่ ขึ้นกับสถานะ + role */
/**
 * ชนิดถูกประกาศไว้ตรง ๆ ไม่ปล่อยให้ TypeScript อนุมานจาก branch ที่คืนคนละรูป —
 * ทุก branch คืน object คนละชุดคีย์ การเพิ่มคีย์ใหม่ให้ branch เดียวจะทำให้ union
 * เปลี่ยนรูปและที่เรียกใช้พังเป็นแถบโดยที่ไม่มีอะไรบอกว่าเพราะอะไร
 */
interface Ability {
  can: boolean;
  approveLabel?: string;
  hint?: string;
  signing?: boolean;
  perDocument?: boolean;
  /** หัวข้อของการ์ด — ค่าปริยายคือ "รอการพิจารณาของคุณ" ซึ่งไม่จริงสำหรับ recall */
  title?: string;
  /** ผู้ประสานงานของ BDI ปลดคำขอที่ค้าง — ปุ่มเดียว ไม่มีอนุมัติ ไม่มีส่งกลับแก้ไขตามปกติ */
  recall?: boolean;
  /** ปุ่มนั้นกดไม่ได้ และนี่คือเหตุผลที่ API ให้มา — `hint` ถูกแทนด้วยข้อความนี้ */
  blocked?: string | null;
}

function decideAbility(org: Organization, roles: string[]): Ability {
  switch (org.currentTaskType) {
    case "BDI_OFFICER_REVIEW":
      return roles.includes("BDI_OFFICER")
        ? { can: true, approveLabel: "ผ่านการตรวจสอบ", hint: "ตรวจสอบข้อมูลและเอกสารก่อนส่งให้ผู้มีอำนาจอนุมัติของหน่วยงาน" }
        : { can: false };
    /**
     * สองด่านนี้อนุมัติด้วยการลงนามบนเอกสาร ปุ่มจึงเปิด SigningDialog ไม่ใช่ modal ยืนยันสั้น ๆ
     * `signing` บอกว่าต้องเดินขั้นตอนลงนาม และ `perDocument` บอกว่าต้องขึ้นเอกสารทีละฉบับ
     * ให้กดเห็นชอบก่อนหรือไม่ — การ์ดข้อ 4 เขียนไว้ว่าฝ่าย BDI "ไม่ต้องมีขึ้น เห็นชอบ ทีละเอกสาร"
     */
    /**
     * ตัดสินจาก role เท่านั้น ไม่ใช่จากอีเมลที่กรอกไว้ในช่องผู้มีอำนาจฯ (2026-09-03)
     *
     * ของเดิมเทียบ `signatoryEmail` กับอีเมลของผู้ใช้ ซึ่งทำให้ผู้ดำเนินการที่กรอกอีเมล
     * ตัวเองลงไป เห็นปุ่มลงนามบนคำขอที่ตัวเองนำส่ง — `POST /:id/review` ฝั่ง backend
     * ตัดทางนั้นทิ้งแล้ว ถ้าที่นี่ไม่ตัดตาม ปุ่มจะขึ้นแล้วกดไปเจอ 403
     */
    case "ORGANIZATION_APPROVAL":
      if (roles.includes("ORGANIZATION_APPROVER")) {
        return {
          can: true,
          approveLabel: "อนุมัติ",
          hint: "โปรดตรวจสอบเอกสารในฐานะผู้มีอำนาจอนุมัติของหน่วยงาน แล้วลงนามอิเล็กทรอนิกส์",
          signing: true,
          perDocument: true,
        };
      }
      /**
       * ผู้ประสานงานของ BDI ไม่ได้ถือด่านนี้ และไม่ได้อนุมัติแทนใครได้ — แต่เป็นคนเดียวที่ปลด
       * คำขอซึ่งค้างอยู่กับผู้ที่ถูกเชิญและเข้าระบบไม่ได้ ปุ่มจึงมีทางเดียวคือยกเลิกผลการ
       * ตรวจสอบของตัวเอง
       *
       * **การ์ดยังขึ้นเสมอ ปุ่มต่างหากที่ดับ** เงื่อนไขว่ากดได้ไหมอยู่ฝั่ง API ที่เดียว
       * (`recallRefusal()`) และเดินทางมาเป็น `recallBlockedReason` — ที่นี่ไม่ตัดสินซ้ำ
       * เดิมปุ่มกดได้เสมอแล้วค่อยเด้ง toast ว่าทำไมไม่ได้ ซึ่งอ่านเหมือนระบบพัง ทั้งที่เป็น
       * กฎที่ตั้งใจ ตอนนี้เหตุผลอยู่บนการ์ดตั้งแต่แรกแทนคำชี้แจงที่ทำไม่ได้จริง — ปุ่มไม่ได้
       * หายไปเฉย ๆ ซึ่งเป็นสิ่งที่ต้องเลี่ยงมาแต่แรก
       */
      if (roles.includes("BDI_OFFICER")) {
        const blocked = org.recallBlockedReason;
        return {
          can: true,
          recall: true,
          blocked,
          title: "คำขอรอผู้มีอำนาจอนุมัติของหน่วยงาน",
          hint:
            blocked ??
            "ถ้าข้อมูลผู้มีอำนาจอนุมัติผิดจนคำเชิญไปไม่ถึง ยกเลิกผลการตรวจสอบเพื่อส่งกลับให้หน่วยงานแก้ไขได้",
        };
      }
      return { can: false };
    case "BDI_FINAL_APPROVAL":
      return roles.includes("BDI_FINAL_APPROVER")
        ? {
            can: true,
            approveLabel: "อนุมัติ",
            hint: "ขั้นตอนสุดท้าย เมื่อลงนามแล้วหน่วยงานจะเปิดใช้งานทันที",
            signing: true,
            perDocument: false,
          }
        : { can: false };
    default:
      return { can: false };
  }
}

export function OrganizationDetailView({ id, backHref }: { id: string; backHref?: string }) {
  const { user, ready } = useRequireAuth();
  const { show } = useToast();
  const router = useRouter();

  const [org, setOrg] = useState<Organization | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [modal, setModal] = useState<null | "approve" | "revise" | "sign" | "recall">(null);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  /** ประกาศว่าคำขอเดินไปแล้วระหว่างที่หน้านี้เปิดค้างอยู่ — ค้างไว้จนกว่าผู้ใช้จะกดรับทราบ */
  const [movedNotice, setMovedNotice] = useState<string | null>(null);
  const { start: startRegistration, starting } = useOrganizationRegistration();
  /**
   * ผูกกับ `org.id` ไม่ใช่ `id` บน URL
   *
   * พารามิเตอร์บน URL รับได้ทั้ง id ของคำขอและของหน่วยงาน — เมนู "หน่วยงานของฉัน"
   * ส่ง id ของหน่วยงานมา เหมือนที่ act() เตือนไว้ข้างล่าง ค่าที่โหลดมาแล้วเป็น id ของ
   * คำขอเสมอ ไม่ว่าจะเข้าหน้านี้มาทางไหน
   */
  const {
    documents: legalDocuments,
    notApplicable: skippedDocuments,
    error: legalDocumentsError,
    reload: reloadLegalDocuments,
  } = useLegalDocuments(org?.id ?? null);
  /** ขยับทุกครั้งที่โหลดเอกสารใหม่ — ใช้ทำลาย cache ของ iframe ที่ฝัง PDF ไว้ */
  const [documentRound, setDocumentRound] = useState(0);

  const load = () =>
    api
      .get<{ organization: Organization }>(`/api/organizations/${id}`)
      .then((d) => setOrg(d.organization))
      .catch((err) => {
        // 404 = ไม่มีหน่วยงานนี้ หรือไม่มีสิทธิ์เห็น — ปล่อยค้างที่ spinner
        // ผู้ใช้จะนึกว่าระบบแฮงก์
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
          return;
        }
        // 401 = session หมดอายุระหว่างเปิดหน้าค้างไว้ useRequireAuth กำลังพาไป
        // หน้าล็อกอินอยู่แล้ว เตือนซ้ำจะได้ทั้ง toast แดงและการเด้งหน้าพร้อมกัน
        if (err instanceof ApiError && err.status === 401) return;
        show({ tone: "error", title: "โหลดข้อมูลไม่สำเร็จ" });
      });

  useEffect(() => {
    // รอให้รู้ผลของ session ก่อน ยิงตอนยังไม่ล็อกอินได้แค่ 401
    if (!ready) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, ready]);

  /**
   * โหลดใหม่ให้ครบทั้งหน้า
   *
   * สามอย่างนี้ต้องไปด้วยกันเสมอ — `load()` ไม่แตะเอกสารกฎหมายซึ่งมี state ของตัวเอง และ
   * `documentRound` คือตัวทำลาย cache ของ iframe ที่ฝัง PDF ไว้ (URL ของ A0 ไม่เปลี่ยนแม้
   * ไฟล์จะถูกสร้างใหม่หลังมีคนลงนาม)
   */
  const reloadAll = () => {
    void load();
    reloadLegalDocuments();
    setDocumentRound((r) => r + 1);
  };

  /**
   * คำขอเดินไปแล้ว — ไม่ว่าจะรู้จากการ poll หรือจาก 409 ตอนกดปุ่ม ก็ลงทางเดียวกัน
   *
   * ปิด modal ที่ค้างอยู่ แต่ **ไม่ล้าง `note` ที่พิมพ์ไว้** เปิดใหม่แล้วข้อความยังอยู่ครบ —
   * การกลืนสิ่งที่ผู้ใช้พิมพ์ไปทั้งย่อหน้าเพราะคนอื่นกดปุ่มก่อนเป็นการลงโทษผิดคน
   */
  const handleMoved = (message: string) => {
    setModal(null);
    setMovedNotice(message);
    reloadAll();
  };

  useRequestWatch({
    kind: "organizations",
    // `org.id` เสมอ — พารามิเตอร์บน URL เป็น id ของหน่วยงานได้ ซึ่ง /state ไม่รับ
    requestId: org?.id ?? null,
    current: org
      ? { status: org.status, currentTaskType: org.currentTaskType, stateVersion: org.stateVersion }
      : null,
    onChanged: (next) => handleMoved(describeState(next)),
  });

  if (notFound) {
    /**
     * เมนู "หน่วยงานของฉัน" ประกอบ URL จาก id ของหน่วยงาน ซึ่งยังไม่มีคำขอจดทะเบียน
     * ผูกอยู่เลยถ้าเจ้าหน้าที่เพิ่งสร้างหน่วยงานไว้ให้ — นั่นไม่ใช่ "ไม่พบ" แต่คือ
     * "ยังไม่ได้เริ่มกรอก" และเป็นจุดเริ่มต้นของเส้นทาง B พอดี
     */
    const ownOrganization = !!user?.organizationId && user.organizationId === id;
    if (ownOrganization) {
      return (
        <div className="mx-auto max-w-2xl px-4 py-20 text-center sm:px-6">
          <h1 className="text-[26px] font-semibold text-navy-800">ลงทะเบียนหน่วยงาน</h1>
          <p className="mx-auto mt-3 max-w-md text-[15px] leading-relaxed text-ink-muted">
            ดำเนินการสร้างคำขอลงทะเบียนหน่วยงาน {user?.organization?.name ?? "หน่วยงานของคุณ"} เพื่อใช้งานระบบ
          </p>
          <Button size="lg" className="mt-8" loading={starting} onClick={startRegistration}>
            กรอกแบบฟอร์มลงทะเบียนหน่วยงาน
          </Button>
        </div>
      );
    }

    return (
      <div className="mx-auto max-w-2xl px-4 py-20 text-center sm:px-6">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-navy-50">
          <svg
            viewBox="0 0 24 24"
            className="h-6 w-6 text-navy-400"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v5M12 16h.01" strokeLinecap="round" />
          </svg>
        </div>
        <h1 className="mt-4 text-xl font-semibold text-navy-800">ไม่พบหน่วยงานนี้</h1>
        <p className="mx-auto mt-2 max-w-md text-[15px] leading-relaxed text-ink-muted">
          หน่วยงานอาจถูกลบไปแล้ว หรือคุณไม่มีสิทธิ์เข้าถึงหน่วยงานนี้
        </p>
        {backHref ? (
          <Link
            href={backHref}
            className="mt-6 inline-block rounded-full border border-line px-5 py-2.5 text-sm font-medium text-navy-800 transition-colors hover:bg-navy-50"
          >
            กลับไปที่รายการ
          </Link>
        ) : null}
      </div>
    );
  }

  if (!org || !user) return <Spinner />;

  /**
   * หน่วยงานถูกระงับหรือยุติ — คำขอแช่แข็งที่ขั้นเดิม ไม่มีปุ่มไหนเปลี่ยนมันได้ (backend ตอบ 409 อยู่แล้ว)
   * ซ่อนทุกปุ่มแทนที่จะปล่อยให้กดแล้วเจอ error แล้วบอกเหตุผลด้วย banner ข้อความเดียวกับที่ API ตอบ
   */
  const frozen = isOrganizationFrozen(org.organizationStatus);
  const ability: Ability = frozen ? { can: false } : decideAbility(org, user.roles);
  const supporting = sortAttachments(org.attachments.filter((a) => a.kind !== "GENERATED_FORM"));
  /**
   * ผู้ประสานงานของหน่วยงานเจ้าของคำขอ — คนที่แก้และนำส่งคำขอใบนี้ได้ และเห็นการ์ดชุดข้อมูล
   *
   * เป็นสำเนาของ `canEdit()` ใน `backend/src/routes/organizations.ts`: **คำขอเป็นของหน่วยงาน
   * ไม่ใช่ของคนที่กดสร้าง** ปุ่มเข้าฟอร์มเคยเทียบ `org.createdBy` กับผู้ใช้ ผู้ประสานงานที่
   * ไม่ได้เป็นคนเปิดฉบับร่าง (เช่นคนที่รับช่วงต่อจากคนเดิม) จึงแก้ได้ตาม API แต่ไม่มีปุ่มให้กด
   * — เข้าฟอร์มได้ทางเดียวคือปุ่มบนหน้าแรก (การ์ด "เพิ่มปุ่มกรอกแบบฟอร์มลงทะเบียนหน่วยงาน
   * ในเมนูคำขอลงทะเบียนหน่วยงาน", 2026-10-31)
   *
   * เทียบกับ `org.organizationId` ไม่ใช่ `org.id` — `org.id` คือ id ของคำขอ การ์ด
   * "ลงทะเบียนชุดข้อมูล" จึงเคยไม่ขึ้นให้ผู้ใช้หน่วยงานเห็นเลย
   */
  const isMember =
    user.roles.includes("ORGANIZATION_USER") && user.organizationId === org.organizationId;
  /** ฉบับร่างที่ผู้ใช้คนนี้กรอกต่อได้ — ทั้งปุ่มบนหัวหน้าและการ์ดฉบับร่างขึ้นตามค่านี้ */
  const draftEditable = org.status === "DRAFT" && isMember && !frozen;
  /**
   * การ์ด "ลงทะเบียนชุดข้อมูล" ขึ้นเฉพาะเมื่อหน่วยงานเปิดใช้งานแล้ว
   *
   * ระหว่างที่คำขอยังเดินเส้นทาง B อยู่ การ์ดกดไม่ได้อยู่แล้ว และเหตุผลที่มันบอก
   * ("หน่วยงานของคุณต้องผ่านการอนุมัติและเปิดใช้งานก่อน…") คือเรื่องเดียวกับที่ badge
   * สถานะและการ์ด "ฉบับร่าง — ยังไม่ได้นำส่ง" ด้านบนบอกไปแล้ว — เป็นการพูดซ้ำครั้งที่สาม
   * ที่ดันงานจริงของผู้ใช้ให้จมลงไป หน้าแรกยุบครึ่งล่างทิ้งด้วยเหตุผลเดียวกัน (app/page.tsx)
   *
   * เทียบกับสถานะของ **หน่วยงาน** ไม่ใช่ของคำขอ เพราะหน่วยงานเปิดใช้งานตอนผ่าน
   * BDI_FINAL_APPROVAL ซึ่งเป็นเส้นเดียวกับที่ backend ใช้ตัดสิน eligibility
   * พอ ACTIVE แล้วการ์ดขึ้นเสมอ รวมถึงตอนที่ยังติดเงื่อนไขอื่น เช่นหน่วยงานยังไม่มี
   * ผู้มีอำนาจกระทำการแทนที่เปิดใช้งานบัญชี — เงื่อนไขนั้นมองไม่เห็นจากหน้านี้ จึงต้องบอก
   */
  const organizationActive = user.organization?.status === "ACTIVE";
  // "ขอให้ปรับปรุง" = review_task ที่ปิดด้วย result = RETURNED (เหมือนฝั่งชุดข้อมูล)
  const lastRevision = [...org.events].reverse().find((e) => e.result === "RETURNED");

  const act = async (action: "approve" | "request_revision" | "recall") => {
    if (action !== "approve" && note.trim().length < 10) {
      setNoteError("กรุณาระบุสิ่งที่ต้องแก้ไขอย่างน้อย 10 ตัวอักษร");
      return;
    }
    setBusy(true);
    try {
      // `org.id` ไม่ใช่ `id` — พารามิเตอร์บน URL รับได้ทั้ง id ของคำขอและของหน่วยงาน
      // (เมนู "หน่วยงานของฉัน" ส่ง id ของหน่วยงานมา) แต่ `/review` รับเฉพาะ id ของคำขอ
      // ใช้ค่าที่โหลดมาแล้วจึงถูกเสมอ ไม่ว่าจะเข้าหน้านี้มาทางไหน
      await api.post(`/api/organizations/${org.id}/review`, {
        action,
        // หน้าที่เปิดค้างไว้ตั้งแต่รอบก่อนต้องไม่อนุมัติเนื้อหาของรอบใหม่ — server เทียบค่านี้กับสถานะปัจจุบัน (bug scan ข้อ 9)
        stateVersion: org.stateVersion,
        note: note.trim() || undefined,
      });
      show({
        tone: "success",
        title:
          action === "approve"
            ? "ดำเนินการเรียบร้อย"
            : action === "recall"
              ? "ยกเลิกผลการตรวจสอบแล้ว"
              : "ส่งกลับให้แก้ไขแล้ว",
        detail:
          action === "recall"
            ? "คำเชิญเดิมถูกยกเลิก และคำขอกลับไปให้ผู้ดำเนินการของหน่วยงานแก้ไขแล้ว"
            : "ระบบแจ้งผู้เกี่ยวข้องทางอีเมลแล้ว",
      });
      setModal(null);
      setNote("");
      await load();
    } catch (err) {
      /**
       * "คนอื่นทำไปก่อนแล้ว" ไม่ใช่ความล้มเหลวของผู้ใช้คนนี้ — เป็นผลปกติของการที่ทุกคนที่ถือ
       * role เดียวกันกดได้ จึงบอกด้วยประกาศที่ค้างไว้พร้อมข้อมูลที่โหลดใหม่แล้ว ไม่ใช่ toast
       * แดงที่หายไปใน 6 วินาทีโดยที่ปุ่มยังตั้งอยู่เหมือนเดิม
       */
      const moved = movedMessage(err);
      if (moved) {
        handleMoved(moved);
        return;
      }
      show({
        tone: "error",
        title: "ดำเนินการไม่สำเร็จ",
        detail: err instanceof ApiError ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      {backHref ? (
        <Link href={backHref} className="text-sm font-medium text-navy-700 hover:underline">
          ← กลับไปที่รายการ
        </Link>
      ) : null}

      <header className="mb-7 mt-4 flex flex-wrap items-start justify-between gap-4">
        {/* ชื่อผู้ยื่นและอีเมลอยู่ในการ์ด "ผู้ประสานงานของหน่วยงาน" ด้านล่างอยู่แล้ว บรรทัดนี้พูดซ้ำ */}
        <div className="min-w-0">
          <h1 className="break-words text-[26px] font-semibold text-navy-800">{org.name}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge
            status={org.status}
            currentTaskType={org.currentTaskType}
            waitingLabel={org.progress?.currentStep?.waitingLabel}
          />
          {/* ปุ่มเดียวกับบนหน้าแรก ชื่อเดียวกัน วางข้าง badge "ฉบับร่าง" ตามที่การ์ดขอ
              — `org.id` ไม่ใช่ `id` บน URL เพราะเมนูส่ง id ของหน่วยงานมา (ดู act() ข้างบน) */}
          {draftEditable ? (
            <Button size="sm" onClick={() => router.push(`/organizations/${org.id}/edit`)}>
              กรอกแบบฟอร์มลงทะเบียนหน่วยงาน
            </Button>
          ) : null}
        </div>
      </header>

      {frozen ? <OrganizationFrozenNotice status={org.organizationStatus} /> : null}

      {/* ฉบับร่างที่ยังไม่ได้นำส่ง — บอกว่าต้องทำอะไรต่อ ส่วนปุ่มเข้าฟอร์มอยู่บนหัวหน้า
          ข้าง badge แล้ว การ์ดนี้จึงไม่มีปุ่มของตัวเอง ให้มีทางเข้าทางเดียว */}
      {draftEditable ? (
        <Card className="mb-6 border-l-[3px] border-l-coral-500">
          <div className="p-6">
            <p className="font-medium text-navy-800">ฉบับร่าง — ยังไม่ได้นำส่ง</p>
            <p className="mt-0.5 text-sm text-ink-muted">
              กรอกให้ครบแล้วกด &ldquo;ตรวจสอบข้อมูล&rdquo; เพื่อนำส่งให้ BDI ตรวจสอบ
            </p>
          </div>
        </Card>
      ) : null}

      {/* BDI เผยแพร่เอกสารกฎหมายเวอร์ชันใหม่หลังผู้มีอำนาจอนุมัติแล้ว — คำขอกลับมาที่ผู้มีอำนาจของหน่วยงาน (lib/legal-reacceptance.ts) */}
      {org.legalDocsChanged ? (
        <div role="status" className="mb-6 rounded-xl border-l-[3px] border-warning bg-warning-bg p-5">
          <p className="text-[13px] font-semibold text-warning">เอกสารมีการเปลี่ยนแปลง ต้องอนุมัติใหม่อีกครั้ง</p>
          <p className="mt-1.5 text-[15px] leading-relaxed text-ink">
            BDI เผยแพร่เอกสารกฎหมายเวอร์ชันใหม่ระหว่างที่คำขอนี้รอการอนุมัติ ผู้มีอำนาจอนุมัติของหน่วยงานต้องอนุมัติคำขออีกครั้งด้วยเอกสารเวอร์ชันใหม่
          </p>
        </div>
      ) : null}

      {movedNotice ? (
        <RequestMovedNotice message={movedNotice} onDismiss={() => setMovedNotice(null)} />
      ) : null}

      {org.status === "RETURNED" && org.revisionNote ? (
        <div className="mb-6 rounded-xl border-l-[3px] border-danger bg-danger-bg p-5">
          <p className="text-[13px] font-semibold text-danger">สิ่งที่ต้องแก้ไข</p>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-ink">{org.revisionNote}</p>
          {/* บอกให้ครบว่าแก้เรื่องอะไร **โดยใคร เมื่อไหร่** เหมือนฝั่งชุดข้อมูล
              — ข้อความล้วนไม่พอเมื่อคำขอถูกส่งกลับหลายรอบจากคนละด่าน */}
          {lastRevision ? (
            <p className="mt-2 text-[13px] text-ink-muted">
              โดย {lastRevision.actor ? lastRevision.actor.name : "ระบบ"} ·{" "}
              {formatThaiDate(lastRevision.completedAt ?? lastRevision.createdAt)}
            </p>
          ) : null}
          {isMember && !frozen ? (
            <Button size="sm" className="mt-4" onClick={() => router.push(`/organizations/${org.id}/edit`)}>
              แก้ไขข้อมูล
            </Button>
          ) : null}
        </div>
      ) : null}

      {ability.can ? (
        <Card className="mb-6 border-l-[3px] border-l-coral-500">
          <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-navy-800">{ability.title ?? "รอการพิจารณาของคุณ"}</p>
              <p className="mt-0.5 text-sm text-ink-muted">{ability.hint}</p>
            </div>
            <div className="flex shrink-0 gap-3">
              {ability.recall ? (
                <Button
                  variant="secondary"
                  disabled={Boolean(ability.blocked)}
                  onClick={() => setModal("recall")}
                >
                  ยกเลิกผลการตรวจสอบ
                </Button>
              ) : (
                <>
                  <Button variant="secondary" onClick={() => setModal("revise")}>
                    ส่งกลับแก้ไข
                  </Button>
                  <Button onClick={() => setModal(ability.signing ? "sign" : "approve")}>
                    {ability.approveLabel}
                  </Button>
                </>
              )}
            </div>
          </div>
        </Card>
      ) : null}

      {/* ล็อกเพราะต้องลงนามเอกสารเวอร์ชันใหม่ — กล่องสีเหลืองตัวเดียวกับหน้าแรกแทนการ์ดที่ปุ่มกดไม่ได้ (feedback 2026-11-22) */}
      {isMember && organizationActive ? (
        isLegalLocked(user.organization) ? <LegalLockNotice /> : <DatasetEntryCard />
      ) : null}

      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader tag="ส่วนที่ 1" title="ข้อมูลหน่วยงาน" />
          <Rows
            rows={[
              /* รหัสหน่วยงานมาก่อนชื่อ เหมือนลำดับช่องในฟอร์ม — และเป็นค่าที่เอกสารกับอีเมล
                 ใช้อ้างถึงหน่วยงานนี้ คนอ่านหน้านี้จึงต้องคัดลอกไปใช้ได้จากที่เดียวกัน */
              ["รหัสหน่วยงาน", org.organizationCode],
              ["ชื่อหน่วยงาน", org.name],
              ["ที่อยู่", org.addressLine],
              ["ถนน", org.road],
              ["ตำบล/แขวง", org.subdistrict],
              ["อำเภอ/เขต", org.district],
              ["จังหวัด", org.province],
              ["รหัสไปรษณีย์", org.postalCode],
              ["อีเมลหน่วยงาน", org.email],
            ]}
          />
        </Card>

        <Card>
          <CardHeader tag="ส่วนที่ 2" title="ผู้มีอำนาจอนุมัติของหน่วยงาน" />
          <Rows
            rows={[
              ["ชื่อ-นามสกุล", fullName(org.signatoryPrefix, org.signatoryFirstName, org.signatoryLastName)],
              ["ตำแหน่ง", org.signatoryPosition],
              ["เลขบัตรประชาชน", maskId(org.signatoryNationalId)],
              ["อีเมล", org.signatoryEmail],
              ["เบอร์โทรศัพท์", phoneWithExtension(org.signatoryPhone, org.signatoryPhoneExtension)],
            ]}
          />
        </Card>

        <Card>
          <CardHeader tag="ส่วนที่ 3" title="ผู้ประสานงานของหน่วยงาน" />
          <Rows
            rows={[
              ["ชื่อ-นามสกุล", fullName(org.contactPrefix, org.contactFirstName, org.contactLastName)],
              ["ตำแหน่ง", org.contactPosition],
              ["ฝ่าย/กอง/สำนัก", org.contactDepartment],
              ["อีเมล", org.contactEmail],
              ["เบอร์โทรศัพท์", phoneWithExtension(org.contactPhone, org.contactPhoneExtension)],
            ]}
          />
        </Card>

        {supporting.length > 0 ? (
          <Card>
            <CardHeader title="เอกสารแนบ" />
            <ul className="divide-y divide-line">
              {supporting.map((a) => (
                <li key={a.id} className="flex items-center gap-3 px-6 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">{ATTACHMENT_LABELS[a.kind]}</p>
                    <p className="truncate text-[13px] text-ink-muted">{a.filename}</p>
                  </div>
                  <a
                    href={api.fileUrl(`/api/organizations/${org.id}/attachments/${a.id}`)}
                    target="_blank"
                    rel="noreferrer"
                    className="shrink-0 rounded-full border border-line px-3.5 py-1.5 text-[13px] font-medium text-navy-700 transition-colors hover:bg-navy-50"
                  >
                    เปิดดู
                  </a>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        {org.status !== "DRAFT" ? (
          <LegalDocumentsCard
            documents={legalDocuments}
            notApplicable={skippedDocuments}
            reloadKey={documentRound}
            error={legalDocumentsError}
            onRetry={reloadLegalDocuments}
            regenerateLabel="ตรวจสอบข้อมูล"
            // BDI เห็นทุกหน่วยงาน — เปิดตารางที่กรองหน่วยงานของคำขอนี้ไว้ (ฝั่งหน่วยงานเห็นแต่ของตัวเองอยู่แล้ว backend ไม่สนค่านี้)
            // เฉพาะคำขอที่อนุมัติแล้ว: ก่อนนั้นหน่วยงานยังไม่มีเอกสารที่มีผล หน้านั้นจึงว่าง — กติกาเดียวกับเมนู "เอกสารทางกฎหมาย" (AppShell)
            statusHref={org.status === "APPROVED" ? `/legal-documents?organizationIds=${org.organizationId}` : null}
            // อนุมัติแล้ว = ฉบับที่ลงนามตอนลงทะเบียน · ยังไม่อนุมัติ = ฉบับที่คำขอถืออยู่ (feedback 2026-11-22)
            versionCaption={org.status === "APPROVED" ? "เวอร์ชันที่อนุมัติตอนลงทะเบียน" : "เวอร์ชัน"}
          />
        ) : null}

        <Card>
          <CardHeader title="ขั้นตอนการอนุมัติ" />
          <ApprovalSteps progress={org.progress} />
        </Card>

        <Card>
          <CardHeader title="ประวัติการดำเนินการ" description={`ยื่นเมื่อ ${formatThaiDate(org.submittedAt ?? org.createdAt)}`} />
          <Timeline
            events={org.events}
            created={{ at: org.createdAt, by: org.createdBy }}
            submittedAt={org.submittedAt}
          />
        </Card>
      </div>

      {legalDocuments && legalDocuments.length > 0 ? (
        <SigningDialog
          open={modal === "sign"}
          onClose={() => setModal(null)}
          onSigned={() => {
            setModal(null);
            show({
              tone: "success",
              title: "ลงนามเรียบร้อย",
              detail: "ระบบประทับลายมือชื่อของคุณลงในเอกสารและแจ้งผู้เกี่ยวข้องแล้ว",
            });
            setDocumentRound((r) => r + 1);
            reloadLegalDocuments();
            void load();
          }}
          onStale={handleMoved}
          requestId={org.id}
          stateVersion={org.stateVersion}
          documents={legalDocuments}
          perDocument={ability.perDocument ?? false}
          signLabel={ability.approveLabel ?? "ลงนาม"}
        />
      ) : null}

      <Modal
        open={modal === "revise"}
        onClose={() => setModal(null)}
        title="ส่งกลับแก้ไข"
        description="ระบุเนื้อหาหรือข้อความที่ต้องการให้ปรับปรุง ระบบจะแจ้งไปยังผู้ประสานงานของหน่วยงาน"
      >
        <TextAreaField
          label="รายละเอียดที่ต้องแก้ไข"
          required
          value={note}
          error={noteError}
          onChange={(e) => {
            setNote(e.target.value);
            setNoteError(undefined);
          }}
          placeholder="เช่น เลขบัตรประชาชนของผู้มีอำนาจอนุมัติไม่ตรงกับคำสั่งแต่งตั้งที่แนบมา"
        />
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setModal(null)}>
            ยกเลิก
          </Button>
          <Button variant="danger" loading={busy} onClick={() => act("request_revision")}>
            ยืนยันส่งกลับแก้ไข
          </Button>
        </div>
      </Modal>

      <Modal
        open={modal === "recall"}
        onClose={() => setModal(null)}
        title="ยกเลิกผลการตรวจสอบ"
        description="ใช้เมื่อข้อมูลผู้มีอำนาจอนุมัติที่หน่วยงานกรอกมาผิด จนผู้ที่ถูกเชิญเข้าระบบไม่ได้"
      >
        <div className="rounded-lg bg-navy-50 p-4 text-[15px] leading-relaxed text-ink-muted">
          <p className="font-medium text-navy-800">เมื่อยืนยันแล้ว ระบบจะ</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>
              ยกเลิกคำเชิญที่ส่งไปยัง{" "}
              <span className="font-medium text-navy-800">{org.signatoryEmail ?? "ผู้มีอำนาจอนุมัติ"}</span>{" "}
              — ลิงก์เดิมใช้ไม่ได้อีก
            </li>
            <li>คืนอีเมลและเลขบัตรประชาชนให้หน่วยงานกรอกใหม่ได้</li>
            <li>ส่งคำขอกลับให้ผู้ดำเนินการของหน่วยงานแก้ไขได้ทุกช่อง แล้วนำส่งเข้ามาใหม่</li>
          </ul>
        </div>
        <div className="mt-5">
          <TextAreaField
            label="เหตุผล"
            required
            value={note}
            error={noteError}
            onChange={(e) => {
              setNote(e.target.value);
              setNoteError(undefined);
            }}
            placeholder="เช่น อีเมลของผู้มีอำนาจอนุมัติสะกดผิด คำเชิญจึงไปไม่ถึงผู้รับ"
          />
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setModal(null)}>
            ยกเลิก
          </Button>
          <Button variant="danger" loading={busy} onClick={() => act("recall")}>
            ยืนยันยกเลิกผลการตรวจสอบ
          </Button>
        </div>
      </Modal>

      <Modal
        open={modal === "approve"}
        onClose={() => setModal(null)}
        title={ability.approveLabel ?? "ยืนยัน"}
        description="ยืนยันว่าคุณตรวจสอบข้อมูลและเอกสารทั้งหมดเรียบร้อยแล้ว"
      >
        {/*
          กล่องยืนยันสั้น ๆ ไม่มีเอกสารอยู่ข้างใน — เหตุผลเดียวกับกล่องของเส้นทางชุดข้อมูล
          (`dataset/DetailView.tsx`): BDI ขอให้กลับไปแบบเดิมเมื่อ 2026-09-11 บ่าย
          เอกสารอ่านได้จากการ์ด "เอกสารที่เกี่ยวข้อง" ที่อยู่เหนือปุ่มนี้ในหน้าเดียวกัน
        */}
        <p className="text-[15px] leading-relaxed text-ink-muted">
          ระบบจะบันทึกกระบวนการนี้และแจ้งผู้เกี่ยวข้องในขั้นตอนถัดไป
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setModal(null)}>
            ยกเลิก
          </Button>
          <Button loading={busy} onClick={() => act("approve")}>
            {ability.approveLabel}
          </Button>
        </div>
      </Modal>
    </div>
  );
}

/**
 * ทางเข้าเส้นทางชุดข้อมูล (docs/01-user-journey.md §4.1)
 * ปุ่มยังอยู่แม้กดไม่ได้ พร้อมบอกว่าติดอะไร — ซ่อนปุ่มแล้วผู้ใช้จะไม่รู้ว่าต้องทำอะไรต่อ
 * ผู้เรียกขึ้นการ์ดนี้เฉพาะตอนหน่วยงาน ACTIVE แล้ว ดูเหตุผลที่ `organizationActive`
 */
function DatasetEntryCard() {
  const router = useRouter();
  const [eligibility, setEligibility] = useState<{ eligible: boolean; reason: string | null } | null>(
    null,
  );

  useEffect(() => {
    api
      .get<{ eligible: boolean; reason: string | null }>("/api/dataset-requests/eligibility")
      .then(setEligibility)
      .catch(() => undefined);
  }, []);

  return (
    <Card className="mb-6">
      <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-medium text-navy-800">ลงทะเบียนชุดข้อมูล</p>
          <p className="mt-0.5 text-sm text-ink-muted">
            {eligibility && !eligibility.eligible
              ? eligibility.reason
              : "ยื่นคำขอลงทะเบียนชุดข้อมูลของหน่วยงาน และติดตามสถานะการอนุมัติ"}
          </p>
        </div>
        <Button
          className="shrink-0"
          disabled={!eligibility?.eligible}
          onClick={() => router.push("/datasets")}
        >
          ไปที่ชุดข้อมูล
        </Button>
      </div>
    </Card>
  );
}

/** ป้ายกับค่าคนละขนาดตัวอักษร ต้องจัดตามเส้นฐาน ไม่งั้นค่าจะดูต่ำกว่าป้ายเล็กน้อยทุกแถว */
export function Rows({ rows }: { rows: Array<[string, string | null | undefined]> }) {
  return (
    <dl className="divide-y divide-line">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="grid gap-1 px-6 py-3.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:items-baseline sm:gap-4"
        >
          <dt className="text-sm text-ink-muted">{label}</dt>
          <dd className={value ? "break-words text-[15px] text-ink" : "text-[15px] text-ink-subtle"}>
            {value || "—"}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** ปิดบังเลขบัตรบางส่วน — ไม่จำเป็นต้องเห็นเต็มในหน้าจอตรวจสอบ */
function maskId(id: string | null): string {
  if (!id) return "";
  const d = id.replace(/\D/g, "");
  if (d.length !== 13) return id;
  return `${d[0]}-${d.slice(1, 5)}-xxxxx-xx-${d[12]}`;
}
