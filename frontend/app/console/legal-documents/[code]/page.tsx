"use client";

import clsx from "clsx";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { ActionDialog } from "@/components/console/ActionDialog";
import { RelatedRequestsModal, type RelatedRequestsTarget } from "@/components/console/RelatedRequestsModal";
import { PdfPane, UploadVersionModal, usePdfPreview } from "@/components/console/LegalUpload";
import { Badge, ErrorNotice, PageHeader, Panel, Tag } from "@/components/console/ui";
import { Pagination } from "@/components/list/Pagination";
import { Button } from "@/components/ui/Button";
import { TextAreaField, TextField } from "@/components/ui/Field";
import { EyeIcon, EyeSlashIcon } from "@/components/ui/Icons";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/components/ui/Toast";
import { adminErrorView, type AdminErrorView } from "@/lib/admin-errors";
import { ApiError, api } from "@/lib/api";
import { type ReacceptanceSummary,
  ACTIVE_META,
  INACTIVE_META,
  SCOPE_TITLES,
  VERSION_META,
  type LegalDocument,
  type LegalVersionRow,
} from "@/lib/legal-admin";
import { formatThaiDate } from "@/lib/status";
import { useAdminData } from "@/lib/use-admin";

/**
 * แก้เอกสารหนึ่งฉบับ — ข้อมูลประจำตัว เปิด/ปิดใช้ เวอร์ชันที่ใช้อยู่ และประวัติเวอร์ชัน (card "Enhance Legal document management" ข้อ 2, 9)
 *
 * แสดงแค่เวอร์ชันที่ใช้อยู่ ประวัติทั้งหมดซ่อนหลังปุ่ม "Version History" (แบ่งหน้า) ปุ่มปิดใช้และช่อง "ข้ามได้" ถูกปิดไว้พร้อมบอกเหตุผลเมื่อทำให้
 * หมวดเสียกติกา (ต้องมีเอกสารที่ผู้ใช้เห็นและเป็นเอกสารบังคับอย่างน้อย 1 ฉบับ) — เป็นการบอกก่อนกด ด่านจริงอยู่ที่ API ซึ่งตอบ 409 พร้อมเหตุผลเดียวกัน
 */
export default function ConsoleLegalDocumentPage() {
  const params = useParams<{ code: string }>();
  const code = decodeURIComponent(params.code ?? "");
  const { data, error, loading, reload } = useAdminData<{ documents: LegalDocument[] }>("/api/admin/legal-documents");
  const [uploading, setUploading] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [deletingDoc, setDeletingDoc] = useState(false);
  const router = useRouter();
  const [previewing, setPreviewing] = useState<PreviewTarget | null>(null);
  const [related, setRelated] = useState<RelatedRequestsTarget | null>(null);
  const [downloading, setDownloading] = useState<RelatedRequestsTarget | null>(null);
  const { show } = useToast();

  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorNotice view={adminErrorView(error)} />;
  if (!data) return null;

  const doc = data.documents.find((d) => d.code === code);
  if (!doc) {
    return (
      <PageHeader
        title="ไม่พบเอกสาร"
        back={{ href: "/console/legal-documents", label: "เอกสารทางกฎหมาย" }}
        description={`ไม่มีเอกสารรหัส ${code} ในระบบ`}
      />
    );
  }

  const sameScope = data.documents.filter((d) => d.scope === doc.scope);
  const serving = sameScope.filter((d) => d.isActive && d.hasPublishedVersion);
  const isServing = doc.isActive && doc.hasPublishedVersion;
  const lastRequired = isServing && doc.isRequired && serving.filter((d) => d.isRequired).length === 1;
  const scopeTitle = SCOPE_TITLES[doc.scope];

  /** เหตุผลที่ปิดใช้ไม่ได้ — ข้อความเดียวกับที่ API ตอบ 409 (`assertScopeStillWorks()` ใน admin-legal-documents.ts) */
  const cannotDeactivate = !doc.isActive
    ? null
    : isServing && serving.length === 1
      ? "ปิดใช้ไม่ได้ — เป็นเอกสารที่ใช้งานเพียงฉบับเดียวของหมวดนี้"
      : lastRequired
        ? "ปิดใช้ไม่ได้ — เป็นเอกสารบังคับฉบับสุดท้ายของหมวดนี้"
        : null;
  const cannotActivate = doc.isActive
    ? null
    : doc.hasPublishedVersion
      ? null
      : "เปิดใช้ไม่ได้ — ยังไม่มีเวอร์ชันที่เผยแพร่";

  /** เหตุผลที่ลบทั้งฉบับไม่ได้ — ข้อความเดียวกับที่ `DELETE …/legal-documents/:code` ตอบ 409 */
  const cannotDelete = doc.isSeeded
    ? "ลบไม่ได้ — A0–A4 เป็นเอกสารตั้งต้นของระบบ ใช้การปิดใช้แทน"
    : doc.isActive
      ? "ลบไม่ได้ — เอกสารยังเปิดใช้อยู่ ปิดใช้ก่อน"
      : doc.usageCount > 0
        ? `ลบไม่ได้ — มี ${doc.usageCount.toLocaleString("th-TH")} คำขอใช้เอกสารนี้อยู่`
        : doc.acceptanceCount > 0
          ? "ลบไม่ได้ — มีหลักฐานการยอมรับเอกสารนี้"
          : null;

  return (
    <div>
      <PageHeader
        eyebrow={`ตั้งค่าเอกสาร · ${scopeTitle}`}
        title={
          <span className="flex flex-wrap items-center gap-2">
            {doc.name}
            <Tag>{doc.code}</Tag>
          </span>
        }
        back={{ href: "/console/legal-documents", label: "เอกสารทางกฎหมาย" }}
      />

      <div className="space-y-6">
        <Panel
          title={
            <span className="flex flex-wrap items-center gap-2">
              สถานะการใช้งาน
              <Badge meta={doc.isActive ? ACTIVE_META : INACTIVE_META} className="leading-5" />
            </span>
          }
          // มีคำอธิบายก็ต่อเมื่อปุ่มถูกปิด — บอกเหตุผลที่ทำไม่ได้ ไม่ใช่อธิบายสถานะ
          description={cannotDeactivate ?? cannotActivate ?? undefined}
          actions={
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant={doc.isActive ? "secondary" : "primary"}
                // ลูกตาชุดเดียวกับหน้าเอกสารดาวน์โหลดและช่องรหัสผ่าน: ไอคอนคือสถานะตอนนี้ ข้อความคือสิ่งที่กดแล้วจะเกิด
                icon={doc.isActive ? <EyeIcon className="h-4 w-4" /> : <EyeSlashIcon className="h-4 w-4" />}
                disabled={Boolean(cannotDeactivate ?? cannotActivate)}
                onClick={() => setToggling(true)}
              >
                {doc.isActive ? "ปิดใช้เอกสารนี้" : "เปิดใช้เอกสารนี้"}
              </Button>
              {/* ปุ่มเดียวกับลบเวอร์ชัน — ลบได้เฉพาะเอกสารที่ปิดใช้และไม่เคยมีใครใช้ จึงไม่มีหลักฐานให้เสีย ยืนยันครั้งเดียวพอ */}
              <DeleteButton reason={cannotDelete} onClick={() => setDeletingDoc(true)} />
            </div>
          }
          compact
        />

        <InfoForm key={doc.code + doc.name + (doc.shortname ?? "") + (doc.legalNotice ?? "") + doc.isRequired} doc={doc} lastRequired={lastRequired} scopeTitle={scopeTitle} onSaved={reload} />


        <ActiveVersion
          doc={doc}
          code={code}
          onUpload={() => setUploading(true)}
          onPreview={() => doc.activeVersion && setPreviewing({ id: doc.activeVersion.id, versionNumber: doc.activeVersion.versionNumber, mode: "rendered" })}
          onDownload={() =>
            doc.activeVersion &&
            setDownloading({ code: doc.code, versionId: doc.activeVersion.id, versionNumber: doc.activeVersion.versionNumber })
          }
          onRelated={() =>
            doc.activeVersion &&
            setRelated({ code: doc.code, versionId: doc.activeVersion.id, versionNumber: doc.activeVersion.versionNumber })
          }
          onHistory={() => setShowHistory((s) => !s)}
          historyOpen={showHistory}
        />

        {showHistory ? (
          <VersionHistory
            doc={doc}
            onChanged={reload}
            onPreview={(v) => setPreviewing({ id: v.id, versionNumber: v.versionNumber, mode: "rendered" })}
            onRelated={(v) => setRelated({ code: doc.code, versionId: v.id, versionNumber: v.versionNumber })}
            onDownload={(v) => setDownloading({ code: doc.code, versionId: v.id, versionNumber: v.versionNumber })}
          />
        ) : null}
      </div>

      <VersionPreviewModal doc={doc} target={previewing} onClose={() => setPreviewing(null)} />
      <RelatedRequestsModal target={related} onClose={() => setRelated(null)} />
      <DownloadModal target={downloading} onClose={() => setDownloading(null)} />
      <UploadVersionModal
        doc={uploading ? doc : null}
        onClose={() => setUploading(false)}
        onDone={() => {
          show({ tone: "success", title: "บันทึกเวอร์ชันใหม่แล้ว" });
          reload();
        }}
      />
      <ActionDialog
        open={toggling}
        onClose={() => setToggling(false)}
        title={doc.isActive ? `ปิดใช้ ${doc.code}` : `เปิดใช้ ${doc.code}`}
        confirmLabel={doc.isActive ? "ปิดใช้" : "เปิดใช้"}
        tone={doc.isActive ? "danger" : "primary"}
        reason={false}
        onConfirm={async () => {
          const res = await api.patch<{ message: string }>(`/api/admin/legal-documents/${doc.code}`, {
            isActive: !doc.isActive,
          });
          show({ tone: "success", title: res.message });
          reload();
        }}
      />
      <ActionDialog
        open={deletingDoc}
        onClose={() => setDeletingDoc(false)}
        title={`ลบเอกสาร ${doc.code} ถาวร`}
        description={
          `เอกสารนี้และทุกเวอร์ชัน (${doc.versionCount.toLocaleString("th-TH")} เวอร์ชัน) รวมไฟล์ต้นฉบับและ PDF จะถูกลบออกจากระบบ ย้อนกลับไม่ได้` +
          (doc.requestFileCount > 0
            ? ` · PDF ที่สร้างไว้ในคำขอฉบับร่าง ${doc.requestFileCount.toLocaleString("th-TH")} รายการจะถูกลบด้วย`
            : "")
        }
        confirmLabel="ลบถาวร"
        tone="danger"
        reason={false}
        onConfirm={async () => {
          const res = await api.remove<{ message: string }>(`/api/admin/legal-documents/${doc.code}`);
          show({ tone: "success", title: res.message });
          router.push("/console/legal-documents");
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------- ข้อมูลประจำตัว

function InfoForm({
  doc,
  lastRequired,
  scopeTitle,
  onSaved,
}: {
  doc: LegalDocument;
  lastRequired: boolean;
  scopeTitle: string;
  onSaved: () => void;
}) {
  const [name, setName] = useState(doc.name);
  const [shortname, setShortname] = useState(doc.shortname ?? "");
  const [notice, setNotice] = useState(doc.legalNotice ?? "");
  const [required, setRequired] = useState(doc.isRequired);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AdminErrorView | null>(null);
  const { show } = useToast();

  const dirty =
    name.trim() !== doc.name ||
    shortname.trim() !== (doc.shortname ?? "") ||
    notice.trim() !== (doc.legalNotice ?? "") ||
    required !== doc.isRequired;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.patch<{ message?: string }>(`/api/admin/legal-documents/${doc.code}`, {
        nameTh: name.trim(),
        shortname: shortname.trim() || null,
        legalNotice: notice.trim() || null,
        isRequired: required,
      });
      show({ tone: "success", title: "บันทึกข้อมูลเอกสารแล้ว", detail: res.message });
      onSaved();
    } catch (err) {
      setError(adminErrorView(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="ข้อมูลเอกสาร">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <TextField
          label="ชื่อเอกสาร (name_th)"
          required
          value={name}
          maxLength={500}
          onChange={(e) => setName(e.target.value)}
          error={error?.fields.nameTh}
        />
        <TextField
          label="ชื่อสั้น (short_name)"
          value={shortname}
          maxLength={200}
          onChange={(e) => setShortname(e.target.value)}
          error={error?.fields.shortname}
        />
        <TextAreaField
          label="ข้อความเตือนใต้เอกสาร (legal_notice)"
          rows={3}
          value={notice}
          onChange={(e) => setNotice(e.target.value)}
          error={error?.fields.legalNotice}
        />
        <div>
          <label className={clsx("flex items-start gap-2.5 rounded-xl bg-canvas px-4 py-3 text-[14px]", lastRequired && "opacity-70")}>
            <input
              type="checkbox"
              className="mt-1"
              checked={!required}
              disabled={lastRequired}
              onChange={(e) => setRequired(!e.target.checked)}
            />
            <span>
              <span className="font-medium text-ink">ผู้ลงนามข้ามเอกสารนี้ได้ (ไม่บังคับ)</span>
            </span>
          </label>
          {lastRequired ? (
            <p role="note" className="mt-2 text-[13px] text-ink-muted">
              เปลี่ยนเป็นไม่บังคับไม่ได้ — เป็นเอกสารบังคับฉบับสุดท้ายของหมวดนี้
            </p>
          ) : null}
        </div>
        {error ? <ErrorNotice view={error} hideFields={["nameTh", "shortname", "legalNotice"]} /> : null}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={!dirty || busy}
            onClick={() => {
              setName(doc.name);
              setShortname(doc.shortname ?? "");
              setNotice(doc.legalNotice ?? "");
              setRequired(doc.isRequired);
              setError(null);
            }}
          >
            ยกเลิกการแก้ไข
          </Button>
          <Button type="submit" loading={busy} disabled={!dirty || name.trim() === ""}>
            บันทึก
          </Button>
        </div>
      </form>
    </Panel>
  );
}

// ---------------------------------------------------------------- เวอร์ชันที่ใช้อยู่

function ActiveVersion({
  doc,
  code,
  onUpload,
  onPreview,
  onRelated,
  onDownload,
  onHistory,
  historyOpen,
}: {
  doc: LegalDocument;
  code: string;
  onUpload: () => void;
  onPreview: () => void;
  onRelated: () => void;
  onDownload: () => void;
  onHistory: () => void;
  historyOpen: boolean;
}) {
  const v = doc.activeVersion;

  return (
    <Panel
      centered
      title="Version"
      actions={
        <>
          <Button size="sm" variant="secondary" onClick={onHistory} aria-expanded={historyOpen}>
            Version History{doc.versionCount > 0 ? ` (${doc.versionCount})` : ""}
          </Button>
          <Button size="sm" onClick={onUpload}>
            อัปโหลดฉบับใหม่
          </Button>
        </>
      }
    >
      {v ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="flex items-center gap-2 font-medium text-ink">
              Version {v.displayVersionNumber} <Badge meta={VERSION_META.PUBLISHED} className="leading-5" />
            </p>
            <p className="text-[13.5px] text-ink-muted">
              เผยแพร่ล่าสุด {formatThaiDate(v.publishedAt)}
              {v.publishedBy ? ` โดย ${v.publishedBy}` : ""}
              {doc.draftVersionCount > 0 ? ` · มีฉบับร่างรอเผยแพร่ ${doc.draftVersionCount} ฉบับ` : ""}
            </p>
            <p className="text-[13.5px] text-ink-muted">
              ใช้งานใน <span className="tabular-nums font-medium text-ink">{v.usageCount.toLocaleString("th-TH")}</span> คำขอ
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={onPreview}
              className="rounded-full px-3 py-1.5 text-[13.5px] font-medium text-navy-700 hover:bg-navy-50"
            >
              ดูตัวอย่าง
            </button>
            <button
              type="button"
              onClick={onRelated}
              className="rounded-full px-3 py-1.5 text-[13.5px] font-medium text-navy-700 hover:bg-navy-50"
            >
              ดูคำขอที่เกี่ยวข้อง
            </button>
            <button
              type="button"
              onClick={onDownload}
              className="rounded-full px-3 py-1.5 text-[13.5px] font-medium text-navy-700 hover:bg-navy-50"
            >
              ดาวน์โหลด
            </button>
            <DeleteButton reason="ลบไม่ได้ — เป็นฉบับที่ใช้อยู่" onClick={() => undefined} />
          </div>
        </div>
      ) : (
        <p role="note" className="rounded-xl bg-warning-bg px-4 py-3 text-[14px] text-ink">
          ยังไม่มีเวอร์ชันที่เผยแพร่{doc.draftVersionCount > 0 ? ` · มีฉบับร่าง ${doc.draftVersionCount} ฉบับ` : ""}
        </p>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- ประวัติเวอร์ชัน

interface HistoryPayload {
  page: number;
  pageSize: number;
  total: number;
  versions: LegalVersionRow[];
}

function VersionHistory({
  doc,
  onChanged,
  onPreview,
  onRelated,
  onDownload,
}: {
  doc: LegalDocument;
  onChanged: () => void;
  onPreview: (v: LegalVersionRow) => void;
  onRelated: (v: LegalVersionRow) => void;
  onDownload: (v: LegalVersionRow) => void;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const history = useAdminData<HistoryPayload>(
    `/api/admin/legal-documents/${doc.code}/versions?page=${page}&pageSize=${pageSize}`,
  );
  const [activating, setActivating] = useState<LegalVersionRow | null>(null);
  /** ผลของการเริ่มงานลงนาม — บอกจำนวนที่ไม่สำเร็จด้วย ไม่ใช่แค่จำนวนที่สำเร็จ (bug scan ข้อ 39) */
  const showReacceptance = (title: string, summary: ReacceptanceSummary | null) => {
    if (!summary) {
      show({ tone: "success", title });
      return;
    }
    const failed = (summary.failed ?? 0) + (summary.registrationsFailed ?? 0);
    show({
      tone: failed > 0 ? "error" : "success",
      title,
      detail:
        `ส่งให้หน่วยงานลงนาม ${summary.organizations} หน่วยงาน` +
        (summary.registrationsReopened > 0 ? ` · คำขอลงทะเบียนที่ต้องอนุมัติใหม่ ${summary.registrationsReopened} คำขอ` : "") +
        (failed > 0 ? ` · ไม่สำเร็จ ${failed} รายการ — กด "ส่งให้หน่วยงานลงนามอีกครั้ง" ที่แถวของเวอร์ชันนี้` : ""),
    });
  };
  const restartReacceptance = async (v: LegalVersionRow) => {
    try {
      const res = await api.post<{ reacceptance: ReacceptanceSummary }>(
        `/api/admin/legal-documents/${doc.code}/versions/${v.id}/reacceptance`,
      );
      showReacceptance(`ตรวจงานลงนามของ Version ${v.displayVersionNumber} แล้ว`, res.reacceptance);
      refresh();
    } catch (err) {
      show({ tone: "error", title: "เริ่มงานลงนามไม่สำเร็จ", detail: err instanceof ApiError ? err.message : undefined });
    }
  };
  const [deleting, setDeleting] = useState<LegalVersionRow | null>(null);
  const { show } = useToast();

  const refresh = () => {
    history.reload();
    onChanged();
  };

  return (
    <Panel title="Version History" flush>
      {history.loading && !history.data ? (
        <div className="p-6">
          <Spinner />
        </div>
      ) : history.error && !history.data ? (
        <div className="p-5">
          <ErrorNotice view={adminErrorView(history.error)} />
        </div>
      ) : history.data ? (
        <div className="p-5">
          <div>
            <ul className="divide-y divide-line rounded-xl ring-1 ring-line">
              {history.data.versions.map((v) => (
                <li key={v.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-2 font-medium text-ink">
                      {/*
                        ป้ายเฉพาะเวอร์ชันที่ใช้งานอยู่และฉบับร่าง (BDI ขอ 2026-11-22) — "ฉบับก่อน" กับ "ให้หน่วยงานลงนามซ้ำ" อ่านแล้วเข้าใจผิด:
                        เวอร์ชันที่ไม่มีป้ายคือเวอร์ชันเก่าอยู่แล้ว และเอกสารของคำขอลงทะเบียนทุกเวอร์ชันให้หน่วยงานลงนามซ้ำเสมอ ไม่ใช่สิ่งที่ต้องบอกรายเวอร์ชัน
                      */}
                      Version {v.displayVersionNumber}{" "}
                      {v.status === "PUBLISHED" || v.status === "DRAFT" ? <Badge meta={VERSION_META[v.status]} /> : null}
                    </p>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onPreview(v)}
                        className="rounded-full px-2.5 py-1 text-[13px] font-medium text-navy-700 hover:bg-navy-50"
                      >
                        ดูตัวอย่าง
                      </button>
                      <button
                        type="button"
                        onClick={() => onRelated(v)}
                        className="rounded-full px-2.5 py-1 text-[13px] font-medium text-navy-700 hover:bg-navy-50"
                      >
                        ดูคำขอที่เกี่ยวข้อง
                      </button>
                      <button
                        type="button"
                        onClick={() => onDownload(v)}
                        className="rounded-full px-2.5 py-1 text-[13px] font-medium text-navy-700 hover:bg-navy-50"
                      >
                        ดาวน์โหลด
                      </button>
                      {v.status === "DRAFT" ? (
                        <button
                          type="button"
                          onClick={() => setActivating(v)}
                          className="rounded-full px-2.5 py-1 text-[13px] font-medium text-coral-600 hover:bg-coral-50"
                        >
                          ใช้เวอร์ชันนี้
                        </button>
                      ) : null}
                      {v.status === "PUBLISHED" && doc.scope === "ORGANIZATION_REGISTRATION" ? (
                        <button
                          type="button"
                          title="ใช้เมื่อการเผยแพร่หยุดกลางทาง — หน่วยงานที่มีงานลงนามของเวอร์ชันนี้แล้วจะไม่ถูกแตะซ้ำ"
                          onClick={() => void restartReacceptance(v)}
                          className="rounded-full px-2.5 py-1 text-[13px] font-medium text-navy-700 hover:bg-navy-50"
                        >
                          ส่งให้หน่วยงานลงนามอีกครั้ง
                        </button>
                      ) : null}
                      {/* ไม่มี "เผยแพร่อีกครั้ง" — ประวัติดูได้อย่างเดียว เวอร์ชันที่ถูกแทนที่นำกลับมาใช้ไม่ได้ (BDI ตัดฟีเจอร์ย้อนเวอร์ชันออก 2026-11-22) */}
                      <DeleteButton
                        small
                        reason={
                          v.isActive
                            ? "ลบไม่ได้ — เป็นฉบับที่ใช้อยู่"
                            : v.usageCount > 0
                              ? `ลบไม่ได้ — มี ${v.usageCount.toLocaleString("th-TH")} คำขอใช้เอกสารเวอร์ชันนี้อยู่`
                              : !v.canDelete
                                ? "ลบไม่ได้ — มีหลักฐานการยอมรับเอกสารเวอร์ชันนี้"
                                : null
                        }
                        onClick={() => setDeleting(v)}
                      />
                    </div>
                  </div>
                  <p className="mt-0.5 text-[13px] text-ink-muted">
                    {v.filename} · อัปโหลด {formatThaiDate(v.createdAt)}
                    {v.createdBy ? ` โดย ${v.createdBy}` : ""}
                  </p>
                  <p className="text-[13px] text-ink-muted">
                    ใช้งานใน <span className="tabular-nums font-medium text-ink">{v.usageCount.toLocaleString("th-TH")}</span> คำขอ
                  </p>
                  <p className="text-[13px] text-ink-muted">
                    {v.publishedAt ? `เผยแพร่ล่าสุด ${formatThaiDate(v.publishedAt)}${v.publishedBy ? ` โดย ${v.publishedBy}` : ""}` : "ยังไม่เผยแพร่"}
                    {v.supersededAt ? ` · แทนที่เมื่อ ${formatThaiDate(v.supersededAt)}` : ""}
                  </p>
                </li>
              ))}
            </ul>
            <Pagination
              info={{ ...history.data, pageCount: Math.max(1, Math.ceil(history.data.total / pageSize)) }}
              onPage={setPage}
              pageSize={pageSize}
              onPageSize={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          </div>
        </div>
      ) : null}

      <ActionDialog
        open={activating !== null}
        onClose={() => setActivating(null)}
        title={activating ? `ใช้ Version ${activating.displayVersionNumber} ของ ${doc.code}` : ""}
        description={
          doc.scope === "ORGANIZATION_REGISTRATION"
            ? "หน่วยงานที่ลงนามเอกสารนี้ไว้จะทำรายการชุดข้อมูลไม่ได้ จนกว่าผู้มีอำนาจอนุมัติของหน่วยงานจะลงนามเวอร์ชันนี้และ BDI อนุมัติ คำขอลงทะเบียนที่รออนุมัติอยู่จะได้เอกสารชุดใหม่"
            : undefined
        }
        confirmLabel="ใช้เวอร์ชันนี้"
        reason={false}
        onConfirm={async () => {
          if (!activating) return;
          const res = await api.post<{ message: string; reacceptance: ReacceptanceSummary | null }>(
            `/api/admin/legal-documents/${doc.code}/versions/${activating.id}/activate`,
          );
          showReacceptance(res.message, res.reacceptance);
          refresh();
        }}
      />
      <ActionDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={deleting ? `ลบ Version ${deleting.displayVersionNumber} ของ ${doc.code} ถาวร` : ""}
        description="ไฟล์ต้นฉบับและ PDF ของเวอร์ชันนี้จะถูกลบออกจากระบบ ย้อนกลับไม่ได้"
        confirmLabel="ลบถาวร"
        tone="danger"
        reason={false}
        onConfirm={async () => {
          if (!deleting) return;
          const res = await api.remove<{ message: string }>(
            `/api/admin/legal-documents/${doc.code}/versions/${deleting.id}`,
          );
          show({ tone: "success", title: res.message });
          refresh();
        }}
      />
    </Panel>
  );
}

/** ปุ่ม "ลบ" ของเวอร์ชัน — อยู่ขวาสุดของทุกแถว ลบไม่ได้ก็ยังเห็น แต่จาง และ title บอกเหตุผล */
function DeleteButton({ reason, onClick, small }: { reason: string | null; onClick: () => void; small?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={reason !== null}
      title={reason ?? undefined}
      className={clsx(
        "rounded-full font-medium text-danger enabled:hover:bg-danger-bg disabled:cursor-not-allowed disabled:opacity-40",
        small ? "px-2.5 py-1 text-[13px]" : "px-3 py-1.5 text-[13.5px]",
      )}
    >
      ลบ
    </button>
  );
}

// ---------------------------------------------------------------- ดาวน์โหลด

/** popup เลือกชนิดไฟล์ของเวอร์ชันหนึ่ง — ต้นฉบับ (.docx ที่อัปโหลด) หรือ PDF ฉบับเปล่า */
function DownloadModal({ target, onClose }: { target: RelatedRequestsTarget | null; onClose: () => void }) {
  const file = (kind: "docx" | "pdf") =>
    target ? api.fileUrl(`/api/admin/legal-documents/${target.code}/versions/${target.versionId}/file?kind=${kind}`) : "#";
  const option = "block rounded-xl border border-line px-4 py-3 text-[14.5px] font-medium text-navy-700 hover:bg-navy-50";
  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      title={target ? `ดาวน์โหลด ${target.code} Version ${target.versionNumber}` : ""}
    >
      <div className="space-y-3">
        <a href={file("docx")} onClick={onClose} className={option}>
          ดาวน์โหลดเอกสารต้นฉบับ
          <span className="block text-[13px] font-normal text-ink-muted">ไฟล์ .docx ที่อัปโหลดไว้</span>
        </a>
        <a href={file("pdf")} onClick={onClose} className={option}>
          ดาวน์โหลด PDF
          <span className="block text-[13px] font-normal text-ink-muted">PDF ฉบับเปล่า ยังไม่เติมข้อมูลคำขอ</span>
        </a>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- ตัวอย่างเอกสาร

interface PreviewTarget {
  id: string;
  versionNumber: number;
  mode: "raw" | "rendered";
}

/** modal ตัวอย่าง PDF ของเวอร์ชันที่เก็บไว้ — เปิดได้จากเวอร์ชันที่ใช้อยู่และจากทุกแถวของ Version History สลับ "ก่อน/หลัง render" ในตัว */
function VersionPreviewModal({
  doc,
  target,
  onClose,
}: {
  doc: LegalDocument;
  target: PreviewTarget | null;
  onClose: () => void;
}) {
  const preview = usePdfPreview();
  const [mode, setMode] = useState<"raw" | "rendered">("rendered");
  const { show } = preview;

  const load = useCallback(
    (t: PreviewTarget, m: "raw" | "rendered") => {
      setMode(m);
      void show(
        `Version ${t.versionNumber} — ${m === "raw" ? "ก่อน render" : "หลัง render"}`,
        m === "rendered",
        () => api.getBlob(`/api/admin/legal-documents/${doc.code}/versions/${t.id}/preview?mode=${m}`),
      );
    },
    [doc.code, show],
  );

  // เปิดเวอร์ชันใหม่ (หรือโหมดใหม่จากปุ่มข้างนอก) = โหลดตัวอย่างใหม่ทันที
  useEffect(() => {
    if (target) load(target, target.mode);
  }, [target, load]);

  return (
    <Modal
      open={target !== null}
      onClose={() => {
        preview.clear();
        onClose();
      }}
      title={target ? `ตัวอย่าง ${doc.name} — Version ${target.versionNumber}` : ""}
      size="xl"
    >
      {target ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={mode === "raw" ? "primary" : "secondary"} onClick={() => load(target, "raw")}>
              ก่อน render
            </Button>
            <Button size="sm" variant={mode === "rendered" ? "primary" : "secondary"} onClick={() => load(target, "rendered")}>
              หลัง render
            </Button>
          </div>
          <PdfPane preview={preview} />
        </div>
      ) : null}
    </Modal>
  );
}
