"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { BDI_WEBSITE_URL, D2Mark, Logo, LogoImage } from "@/components/brand/Logo";
import { NotificationBell } from "@/components/NotificationBell";
import { legalOfficerMenu } from "@/components/console/ConsoleShell";
import { SessionChangedDialog } from "@/components/SessionChangedDialog";
import { announceSignOut, sessionUserName, useSession } from "@/components/SessionProvider";
import { api } from "@/lib/api";
import {
  ROLE_LABELS,
  isBdiStaff,
  isDocumentAdmin,
  isOrganizationFrozen,
  isSpecialistOnly,
  isSystemAdmin,
  type Role,
} from "@/lib/status";

/** หน้าที่ไม่ต้องมี header/footer — เต็มจอเพื่อให้โฟกัสกับงานตรงหน้า */
const BARE_ROUTES = ["/login", "/register"];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user, loading } = useSession();

  if (BARE_ROUTES.some((r) => pathname.startsWith(r))) {
    return <>{children}</>;
  }
  // หน้าแรกของผู้ที่ยังไม่ล็อกอินคือหน้าแนะนำระบบ ซึ่งมี sidebar และ footer ของตัวเอง
  // ครอบด้วย header/footer ของแอปอีกชั้นจะได้เมนูสองชุดซ้อนกัน
  if (pathname === "/" && !loading && !user) {
    return <>{children}</>;
  }
  return (
    <div className="flex min-h-screen flex-col">
      <Header />
      <main className="flex-1">{children}</main>
      <Footer />
      {/* ตัวตนของเบราว์เซอร์เปลี่ยนไประหว่างที่แท็บนี้เปิดค้าง — ต้องขวางไว้ ไม่ใช่แค่บอก */}
      <SessionChangedDialog />
    </div>
  );
}

/**
 * ชื่อเมนูสองช่องที่ทุก role ใช้ร่วมกัน
 *
 * เดิมเขียนว่า "หน่วยงาน" กับ "ชุดข้อมูล" ซึ่งอ่านเหมือนทะเบียนของสิ่งนั้น ทั้งที่ปลายทาง
 * เป็น**คิวของคำขอ** BDI ขอให้เรียกตามสิ่งที่อยู่ในนั้นจริง ๆ เมื่อ 2026-09-04 และให้ใช้
 * คำเดียวกันทุก role รวมถึงช่องที่เคยชื่อ "หน่วยงานของฉัน" ของผู้ใช้ฝั่งหน่วยงาน
 */
const ORGANIZATION_LABEL = "คำขอลงทะเบียนหน่วยงาน";
const REPRESENTATIVE_LABEL = "ผู้แทนหน่วยงาน";
const DATASET_LABEL = "คำขอส่งชุดข้อมูล";

/** หัวข้อบนแถบเมนู — กดแล้วกางเมนูย่อยที่ใช้ชื่อตามคิวของคำขอข้างบน */
const ORGANIZATION_GROUP = "หน่วยงาน";
const DATASET_GROUP = "ชุดข้อมูล";

/** เมนูหนึ่งช่อง — `disabledReason` ไม่ null = เห็นได้แต่กดไม่ได้ พร้อมเหตุผล */
interface NavItem {
  href: string;
  label: string;
  disabledReason?: string;
}

/** หัวข้อที่กางเป็นเมนูย่อย — ไม่มีหน้าของตัวเอง */
interface NavGroup {
  label: string;
  children: NavItem[];
}

type NavEntry = NavItem | NavGroup;

const isGroup = (entry: NavEntry): entry is NavGroup => "children" in entry;

/**
 * ข้อมูลโครงการ — หน้าแนะนำ D2 ชุดเดียวกับที่คนนอกเห็นก่อนล็อกอิน
 *
 * BDI ขอเมื่อ 2026-09-19 ให้ **ทุกบทบาท** มีช่องนี้ เพราะเดิมรายละเอียดโครงการอ่านได้ที่
 * หน้าแรกก่อนล็อกอินที่เดียว คนที่อยากอ่านจึงต้องออกจากระบบก่อน ซึ่งไม่มีเหตุผลจะเป็นแบบนั้น
 */
const PROJECT_INFO_ITEM: NavItem = { href: "/about", label: "ข้อมูลโครงการ" };

/**
 * สถานะเอกสารทางกฎหมายของหน่วยงาน (card "[Enhance] Legal Document Management")
 *
 * เดิมเป็นช่องของตัวเองต่อจากชุดข้อมูล BDI ขอเมื่อ 2026-11-26 (card feedback_261126_02) ให้ย้ายมาเป็นเมนูย่อยตัวสุดท้าย
 * ของ "หน่วยงาน" เพราะเป็นเอกสารของหน่วยงาน แถบหัวจึงเหลือแค่ หน่วยงาน กับ ชุดข้อมูล
 */
const LEGAL_ITEM: NavItem = { href: "/legal-documents", label: "เอกสารทางกฎหมาย" };

/** ช่องของทุกบทบาท ต่อท้ายช่องที่แต่ละบทบาทเห็นไม่เหมือนกัน */
function navItems(
  roles: string[],
  organizationId: string | null,
  organizationStatus: string | null,
): NavEntry[] {
  return [...roleNavItems(roles, organizationId, organizationStatus), PROJECT_INFO_ITEM];
}

function roleNavItems(
  roles: string[],
  organizationId: string | null,
  organizationStatus: string | null,
): NavEntry[] {
  const hasOrganization = Boolean(organizationId);
  /**
   * ผู้ดูแลระบบและผู้เชี่ยวชาญด้านกฎหมายของ BDI มีงานอยู่ที่ /console ที่เดียว — เมนูของหน้านั้นอยู่ในหน้าเอง (ConsoleShell) แถบหัวจึงมีช่องเดียว
   * ต้องเช็กก่อน `hasOrganization` ข้างล่าง เพราะบทบาทของเขาผูกกับแถวหน่วยงาน BDI และจะได้เมนูของผู้ใช้หน่วยงานไป
   */
  // ผู้เชี่ยวชาญด้านกฎหมายของ BDI ไม่มีเมนูด้านซ้ายใน /console — ทุกหน้าของเขาอยู่ใต้ "เอกสารทางกฎหมาย" บนแถบนี้แทน
  // (card "[Enhance] Legal Document Management") ชุดเดียวกับหมวด "ตั้งค่าเอกสาร" ของ ConsoleShell จึงไม่มีสำเนารายการ
  if (isDocumentAdmin(roles) && !isSystemAdmin(roles)) {
    return [{ label: "เอกสารทางกฎหมาย", children: legalOfficerMenu() }];
  }
  if (isDocumentAdmin(roles)) {
    return [{ href: "/console", label: "ระบบจัดการ" }];
  }
  if (isBdiStaff(roles)) {
    // ผู้เชี่ยวชาญมีบทบาทเฉพาะเส้นทางชุดข้อมูล จึงไม่ต้องเห็นเมนูหน่วยงาน
    // ชื่อเมนูเดียวกับของคนอื่น — หน้าที่ปลายทางกรองให้เองว่าเห็นอะไรได้บ้าง
    //
    // "หน้าแรก" เป็นของใหม่: ก่อนหน้านี้ฝั่ง BDI ถูกเด้งออกจาก `/` ทุกครั้ง เมนูจึงไม่มี
    // ช่องนี้ และโลโก้บน header ที่ลิงก์ไป `/` ก็วนกลับมาที่ตารางเดิมเสมอ
    if (isSpecialistOnly(roles)) {
      return [
        { href: "/", label: "หน้าแรก" },
        { label: DATASET_GROUP, children: [{ href: "/admin/datasets", label: DATASET_LABEL }] },
      ];
    }

    // เดิมมีเมนูที่สามสำหรับผู้อนุมัติ BDI ที่ลิงก์ไป `?status=SUBMITTED,UNDER_REVIEW`
    // เพราะหน้ารายการกรองตามด่านไม่ได้ ตอนนี้กรองได้แล้ว และทั้งสองหน้าเปิดมาที่แท็บ
    // "ที่ต้องดำเนินการ" ของตำแหน่งผู้ใช้เองอยู่แล้ว เมนูนั้นจึงพาไปที่เดิมกับเมนูแรก
    return [
      { href: "/", label: "หน้าแรก" },
      {
        label: ORGANIZATION_GROUP,
        children: [
          { href: "/admin/organizations", label: ORGANIZATION_LABEL },
          { href: "/representatives", label: REPRESENTATIVE_LABEL },
          LEGAL_ITEM,
        ],
      },
      { label: DATASET_GROUP, children: [{ href: "/admin/datasets", label: DATASET_LABEL }] },
      // ผู้ประสานงานและผู้มีอำนาจอนุมัติของ BDI (feedback "features 1 full" แถว 15) — ไม่ใช่ "ภาพรวม" เพราะจะอ่านซ้ำกับ
      // "หน้าแรก" ที่อยู่ติดกัน ผู้ดูแลระบบเห็นตัวเลขชุดเดียวกันบนหน้า ภาพรวม ของ /console แทน
      { href: "/admin/statistics", label: "สถิติ" },
    ];
  }
  // ผู้มีอำนาจกระทำการแทนที่ถูกเชิญเข้ามาทีหลังยังไม่ถูกผูก organizationId
  // แต่ต้องเข้าหน้าแรกและหน้าชุดข้อมูลได้ เพราะเป็นผู้พิจารณาด่านที่ 2 ของเส้นทาง C
  if (roles.includes("ORGANIZATION_APPROVER") && !hasOrganization) {
    return [
      { href: "/", label: "หน้าแรก" },
      { label: DATASET_GROUP, children: [{ href: "/datasets", label: DATASET_LABEL }] },
    ];
  }

  /**
   * ชุดข้อมูลนำส่งได้ต่อเมื่อหน่วยงานเปิดใช้งานแล้ว
   *
   * `organizationId` มีค่าตั้งแต่เปิดคำขอลงทะเบียนใบแรก (หน่วยงานถูกสร้างเป็น
   * PENDING_REGISTRATION รอผลอนุมัติ) เมนูจึงโผล่มาให้กดตั้งแต่ยังลงทะเบียนไม่เสร็จ
   * แล้วพาไปหน้าที่ทำอะไรไม่ได้ — ทางที่ตรงกว่าคือให้เห็นว่ามีเมนูนี้อยู่ แต่ยังกดไม่ได้
   * และบอกว่าทำไม
   */
  const frozen = isOrganizationFrozen(organizationStatus);
  /**
   * ระงับหรือยุติไม่ล็อกเมนู — หน่วยงานที่เคยเปิดใช้งานมีคำขอชุดข้อมูลอยู่ และสมาชิกยังต้องเข้าไปดูได้
   * (การ์ด "ระงับหน่วยงาน": เข้าระบบได้แบบดูอย่างเดียว) หน้า /datasets บอกเหตุผลด้วย banner และปุ่มสร้างกดไม่ได้เอง
   */
  const datasetsLocked = organizationStatus !== "ACTIVE" && !frozen;

  // สเปก: ผู้ใช้ที่ยังไม่มีหน่วยงานเห็นได้แค่ปุ่มสร้างหน่วยงานกลางจอ ไม่มีช่องของเส้นทางไหนเลย
  // (ยังเหลือ "ข้อมูลโครงการ" ที่ navItems ต่อท้ายให้ทุกคน ซึ่งไม่ใช่เส้นทางของงาน)
  return hasOrganization
    ? [
        { href: "/", label: "หน้าแรก" },
        {
          label: ORGANIZATION_GROUP,
          children: [
            { href: `/organizations/${organizationId}`, label: ORGANIZATION_LABEL },
            // คำขอเปลี่ยนแปลงผู้แทนและเอกสารที่ลงนามแล้วมีได้เฉพาะหน่วยงานที่ลงทะเบียนเสร็จแล้ว — ระงับแล้วยังดูได้เหมือนเมนูอื่น
            ...(organizationStatus === "ACTIVE" || frozen
              ? [{ href: "/representatives", label: REPRESENTATIVE_LABEL }, LEGAL_ITEM]
              : []),
          ],
        },
        {
          label: DATASET_GROUP,
          children: [
            {
              href: "/datasets",
              label: DATASET_LABEL,
              ...(datasetsLocked
                ? { disabledReason: "ใช้งานได้เมื่อหน่วยงานของคุณได้รับอนุมัติแล้ว" }
                : {}),
            },
          ],
        },
      ]
    : [];
}

/** เมนูนี้คือหน้าที่เปิดอยู่ไหม — "ระบบจัดการ" ครอบทุกหน้าใต้ /console ไม่ใช่แค่หน้าภาพรวม */
function isActive(pathname: string, href: string): boolean {
  const path = href.split("?")[0];
  // หน้าใต้ /console ทั้งหมดนับเป็นที่เดียวกัน — รวมเมนู "ตั้งค่าเอกสาร" ของผู้เชี่ยวชาญด้านกฎหมายที่ลิงก์ลงไปลึกกว่า /console
  return (
    pathname === path ||
    (path === "/console" && pathname.startsWith("/console/")) ||
    (path === "/representatives" && pathname.startsWith("/representatives/")) ||
    (path === "/legal-documents" && pathname.startsWith("/legal-documents/")) ||
    (path.startsWith("/console/") && pathname.startsWith(`${path}/`))
  );
}

/**
 * แถบหัวหลังล็อกอิน — สองหน้าตาตามความกว้าง
 *
 * ตั้งแต่ `md` (768px) ขึ้นไป เมนูเรียงเป็นเม็ดยาในแถบ ต่ำกว่านั้นยุบเป็นปุ่ม hamburger
 * ที่กางรายการลงมาใต้แถบ เดิมแถบเมนูเป็น `hidden md:flex` เฉย ๆ — ต่ำกว่า 768px เมนูจึง
 * **หายไปทั้งชุด** โดยไม่มีอะไรมาแทน ทั้งฝั่งหน่วยงานและฝั่ง BDI (รายงาน 2026-09-19)
 * เหลือแค่โลโก้กับชื่อผู้ใช้ และหน้าเดียวที่ไปต่อได้คือหน้าแรกผ่านโลโก้
 *
 * ทำแบบเดียวกับ `TopNav` ของหน้าแนะนำระบบตามที่การ์ดขอ รวมถึงบทเรียนของมัน: เมนูที่
 * กางอยู่ต้องปิดเมื่อจอถูกขยายจนข้ามไปเป็นแบบเม็ดยาด้วย ไม่งั้น state ค้างเป็น open
 * ทั้งที่ปุ่มมองไม่เห็นแล้ว พอย่อจอกลับมาเมนูก็เด้งกางเองโดยไม่มีใครกด
 *
 * จุดที่ต่างจากหน้าแนะนำระบบ: เมนูที่กดไม่ได้ (`disabledReason`) บนแผงนี้เขียนเหตุผลเป็น
 * ข้อความจริงใต้ชื่อเมนู ไม่ใช่ `title=` แบบบนแถบ — จอแคบคือจอสัมผัส ซึ่งไม่มี hover
 * ให้ tooltip โผล่ ป้ายที่จาง ๆ กดไม่ได้และไม่บอกว่าทำไมคืออีกแบบหนึ่งของเมนูที่หายไป
 */
function Header() {
  const { user } = useSession();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const items = navItems(
    user?.roles ?? [],
    user?.organizationId ?? null,
    user?.organization?.status ?? null,
  );

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      if (!headerRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    // 768px = เบรกพอยต์ `md` ของ Tailwind ที่เมนูกลับไปเรียงในแถบ
    const wide = window.matchMedia("(min-width: 768px)");
    const onWide = (e: MediaQueryListEvent) => {
      if (e.matches) setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    wide.addEventListener("change", onWide);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
      wide.removeEventListener("change", onWide);
    };
  }, [menuOpen]);

  // ไปหน้าใหม่แล้วแผงต้องหุบเอง — ลิงก์ในแผงปิดให้ตอนถูกกด แต่ปุ่ม Back/Forward ไม่ผ่านตรงนั้น
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  return (
    <header ref={headerRef} className="sticky top-0 z-40 bg-white/85 frost-12">
      {/* แถบ gradient ประจำแบรนด์ */}
      <div className="bg-brand-gradient h-[3px]" />
      <div className="border-b border-line">
        <div className="mx-auto flex h-20 max-w-6xl items-center gap-6 px-4 sm:px-6">
          {/* `flex` ไม่ใช่ block: โลโก้เป็นภาพ inline ถ้าปล่อยให้มันอยู่ใน line box ของลิงก์
              ลิงก์จะสูงกว่าโลโก้ราว 7px (ที่ว่างใต้เส้นฐานของบรรทัด) แล้ว items-center ของแถบหัว
              จะจัดกึ่งกลางให้ "ลิงก์" ไม่ใช่ "โลโก้" — ตัวโลโก้กับชื่อระบบจึงลอยสูงกว่าป้ายเมนู
              ราว 3.6px ซึ่งคือสิ่งที่การ์ด "UI Navbar ไม่ตรง" รายงานมา */}
          {/* โลโก้สองอันเป็นลิงก์คนละที่: BDI เปิดเว็บไซต์สถาบันในแท็บใหม่ (การ์ด "Logo Link")
              D2 ยังพากลับหน้าแรกของระบบเหมือนเดิม — ช่องไฟ gap-3 เท่ากับใน <Logo> */}
          <div className="flex shrink-0 items-center gap-3">
            <a
              href={BDI_WEBSITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex"
              aria-label="เว็บไซต์สถาบันข้อมูลขนาดใหญ่ (องค์การมหาชน) — เปิดในแท็บใหม่"
            >
              <LogoImage />
            </a>
            <Link href="/" className="flex" aria-label="หน้าแรก ระบบกลางเพื่อการแบ่งปันข้อมูลดิจิทัล (D2)">
              <D2Mark />
            </Link>
          </div>

          <nav aria-label="เมนูหลัก" className="hidden flex-1 items-center gap-1 md:flex">
            {items.map((item) => {
              if (isGroup(item)) return <NavDropdown key={item.label} group={item} pathname={pathname} />;
              const active = isActive(pathname, item.href);
              if (item.disabledReason) {
                return (
                  <span
                    key={item.href}
                    aria-disabled="true"
                    title={item.disabledReason}
                    className="cursor-not-allowed rounded-full px-3.5 py-2 text-sm font-medium text-ink-subtle"
                  >
                    {item.label}
                    <span className="sr-only"> — {item.disabledReason}</span>
                  </span>
                );
              }
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={clsx(
                    "rounded-full px-3.5 py-2 text-sm font-medium transition-colors",
                    active ? "bg-navy-50 text-navy-800" : "text-ink-muted hover:bg-navy-50/70 hover:text-navy-700",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          {/* `min-w-0` ตลอดสาย ไม่งั้นชื่อผู้ใช้ที่ยาวดันปุ่ม hamburger ออกนอกจอแทนที่จะถูกตัดด้วย … */}
          <div className="ml-auto flex min-w-0 items-center gap-1">
            {user ? <NotificationBell /> : null}
            {user ? <UserMenu /> : <SignInLink />}

            {/* ผู้ใช้ที่ยังไม่มีหน่วยงานไม่มีเมนูเลยตามสเปก ปุ่มที่กางแผงเปล่าจึงไม่ควรมี */}
            {items.length > 0 ? (
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
                aria-controls="app-nav-menu"
                aria-label={menuOpen ? "ปิดเมนู" : "เปิดเมนู"}
                className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-navy-800 transition-colors hover:bg-navy-50 md:hidden"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-6 w-6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  {menuOpen ? (
                    <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
                  ) : (
                    <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
                  )}
                </svg>
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {menuOpen ? (
        <nav
          id="app-nav-menu"
          aria-label="เมนูหลัก"
          className="animate-in-up absolute inset-x-0 top-full max-h-[calc(100vh-5rem)] overflow-y-auto border-b border-line bg-white shadow-pop md:hidden"
        >
          <ul className="mx-auto max-w-6xl px-4 py-2 sm:px-6">
            {items.map((item) =>
              isGroup(item) ? (
                <li key={item.label}>
                  <p className="px-4 pb-1 pt-3 text-[13px] font-semibold text-ink-muted">{item.label}</p>
                  <ul className="pl-3">
                    {item.children.map((child) => (
                      <MobileNavItem key={child.href} item={child} pathname={pathname} onNavigate={() => setMenuOpen(false)} />
                    ))}
                  </ul>
                </li>
              ) : (
                <MobileNavItem key={item.href} item={item} pathname={pathname} onNavigate={() => setMenuOpen(false)} />
              ),
            )}
          </ul>
        </nav>
      ) : null}
    </header>
  );
}

/** หัวข้อบนแถบเมนูจอกว้าง — กดเพื่อกางเมนูย่อย ไม่ใช่ลิงก์ เพราะหัวข้อไม่มีหน้าของตัวเอง */
function NavDropdown({ group, pathname }: { group: NavGroup; pathname: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const active = group.children.some((child) => isActive(pathname, child.href));

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={clsx(
          "flex items-center gap-1 rounded-full px-3.5 py-2 text-sm font-medium transition-colors",
          active ? "bg-navy-50 text-navy-800" : "text-ink-muted hover:bg-navy-50/70 hover:text-navy-700",
        )}
      >
        {group.label}
        <svg
          viewBox="0 0 20 20"
          className={clsx("h-4 w-4 transition-transform", open && "rotate-180")}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden="true"
        >
          <path d="m5 8 5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <ul className="animate-in-up absolute left-0 mt-2 w-max min-w-64 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl bg-white py-1 shadow-pop ring-1 ring-line">
          {group.children.map((child) => (
            <li key={child.href}>
              {child.disabledReason ? (
                <span aria-disabled="true" className="block cursor-not-allowed px-4 py-2.5 text-sm text-ink-subtle">
                  {child.label}
                  <span className="mt-0.5 block text-[13px]">{child.disabledReason}</span>
                </span>
              ) : (
                <Link
                  href={child.href}
                  aria-current={isActive(pathname, child.href) ? "page" : undefined}
                  onClick={() => setOpen(false)}
                  className={clsx(
                    "block px-4 py-2.5 text-sm transition-colors hover:bg-navy-50 hover:text-navy-800",
                    isActive(pathname, child.href) ? "bg-navy-50 font-medium text-navy-800" : "text-ink",
                  )}
                >
                  {child.label}
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function MobileNavItem({
  item,
  pathname,
  onNavigate,
}: {
  item: NavItem;
  pathname: string;
  onNavigate: () => void;
}) {
  const active = isActive(pathname, item.href);
  if (item.disabledReason) {
    return (
      <li>
        <span aria-disabled="true" className="block cursor-not-allowed rounded-xl px-4 py-2.5 text-[15px] text-ink-subtle">
          {item.label}
          <span className="mt-0.5 block text-[13px]">{item.disabledReason}</span>
        </span>
      </li>
    );
  }
  return (
    <li>
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        onClick={onNavigate}
        className={clsx(
          "block rounded-xl px-4 py-2.5 text-[15px] transition-colors",
          active ? "bg-navy-50 font-medium text-navy-800" : "text-ink hover:bg-navy-50 hover:text-navy-800",
        )}
      >
        {item.label}
      </Link>
    </li>
  );
}

function SignInLink() {
  return (
    <Link
      href="/login"
      className="rounded-full border border-line px-4 py-2 text-sm font-medium text-navy-800 transition-colors hover:bg-navy-50"
    >
      เข้าสู่ระบบ
    </Link>
  );
}

function UserMenu() {
  const { user } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  if (!user) return null;
  const name = sessionUserName(user);
  /**
   * บทบาทที่ขึ้นใต้ชื่อ — บัญชีเดียวถือได้หลายบทบาท จึงขึ้นอันแรกแล้วบอกจำนวนที่เหลือ
   * รายชื่อครบอยู่ในเมนูที่กดเปิด
   */
  const first = user.roles[0];
  /**
   * อักษรแรกของ "ชื่อ" ไม่ใช่ของคำนำหน้า — `fullNameTh()` ให้ "นาย วิชัย เอกสาร" มาเสมอ
   * ถ้าหยิบตัวแรกของทั้งก้อนจะได้ "น" ของทุกคนที่เป็นนาย
   */
  const initial = (name.split(" ")[1] ?? name).charAt(0);
  const roleLabel = first
    ? `${ROLE_LABELS[first as Role] ?? first}${user.roles.length > 1 ? ` +${user.roles.length - 1}` : ""}`
    : null;

  /**
   * ออกจากระบบแล้วต้องจบที่ `/login` เปล่า ๆ — ไม่ใช่ `/login?next=<หน้าที่เพิ่งอยู่>`
   *
   * เดิมที่นี่ทำ setUser(null) แล้ว router.push("/login") ซึ่งแพ้การแข่งกับตัวเอง:
   * setUser(null) ทำให้หน้าที่ยังค้างอยู่ re-render, useRequireAuth ของหน้านั้นเห็นว่า
   * ไม่มี user จึง router.replace("/login?next=<หน้านั้น>") ทับ push ที่เพิ่งทำไป
   * ผลคือ ?next= ค้างบน URL ข้ามไปถึงการล็อกอินครั้งถัดไป แล้วหน้า login ก็พาไปตามนั้น
   * โดยไม่ดู role — คนละบัญชีที่ล็อกอินต่อบนเบราว์เซอร์เดียวกันจึงไปโผล่หน้าที่ไม่มีสิทธิ
   *
   * โหลดหน้าใหม่ทั้งหน้าแทน: ไม่มี state เปลี่ยน ก็ไม่มี effect ไหนมาเขียน URL ทับ —
   * ตัดการแข่งขันทิ้ง ไม่ใช่พยายามชนะมัน และ replace ยังไม่ทิ้งหน้าเดิมไว้ใน history
   * ปุ่ม Back หลังออกจากระบบจึงไม่เด้งกลับเข้าหน้าที่ต้องล็อกอินอีก
   *
   * แลกมาด้วยการต้องประกาศให้แท็บอื่นเองด้วย เพราะ effect ที่เคยทำให้ตอน user เปลี่ยน
   * จะไม่ได้ทำงานแล้ว
   */
  const logout = async () => {
    await api.post("/api/auth/logout", undefined, { background: true }).catch(() => undefined);
    announceSignOut();
    window.location.replace("/login");
  };

  return (
    <div className="relative min-w-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`เมนูผู้ใช้ ${name}`}
        /* `max-w-full` ไม่ใช่ของแถม: ความกว้างอัตโนมัติของ <button> คือ fit-content เสมอ
           มันจึงไม่ยอมหดตามกล่องที่ครอบอยู่แม้ใส่ min-w-0 ให้ทั้งสายแล้ว */
        className="flex min-w-0 max-w-full items-center gap-2 rounded-full px-1.5 py-1.5 transition-colors hover:bg-navy-50 sm:px-3"
      >
        {/*
          ชื่อกับบทบาทอยู่ด้วยกัน ไม่ต้องเปิดเมนูถึงจะรู้ว่าตอนนี้เป็นใคร (BDI ขอเมื่อ 2026-09-04)

          บทบาทที่แสดงคือ **ชื่อบทบาทในระบบ** จาก ROLE_LABELS ไม่ใช่ตำแหน่งที่ผู้ใช้พิมพ์เอง
          (`positionTh`) — อันหลังเป็นช่องไม่บังคับและว่างในหลายบัญชี ส่วนบทบาทมีเสมอ และเป็น
          คำชุดเดียวกับที่ timeline กับอีเมลเรียกด่านของเขา

          บัญชีที่ถือหลายบทบาทขึ้นบทบาทแรกแล้ว +n — เมนูข้างล่างยังแสดงครบทุกอัน
          ซ่อนทั้งบล็อกต่ำกว่า sm เพราะชื่อบทบาทยาวกว่าชื่อคนเกือบเท่าตัว
        */}
        <span className="hidden min-w-0 flex-col items-end leading-tight sm:flex">
          <span className="max-w-[16rem] truncate text-sm font-medium text-ink">{name}</span>
          {roleLabel ? (
            <span className="max-w-[16rem] truncate text-[11px] text-ink-muted">{roleLabel}</span>
          ) : null}
        </span>
        {/*
          ต่ำกว่า sm ขึ้นเป็นอักษรแรกในวงกลม ไม่ใช่ชื่อเต็ม — ที่ความกว้าง 320px เหลือที่ให้
          ข้อความราว 11px หลังหักโลโก้ กระดิ่ง และปุ่มเมนู ชื่อไทยเต็ม ๆ จึงถูกตัดเหลือ "น.."
          ซึ่งไม่ได้บอกว่าใคร ชื่อ อีเมล และบทบาทครบยังอยู่ในเมนูที่กดเปิดห่างไปหนึ่งสัมผัส
          และ aria-label ของปุ่มยังอ่านชื่อเต็ม
        */}
        <span
          aria-hidden="true"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-navy-50 text-[13px] font-semibold text-navy-700 sm:hidden"
        >
          {initial}
        </span>
        {/* ลูกศรเป็นของประดับ ต่ำกว่า sm ที่มีแต่วงกลมอักษรแรกอยู่แล้วจึงยอมสละให้ปุ่มเมนูก่อน */}
        <svg viewBox="0 0 20 20" className="hidden h-4 w-4 shrink-0 text-ink-subtle sm:block" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="m5 8 5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open ? (
        <div
          role="menu"
          className="animate-in-up absolute right-0 mt-2 w-64 overflow-hidden rounded-xl bg-white shadow-pop ring-1 ring-line"
        >
          <div className="border-b border-line px-4 py-3">
            <p className="truncate text-sm font-semibold text-ink">{name}</p>
            <p className="truncate text-[13px] text-ink-muted">{user.email}</p>
            <div className="mt-2 flex flex-wrap gap-1">
              {user.roles.map((r) => (
                <span key={r} className="rounded-full bg-navy-50 px-2 py-0.5 text-[11px] font-medium text-navy-700">
                  {ROLE_LABELS[r] ?? r}
                </span>
              ))}
            </div>
          </div>
          <button
            type="button"
            onClick={logout}
            role="menuitem"
            className="w-full px-4 py-3 text-left text-sm font-medium text-ink transition-colors hover:bg-navy-50"
          >
            ออกจากระบบ
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Footer() {
  return (
    <footer className="border-t border-line bg-white">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-7 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <Logo subtitle={null} />
        <p className="text-[13px] text-ink-muted">
          สถาบันข้อมูลขนาดใหญ่ (องค์การมหาชน) · Big Data Institute (Public Organization)
        </p>
      </div>
    </footer>
  );
}
