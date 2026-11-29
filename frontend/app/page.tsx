"use client";

import clsx from "clsx";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { BdiHome } from "@/components/home/BdiHome";
import { DatasetSection } from "@/components/home/DatasetSection";
import { LandingPage } from "@/components/landing/LandingPage";
import { ApprovalStepsCompact } from "@/components/review/ApprovalSteps";
import { OrganizationFrozenNotice } from "@/components/review/OrganizationFrozenNotice";
import { LegalLockNotice, isLegalLocked } from "@/components/legal/LegalLockNotice";
import { useSession, type SessionUser } from "@/components/SessionProvider";
import { Button } from "@/components/ui/Button";
import { Card, DotDecoration, OrganizationStatusBadge } from "@/components/ui/Card";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/components/ui/Toast";
import { api } from "@/lib/api";
import { useDatasetRegistration } from "@/lib/use-dataset-registration";
import { useOrganizationRegistration } from "@/lib/use-organization-registration";
import {
  formatThaiDate,
  isBdiStaff,
  isDocumentAdmin,
  isOrganizationFrozen,
  isOrganizationScopedRole,
  type OrganizationStatus,
} from "@/lib/status";
import {
  nodeCount,
  type JourneyNode,
  type ListSummary,
  type NodeKey,
  type PageInfo,
} from "@/lib/stage";
import type { DatasetRequestListItem, Organization, OrganizationListItem } from "@/lib/types";

/** ผลของ endpoint ที่แบ่งหน้าแล้ว — แถวของหน้านี้ กับจำนวนจริงทั้งหมด */
interface Page<T> {
  rows: T[];
  page: PageInfo;
}

const EMPTY_PAGE: PageInfo = { page: 1, pageSize: 5, total: 0, pageCount: 1 };

/**
 * "ยังเดินอยู่ในสายพาน" กับ "จบแล้ว"
 *
 * ฝั่งนี้เคยไล่ชื่อด่านเอง ซึ่งแปลว่าหน้าแรกรู้จักเส้นทาง — สิ่งที่กติกาของ lib/stage.ts
 * ห้ามไว้ และผิดทันทีที่เส้นทางเพิ่มด่าน `SUBMITTED,UNDER_REVIEW` เป็นคำนิยามของ
 * "ยังเดินอยู่" ที่ backend ใช้อยู่แล้ว (requestStatusFor) และ API ยังรับสองคำนี้อยู่
 * ส่วน SETTLED เป็นรายชื่อ RequestStatus ล้วน ซึ่งหน้าเว็บเป็นเจ้าของโดยชอบ
 */
const MOVING = "SUBMITTED,UNDER_REVIEW";
const SETTLED = ["DRAFT", "RETURNED", "APPROVED", "REJECTED", "CANCELLED"];

export default function HomePage() {
  const { user, loading } = useSession();
  const { start, starting } = useOrganizationRegistration();

  if (loading) return <Spinner />;
  // ผู้ที่ยังไม่ล็อกอินได้หน้าแนะนำระบบ ไม่ใช่หน้าล็อกอิน — เดิมเด้งไป /login ทันที
  // ทำให้ไม่มีที่อธิบายว่าระบบนี้คืออะไรให้คนที่เพิ่งเข้ามาอ่าน
  if (!user) return <LandingPage />;
  /**
   * ผู้ประสานงานของ BDI เคยถูกเด้งออกจากหน้านี้ไปยืนบนตารางคิว เพราะยังไม่มีหน้าแรกให้
   * ตอนนี้มีแล้ว — ต้องเช็ค **ก่อน** เงื่อนไข organizationId ข้างล่าง เพราะทุก role
   * assignment มีหน่วยงานติดมาด้วย ผู้ประสานงานของ BDI จึงสังกัดแถวหน่วยงาน BDI จริง ๆ
   * และจะตกไปได้หน้าแรกของผู้ใช้หน่วยงานถ้าปล่อยผ่าน
   */
  // ผู้เชี่ยวชาญด้านกฎหมายของ BDI เหมือนผู้ดูแลระบบ: หน้าแรกคือ /console (ซึ่งพาต่อไปที่ ตั้งค่าเอกสาร > เอกสารข้อตกลง) ไม่ใช่ตารางคำขอ
  // ต้องเช็กก่อน isBdiStaff เพราะบทบาทนี้ถูกนับเป็นเจ้าหน้าที่ BDI ด้วย
  if (isDocumentAdmin(user.roles)) return <RedirectTo href="/console" />;
  if (isBdiStaff(user.roles)) return <BdiHome />;
  // ผู้มีอำนาจกระทำการแทนที่ถูกเชิญเข้ามาทีหลังยังไม่ถูกผูก organizationId
  // แต่เห็นคำขอของหน่วยงานตัวเองผ่าน signatoryEmail จึงต้องได้หน้าแรกแบบเดียวกัน
  // ไม่ใช่หน้าชวนสร้างหน่วยงาน
  const isApprover = user.roles.includes("ORGANIZATION_APPROVER");
  if (!user.organizationId && !isApprover) {
    /* "ยังไม่เคยมีหน่วยงาน" กับ "เคยมีแล้วถูกถอดออก" มาถึงตรงนี้เหมือนกันทุกประการ
       — organizationId เป็น null ทั้งคู่ — แต่ต้องบอกคนละเรื่องกัน */
    return user.removedFromOrganization ? (
      <RemovedFromOrganizationNotice removal={user.removedFromOrganization} />
    ) : (
      <NoOrganizationNotice />
    );
  }

  return <OrganizationHome isApprover={isApprover} onRegister={start} registering={starting} />;
}

// ---------------------------------------------------------------- หน้าแรกของผู้ใช้หน่วยงาน

/**
 * สเปก (Notion — User Home page): หน้าแรกของทั้ง Organization Officer และ Organization Approver
 * แบ่งเป็นสอง section — รายการที่รออนุมัติอยู่บนสุดเสมอ ตามด้วยชุดข้อมูลที่เหลือของหน่วยงาน
 * ทุกแถวบอกวันเวลาที่นำเข้ามา วันเวลาที่อัปเดตล่าสุด สถานะ ชื่อชุดข้อมูล และปุ่ม view / download
 */
function OrganizationHome({
  isApprover,
  onRegister,
  registering,
}: {
  isApprover: boolean;
  onRegister: () => void;
  registering: boolean;
}) {
  const { user } = useSession();
  const { show } = useToast();

  /**
   * หน้านี้เคยดึงรายการทั้งสองเส้นทางมาแบบไม่จำกัดแล้วแบ่ง section เองในเบราว์เซอร์
   * ทำแบบนั้นไม่ได้อีกแล้วเมื่อ API แบ่งหน้า — และไม่ควรทำตั้งแต่แรก เพราะตัวเลขบนการ์ด
   * ที่นับจากแถวที่โหลดมาได้พูดความจริงแค่ตอนที่ยังไม่ถึงเพดาน
   *
   * ตอนนี้ทุกตัวเลขมาจาก `/summary` และแต่ละ section ขอมาแค่ห้าแถวแรกของตัวเอง
   * คำขอมากขึ้นจึงไม่ทำให้หน้าแรกช้าลง
   */
  const [summary, setSummary] = useState<ListSummary | null>(null);
  /** `null` = ยังไม่รู้ผล — ต่างจากผลที่ว่างเปล่า ซึ่งแปลว่ารู้แล้วว่าไม่มีคำขอเลย */
  const [pending, setPending] = useState<Page<DatasetRequestListItem> | null>(null);
  const [others, setOthers] = useState<Page<DatasetRequestListItem> | null>(null);
  const [awaitingMe, setAwaitingMe] = useState<Page<DatasetRequestListItem> | null>(null);
  const [orgRequests, setOrgRequests] = useState<OrganizationListItem[] | null>(null);
  /**
   * คำขอลงทะเบียนหน่วยงานที่ถูกส่งกลับมาให้แก้ไข — `undefined` ระหว่างที่ยังตอบไม่ได้
   * และ `null` เมื่อรู้แล้วว่าไม่มีใบไหนถูกส่งกลับ
   *
   * ใบที่ถูกส่งกลับไม่อยู่ในชุด "ยังเดินอยู่" (`SUBMITTED,UNDER_REVIEW`) ที่คิวรีข้างล่างถาม
   * เพราะมันหยุดรออยู่ที่หน่วยงาน ไม่ได้เดินอยู่ — หน้าแรกจึงไม่เคยเห็นมันเลย แล้วตกไปพูด
   * ประโยค "หน่วยงานยังไม่ได้ลงทะเบียนใช้งานระบบ" กับคนที่ยื่นไปแล้วและถูก BDI ส่งกลับมาแก้
   * เขาต้องเดินไปที่เมนู "คำขอลงทะเบียนหน่วยงาน" เองถึงจะรู้ว่ามีงานค้างอยู่ที่โต๊ะตัวเอง
   */
  const [returnedRegistration, setReturnedRegistration] = useState<Organization | null | undefined>(
    undefined,
  );

  useEffect(() => {
    const load = <T,>(path: string, key: string): Promise<Page<T>> =>
      api.get<Record<string, unknown>>(path).then((d) => ({
        rows: (d[key] as T[]) ?? [],
        page: (d.page as PageInfo) ?? EMPTY_PAGE,
      }));

    api
      .get<ListSummary>("/api/dataset-requests/summary")
      .then(setSummary)
      .catch(() => show({ tone: "error", title: "โหลดรายการชุดข้อมูลไม่สำเร็จ" }));

    load<DatasetRequestListItem>(
      `/api/dataset-requests?status=${MOVING}&pageSize=5`,
      "requests",
    )
      .then(setPending)
      .catch(() => setPending({ rows: [], page: EMPTY_PAGE }));

    load<DatasetRequestListItem>(
      `/api/dataset-requests?stage=${SETTLED.join(",")}&pageSize=5`,
      "requests",
    )
      .then(setOthers)
      .catch(() => setOthers({ rows: [], page: EMPTY_PAGE }));

    /**
     * คำขอลงทะเบียนหน่วยงาน — คนละเส้นทางกับชุดข้อมูล และหน้าแรกเคยไม่พูดถึงเลย
     *
     * ผู้มีอำนาจกระทำการแทนถูกเชิญเข้ามาเพื่อลงนามในคำขอใบหนึ่งโดยเฉพาะ แต่เข้ามาแล้ว
     * เจอหน้าแรกที่พูดเรื่องชุดข้อมูลล้วน ๆ ไม่มีทางไปต่อ ต้องเดาว่าต้องกดเมนู
     * "หน่วยงานของฉัน" เอง
     *
     * หนึ่งหน่วยงานมีคำขอที่ยังไม่จบได้ใบเดียว ห้าแถวจึงเหลือเฟือสำหรับสองคำถามที่
     * หน้านี้ถาม: ยื่นไปแล้วหรือยัง และมีใบไหนหยุดรอลายเซ็นของคนนี้อยู่ไหม
     */
    load<OrganizationListItem>(
      "/api/organizations?status=SUBMITTED,UNDER_REVIEW&pageSize=5",
      "organizations",
    )
      .then((d) => setOrgRequests(d.rows))
      .catch(() => setOrgRequests([]));

    /**
     * ใบที่ถูกส่งกลับมาให้แก้ไข — คิวรีแยกจากใบที่ยังเดินอยู่ ด้วยเหตุผลในคำอธิบายของ
     * `returnedRegistration` ข้างบน หน่วยงานหนึ่งมีคำขอที่ยังไม่จบได้ใบเดียว จึงขอมาแถวเดียว
     *
     * แล้วโหลดใบเต็มต่ออีกครั้งหนึ่ง เพราะสิ่งที่ผู้อ่านกลับมาหน้าแรกเพื่อถามคือ "ต้องแก้อะไร"
     * และข้อความของผู้ตรวจ (`revisionNote`) กับคนที่ส่งกลับอยู่ใน `GET /:id` เท่านั้น
     * ไม่ได้ติดมากับรายการ — คำขอที่ไม่ได้ถูกส่งกลับไม่จ่ายค่าคิวรีใบที่สองนี้เลย
     */
    load<OrganizationListItem>("/api/organizations?status=RETURNED&pageSize=1", "organizations")
      .then((d) => {
        const row = d.rows[0];
        if (!row) {
          setReturnedRegistration(null);
          return;
        }
        return api
          .get<{ organization: Organization }>(`/api/organizations/${row.id}`)
          .then((o) => setReturnedRegistration(o.organization));
      })
      .catch(() => setReturnedRegistration(null));

    // ยิงเฉพาะคนที่การ์ดนี้พูดด้วย — ผู้ประสานงานของหน่วยงานไม่มีการ์ดนี้
    if (isApprover) {
      load<DatasetRequestListItem>(
        "/api/dataset-requests?stage=ORGANIZATION_APPROVAL&pageSize=5",
        "requests",
      )
        .then(setAwaitingMe)
        .catch(() => setAwaitingMe({ rows: [], page: EMPTY_PAGE }));
    }
  }, [show, isApprover]);

  /** คำขอลงทะเบียนหน่วยงานที่หยุดรอการลงนามของผู้ใช้คนนี้ */
  const awaitingSignature = isApprover
    ? orgRequests?.find((r) => r.currentTaskType === "ORGANIZATION_APPROVAL")
    : undefined;

  /**
   * ยื่นคำขอไปแล้ว = ไม่ต้องมีปุ่ม "กรอกแบบฟอร์มลงทะเบียนหน่วยงาน" อีก
   *
   * หน่วยงานหนึ่งมีคำขอที่ยังไม่จบได้ใบเดียว (`POST /api/organizations` ตอบ 409 `exists`
   * แล้วพากลับเข้าใบเดิม) แต่หน้าแรกยังโชว์ปุ่มค้างไว้ตลอดเวลาที่หน่วยงานยังไม่ ACTIVE
   * ซึ่งอ่านได้ว่ายื่นได้อีกใบ — ผู้ใช้ที่ยื่นไปแล้วและยังไม่มีใครตอบกลับจะกดปุ่มนี้ซ้ำ
   * โดยเข้าใจว่าครั้งก่อนไม่สำเร็จ
   *
   * ฉบับร่างและใบที่ถูกส่งกลับมาแก้ยังเห็นปุ่มอยู่ เพราะทั้งสองกรณีปุ่มพา "เข้าไปกรอกต่อ"
   * ไม่ใช่ "ยื่นใบใหม่" ส่วนใบที่ถูกปฏิเสธหรือยกเลิกก็ยังเห็น เพราะ API ยอมให้เริ่มใหม่จริง
   *
   * คิวรีข้างบนกรองเหลือเฉพาะใบที่ยังเดินอยู่แล้ว จึงเป็นคำถามว่ามีแถวไหม ไม่ต้องอ่านสถานะซ้ำ
   */
  const registrationInReview = orgRequests === null ? undefined : orgRequests.length > 0;

  /**
   * ใบที่กำลังเดินอยู่ — หน่วยงานหนึ่งมีได้ใบเดียว (ดูย่อหน้าบน) จึงหยิบแถวแรกได้เลย
   * กล่องบนหัวหน้าใช้ใบนี้บอกว่าคำขอไปค้างอยู่ที่ด่านไหน แทนที่จะบอกแค่ว่าหน่วยงาน
   * ยังไม่เปิดใช้งาน ซึ่งเป็นสิ่งที่ผู้ใช้รู้อยู่แล้วตั้งแต่ก่อนกดส่ง
   *
   * `undefined` ระหว่างที่ยังโหลดรายการไม่เสร็จ ด้วยเหตุผลเดียวกับปุ่มข้างล่าง — ไม่งั้น
   * คนที่ยื่นไปแล้วจะเห็นประโยค "ยังไม่ได้ลงทะเบียน" แวบหนึ่งก่อนที่มันจะเปลี่ยนเป็นด่านจริง
   */
  const pendingRegistration = orgRequests === null ? undefined : (orgRequests[0] ?? null);

  const name = user?.firstName?.trim() || user?.email || "";
  const organization = user?.organization ?? null;

  /**
   * ระหว่างที่หน่วยงานยังลงทะเบียนไม่เสร็จ ครึ่งล่างของหน้าเป็นช่องว่างทั้งหมด —
   * ตัวเลขศูนย์สี่ช่องกับสองรายการที่ไม่มีแถวเลย รวมหกกล่องที่ไม่ได้บอกอะไร
   * และดันสิ่งเดียวที่กดได้จริงให้จมอยู่กลางหน้า ยังลงทะเบียนชุดข้อมูลไม่ได้อยู่แล้ว
   * จนกว่าหน่วยงานจะเปิดใช้งาน จึงไม่แสดงครึ่งล่างเลย — การ์ดสีเหลืองด้านบนบอก
   * เรื่องเดียวกันอยู่แล้วพร้อมปุ่มลงทะเบียนหน่วยงาน ประโยคซ้ำใต้การ์ดจึงไม่ต้องมี
   */
  const organizationActive = organization?.status === "ACTIVE";
  /**
   * หน่วยงานถูกระงับหรือยุติ — คำขอทุกใบหยุดที่ขั้นเดิม การ์ดที่ชวนให้ลงนาม พิจารณา หรือเริ่มคำขอใหม่จึงไม่ขึ้น
   * (backend ปฏิเสธอยู่แล้ว) banner บนหัวหน้าบอกเหตุผลแทน รายการคำขอยังแสดงให้ดูได้ตามเดิม
   */
  const frozen = isOrganizationFrozen(organization?.status);
  /**
   * ต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ — ครึ่งชุดข้อมูลทำแบบเดียวกับตอนระงับ: ไม่ชวนให้พิจารณาหรือเริ่มคำขอใหม่
   * เพราะ backend ตอบ 409 `legal_docs_update_required` ทั้งการอนุมัติของผู้มีอำนาจและการสร้างฉบับร่าง
   * กล่องแจ้งบนหัวหน้า (`LegalLockNotice`) บอกว่าต้องทำอะไรก่อน (card "แก้คำเตือนเรื่องมีเอกสารกฎหมายเวอร์ชั่นใหม่")
   */
  const datasetsOnHold = frozen || isLegalLocked(organization);
  const datasetHalfIsEmpty = !organizationActive && summary !== null && summary.total === 0;

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <HomeHeader
        name={name}
        organization={organization}
        /* ผู้ลงนามไม่ใช่คนกรอกฟอร์มลงทะเบียน จึงไม่ต้องเห็นปุ่มนี้ และคนที่ยื่นไปแล้ว
           ก็ไม่ต้องเห็น — `undefined` ระหว่างที่ยังโหลดรายการคำขอไม่เสร็จด้วย ไม่งั้น
           ปุ่มจะโผล่มาแวบหนึ่งแล้วหายไปเมื่อรู้ว่ามีคำขอค้างอยู่ */
        onRegister={isApprover || registrationInReview !== false ? undefined : onRegister}
        registering={registering}
        registration={pendingRegistration}
        returnedRegistration={returnedRegistration}
        /* การ์ดลงนามด้านล่างบอกเรื่องเดียวกันแต่ตรงกว่าและมีปุ่มให้กด กล่องเตือนบนหัว
           จึงกลายเป็นการพูดซ้ำครั้งที่สาม ต่อจาก badge */
        hideInactiveNotice={Boolean(awaitingSignature)}
      />

      {/* ยกขึ้นก่อนทุกอย่าง รวมถึงก่อน spinner ของรายการชุดข้อมูล — งานที่ค้างรอคนนี้อยู่
          ต้องเห็นทันทีที่เปิดหน้า ไม่ใช่หลังจากรอรายการอื่นโหลดเสร็จ */}
      {awaitingSignature && !frozen ? (
        <Card className="mb-8 border-l-[3px] border-l-coral-500">
          <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
            {/* ไม่ต้องเอ่ยชื่อหน่วยงานซ้ำ — เป็นหัวเรื่องของหน้านี้อยู่แล้ว */}
            <div className="min-w-0">
              {/**
               * หัวการ์ดบอก "ตอนนี้คำขออยู่ตรงไหน" ส่วนบรรทัดล่างบอก "แล้วคนอ่านต้องทำอะไร"
               *
               * เดิมทั้งสองบรรทัดพูดประโยคเดียวกันคือให้ไปลงนาม และบรรทัดล่างขึ้นต้นด้วย
               * "คำขอของท่านได้รับการตรวจสอบแล้ว" ซึ่ง "ท่าน" ในที่นี้คือผู้มีอำนาจกระทำการแทน
               * ที่มักเพิ่งเข้าระบบครั้งแรกเพราะถูกเชิญมาลงนามใบนี้โดยเฉพาะ — เขาไม่ได้เป็นคน
               * ยื่นคำขอ ประโยคจึงอ่านเหมือนระบบจำคนผิด
               */}
              <p className="font-medium text-navy-800">รอการพิจารณาอนุมัติโดยผู้มีอำนาจของหน่วยงาน</p>
              <p className="mt-0.5 text-sm leading-relaxed text-ink-muted">
                โปรดพิจารณาลงนามข้อตกลงหลักและเอกสารภาคผนวก
              </p>
              {/* บอกด้วยว่านี่คือขั้นที่เท่าไรและหลังจากนี้เหลืออะไร — ผู้ลงนามส่วนใหญ่
                  เห็นคำขอครั้งเดียวตรงนี้ และไม่รู้ว่ากดแล้วเรื่องจะไปต่อที่ใคร */}
              {awaitingSignature.progress ? (
                <div className="mt-2">
                  <ApprovalStepsCompact progress={awaitingSignature.progress} />
                </div>
              ) : null}
            </div>
            <Link href={`/organizations/${awaitingSignature.id}`} className="shrink-0">
              <Button>อ่านเอกสารและลงนาม</Button>
            </Link>
          </div>
        </Card>
      ) : null}

      {summary === null || pending === null || others === null ? (
        <Spinner className="min-h-[40vh]" />
      ) : datasetHalfIsEmpty ? null : (
        <>
          <StatTiles summary={summary} onHold={datasetsOnHold} />

          {/* ผู้มีอำนาจกระทำการแทนคือคนเดียวที่กดต่อได้เมื่อคำขอค้างที่ด่านนี้
              จึงยกขึ้นมาเป็นการ์ดแยก ไม่ให้จมอยู่ในรายการรวม */}
          {isApprover && !datasetsOnHold && awaitingMe && awaitingMe.rows.length > 0 ? (
            <Card className="mb-8 border-l-[3px] border-l-coral-500">
              <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="font-medium text-navy-800">
                    รอคุณพิจารณาและลงนาม {awaitingMe.page.total} รายการ
                  </p>
                  <p className="mt-0.5 text-sm text-ink-muted">
                    คำขอเหล่านี้ผ่านการตรวจสอบเบื้องต้นจาก BDI แล้ว และหยุดรอความเห็นชอบของคุณ
                  </p>
                  {/* ใบเดียวเท่านั้นที่บอกความคืบหน้าตรงนี้ได้ตรง ๆ หลายใบอาจอยู่คนละขั้น
                      และรายการด้านล่างบอกทีละแถวอยู่แล้ว */}
                  {awaitingMe.page.total === 1 && awaitingMe.rows[0].progress ? (
                    <div className="mt-2">
                      <ApprovalStepsCompact progress={awaitingMe.rows[0].progress} />
                    </div>
                  ) : null}
                </div>
                <Link href={`/datasets/${awaitingMe.rows[0].id}`} className="shrink-0">
                  <Button>เริ่มพิจารณา</Button>
                </Link>
              </div>
            </Card>
          ) : null}

          <div className="flex flex-col gap-8">
            <DatasetSection
              title="รายการข้อมูลที่รออนุมัติ"
              description="คำขอที่นำส่งแล้วและยังอยู่ระหว่างการพิจารณา"
              rows={pending.rows}
              count={pending.page.total}
              tone="attention"
              emptyText="ยังไม่มีคำขอที่รอการอนุมัติ"
              footer={
                pending.page.total > pending.rows.length ? (
                  <Link
                    href={`/datasets?status=${MOVING}`}
                    className="text-sm font-medium text-navy-700 underline-offset-4 hover:underline"
                  >
                    ดูคำขอที่รออนุมัติทั้ง {pending.page.total} รายการ →
                  </Link>
                ) : null
              }
            />

            <DatasetSection
              title="ชุดข้อมูลของหน่วยงาน"
              description="ชุดข้อมูลที่ลงทะเบียนเข้ามาแล้ว ทั้งฉบับร่าง รายการที่ต้องแก้ไข และรายการที่จบกระบวนการ"
              rows={others.rows}
              count={others.page.total}
              emptyText="ยังไม่มีชุดข้อมูลอื่นของหน่วยงาน"
              footer={
                <Link
                  href="/datasets"
                  className="text-sm font-medium text-navy-700 underline-offset-4 hover:underline"
                >
                  ดูชุดข้อมูลทั้งหมดพร้อมตัวกรองและการค้นหา →
                </Link>
              }
            />
          </div>
        </>
      )}
    </div>
  );
}

function HomeHeader({
  name,
  organization,
  onRegister,
  registering,
  registration,
  returnedRegistration,
  hideInactiveNotice = false,
}: {
  name: string;
  organization: { id: string; name: string; status: string; accessStatus?: string } | null;
  onRegister?: () => void;
  registering?: boolean;
  /**
   * คำขอลงทะเบียนหน่วยงานที่นำส่งไปแล้วและยังเดินอยู่ — `null` ถ้าไม่มีใบไหนเดินอยู่
   * และ `undefined` ถ้ายังตอบไม่ได้ ซึ่งกล่องจะยังไม่ขึ้นจนกว่าจะรู้คำตอบ
   */
  registration?: OrganizationListItem | null;
  /**
   * คำขอที่ถูกส่งกลับมาให้แก้ไข พร้อมข้อความของผู้ตรวจ — `null` ถ้าไม่มี และ `undefined`
   * ถ้ายังตอบไม่ได้ กติกา "ยังไม่รู้ก็ยังไม่พูด" เดียวกับ `registration` ข้างบน
   */
  returnedRegistration?: Organization | null;
  /** ซ่อนกล่องบอกสถานะหน่วยงาน เมื่อมีการ์ดอื่นบอกเรื่องเดียวกันไปแล้ว */
  hideInactiveNotice?: boolean;
}) {
  const status = organization?.status as OrganizationStatus | undefined;

  return (
    <header className="relative mb-8 overflow-hidden">
      <DotDecoration className="-right-4 -top-6 h-36 w-36 text-navy-500" />
      <div className="relative">
        <p className="text-[15px] text-ink-muted">สวัสดี {name}</p>
        <h1 className="mt-1 text-[26px] font-semibold text-navy-800">
          {organization?.name ?? "หน้าแรก"}
        </h1>
        {organization ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {status ? <OrganizationStatusBadge status={status} /> : null}
            <Link
              href={`/organizations/${organization.id}`}
              className="text-sm font-medium text-navy-700 underline-offset-4 hover:underline"
            >
              ดูข้อมูลหน่วยงานของฉัน →
            </Link>
          </div>
        ) : (
          <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-ink-muted">
            คุณเข้าใช้งานในฐานะผู้มีอำนาจอนุมัติของหน่วยงาน — ด้านล่างคือคำขอลงทะเบียนชุดข้อมูลของหน่วยงานที่คุณดูแล
          </p>
        )}

        {/**
         * ใบที่ถูกส่งกลับมาแก้มาก่อนกล่องอื่น และแทนที่กล่องเหลืองไปเลย ไม่ได้ขึ้นเพิ่ม
         *
         * กล่องเหลืองพูดกับคนที่ยังไม่ได้ยื่นว่า "หน่วยงานยังไม่ได้ลงทะเบียนใช้งานระบบ"
         * พร้อมปุ่มเปิดฟอร์มใบใหม่ ซึ่งกับคนที่ยื่นไปแล้วและถูกส่งกลับมาแก้ มันทั้งผิด
         * (ยื่นไปแล้ว) และซ่อนสิ่งเดียวที่เขาต้องรู้ คือมีข้อความจากผู้ตรวจรออ่านอยู่
         */}
        {/* ระงับหรือยุติ — แทนทั้งกล่องส่งกลับแก้ไขและกล่องเหลือง: ทั้งสองชวนให้แก้หรือกรอกฟอร์ม ซึ่งทำไม่ได้แล้ว */}
        {status && isOrganizationFrozen(status) ? (
          <OrganizationFrozenNotice status={status} className="mt-5" />
        ) : isLegalLocked(organization) ? (
          <LegalLockNotice className="mt-5" />
        ) : returnedRegistration ? (
          <RegistrationReturnedNotice request={returnedRegistration} />
        ) : status &&
          status !== "ACTIVE" &&
          !hideInactiveNotice &&
          registration !== undefined &&
          returnedRegistration !== undefined ? (
          <div className="mt-5 rounded-xl border-l-[3px] border-warning bg-warning-bg p-5">
            {/**
             * ยื่นคำขอไปแล้วกับยังไม่ได้ยื่น เป็นคนละเรื่องกัน
             *
             * กล่องนี้เคยพูดประโยคเดียวกับทั้งสองกลุ่มว่า "หน่วยงานยังไม่ได้ลงทะเบียนใช้งานระบบ"
             * ซึ่งกับคนที่เพิ่งกดนำส่งคำขอเสร็จ อ่านได้ว่าใบที่ส่งไปหายไปไหนแล้วไม่รู้ —
             * มันไม่ตอบสิ่งเดียวที่เขากลับมาหน้าแรกเพื่อถาม คือคำขอเดินไปถึงไหนแล้ว
             * และตอนนี้กำลังรอใครอยู่ ตรงนี้จึงพูดจากด่านที่คำขอค้างอยู่จริงแทน
             */}
            {registration ? (
              <>
                <p className="text-[13px] font-semibold text-warning">
                  คำขอลงทะเบียนหน่วยงานอยู่ระหว่างดำเนินการ
                </p>
                <p className="mt-1.5 text-[15px] leading-relaxed text-ink">
                  {/* คำบอกด่านมาจาก progress ของคำขอใบนี้ ไม่ได้เขียนชื่อด่านทิ้งไว้ตรงนี้ —
                      เส้นทางเพิ่มหรือสลับด่านเมื่อไร ประโยคนี้ตามไปเอง */}
                  {registration.progress?.currentLabel
                    ? `ขณะนี้${registration.progress.currentLabel}`
                    : "นำส่งคำขอแล้ว อยู่ระหว่างการตรวจสอบ"}{" "}
                  — หน่วยงานจะลงทะเบียนชุดข้อมูลได้เมื่อคำขอผ่านครบทุกขั้นและเปิดใช้งานแล้ว
                </p>
                {registration.progress ? (
                  <ApprovalStepsCompact className="mt-3" progress={registration.progress} />
                ) : null}
              </>
            ) : (
              <>
                <p className="text-[13px] font-semibold text-warning">
                  หน่วยงานยังไม่ได้ลงทะเบียนใช้งานระบบ
                </p>
                <p className="mt-1.5 text-[15px] leading-relaxed text-ink">
                  หน่วยงานต้องผ่านการอนุมัติและเปิดใช้งานก่อน จึงจะลงทะเบียนชุดข้อมูลใหม่ได้
                </p>
                {/* หน่วยงานที่เจ้าหน้าที่สร้างไว้ล่วงหน้าไม่มีคำขอจดทะเบียนมาด้วย ผู้ใช้จึงต้องมี
                    ปุ่มพาเข้าฟอร์ม — ก่อนหน้านี้ปุ่มนี้อยู่เฉพาะกับผู้ใช้ที่ยังไม่มีหน่วยงาน
                    คนที่ถูกผูกหน่วยงานไว้ให้จึงเริ่มเส้นทาง B จากหน้าจอไม่ได้เลย
                    กดซ้ำได้ปลอดภัย: ถ้ามีคำขออยู่แล้วระบบพากลับเข้าใบเดิม ไม่ได้เปิดใบใหม่ */}
                {onRegister ? (
                  <Button size="sm" className="mt-4" loading={registering} onClick={onRegister}>
                    กรอกแบบฟอร์มลงทะเบียนหน่วยงาน
                  </Button>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>
    </header>
  );
}

/**
 * กล่องแดงบนหน้าแรก เมื่อคำขอลงทะเบียนหน่วยงานถูกส่งกลับมาให้แก้ไข
 *
 * พูดเรื่องเดียวกับกล่องบนหน้ารายละเอียดคำขอ (`components/organization/DetailView.tsx`)
 * และตั้งใจให้อ่านเหมือนกันทุกบรรทัด — สิ่งที่ต้องแก้ โดยใคร เมื่อไร แล้วปุ่มเข้าฟอร์ม
 * เพราะจุดที่การ์ดบ่นคือผู้ใช้ต้องเดินไปหน้านั้นเองถึงจะรู้ว่าคำขอถูกส่งกลับมา การย้าย
 * ข้อความมาไว้ตรงนี้จึงต้องได้ของครบ ไม่ใช่ส่งเขาไปอ่านต่อที่เดิม
 */
function RegistrationReturnedNotice({ request }: { request: Organization }) {
  const { user } = useSession();
  // "ขอให้ปรับปรุง" = review_task ที่ปิดด้วย result = RETURNED — สำนวนเดียวกับ DetailView
  const lastRevision = [...request.events].reverse().find((e) => e.result === "RETURNED");
  // ปุ่มพาเข้าฟอร์ม ซึ่งเปิดได้เฉพาะผู้ประสานงานของหน่วยงานเจ้าของคำขอ ไม่ใช่เฉพาะคนที่สร้าง
  // — กติกาเดียวกับ `canEdit()` ของ API และ `isMember` บนหน้ารายละเอียด
  const canEdit =
    !!user?.roles.includes("ORGANIZATION_USER") && user.organizationId === request.organizationId;

  return (
    <div className="mt-5 rounded-xl border-l-[3px] border-danger bg-danger-bg p-5">
      <p className="text-[13px] font-semibold text-danger">คำขอลงทะเบียนหน่วยงานถูกส่งกลับมาให้แก้ไข</p>
      {request.revisionNote ? (
        <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-ink">
          {request.revisionNote}
        </p>
      ) : (
        /* ผู้ตรวจส่งกลับโดยไม่ได้พิมพ์เหตุผลไม่ได้ (`/review` บังคับอย่างน้อยสิบตัวอักษร)
           แต่ใบเก่าก่อนกฎนั้นยังมีอยู่ — กล่องต้องไม่ว่างเปล่า */
        <p className="mt-1.5 text-[15px] leading-relaxed text-ink">
          ผู้ตรวจสอบส่งคำขอกลับมาให้แก้ไข โปรดเปิดคำขอเพื่อดูรายละเอียด
        </p>
      )}
      {lastRevision ? (
        <p className="mt-2 text-[13px] text-ink-muted">
          โดย {lastRevision.actor ? lastRevision.actor.name : "ระบบ"} ·{" "}
          {formatThaiDate(lastRevision.completedAt ?? lastRevision.createdAt)}
        </p>
      ) : null}
      <Link
        href={canEdit ? `/organizations/${request.id}/edit` : `/organizations/${request.id}`}
        className="mt-4 inline-block"
      >
        <Button size="sm">{canEdit ? "แก้ไขข้อมูล" : "ดูคำขอลงทะเบียนหน่วยงาน"}</Button>
      </Link>
    </div>
  );
}

/**
 * แถวสรุปสี่กล่องของหน้าแรกฝั่งหน่วยงาน
 *
 * เดิมสี่กล่องนี้เขียนว่า ทั้งหมด / รออนุมัติ / รอการแก้ไข / อนุมัติแล้ว ซึ่งตอบคำถามของ
 * คนดูแลระบบ ไม่ใช่คำถามของหน่วยงาน: "รออนุมัติ" รวมทุกด่านที่ยังเดินอยู่ไว้ในตัวเลขเดียว
 * ทั้งด่านที่หน่วยงานต้องทำเองและด่านที่ต้องรอ BDI คนอ่านจึงแยกไม่ออกว่ามีอะไรค้างอยู่ที่
 * โต๊ะตัวเอง — การ์ด Task Board 2026-09-13 ("แก้หน้า home page ของ organization officer
 * และ approver") ตัดใหม่เป็น: ทั้งหมด · แบบร่าง+แก้ไข · รอหน่วยงานอนุมัติ · เปิดใช้งานแล้ว
 * โดยกล่องของงานที่ค้างรอฝั่ง BDI ถูกยุบเป็นบรรทัดเล็กใต้ตัวเลขรวม เพราะเป็นสิ่งที่หน่วยงาน
 * ทำอะไรกับมันไม่ได้ รู้ไว้เฉย ๆ ว่ายังไม่หายไปไหน
 *
 * กล่อง "แบบร่าง + แก้ไข" มีลิงก์เปิดฟอร์มใบใหม่อยู่ใต้ตัวเลข เพราะมันเป็นกล่องเดียวในแถวที่
 * ผู้อ่านลงมือทำอะไรกับมันได้ทันที และ "ยังไม่มีใบไหนค้าง" (เลข 0) คือตอนที่คำถามถัดไปของ
 * ผู้ประสานงานของหน่วยงานคือ "แล้วจะเพิ่มชุดข้อมูลยังไง" พอดี — เดิมต้องเดาว่าต้องกดเมนู
 * "คำขอส่งชุดข้อมูล" ก่อนแล้วค่อยหาปุ่มในนั้น
 *
 * **กล่องไหนเด่นมาจาก `mine` ที่ server ส่งมา ไม่ได้อ่าน role เอง** ตามกติกาหัวไฟล์
 * lib/stage.ts — `myNodeKeys()` ยก DRAFT/RETURNED ให้ผู้ดำเนินการของหน่วยงาน และยก
 * ORGANIZATION_APPROVAL ให้ผู้มีอำนาจกระทำการแทน ซึ่งตรงกับที่การ์ดสั่งไว้พอดี ถ้าวันหนึ่ง
 * ด่านย้ายมือ กล่องที่เด่นจะย้ายตาม โดยไม่ต้องแก้ไฟล์นี้
 */
function StatTiles({ summary, onHold = false }: { summary: ListSummary; onHold?: boolean }) {
  const { start: startDataset, starting: startingDataset } = useDatasetRegistration();

  const computed = useMemo(() => {
    const nodeOf = (key: NodeKey) => summary.nodes.find((n) => n.key === key) ?? null;
    /**
     * ด่านของเส้นทาง (ไม่นับปลายทาง) แยกเป็นของหน่วยงานกับของ BDI ด้วย roleCode —
     * สำนวนเดียวกับ JourneyRow ฝั่ง BDI ที่ใช้ `isOrganizationScopedRole` คัดกล่อง
     * ไม่ใช่การไล่ชื่อด่าน เพิ่มด่านใน journey-steps.ts แล้วตัวเลขทั้งสองฝั่งตามไปเอง
     */
    const gates = summary.nodes.filter(
      (n): n is JourneyNode & { roleCode: string } =>
        n.lane === "main" && !n.terminal && n.roleCode !== null,
    );
    const sum = (ns: typeof gates) => ns.reduce((acc, n) => acc + n.count, 0);
    const byOrganization = gates.filter((n) => isOrganizationScopedRole(n.roleCode));
    const waitingOnBdi = sum(gates.filter((n) => !isOrganizationScopedRole(n.roleCode)));

    /* ฉบับร่างกับใบที่ถูกส่งกลับมาแก้เป็นกองเดียวกันสำหรับคนกรอก — ทั้งคู่คือ "ถึงตาคุณแล้ว"
       (เหตุผลเดียวกับที่ myNodeKeys() ยกสองโหนดนี้ให้ ORGANIZATION_REVISION พร้อมกัน) */
    const draft = nodeOf("DRAFT");
    const returned = nodeOf("RETURNED");
    const approval = byOrganization[0] ?? null;

    return [
      {
        key: "TOTAL",
        label: "ทั้งหมด",
        value: summary.total,
        /* บรรทัดเล็กใต้ตัวเลข — เขียนเป็นสตริงเดียว ไม่ให้ JSX แทรกช่องว่างกลางคำไทย */
        note: `อยู่ระหว่างรอ BDI ดำเนินการ ${waitingOnBdi.toLocaleString("th-TH")}`,
        mine: false,
        tone: "text-navy-800",
        canStartDataset: false,
        href: null,
      },
      {
        key: "DRAFTING",
        label: "แบบร่าง + แก้ไข",
        value: (draft?.count ?? 0) + (returned?.count ?? 0),
        note: null,
        mine: Boolean(draft?.mine || returned?.mine),
        tone: "text-navy-800",
        /**
         * ลิงก์เปิดฟอร์มใบใหม่ขึ้นเฉพาะกับเจ้าของกล่องนี้ — `mine` ของโหนดฉบับร่าง
         * เป็นจริงกับผู้ประสานงานของหน่วยงานเท่านั้น (myNodeKeys() ยก DRAFT/RETURNED
         * ให้ ORGANIZATION_REVISION) ซึ่งเป็นตำแหน่งเดียวกับที่ยื่นคำขอชุดข้อมูลได้จริง
         * ผู้มีอำนาจอนุมัติของหน่วยงานจึงไม่เห็นลิงก์ในกล่องของเขา และไม่ควรเห็น —
         * เขาลงนาม ไม่ได้เป็นคนกรอก
         */
        canStartDataset: true,
        /**
         * กดที่กล่องแล้วไปหน้า "คำขอส่งชุดข้อมูล" ที่แท็บ "ที่ต้องดำเนินการ" — แท็บนั้นคือ
         * ฉบับร่างบวกใบที่ถูกส่งกลับมาแก้พอดี ตัวเลขบนกล่องกับจำนวนแถวที่เห็นหลังกดจึงตรงกัน
         * (ไม่ได้ส่ง `stage=` ไปด้วย เพราะตัวกรองขั้นตอนบนหน้านั้นเป็น radio เลือกได้ทีละหนึ่ง
         * ส่งสองโหนดไปจะไม่มีเม็ดไหนติ๊ก ทั้งที่แถวถูกกรองอยู่ — อ่านว่าตัวกรองพัง)
         */
        href: "/datasets?tab=mine",
      },
      {
        key: "ORGANIZATION_APPROVAL",
        label: "รอหน่วยงานอนุมัติ",
        value: approval?.count ?? 0,
        note: null,
        mine: Boolean(approval?.mine),
        tone: "text-navy-800",
        canStartDataset: false,
        href: null,
      },
      {
        /* คำของปลายทางนี้คือ "เปิดใช้งานแล้ว" ไม่ใช่ "อนุมัติแล้ว" แบบ badge ในตาราง —
           ข้อยกเว้นเดียวกับ TERMINAL_LABELS ใน JourneyRow.tsx และด้วยเหตุผลเดียวกัน */
        key: "APPROVED",
        label: "เปิดใช้งานแล้ว",
        value: nodeCount(summary, "APPROVED"),
        note: null,
        mine: false,
        tone: "text-success",
        canStartDataset: false,
        href: null,
      },
    ];
  }, [summary]);
  /**
   * หน่วยงานถูกระงับ ยุติ หรือต้องลงนามเอกสารกฎหมายเวอร์ชันใหม่ — ไม่มีกล่องไหนเป็น "รอคุณดำเนินการ" อีก
   * เพราะไม่มีอะไรให้ทำได้ (backend ตอบ 409) ตัวเลขยังอยู่ให้ดูได้ ส่วนสีส้มกับคำชวนให้ทำถูกถอดออก banner บนหัวหน้าบอกเหตุผลแล้ว
   */
  const tiles = onHold ? computed.map((t) => ({ ...t, mine: false })) : computed;

  const hasOwn = tiles.some((t) => t.mine);

  return (
    <div className="mb-8 grid grid-cols-2 gap-4 lg:grid-cols-4">
      {tiles.map((t) => {
        const dimmed = hasOwn && !t.mine;
        return (
          <div
            key={t.key}
            className={clsx(
              "relative flex flex-col items-start rounded-2xl px-5 py-4 ring-1 transition-shadow",
              // "งานของคุณ" มีทั้งเส้นข้าง คำกำกับ และสี — สีอย่างเดียวสื่อไม่ได้
              t.mine && "border-l-[3px] border-l-coral-500 bg-white shadow-card ring-coral-200",
              dimmed
                ? "bg-navy-50/40 ring-line"
                : !t.mine && "bg-white shadow-card ring-line",
              /* กดได้ต้องดูออกว่ากดได้ — shadow-pop เป็นสำนวน hover ของการ์ดในหน้านี้อยู่แล้ว
                 และไม่ไปทับสี ring ของกล่อง "งานของคุณ" แบบที่ hover:ring-navy-300 จะทำ */
              t.href && "cursor-pointer hover:shadow-pop",
            )}
          >
            {/* ลิงก์คลุมทั้งกล่อง วางเป็นแผ่นใต้เนื้อหา ไม่ได้ห่อเนื้อหาไว้ข้างใน — ปุ่ม
                "ลงทะเบียนชุดข้อมูลเพิ่มเติม" อยู่ในกล่องเดียวกัน และ <button> ซ้อนใน <a>
                เป็น HTML ที่ใช้ไม่ได้ เบราว์เซอร์จะกินคลิกของปุ่มไป เนื้อหาจึงถูกตั้ง
                pointer-events-none ให้คลิกทะลุลงไปโดนลิงก์ ส่วนปุ่มรับคลิกของตัวเองตามปกติ */}
            {t.href ? (
              <Link
                href={t.href}
                aria-label={[
                  t.label,
                  `จำนวน ${t.value.toLocaleString("th-TH")} ชุดข้อมูล`,
                  t.mine ? "รอคุณดำเนินการ" : null,
                  "เปิดรายการคำขอส่งชุดข้อมูล",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                className="absolute inset-0 rounded-2xl"
              />
            ) : null}

            <div className="pointer-events-none relative flex flex-col items-start">
            {t.mine ? (
              <p className="text-[11px] font-medium leading-tight text-coral-600">รอคุณดำเนินการ</p>
            ) : null}
            <p
              className={clsx(
                "text-[13px] leading-snug",
                dimmed ? "text-ink-subtle" : "text-ink-muted",
              )}
            >
              {t.label}
            </p>
            <p
              className={clsx(
                "mt-1 text-[28px] font-semibold leading-tight tabular-nums",
                t.mine ? "text-coral-600" : dimmed ? "text-ink-subtle" : t.tone,
              )}
            >
              {t.value.toLocaleString("th-TH")}
            </p>
            {t.note ? (
              <p
                className={clsx(
                  "mt-1 text-[11px] leading-snug",
                  dimmed ? "text-ink-subtle" : "text-ink-muted",
                )}
              >
                {t.note}
              </p>
            ) : null}
            </div>

            {/* ปุ่ม ไม่ใช่ <a> เพราะปลายทางยังไม่มี id จนกว่าจะสร้างฉบับร่างเสร็จ —
                `POST /api/dataset-requests` เป็นคนบอกว่าจะพาไปหน้าไหน (ดู
                lib/use-dataset-registration.ts) ตัวหนังสือจึงทำให้ดูเป็นลิงก์แทน */}
            {t.canStartDataset && t.mine ? (
              <button
                type="button"
                onClick={startDataset}
                disabled={startingDataset}
                className="relative mt-1.5 text-left text-[11px] font-medium leading-snug text-coral-600 underline-offset-4 hover:underline disabled:opacity-60"
              >
                {startingDataset ? "กำลังเปิดฟอร์ม…" : "หรือลงทะเบียนชุดข้อมูลเพิ่มเติม →"}
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * ผู้ใช้ที่ถูกถอดออกจากหน่วยงานเพราะมีคนมารับหน้าที่แทน
 *
 * หน้านี้เคยพูดกับทุกคนที่ `organizationId` เป็น null ด้วยประโยคเดียวกันว่า
 * "ยังไม่มีหน่วยงานในระบบ" ซึ่งกับคนที่เพิ่งถูกถอดออกนั้นผิด: หน่วยงานของเขามีอยู่
 * (บางรายอนุมัติไปแล้วด้วย) หน้านี้จึงบอกแค่ว่าเขาถูกถอดออกจากหน้าที่ไหน ของหน่วยงานไหน
 *
 * **ไม่มีปุ่มสร้างหน่วยงานใหม่** (ตัดสินใจ 2026-09-30) — คนที่ถูกถอดออกต้องรอให้ผู้ดูแลระบบ
 * มอบหน่วยงานให้ก่อน `POST /api/organizations` ปฏิเสธเขาด้วย 403 `no_organization`
 * เคยมีปุ่มพร้อมคำอธิบายว่ามันสร้างหน่วยงานคนละแห่ง และเคยบอกชื่อคนที่มาแทนกับบอกว่าข้อมูล
 * เดิมยังอยู่ครบ — BDI ให้ตัดทั้งหมดออก เหลือแค่ข้อเท็จจริงว่าถูกถอดออก
 */
function RemovedFromOrganizationNotice({
  removal,
}: {
  removal: NonNullable<SessionUser["removedFromOrganization"]>;
}) {
  const organizationName = removal.organizationName ?? "หน่วยงานเดิมของคุณ";
  /**
   * ประกอบประโยคเองทั้งชิ้น ไม่ปล่อยให้ JSX ขึ้นบรรทัดใหม่คั่นกลาง — ภาษาไทยไม่เว้นวรรค
   * ระหว่างคำ ช่องว่างที่ JSX แถมมาตอนจัดบรรทัดจึงไปโผล่กลางคำบนหน้าจอ
   */
  const removedAtText = removal.removedAt ? ` เมื่อ ${formatThaiDate(removal.removedAt)}` : "";

  return (
    <div className="relative mx-auto flex min-h-[calc(100vh-8.5rem)] max-w-2xl items-center justify-center px-4 py-16">
      <DotDecoration className="right-0 top-4 h-52 w-52 text-navy-500" />
      <DotDecoration className="bottom-4 left-0 h-40 w-40 text-coral-500" />

      <div className="relative w-full text-center">
        <div className="mx-auto grid h-24 w-24 place-items-center rounded-full bg-warning-bg">
          <svg
            viewBox="0 0 48 48"
            className="h-11 w-11 text-warning"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            aria-hidden="true"
          >
            <path d="M24 3 3 43h42L24 3Z" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M24 17v11" strokeLinecap="round" />
            <circle cx="24" cy="35" r="1.8" fill="currentColor" stroke="none" />
          </svg>
        </div>

        <h1 className="mt-7 text-[28px] font-semibold text-navy-800 sm:text-[30px]">
          บัญชีของคุณถูกถอดออกจากหน่วยงานแล้ว
        </h1>

        <div className="mt-6 rounded-xl border-l-[3px] border-warning bg-warning-bg p-5 text-left">
          <p className="text-[15px] leading-relaxed text-ink">
            {`บัญชีของคุณถูกถอดออกจากหน้าที่ \u201C${removal.roleLabel}\u201D ของ `}
            <span className="font-medium">{organizationName}</span>
            {removedAtText}
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * ผู้ใช้ที่ไม่มีหน่วยงานและไม่เคยถูกถอดออก — บอกให้ติดต่อผู้ดูแลระบบ ไม่มีปุ่มสร้างหน่วยงาน
 *
 * เดิมหน้านี้คือ "ยังไม่มีหน่วยงานในระบบ" พร้อมปุ่ม "สร้างหน่วยงาน" ตามสเปกแรกที่ให้ผู้ใช้
 * เปิดหน่วยงานเอง ตั้งแต่ 2026-09-30 หน่วยงานเกิดจากผู้ดูแลระบบเท่านั้น และผู้ประสานงาน
 * ทุกคนถูกเชิญมาพร้อมหน่วยงาน (`POST /api/organizations` ตอบ 403 `no_organization` กับคนที่
 * ไม่มี) ใครมาถึงหน้านี้จึงเป็นบัญชีที่ตั้งค่าไม่ครบ ไม่ใช่คนที่ควรเริ่มลงทะเบียนเอง
 */
function NoOrganizationNotice() {
  return (
    <div className="relative mx-auto flex min-h-[calc(100vh-8.5rem)] max-w-2xl items-center justify-center px-4 py-16">
      <DotDecoration className="right-0 top-4 h-52 w-52 text-navy-500" />
      <DotDecoration className="bottom-4 left-0 h-40 w-40 text-coral-500" />

      <div className="relative text-center">
        <div className="mx-auto grid h-24 w-24 place-items-center rounded-full bg-coral-50">
          <svg
            viewBox="0 0 48 48"
            className="h-11 w-11 text-navy-800"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            aria-hidden="true"
          >
            <path d="M8 42V14l12-6 12 6v28" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M32 42V22h8v20M4 42h40" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M16 20h8M16 27h8M16 34h8" strokeLinecap="round" />
          </svg>
        </div>

        <h1 className="mt-7 text-[28px] font-semibold text-navy-800 sm:text-[30px]">
          บัญชีของคุณยังไม่ได้สังกัดหน่วยงาน
        </h1>
        <p className="mx-auto mt-3 max-w-md text-[15px] leading-relaxed text-ink-muted">
          กรุณาติดต่อผู้ดูแลระบบ BDI เพื่อมอบหมายหน่วยงานให้บัญชีของคุณ
        </p>
      </div>
    </div>
  );
}

/** พาไปหน้าอื่นหลัง render — `router.replace` ใน render เองทำไม่ได้ (React เตือนว่าเปลี่ยน state ของ router ระหว่าง render) */
function RedirectTo({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(href);
  }, [href, router]);
  return <Spinner />;
}
