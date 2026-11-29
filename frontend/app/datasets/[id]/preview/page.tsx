"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { LegalDocumentsCard, useLegalDocuments } from "@/components/organization/LegalDocuments";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/components/ui/Toast";
import { api, ApiError } from "@/lib/api";
import { isOrganizationFrozen } from "@/lib/status";
import { stashSubmitErrors } from "@/lib/submit-errors";
import { useRequireAuth } from "@/lib/require-auth";
import { isLegalLocked } from "@/components/legal/LegalLockNotice";
import {
  DATASET_ATTACHMENT_LABELS,
  datasetTitle,
  sortDatasetAttachments,
  type DatasetRequest,
} from "@/lib/types";

export default function DatasetPreviewPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { show } = useToast();

  const { ready, user } = useRequireAuth();
  const [request, setRequest] = useState<DatasetRequest | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // ผูกกับ id ของคำขอที่โหลดมาแล้ว ไม่ใช่พารามิเตอร์บน URL
  const {
    documents,
    error: documentsError,
    reload: reloadDocuments,
  } = useLegalDocuments(request?.id ?? null, "dataset-requests");

  useEffect(() => {
    // ยังไม่ล็อกอิน = API ตอบได้แค่ 401 และหน้านี้จะหมุนค้างตลอดกาล
    // useRequireAuth พาไป /login?next=<หน้านี้> ให้แล้ว
    if (!ready) return;
    api
      .get<{ request: DatasetRequest }>(`/api/dataset-requests/${id}`)
      .then((d) => {
        // นำส่งได้เฉพาะฉบับร่างและคำขอที่ถูกส่งกลับ — คำขอที่นำส่งไปแล้วเปิดหน้านี้มาก็กดอะไรไม่ได้ (409)
        if (d.request.status !== "DRAFT" && d.request.status !== "RETURNED") {
          router.replace(`/datasets/${d.request.id}`);
          return;
        }
        // หน่วยงานถูกระงับหรือยุติ — นำส่งไม่ได้ (409) ไปหน้ารายละเอียดที่บอกเหตุผล
        // หน่วยงานต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ — บันทึก/นำส่งตอบ 409 อยู่แล้ว ไม่เปิดฟอร์มให้กรอกเสียเปล่า
        if (isLegalLocked(user?.organization)) {
          show({
            tone: "info",
            title: "หน่วยงานต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ก่อน จึงแก้ไขคำขอไม่ได้",
            detail: "โปรดแจ้งผู้มีอำนาจอนุมัติของหน่วยงานอนุมัติได้ที่หน้าเอกสารทางกฎหมาย",
          });
          router.replace(`/datasets/${d.request.id}`);
          return;
        }
        if (isOrganizationFrozen(d.request.organization.status)) {
          show({
            tone: "info",
            title: "หน่วยงานถูกระงับการใช้งาน จึงแก้ไขคำขอไม่ได้",
            detail: "คำขอหยุดอยู่ที่ขั้นเดิม กรุณาติดต่อผู้ดูแลระบบสำหรับข้อมูลเพิ่มเติม",
          });
          router.replace(`/datasets/${d.request.id}`);
          return;
        }
        setRequest(d.request);
      })
      .catch(() => show({ tone: "error", title: "โหลดข้อมูลไม่สำเร็จ" }));
  }, [id, show, ready, router]);

  if (!request) return <Spinner />;

  const form = request.attachments.find((a) => a.kind === "GENERATED_FORM");
  const supporting = sortDatasetAttachments(
    request.attachments.filter((a) => a.kind !== "GENERATED_FORM"),
  );

  const submit = async () => {
    setSubmitting(true);
    try {
      await api.post(`/api/dataset-requests/${id}/submit`);
      show({
        tone: "success",
        title: "นำส่งคำขอเรียบร้อย",
        detail: "ระบบแจ้งผู้ประสานงานของ BDI ให้เข้ามาตรวจสอบแล้ว",
      });
      router.push(`/datasets/${id}`);
    } catch (err) {
      // เหตุผลเดียวกับหน้าตรวจสอบของเส้นทางจดทะเบียนหน่วยงาน — ดู lib/submit-errors.ts
      const fields = err instanceof ApiError ? err.fields : {};
      const count = Object.keys(fields).length;
      if (count > 0) {
        stashSubmitErrors(String(id), fields);
        show({
          tone: "error",
          title: "นำส่งไม่สำเร็จ — ข้อมูลยังไม่ถูกต้อง",
          detail: `กรุณาตรวจสอบ ${count} รายการที่ทำเครื่องหมายไว้ในแบบฟอร์ม`,
        });
        router.push(`/datasets/${id}/edit`);
        return;
      }
      show({
        tone: "error",
        title: "นำส่งไม่สำเร็จ",
        detail: err instanceof ApiError ? err.message : undefined,
      });
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      <Link
        href={`/datasets/${id}/edit`}
        className="text-sm font-medium text-navy-700 hover:underline"
      >
        ← กลับไปแก้ไขข้อมูล
      </Link>

      <header className="mb-7 mt-4">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-coral-500">
          {request.requestNumber}
        </p>
        <h1 className="mt-1 text-[26px] font-semibold text-navy-800">ตรวจสอบคำขอก่อนนำส่ง</h1>
        <p className="mt-1.5 text-[15px] leading-relaxed text-ink-muted">
          ระบบสร้างแบบฟอร์มจากข้อมูลที่คุณกรอก กรุณาตรวจสอบทั้งแบบฟอร์มและเอกสารแนบให้เรียบร้อย
          เมื่อนำส่งแล้วจะแก้ไขไม่ได้จนกว่าผู้ตรวจสอบจะส่งกลับ
        </p>
      </header>

      <div className="flex flex-col gap-6">
        {/*
          การ์ดเดียวกับที่หน้าตรวจสอบของเส้นทางจดทะเบียนหน่วยงานใช้ (BDI ขอเมื่อ
          2026-09-11 ว่าให้ทั้งสองเส้นทางหน้าตาเหมือนกัน และให้ "มีปุ่ม preview เอกสาร
          ได้เลย" อยู่บนหน้านี้) — เดิมหน้านี้ฝังตัวอ่าน PDF ของแบบฟอร์มไว้ตรง ๆ ซึ่งอ่าน
          ได้ฉบับเดียวและไม่เหมือนอีกเส้นทางหนึ่ง
        */}
        <LegalDocumentsCard
          documents={documents}
          description={datasetTitle(request)}
          error={documentsError}
          onRetry={reloadDocuments}
          regenerateLabel="ตรวจสอบคำขอ"
        />

        <Card>
          <CardHeader title="เอกสารแนบ" description="ตรวจว่าไฟล์ที่แนบเป็นฉบับล่าสุด" />
          {supporting.length === 0 ? (
            <p className="px-6 py-5 text-sm text-ink-muted">ยังไม่มีเอกสารแนบ</p>
          ) : (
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
          )}
        </Card>
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={() => router.push(`/datasets/${id}/edit`)}>
          แก้ไขข้อมูล
        </Button>
        <Button onClick={submit} loading={submitting} disabled={!form}>
          นำส่งคำขอ
        </Button>
      </div>
    </div>
  );
}
