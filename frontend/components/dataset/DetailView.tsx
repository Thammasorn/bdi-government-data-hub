"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { DatasetSigningDialog } from "@/components/dataset/DatasetSigningDialog";
import { LegalDocumentsCard, useLegalDocuments } from "@/components/organization/LegalDocuments";
import { Timeline } from "@/components/organization/Timeline";
import { ApprovalSteps } from "@/components/review/ApprovalSteps";
import { LegalLockNotice, isLegalLocked } from "@/components/legal/LegalLockNotice";
import { OrganizationFrozenNotice } from "@/components/review/OrganizationFrozenNotice";
import { RequestMovedNotice } from "@/components/review/RequestMovedNotice";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader, DatasetStatusBadge } from "@/components/ui/Card";
import { SelectField, TextAreaField } from "@/components/ui/Field";
import { LinkifiedText } from "@/components/ui/LinkifiedText";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/components/ui/Toast";
import { api, ApiError } from "@/lib/api";
import { CLOSE_ACTION } from "@/lib/dataset-close-action";
import { useRequireAuth } from "@/lib/require-auth";
import { ROLE_LABELS, taskEventLabel, formatThaiDate, isOrganizationFrozen } from "@/lib/status";
import { describeState, movedMessage, useRequestWatch } from "@/lib/use-request-watch";
import { labelOf, useDatasetChoices } from "@/lib/dataset-choices";
import {
  formRules,
  formatUpdateFrequency,
  splitTags,
  toFormState,
} from "@/lib/dataset-form";
import {
  DATASET_ATTACHMENT_LABELS,
  datasetTitle,
  fullName,
  sortDatasetAttachments,
  type DatasetJiraStatus,
  type DatasetRequest,
  type SpecialistOption,
} from "@/lib/types";

/** สิ่งที่ผู้ใช้ปัจจุบันทำได้กับคำขอนี้ — สะท้อน decide() ใน backend/src/routes/dataset-requests.ts */
function decideAbility(request: DatasetRequest, roles: string[], userId: string) {
  const isOfficer = roles.includes("BDI_OFFICER");
  const isSpecialist = request.assignedSpecialist?.id === userId;
  // role เท่านั้น — อีเมลที่กรอกในช่องผู้มีอำนาจฯ ไม่ใช่หลักฐานของสิทธิ์ (2026-09-03)
  const isOrgApprover = roles.includes("ORGANIZATION_APPROVER");

  switch (request.currentTaskType) {
    /**
     * ด่านเดียวของผู้ประสานงานของ BDI — ส่งต่อแล้วไปหาผู้มีอำนาจของหน่วยงานเสมอ
     *
     * เคยเป็นสองรอบ (ตรวจเบื้องต้น กับ ตรวจซ้ำหลังลงนาม) ซึ่งใช้ task_type เดียวกันและ
     * ต้องแยกด้วยประวัติ — ด่านตรวจซ้ำถูกยกเลิกเมื่อ 2026-08-30 ปุ่มจึงมีคำเดียว
     */
    /**
     * ด่านเดียวที่ฝั่ง BDI มีในเส้นทางนี้ และเป็นของผู้ประสานงานของ BDI คนเดียว
     *
     * ผู้เชี่ยวชาญด้านข้อมูลที่ถูกขอความเห็นอยู่ในด่านนี้ด้วย แต่ **ไม่ได้ถือด่าน** —
     * เขาอ่านข้อมูล บันทึกความเห็น และคุยกับเจ้าหน้าที่นอกระบบ ส่วนการกดผ่านหรือส่งกลับ
     * เป็นของผู้ประสานงานของ BDI ตลอดเวลา ไม่ต้องรอความเห็นและไม่ต้องถอนการมอบหมายก่อน
     * (เปลี่ยนเมื่อ 2026-08-30 — ก่อนหน้านั้นการมอบหมายพรากด่านไปจากเจ้าหน้าที่ทั้งด่าน)
     */
    case "BDI_OFFICER_REVIEW":
      if (isOfficer) {
        return {
          title: "รอการพิจารณาของคุณ",
          advanceLabel: "ผ่านการตรวจสอบ",
          hint: "ตรวจว่าข้อมูลเพียงพอหรือไม่ ขอความเห็นผู้เชี่ยวชาญได้โดยไม่ต้องรอผล",
          canRevise: true,
          canAssign: true,
          canComment: false,
          canReject: false,
        };
      }
      if (isSpecialist) {
        return {
          title: "ผู้ประสานงานของ BDI ขอความเห็นของคุณ",
          advanceLabel: null,
          /**
           * บอกสิ่งที่ต้องทำ ไม่ใช่เล่าขั้นตอนการทำงานให้ฟัง (BDI ขอเมื่อ 2026-09-11)
           *
           * ของเดิมต่อท้ายด้วย "การตัดสินผ่านหรือส่งกลับเป็นหน้าที่ของผู้ประสานงานของ BDI"
           * ซึ่งยังจริง — ด่านนี้เป็นของผู้ประสานงานตลอดเวลา (2026-08-30) — แต่เป็นกติกา
           * ภายในที่ผู้เชี่ยวชาญไม่ต้องอ่านซ้ำทุกครั้งที่เปิดคำขอ และการที่หน้าจอไม่มีปุ่ม
           * ผ่าน/ส่งกลับให้เขากดอยู่แล้วก็บอกเรื่องเดียวกันโดยไม่ต้องเขียน
           */
          hint: "กรุณาบันทึกความเห็นเพื่อให้ผู้ประสานงานของ BDI ใช้ประกอบการตัดสินใจ",
          canRevise: false,
          canAssign: false,
          canComment: true,
          canReject: false,
        };
      }
      return null;

    case "ORGANIZATION_APPROVAL":
      return isOrgApprover
        ? {
            title: "รอการพิจารณาของคุณ",
            advanceLabel: "อนุมัติ",
            hint: "ตรวจแบบนำส่งข้อมูลในฐานะผู้มีอำนาจอนุมัติของหน่วยงาน แล้วยืนยันส่งเอกสาร",
            /** ด่านนี้ยืนยันเอกสาร จึงเปิดกล่องยืนยันแทน modal ยืนยันสั้น ๆ */
            signing: true,
            /** ฝั่งหน่วยงานเป็นคนยอมรับเอกสาร จึงต้องอ่านในกล่องแล้วติ๊กยืนยันก่อน */
            perDocument: true,
            canRevise: true,
            canAssign: false,
            canComment: false,
            canReject: false,
          }
        : null;

    case "BDI_FINAL_APPROVAL":
      return roles.includes("BDI_FINAL_APPROVER")
        ? {
            title: "รอการพิจารณาของคุณ",
            advanceLabel: "อนุมัติ",
            hint: "ขั้นตอนสุดท้าย เมื่ออนุมัติแล้วระบบจะออกเอกสารฉบับสมบูรณ์ให้ดาวน์โหลด",
            signing: true,
            /**
             * กดอนุมัติแล้วยืนยันจบ เท่ากับด่านเดียวกันของเส้นทางจดทะเบียนหน่วยงาน —
             * เอกสารอ่านได้จากการ์ดในหน้านี้ ไม่ต้องอ่านซ้ำในกล่องยืนยัน
             */
            perDocument: false,
            canRevise: true,
            canAssign: false,
            canComment: false,
            canReject: true,
          }
        : null;

    default:
      return null;
  }
}

type ModalKind =
  | "advance"
  | "revise"
  | "reject"
  | "comment"
  | "comment-confirm"
  | "assign"
  | "sign"
  | "delete";

export function DatasetDetailView({ id, backHref }: { id: string; backHref?: string }) {
  const { user, ready } = useRequireAuth();
  const { show } = useToast();
  const router = useRouter();

  /**
   * ป้ายของตัวเลือกมาจาก /api/dataset-choices — ก่อนโหลดเสร็จ labelOf() คืนรหัสดิบ
   * ซึ่งอ่านออกกว่าค่าว่าง และเป็นพฤติกรรมเดียวกับที่ pick() เคยทำกับรหัสที่ไม่รู้จัก
   * หน้านี้จึงไม่ต้องกั้นด้วย loaded เหมือนหน้าฟอร์ม
   */
  const { choices } = useDatasetChoices();

  const [request, setRequest] = useState<DatasetRequest | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [specialists, setSpecialists] = useState<SpecialistOption[]>([]);
  const [modal, setModal] = useState<ModalKind | null>(null);
  /** เอกสารของคำขอนี้ — ผูกกับ id ที่โหลดมาแล้ว ไม่ใช่พารามิเตอร์บน URL */
  const {
    documents: legalDocuments,
    notApplicable: skippedDocuments,
    error: legalDocumentsError,
    reload: reloadLegalDocuments,
  } = useLegalDocuments(request?.id ?? null, "dataset-requests");
  const [documentRound, setDocumentRound] = useState(0);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | undefined>();
  const [specialistId, setSpecialistId] = useState("");
  const [busy, setBusy] = useState(false);
  /** ประกาศว่าคำขอเดินไปแล้วระหว่างที่หน้านี้เปิดค้างอยู่ — ค้างไว้จนกว่าผู้ใช้จะกดรับทราบ */
  const [movedNotice, setMovedNotice] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api
        .get<{ request: DatasetRequest }>(`/api/dataset-requests/${id}`)
        .then((d) => {
          setRequest(d.request);
          setSpecialistId(d.request.assignedSpecialist?.id ?? "");
        })
        .catch((err) => {
          // 404 = ไม่มีคำขอนี้ หรือไม่มีสิทธิ์เห็น — ต้องบอกให้ชัด
          // ปล่อยให้ค้างที่ spinner ผู้ใช้จะนึกว่าระบบแฮงก์
          if (err instanceof ApiError && err.status === 404) {
            setNotFound(true);
            return;
          }
          // 401 = ยังไม่ล็อกอิน หรือ session หมดอายุ — useRequireAuth พาไปหน้า
          // ล็อกอินอยู่แล้ว ไม่ต้องเตือนซ้ำ
          if (err instanceof ApiError && err.status === 401) return;
          show({ tone: "error", title: "โหลดข้อมูลไม่สำเร็จ" });
        }),
    [id, show],
  );

  useEffect(() => {
    // รอให้รู้ผลของ session ก่อน ยิงตอนยังไม่ล็อกอินได้แค่ 401
    if (!ready) return;
    void load();
  }, [load, ready]);

  /**
   * โหลดใหม่ให้ครบทั้งหน้า — เอกสารกฎหมายมี state ของตัวเองที่ `load()` ไม่แตะ และ
   * `documentRound` คือตัวทำลาย cache ของ iframe ที่ฝัง PDF ไว้
   */
  const reloadAll = useCallback(() => {
    void load();
    reloadLegalDocuments();
    setDocumentRound((r) => r + 1);
  }, [load, reloadLegalDocuments]);

  /**
   * คำขอเดินไปแล้ว — ไม่ว่าจะรู้จากการ poll หรือจาก 409 ตอนกดปุ่ม ก็ลงทางเดียวกัน
   *
   * ปิด modal ที่ค้างอยู่ แต่ **ไม่ผ่าน `closeModal()`** เพราะตัวนั้นล้าง `note` ทิ้งด้วย —
   * การกลืนสิ่งที่ผู้ใช้พิมพ์ไปทั้งย่อหน้าเพราะคนอื่นกดปุ่มก่อนเป็นการลงโทษผิดคน
   */
  const handleMoved = useCallback(
    (message: string) => {
      setModal(null);
      setMovedNotice(message);
      reloadAll();
    },
    [reloadAll],
  );

  useRequestWatch({
    kind: "dataset-requests",
    requestId: request?.id ?? null,
    current: request
      ? {
          status: request.status,
          currentTaskType: request.currentTaskType,
          stateVersion: request.stateVersion,
        }
      : null,
    onChanged: (next) => handleMoved(describeState(next)),
  });

  useEffect(() => {
    if (!user?.roles.includes("BDI_OFFICER")) return;
    api
      .get<{ specialists: SpecialistOption[] }>("/api/dataset-requests/specialists")
      .then((d) => setSpecialists(d.specialists))
      .catch(() => undefined);
  }, [user]);

  if (notFound) {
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
        <h1 className="mt-4 text-xl font-semibold text-navy-800">ไม่พบคำขอนี้</h1>
        <p className="mx-auto mt-2 max-w-md text-[15px] leading-relaxed text-ink-muted">
          คำขออาจถูกลบไปแล้ว หรือคุณไม่มีสิทธิ์เข้าถึงคำขอของหน่วยงานอื่น
        </p>
        <Link
          href={backHref ?? "/datasets"}
          className="mt-6 inline-block rounded-full border border-line px-5 py-2.5 text-sm font-medium text-navy-800 transition-colors hover:bg-navy-50"
        >
          กลับไปที่รายการ
        </Link>
      </div>
    );
  }

  if (!request || !user) return <Spinner />;

  /**
   * หน่วยงานถูกระงับหรือยุติ — คำขอแช่แข็งที่ขั้นเดิม ไม่มีปุ่มไหนเปลี่ยนมันได้ (backend ตอบ 409 อยู่แล้ว)
   * ทุกด่านรวมทั้งความเห็นของผู้เชี่ยวชาญและการมอบหมาย และฝั่งหน่วยงานแก้ไขหรือยกเลิกไม่ได้ banner บอกเหตุผลแทน
   */
  const frozen = isOrganizationFrozen(request.organization.status);
  /**
   * หน่วยงานต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ — ฝั่งหน่วยงานแก้ไข นำส่ง ยกเลิก และอนุมัติไม่ได้ (backend ตอบ 409 อยู่แล้ว)
   * จึงไม่วาดปุ่มเลย · อ่านจาก session ของผู้ใช้เอง: ล็อกมีแต่หน่วยงานภายนอก BDI จึงเห็นปุ่มของด่านตัวเองตามปกติ
   */
  const legalLocked = isLegalLocked(user.organization) && user.organizationId === request.organization.id;
  const ability = frozen || legalLocked ? null : decideAbility(request, user.roles, user.id);
  // ชีท conditions ตัดสินว่าช่องไหนถูกถามจริง — หน้ารายละเอียดจึงไม่ขึ้นหัวข้อที่ระบบไม่ได้ถาม
  // (เช่น รายละเอียดข้อมูลส่วนบุคคล เมื่อชุดข้อมูลตอบว่าไม่มีข้อมูลส่วนบุคคล)
  const rules = formRules(toFormState(request as unknown as Record<string, unknown>));
  const supporting = sortDatasetAttachments(
    request.attachments.filter((a) => a.kind !== "GENERATED_FORM"),
  );
  const editable = request.status === "DRAFT" || request.status === "RETURNED";
  const mayEdit =
    editable &&
    !frozen &&
    !legalLocked &&
    (request.createdBy?.id === user.id ||
      (user.roles.includes("ORGANIZATION_USER") && user.organizationId === request.organization.id));

  /**
   * ยกเลิกแคบกว่าสิทธิ์แก้ไขหนึ่งชั้น — ผู้มีอำนาจอนุมัติของหน่วยงานแก้ไขได้ แต่ปิดเรื่องไม่ได้
   * ตรงกับด่าน role ที่ `DELETE /api/dataset-requests/:id` เพิ่มไว้ (`mayEdit` ฝั่ง server
   * ไม่ได้แคบลงตาม เพราะอีกห้าเส้นทางใช้ร่วมกันอยู่) คนที่สร้างร่างไว้แล้วถูกถอด role
   * ออกภายหลังจึงยังแก้ไขร่างของตัวเองได้ แต่ยกเลิกไม่ได้แล้ว
   */
  const mayCancelRequest = mayEdit && user.roles.includes("ORGANIZATION_USER");

  // §4.8 — เมื่อถูกส่งกลับต้องบอกให้ครบว่าแก้เรื่องอะไร โดยใคร เมื่อไหร่
  // "ขอให้ปรับปรุง" = review_task ที่ปิดด้วย result = RETURNED
  const lastRevision = [...request.events].reverse().find((e) => e.result === "RETURNED");

  /**
   * ความเห็นล่าสุดของผู้เชี่ยวชาญ — แถวสุดท้ายของด่านนั้นที่**มีข้อความ**
   *
   * ผู้เชี่ยวชาญบันทึกความเห็นได้หลายครั้ง แถวไหนไม่มีข้อความก็ไม่มีอะไรให้อ่าน
   * (backend ตัดความเห็นที่เป็น BDI_INTERNAL ออกให้ฝั่งหน่วยงานไปแล้ว — ที่นี่จึงเห็น
   * เฉพาะที่ตัวเองมีสิทธิ์เห็นอยู่แล้ว)
   *
   * **ผู้อนุมัติ BDI ไม่เห็นกล่องนี้** (BDI ขอเมื่อ 2026-09-10) ความเห็นของผู้เชี่ยวชาญ
   * เป็นสิ่งที่ *ผู้ประสานงานของ BDI* ขอไว้ประกอบการตัดสินใจของตัวเองที่ด่านที่ 2 การยกมันขึ้นมา
   * ไว้บนสุดของหน้าคือทางลัดสำหรับเจ้าหน้าที่คนนั้น พอถึงด่านที่ 4 เจ้าหน้าที่ตัดสินไปแล้ว
   * ความเห็นนั้นจึงไม่ใช่สิ่งที่ผู้อนุมัติต้องชั่งน้ำหนักใหม่ — และการวางไว้บนสุดทำให้มัน
   * อ่านเหมือนข้อเสนอที่รอการตัดสิน
   *
   * นี่เป็นการจัดหน้าจอ **ไม่ใช่กฎเรื่องสิทธิ์** — แถวเดิมยังอยู่ในไทม์ไลน์ตามปกติ
   * ตามที่การ์ดสั่งไว้ ("ส่วนของประวัติ ยังเห็น comment ได้เหมือนเดิม") การซ่อนสิ่งที่
   * ผู้อ่านเปิดดูได้อยู่แล้วอีกที่หนึ่งไม่ใช่การกันข้อมูล
   */
  const lastSpecialistNote = [...request.events]
    .reverse()
    .find((e) => e.taskType === "DATASET_SPECIALIST_REVIEW" && Boolean(e.note?.trim()));

  const latestSpecialistNote = user.roles.includes("BDI_FINAL_APPROVER")
    ? undefined
    : lastSpecialistNote;

  /**
   * ความเห็นล่าสุด **ของผู้ใช้คนนี้เอง** — ตัวที่กล่องบันทึกความเห็นเอามาตั้งต้นให้แก้
   *
   * เทียบ `actor.id` ไม่ใช่แค่ชนิดด่าน: ผู้ประสานงานของ BDI เปลี่ยนตัวผู้เชี่ยวชาญได้
   * ระหว่างทาง คนที่เพิ่งถูกขอความเห็นจึงไม่ควรเปิดกล่องมาเจอข้อความของคนก่อนหน้า
   * ค้างอยู่ในช่องให้แก้ ราวกับเป็นของตัวเอง (การ์ด "Data Specialist comment")
   */
  const ownSpecialistNote = [...request.events]
    .reverse()
    .find(
      (e) =>
        e.taskType === "DATASET_SPECIALIST_REVIEW" &&
        e.actor?.id === user.id &&
        Boolean(e.note?.trim()),
    );
  const editingNote = Boolean(ownSpecialistNote);

  const closeModal = () => {
    setModal(null);
    setNote("");
    setNoteError(undefined);
  };

  const act = async (action: "approve" | "request_revision" | "reject" | "comment") => {
    if ((action === "request_revision" || action === "reject") && note.trim().length < 10) {
      setNoteError(
        action === "reject"
          ? "กรุณาระบุเหตุผลที่ไม่อนุมัติอย่างน้อย 10 ตัวอักษร"
          : "กรุณาระบุสิ่งที่ต้องแก้ไขอย่างน้อย 10 ตัวอักษร",
      );
      return;
    }
    if (action === "comment" && note.trim().length === 0) {
      setNoteError("กรุณาพิมพ์ความเห็น");
      return;
    }

    setBusy(true);
    try {
      await api.post(`/api/dataset-requests/${id}/review`, {
        action,
        // หน้าที่เปิดค้างไว้ตั้งแต่รอบก่อนต้องไม่อนุมัติเนื้อหาของรอบใหม่ — server เทียบค่านี้กับสถานะปัจจุบัน (bug scan ข้อ 9)
        stateVersion: request?.stateVersion,
        note: note.trim() || undefined,
      });
      show({
        tone: "success",
        title:
          action === "approve"
            ? "ดำเนินการเรียบร้อย"
            : action === "reject"
              ? "บันทึกผลไม่อนุมัติแล้ว"
              : action === "comment"
                ? "บันทึกความเห็นแล้ว"
                : "ส่งกลับให้แก้ไขแล้ว",
        /**
         * ความเห็นไม่ได้ทำให้คำขอเดินไปไหน ผู้รับจึงไม่ใช่ "ผู้เกี่ยวข้อง" ทั้งวง แต่เป็น
         * ผู้ประสานงานของ BDI ที่กำลังตัดสินใจอยู่ — ก่อนหน้านี้ทั้งสี่ปุ่มใช้ประโยคเดียวกัน
         * ทั้งที่เส้นทาง comment ไม่ได้แจ้งใครเลยสักคน
         */
        detail:
          action === "comment"
            ? "ระบบแจ้งผู้ประสานงานของ BDI ทางอีเมลและในระบบแล้ว"
            : "ระบบแจ้งผู้เกี่ยวข้องทางอีเมลและในระบบแล้ว",
      });
      closeModal();
      await load();
    } catch (err) {
      /**
       * "คนอื่นทำไปก่อนแล้ว" ไม่ใช่ความล้มเหลวของผู้ใช้คนนี้ — เป็นผลปกติของการที่ทุกคนที่ถือ
       * role เดียวกันกดได้ จึงบอกด้วยประกาศที่ค้างไว้พร้อมข้อมูลที่โหลดใหม่แล้ว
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

  /**
   * ลบคำขอฉบับร่างทิ้ง — ปุ่มเดียวกับที่อยู่ในรายการ ให้คนที่เปิดร่างที่กดมาเกินอยู่แล้ว
   * ไม่ต้องย้อนกลับไปหาแถวของมันในตารางก่อน เงื่อนไขทั้งหมดอยู่ฝั่ง server
   * (DRAFT + mayEdit + role ผู้ประสานงานของหน่วยงาน) ที่นี่แค่ไม่แสดงปุ่มเมื่อรู้แน่อยู่แล้วว่ากดไม่ผ่าน
   */
  const removeDraft = async () => {
    setBusy(true);
    try {
      await api.del(`/api/dataset-requests/${id}`);
      show({
        tone: "success",
        title: CLOSE_ACTION.doneTitle,
        detail: CLOSE_ACTION.doneDetail(request?.requestNumber ?? ""),
      });
      // ออกจากหน้าไปเลย — คำขอที่เพิ่งลบไม่มีอะไรให้ดูอีก และการโหลดหน้านี้ใหม่จะได้ 404
      router.push(backHref ?? "/datasets");
    } catch (err) {
      show({
        tone: "error",
        title: CLOSE_ACTION.failTitle,
        detail: err instanceof ApiError ? err.message : undefined,
      });
      closeModal();
      await load();
    } finally {
      setBusy(false);
    }
  };

  const assign = async () => {
    setBusy(true);
    try {
      await api.post(`/api/dataset-requests/${id}/assign`, {
        specialistId: specialistId || null,
      });
      show({
        tone: "success",
        title: specialistId ? "ขอความเห็นผู้เชี่ยวชาญแล้ว" : "ถอนผู้เชี่ยวชาญแล้ว",
      });
      closeModal();
      await load();
    } catch (err) {
      show({
        tone: "error",
        title: "บันทึกผู้เชี่ยวชาญไม่สำเร็จ",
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
        <div className="min-w-0">
          <p className="text-[13px] font-semibold uppercase tracking-wide text-coral-500">
            {request.requestNumber}
          </p>
          <h1 className="mt-1 break-words text-[26px] font-semibold text-navy-800">
            {datasetTitle(request)}
          </h1>
          <p className="mt-1.5 text-[15px] text-ink-muted">
            {request.organization.name}
            {request.createdBy ? (
              <>
                {" · ยื่นโดย "}
                {fullName(
                  request.createdBy.prefix,
                  request.createdBy.firstName,
                  request.createdBy.lastName,
                )}
              </>
            ) : null}
          </p>
        </div>
        <DatasetStatusBadge
          status={request.status}
          currentTaskType={request.currentTaskType}
          waitingLabel={request.progress?.currentStep?.waitingLabel}
        />
      </header>

      {movedNotice ? (
        <RequestMovedNotice message={movedNotice} onDismiss={() => setMovedNotice(null)} />
      ) : null}

      {frozen ? (
        <OrganizationFrozenNotice status={request.organization.status} />
      ) : legalLocked ? (
        <LegalLockNotice />
      ) : null}

      {/*
        กล่องนี้ไม่ผูกกับการมีข้อความส่งกลับอีกแล้ว — มันเป็นที่อยู่ของปุ่ม "ยกเลิกคำขอ" ด้วย
        ใบที่ถูกส่งกลับโดยไม่มีข้อความ (ไม่ควรเกิด แต่เกิดได้) เคยไม่มีทั้งกล่องและทั้งปุ่ม
      */}
      {request.status === "RETURNED" ? (
        <div className="mb-6 rounded-xl border-l-[3px] border-danger bg-danger-bg p-5">
          {request.revisionNote ? (
            <>
              <p className="text-[13px] font-semibold text-danger">สิ่งที่ต้องแก้ไข</p>
              <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-ink">
                {request.revisionNote}
              </p>
            </>
          ) : (
            <p className="text-[13px] font-semibold text-danger">คำขอนี้ถูกส่งกลับให้แก้ไข</p>
          )}
          {lastRevision ? (
            <p className="mt-2 text-[13px] text-ink-muted">
              โดย{" "}
              {lastRevision.actor ? lastRevision.actor.name : "ระบบ"}{" "}
              · {formatThaiDate(lastRevision.completedAt ?? lastRevision.createdAt)}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-3">
            {mayEdit ? (
              <Button size="sm" onClick={() => router.push(`/datasets/${id}/edit`)}>
                แก้ไขคำขอ
              </Button>
            ) : null}
            {/* ไม่แก้ต่อแล้วก็ปิดเรื่องได้ — ใบนี้เคยนำส่ง จึงเป็นการยกเลิก ไม่ใช่การลบ */}
            {mayCancelRequest ? (
              <Button size="sm" variant="secondary" onClick={() => setModal("delete")}>
                {CLOSE_ACTION.short}คำขอ
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {request.status === "REJECTED" && request.rejectionReason ? (
        <div className="mb-6 rounded-xl border-l-[3px] border-danger bg-danger-bg p-5">
          <p className="text-[13px] font-semibold text-danger">เหตุผลที่ไม่อนุมัติ</p>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-ink">
            {request.rejectionReason}
          </p>
          <p className="mt-2 text-[13px] text-ink-muted">
            โดย {request.rejectedByName ?? "—"} · {formatThaiDate(request.rejectedAt)}
          </p>
        </div>
      ) : null}

      {request.status === "APPROVED" ? (
        <div className="mb-6 rounded-xl border-l-[3px] border-success bg-success-bg p-5">
          <p className="text-[13px] font-semibold text-success">อนุมัติให้ลงทะเบียนชุดข้อมูลแล้ว</p>
          <p className="mt-1.5 text-[15px] text-ink">
            โดย {request.approvedByName ?? "—"} · {formatThaiDate(request.approvedAt)}
          </p>
        </div>
      ) : null}

      {request.status === "DRAFT" && mayEdit ? (
        <Card className="mb-6 border-l-[3px] border-l-coral-500">
          <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-navy-800">คำขอนี้ยังเป็นฉบับร่าง</p>
              <p className="mt-0.5 text-sm text-ink-muted">กรอกข้อมูลให้ครบแล้วนำส่งเพื่อเข้าสู่การตรวจสอบ</p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-3">
              {/* ลบอยู่ซ้ายของปุ่มหลักและเป็น secondary — ปุ่มที่ทำลายของไม่ควรเป็น
                  ปุ่มที่มือไปตกใส่ก่อน ส่วนสีแดงเก็บไว้ที่ปุ่มยืนยันในกล่อง */}
              {mayCancelRequest ? (
                <Button variant="secondary" onClick={() => setModal("delete")}>
                  {CLOSE_ACTION.short}คำขอ
                </Button>
              ) : null}
              <Button onClick={() => router.push(`/datasets/${id}/edit`)}>กรอกข้อมูลต่อ</Button>
            </div>
          </div>
        </Card>
      ) : null}

      {ability ? (
        <Card className="mb-6 border-l-[3px] border-l-coral-500">
          <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-navy-800">{ability.title}</p>
              <p className="mt-0.5 text-sm text-ink-muted">{ability.hint}</p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-3">
              {ability.canAssign ? (
                <Button variant="secondary" onClick={() => setModal("assign")}>
                  {request.assignedSpecialist ? "เปลี่ยนหรือถอนผู้เชี่ยวชาญ" : "ขอความเห็นผู้เชี่ยวชาญ"}
                </Button>
              ) : null}
              {ability.canComment ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    // แก้ของเดิมต้องเห็นของเดิม — กล่องเปล่าอ่านเหมือนความเห็นก่อนหน้าหายไป
                    setNote(ownSpecialistNote?.note ?? "");
                    setNoteError(undefined);
                    setModal("comment");
                  }}
                >
                  {editingNote ? "แก้ไขความเห็น" : "บันทึกความเห็น"}
                </Button>
              ) : null}
              {ability.canRevise ? (
                <Button variant="secondary" onClick={() => setModal("revise")}>
                  ส่งกลับแก้ไข
                </Button>
              ) : null}
              {/*
                ปุ่ม "ไม่อนุมัติ" ย้ายเข้าไปอยู่ในกล่องอนุมัติแล้ว (การ์ด 2026-09-09 ข้อ 2)
                ทั้งสองทางเลือกเป็นการตัดสินเรื่องเดียวกัน และต้องอ่านเอกสารก่อนเหมือนกัน
                การวางไว้บนการ์ดนี้ทำให้กดไม่อนุมัติได้โดยไม่ต้องเปิดเอกสารเลยสักฉบับ
                — ต่างจาก "ส่งกลับแก้ไข" ที่เป็นคนละการตัดสินและไม่ต้องอ่านเอกสารก่อน
              */}
              {ability.advanceLabel ? (
                <Button onClick={() => setModal(ability.signing ? "sign" : "advance")}>
                  {ability.advanceLabel}
                </Button>
              ) : null}
            </div>
          </div>
        </Card>
      ) : null}

      {/*
        ความเห็นล่าสุดของผู้เชี่ยวชาญ — อยู่บนสุด ใต้แถวปุ่ม (BDI ขอเมื่อ 2026-09-04)

        เดิมความเห็นอยู่ในไทม์ไลน์ล่างสุดของหน้าเท่านั้น เจ้าหน้าที่ที่กำลังตัดสินใจว่าจะ
        ส่งผ่านหรือส่งกลับต้องเลื่อนผ่านทั้งฟอร์มไปหามัน — ทั้งที่มันคือสิ่งที่เขาขอไว้เอง

        ไม่ต้องยิง API เพิ่ม: `events` คือ `review_task` ทั้งชุดที่หน้านี้โหลดมาอยู่แล้ว และ
        แถวของผู้เชี่ยวชาญเป็น COMPLETED/CONFIRMED ตั้งแต่เกิด (`recordAdvisoryNote()`)
        การกรองความเห็นที่เป็น BDI_INTERNAL ออกจากฝั่งหน่วยงานทำที่ backend แล้ว —
        ที่นี่จึงกรองแค่ "มีข้อความไหม" ไม่ได้ตัดสินใจเรื่องสิทธิ์เอง

        ไม่มีความเห็น = ไม่มีบล็อก ไม่ใช่บล็อกว่าง — บล็อกว่างบอกว่ามีเรื่องต้องรอ ทั้งที่ไม่มี
        แถวเดิมยังอยู่ในไทม์ไลน์ตามเดิม อันนี้เป็นทางลัด ไม่ใช่การย้าย
      */}
      {latestSpecialistNote ? (
        <Card className="mb-6 border-l-[3px] border-l-navy-500">
          <div className="p-6">
            <p className="text-[13px] font-semibold uppercase tracking-wide text-navy-500">
              {ROLE_LABELS.BDI_DATASET_SPECIALIST}
            </p>
            <p className="mt-1 font-medium text-navy-800">ความเห็นล่าสุด</p>
            <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-ink">
              <LinkifiedText text={latestSpecialistNote.note ?? ""} />
            </p>
            <p className="mt-3 text-[13px] text-ink-muted">
              {latestSpecialistNote.actor?.name || "—"}
              {latestSpecialistNote.completedAt
                ? ` · ${formatThaiDate(latestSpecialistNote.completedAt)}`
                : ""}
            </p>
          </div>
        </Card>
      ) : null}

      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader tag="ส่วนที่ 1" title="ข้อมูลทั่วไปของชุดข้อมูล" />
          <Rows
            rows={[
              ["ประเภทข้อมูล", labelOf(choices.dataType, request.dataType)],
              ["ประเด็น", labelOf(choices.dataTopic, request.dataTopic)],
              ...(rules.dataTopicOther.visible
                ? ([["ประเด็นอื่น ๆ", request.dataTopicOther]] as DetailRow[])
                : []),
              ["ชื่อชุดข้อมูล (ภาษาไทย)", request.title],
              ["ชื่อชุดข้อมูล (ภาษาอังกฤษ)", request.name],
              [
                "รายการข้อมูล (ฟิลด์ข้อมูล) ที่ประสงค์จะนำส่ง",
                /* คั่นด้วย ", " เหมือนคำสำคัญ — เดิมใช้จุดกลาง (·) เพราะกลัวว่าจุลภาคจะปน
                   กับชื่อฟิลด์ แต่ผู้ใช้อ่านจุดกลางแล้วงง (BDI 2026-09-20) ทุกช่องที่มีหลาย
                   รายการจึงคั่นด้วยจุลภาคเหมือนที่กรอกมา และเหมือนบนเอกสาร A4 */
                splitTags(request.dataFields).join(", "),
              ],
              ["องค์กร", request.organization.name],
              ["ชื่อผู้ติดต่อ", request.maintainer],
              ["อีเมลผู้ติดต่อ", request.maintainerEmail],
              ["คำสำคัญ", splitTags(request.tagString).join(", ")],
              ["รายละเอียด", request.notes],
              [
                "วัตถุประสงค์",
                /* ข้อ 8 เลือกได้หลายข้อ (ชุด 2026-09-20) — ป้ายของทุกข้อที่เลือก คั่นด้วยจุลภาค
                   เหมือนคำสำคัญ */
                splitTags(request.objective)
                  .map((code) => labelOf(choices.objective, code) ?? code)
                  .join(", "),
              ],
              ...(rules.objectiveOther.visible
                ? ([["วัตถุประสงค์อื่น ๆ", request.objectiveOther]] as DetailRow[])
                : []),
            ]}
          />
        </Card>

        <Card>
          <CardHeader tag="ส่วนที่ 2" title="แหล่งที่มา การปรับปรุง และการนำส่ง" />
          <Rows
            rows={[
              [
                "ความถี่ของการปรับปรุงข้อมูลต้นทาง",
                formatUpdateFrequency(
                  choices.updateFrequencyUnit,
                  request.updateFrequencyUnit,
                  request.updateFrequencyInterval,
                ),
              ],
              [
                "ความถี่ของการนำส่งข้อมูลเข้าสู่ระบบกลาง",
                labelOf(choices.deliveryFrequency, request.deliveryFrequency),
              ],
              ["ความละเอียดเชิงภูมิศาสตร์", labelOf(choices.geoCoverage, request.geoCoverage)],
              ...(rules.geoCoverageOther.visible
                ? ([["ระบุความละเอียดเชิงภูมิศาสตร์อื่น ๆ", request.geoCoverageOther]] as DetailRow[])
                : []),
              ["แหล่งที่มาของข้อมูล", request.dataSource],
              ["รูปแบบการนำส่งข้อมูล", labelOf(choices.dataFormat, request.dataFormat)],
              ...(rules.dataFormatOther.visible
                ? ([["ชื่อระบบเชื่อมโยงข้อมูล", request.dataFormatOther]] as DetailRow[])
                : []),
            ]}
          />
        </Card>

        <Card>
          <CardHeader tag="ส่วนที่ 3" title="การจัดประเภทและระดับชั้นข้อมูล" />
          <Rows
            rows={[
              ["หมวดหมู่ข้อมูลตามธรรมาภิบาลข้อมูลภาครัฐ", labelOf(choices.dataCategory, request.dataCategory)],
              [
                "มีข้อมูลส่วนบุคคล",
                request.containsPersonalData === null
                  ? null
                  : request.containsPersonalData
                    ? "มี"
                    : "ไม่มี",
              ],
              ...((rules.personalDataDetail.visible
                ? [
                    ["ประเภทของข้อมูลส่วนบุคคล", request.personalDataTypes],
                    ["กลุ่มหรือประเภทของเจ้าของข้อมูลส่วนบุคคล", request.dataSubjectCategories],
                    [
                      "ระยะเวลาประมวลผลข้อมูลส่วนบุคคล",
                      rules.personalDataPeriodAmount.visible
                        ? personalDataPeriod(request)
                        : labelOf(choices.personalDataProcessingPeriod, request.personalDataProcessingPeriod),
                    ],
                  ]
                : []) as DetailRow[]),
              ["ระดับชั้นข้อมูล", labelOf(choices.dataClassification, request.dataClassification)],
              ["สัญญาอนุญาตให้ใช้ข้อมูล", labelOf(choices.licenseId, request.licenseId)],
            ]}
          />
        </Card>

        <Card>
          <CardHeader tag="ส่วนที่ 4" title="เงื่อนไขการจัดเก็บและการส่งต่อ" />
          <Rows
            rows={[
              [
                "จัดเก็บข้อมูลดิบต้นฉบับไว้แม้ถูกแปลงสภาพแล้ว",
                grant(request.allowOriginalRawDataRetention),
              ],
              [
                "ส่งต่อข้อมูลดิบต้นฉบับให้หน่วยงานของรัฐอื่น",
                grant(request.allowOriginalRawDataSharing),
              ],
              [
                "ส่งต่อข้อมูลดิบแปลงสภาพไปยังระบบเชื่อมโยงข้อมูลอื่น",
                grant(request.allowTransformedRawDataSharing),
              ],
              /* เว้นว่างได้ตามป้ายของช่อง — บรรทัดนี้จึงบอกความหมายของค่าว่างแทนขีดกลาง */
              ...(rules.allowTransformedRawDataSharingSpecifiedPlatforms.visible
                ? ([
                    [
                      "ระบบเชื่อมโยงข้อมูลที่อนุญาต",
                      request.allowTransformedRawDataSharingSpecifiedPlatforms ||
                        "ไม่ได้ระบุ — อนุญาตให้ส่งต่อได้ทุกระบบ",
                    ],
                  ] as DetailRow[])
                : []),
              [
                "ส่งต่อข้อมูลดิบแปลงสภาพไปยัง GDX",
                grant(request.allowTransformedRawDataGdxSharing),
              ],
              ["ส่งต่อข้อมูลรวม (aggregated data)", grant(request.allowAggregatedDataSharing)],
              ...(rules.authorizePersonalDataAnonymization.visible
                ? ([
                    [
                      "มอบหมายให้สำนักงานแปลงข้อมูลส่วนบุคคลให้ไม่สามารถระบุตัวตนได้",
                      request.authorizePersonalDataAnonymization === null
                        ? null
                        : request.authorizePersonalDataAnonymization
                          ? "มอบหมาย"
                          : "ไม่มอบหมาย",
                    ],
                  ] as DetailRow[])
                : []),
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
                    <p className="text-sm font-medium text-ink">{DATASET_ATTACHMENT_LABELS[a.kind]}</p>
                    <p className="truncate text-[13px] text-ink-muted">{a.filename}</p>
                  </div>
                  <a
                    href={api.fileUrl(`/api/dataset-requests/${request.id}/attachments/${a.id}`)}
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

        {request.status !== "DRAFT" ? (
          <LegalDocumentsCard
            documents={legalDocuments}
            notApplicable={skippedDocuments}
            reloadKey={documentRound}
            error={legalDocumentsError}
            onRetry={reloadLegalDocuments}
          />
        ) : null}

        {request.assignedSpecialist ? (
          <Card>
            <CardHeader
              title="ผู้เชี่ยวชาญด้านข้อมูลที่ร่วมตรวจสอบ"
              description="ผู้ประสานงานของ BDI ขอความเห็นไว้ประกอบการตัดสินใจ — ไม่ใช่ขั้นตอนที่คำขอต้องรอ"
            />
            <Rows
              rows={[
                [
                  "ชื่อ",
                  fullName(
                    request.assignedSpecialist.prefix,
                    request.assignedSpecialist.firstName,
                    request.assignedSpecialist.lastName,
                  ),
                ],
                ["อีเมล", request.assignedSpecialist.email],
                ["ขอความเห็นเมื่อ", request.assignedAt ? formatThaiDate(request.assignedAt) : null],
              ]}
            />
            {request.jira ? <JiraLine jira={request.jira} /> : null}
          </Card>
        ) : null}

        <Card>
          <CardHeader title="ขั้นตอนการอนุมัติ" />
          <ApprovalSteps progress={request.progress} />
        </Card>

        <Card>
          <CardHeader
            title="ประวัติการดำเนินการ"
            description={`สร้างเมื่อ ${formatThaiDate(request.createdAt)}`}
          />
          <Timeline
            events={request.events}
            created={{ at: request.createdAt, by: request.createdBy }}
            submittedAt={request.submittedAt}
          />
        </Card>
      </div>

      <Modal
        open={modal === "revise"}
        onClose={closeModal}
        title="ส่งกลับแก้ไข"
        description="ระบุเนื้อหาหรือข้อความที่ต้องการให้ปรับปรุง ระบบจะแจ้งไปยังผู้ประสานงานของหน่วยงาน"
      >
        <JiraOpenWarning jira={request.jira} />
        <TextAreaField
          label="รายละเอียดที่ต้องแก้ไข"
          required
          value={note}
          error={noteError}
          onChange={(e) => {
            setNote(e.target.value);
            setNoteError(undefined);
          }}
          placeholder="เช่น พจนานุกรมข้อมูลยังไม่ระบุชนิดข้อมูลของแต่ละคอลัมน์"
        />
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={closeModal}>
            ยกเลิก
          </Button>
          <Button variant="danger" loading={busy} onClick={() => act("request_revision")}>
            ยืนยันส่งกลับแก้ไข
          </Button>
        </div>
      </Modal>

      <Modal
        open={modal === "reject"}
        onClose={closeModal}
        title="ไม่อนุมัติคำขอ"
        description="เมื่อยืนยันแล้วคำขอจะสิ้นสุดกระบวนการและแก้ไขต่อไม่ได้"
      >
        <JiraOpenWarning jira={request.jira} />
        <TextAreaField
          label="เหตุผลที่ไม่อนุมัติ"
          required
          value={note}
          error={noteError}
          onChange={(e) => {
            setNote(e.target.value);
            setNoteError(undefined);
          }}
        />
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={closeModal}>
            ยกเลิก
          </Button>
          <Button variant="danger" loading={busy} onClick={() => act("reject")}>
            ยืนยันไม่อนุมัติ
          </Button>
        </div>
      </Modal>

      <Modal
        open={modal === "comment"}
        onClose={closeModal}
        title={editingNote ? "แก้ไขความเห็นของผู้เชี่ยวชาญ" : "บันทึกความเห็นของผู้เชี่ยวชาญ"}
        description="ความเห็นจะปรากฏในประวัติการดำเนินการ โดยไม่เปลี่ยนสถานะคำขอ"
      >
        <TextAreaField
          label="ความเห็น"
          required
          value={note}
          error={noteError}
          onChange={(e) => {
            setNote(e.target.value);
            setNoteError(undefined);
          }}
        />
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={closeModal}>
            ยกเลิก
          </Button>
          <Button
            loading={busy}
            onClick={() => {
              if (!editingNote) {
                void act("comment");
                return;
              }
              // แก้ของเดิมต้องถามก่อน — ของเดิมคือสิ่งที่เจ้าหน้าที่อาจอ่านไปแล้ว
              if (note.trim().length === 0) {
                setNoteError("กรุณาพิมพ์ความเห็น");
                return;
              }
              setModal("comment-confirm");
            }}
          >
            {editingNote ? "บันทึกการแก้ไข" : "บันทึกความเห็น"}
          </Button>
        </div>
      </Modal>

      {/*
        ยืนยันก่อนทับความเห็นเดิม (การ์ด "Data Specialist comment")

        "ยกเลิก" กลับไปกล่องแก้ไขพร้อมข้อความที่พิมพ์ไว้ ไม่ใช่ทิ้งทั้งหมดแล้วปิด — คนที่
        กดยกเลิกตรงนี้กำลังบอกว่า "ขอดูอีกที" ไม่ใช่ "ไม่เอาแล้ว" จึงเรียก setModal ตรง ๆ
        ไม่ใช่ closeModal() ซึ่งล้างช่องข้อความทิ้ง

        ถ้อยคำมาจาก BDI ทั้งก้อน (2026-09-11) — ประโยคเดียว ไม่มีบรรทัดคำอธิบายใต้หัวข้อ
        ของเดิมอธิบายกลไกไว้ด้วยว่าฉบับใหม่จะกลายเป็น "ความเห็นล่าสุด" ที่ผู้ประสานงานเห็น
        และของเดิมยังอ่านย้อนหลังได้ ซึ่งยังจริงทั้งคู่ แต่ไม่ใช่สิ่งที่คนกำลังกดยืนยันต้องอ่าน
        ตรงนั้น
      */}
      <Modal
        open={modal === "comment-confirm"}
        onClose={closeModal}
        title="ยืนยันการแก้ไข"
      >
        <p className="text-[15px] leading-relaxed text-ink-muted">
          ความเห็นเดิมที่ถูกบันทึกไว้จะถูกแทนที่ด้วยฉบับนี้
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setModal("comment")}>
            ยกเลิก
          </Button>
          <Button loading={busy} onClick={() => act("comment")}>
            ตกลง
          </Button>
        </div>
      </Modal>

      <Modal
        open={modal === "delete"}
        onClose={() => (busy ? undefined : closeModal())}
        title={CLOSE_ACTION.modalTitle}
        description={CLOSE_ACTION.modalDescription}
      >
        <p className="text-[15px] leading-relaxed text-ink-muted">
          ต้องการ{CLOSE_ACTION.verb} <span className="font-medium text-ink">{datasetTitle(request)}</span>
          {/* ร่างที่ยังไม่มีชื่อถูกเรียกว่า "คำขอ <เลขที่>" อยู่แล้ว — ไม่ต่อเลขซ้ำ */}
          {request.title?.trim() ? ` (${request.requestNumber})` : ""} ใช่หรือไม่
          <br />
          {CLOSE_ACTION.note}
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" disabled={busy} onClick={closeModal}>
            ปิด
          </Button>
          <Button variant="danger" loading={busy} onClick={removeDraft}>
            {CLOSE_ACTION.confirmLabel}
          </Button>
        </div>
      </Modal>

      <Modal
        open={modal === "assign"}
        onClose={closeModal}
        title="ขอความเห็นผู้เชี่ยวชาญด้านข้อมูล"
        description="เลือกจากบัญชีผู้เชี่ยวชาญที่เปิดใช้งานแล้วในระบบ — ไม่บังคับ และไม่ทำให้คำขอหยุดรอ"
      >
        <SelectField
          label="ผู้เชี่ยวชาญ"
          value={specialistId}
          onChange={(e) => setSpecialistId(e.target.value)}
        >
          <option value="">ไม่มอบหมาย</option>
          {specialists.map((s) => (
            <option key={s.id} value={s.id}>
              {fullName(s.prefix, s.firstName, s.lastName)} · {s.email}
            </option>
          ))}
        </SelectField>
        {/* ถอนผู้เชี่ยวชาญขณะการ์ดยังไม่ Done — ถามยืนยันเหมือนตอนกดดำเนินการต่อ */}
        {specialistId === "" && request.assignedSpecialist ? (
          <div className="mt-4">
            <JiraOpenWarning jira={request.jira} withdraw />
          </div>
        ) : null}
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={closeModal}>
            ยกเลิก
          </Button>
          <Button loading={busy} onClick={assign}>
            บันทึก
          </Button>
        </div>
      </Modal>

      {legalDocuments && legalDocuments.length > 0 ? (
        <DatasetSigningDialog
          open={modal === "sign"}
          onClose={closeModal}
          onSigned={() => {
            closeModal();
            show({
              tone: "success",
              title: "ยืนยันเรียบร้อย",
              detail: "ระบบบันทึกการยืนยันของคุณและแจ้งผู้เกี่ยวข้องแล้ว",
            });
            setDocumentRound((r) => r + 1);
            reloadLegalDocuments();
            void load();
          }}
          onStale={handleMoved}
          requestId={request.id}
          stateVersion={request.stateVersion}
          documents={legalDocuments}
          title={ability?.advanceLabel ?? "ยืนยัน"}
          action="approve"
          perDocument={ability?.perDocument ?? false}
          onReject={ability?.canReject ? () => setModal("reject") : undefined}
        />
      ) : null}

      {/*
        กล่องยืนยันสั้น ๆ ไม่มีเอกสารอยู่ข้างใน (BDI ยืนยันเมื่อ 2026-09-11 บ่าย)

        เช้าวันเดียวกันเคยเอาเอกสารทั้งชุดมาไว้ในกล่องนี้ตามการ์ด "BDI officer ตรวจสอบ
        เอกสาร" แล้ว BDI ขอให้กลับไปแบบเดิม — "BDI officer ให้ทำเหมือนเดิม (preview แล้ว
        ตรวจสอบได้เลย ไม่ต้องมี modal)" เอกสารเปิดอ่านได้จากการ์ด "เอกสารที่เกี่ยวข้อง" กลางหน้า
        ซึ่งอยู่เหนือปุ่มนี้อยู่แล้ว การบังคับให้อ่านซ้ำในกล่องเพิ่มขั้นตอนโดยไม่เพิ่มอะไร
      */}
      <Modal
        open={modal === "advance"}
        onClose={closeModal}
        // กล่องยืนยันใช้คำว่า "ยืนยัน" เสมอ — ชื่อการกระทำอยู่ที่ปุ่มที่เพิ่งกดไปแล้ว
        title="ยืนยัน"
        description="ยืนยันว่าคุณตรวจสอบข้อมูลและเอกสารทั้งหมดเรียบร้อยแล้ว"
      >
        <JiraOpenWarning jira={request.jira} />
        <p className="text-[15px] leading-relaxed text-ink-muted">
          ระบบจะบันทึกกระบวนการนี้และแจ้งผู้เกี่ยวข้องในขั้นตอนถัดไป
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={closeModal}>
            ยกเลิก
          </Button>
          <Button loading={busy} onClick={() => act("approve")}>
            {ability?.advanceLabel}
          </Button>
        </div>
      </Modal>
    </div>
  );
}

/** ป้ายกับค่าคนละขนาดตัวอักษร ต้องจัดตามเส้นฐาน ไม่งั้นค่าจะดูต่ำกว่าป้ายเล็กน้อยทุกแถว */
type DetailRow = [string, string | null | undefined];

function Rows({ rows }: { rows: DetailRow[] }) {
  return (
    <dl className="divide-y divide-line">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="grid gap-1 px-6 py-3.5 sm:grid-cols-[13rem_minmax(0,1fr)] sm:items-baseline sm:gap-4"
        >
          <dt className="text-sm text-ink-muted">{label}</dt>
          <dd
            className={
              value
                ? // break-words: ค่าที่ผู้ใช้กรอกเองอาจเป็นสตริงยาวที่ไม่มีช่องว่างเลย
                  // (endpoint, อีเมล, หมายเหตุ) ซึ่งไม่มีจุดให้ตัดบรรทัดและจะดันทะลุการ์ดออกไป
                  "whitespace-pre-wrap break-words text-[15px] text-ink"
                : "text-[15px] text-ink-subtle"
            }
          >
            {value || "—"}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 13.2.3 ปีกับเดือนอ่านรวมเป็นประโยคเดียว */
function personalDataPeriod(request: DatasetRequest): string | null {
  const parts: string[] = [];
  if (request.personalDataProcessingPeriodYear) {
    parts.push(`${request.personalDataProcessingPeriodYear.toLocaleString("th-TH")} ปี`);
  }
  if (request.personalDataProcessingPeriodMonth) {
    parts.push(`${request.personalDataProcessingPeriodMonth.toLocaleString("th-TH")} เดือน`);
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

const grant = (value: boolean | null) => (value === null ? null : value ? "อนุญาต" : "ไม่อนุญาต");

/**
 * การ์ด Jira ของผู้เชี่ยวชาญในกล่องผู้เชี่ยวชาญ (การ์ด "[Enhance] JIRA integration" 2026-11-08)
 *
 * ผู้ประสานงานไม่มีปุ่มลองใหม่ — งานที่ส่งไม่สำเร็จเป็นเรื่องของผู้ดูแลระบบ (/console → ตั้งค่าระบบ → Jira) ที่ได้อีเมลแจ้งเตือนแล้ว
 */
function JiraLine({ jira }: { jira: DatasetJiraStatus }) {
  const link = jira.issueKey ? (
    jira.url ? (
      <a href={jira.url} target="_blank" rel="noreferrer" className="font-medium text-navy-700 hover:underline">
        {jira.issueKey}
      </a>
    ) : (
      <span className="font-medium">{jira.issueKey}</span>
    )
  ) : null;

  let status: ReactNode;
  if (jira.state === "DONE") {
    status = <span className="rounded-full bg-success-bg px-2.5 py-0.5 text-[13px] font-medium text-success">ผู้เชี่ยวชาญตรวจเสร็จแล้ว</span>;
  } else if (jira.delivery === "failed") {
    status = <span className="text-[14px] text-danger">ส่งไป Jira ไม่สำเร็จ — แจ้งผู้ดูแลระบบแล้ว</span>;
  } else if (jira.delivery === "pending") {
    status = <span className="text-[14px] text-ink-muted">กำลังส่งไป Jira…</span>;
  } else if (jira.state === "ENDED") {
    status = <span className="text-[14px] text-ink-muted">เลิกติดตามแล้ว</span>;
  } else {
    status = <span className="text-[14px] text-ink-muted">รอผู้เชี่ยวชาญย้ายการ์ดไป Done</span>;
  }

  return (
    <dl className="grid gap-1 border-t border-line px-6 py-3.5 sm:grid-cols-[13rem_minmax(0,1fr)] sm:items-baseline sm:gap-4">
      <dt className="text-sm text-ink-muted">การ์ด Jira</dt>
      <dd className="space-y-1 text-[15px] text-ink">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {link}
          {status}
        </div>
        {jira.issueKey && jira.assigneeFound === false && jira.state === "OPEN" ? (
          <p className="text-[13px] text-warning">ไม่พบบัญชี Jira ของผู้เชี่ยวชาญ — การ์ดยังไม่มีผู้รับผิดชอบ</p>
        ) : null}
      </dd>
    </dl>
  );
}

/**
 * ถามยืนยันเมื่อผู้ประสานงานจะดำเนินการต่อทั้งที่ผู้เชี่ยวชาญยังไม่ปิดการ์ด — อยู่ในกล่องยืนยันที่ทุกปุ่มมีอยู่แล้ว ปุ่มยืนยันของกล่องคือคำตอบ
 * ไม่ห้าม: การขอความเห็นยังเป็นความเห็นประกอบ ไม่ใช่ด่าน (ตกลงกับ BDI 2026-11-08)
 */
function JiraOpenWarning({ jira, withdraw = false }: { jira?: DatasetJiraStatus | null; withdraw?: boolean }) {
  if (!jira || jira.state !== "OPEN") return null;
  return (
    <div role="note" className="mb-4 rounded-xl bg-warning-bg px-4 py-3 text-[14px] leading-relaxed text-ink">
      <p className="font-medium">
        ผู้เชี่ยวชาญยังตรวจสอบไม่เสร็จ{jira.issueKey ? ` (${jira.issueKey})` : ""} ต้องการดำเนินการต่อหรือไม่?
      </p>
      <p className="mt-1 text-[13px] text-ink-muted">
        {withdraw ? "เมื่อบันทึก" : "เมื่อยืนยัน"} ระบบจะเขียนบันทึกลงการ์ด Jira ย้ายการ์ดไป Archived และเลิกติดตาม
        — comment ที่ผู้เชี่ยวชาญเขียนหลังจากนี้จะไม่ถูกคัดลอกเข้าประวัติ
      </p>
    </div>
  );
}
