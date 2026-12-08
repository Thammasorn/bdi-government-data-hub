# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

ระบบกลางเพื่อการแบ่งปันข้อมูลดิจิทัล (D2) — Data Integration and Intelligence Platform — ของ BDI
(สถาบันข้อมูลขนาดใหญ่ (องค์การมหาชน) / Big Data Institute (Public Organization)). Government agencies register
themselves, and their registration is approved through a multi-stage workflow.

The spec lives in Notion, not here. `docs/` holds the expanded, buildable version:

- `docs/01-user-journey.md` — roles, both state machines, every step of the three journeys,
  the fifteen emails the system sends, and **open questions still awaiting an answer**
  (marked `[สมมติฐาน]` where the Notion spec was silent or contradictory)
- `docs/02-ui-spec.md` — design tokens measured from the CI artwork, screen inventory
- `docs/03-demo-walkthrough.md` — how to run any journey end to end, seed data, public deploy;
  its §10 is the script for demoing live, and the only part written for an audience
- `notebooks/journey-a-admin-create-user.ipynb` — Journey A's API calls one cell at a time against
  a checkout with real SMTP configured. Journey A had no UI by design until the Admin Console
  (2026-10-05, `/console`, see **Auth**); the notebook still works, on the admin token
- `docs/04-dataset-registration-plan.md` — how Journey C maps onto schema, endpoints and screens
- `docs/07-thaid-integration.md` — the ThaID flow, its configuration, what DOPA has not
  granted us yet, and the SIT run that exercised it against their sandbox
- `docs/08-database-access.md` — connecting DBeaver (or psql) to a checkout's database:
  which port belongs to which checkout, the schema layout, and what not to edit by hand
- `docs/09-auth-tokens.md` — every token in the system (session id, activation key, OTP,
  admin token, ThaID's tokens, OAuth `state`, OIDC `nonce`): where each lives, how it is
  hashed, when it expires. **There is no refresh token and no need for one**; §1.4 explains
  the session table that replaced the old JWT
- `docs/24-jira-integration.md` — **the specialist's Jira card**: assigning a specialist creates a card, Done copies
  its comments into the timeline, moving the request on archives it; the queue in `integration_operation`, the
  retry/auth rules, the console page, and what was tested against the real D2S project
- `docs/23-session.md` — how a session lives and dies, end to end: cookie, the two expiries
  (`SESSION_TTL_SECONDS` / `SESSION_IDLE_SECONDS`, **in seconds** since 2026-10-20 — the old
  `SESSION_TTL_DAYS` / `SESSION_IDLE_HOURS` are gone and ignored if set), every revoke reason
- `docs/25-email-delivery.md` — **every account email goes through the delivery worker**: the encrypted secret
  each invitation / reset link / OTP carries until sent (`OUTBOX_SECRET_KEY`), the `LISTEN/NOTIFY` wake-up,
  permanent vs retried SMTP failures and their Thai reasons, the console's live tracker, row chips and
  ประวัติการส่งอีเมล page, and the login page's "ส่งรหัสไม่สำเร็จ"
- `docs/24-email-templates.md` — **every email the system sends is a template the administrator edits** at `/console` →
  ตั้งค่าระบบ → เทมเพลตอีเมล: the catalogue (`lib/email/catalogue.ts`, 23 templates, their variables, blocks and required
  blocks), the allowlist HTML is checked against, draft → publish → restore with version history, preview and test send, and
  why the invitation reminder reads the invitation's subject from the version that was live when the key was issued
- `docs/10-admin-prefill-organization.md` — organizations an admin creates ahead of time,
  and how their data reaches the user's registration form
- `docs/11-metadata-registration-form.md` — the dataset metadata form: which sheet of
  `metadata_mapping.xlsx` decides what, every field and its code list, the conditions table
  (what forces or hides what), and the open questions left in it
- `docs/12-tester-manual-overview.md` · `13-` (Journey A) · `14-` (Journey B) · `15-` (Journey C)
  — **the illustrated manuals handed to testers**, in Thai, written for people who have never
  seen the system. Screenshots live in `docs/images/manual/` and were taken from a real run;
  each ends with a tick-list of what to try, including the defects that have already been fixed
  once. `03-demo-walkthrough.md` stays the operator's guide (seeding, ports, deployment) —
  these four are the user's. `docs/manuals-docx/` holds the same four as A4 .docx with the
  Sarabun faces from `assets/theme_ci_design/Font/Sarabun.zip` **embedded**, rebuilt by
  `docs/tools/manual-to-docx.py`; the Markdown stays the source, so never hand-edit the .docx
- `docs/18-document-template-variables.md` — **คู่มือสำหรับผู้เขียนเอกสาร** (ไม่ใช่ผู้เขียนโค้ด):
  ตัวแปรทั้ง 82 ตัวที่ template ใช้ได้ พร้อมตัวอย่างค่า วิธีพิมพ์ placeholder ให้ไม่พลาด
  วิธีอัปโหลดเวอร์ชันใหม่ และเส้นแบ่งว่าอะไรแก้เองได้ อะไรต้องให้ทีมพัฒนาทำก่อน
  §3.1 คือตารางชื่อเดิม→ชื่อใหม่ของการเปลี่ยนชื่อเมื่อ 2026-08-24 · §3.2 คือชุดเอกสาร
  2026-08-31 ที่สลับเลขผนวก · §3.4 คือ `shortname` / `legalNotice` / `isRequired` · §3.5 คือชุด
  2026-09-20 ที่วัตถุประสงค์กลายเป็นช่องติ๊กและ A0 ตัดตราเห็นชอบออก — มีฉบับ .docx
  อยู่ที่ `docs/manuals-docx/18-document-template-variables.docx` สร้างจากตัวเดียวกับคู่มือผู้ทดสอบ
- `docs/manuals-pdf/คู่มือ-เอกสารต้นแบบ-v1.1.pdf` — **คู่มือ A4 ฉบับส่งมอบ** ของเรื่องเดียวกัน
  พร้อมภาพหน้าจอจริง: ตารางตัวแปรทั้ง 82 ตัวแยกตามกลุ่มพร้อมคอลัมน์ว่าใช้กับ A0–A3
  หรือ A4, ช่องติ๊กของ A4, และบทที่ 5 ที่แยก "แก้เนื้อไฟล์" (อัปโหลด .docx) ออกจาก "แก้ข้อมูล
  ประจำตัว" (`shortname` · `legalNotice` · `isRequired`) สร้างด้วย
  `docs/tools/build-template-manual.py` แล้วพิมพ์ด้วย `../../render-manual-pdf.py` —
  **ตารางตัวแปรมาจาก `TEMPLATE_VARIABLES` ในโค้ดโดยตรง อย่าพิมพ์เพิ่มด้วยมือ**
- `docs/26-legal-reacceptance-test-cases.md` — **การลงนามเอกสารกฎหมายเวอร์ชันใหม่** (card "[Enhance] Legal Document Management"):
  BDI เผยแพร่เอกสารของคำขอลงทะเบียน A0–A3 (ทุกครั้ง ไม่มีช่องให้เลือก — A3 optional ด้วย แต่นับเฉพาะหน่วยงานที่เคยลงนามฉบับนั้น ที่ข้ามไว้ไม่เกี่ยว และคำขอลงทะเบียนที่กด "ไม่เกี่ยวข้อง" กับฉบับนั้นในรอบนี้ไม่ถูกส่งกลับ) → หน่วยงานที่เคยลงนามถูกล็อก (`organization.access_status`, แยกจาก `status`)
  จนผู้มีอำนาจของหน่วยงานลงนามและผู้มีอำนาจอนุมัติของ BDI อนุมัติ (`legal.organization_legal_approval` + review_task สองด่าน,
  `lib/legal-reacceptance.ts`, `/api/legal-status`) · ล็อกกันเฉพาะงานชุดข้อมูล · คำขอลงทะเบียนที่เปิดอยู่ได้ชุดเอกสารใหม่ หรือถูกย้อนกลับไปที่ผู้มีอำนาจ
  ถ้าผ่านด่านนั้นแล้ว · `display_version_number` คือเลขที่ผู้ใช้เห็น (`{{document.version}}`) · กรณีทดสอบและ `seed:legal-reacceptance`
  · กล่องแจ้งล็อก (`LegalLockNotice`) เลือกข้อความตามบทบาทและด่าน: `/me` ส่ง `organization.legalLockStage` (`ORGANIZATION` =
  ยังมีงานที่ BDI เปิดรอผู้มีอำนาจรับทราบ · `BDI` = รับทราบครบแล้ว) จาก `sessionOrganization()` ใน `routes/auth.ts` — ผู้ประสานงานถูกบอกให้แจ้งผู้มีอำนาจ
  ผู้มีอำนาจถูกบอกให้กดรับทราบเอง และเมื่อรอ BDI ทั้งคู่เห็น "รอ BDI อนุมัติ" (card "แก้คำเตือนเรื่องมีเอกสารกฎหมายเวอร์ชั่นใหม่", 2026-11-29)
- `docs/27-document-snapshot-migration.md` — **runbook ขึ้นระบบ `legal.document_snapshot`** ทุกไซต์ (compose / Azure): สำรอง →
  build → migration ตอนบูต → `backfill:signed-document-values` ดูก่อนแล้ว `--write` → SQL ตรวจผล · การย้อน · ตารางบันทึกการขึ้นระบบ
- `docs/17-legal-document-rendering.md` — เอกสารข้อตกลง A0–A3: ทำไมต้องเดินทาง
  `.docx` → LibreOffice → PDF, template อยู่ในฐานข้อมูลไม่ใช่ใน repo, รายชื่อ placeholder
  ที่ใช้ได้, การลงนามที่ฝังอยู่ใน `POST /:id/review`, และคำถามที่ยังค้าง
- `docs/22-legal-document-management.md` — **คำขอถือชุดเอกสารของตัวเองตั้งแต่นำส่ง** (`request_document_snapshot`,
  `documentsForRequest()`, `backfill:document-snapshots` ขึ้น production) และหน้าตั้งค่าเอกสารใน `/console`:
  ออกเวอร์ชัน ฉบับร่าง "ใช้ทันที" preview ก่อน/หลัง render บทบาท `BDI_LEGAL_OFFICER` (เพิ่ม/เปิด-ปิดใช้/ลบเอกสาร ตัดออก 2026-11-23)
- `docs/19-azure-blob-storage.md` — ไฟล์แนบย้ายจาก MinIO ไป **Azure Blob Storage** (2026-08-24):
  สองทางที่ตั้งค่าได้และทางไหนใช้เมื่อไร, Azurite ที่แทน MinIO ในเครื่อง dev, สิ่งที่หายไป
  (หน้าคอนโซล, บริการ init), พอร์ตกับ `new-dev.sh` ที่ยังต้องแก้ตอน merge, และไฟล์เก่าที่
  **ยังไม่ได้ย้าย**
- `docs/21-activity-log.md` — **the activity log and error store**: every audit event and the shape
  of its row, the MongoDB copy (`activity`) and how it is masked and searched, the relay, retention,
  error capture, the log read API, the alert digest, the admin's runbook, and the PDPA pack for
  BDI's DPO. Read it before adding an `AuditAction` code or anything that writes to the log store
- `docs/bdi-admin-portal.postman_collection.json` — Journey A as a runnable collection,
  plus `/api/admin/users` (**U1–U16**), the legal documents (**L1–L4**: L1 writes `shortname` /
  `legalNotice` / `isRequired`, L2 clears the first two, L3 lists everything plus the variable
  catalogue, L4 publishes a new `.docx`) and the registration requests (**R1–R5**), with three
  `*.postman_environment.json` files beside it (dev checkout / main / public). The admin token
  is left empty in the last two on purpose — it is a real secret from `.env`
- `docs/bdi-activity-log.postman_collection.json` — the log read API (`/api/admin/logs/*`,
  `backend/src/routes/admin-logs.ts`): **G1–G8** activity search, one person, a request's
  timeline, failed logins of an e-mail, admin-token work, trace by reference, who read the log,
  a rotated token's use; **E1–E4** error issues, one event, resolve/ignore; **S1** status. Kept
  apart from the admin collection on purpose, with its own `x-log-token` (`LOG_READ_TOKEN`), so
  holding the admin token does not hand out the log. Every read that returns data is written to
  `audit_event` as `AUDIT_LOG_READ` before any data comes back (S1 `/status` holds no personal data
  and is recorded nowhere); the reason goes in the `readReason` collection
  variable (sent as a percent-encoded header, never in the URL). So does the person being looked
  up: an e-mail, national ID or account uuid travels as `x-log-email` / `x-log-cid` /
  `x-log-person`, and `?person=` / `?cid=` / `?email=` answer 400. Only `/activity` takes all three
  headers and `/timeline` takes `x-log-person`; every other endpoint answers 400 when one arrives,
  because a filter that is silently ignored returns everything and looks filtered — `baseUrl` defaults to
  `bdi-api.thammasorn.org`, so a URL crosses Cloudflare. It must be pointed at the backend
  itself — the site's proxy answers 404 for `/api/admin/logs*`. Page `/activity` with
  `before=<nextBefore>` from the previous answer, not `page=2`: every read adds an
  `AUDIT_LOG_READ` that the relay mirrors to the top within seconds, and an open-ended window
  recomputes `to` on each call, so `page=2` a few seconds later repeats the end of page 1

Read `docs/01-user-journey.md` before touching anything in `backend/src/routes/organizations.ts`
or `backend/src/routes/dataset-requests.ts`.

## Commands

**Everything runs inside the containers.** `node_modules` is a named volume that shadows
whatever the image baked in, so host-side `npm install` writes to a root-owned stub directory
and fails.

```bash
docker compose up -d --build              # start (dev mode, hot reload both sides)
docker compose logs -f backend

docker compose exec backend npm run typecheck
docker compose exec frontend npx tsc --noEmit

docker compose exec backend npm install <pkg>          # NOT on the host
docker compose exec backend npm run prisma:migrate -- --name <name>
docker compose exec backend npm run prisma:studio
docker compose exec backend npm run seed:masters       # dataset choices, roles, BDI org, legal docs, addresses
docker compose exec backend npm run seed:demo          # wipes data, rebuilds demo fixtures
docker compose logs -f delivery-worker                 # outbox email sender
docker compose logs -f gotenberg                       # .docx -> PDF converter (LibreOffice)
```

`seed:masters` must run before `seed:demo` and after any `migrate reset` — the demo seed fails
fast if `iam.role` is empty. Both are idempotent.

**Restart the backend (or `POST /api/admin/dataset-choices/refresh`) after running it**, and
after any hand-edit of `administration.dataset_choice`: the API caches those rows at boot, and
a seed run is a different process, so its writes are invisible to a running backend. Edits made
through the admin API need neither — they refresh the cache themselves.
The same holds for the address tables (`administration.province/district/sub_district`):
`POST /api/admin/addresses/refresh` after a hand edit.

Production build (also what a public deployment must use):

```bash
# build as its own step, so a failed build touches nothing that is running
TMPDIR=/hdd1tb/tmp GIT_SHA=$(git rev-parse --short HEAD) \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml build
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
docker compose exec backend npm run seed:masters:prod  # must run first
docker compose exec backend npm run seed:demo:prod     # seed:demo needs tsx, a devDependency
```

`GIT_SHA` becomes `RELEASE` in the backend and worker images and `NEXT_PUBLIC_RELEASE` in the
frontend bundle. Leave it out and every error event and issue in the log store reports release
`unknown`. `TMPDIR` keeps compose's build metadata off `/`, which fills up on this machine. The
full deploy of the log store, including the new `main/.env` lines, is
`docs/21-activity-log.md` §10.

`ACTIVATION_KEY_SECRET` must be set in `.env` before starting production — the backend throws
at boot without it rather than falling back to the development value.

The baseline migration replaced the two that came before it, so a database still carrying the
old `_prisma_migrations` rows cannot be brought forward: `migrate deploy` refuses when recorded
migrations are missing from disk. On a disposable deployment the fix is `down -v` then `up`,
which is what main was given. Anywhere the data mattered this would need a written backfill —
see `docs/06-db-migration-plan.md` §7.

The production image installs production dependencies only, so `tsx` is not there and
`npm run seed:demo` fails with `tsx: not found`. `seed:demo:prod` runs the compiled
`dist/scripts/seed-demo.js` instead — same script, same result. `main` runs in production
mode, so that is the variant to use there.

There is **no test framework and no ESLint config** in this repo. Verification so far has been
typecheck + production build + driving the real API. If you add tests, wire them into
`backend/package.json` / `frontend/package.json` and mention it here.

## Architecture

### The schema follows the Excel design, not the markdown docs

`assets/db_schema/draft_db_design_downloaded_on_2026-08-11.xlsx` is the authority for the data
model, **except for `dataset_registration_metadata` and `dataset_metadata`, which follow the
2026-08-16 download** of the same workbook — those two tables were re-cut to match the metadata
registration form (`docs/11-metadata-registration-form.md`). Everything else is unchanged
between the two files. Those two tables took three more columns from the **2026-09-09** download
of `metadata_mapping.xlsx` (`data_fields`, `geo_coverage_other`,
`allow_transformed_raw_data_sharing_specified_platforms`); the same sheet retired the three
"ระบุหน่วยงานปลายทาง" answers, so `EXTRA_METADATA_KEYS` in `lib/dataset.ts` is now **empty** —
and on **2026-09-20** a table on the Task Board card (no workbook came with it) turned `objective`
into a **multi-select code list** stored comma-separated in the same column (`objective_other`
beside it, `MULTI_SELECT_FIELDS` tells the A4 ticks to tick every chosen code) and renumbered
`data_format` 2–4 → 3–5 to make room for "วางไฟล์ในพื้นที่ที่ BDI กำหนด"; the migration shifted
the stored codes and the `dataset_choice` rows together, and moved old free-text objectives to
`objective_other` under code 99. `docs/11` §2.1 has it —
kept, not deleted, because the sheet can add another column-less field at any time, and
`toMetadataColumns()` still passes a row's existing `additional_metadata_json` through untouched
so what old requests answered stays readable. `docs/11` §2 has the whole of it. Together: 20 tables across 10 Postgres schemas (`iam`, `organization`, `dataset`, `review`,
`legal`, `signature`, `attachment`, `notification`, `integration`, `audit`) plus an
`administration` schema for the address masters. Where it contradicts `docs/01-user-journey.md`,
**the Excel wins**; every deliberate deviation carries a `เบี่ยงจากดีไซน์:` comment in
`schema.prisma`. `docs/06-db-migration-plan.md` records the gap analysis and the open questions.

Prisma's `multiSchema` is GA from 6.19, so there is no preview flag — just `@@schema(...)` on
every model and enum, and a `schemas` list in the datasource.

### Each workflow is one state machine in one file

`backend/src/routes/organizations.ts` holds the whole organization approval flow, and
`backend/src/routes/dataset-requests.ts` the whole dataset registration flow, and
`backend/src/routes/representative-changes.ts` the representative change request. In the first two,
`POST /:id/review` is a single endpoint for every approval stage. Keep it that way; splitting
it scatters the state machine.

**Who may act is decided by the active `review.review_task`, not by `status`.** `status` is
down to seven coarse values shared by both journeys (`DRAFT` · `SUBMITTED` · `UNDER_REVIEW` ·
`RETURNED` · `APPROVED` · `REJECTED` · `CANCELLED`); which gate the request sits at lives in
`review_task.task_type`. A partial unique index allows only one active task per request.

`lib/workflow.ts` owns that engine — opening/closing/reassigning tasks and enforcing the
allowed-`result`-per-`task_type` matrix from the Excel. `status` is always recomputed by
`deriveRequestStatus()` after a transition; never set it by hand.

The `OrganizationEvent` / `DatasetRequestEvent` tables are gone. The UI timeline is rendered
from `review_task` rows, so every transition must go through `lib/workflow.ts`.

Journey B: `BDI_OFFICER_REVIEW` → `ORGANIZATION_APPROVAL` → `BDI_FINAL_APPROVAL`.
Journey C: exactly the same three gates. Both are shown to users as **four** steps, because the
organisation's own submission is step 1 — see `journey-steps.ts` below.

**Assigning a data specialist is not a gate.** `POST /dataset-requests/:id/assign` writes
`assigned_specialist_id` on the request and nothing else: the request stays on
`BDI_OFFICER_REVIEW`, and the officer can forward or return it at any moment without waiting for
the specialist or withdrawing them. The specialist reads the request, talks to the officer
outside the system, and may record an opinion — `recordAdvisoryNote()` in `lib/workflow.ts`
writes a `DATASET_SPECIALIST_REVIEW` row that is `COMPLETED`/`CONFIRMED` from birth, because the
timeline is rendered from `review_task` and an opinion still has to appear there. It never opens
a task, so it cannot collide with the one-active-task index. Until 2026-08-30 the assignment
opened that task type *instead of* the officer's, which took the gate away from the officer and
let the specialist send the request back to the organisation on their own.

**That advisory row is not a gate, and anything asking "where is the request?" must skip it.**
It takes the next `sequence_number` like every row, while the officer's gate is still open — so
once the officer closes that gate, the officer's row sits *below* the opinion that arrived after
it. `deriveRequestStatus()` read "the latest completed task" by sequence and got the
`CONFIRMED` opinion instead of the officer's `RETURNED`, fell through to `UNDER_REVIEW`, and
the returned request vanished from every filter node and showed step 1 as "เสร็จสิ้น" (card
"BUG registration step", 2026-09-18). `ADVISORY_TASK_TYPES` in `lib/workflow.ts` names the
row types to exclude, and `20260918150000_returned_requests_hidden_by_advisory_note` repairs
rows that were stuck before the fix. The timeline still shows the opinion — it answers "what
happened", not "where is it".

**One `task_type` is one gate on both journeys.** Journey C used to carry a second
`BDI_OFFICER_REVIEW` round — a "re-check" between the signature and the final approval — which was
removed on 2026-08-30; the organisation's signature now opens `BDI_FINAL_APPROVAL` directly. A
request returned *after* signing therefore walks the whole route again, signature included: the
existing signature is on content that is no longer the content being approved.

**`lib/journey-steps.ts` is the only place that declares those sequences as data.** Everything
that shows a user "how many steps, which one now, who is next" reads it — the stepper on both
detail pages, the progress column in both tables, the home cards, the steps block in every
journey email, and the `REQUEST_PROGRESSED` notification text. It is a pure function over the
rows `taskHistory()` / `activeTask()` already fetch, so no screen pays an extra query for it.
**Change it in the same commit as `nextStageAfter()` in `dataset-requests.ts` or the if-chain in
`organizations.ts`** — otherwise the screen promises a route the backend does not walk. `CONFIRMED`
counts as a passing result there, not just `PASSED`/`APPROVED`, because `ALLOWED_RESULTS` lets a
`BDI_OFFICER_REVIEW` close with it (the `confirm` action).

**Step 1 of both journeys is the organisation submitting, and it has no `review_task`.** Its
`StepPlan` entry carries `taskType: null`, which is what every other file keys off: `slotOf()`
finds no row for it, `journeyNodeKeys()` leaves it out of the filter vocabulary (a token nothing
can ever match returns the *unfiltered* list, silently), and `journeyGraph()` draws no box for it
— the existing `ฉบับร่าง` node carries its number instead. Its state comes from `status`: CURRENT
while `DRAFT` or `RETURNED`, DONE otherwise. Don't give it a row by opening `ORGANIZATION_REVISION`
as a task; the one-active-task index would start colliding with real gates.

**A gate whose round was thrown away is `RETURNED`, not `DONE` and not `UPCOMING`.** `StepState`
has a fifth value, shown as a grey "ส่งกลับแก้ไข" beside "ยังไม่เริ่ม". A step earns it when its
own task closed with `RETURNED`, or when its latest row has a `sequence_number` **at or below the
most recent row that voided a round** (`lastReturnSequence()`): a `RETURNED` result, **or** a
`CANCELLED` task — every row up to it belongs to the round it voided, and every row after it
belongs to the round the resubmission opened.
A gate that passed cleanly cannot tell from its own row that the round it belongs to has since
been voided, which is how a recalled request showed a green "เสร็จสิ้น" on the officer's step
while sitting back with the organisation (reported from production 2026-09-10). The first fix
for that read `phase === "WAITING_REVISION"` instead, which is only true while the request is
still with the organisation: as soon as it was resubmitted the phase went back to `IN_PROGRESS`
and the signatory's step turned green again while the request sat at step 2 (card "BUG
registration step", 2026-09-18, both journeys). The phase test remains as a second net for a
`RETURNED` status that did not come from a `RETURNED` row, and a third clause treats
`phase === "DRAFT"` the same way.

**Then the same mistake was made a second time, for the admin reset.** Reset (and
`revertStrandedWork()`, and cancelling a dataset request) closes the open gate `CANCELLED` and
leaves no `RETURNED` row at all (see `/api/admin/registrations` under **Auth**), and the
2026-09-20 fix caught it with that `phase === "DRAFT"` clause — true only while the request is
still a draft. Once the organisation resubmitted, the signatory's step from the reset round was
green again beside step 2 "รอดำเนินการ" (card "ขั้นตอนการอนุมัติสลับ", 2026-10-29, seen on
production). `lastReturnSequence()` therefore counts `CANCELLED` rows too, which is the rule
`skippedDocumentCodes()` in `lib/legal.ts` had used all along while claiming to be "the same
rule". One row is exempt: the latest `CANCELLED` row of a request whose phase is still
`CANCELLED` is what closed it, not a void — nothing was resubmitted, so the gates passed before
it did pass, and "ส่งกลับแก้ไข" on a closed request would be untrue. Reset that request to draft
and the same row voids its round as usual. **Ask "which row voided the round?", never "what
phase is it in now?"** One more exemption: a `BDI_FINAL_APPROVAL` closed with `cancellation_reason = LEGAL_DOCS_CHANGED`
(`LEGAL_DOCS_CHANGED_REASON`, written when BDI publishes a document the request must re-sign — `docs/26`) voids nothing — the
officer's check stands and only the signatory's gate reopens; the timeline draws that row as "เอกสารมีการเปลี่ยนแปลง ต้องอนุมัติใหม่อีกครั้ง",
which is why `JourneyTaskRow` carries `cancellationReason`. — the phase answers only until the next submit. Steps never reached keep "ยังไม่เริ่ม",
and no date is printed on a `RETURNED` step because `completedAt` belongs to the discarded round.

`currentStep` is still found by `state === "CURRENT"` alone, so `currentOrder`, `nextStep`, the
steps block in every journey email and `announceProgress()` are untouched by that value.

So a `RETURNED` request *does* have a current step now — step 1, waiting to be resubmitted, which
is what the screens said in words before. Anything asking "has this moved forward?" must therefore
test `step.taskType !== null`, not just "is there a current step": `announceProgress()` did the
latter, and would mail "คำขอของคุณเดินหน้าไปอีกขั้น" right behind the return notice.

### The list filter is a step in the route, and the route is drawn

`backend/src/lib/queue.ts` is the only place the **filter vocabulary** is declared, and a token
is one **node of the journey**: a `StepKey` from `journey-steps.ts` while a request is moving,
or a terminal `RequestStatus` once it has stopped.

**`status` cannot stand in for a gate.** `requestStatusFor()` answers `SUBMITTED` for *any*
request whose active task nobody has opened yet, so one "นำส่งแล้ว" pill swept up three gates at
once. `SUBMITTED`, `UNDER_REVIEW` and `ORGANIZATION_REVISION` are excluded from the token type at
compile time: the first two are the ambiguity being removed, and the third is never opened as a
task, so filtering by it would answer zero rows forever.

`resolveTokens()` is the only place the old and new vocabularies meet, and it carries three
generations: `?status=SUBMITTED,UNDER_REVIEW`, `?stage=BDI_OFFICER_REVIEW` (a `task_type`, which
maps to every gate of that type), and `?stage=OFFICER_INITIAL` / `OFFICER_RECHECK` — the two step
keys the dataset journey used while it had two officer gates, both now aliases of `OFFICER_REVIEW`
in `LEGACY_NODE_KEYS`. Do not drop any of them from the accepted set: unknown tokens are discarded
silently by design, so a stale link would quietly return the unfiltered list rather than fail.

**`journeyGraph()` returns the drawable route** — ordered nodes with a lane
(`main` / `branch` / `revision` / `closed`) and the edges between them. Every edge is *derived*:
the "sent back for revision" arrows come from `ALLOWED_RESULTS`, so the picture is of the state
machine rather than of someone's memory of it, and a gate that stops accepting `RETURNED` loses
its arrow on its own. No edge touches `REJECTED`/`CANCELLED` — four gates can reject, and four
crossing arrows would ruin the drawing to show something nobody filters by.

That payload is also **the exception that keeps the rule** stated in `ApprovalSteps.tsx` and
`lib/types.ts`: the frontend must not *know* the sequence, but it may be *told* it.
`components/list/JourneyFlow.tsx` therefore contains no journey facts at all, and adding a gate
to `journey-steps.ts` makes it appear on screen with no frontend change. What the frontend does
own is colour — the server sends a tone name, `frontend/lib/stage.ts` maps it to class strings,
because Tailwind scans statically.

Terminal node labels live in `journey-steps.ts`, **not** in `REQUEST_STATUS_LABELS` from
`roles.ts`: that table says "ส่งกลับให้แก้ไข" where the badge says "รอการแก้ไข", and it feeds the
emails, so making it match would reach much further than a list screen should.

**The BDI gates have no assignee at all.** `assigned_user_id` is nullable, and
`BDI_OFFICER_REVIEW` / `BDI_FINAL_APPROVAL` open with `null`: `canAction()` decides from roles
alone, `lib/queue.ts` answers "my work" from roles alone, and the "your turn" emails already go
to every holder of the role (`bdiOfficerIds()` / `bdiApproverIds()`), so the value decided
nothing. What it did do was reach the screen as the name of the person who acted — it is only
the person a round-robin *picked*, so on 2026-09-04 an approval by `ศ.ดร.ธีรณี ตัวปลอม` was
shown on production as `นางสุดารัตน์ อนุมัติ`. `review_task.completed_by` now records who
actually closed the gate, and every screen reads that. `pickAssignee()` is replaced by
`roleHolderId()` in `lib/workflow.ts`, which both routes use two ways: as an existence check
before opening a BDI gate (503 `no_reviewer` when nobody holds the role), and to resolve the
real person for `ORGANIZATION_APPROVAL` **on Journey B**, which keeps its assignee — that gate belongs
to the one signatory the organisation named in its form, whose name is printed on A0, and
`revertStrandedWork()` in `admin-users.ts` finds stranded work through that column. On Journey C the
same gate has no assignee since 2026-11-04: an organisation can have several approvers and any one of
them signs, so `roleHolderId()` there is only the existence check, and a transfer strands nothing.

**Two people pressing the same button at the same moment is now expected, not exceptional.**
Every write in `lib/workflow.ts` that closes or moves a task is a conditional `updateMany` with
the status test **inside the WHERE**, not a read-then-write: under READ COMMITTED both callers
pass a plain `if` and the second silently overwrote the first. Mid-route that was masked by
`uq_active_review_task_per_subject` firing on the next `openTask` (as a bare P2002, "ข้อมูลซ้ำ"),
but a **terminal** action — final approval, or any rejection — opens no new task and had nothing
guarding it: two signature rows, two document renders, two sets of email. The loser now gets 409
`task_closed` with `TASK_TAKEN_MESSAGE`, the same wording every gate uses, and `openTask()`
translates that P2002 into the same error rather than letting the middleware answer.

`scope=mine` is decided by **role**, never by `assigned_user_id`: `POST /:id/review` lets any
holder of the matching role close the stage. The role→gate map is `ROLE_TASK_TYPES` in
`lib/workflow.ts`, computed by inverting
`TASK_TYPE_ROLES` rather than written out again — both review handlers import that same table,
so "may act" and "is my work" cannot drift apart. A BDI officer therefore owns *two* nodes on
the dataset journey, and their counts sum to what the single task-type token used to return.

The frontend has **no copy of the role→gate map**; each node arrives with a `mine` flag. The
"deliberate copy" convention that `lib/dataset-form.ts` and `lib/organization-form.ts` follow
exists for what a screen must know *before* the network answers, which a diagram already waiting
on counts is not. Guessing wrong here would show the wrong *rows*, not just a wrong label.

Filtering is single-select and the diagram is a `radiogroup`, so it carries a "ทุกขั้นตอน"
member that is checked when nothing else is — a radiogroup with nothing checked is a
screen-reader dead end. The default selection is the **tab**, not a token: `scope=mine` already
means "the union of my gates", it is decided synchronously from roles, and nothing has to wait
on `/summary` to avoid a visible flip.

**The tab sits above the diagram and controls it.** On ที่ต้องดำเนินการ only the reader's own
gates are pressable and the rest are `disabled`, with a line saying why; on ทั้งหมด every gate
is. That replaced an earlier rule where pressing someone else's gate silently switched tabs —
`stage` and `scope` AND on the server, so the press had to go somewhere, and a greyed box that
explains itself beats a tab that moves under you. Returning to your own tab drops a selection
that is no longer reachable, or the reader is left holding a filter they cannot clear.

**Status badges say what the detail page says, not what the diagram box says.** They used to
carry `progress.currentShortLabel` so that badge and node matched, but that made the badge in a
table and the badge on the request's own page call the same gate by two different names, which
is what a reader actually compares — they click from one into the other. `StatusBadge` therefore
reads `stageMeta()` only, and it is no longer `whitespace-nowrap`: the full wording is longer and
must be allowed to wrap in a fixed column rather than paint over its neighbour. `shortLabel`
survives for the diagram alone, where every node has to stay inside `min-h-[4.5rem]` or the CSS
connectors stop lining up.

**The button that closes a gate says what the gate is, and there are only two words.** The BDI
officer checks, so his button is `ผ่านการตรวจสอบ`; everyone who approves — the organisation's own
signatory included — presses `อนุมัติ` (BDI settled it on 2026-09-10, and the signatory being an
"approver" was the part that had to be asked). Before that the three gates carried four different
words between them and two were the wrong way round: the officer pressed "อนุมัติ" while the
signatory pressed "ผ่านการตรวจสอบ". The per-document `เห็นชอบ` inside `SigningDialog` is not one
of these — it attests to one annexe and becomes a `legal_acceptance` row. One exception, BDI's
(card feedback_261126_06, 2026-11-29): on a **new version of a legal document the organisation has
already signed**, its approver presses `รับทราบ`, in the table row and on the signing page
(`LegalStatusTable` / `LegalApprovalView`). Joining an optional document and BDI's own step stay `อนุมัติ`.
The per-document button inside that dialog says `รับทราบ` too rather than `เห็นชอบ` (`acknowledgeLabel`, card
feedback_261126_08) — the organisation already agreed to the document and is acknowledging the update; registration
and joining an optional document keep `เห็นชอบ`.

Those names all come from `ROLE_LABELS` now, through `REVIEW_TASK_ROLE` + `REVIEW_TASK_ACTION` in
`lib/roles.ts` (and the mirror of both in `frontend/lib/status.ts`). Before that, one role had
three names — "เจ้าหน้าที่ BDI" in the timeline, "รอ BDI ตรวจสอบ" on the badge, "ผู้ดำเนินการของ
BDI" in email — so the same person saw the same gate called three things in one sitting. Add a
gate by adding a row to those two tables, not by writing a sentence.

**สถานะ and ความคืบหน้า are one column.** They told one story — the name of the gate, and which
number that gate is — so the cell stacks the badge over `ขั้นที่ N จาก M` and the dots, the
shape `DatasetSection` already used. `RowDetailCard` carries everything that used to be in a
`title`: full stage name, next stage, phase note, last-touched date and days waited. It opens
with no delay, which is the point — `title` waits about a second and cannot be tuned.

That card is `position: fixed` and rendered **outside** `<Card>`. `overflow-hidden` on the Card
clips absolutely-positioned children, but a fixed element is positioned against the viewport
and escapes — *only while no ancestor has* `transform`, `filter`, `backdrop-filter`,
`will-change` or `contain`, any of which would make that ancestor the containing block instead.
Nothing from `body` down to a row does today (`frost-12` is on the header, a sibling of
`<main>`). Adding an animation to `<main>` or `<Card>` would break this silently. Rendering it
outside the Card also keeps anything block-level or focusable from nesting inside the row
`<button>`. One card's state per table, not per row, and it closes on scroll and resize because
the captured rect goes stale the moment the page moves.

The connectors are CSS, not SVG, and they stay anchored without measuring anything only because
every node shares a `min-h-[4.5rem]`: a row's centre is then always `2.25rem` from its edge.
Two routes are deliberately not straight — the resubmit line runs in the 2rem column gutter
rather than down the middle of the `ฉบับร่าง` column, and a gate whose column also carries the
optional specialist leaves through the gutter on its right. Both would otherwise draw a line
straight through a box. `assets/status_filtering_ui/mock-to.png` is the drawing this matches.

Counts live in `GET /summary` rather than in the list response because their scope is the one
that must **not** move when a node is pressed or a page turned — visibility plus the search box,
nothing else. Their sum can fall short of `total` by the requests sitting in the
`requestStatusFor()` fall-through (`UNDER_REVIEW` with no active task); those match no node and
are visible only on the ทั้งหมด tab. That is a data anomaly worth seeing, not one to paper over —
and when it shows up, the first suspect is a row type that is not a gate being read as the
latest gate (see `ADVISORY_TASK_TYPES`), which is exactly what put returned dataset requests
there until 2026-09-18.

**"Has the specialist answered yet?" is a second dimension, not a node.** `?advisory=` on the
dataset list takes `with` / `awaiting` / `none` and ANDs with the node and the tab. It could not
be a filter token: one token is one box on the drawing, and asking for an opinion moves the
request nowhere, so a box for it would be a box the state machine does not have. `queue.ts` owns
the vocabulary (`parseAdvisoryToken`, `advisoryCommentedIds` — the same id-list shape as
`requestIdsAtStage`) but the clause is assembled in `dataset-requests.ts`, because
`assigned_specialist_id` is a column of that model alone and `queue.ts` serves both journeys.
`awaiting` is "assigned **and** not in the commented set", so an opinion that arrives moves the
row from one answer to the other with nothing to keep in sync. The three answers are kept apart
on purpose: "nobody asked yet" is the officer's own decision to make, while "asked and waiting"
is someone else's turn. Org-side callers have their `?advisory=` ignored rather than rejected
(the file's standing rule for tokens that cannot apply), and `GET /summary` does not take it at
all — those counts move with visibility and the search box only, which is also why the chips
carry no numbers: a count from a wider scope pinned to an ANDed filter reads as broken
arithmetic. The row badge comes from `specialistCommentAt`, computed from the `review_task` rows
the list handler already fetched, and it obeys the timeline's rule — a `BDI_INTERNAL` opinion is
invisible to the organisation, an `ORGANIZATION` one is not.

Both list endpoints page with `page`/`pageSize` and sort with
`sort=date_asc|date_desc|updated_asc|updated_desc` — **two dimensions in one token**: which date
(`date_*` is `submitted_at`, `updated_*` is `updated_at`) and which way. `date_*` was not renamed
to the more accurate `submitted_*` because those two tokens are already in bookmarks, in the
Postman collection and in the links the home page fires, and `parseSort()` falls back to the
default *silently* — a renamed token would sort by the wrong thing rather than fail. The
`orderBy` ends with `id` on purpose: rows sharing a `submittedAt` have no defined relative order
otherwise, so one lands on two pages and another on none — `seed:demo` writes rows in a loop and
reproduces it immediately.

**`updated_at` is the "last changed" date both lists show, and it is only true because one
write was added.** Every path that moves a request ends in `syncStatus()`, which writes the
request row — except the specialist's comment, which used to write `review_task` alone
(`recordAdvisoryNote()`). Sorting happens in SQL, so it can read one column; a `max()` across
`review_task` computed at render time would order page 2 differently from page 1. The comment
branch of `POST /dataset-requests/:id/review` therefore runs both inside one transaction, and
`20260913120000_backfill_request_last_activity` carries the same rule back over rows written
before it. The rule to keep: **every path that writes `review_task` ends with `syncStatus()`.**

### Audit log, notifications and the outbox

`audit.audit_event` replaces `ActivityLog`. It is never shown on screen. `correlation_id` and
`source_component` are NOT NULL, so `lib/context.ts` puts a request-scoped correlation id in an
`AsyncLocalStorage` — don't thread it through function arguments. The Excel dropped the
`actor_name` / `actor_roles` columns, so `lib/audit.ts` snapshots them into `metadata_json`
instead; without that, old log rows change meaning when a user is renamed.

**A diff you add goes through `sanitizeDiff()`** (`lib/audit.ts`): keys that hold a national ID
(`…Cid`, `…NationalId`, `pid`, `thaid_subject`) become `{masked: "xxxxxxxxx1234", changed: true}`.
The design column is "Sanitized state before/after" and the table has no retention, so a raw
diff writes a CID on every save. Codes that predate the activity-log card (`REQUEST_UPDATED`,
`INVITATION_DELETED`, `ACTIVATION_KEY_ISSUED`, …) still store the raw value **at the sites that
wrote them before the card**, until BDI decides whether to mask existing codes; don't change their
payloads in passing. A new site writing an old code is a new diff and goes through
`sanitizeDiff()` / `sanitizeState()` — the approver invitation's `ACTIVATION_KEY_ISSUED` (written
since 2026-09-29 when the BDI officer passes the first gate) is masked while
`POST /api/admin/invitations`' is not. The officer's draft
`PATCH` writes `REQUEST_DRAFT_SAVED`, diffed against what the route **writes**, never against the
body: the organisation form sends only non-empty fields and the dataset form sends all of them, so
neither body says what changed. `""` counts as null, and a save that changes nothing writes no row.
That PATCH comes from "บันทึกแบบร่าง" **and** from the save the generate buttons ("ตรวจสอบข้อมูล",
"ตรวจสอบคำขอ") make before calling `generate-form`; the row does not say which. A successful
generate is followed by its own `REQUEST_FORM_GENERATED`, a failed one by nothing.
The organisation route also writes the contact section and an activated signatory's e-mail/CID
from the **account** over whatever the body carried; a change there goes in
`metadata.synced_from_account`, not `fields_changed`, so the first save of a snapshot older than
the account (a legacy or `seed:demo` draft, a renamed account) writes a row with
`fields_changed: []` instead of crediting the officer with typing their own name. The same goes
for the route's own normalisation: a draft stored before e-mails were lower-cased (2026-09-18) or
phones reduced to digits (2026-08-29) is shown as stored, sent back as shown, and written in the
new form. Such keys go in `metadata.normalised_by_route`, decided by `changedOnlyInForm()`
(`lib/organization-form.ts`): does the old value, run through the form's own converters, equal
what was written? A new converter on a draft field must be reflected there, or its first save
credits the officer again.

**Audit rows come before the mail is queued.** Activation-key, password-reset and OTP mails used to go out
inline and could throw, taking a row written after them with the SMTP failure while the key or token it
describes was already committed; they are queued now (see below), and the rows still come first. **Revoke activation keys with `revokeIssuedKeys()`**
(`lib/iam.ts`), never a bare `updateMany`: it returns the keys its own `UPDATE … RETURNING`
changed, so the caller can write one `ACTIVATION_KEY_REVOKED` per key with `logKeysRevoked()`
after commit — every revoke path used to change the status silently. Returning what a `findMany`
saw instead is the read-then-write trap again: four simultaneous revokes of one key all answered
200 and wrote four rows for one revocation. The one revoke that writes no such row is the ThaID
CID mismatch (`revokeActivationKey()`, called from the callback in `routes/auth.ts`), on purpose:
its `IDENTITY_VERIFICATION_FAILED` row with `failure_reason: CID_MISMATCH` is the record of that
revocation. The transfer's `revertStrandedWork()` keeps the same rule for
`REQUEST_RESET_TO_DRAFT`: a request counts as reverted only when its own `cancelActiveTask()`
closed the gate — `null` means another transaction got there first, and two overlapping transfers
used to write two reset rows for one reset. Anything created inside a transaction (an account, a
key, a role) comes out in the transaction's result and is audited after commit, never from inside
the callback (`ensureApproverAccount()` returns what it made for that reason; the in-transaction
`ROLE_REVOKED` of `revokeRoleAssignments()` is QA A4's and is left alone). `requireAdminToken`
stamps the request `admin-portal` and `logAudit` adds `metadata.admin_token_fp`, since the actor
on that path is always "system". On the console's session path (`requireAdmin`, see **Auth**) the
actor is the administrator and `logAudit` adds `metadata.admin_via: "SESSION"` instead, which
`viaOf()` projects as `ADMIN_SESSION`. Admin routes take every `*_by` and helper actor from
`adminActorId()` (`lib/context.ts`), never `SYSTEM_USER_ID` — that is what keeps the two paths
honest with one code path.

**MongoDB is a searchable copy, never the record.** The `mongo` service (database `bdi_logs`,
`lib/log-store.ts`) holds a copy of every `audit_event` row (`activity`), the error store and the
process start/stop records. `logAudit()` does not know Mongo exists: the delivery-worker's relay
(`workers/log-relay.ts`) copies committed rows every 5 s through `projectAuditRow()`
(`lib/activity-shape.ts`), which masks national IDs, adds HMAC search keys keyed by `LOG_HASH_KEY`
and gives each row a category. Retention follows the category (`lib/log-retention.ts`, pruned daily
by the worker; Postgres keeps everything), so a new `AuditAction` code fails typecheck until it has a
row in `CATEGORY_BY_ACTION`. Nothing on a request path waits for Mongo, no service `depends_on` it,
and `/health/ready` reports it without letting it decide `healthy`. A row `logAudit` cannot write is
no longer lost silently: it becomes an `audit.write-failed` error plus an `audit_fallback` copy in
`activity`. Every `/api/admin*` call, reads included, is recorded as `ADMIN_API_REQUEST` in Mongo
only (`lib/admin-access.ts`), because the admin API returns unmasked CIDs. The two exceptions: a
request that reaches the log router (it records itself as `AUDIT_LOG_READ`), and a CORS preflight,
which `cors()` answers first.

**Errors go through `captureError()`** (`lib/error-capture.ts`, see Traps): scrubbed by
`lib/redact.ts`, grouped into issues by fingerprint, queued in memory and written every 2 s. A 5xx
answered with `{error}` carries a reference (the first 8 hex of its correlation id) in its message,
and that reference finds the request's activity and errors. Browser and Next-server errors arrive at
`POST /api/client-errors`, and the worker mails a digest of new and recurring issues (**Email**).

**People read the log only through `/api/admin/logs/*`** (`routes/admin-logs.ts`, Postman
`bdi-activity-log`), with its own `LOG_READ_TOKEN`, a declared reader and a reason in headers. Every
read that returns data (all but `/status`) is written to `audit_event` as `AUDIT_LOG_READ` before any data comes back, by
`recordLogRead()`, the one writer besides `logAudit()`, and unlike it the one that does not swallow
its errors. The site's proxy answers 404 for that path. **Audit is still never shown on screen**:
this is an operator's API, not a page. `docs/21-activity-log.md` has all of it.

**Email is no longer sent from request handlers.** `notifyUsers()` writes a `notification` row
plus a `notification_delivery` row (the outbox), and `src/workers/delivery.ts` sends it — a
separate `delivery-worker` compose service, claiming rows with `FOR UPDATE SKIP LOCKED`, with
retry/backoff and `DEAD_LETTER`. The delivery table has no body column on purpose: the worker
rebuilds the email from `subject_type`/`subject_id` at send time (`src/workers/render.ts`), so
no token or credential is ever stored in plain text.

**Every email to an account goes through the outbox now, secrets included** (card "[Enhance] Send every
email through the delivery worker", 2026-11-08, `docs/25-email-delivery.md`). Invitations, password-reset
links, login OTPs and the template editor's test emails used to be sent inline — one SMTP hiccup lost them,
with no retry and no record. `lib/email-queue.ts` queues them; the raw key/token/code rides in
`notification_delivery.secret_payload`, **AES-256-GCM encrypted with `OUTBOX_SECRET_KEY`** (not in the
database; production must set it, in both backend and worker), and the worker erases it the moment the row
is `SENT`, `CANCELLED` or `DEAD_LETTER`, or once `secret_expires_at` passes (swept every round, which also
cancels the mail). `workers/render-system.ts` renders them and **cancels** any whose key, link or code is no
longer usable rather than mailing something dead. `notifyUsers()` returns the delivery ids and
`pg_notify('outbox_wakeup')`s on commit; the worker `LISTEN`s on its own `pg` connection (Prisma cannot), so an
OTP arrives in under a second and the 15 s poll is only the safety net. A 5xx at `RCPT TO`/`DATA` dead-letters
at once (`classifyDeliveryError()` in `lib/delivery-errors.ts`), and every failure is stored as a category
that the screens turn into a Thai reason saying who fixes it. Those system rows (`SYSTEM_EMAIL_TYPES`) are
written `READ` and kept out of the bell. **Anything that issues a key inside a transaction must queue its mail
after commit** — `ensureApproverAccount()` returns the raw key for exactly that; it used to send from inside
the transaction, even when the transaction then rolled back. The error digest is the one mail left outside
the outbox (its recipients are not accounts, and it must work with the database down). In dry-run the OTP and
links print in `docker compose logs delivery-worker`, no longer in `backend`.

**The outbox is also how two e-mails from one click are kept in order.** When the BDI officer
passes an organisation whose signatory has no active account, `ensureApproverAccount()` sends
the invitation inline (raw key) and the "ขอความเห็นชอบ" request used to go out inline right
after it — same second, and mail clients showed them in either order (feedback 2026-09-21). The
request now goes through `notifyUsers()` with `scheduledAt` set `SIGNATORY_REQUEST_DELAY_MS`
(one minute) later **only when an invitation was just issued**; an approver who already has an
account gets it at once. Waiting for the approver to activate instead was rejected: the home
page already tells them to approve the moment they log in, so a mail sent then says nothing.
`workers/render.ts` picks `sendSignatoryRequest()` by **recipient** (`destination` equals the
request's `approverEmail`), not by the open gate — an existing approver can close the gate
inside that minute, and the open-gate test would then hand them the BDI "รอลงนาม" mail. A
recall inside the minute cancels the mail on its own: the `PENDING` account is deleted and
`notification` / `notification_delivery` cascade from it. The approver also gets an in-app
notification out of this, which `sendSignatoryRequest()` alone never gave them.

Notifications need not be real time, so the bell fetches on page load and on navigation — there
is no polling loop, no websocket. Don't add one without a requirement.

**There is exactly one requirement, and one poller.** Since the BDI gates lost their assignee,
several officers can sit on the same request's detail page at once, so `frontend/lib/use-request-watch.ts`
asks `GET /:id/state` every 15 seconds while the tab is visible. What is stale on that screen is
not just news — it is a button offering an action that no longer exists. It stops on the terminal
statuses, stops while `document.hidden` (which also keeps a parked tab from holding the session
open against `SESSION_IDLE_SECONDS`), and is silent on error. **Never point it at `GET /:id`**: that
handler is ten to seventeen SELECTs, `/state` is three. Both compute `stateVersion` from the same
`stateVersionOf()`, so the page can tell "changed" from "same" without a second full fetch — and
if they ever disagree, a freshly loaded page announces a change that did not happen.
`P2024` (pool timeout) joined the Prisma error map when this landed, because the number of
concurrent requests now follows the number of open tabs.

**Two audiences per transition, and they must not overlap.** The dispatchers tell the *next*
actor what to do (`REQUEST_SUBMITTED` and friends) and `announceProgress()` in `lib/notify.ts`
tells the *organisation side* that the request moved (`REQUEST_PROGRESSED`). Before that
existed, the submitter heard nothing between submitting and being returned or approved, which
read as the request having vanished. `announceProgress()` drops the org approver from its
recipients when the new stage is theirs — they already get the direct "รอคุณลงนาม" mail, and two
messages about the same event in the same minute bury the one with the button. It returns the
`JourneyProgress` it computed so callers can hand it to emails they send inline instead of
recomputing.

**The specialist's opinion is a notification too, and it is the only one that moves nothing.**
`recordAdvisoryNote()` writes a closed `review_task` row and no gate changes, so the comment
branch of `POST /dataset-requests/:id/review` returned without telling anyone until 2026-09-13 —
the officer who *asked* for the opinion learnt of it only by having that request's page open when
`use-request-watch.ts` polled. The screen meanwhile claimed otherwise: one hardcoded toast line
("ระบบแจ้งผู้เกี่ยวข้องทางอีเมลและในระบบแล้ว") served all four buttons. It now notifies
`assigned_specialist_by` plus every `bdiOfficerIds()` with `SPECIALIST_COMMENTED`, through the
outbox like everything else — **not inline**, because `workers/render.ts` gained a branch for it
(sending inline *and* writing the row is what gave the specialist two copies of the assignment
mail; see the "Data specialist got Double notification email" card). The comment text rides in
`notification.message` so the mail tells the round it was created for, not whatever the
specialist has since edited it to, while the author's name is read fresh at send time like every
other fact in that worker. It is also the only thing on that path that writes an
`audit_event` (`SPECIALIST_COMMENT_RECORDED`).

`journeySummary()` counts the same thing for the home page: `advisory` is **requests, not
comments** — those sitting at `BDI_OFFICER_REVIEW` that already carry an opinion — so it falls
back to zero when the officer forwards or returns, and needs no read state. It asks
`ROLE_TASK_TYPES` whether the reader really holds that gate rather than reading `mineKeys`,
because `ADVISORY_NODE_KEYS` puts the specialist on that node too and would otherwise show them
a count of their own comments.

`docs/01-user-journey.md` §4.5 item 4 requires BDI officers to be told when the organisation
signs a dataset request; `sendDatasetPendingFinalCheck()` had been written for it but the
dispatcher had no `ORGANIZATION_APPROVAL` branch at all, so that stage opened in silence until
2026-08-29.

### Auth

Invite-only. There is no self-signup. The admin API (`/api/admin/*` except the log API) is reachable
two ways, both through **`requireAdmin`** in `middleware/auth.ts`:

- **`x-admin-token`** (shared secret) — Postman, the Journey A notebook, and bootstrapping the first
  administrator of a new deployment (`POST /api/admin/invitations {role: SYSTEM_ADMINISTRATOR}`).
  A request with the header, or with no session cookie at all, goes down this path exactly as it
  always has; a wrong token is a 401, never a fallback to the cookie.
- **A session holding `SYSTEM_ADMINISTRATOR`** — the **Admin Console** at `/console` (card "Admin
  Console", 2026-10-05; Phase 2 of the Notion "Admin Portal" page, whose Phase 1 was API-only).
  Every non-GET on this path must carry an `Origin` in `CORS_ORIGIN` or `APP_URL` (403
  `csrf_origin`): the cookie is `SameSite=lax`, every `*.thammasorn.org` host is the same site,
  and the multipart template upload has no CORS preflight to stop a plain form. Browsers always
  send `Origin` on those methods and the Next proxy forwards it, so real users never see this.

On the session path the server also refuses what the token path never could: an administrator
acting on their own account (409 `self_action` for suspend, deactivate, role removal, transfer,
identity, release-identity, session revoke), and `lastBdiHolder()` now guards role removal and
transfer as well as suspend/deactivate, so nobody can remove the last administrator or the last
BDI officer. `SYSTEM_ADMINISTRATOR` sees every registration request through the ordinary list and
detail endpoints (`seesAllRequests()` in `lib/roles.ts`) but closes no gate — it is not in
`TASK_TYPE_ROLES`. `seed:demo` creates `admin@bdi.or.th`. The log API stays token-only and
proxy-blocked; it has no screen, on purpose.

**The session cookie identifies the user and nothing else.** `requireAuth` re-reads roles and
organisation from the database on every request, because both change while a session is still
valid. Roles come from a join on `iam.user_role_assignment` filtered by `status = 'ACTIVE' AND
(effective_until IS NULL OR effective_until > now())`. Don't put roles or organisation back into
the cookie, and don't "optimise" this read away.

**The cookie holds an opaque random value, not a JWT.** It points at a row in `iam.session`,
which is what makes revocation possible at all; there is no `JWT_SECRET` any more
(`jsonwebtoken` stays, for ThaID's `id_token`). `lib/session.ts` owns the lifecycle. Two
expiries, both enforced: absolute (`SESSION_TTL_SECONDS`, 604800 = 7 days, not renewable) and idle
(`SESSION_IDLE_SECONDS`, 28800 = 8 hours, `last_seen_at` moves — written at most once a minute, not per
request). `issueSession()` revokes whatever session the caller arrived with, so logging in
always rotates the value. Every revocation writes an `audit_event` whose
`metadata_json.reason` says which of LOGOUT · LOGOUT_ALL · PASSWORD_CHANGED ·
ACCOUNT_SUSPENDED · ROTATED · EXPIRED it was. `PASSWORD_CHANGED` is written by
`POST /api/auth/password-reset` only; there is still no change-password-while-logged-in
endpoint. `docs/09-auth-tokens.md` §1.4 is the full account.

**A forgotten password is reset by the admin sending a link, never by the admin setting one**
(card "API ให้ system admin reset password ให้ user", 2026-09-18). `POST
/api/admin/users/password-reset` `{ email }` (admin token, `ACTIVE` accounts only — `PENDING`
has no password yet, and a suspended one would still not get in) issues a one-shot token in
`iam.password_reset_token`, HMAC'd with `ACTIVATION_KEY_SECRET` exactly like an activation key,
good for `PASSWORD_RESET_TTL_SECONDS` (3600), one usable per account (a reissue revokes the last),
and mails `/reset-password?token=…`. The response carries no token; the dry-run mailer prints
the link. `GET /api/auth/password-reset` checks the link and `POST` sets the password — same
`passwordSchema` + `confirmPassword` as `/activate` — burns the token and revokes **every**
session of the account, all in one transaction, and **does not issue a session**: the user goes
back to `/login` and through OTP, or the emailed link would be a way past the second factor.
`lib/password-reset.ts` owns the token. There is deliberately no self-service "forgot password"
form; the system is invite-only and the card says the admin starts it. `docs/09` §3.1.

Roles are rows in `iam.role`, not an enum. Two codes changed from the old model:
`BDI_APPROVER` → `BDI_FINAL_APPROVER` and `BDI_SPECIALIST` → `BDI_DATASET_SPECIALIST`; two are
new (`BDI_LEGAL_OFFICER`, `SYSTEM_ADMINISTRATOR`).

**Every role assignment carries an organisation, BDI staff included** — they belong to the BDI
organisation row, the same one their activation key has always pointed at. It was `NULL` until
2026-08-16, which meant the database could not answer "which organisation is this person in?"
for BDI staff.

The number of active `ORGANIZATION_USER` and `ORGANIZATION_APPROVER` an organisation may have is
enforced in `assignRole`, not by a database index: one of each before it is `ACTIVE` (the Excel's
rule), and after that the two **system settings** `organization_max_coordinators` /
`organization_max_approvers` (defaults 3 and 1, range 1–20, `/console` → ตั้งค่าระบบ, `roleSeatLimit()` in
`lib/iam.ts`) — one value for every organisation since 2026-11-10; the per-organisation columns and
`PUT /api/admin/organizations/:id/representative-limits` that came first are gone. `uq_active_org_scoped_role_assignment`
covered *every* role rather than those two, and only missed BDI staff because their
organisation was NULL and Postgres counts NULLs as distinct; giving them a real organisation
would have capped BDI at one officer in total. A partial index cannot express "these two roles"
because `role.id` is regenerated per database. **The BDI organisation is exempt from the rule** —
many officers per role is normal there. The trade-off is that concurrent writes no longer have
a database-level net; `assignRole` runs inside the activation transaction, which covers the
paths that exist.

**The rule refuses the newcomer; it no longer ejects the holder** (2026-09-13, card "แก้เรื่อง
invite org user เพิ่ม"). Until then `assignRole` revoked the previous holder, so inviting a second
officer into an organisation silently ejected the first when the second activated — an admin who
invited the wrong person had changed who runs the organisation without meaning to. Now
`roleSeatUsage()` in `lib/iam.ts` counts the people in an (organisation, role) — holders plus valid
invitations, once per person — and `roleSeatTaken()` / `pendingInvitationFor()` answer only when that
reaches the limit, so callers still ask the same two questions in the same order. `assignRole` throws
`RoleOccupiedError` when full, and every granting path checks first so it can answer 409 with a
holder's email and the way out: `POST /api/admin/invitations` (`role_occupied`), `resend`, `POST
/users/:id/roles`, `transfer` (all via `seatConflict()` in `admin-users.ts`), Journey B's
`approverConflict()`, and `GET /api/auth/invitation` / `POST /api/auth/activate` (the link is **not**
revoked — once a seat frees the same link works). A **pending invitation (ISSUED, unexpired) occupies
a seat too** (409 `invitation_pending` carrying the key id): the alternative was an invitee failing at
activation, days away from the admin who could fix it. **A suspended holder keeps the role and counts**
(2026-11-04). They used to leave the seat free and lose the role to whoever activated next, which
turned a temporary suspension into a removal nobody asked for, so `assignRole` replaces no one and
`announceRoleReplacement()` is gone; `ROLE_REPLACED_REASON` stays only to read old rows. `/api/auth/me` carries
`removedFromOrganization` so the home page can say what happened instead of inviting a
duplicate registration. `ORGANIZATION_APPROVER` cannot be invited directly until the organisation
is `ACTIVE` (409 `organization_not_active`): the first approver comes from Journey B, where the
name is printed on A0. And an `ACTIVE` organisation cannot open another registration request
(`POST /api/organizations` → 409 `organization_active`), because a second request naming a
different signatory was the other road to the same ejection. `DELETE /api/admin/invitations/:id`
counts only *usable* other keys when deciding whether the account may go — a `resend` leaves a
REVOKED predecessor behind, which used to pin the email and CID forever. The rule itself still
contradicts `docs/01-user-journey.md` §1.

**One user is one role** — settled 2026-09-03, and a different rule from the one above. Nothing
enforced it: `assignRole` caps *one holder per role per organisation*, `organizationClash()` in
`routes/admin-users.ts` caps *one organisation per account* and returns early for the BDI
organisation, so the operator of an organisation could take that same organisation's approver
role (same organisation, no clash) and one BDI officer could hold `BDI_OFFICER` +
`BDI_FINAL_APPROVER`. Roles here are approval gates (`TASK_TYPE_ROLES` in `lib/workflow.ts`),
so two roles means walking one request through two of its own gates — submit the registration
and then sign it at `ORGANIZATION_APPROVAL`, or review at step 2 and approve at step 4.
**BDI staff are not exempt this time**, which is the part that changes how the BDI team works.

It is enforced in `assignRole`, which every granting path runs through (activation, `POST
/api/admin/users/:id/roles`, `POST /users/:id/transfer`, Journey B's `ensureApproverAccount()`,
`seed:demo`); it throws `RoleConflictError` so a caller that skipped its own check gets a 409
rather than a 500 mid-transaction. It **refuses the newcomer** instead of revoking what is held
— the opposite of the rule above — because here the existing role belongs to the same person,
and dropping it silently would change their job with nobody asking. `transfer` is the intended
way to change one: it now revokes *every* assignment before granting (not just the source
organisation's, which would leave a BDI role behind for `assignRole` to trip over) and answers
`already_there` only when organisation **and** role both match, so it also covers a role change
within one organisation. `20260903120000_one_active_role_per_user` adds the net that this rule
*can* express as an index — `user_account_id where status = 'ACTIVE'`, no `role.id` to name —
for the concurrent writes the application layer cannot see.

Closing that rule alone would not have closed the hole. `POST /organizations/:id/review` let
anyone whose email matched `request.approverEmail` close `ORGANIZATION_APPROVAL` **without
holding the role at all**, and both detail views drew the button from the same email test; all
three now go by role only, which is safe because `ensureApproverAccount()` grants
`ORGANIZATION_APPROVER` when the gate opens. `approverConflict()` widened from "holds an
organisation-scoped role elsewhere" to "holds any other role", so the signatory email is
rejected at `POST /:id/submit` rather than days later at officer approval, and
`submitSchema` plus `frontend/lib/organization-form.ts` reject a signatory email equal to the
operator's own — the read-only contact email — while the form is still being filled.

**Every e-mail that names an account is stored lowercase, and every lookup assumes it.**
`emailSchema` lowercases, `user_account.email` is a case-sensitive `@unique`, and login,
`approverConflict()` and `recallRefusal()` all look the account up by the lowercased form. Until
2026-09-18 the draft schema of `PATCH /organizations/:id` stored `signatoryEmail` as typed, and
`ensureApproverAccount()` created the signatory's account from that raw snapshot — so a form
that said `Pattarasaya.kr+…` produced an account nobody could find: the signatory could not log
in with a password, and when the organisation resubmitted after a BDI return, `approverConflict()`
missed their account, passed no `exceptUserAccountId` to `roleSeatTaken()`, and reported the
signatory's own seat as taken by someone else (card "BUG ส่งชื่อ approver ไม่ได้", seen on
production). `draftEmailSchema` now lowercases at the draft, `ensureApproverAccount()` /
`approverConflict()` lowercase what they are handed, and
`20260918160000_lowercase_account_emails` rewrites the rows written before that (skipping an
account whose lowercase form would collide with another — that needs a person).

**Once the signatory has activated, their e-mail and CID belong to the account, not the form.**
`activatedApprover()` in `lib/iam.ts` (it was in `organizations.ts` until the admin
registration API needed the same answer) answers "ACTIVE account holding
`ORGANIZATION_APPROVER` for *this* organisation" — the role test matters, or a draft naming
another organisation's signatory would lock the very field the operator has to fix. When it
answers, `toApiShape()` prefers the account's `email`/`cid` over the snapshot and sends
`approverLocked`, and `PATCH /:id` writes the account's values over whatever the body carried,
silently, the same arrangement as `contactLocked` for section 3. The form only greys what the
API says; changing who the signatory is stays an administrator's job (`recallRefusal()` rule 4).

**That administrator's job is now an API** — `/api/admin/registrations`, card "Admin API for
registration" (2026-09-20), `routes/admin-registrations.ts`, admin token like every other
`/api/admin/*`. Six endpoints: two per journey, plus the two that only Journey C has.

```
PUT    /api/admin/registrations/organizations/:id        แก้ snapshot ของคำขอ
POST   /api/admin/registrations/organizations/:id/reset  พากลับไปเป็นฉบับร่าง
PUT    /api/admin/registrations/datasets/:id
POST   /api/admin/registrations/datasets/:id/reset
POST   /api/admin/registrations/datasets/:id/cancel      ปิดเรื่อง — แถวยังอยู่
DELETE /api/admin/registrations/datasets/:id             ลบออกจากระบบทั้งใบ
```

`:id` is the **request** id or its request number — an operator holds the number, never the
uuid. Every endpoint requires a `reason` of at least ten characters, the same rule
`/api/admin/users` follows and for the same reason: on the token path the admin token is not a
person, so `audit_event` can only say "the system did it" and the typed reason is the whole of the
provenance (on the console's session path the row names the administrator as well). It also reaches the organisation as the notification text.

**Reset closes the round; it does not delete it.** The active gate is closed `CANCELLED`
(`cancelActiveTask()`) rather than `RETURNED` — nobody reviewed anything — `submitted_at`,
`rejected_at` and `cancelled_at` are cleared so `deriveRequestStatus()` can answer `DRAFT`,
and every `review_task` row stays. `APPROVED` is refused (409 `already_approved`): its values
have already been copied out into the live `organization` / `dataset` rows, and rolling those
back is a different job. `DRAFT` is refused too — *unless* the call is `is_remove_approver` with
an activated approver still holding the seat, which is the one case where a draft request still
has work to do (and the previous reset's own response tells the operator to make that call).

**Cancel and delete are Journey C only, and they are the other half of the organisation's own
button.** `DELETE /api/dataset-requests/:id` always cancels now (card 2026-09-25) — including a
draft nobody ever submitted, which it used to hard-delete — because "it just disappeared" is not
an answer a registration system can give: after a hard delete only `audit_event` was left, and no
screen reads it. `requestStatusFor()` already answered `CANCELLED` whenever `cancelled` is true
regardless of `submitted_at`, so the existing machinery needed nothing. The organisation's button
still refuses `SUBMITTED` / `UNDER_REVIEW` with 409 (withdrawing while an officer is reading it
closes someone else's gate under their hand, settled 2026-09-23), and the 409 text now says
something true per status — `APPROVED` and `REJECTED` no longer claim BDI is still reading. The
price is that an empty draft opened by a slipped finger now stays in the list as a `CANCELLED`
row, which is what the delete button was added to prevent in the first place; the card accepted
that trade, and `DELETE` below is the only cleanup path left.

So the admin API carries the two things the organisation cannot do. **`POST …/cancel`** closes any
request that is not already `CANCELLED` or `APPROVED` — `DRAFT` and the in-flight ones included —
and `reset` is its inverse, because `DRAFT_RESET_COLUMNS` clears `cancelled_at`. `APPROVED` is
refused (409 `already_approved`, the same code as reset) for a sharper reason than reset's: the
request would read `CANCELLED` while the `dataset` row it produced stays live.

**`DELETE` is the only path in the system that removes a request row**, and it works on an
`APPROVED` one, which means it removes the derived `dataset` as well. Eight steps in one
transaction, ordered by the three `Restrict` FKs — `legal_acceptance` and `signature_confirmation`
both point at `review_task`, and `dataset.source_dataset_registration_request_id` points at the
request: `legal_acceptance` → `signature_confirmation` → `review_task` → `notification` →
`integration_operation` → `attachment` (soft-closed, not deleted) → `dataset` → the request. Four
of those are polymorphic with no FK at all; `dataset_metadata`, `dataset_registration_metadata`
and `notification_delivery` come along by cascade, and `created_dataset_id` nulls itself. The
notifications have to go or the bell keeps an entry whose link resolves to a 404, and the queued
DII operation has to go or the worker picks up a dataset that no longer exists. `audit_event` is
kept on purpose: `REQUEST_DELETED`, carrying the request number, the dataset codes and the storage
keys of every file that was detached, is the only evidence left — the same arrangement as
`INVITATION_DELETED`. Nobody is notified, because the notification would link to the request that
is about to stop existing.

**The approver seat has three outcomes, and which one you get depends on the account, not the
flag.** Not activated → `releaseApproverSeat()` (now `lib/approver-seat.ts`, shared with the
officer's "ยกเลิกผลการตรวจสอบ") revokes the invitation and deletes the `PENDING` account that was
pinning `email` and `cid`. Activated + default → **untouched**, so `activatedApprover()` still
answers and the form keeps both fields greyed, which is the card's "disable email and cid".
Activated + `is_remove_approver` → role revoked, sessions and keys revoked, account
`DEACTIVATED`; the seat frees itself, and `POST /api/admin/users/:id/reinvite` is the way back from a
mistaken call. The e-mail and CID
stay bound to the deactivated account on purpose — history has to stay readable. **The snapshot's
approver fields are never cleared** in any of the three: the card says enable the field, and
whoever fills it in next needs to see who it was.

`releaseApproverSeat()` takes `taskIds` rather than one `taskId` because the two callers want
different widths: the officer's recall unassigns only the gate it just closed, while a reset
throws the whole round away and must unassign every task of the request — otherwise a request
with no active gate leaves `assignedReviewTasks` non-zero and the `PENDING` account survives,
which is the exact trap that function exists to avoid.

**`PUT` goes past all three of the form's locks** (organisation code, the contact section, and
an activated approver's e-mail/CID) and works in **every** status, gates untouched — settled
2026-09-20. The dangerous one is the third: the request can end up naming one person while a
different account holds `ORGANIZATION_APPROVER` and will sign A0. That is allowed, and the
response carries `warnings` saying so. The warning asks `roleSeatTaken()`, **not**
`activatedApprover()`, because the latter looks the account up by the very field the `PUT` just
overwrote and would go silent in the one case worth warning about.

Two more things about `PUT` that were bugs before they were rules. Only keys present in the body
are written, so `sentOnly()` drops `undefined` before both the update and `diffFields()` —
`toRequestData()` returns every key, and diffing the raw result reports the whole form as changed
in `audit_event`. The address is a special case on top of that: `resolveAddressCodes()` returns
**null**, not `undefined`, for an address it was not given, so a body that never mentions the
address must have the three code columns removed explicitly or a one-field edit silently wipes
them. The admin edit schemas are also `.strict()`, unlike the form's — a script that mistypes a
field name must get a 400, not a 200 that changed nothing.

**Removing a coordinator cancels the organisation's open registration request** (Admin Action Effect ›
Issue 20261109-01 — BDI's answer to the question card 261101-01 left open: a request submitted by the old
coordinator must not walk on to an agreement naming them). `deactivate`, `DELETE /users/:id/roles/:id` on an
`ORGANIZATION_USER` assignment, and `transfer` out of that seat (to another organisation, or to approver in the
same one) all call `cancelOpenRegistrations()` inside their own transaction, for every organisation the account
was coordinator of — read **before** the roles are revoked. "Open" is `DRAFT` · `SUBMITTED` · `UNDER_REVIEW` ·
`RETURNED` (`OPEN_REGISTRATION_STATUSES`), the same set `POST /api/organizations` treats as in flight, so the
next coordinator can start a new request at once. It locks the request rows `FOR UPDATE` before reading their
status, so a submit or approval writing the row commits first and is seen. Each request goes through
`cancelOrganizationRequest()` in `lib/organization-request-cancel.ts`, which the admin `…/cancel` endpoint now
calls too — one effect, two causes, told apart by `cancelled_via` (`ADMIN_API` vs `ADMIN_COORDINATOR_CHANGE`,
plus `coordinator_change` and `coordinator_user_account_id`). The coordinator-change notice also goes to the
organisation's activated approvers, because usually no coordinator is left to tell and the approver may be
about to sign. Not triggered by suspend (the role stays) or by the representative change request (`ACTIVE`
organisations only, which have no registration in flight); dataset requests are untouched. Before
`ACTIVE` there is one coordinator seat and a newcomer's invitation occupies it, so removal is always the
moment the change happens. `GET /users/:id` returns `openRegistrations` so the console's three dialogs name
the requests before the click, and the three commands answer `registrationsCancelled`.

**A request reset to `DRAFT` shows step 1 again**, which took a third clause in
`lib/journey-steps.ts`: a cleared round is recognised by a `RETURNED` row, by
`phase === "WAITING_REVISION"`, and by `phase === "DRAFT"`. A reset leaves no `RETURNED` row
(the gate is `CANCELLED`) and the phase is `DRAFT`, so gates that had passed stayed green on a
request that had not even been submitted. A draft has no counted round by definition, so the
clause cannot be wrong for an ordinary draft, which has no rows to judge. It was not enough on
its own, though: after the resubmission the phase is `IN_PROGRESS` again, so since 2026-10-29
the `CANCELLED` row itself counts as the void (see "A gate whose round was thrown away" above).

`Invitation` is replaced by `iam.activation_key`, following the lifecycle in that sheet: create
the `user_account` as `PENDING` first, then issue a key for (account, organisation, role).
The key is hashed with **HMAC-SHA-256** (`ACTIVATION_KEY_SECRET`), not bare SHA-256, so a
database leak alone cannot produce a usable key. `organization_id` is NOT NULL there, which is
why BDI itself is a row in `organization.organization` (`lib/system.ts`).

Activation is ThaID-first and has no email-OTP variant. `POST /api/auth/thaid/start` →
the user verifies on ThaID → `POST /api/auth/thaid/callback` compares the `pid` claim with
`user_account.cid` → `POST /api/auth/activate` sets the password and flips the account to
`ACTIVE`, creates the role assignment and marks the key `USED`, all in one transaction.
**`password_hash` and `iam.otp_code` are deliberate additions not present in the Excel**;
they now carry the password + OTP login path, not activation.

An admin can create the organization before anyone registers
(`POST /api/admin/organizations`) and bind it to the invitation with `organizationId`.
Only `organization_code` and `name_th` are required there — the two columns the database
itself makes NOT NULL — and the code is supplied, not generated. When that user starts
registering, `POST /api/organizations` opens the draft **against their existing
organization** and copies its columns into the request snapshot; it no longer creates a
second organization. It also looks for an in-flight request by organization, not just by
`created_by`, so the second person invited into the same organization edits the same
request rather than starting a rival one. `docs/10-admin-prefill-organization.md` has the
decisions behind it.

`POST /api/admin/invitations` therefore **requires `cid`** for every role. The whole flow
rests on comparing against a CID recorded when the account was created — a CID the user
typed themselves would prove nothing.

**One national ID is one account** — `iam.user_account.cid` is `@unique`. The Excel never said
so; the constraint was found in `main`'s database, added by hand and present in no migration,
which is why `main` answered 500 (an uncaught P2002) on an invitation whose CID was already
taken while every fresh checkout answered 201 and made a second account. Settled on
2026-08-17 in favour of keeping the rule, so `20260817153500_user_account_cid_unique` drops
the hand-made constraint and recreates it as Prisma's own — every database now agrees. Two
paths have to say so in words rather than letting the constraint fire: `POST
/api/admin/invitations` answers 409 `cid_exists` naming the address that holds the number, and
`ensureApproverAccount()` in `organizations.ts` answers 409 `approver_cid_exists`, because a
signatory's CID only collides at **officer approval** — several screens and days away from the
form where it was typed, so the message has to say which account and what to change.

Because both `email` and `cid` are unique, a mistyped invitation used to leave both values
locked to a `PENDING` account for good — `revoke` only kills the key, and the account keeps the
pair. `DELETE /api/admin/invitations/:id` is the way out: it removes the key, and the account
too when that account exists only because of this invitation (still `PENDING`, no other key, no
role, no assigned review task, no signature or legal acceptance), along with the placeholder
organization and untouched draft an organization-less invitation had created. Anything else and
it removes the invitation only, saying which of those held the account back. An `ACTIVE`
account answers 409 — deleting a working account is not "removing an invitation". The
`INVITATION_DELETED` audit event carries the email, CID and role, because after the delete it
is the only record that the invitation ever existed. `docs/09-auth-tokens.md` §2.1 has the
table.

**A deactivated person who comes back is invited back into the same account, through ThaID**
(Admin Action Effect › Issue "เชิญคนที่เคยยุติไปแล้วกลับมา", 2026-10-31). The case: an officer moves
agency, the old agency's account is deactivated and its shared mailbox released to the new hire,
and the CID is still on the old account — so `POST /api/admin/invitations` answers 409
`cid_deactivated` (name, former organisation, `userAccountId`) instead of the old `cid_exists`
advice to resend or delete, neither of which applies to a deactivated account. It reads the e-mail
**and** the CID before answering: the person's own unreleased e-mail used to report "อีเมลนี้มี
คำเชิญค้างอยู่แล้ว". `POST /api/admin/users/:id/reinvite` `{email, role, organizationId?, reason}`
sets the new e-mail and `account_type`, revokes every usable key of the account, and issues a key
for the new (organisation, role) — the account **stays `DEACTIVATED`**, so neither login nor a
password reset opens it. The normal link does: ThaID must match the old CID, `POST
/api/auth/activate` takes non-ACTIVE accounts, and `completeActivation()` now clears
`deactivated_at` and the suspension columns. **It is the only way back**: `reactivate`, which asked
nobody, was removed on 2026-11-04 for every account, BDI staff included. `release-identity` answers
409 `reinvite_pending` while an invite-back is waiting; `resend` refuses a key issued before `deactivated_at` (`account_deactivated`) and any key of a
`SUSPENDED` account (`account_suspended`); and
`DELETE /api/admin/invitations/:id` never deletes an account that was ever activated. The
destination checks live in `invitationTarget()` (`lib/invitation-target.ts`), shared by both
routes. In the console, `InviteDialog` turns the 409 into a second step (`ActionDialog`'s
`onConfirm` may return `false` to stay open), and a deactivated account's page has "เชิญกลับเข้ามา".
`docs/09` §2.2.

**Once an account has activated, the console cannot change its e-mail or CID** (Admin Action Effect › Issue
"ปิดการแก้ไข email และบัตรประชาชน ใน admin console หลังจาก user เปิดใช้งานแล้ว", 2026-11-09). Activation proved both — the
link reached that mailbox, ThaID matched that CID — so `POST /api/admin/users/:id/identity` answers 409 `identity_locked` on
the **session path** whenever `activatedAt` is set (it is never cleared, so a deactivated account stays locked), and the
user page drops "เปลี่ยนอีเมลหรือเลขบัตร" for such accounts and says why in its place. The button stays for never-activated
accounts, where it fixes a mistyped invitation. A mailbox that really changed goes deactivate → invite back, which proves the
new address and the old CID again. **The `x-admin-token` path still writes**, with `warnings` and `after_activation: true` in
the audit metadata — the same "the token goes past the screen's lock" arrangement as `PUT /api/admin/registrations/*`, kept
because the testers' manual (`docs/12` §4) still needs a seeded account's e-mail swapped for a real one while ThaID cannot
return to the public domain.

**An organisation changes its own representatives through a change request** (card "คำขอเปลี่ยนแปลงผู้แทนหน่วยงาน",
2026-11-04; `routes/representative-changes.ts`, `lib/representative-change.ts`, screens under `/representatives`). One request
removes and adds coordinators and approvers, one `BDI_OFFICER_REVIEW` gate decides it, and the system does the rest. It has its
own status enum (`RepresentativeChangeStatus`) because `RequestStatus` has no `PROCESSING`, and the transition writes it beside the
`review_task` rather than through `deriveRequestStatus()`. **Headcounts and account states are checked once, when the officer
confirms**, by `evaluateChangeRequest()` — the same function the review page shows, so the screen and the server cannot disagree —
inside the transaction that does the work, with the organisation row `FOR UPDATE`. That lock is why an organisation may have several
open requests: each confirmation counts live data, so two pressed together cannot both pass on one number. The organisation can
submit an out-of-range request; only roles the request changes are checked, and a role already over a lowered limit may move closer
while still over. **The form never looks an account up by national ID**, so a coordinator cannot learn whether someone has an
account or is suspended; `review` in the detail payload exists only for BDI, and added people's national IDs are masked to the
organisation after submit. **The headcount table ("จำนวนหลังดำเนินการ") is shown to both sides** (card "แสดงตารางผลกระทบต่อจำนวนใน
คำขอเปลี่ยนแปลงแปลงผู้แทนหน่วยงาน", 2026-11-29): its numbers are the roster header's, so nothing leaks. An open request computes it live
(`computeHeadcount()`); a closed one reads `headcount_snapshot_json`, written by confirm (the officer's own `evaluation.headcount`, under the
lock), reject and cancel — after confirmation a recount would treat the added people as current and the removed as gone. A request closed
before the column has `null` and shows no table. The form's table updates on every pick and keystroke from `previewHeadcount()` in
`frontend/lib/representatives.ts`, a **deliberate copy** of `computeHeadcount()` and `overLimitRemedy()` fed by the roster call the form already
makes; the preview page and everything after it show the server's numbers. Out-of-range is a warning on screen, never a submit gate.
A removal deactivates the account (same effect as `POST /:id/deactivate`), or revokes the key of someone
still invited. Every addition ends in an invitation through ThaID, in one of three shapes: a new `PENDING` account, a `PENDING`
account with a dead invitation reused and overwritten from the request, or the invite-back of a `DEACTIVATED` one. Anything else
(`ACTIVE`, `SUSPENDED`, a valid invitation, a clashing e-mail) blocks confirmation with the reason. Invitations are queued after commit
(the outbox retries the sending), so `PROCESSING_FAILED` now means queueing itself failed and `POST /:id/retry` redoes only those items; a request stuck in `PROCESSING` over two minutes
can be retried too. `isChangeRequestKey()` makes activation skip the seat check for those keys, because the count was already made
and an administrator may lower the limit afterwards. Administrators act through `/api/admin/representative-changes`, the same
handlers with `adminActorId()`; `seed:demo` must delete these tables first, because a removal row points at `user_role_assignment`
with `Restrict`. Replacing the only person in a role when the successor uses the same e-mail cannot be done here, because the old
person still holds the address at confirmation and removing them first would leave zero: an administrator does it in the console.

**The roster's "ดูรายละเอียด" button (was "view detail") shows that person's invitation history** (card feedback_261126_01, 2026-11-29). It is fetched when the
dialog opens, from `GET /api/representative-changes/representatives/:userAccountId/invitations` — keys of **that organisation in the
two representative roles only**, so an organisation never sees invitations the same person got elsewhere (a coordinator's own session
decides the organisation; BDI must pass `organizationId`). Each key carries its latest invitation e-mail (`latestBySubject()`, the
same chip as the console's user page) and no `revokedReason`, which is BDI staff's free text. `seed:demo` issues no keys, so its
holders show "ไม่มีประวัติคำเชิญ".

**Only `reinstate` lifts a suspension.** `completeActivation()` clears the suspension columns, which
the invite-back needs, so until 2026-11-04 a link was enough to lift one: `resend` works on any key,
used ones included, and activation refused only `ACTIVE`. The person completed ThaID and came back
`ACTIVE`, with the key's role even if it had been removed. Reproduced on a dev checkout. `resend` now
refuses `SUSPENDED` (`account_suspended`), and `refuseSuspendedInvitation()` in `routes/auth.ts` refuses
it at `GET /invitation`, `thaid/start` and `activate` as the last net, for keys already issued and any
path added later. The key is not revoked. A signatory who is suspended stops at the officer's gate (409
`approver_suspended` from `ensureApproverAccount()`, the transaction rolls back): a key would be useless,
and useless again after `reinstate`. Once reinstated, pressing the button again grants the role directly. It is deliberately not in `approverConflict()`, which
also answers the organisation at submit, and another person's account status is not theirs to read.

**An invitation about to expire gets one reminder, with no link in it** (card "อีเมลเตือนก่อนคำเชิญหมดอายุ (ตั้งจำนวนวันได้ใน
admin)", 2026-11-03). `workers/invitation-reminders.ts` is a loop in the delivery-worker, every 15 minutes: it claims `ISSUED` keys
expiring within `invitation_reminder_days` with one `UPDATE … WHERE reminded_at IS NULL … SKIP LOCKED RETURNING`, skips keys whose
whole life is shorter than N (they would be reminded the moment they were issued) and keys of a frozen organisation (left unclaimed,
so reactivation before expiry still gets them a reminder), and queues the mail through `notifyUsers()` — **not inline**: the mail
holds no secret, so it gets the outbox's retry for free, and `render.ts` rebuilds it from the key at send time and returns
`{ cancelled }` (delivery `CANCELLED`) when the key is no longer pending. The mail cannot carry a link — only the key's HMAC is
stored — and issuing a new key would extend the invitation silently, so it prints the invitation's subject
(the subject of the invitation template version that was live at the key's `issued_at` — `contentAt()` in `lib/email/store.ts`,
since 2026-11-08 the administrator can change it) and its send time for the recipient to search by. The
in-app row is written `READ` (`notifyUsers({ read: true })`): it exists to carry the outbox for someone who cannot log in yet. N is
the first **system setting**: `administration.system_setting` (key/JSON value, a row only once someone sets it), declared with its
range and default in `SYSTEM_SETTINGS` in `lib/system-settings.ts` — add a setting there and `/console/settings` (the new
"ตั้งค่าระบบ" nav group, `requireAdmin`, not the legal officer) draws it with no frontend change. Read on every use, no cache, so a
change reaches the worker on its next round. `docs/09` §2.3.

**The activation form starts from what is already known, and the name is not the user's to
type.** `GET /api/auth/invitation` returns a `profile` (prefix, first name, last name, phone)
read off the `iam.user_account` row the invitation points at, plus a `profileLocked` flag per
name field. It matters most for the organisation approver: the officer typed that person's name
and telephone into the registration form days earlier, and `ensureApproverAccount()` wrote them
onto the PENDING account — making them retype it invited a mismatch with the registration they
are about to sign.

**The ThaID callback writes the card's claims onto the account**, rather than handing them to
the browser to send back at the end. That is what makes "prefilled from ThaID, and the user may
not change it" enforceable: `POST /api/auth/activate` takes each name field from the account
whenever the account has one and **silently ignores the body's copy**, so `readOnly` on the
screen is the display of a server-side rule, not the rule itself. `lockedProfile()` in
`routes/auth.ts` is the one place that decides, and both endpoints call it. A field the system
has no value for stays editable and required — the prefix is the ordinary case, since ThaID
sends no `title` claim. A locked prefix renders as a read-only input rather than a `<select>`,
which also retired the old `PREFIXES` filter: an imported value like `นายแพทย์` used to leave
the dropdown blank and submit empty without showing anyone.

**A telephone number is two fields: the number and its extension.** Every `*phone*` column has
a `*_extension` sibling (`iam.user_account.phone_number_extension`,
`organization.phone_extension`, and the three snapshot columns on the registration request),
added 2026-09-18 for the card "Field เบอร์โทร ให้เพิ่ม ต่อ-1232 ของเบอร์โทรศัพท์". Government
numbers are switchboard numbers, and `phoneSchema` only accepts 9–10 digits, so before this the
extension had nowhere to go. `phoneExtensionSchema` in `lib/validation.ts` is the one rule —
digits only, at most 10, blank means none — mirrored in `frontend/lib/organization-form.ts`
like every other form rule. Three things about it are easy to get wrong: it maps `""` to `null`
so the column never holds an empty string, but leaves an **absent** key `undefined`, because a
partial `PATCH` must not clear everyone's extension; the org form therefore sends the extension
fields even when empty (`SENT_WHEN_EMPTY`), since "blank" is an answer there, not "untouched";
and on the registration form the contact person's extension is **locked together with the
phone** (`contactFromAccount()` puts it outside `providedOnly()`), because "this number has no
extension" is a fact about the account too, and it cannot be told apart from "not set". The
extension travels wherever the phone is copied — `ensureApproverAccount()`, the master copy at
final approval — and reaches documents as its own `*.phoneExtension` variable rather than being
glued onto `*.phone`, so a template printing a number today does not change when someone adds
an extension.

**Password rules are a table, in two mirrored files.** `PASSWORD_RULES` in
`backend/src/lib/validation.ts` (twelve characters, upper, lower, digit, symbol — the 2026-09-06
card) is copied into `frontend/lib/password.ts` for the same reason `organization-form.ts` is a
copy: the checklist under the field ticks itself as you type, which a round trip per keystroke
cannot do. Rules are data rather than chained `.refine()` calls so that one submission names
*every* missing requirement instead of the first. The activation form's second password field is
checked on both sides — `confirmPassword` is part of `activateSchema`, not a browser nicety.

Activation does **not** touch `organization.status`. An organisation goes `ACTIVE` only when
its registration request clears `BDI_FINAL_APPROVAL` (Journey B). The Notion card §2.5 says
otherwise; that was raised and settled on 2026-08-13 in favour of Journey B.

**A `SUSPENDED` or `INACTIVE` organisation is frozen** (Admin Action Effect › Issue "ระงับหน่วยงาน",
2026-10-31; `lib/organization-freeze.ts`). Until then suspend changed the status and nothing else, so a
request already in flight walked every gate and the final approval set the organisation back to `ACTIVE`
with no administrator involved (observation P-03). Now every user-facing route that moves or edits a
request of that organisation answers 409 `organization_frozen` with the banner's sentence: PATCH,
attachments, generate-form, submit, every `review` action (recall and the specialist's comment
included), assign, the organisation's own cancel, invitation and activation (`GET /invitation`,
`thaid/start`, `activate` — the key is **not** revoked, so the link works again after reactivation),
and admin invitation/resend/role grant/transfer *into* it. Nothing is reverted or closed when the
status changes; reactivating resumes every request at the gate it was at. **The administrator's way
out is deliberately not frozen**: `/api/admin/registrations/*` reset/cancel/PUT/DELETE, suspending or
deactivating members, and the status routes. That is why the guard sits in each route and not in
`openTask()` / `completeTask()` / `cancelActiveTask()`, which `revertStrandedWork()` and the reset share.
Inside a transaction `assertOrganizationOperable()` reads the row `FOR SHARE`, so a concurrent suspend
waits for the approval to commit; the final approval also writes `ACTIVE` with an `updateMany` that
excludes frozen statuses, and `materialiseDataset()` checks again. `index.ts` maps that one
`WorkflowError` code to 409 so the two submit handlers need no try/catch of their own. `stateVersionOf()`
takes the organisation's status as a **required** third argument (a caller that left it out would
compute a different version from its twin forever), so an open detail page reloads when a suspension
lands, and `/state` returns `organizationStatus` so the notice can say what happened. The delivery worker
cancels (`DeliveryStatus.CANCELLED`, `ORGANIZATION_FROZEN`) mail queued **before** the freeze and still
sends what came after it, which is mostly the administrator's own clean-up. The frontend mirrors it with
`isOrganizationFrozen()` in `lib/status.ts` and `OrganizationFrozenNotice`: no action buttons, edit and
preview pages redirect to the detail page, and the datasets menu stays **open** so members can still read
their requests. Approved datasets are untouched.

### The specialist's Jira card — `lib/jira*.ts`, `workers/jira.ts`

Card "[Enhance] JIRA integration" (2026-11-08), `docs/24-jira-integration.md`. When Jira is switched on in
`/console → ตั้งค่าระบบ → Jira`, assigning a specialist creates a card, changing the specialist reassigns it, the card
reaching **Done** copies every comment into the timeline as one specialist opinion (`BDI_INTERNAL`, `SPECIALIST_COMMENTED`
to the officers), and anything that moves the request away from the officer before Done — forward, return, reject,
withdrawing the specialist, an admin reset/cancel/delete — comments on the card and moves it to **Archived**. The review
stays advisory; the officer's three confirm dialogs and the withdraw dialog only *warn* while a card is open.

**Routes never call Jira.** `jiraOnAssign()` / `endJiraLinks()` write rows in `integration.integration_operation`
(`integration_type JIRA`, payload in `request_payload_json`, no secrets) inside the action's own transaction, and the
delivery-worker sends them in order per request — the claim query only takes the first unfinished job of each request, so a
`DEAD_LETTER` blocks the jobs behind it until the admin presses ลองอีกครั้ง. `integration.jira_issue_link` (one row per card)
changes state **in our transaction**, never after Jira answers: the Done poller reads `OPEN` rows only, and both "Done"
and "moved on" flip the row with a conditional `updateMany`, so a comment copied after the officer moved on cannot happen.

Credentials live in the `jira_config` row of `administration.system_setting`, the token AES-256-GCM-encrypted under a key
derived from `ACTIVATION_KEY_SECRET` (change that secret and the token must be re-entered); the API returns only
`tokenSet`. **A wrong token is not always a 401** — Jira runs the call anonymously and answers 400 "project not found";
`jira-client.ts` reads `x-seraph-loginreason: AUTHENTICATED_FAILED` first. Auth failures stop all Jira jobs
(`jira_status.authFailedAt`) until new credentials are saved, which requeues them. The assignee is looked up with
`user/assignable/search?project=` — `user/search` finds nobody by e-mail with the `jira-vela` account. The Done poller runs on a
**cron schedule** (`syncCron` in `jira_config`, `lib/jira-schedule.ts`, card "[Enhance] Jira sync schedule เป็น cron" 2026-11-10),
always in **Asia/Bangkok**, and at most once a minute: a 6-field expression must have a single number in its seconds field.

### One person, one name — `lib/person-name.ts`

**Nothing reads `iam.user_account.display_name` to put a name on a screen any more.**
`fullNameTh()` composes it from `prefix_th` + `firstname_th` + `lastname_th`, space-separated
(`นาย สมชาย ใจดี`) — the form the agreement templates have always used, so there is now one
shape rather than two. `legal-values.ts` no longer has a name builder of its own; it calls this.
A prefix on its own does not count as a name, or an account with only `prefix_th` would be
called `นาย`. Every place that shows a person —
the timeline actor, the approval stamp, the signature written into A0, the navbar, both list
tables, the notification e-mails — goes through it. `frontend/lib/types.ts`'s `fullName()` and
`sessionUserName()` are the deliberate frontend copies, in the same sense as
`lib/dataset-form.ts`; they must give the same answer.

The column still exists because admin user search reads it, and every write goes through the
same helper, so it cannot drift again. `npm run backfill:display-name` rewrites it for an
existing database (`-- --write` to commit; it prints the diff first) and **skips the SYSTEM
account**, whose name is the literal word `ระบบ` and has no Thai name fields by design.

An account with no Thai name gets an **empty** display name, never its e-mail address: that
fallback is how an e-mail address reached a signature block. Three callers pick their own
fallback and say so in a comment — the signature block and the navbar fall back to the e-mail
because they must render something, and `audit.ts` does because a log entry has to identify a
person and is never shown on screen. Everyone who has activated has a full Thai name
(`POST /api/auth/activate` requires it, and ThaID supplies it), so an empty name means an
account that cannot act yet.

Until 2026-09-06 the navbar composed `firstName + lastName` while stamps composed
`prefix + firstName + lastName`, so the same person was "สุรชัย ปกครองดี" in the header and
"นาย สุรชัย ปกครองดี" on the document they had just signed. (The prefix was briefly glued to
the given name on 2026-09-06 before BDI asked for the space back the same day; the templates
had been spacing it all along.)

### ThaID

`lib/thaid.ts` talks to DOPA (authorize URL, token exchange, ES256 id_token verification
against their JWKS, revoke); `lib/thaid-flow.ts` keeps the in-flight state. Both the OAuth
`state` and the "identity verified" receipt live in `integration.integration_operation`
(`THAID` / `VERIFY_IDENTITY` for activation, `AUTHENTICATE` for login) rather than a new
table — the sheet already designates that table for this, and every attempt, including the
failures, lands in it for free.

The raw activation key is never sent to ThaID and never stored: the callback finds its way
back through `subject_id`, which is the `activation_key` row id.

Every authorization request carries a random `nonce` alongside `state`, stored in
`integration_operation.request_nonce` and compared against the `id_token` claim. A **mismatch**
is always rejected; a **missing** claim only warns, because it is not yet confirmed that DOPA
echoes `nonce` back — `THAID_REQUIRE_NONCE=true` turns that into a rejection once it is. Neither
case revokes the activation key, for the same reason `cid_unavailable` doesn't. Tokens are
revoked on the way out with `token_type_hint`, refresh token included when one comes back.
PKCE is not implemented: it needs an answer from DOPA first.

A CID mismatch is not just a rejection — §2.4 of the card requires the key to be `REVOKED`
and the attempt logged (`IDENTITY_VERIFICATION_FAILED` with `failure_reason: CID_MISMATCH`),
so a wrong card cannot be retried against the same link.

**There is no mock mode.** Every deployment talks to DOPA for real; one without client
credentials answers 501 `not_configured` at `POST /api/auth/thaid/start` rather than waving
the user through. A previous `THAID_MOCK` did the latter and was removed — a switch that
turns identity verification into a button is not something to leave lying in a repo.

`THAID_SCOPE` defaults to `openid pid given_name family_name given_name_en family_name_en`
(set 2026-08-24 from the Enhance card; it used to also ask for `title` `middle_name` `name`
`name_en`). **DOPA granted this project's client the `pid` scope**, found by probing on
2026-09-02, so the default now works as written and `main` runs `THAID_USE_PID=true`. There is
no `title` claim, so the activation form fills first and last name from the card and leaves the
prefix for the user to choose; `toIdentity()` still reads `title` / `name` / `name_en` in case
DOPA sends them unasked.

`THAID_USE_PID` chooses **which claim the CID is read from** — `pid` (the manual's answer,
needs the `pid` scope) or `sub`. It is not a switch that disables the check: the comparison
against `user_account.cid` runs either way, and a mismatch revokes the key either way. It was
written when the `pid` scope was refused; it stays as the way back if `pid` does not actually
arrive in an id_token, since `sub` comes back as the 13-digit national ID. Changing it needs
only a backend restart, never a rebuild.

Whichever claim it reads, the value must pass the national-ID checksum before it counts
(`toIdentity()` in `lib/thaid.ts`). A claim that is missing or opaque yields 502
`cid_unavailable` and **does not** revoke the activation key — an unreadable CID means our
configuration is wrong, not that the user presented the wrong card, and their link must not
be destroyed for our mistake. `docs/07-thaid-integration.md` §4.2 has the full table.

### Email

`backend/src/lib/mail.ts`. With `SMTP_USER` unset the mailer prints the body, the invite link
and the OTP to stdout instead of sending — that is the normal way to exercise the flows.
Templates are table-based with inline styles because Gmail and Outlook strip `<style>`.

**The wording is not in `mail.ts` any more** (card "[New Feature] Admin Email Template Edit", 2026-11-08,
`docs/24-email-templates.md`). Every `send*` builds an `EmailContext` (raw variable values, system blocks, the button's URL) in
a `*Context()` function and `composeEmail()` renders it with the **published** version of that template plus the editable
`layout` shell, read from `administration.email_template_version` on every send. No row means version 1, the default wording in
`lib/email/catalogue.ts`, so a template nobody edited follows code changes and one BDI edited does not. Variables are always
HTML-escaped; only `{{block.*}}` emits HTML. A stored version that fails to render falls back to the default and is captured,
never dropped. To add a template or a variable: `catalogue.ts` + the `*Context()` in `mail.ts` + `lib/email/samples.ts`
(preview and test send build through the same `*Context()` with fake data). `sendRaw()` and the error digest stay on the
code-default shell and never touch the database. Change the dry-run OTP regex in `send()` and `otpBlock()` together.

The error digest (`workers/error-alerts.ts`, on only when `ERROR_ALERT_EMAILS` is set, worker
only) is the one mail that is neither inline nor outbox: its recipients are not accounts, and
`notification_delivery.recipient_user_id` is NOT NULL. It runs in its own loop in the
delivery-worker, never inside the outbox `tick()`, and sends one message per recipient at a time
through `sendRaw(…, {timeoutMs: 30_000})`. That is a hard 30 s per message: `sendWithDeadline()` in
`lib/mail.ts` opens the socket itself (nodemailer's `getSocket`) and destroys it at the deadline.
nodemailer's own timeouts only bound *silence* (10 s to greet, 20 s mid-conversation), so a server
that answers every 19 s kept a send alive for minutes. A `Promise.race` gives up waiting without
closing anything, and `close()` on a non-pooled transport does not touch a send in flight either.
A send that hits the deadline ends that recipient's attempt, not the round: the next recipient is
tried, the round as a whole stops starting sends after 90 s (`ROUND_BUDGET_MS`), and a recipient
that was slow or still owed mail last time is tried last. **Nothing owed holds back a new digest,
because the two clocks are separate.** A new digest goes out at most once per 15 minutes, counted
from `lastDigestAt`, which only a round carrying a new digest moves. A digest someone is still owed
is resent on its own at most once per 15 minutes *per recipient*, counted from that recipient's last
attempt (`triedAt`). So a recipient gets at most two mails in any 15 minutes, and a fatal, crash
loop or over-quota that arrives just after a resend still goes out on the next minute's tick, to
everyone. Whoever a digest did not reach (timed out, a temporary failure, or not tried before the
budget ran out) is kept in `pending` under an HMAC of the address (`LOG_HASH_KEY`; without it a
per-process key, so pending is forgotten on restart), and that digest's text is appended to the same
recipient's next new digest — or resent alone, marked "ส่งช้า", when their resend is due and there
is nothing new. At most three digests are kept, none older than six hours. Until 2026-10-01 a late
digest went out as its own mail *before* the new one and a round stopped at the first slow send, so
one mailbox that was always slow held back every new alert (fatal, crash loop, over-quota) for every
recipient for six hours, and one that kept failing temporarily got four mails in one slot. The first
fix (`ea9ccbb`) still let a resend-only round move `lastDigestAt`, so one owed recipient delayed every
new fatal, for everyone, by up to 15 minutes, every slot for six hours. **Only a 5xx answering
`RCPT TO` or `DATA` is permanent** (no such mailbox, message refused): it is not retried, the owed
digests it drops are logged, and `lastError` says so. Every other failure is retried, including a
5xx at login (530/535 after the sending account's password changes) or at `MAIL FROM`, since those
are our configuration, not the recipient; until the same fix every 5xx dropped the owed digests
silently. A digest's issues count as alerted once it reaches one recipient; if it reaches nobody they
do not, the next digest is composed afresh, and `lastError` on `/status` says so, as it says who is
owed mail or slow. `lastError` is recomposed on every tick from the last round's facts (`lastRound`) and
what is still owed, not only when something is sent: a due round that finds nothing left to compose,
re-enabling, and switching alerting off all clear the "composed afresh" claim. Until 2026-10-01 it
changed only on a send, so after a round that reached nobody, then off and on again, `/status` kept
promising a recomposition that `enabledAt` had already ruled out. The SMTP server is Office 365, which takes about three connections. At most one
digest per 15 minutes and one alert per issue per 6 hours unless it regressed. A regression alerts
only an issue that would alert anyway (level error or fatal, or a sustained route-answered 5xx);
`browser:chunk-load` and `…:log_access_disabled` never alert. Browser issues, which anyone can
create, are held to five per six hours across digests and go into the mail without their message
text. Its state lives in `relay_state` `_id: "error_alerts"`, so a restart does not resend;
`GET /api/admin/logs/status` shows whether the worker last said it was on. The loop writes
`checkedAt` every minute and before each send, so a `checkedAt` older than three minutes means it is
not running. In dry-run it prints the whole digest to `docker compose logs delivery-worker`.

### PDF — every document comes from a .docx template

**Nothing in the system draws a PDF in code any more.** `lib/pdf.ts` and the `pdfkit`
dependency are gone: Journey B's agreement (A0–A3) and Journey C's dataset form (A4) both come
from `.docx` templates rendered by LibreOffice through the `gotenberg` service. The two journeys
mirror each other file for file — `lib/organization-agreement.ts` / `lib/dataset-document.ts`,
`lib/legal-values.ts` / `lib/dataset-values.ts`.

**A4 has tick boxes, which is what makes Journey C different.** It is a paper form with option
lists, so the template carries `{{tick.<field>.<code>}}` before each option and the renderer
prints ✔ on the option matching the request and ○ on the rest — every option still prints, so the
reader sees what was not chosen. The empty shape is a circle rather than a box since 2026-09-09,
because that is what the paper form draws; the chosen one stayed a tick, after a filled circle was
tried on 2026-09-09 and read as a dot rather than as an answer. Neither mark exists in TH
SarabunPSK, so both come from the converter's fallback — which is why `gotenberg/` rejects the
colour-emoji font (see `docs/17` §2); without that the tick renders as a colour bitmap two and a
half times the line height. **Changing either character means measuring a converted PDF again**;
✓ (U+2713) once landed in DejaVu Math and drew 68pt tall on an 18.6pt line, which is why ✔
(U+2714) was picked in August.

**The mark gets a `<w:r>` of its own, naming DejaVu Sans at a fixed size.** Letting it inherit the
option line's run meant fontconfig resolved the missing glyph per run, and the legal team's runs do
not all name the same font — so some lines drew their circle in Tahoma and others in DejaVu Sans,
and the marks came out visibly different sizes down the page (`pdffonts` listed both). That also
fixes the order inside `build-a4-template.py`: `field()` rewrites a paragraph into its first
`<w:t>`, so the tick run must be inserted *after* the field pass or it is overwritten.
`build-a4-template.py` also strips the drafting highlight now, reversing the 2026-08-20 decision to
keep A4 exactly as drafted — the values the system fills in were coming out with a yellow bar
behind them, which reads as an unfinished form on a document somebody has to sign. Tick names are generated from the code lists, never hand-listed, so adding a value makes a new
tick usable with no change here. A document may omit ticks for codes it has no line for. Since
2026-09-13 those lists are **rows in `administration.dataset_choice`**, so `TICK_FIELDS` is now
`tickFields()` — a function, because a module-level constant would freeze the pre-load snapshot
(see below). It reads codes that are *inactive* too: a request that chose an option later
withdrawn must still print its ✔, not a blank box on a document somebody signed.

**Variables are scoped per journey.** `agreement.*` / `org_approver.*` only mean something in the
organisation agreement; `dataset.*` / `tick.*` only in the dataset form. Upload validation checks
against the document's `application_scope`, so putting one in the wrong document is refused at
upload rather than rendering as a blank in a signed form.

**The placeholder namespaces were renamed on 2026-08-24** — `signatory.` and `approver.` were
the same person and are now both `org_approver.`; `contact.` is `org_officer.`; the signature
half of `bdi.` is `bdi_approver.` and `office.` took over the bare `bdi.` prefix. The old names
still resolve, because **the live template is a database row, not the repo file**: cutting them
loose on a deploy would silently blank every `.docx` the legal team published before that date.
`DEPRECATED_PLACEHOLDERS` in `lib/document-render.ts` is the whole of that compatibility —
`fillTemplate()` copies each canonical value onto its old name, so `legal-values.ts` /
`dataset-values.ts` only ever know the current names. Upload still accepts old names but returns
`deprecatedPlaceholders` and a `warning` naming them. Delete the table once every published
template has been re-uploaded; `docs/tools/rename-placeholders.py` does the .docx side.

**A4 has no signature block** — the legal team's draft ends with a note. Decided 2026-08-20 not
to invent one, so the dataset form's signatures live only in `signature_confirmation` /
`legal_acceptance`. The signature variables still resolve, so adding a block to the template
later needs no code. Journey C signs at `ORGANIZATION_APPROVAL` and `BDI_FINAL_APPROVAL` only —
the officer review and the specialist review read the document but do not sign.

#### Details that have already cost time

`npm run build` copies `src/data` and `src/assets` into `dist/` because `tsc` does not — that is
how the `.docx` templates reach the production image.

**Journey B (เอกสารข้อตกลง A0–A3) is rendered from `.docx` templates by LibreOffice**, through
the `gotenberg` compose service. `renderOrganizationForm()` used to draw an invented
"แบบฟอร์มขอสร้างหน่วยงานในระบบ" layout here because the spec had a sample image but no template
file; the real files exist now, so it is gone. Two requirements force this route and neither is
negotiable: the legal team edits the wording themselves without a deploy, and the layout must be
the template's own. Drawing text onto a PDF at fixed coordinates fails both — a re-uploaded
template invalidates every coordinate, and a value longer than its blank cannot reflow.
`docs/17-legal-document-rendering.md` has the full comparison.

**The template is a row in `legal.legal_document_version`, not a file in the repo.** The `.docx`
in `backend/src/assets/legal-templates/` only bootstraps version 1 via `seed:masters`; after
that the live template is whatever was last published through
`POST /api/admin/legal-documents/:code/versions`. Uploads are rejected (400, nothing written) if
they use a placeholder name outside `TEMPLATE_VARIABLES` or if LibreOffice cannot convert them —
the alternative is failing days later on an organisation's screen, where nobody can fix it.

**TH SarabunPSK is installed in the gotenberg image, not carried by the `.docx`.** LibreOffice
computes line breaks and pagination from the fonts installed on the machine; without the face it
substitutes another and the whole document shifts, which reads as a broken template.
`gotenberg/Dockerfile` fails the build if `fc-list` cannot find it.

**LibreOffice reads `w:jc w:val="thaiDistribute"` as left-aligned.** That is the value Word
writes for "Thai distributed" — the justify button every Thai body paragraph in the legal team's
files has been through — so every template arrived looking justified in Word and rendered
ragged-right in production until 2026-09-20. `justifyForLibreOffice()` (inside `docxToPdf()`,
since 2026-10-01) rewrites it (and the kashida values) to `both` on every render, which LibreOffice
lays out the way Word shows it; `distribute` would stretch the last line of every paragraph too. The
stored file keeps `thaiDistribute`, so the legal team can download it and keep editing in Word.

**Templates are normalised when published, not by hand.** `normaliseTemplate()` in
`lib/document-render.ts`, called first thing in `publishVersion()`, does what
`docs/tools/normalise-template.py` used to require someone to remember: every paragraph starting
with `{{tick.<field>.<code>}}` is rebuilt into the canonical option paragraph, and drafting
highlights are stripped. The upload therefore goes straight from Word, and the response's
`normalised` says what was changed (the console shows it). It is idempotent and returns the same
buffer when nothing changes, so a clean file keeps its `content_hash`. The Python script stays for
preparing the bootstrap files in `backend/src/assets/legal-templates/` and gives the same
`document.xml` (checked against A4 on 2026-10-09), except that it also rewrites `w:jc`.

**Every document with placeholders is rendered per request, not just A0.**
`hasPlaceholders` is read from the stored `.docx`, never from the document code, so adding a
placeholder to A1 makes it render per request with no code change, and removing it sends it back
to the shared central PDF. That needed
`20260819170000_attachment_per_legal_document`: `uq_active_attachment_per_slot` allowed one ACTIVE
row per `(owner_type, owner_id, attachment_type)`, so a request could hold exactly one generated
PDF. The index now includes `COALESCE(legal_document_version_id, '000…0')` — the COALESCE matters,
because plain NULLs are distinct in Postgres and would have quietly let user-uploaded attachments
have several ACTIVE rows per slot. A0 rows predating the column keep `NULL` and are left alone
rather than re-rendered.

**Reading a document renders it again; the stored file is evidence, not the copy you read.**
`GET /:id/legal-documents/:versionId/file` on both journeys re-renders any document that has a
per-request file, filling `{{printedBy}}` with the **reader** and `{{printedAt}}` /
`{{printedDateTime}}` with now, and answers `Cache-Control: no-store`. `agreementPdf()` /
`datasetPdf()` are the split-out halves that build the PDF without storing it; the
`render*Document()` wrappers still store, and they are what submitting and signing call.
Documents with no placeholders (A1–A3 today) still stream straight from storage.

**A signed version prints only what was true when it was signed** (card "[Enhance] Legal Document Management", 2026-11-23,
`docs/22` §7, test set J in `docs/26`). Every signature — the organisation's and BDI's, on all three subjects (registration request,
`ORGANIZATION_LEGAL_APPROVAL`, dataset request) — writes `legal.document_snapshot`: every placeholder value except the print line and
`document.*`, one row per (signing task, version). `agreementPdf()` / `datasetPdf()` render from the latest row of the version in a round
that is still valid and fall back to live data only while nobody has signed. BDI's row is the organisation's values plus BDI's signature,
not a fresh read. Before this, a re-read printed the organisation's *current* name and the registration form's signatory, so renaming an
organisation or changing its approver rewrote documents already signed. Anything that deletes `review_task` must delete these rows first
(Restrict); a database with older signatures needs `npm run backfill:signed-document-values -- --write` once — the per-site runbook is
`docs/27-document-snapshot-migration.md`.

Nothing overwrites the stored attachment on a read, and that is the point: it is what
`legal_acceptance` and `signature_confirmation` were written against, one ACTIVE row per slot is
all the index allows, and two people opening the same page would otherwise race to replace each
other's file. It is also what the documents say about themselves — "สิ่งที่พิมพ์ออกจากระบบถือเป็น
สำเนา โดยให้ถือว่าเอกสารอิเล็กทรอนิกส์ฉบับล่าสุดในระบบเป็นฉบับอ้างอิง". Measured on a dev
checkout: A0 ~320 ms rendered, A1–A3 ~75 ms streamed, A4 ~470 ms. Because that cost is now paid
per view, `LegalDocumentsCard` lists the documents and renders one only when the reader presses
**ดูเอกสาร**, instead of embedding an `<iframe>` in the page.

**The variable catalogue is the contract between documents and code.**
`TEMPLATE_VARIABLES` in `lib/document-render.ts` is the single source for validation, the admin
API listing and `docs/18-document-template-variables.md`; `lib/legal-values.ts` fills every entry.
It covers 82 variables across organisation, org approver, org officer, request, dataset, signature,
BDI, document-version and system data — deliberately wider than A0 uses, so a new document can pull
data it needs without a code change. Adding a *name* still needs code, and upload validation rejects unknown names for
exactly that reason. `bdi.address` / `bdi.directorName` are constants (`OFFICE_DEFAULTS`)
because no column holds them; they need editing when BDI moves or changes director.

**`document.version` / `document.effectiveDate` belong to the document, not the request.** Every
other variable is a fact about the organisation or the dataset, so one request yields one set of
values; these two are read off the `legal.legal_document_version` row being rendered, so two
documents of the *same* request legitimately print different numbers. That is why
`renderLegalDocument()` / `renderDatasetDocument()` take `versionNumber` and `effectiveAt` on the
`document` argument rather than reading them out of the request shape.

**`A1`–`A3` are annex numbers, not content names.** The 2026-08-31 template set renumbered the
annexes — 1=NDA, 2=DPA, 3=PDPA, from 1=DPA, 2=PDPA, 3=NDA — so each code now carries different
wording under the same code, published as the next *version* of that row. `legal_acceptance` points
at a version, so what each signatory accepted is still the file they saw; `legal_document.name_th`
belongs to the document rather than the version, so old rows are read back under the new name. To
say what someone accepted, open that version's file, don't read the code. Codes follow the legal
team's annex numbers on purpose: that is what everyone reading the paper calls them.

**The 2026-09-09 set replaced A0 and A4**, annexes unchanged. Both arrived marked up with
database column names in angle brackets, so both are produced by a script rather than by hand —
`docs/tools/convert-field-tags.py` for A0 (it also fills back the blanks that draft did not mark,
`{{system.name}}` and `{{bdi_approver.endorsement}}`, and strips the drafting highlight) and
`docs/tools/build-a4-template.py` for A4, whose tables are paragraph indices and therefore have
to be re-derived whenever the legal team moves anything. Neither template is edited by hand; run
the script and publish what it writes.

**The 2026-09-20 set arrived as edits of the live templates**, not of blank drafts — the legal
team opened `docs/A0-template.docx` / `docs/A4-template.docx` and typed the new
`{{tick.objective.NN}}` lines and five `{{tick.dataFormat.N}}` options themselves. For that shape
the script was `docs/tools/normalise-template.py` (now `normaliseTemplate()` at publish): it finds every paragraph that starts with a tick
placeholder by *text*, not by index, and rewrites it into the canonical option paragraph (mark in
its own DejaVu Sans run, option text in TH SarabunPSK, `ListParagraph` indent), then strips the
highlight. Everything else in the file is left exactly as typed, which is the point: BDI wants
the `…` the legal team put around `{{dataset.objectiveOther}}` to print. A0 that round dropped
`{{bdi_approver.endorsement}}` and it was **not** filled back — a deliberate edit of a file that
had it, unlike the 9 September draft that had simply never marked it. `docs/18` §3.5.

**Production carries exactly one version per document, numbered 1** — reset on 2026-09-10 once
the 9 September set was published, and again on 2026-09-20 after the 20 September set (A0, A2,
A4). Each time the versions removed were the superseded ones, and the `legal_acceptance` rows
that pointed at them (12 the first time, 37 the second) were **repointed to the surviving
version, not deleted**, so the demo requests that had been signed still read as signed; the
per-request rendered files were repointed too and re-render on the next read because they
predate the new publish. Both were pre-launch tidy-ups rather than a routine: once a real
organisation has signed, deleting the version it accepted destroys the only record of what it
accepted. `backups/bdi-main-20260910-before-version-reset.sql` and
`backups/bdi-main-20260920-before-version-reset.sql` are the states before; the SQL that did
the second one is `backups/reset-legal-versions-20260920.sql` (it lists the blobs it orphans —
SQL cannot delete from storage). Not in the repo, on purpose: it is not a tool.

**A request holds the documents it was submitted with, not the latest ones** (card "Enhance Legal document management",
2026-10-10). `POST /:id/submit` on both journeys writes `legal.request_document_snapshot` — one set per submission,
`submission_no` + the version of every document, plus `is_required` and `display_order` as they were — and everything that
lists, signs, renders or downloads a request's documents reads it through `documentsForRequest()` in `lib/legal.ts`, never
`publishedDocuments()` directly (that is only the *latest* set: what a `DRAFT`/`RETURNED` request sees and what the next
submit will record). A returned request that is submitted again gets a new set at the then-latest versions; the old set stays.
Publishing a version, adding a document or deactivating one therefore changes nothing for a request already submitted. A
submitted request with **no** snapshot (rows from before the table, until `npm run backfill:document-snapshots -- --write`
has run on that database) falls back to the latest set, so deploying first is safe. `seed:demo` pins its own requests.
Submit also refuses 409 `documents_changed` when a document with placeholders was published after the form was last
generated — the document that gets pinned must be one the filler has seen. `docs/22`.

**`/console` → ตั้งค่าเอกสาร is where BDI changes documents, and `BDI_LEGAL_OFFICER` can reach only that section**
(`requireDocumentAdmin`; the rest of `/api/admin/*` stays `SYSTEM_ADMINISTRATOR`). Routes live in
`routes/admin-legal-documents.ts` (moved out of `admin.ts`). **The set of documents is fixed** (card "[Enhance] Legal
Document Management", 2026-11-23): no adding, no activate/deactivate, no deleting a document — in both scopes, and the
endpoints are gone (`POST /legal-documents`, `DELETE /legal-documents/:code`, `isActive` on `PATCH`), not just the buttons.
A document changes only by a new version. The dataset scope behaves like the registration scope except that publishing never
asks anyone to re-sign or locks an organization. `is_required` shows as a disabled checkbox and changes only through `PATCH`, where each scope
must keep one required document (409 `no_required_document`). `publishVersion()` does not activate a document as a side
effect, takes `status: "DRAFT"` for "apply now" unticked, and `activateVersion()` publishes a draft. `seed:masters` no
longer overwrites `name_th` / `shortname` / `legal_notice` / `display_order` on a re-run — they belong to the console now.
**A version can be deleted only while it is a never-published draft** (`neverPublished()`: `DRAFT` and no `published_at`;
409 `version_published` otherwise). Once a version has been live — the moment that makes organizations re-sign — it is
kept for good; the history is view-only. `docs/22`.
The "after render" preview fills the template with the fixed formal-Thai sample in `lib/legal-preview.ts` and highlights the
filled text yellow (`fillTemplate(…, { highlight: true })` wraps each value in private-use sentinels, then splits the runs).

**Reading is attested, not measured.** The organisation approver ticks
"ข้าพเจ้าได้อ่านเอกสารฉบับนี้ครบถ้วนแล้ว" per document before `เห็นชอบ` unlocks, and the tick
is stored (`acceptance_method = CHECKBOX`, the per-document tick time in `accepted_at`, the
wording in `acceptance_context_json`). Gating on "scrolled to the end" was built and then
reverted: it requires replacing the browser's PDF viewer with pdf.js, because a page cannot
read scroll position inside a cross-origin iframe — and pdf.js rendered a blank white page
here (268,400 opaque pixels, zero non-white; `disableFontFace` did not help). A gate asserting
"they read it" on top of a renderer that can silently show nothing is worse than no gate.
`docs/17-legal-document-rendering.md` §6.1 has the full reasoning and the server-side-page-image
route if it ever has to be measured for real.

**The BDI approver reads the documents inside the dialog that approves them.** Both journeys'
final-approval dialogs stack the request's documents (`components/organization/DocumentStack.tsx`,
shared) with the decision underneath — stacked rather than tabbed, because three of four hidden
behind a click reads as optional and this box exists to say they are not. Still no per-document
tick on the BDI side: that tick is the organisation's acceptance and becomes a `legal_acceptance`
row, which the backend has never written for BDI. On the dataset journey `ไม่อนุมัติ` lives in that
dialog too, beside `อนุมัติ` — two answers to one question, both needing the document read first —
but it only closes the dialog and hands back to the reason modal `DetailView` owns, so the
ten-character rule stays in one place. `ส่งกลับแก้ไข` stays on the card: different decision, and it
does not wait on reading. The organisation journey has no reject button and was deliberately not
given one.

**`Modal` focuses a field, or the dialog — never a button.** Browsers scroll whatever gains focus
into view, so a dialog taller than the screen whose only control is a footer button opened
scrolled past everything to the bottom. That is exactly the approver's dialog, which opened at the
end of the fourth document. Reason-entry dialogs still land in their textarea because a
`textarea`/`input` is preferred; everything else focuses the dialog element (`tabIndex={-1}`) and
stays at the top.

**Signing is data, not a drawing.** `POST /:id/review` carries a `signature` payload at
`ORGANIZATION_APPROVAL` and `BDI_FINAL_APPROVAL`; the record is
`signature.signature_confirmation` plus one `legal.legal_acceptance` per document version. The
only thing that reaches the PDF is the signer's name and date as **text** in the blank the
template already has. There is no signature image and no certificate. A0 is re-rendered after
each signature, **outside** the transaction (LibreOffice takes seconds, Prisma's transaction
timeout is 5) — if that render fails the signature still stands, because the evidence is in the
database and the document can always be rebuilt from it.

**A "ไม่เกี่ยวข้อง" lives exactly as long as the round that recorded it.** Only A3 is
`is_required = false`, so only A3 can be skipped, and the skip is stored in the
`ORGANIZATION_APPROVAL` confirmation's `confirmationPayloadJson.notApplicableVersionIds`.
`requestDocuments()` in `lib/legal.ts` stops filtering while that gate is *open*, so the
signatory can change their mind on the next round — but between the BDI approver pressing
ส่งกลับแก้ไข and the new signing gate opening, **no gate is open at all**, and that is precisely
the window in which the organisation is editing the form and reading its own documents. It saw
three documents and a grey "หน่วยงานระบุว่า …" line for a decision that the return had already
voided. `skippedDocumentCodes()` therefore compares the `sequence_number` of the `review_task`
the confirmation hangs off (`signature_confirmation.review_task_id` is a real FK) against the
latest row that threw a round away — `result = RETURNED`, **or** `status = CANCELLED` for the
admin reset and `revertStrandedWork()`, which leave no `RETURNED` row at all. Same rule as
`lastReturnSequence()` in `journey-steps.ts`, and by sequence rather than by time because
`confirmed_at` and `completed_at` are written at different moments of one transaction. Nothing
is deleted: both tables stay as evidence, and the next signature re-establishes the filter on
its own. The grey `เห็นชอบเมื่อ` caption under each document went with it — it read
`legal_acceptance.accepted_at` from the same voided round. BDI settled both on 2026-09-20.

`acknowledgedVersionIds` is a list of **version ids**, not `A0`/`A1` codes. That is what closes
the race where the legal team publishes a new version while an approver has the page open: the
ids no longer match what is published, and the answer is 400 with "reload and read again" rather
than a signature on wording the signer never saw.

The page footer is drawn at `y=800`, below the bottom margin. PDFKit treats that as overflow
and appends a blank page per page unless the bottom margin is zeroed for that one write —
`footer()` does exactly that. Don't "simplify" it away.

### Thai addresses

`administration.province / district / sub_district` is the source of truth, and admins edit it through
`/api/admin/addresses` (Postman M1–M5) — rename, change a postal code, add a row, or deactivate one.
**There is no delete**: organizations store the codes without a foreign key, so a deleted row would leave
codes with no name behind; `is_active = false` takes a row out of the dropdown while every address that
already holds it still reads and submits. Codes cannot be edited either — that is a data migration.

Codes are **DOPA codes** (กรมการปกครอง): province 2 digits (กรุงเทพมหานคร = `10`), district 4, sub-district
6. They come from `kongvut/thai-province-data` `data/raw`, whose district and sub-district ids match DOPA's
2567 population statistics exactly — **but its province ids are a 1–77 sequence**, so the province code is
taken from the first two digits of its districts instead. Five sub-district names follow DOPA where kongvut
differs, and its two pseudo-districts (`7074`, `9077`, registration offices with no sub-districts) are
dropped. `backend/scripts/build-address-data.mjs` (run on the host with plain node) does all of that,
writes `backend/src/data/thai-address.json`, and writes the migration below.

Until 2026-10-06 `seed:masters` **invented** the codes from the order of a names-only file (Bangkok was
`02`, สามเสนใน `023001`). Migration `20261006120000_dopa_address_codes` moved every stored code across
through a name-matched old→new table and replaced the master rows; seven old sub-districts with no clear
counterpart (บางนา and บางบอน were split, a few no longer exist) keep only their district. Old and new
codes have the same shape and overlap, so **converting twice corrupts data silently** — Prisma runs it
once, and its first statement refuses to run against tables that are not in the old shape.

`seed:masters` now only **adds missing rows** from `thai-address.json`; it never deletes or overwrites,
because admins edit these tables. `lib/address.ts` keeps the whole set in memory (loaded at boot, reloaded
after every admin write, or via `POST /api/admin/addresses/refresh` after a hand edit) and converts
names↔codes, so the form contract — names in, names out — did not change. Unlike dataset choices there is
no fallback to the JSON file: `resolveAddressCodes()` reads the tables, and a dropdown fed from the file
while the tables were empty would save `null` codes without complaint.

The vendored file is deliberate. The obvious npm package lists `mocha` in its runtime dependencies, which
pulls a vulnerable `serialize-javascript` into production. Do not reintroduce it.

### Attachments

One polymorphic `attachment.attachment` table replaces the two per-domain tables, keyed by
`owner_type` + `owner_id` (a logical reference, not an FK). Storage keys follow the Excel's
convention — `{env}/{owner_type}/{owner_id}/{attachment_type}/{attachment_id}/document.{ext}`.

**The bytes live in Azure Blob Storage** (MinIO until 2026-08-24). `src/storage.ts` is the only
file that imports `@azure/storage-blob`; everything else uses `putObject()` /
`getObjectStream()` / `getObjectBuffer()` / `CONTAINER` — keep it that way, that wrapper is why
the migration touched five lines outside it. S3's *bucket* and *object* are Azure's **container**
and **blob**, but `storage_bucket` / `storage_key` keep their Excel names and their old values,
so there was no migration and no backfill. Reads always use the row's own `storage_bucket`,
never `CONTAINER`. Config is `AZURE_STORAGE_ACCOUNT_URL` (managed identity — the production
answer) or `AZURE_STORAGE_CONNECTION_STRING`; compose runs **Azurite**, Microsoft's emulator, so
no checkout needs an Azure subscription. `docs/19-azure-blob-storage.md` has the whole of it.

**Uploading a replacement no longer deletes the old object.** The previous row becomes
`REPLACED` and the new one points back via `replaced_attachment_id`, so history is auditable.
A partial unique index allows one `ACTIVE` attachment per slot. `content_hash` (SHA-256) is
computed on upload. There is no virus scanner yet, so `scan_status` is set straight to `CLEAN`
— that is a marked TODO in `lib/attachment.ts`, not an oversight.

### Frontend

**The Admin Console is `/console`** (`app/console/*`, `components/console/*`), gated by
`ConsoleShell` (`SYSTEM_ADMINISTRATOR` only; `/` redirects administrators there). It is not
`/admin/*`, which is the BDI staff review queue. Three pieces carry most of it: `ActionDialog`
(every mutating button — the API's ten-character reason, a typed confirmation for the commands
that cannot be undone, refusals kept in the dialog), `lib/admin-errors.ts` (409 code → headline
and a link to whatever is in the way, from the ids the API puts in the body; `ApiError.details`
keeps that body), and `useUrlFilters` (list filters live in the query string so the overview's
counts can link to a filtered list). The registration screens reuse `OrganizationRequestTable` /
`DatasetRequestTable` and both `DetailView`s read-only under `RegistrationAdminPanel`;
`SnapshotEditor` sends only changed keys to the `.strict()` admin `PUT`.

**The console edits an organisation's data in one place at a time** (card 20261026-01, 2026-10-29). While an
organisation has a registration request and has never been activated, the request is the only copy that
matters — the coordinator fills it, the officer and the signatory work from it, and final approval copies it
over `organization.organization`. The console therefore offers no "แก้เนื้อคำขอ" on an *organisation* request
(datasets keep it) and no "แก้ไข" on `/console/organizations/[id]` for such an organisation; the administrator
changes only its status (reset to draft, cancel). Editing the registry opens at activation, or earlier while no
request exists at all (the pre-fill step). `activatedAt` plus `registrationRequests.length` is the whole test,
made in the page. **This is a screen rule, not an API rule**: `PATCH /api/admin/organizations/:id` and
`PUT /api/admin/registrations/organizations/:id` still answer on the admin token, and the `registration_in_progress`
warning the PATCH used to attach is gone. What the PATCH *does* enforce for an activated organisation is the
submit-time field rules on the merged row (`organizationRegistryRules` in `lib/organization-form.ts`, shared with
`submitSchema`; the screen calls `validateOrganizationRegistry()`). Card 20261025-04's idea — copy a registry edit
into the open request — was not built and must not be: it keeps two copies alive, which is what this rule removes.

**สถิติ — one set of numbers, two screens** (feedback "features 1 full" row 15, 2026-10-27). BDI officers and approvers get a
"สถิติ" menu item to `/admin/statistics`; the system administrator gets the same per-organisation table as a section of the
`/console` overview instead of a page of its own. Both read `routes/statistics.ts` (`/api/statistics/*`, `requireAuth` +
`requireRole` for those three roles, **not** under `/api/admin`, which is administrator-only and takes the admin token), and the
console's own `/api/admin/summary` now counts organisations and requests through the same `registrationCounts()` in
`lib/statistics.ts`, so the two screens cannot disagree. The table is one SQL statement — requests counted per organisation and
status in a CTE, LEFT JOINed to organisations, sorted and paged in the database; the ORDER BY comes only from the token table in
that file. Measured on a dev checkout with 5,007 organisations and 100,009 requests: 20 ms in Postgres, 27–60 ms through the API,
the whole CSV in 0.36 s. The CSV streams in batches of 500, starts with a UTF-8 BOM (Excel reads a BOM-less CSV in the machine's
code page and Thai turns to mojibake), and prefixes a name starting with `= + - @` with `'` so Excel does not run it as a formula.
`Tile` and `StatRow` moved out of `app/console/page.tsx` into `components/console/ui.tsx` for this.

**An organisation has one page for its people: สมาชิกและคำเชิญ** (`/console/organizations/[id]/members`).
It began as two sub-pages, members and invitations (card "flow หน่วยงาน → เชิญผู้ใช้ → กลับไม่ได้", 2026-10-25,
which replaced invite buttons that were `ButtonLink`s to the global `/console/invitations?new=1` and lost the
organisation on the way). They were merged on 2026-10-31 (Admin Action Effect › Issue 20261031-04) because **an
invitee has no role assignment** — the role is granted at activation — so a members list built on roles can never
answer "does this organisation have its coordinator yet?": the detail page said "ไม่มีสมาชิกที่ยังใช้งานอยู่" while
the coordinator's invitation sat in the panel below. The page now asks `GET /api/admin/users?organizationId=…
&includeFormer=1&includeInvited=1`, and **one row is one person**, in one of four states decided by
`membershipOf()` in `MembersTable.tsx`, in this order: `current` (an active role here — a suspended account keeps
its role and stays here), `pending` (the latest key for this organisation is `ISSUED` and unexpired; it outranks
`former` so a former member invited back reads as waiting), `former` (assignments here, all `REVOKED`; greyed as
"อดีตสมาชิก" with `revokedAt` and `revocationReason`), and `lapsed` (invited here, never activated, key expired or
revoked). `includeFormer` adds the revoked assignment rows **for that organisation**; `includeInvited` ORs in
accounts holding any key for it and adds `activationKeys` — the latest key for that organisation only. The `OR`
sits inside an `AND` with the `q` search's own `OR`, because spreading both into one object let the second
silently replace the first. Without either flag the list is active-only, which is what the global users page asks
for. Resend, revoke and delete sit on the `pending`/`lapsed` rows through `useInvitationActions()`
(`InvitationsTable.tsx`), the same hook the global invitations page uses, so the dialog wording has one copy;
the history of every key stays on the user's own page. The organisation detail page shows `current` and `pending`
people in one panel and counts `former` and `lapsed` under it. `/…/invitations` is now a redirect to `/members`
(`?email=` becomes `?q=`) because links to it were already shared. `InviteDialog` takes `lockedOrganization` (no
picker, organisation roles only) and every page opens it in place; `useOrganizationScope()` (`OrganizationScope.tsx`)
gives any page in an organisation's context the `back` link and the chip label with the organisation's name.

**An organisation's datasets and dataset requests are one table on its detail page** (Admin Action Effect › Issue
261031-06, 2026-10-31). `GET /api/admin/organizations/:id` returns `datasetRequests`, newest `updated_at` first, and **one
row is one request**: every `dataset` row comes from exactly one request (`source_dataset_registration_request_id` is NOT
NULL and `Restrict`; the admin `DELETE` removes both), so an approved request carries its dataset's code and status in
`dataset`, and two tables would list every dataset twice. The join goes through that FK (`sourcedDatasets`), not
`created_dataset_id`, which is `SetNull`. `currentTaskType` comes from one extra query for the active `review_task`s, so the
badge names the gate the way the dataset list does. The page shows ten rows and expands in place; there is no sub-page and
no paging, because one organisation's requests are counted in tens.

**A key's `USED` says the link was used, not that the account is active.** The global invitations table showed a
deactivated, released account as a green "เปิดใช้งานแล้ว" next to `released+<uuid>@invalid.local`. A `USED` key
whose account is no longer `ACTIVE` now shows the account's badge ("ยุติการใช้งาน", "เปิดใช้งานเมื่อ …"), and
`isReleasedEmail()` (`lib/admin.ts`) makes every console screen print "อีเมลถูกถอดออกแล้ว" instead of that address.
The key stores no e-mail of its own; the address it was sent to survives only in `audit_event`.

**The BDI organisation has no console page.** Its fixed id `00000000-0000-0000-0000-0000000000b0` is not an
RFC 4122 UUID (version digit 0), and zod's `.uuid()` rejects it, so `GET /api/admin/organizations/:id` answers
404 and the users list filtered by it answers 400. Found 2026-10-31 and not fixed with the merge; `z.guid()`
accepts it.

Design tokens in `frontend/app/globals.css` under Tailwind 4's `@theme`. The colors were
sampled from the `.ai` files in `assets/theme_ci_design/`, not chosen by eye —
navy `#192768`, coral `#E5775A`. The same values are duplicated as constants in
`mail.ts` and `pdf.ts` (email clients have no CSS, PDFKit has no CSS); change all three together.

The logo is the real artwork from `assets/theme_ci_design/LOGO/`, not a redrawing. Every
surface uses the square lockup with the organisation name under the mark
(`1x/sqr-logo-normal-with-label.png`, and `-white-` on the dark side of the auth page — not
`-for-dark-bg-`, which is coral and vanishes into the coral end of `bg-brand-gradient`): the web
copies both files
next to `components/brand/Logo.tsx` and static-imports them through `next/image`, and the email
header attaches the same PNG and references it by `cid:` because mail clients block remote
images. `docs/02-ui-spec.md` §1.6 maps each surface to the source file it came from — copy from
those originals rather than exporting your own.

`frontend/lib/dataset-form.ts` is a **deliberate copy** of the conditions engine in
`backend/src/lib/dataset.ts` — the form has to show what a choice forces the moment it is made,
so it cannot ask the API on every change. The backend re-applies the same rules before every
write (`normaliseMetadata`), so a stale copy is a UI bug, never a data bug. Change both files
together, like the CI colors.

**It is no longer a copy of the code lists.** Those moved to `administration.dataset_choice` on
2026-09-13 so BDI can add an option or fix a label without a deploy, and the form now fetches
them from `GET /api/dataset-choices` through `frontend/lib/dataset-choices.ts`. The line is
that *conditions are logic* — they name specific codes and change with the code — while
*labels and order are data*. `CHOICE_ORDER` is gone; ordering is the `display_order` column.

Three things about that arrangement are load-bearing:

- **`backend/src/lib/dataset-choices.ts` hands out a snapshot, and every lookup happens inside
  its closure.** The zod schemas and the tick names are built at *import* time, long before
  `main()` calls `loadChoices()` — `index.ts` importing one error class is enough to evaluate
  the whole chain. Hoisting a set out of a `refine` re-freezes the pre-load snapshot.
- **An empty table falls back to `dataset-choices-defaults.ts` and warns; it never throws.**
  `seed:masters` publishes A4.docx, whose 75 tick placeholders are validated against these very
  lists — so failing on an empty table would mean the script that fills the table cannot run.
  Production also boots `migrate deploy && node dist/index.js` with no seed step, so a throw
  would take the public site down. `GET /health/ready` reports which set is in use and
  deliberately does **not** let it decide `healthy`.
- **Validation reads active *and* inactive codes** (`allCodes()`), because `datasetSubmitSchema`
  parses *stored* values at PDF generation and submit, not just fresh input. Deactivating an
  option must remove it from the picker without making every draft holding it unsubmittable.
  That is why the admin API has no DELETE.

`POST /api/admin/dataset-choices/:fieldKey` refuses `dataClassification` and `licenseId`:
`metadataRules()` still hard-codes which of their codes each category allows, so a new one
would be nulled out by `normaliseMetadata()` on every write and read as "I added a code and it
vanished".

`frontend/lib/organization-form.ts` is the same arrangement for Journey B's registration form,
mirroring `submitSchema` in `backend/src/routes/organizations.ts` and the shared validators in
`backend/src/lib/validation.ts`. Its backend counterpart for the *draft* half —
`organizationDraftSchema` and `toRequestData()`, the field-name→snapshot-column table — lives in
`backend/src/lib/organization-form.ts` rather than in the route, because the admin registration
API writes the same columns; a second copy of that table would take new columns down one path
only. The lock rules stay with each caller, and the two are deliberately different. It exists because the form colours each input the moment it is
typed in — red with the reason, green with a tick — which a round trip per keystroke cannot do.
The backend is still the decider; the copy only decides what the screen says.

**`dataset-form.ts` carries the same mirror for Journey C** since 2026-09-16 (card "frontend
validate ฟอร์มชุดข้อมูล"): `validateDatasetField()` is field-for-field `datasetSubmitSchema`,
**message string included** — a field that says one thing while typing and another after the API
answers is worse than a field that only says the second. Before that, only the two dataset-name
fields were checked here and everything else waited for `POST /generate-form`, so a mistyped
contact e-mail in section 1 surfaced only after all five sections were filled. Two halves of the
rule stay on the *page*, not in the copy: a message shows only once the field is `touched` (a
form nobody has typed in is never red), and `FIELDS_BY_SECTION` decides which section a message
belongs to — the left stepper reads the same `clientErrors`, so it cannot tick a section green
while a field in it is red. Conditional fields need no special case anywhere: a field the
`conditions` sheet is not asking for returns `null`.

Three of its rules cannot be mirrored and are the API's alone: that a choice code exists at all
(the list is in the database and the `<select>` only offers live ones), the `optionalText()`
caps whose message is zod's English default (every one of those inputs has a `maxLength` that
gets there first), and anything needing another row. Copying the first would re-freeze the
snapshot `dataset-choices.ts` exists to avoid; inventing Thai wording for the second would make
one field speak twice.

**The landing page's downloads are rows, not files in the repo** (since 2026-10-09).
`administration.public_document` holds the section (REGULATION · PRIMARY · ANNEX), code, title and the
version label shown under it; the file is that row's ACTIVE attachment (`owner_type PUBLIC_DOCUMENT`),
and replaced files stay as REPLACED history. Admins manage it at `/console/public-documents`
(`routes/public-documents.ts`: public `GET /api/public-documents` + `/:id/file`, admin
`/api/admin/public-documents`). The six rows the migration created point at the old PDFs in
`frontend/public/documents` through `static_path` until someone uploads a replacement, so nothing broke
on deploy. `LandingPage`'s `useLegalDocuments()` shows the `content.ts` list at once and swaps to the
API's when it answers; that list is now only a fallback, so don't update it for a new edition. These
PDFs are **not** the signing templates in `legal.legal_document`: a new edition from BDI means
updating both places.

**The organization code is not a form field.** `organization_code` is `@unique`, comes from the
admin (`POST /api/admin/organizations`) or `nextOrganizationCode()`, and is what A0 uses to name
the organization — so the registration form shows it `readOnly` and `toRequestData()` does not
map it into the snapshot at all. `POST /api/organizations` and `PATCH /api/organizations/:id`
answer 400 when a body carries a *different* code (an equal one passes, so a stale tab still
saves). Fixing a wrong code is `PATCH /api/admin/organizations/:id`, an admin route.
`docs/10-admin-prefill-organization.md` §4.1 has the reasoning.

**Neither is "ผู้ประสานงานของหน่วยงาน" (section 3 of that form).** The person filling it in is the
organisation's **current** coordinator — the ACTIVE account in its `ORGANIZATION_USER` seat, found by
`contactAccount()` — so prefix, first name, last name, e-mail and telephone come off
`iam.user_account` and the form only displays them — the same arrangement `/activate` uses, and
enforced the same way: `toApiShape()` prefers the **account** over the request snapshot (as the
organisation name prefers master), and `POST /api/organizations` / `PATCH /:id` write the account's
values over whatever the body carried, silently, so a direct API call with a forged name answers
200 and changes nothing. `contactFromAccount()` is the one place that decides, and the `contactLocked`
map it feeds into the response is what greys the inputs — the page holds no copy of the rule. A field
the **account** has no value for stays editable and required, which is the ordinary case for the
prefix, since ThaID sends no `title` claim. Position, division and national ID are still typed in.

**It is not `request.createdBy`**, which is what it read until 2026-11-02 (Admin Action Effect › Issue
261101-01). The creator is fixed for good, so once an administrator replaced the coordinator (deactivate,
release the e-mail, invite someone else) the newcomer could edit the request through `canEdit()` but saw
the old coordinator's name and `released+…@invalid.local` greyed out in section 3, and every save wrote
the old coordinator back into the snapshot. The account is read **only while the request is `DRAFT` or
`RETURNED`**; a submitted request shows its snapshot, which is what was submitted and what A0 prints. A0
is rendered from `toApiShape()` on every read, so reading the account there too would let a change of
coordinator rewrite an agreement under review. An empty seat answers `null` and the snapshot shows,
unlocked; it never falls back to the creator, whose e-mail may be the released placeholder. Since
2026-11-09 an administrator replacing the coordinator also **cancels** the organisation's open request
(see "Removing a coordinator cancels" under **Auth**), so the newcomer normally starts a fresh draft; this
rule still decides what they see on a request an administrator reset back to `DRAFT` afterwards.

**Never split `formatThaiDate()`'s output on spaces to get one half of it.** Both list tables
did (`.split(" ").slice(0, 3)`) while they wanted the date alone, and it worked only by accident:
the number of space-separated tokens `Intl` produces is not a contract, it follows the runtime's
locale data, so an ICU update swallows the time into the date or drops the date entirely with no
type error anywhere. `thaiDateParts()` in `lib/status.ts` runs two formatters instead, each asking
for exactly the half it wants, and `components/list/DateTimeCell.tsx` is the one place that lays
them out — date on top, time under it, plus the `md:hidden` label the narrow layout needs once the
column headers disappear. Both date columns of both tables go through it.

Fonts are self-hosted via `next/font/local` from `frontend/public/fonts/` — no Google Fonts,
so it works behind a firewall.

Two API base URLs, and they are not interchangeable:

- `NEXT_PUBLIC_API_URL` — what the **browser** calls. Inlined into the client bundle at build
  time, so changing it requires `--build`, never just a restart.
- `INTERNAL_API_URL` — what Next's server side calls, over the compose network.

**Errors in the browser and on the Next server reach the log store, not just the console.**
`instrumentation-client.ts` reports uncaught `error`/`unhandledrejection` events,
`app/global-error.tsx` shows a reference it generates and reports it, and `instrumentation.ts`
reports `onRequestError` plus the process's unhandled rejections (through
`lib/server-error-report.ts`, loaded only in the Node runtime). All go to
`POST /api/client-errors`, which always answers 204. `lib/report-error.ts` never reports an
`ApiError` — the backend already captured every 5xx — except the proxy's own 502
`backend_unreachable`, which the backend never saw: that one is queued in
`sessionStorage` (`bdi.pendingErrorReports`, five at most) and sent after the next API call
that succeeds, so the reference in the toast is findable (Postman G6). A full queue drops the
references nobody saw first, and it judges that from the page, not from the caller: for five
seconds after a 502 a `MutationObserver` watches for the reference to appear anywhere in the DOM
(a toast, the login page's inline error), and the newest reference that did is dropped last.
Until 2026-10-01 it dropped the oldest, so five failed 15-second `/state` polls under an open
detail page pushed the toast's reference out; the first fix counted every call not flagged
`{ background: true }` as seen, and the list, summary and detail loads of one detail↔list round
trip, whose toasts have fixed text, did the same. Flagging callers is what failed twice, so the
flag now only spares the watch; a new silent call does not need it. An entry leaves the queue
only once the backend has answered its report with a 2xx, so the flush uses `fetch`, not a beacon,
whose result cannot be read; until the same day the queue was emptied before the beacons went
out, and a page restored from bfcache, whose old requests finish with 200, flushed it through the
proxy into 502s while the backend was still down. **A dev checkout
does not take this path by default**: `new-dev.sh` writes `NEXT_PUBLIC_API_URL=http://localhost:41N0`,
so the browser calls the backend directly and a stopped backend gives a status-0
"เชื่อมต่อเซิร์ฟเวอร์ไม่ได้" with no reference, and nothing is queued (status 0 is deliberately not
reported). To exercise the proxy's 502 and the queue, recreate the frontend with the value empty —
`NEXT_PUBLIC_API_URL= docker compose up -d --no-build --no-deps frontend` — and run the same
command without the override afterwards. Only `location.pathname`
ever leaves the browser, and a URL inside an error's message or stack loses its query and fragment
on the way out — in the browser, in the Next server's stdout line, and again in the backend —
because a frame of an inline script quotes `/activate?token=…` and React's error links quote
on-screen text in `?args[]=`; the redaction rules only know named keys. The Next server's own
report keeps Next's `digest` (`extra.digest`), which is all the production global-error page gets
instead of the message, so G6 lists the server's error for that page's reference as
`serverErrors`. `onRequestError`, the rejection listener and `uncaughtExceptionMonitor` were
checked under a production `output: "standalone"` build on 2026-10-01: all three report, and the
server keeps running. `INGEST_SERVER_TOKEN` is what marks a report as the Next server's; it
is read at runtime, so it must never become `NEXT_PUBLIC_`. A browser report's fingerprint is
its own message text, so every distinct message is a new `error_issues` document: the backend
lets browser reports create at most 100 new issues per process per hour and none while the log
store is over its ceiling (beyond that they only count toward issues that already exist), and
the worker deletes open browser issues not seen for 30 days. Two exceptions keep references
findable: `browser:chunk-load` and `proxy:backend_unreachable` never use up that budget, and a
report that carries a `reference` (the global-error page, the proxy's 502) is stored as an event
even when its issue is refused (`extra.capped: "browser_fingerprints"`) and past the 50-per-hour
sample cap. In the browser such a report also skips the dedupe and has its own budget of ten per
page load, apart from the ten every other report shares; before that, ten earlier reports in one
page load left the global-error page showing a reference that was never sent. Until 2026-10-01 a
hundred junk messages to the unauthenticated endpoint, which a spoofed `X-Forwarded-For` gets
past the per-IP limit, left every reference sent after them unfindable for the rest of the hour.
The same goes for the 60-a-minute cap on stored browser events: a referenced report past it is
kept as a reference-only stub (`extra.referenceOnly`, 240 a minute); one junk report a second used
to be enough to hide every reference. **What browser reports may store in total is a byte budget,
not those caps** (`lib/untrusted-budget.ts`): 15% of `LOG_STORE_MAX_MB` spread over their 30-day
life, refilled continuously, per backend process. The caps bound only the rate: 300 referenced
reports a minute stored about 1.5 GB a day and reached production's 5 GB ceiling in about three
days, and `over_quota` then stopped every server error event too (review of steps 8–10,
2026-10-01). Full events stop when a quarter of the budget is left and reference stubs may spend
that quarter, so references outlast the junk for a while. Past that point, someone who keeps
sending junk at the refill rate (about one full-size report a minute on production) keeps real
reports, references included, out of the store. Before the budget, hiding a reference took more
than the ingest's 300 reports a minute, and filled the disk while doing it. `/status` shows
`untrustedBudget`, `browserOverBudget` and the references that were still lost
(`browserReferencesLost`). The ingest scrubs at most 200 stack lines: the scrub runs line by line
on the event loop, and a 16 KB body of 5,300 one-character lines held it for 20–75 ms per report.
**A chunk that fails to load (a deploy under an open page) is a warning filed as
`browser:chunk-load`, which never alerts, and there are two wordings for it.** `next dev --webpack`
throws webpack's "Loading chunk 123 failed.". Production's `next build` is **Turbopack** (Next 16's
default), which throws "Failed to load chunk /_next/static/chunks/<hash>.js from module 83412".
The runtime Next 16.2.12 emits names both of these `ChunkLoadError`; that was checked on a real
build in Chrome on 2026-10-01. The name alone is not enough, though. The Turbopack runtime copy
shipped in `next/dist/bundle-analyzer` throws a plain `Error` with the same words, and a `window`
error without `event.error` carries only the message. Any failure that slips past the check
becomes an error-level issue per chunk hash per build, and mails the team on every deploy made
under open pages. So `isChunkLoadError` in `lib/report-error.ts` and `isChunkLoadReport` in
`routes/client-errors.ts` match the wording as well as the name, and must learn any new wording
together. The backend check applies to browser reports only, because a Next server that cannot
load its own chunk has a broken image.
Both reporters fit their body into 15,000 **bytes** (`lib/report-body.ts`, trimming whole stack
frames first), because the ingest's 16 KB limit is in UTF-8 bytes and an oversized body is dropped
whole, still with a 204. A long stack plus a Thai message used to overflow it.
The Next server's report keeps the query's key names, never its values (`request.queryKeys`); its
stdout line keeps the pathname only. **A malformed request is a warning, not an error**: anyone can
send an RSC request with a garbage `Next-Router-State-Tree` header (`curl -H 'RSC: 1' -H
'Next-Router-State-Tree: %7Bx' …/login`), and Next answers 500 through `onRequestError`. Until
2026-10-01 that was a verified error-level `frontend-server` issue per page template, so the alert
digest mailed it as new, and as regressed every time someone resolved it and the caller fired again.
`malformedRequest()` in `lib/server-error-report.ts` matches Next's error code (`E10`/`E142`/`E418`,
checked on 16.2.12) or its wording; a new caller-caused error that reaches `onRequestError` belongs
there. Unknown server actions, undecodable URLs and bad `Next-Url` headers never reach it.

## Conventions

- All user-facing copy is Thai. Body line-height is 1.7 — Thai tone marks need the room.
- Validation errors come back as `{ error: "validation", fields: { <name>: <message> } }` so the
  frontend can bind each message to its input. Messages say how to fix the problem, not just
  that something is wrong.
- Status is never communicated by color alone; badges always carry text.
- **A database condition we can name never answers 500.** `index.ts` maps Prisma's own codes to
  a status and a Thai message (unique → 409, missing row → 404, unreachable database → 503).
  Routes still catch their own cases first and say which field collided — the middleware is the
  last net, and it logs when it catches something, because that means a route is missing a case.

## Traps that have already cost time

- Pointing a checkout at a real storage account needs the connection string blanked **at the
  compose layer**, not in `.env`. `docker-compose.yml` carries
  `${AZURE_STORAGE_CONNECTION_STRING:-<Azurite's connection string>}`, and `:-` treats an empty
  value as unset — so leaving that line empty in `.env` silently hands the backend **Azurite**
  while `.env` says otherwise, and a test of the managed-identity path passes without ever
  reaching Azure. Override it to `""` in `docker-compose.override.yml` and confirm with
  `docker compose exec backend sh -c 'echo "[$AZURE_STORAGE_CONNECTION_STRING]"'` before
  believing any result. Same class as the `optional()` trap below, one layer up.
- Azurite has to be started with `--skipApiVersionCheck`. `@azure/storage-blob` v12 sends
  `x-ms-version: 2026-06-06` and the emulator's latest image knows only up to 2025-11-05, so
  without the flag **every** storage call answers "The API version … is not supported by
  Azurite" — the backend still boots, `/health/ready` just goes amber and no file can be
  uploaded. Drop the flag once Azurite catches up.
- **Every lifetime setting is `*_TTL_SECONDS`, read through `seconds()` in `env.ts`**; I/O timeouts stay
  `*_MS`. Text a person reads goes through `thaiDuration()` (`lib/duration.ts`), never the raw number —
  an e-mail would otherwise say "ใช้ได้ 604800 วินาที". Unified 2026-10-20 with no fallback for the old
  `_DAYS` / `_HOURS` / `_MINUTES` names.
- `optional()` in `backend/src/env.ts` treats an empty string as unset. Compose emits `FOO=`
  for every `${FOO:-}`, and `??` would let that empty value override the default.
- The frontend `build` stage sets `NODE_ENV=production`. Without it, prerendering
  `/_global-error` dies with `Cannot read properties of null (reading 'useContext')`.
- In `docker-compose.prod.yml`, clearing mounts needs `volumes: !reset []`. A plain `volumes: []`
  is appended, not substituted, and the source bind mount keeps shadowing `dist/`.
- Every service that has its own `build:` block gets its own image, even when the Dockerfile is
  shared. `delivery-worker` builds `bdi-<project>-delivery-worker`, not the backend image, so
  `up -d delivery-worker` without `--build` will happily start a stale image built from a
  different target — the symptom is `Cannot find module /app/dist/...` for a file that is
  demonstrably in the backend image.
- A new service added to `docker-compose.yml` is not in `docker-compose.prod.yml` until it is
  put there. Until then it runs its development command on a production deployment.
- Zod v4: `z.nativeEnum(X, { error: "..." })`. `errorMap` no longer exists.
- Deploying the session change logs **everybody** out at once: the cookie format changed, so
  every value issued by the old build is meaningless to the new one. That is expected and
  cannot be avoided, but it is not something to do on a demo day without warning people.
- Where `APP_URL` is https (that is `main`), the session cookie is issued `Secure`, so a script
  that logs in over `http://localhost:4000` gets a 200 and then 401 on every later call — the
  browser or client never sends the cookie back. Drive that deployment through
  `https://bdi-api.thammasorn.org` instead. `curl /health/ready` on localhost is still fine;
  it needs no session.
- Replacing a file in `public/` under the same name does not reliably replace what
  `next/image` serves. The optimized derivatives live in `.next/cache`, which is a named
  volume that survives `restart`, and clearing that directory did not evict all of them —
  some widths kept returning the previous image while others were correct, which looks like
  a rendering bug rather than a cache. Import images instead (`import x from "./x.webp"`):
  Next fingerprints the URL from the file contents, so a changed file is a changed URL, and
  it reads `width`/`height` off the file rather than trusting numbers typed by hand. Both
  problems bit at once when the diagram was swapped for one with a different aspect ratio.
- Route params beat query strings for anything the first client render needs.
  `useSearchParams()` is empty on that render; a page that redirected when its `?id=` was
  missing bounced users away before hydration finished.
- **Express 4 does not catch async handler rejections** — an `async` route that throws
  produces an unhandled rejection, and Node 22 exits on those, so the whole API dies
  instead of returning 500 and the error middleware in `index.ts` never runs.
  `GET /api/organizations/mine` was enough to do it: no such route, so it matched
  `GET /:id`, and Prisma raised P2023 on a non-UUID. Route files therefore import
  `Router` from `lib/async-route.js`, not from `express` — keep it that way for new
  route files. Both routers also 404 a non-UUID `:id` in `router.param()`.
- `seed:demo` wipes `attachment.attachment`, but `legal.legal_document_version.attachment_id`
  is an FK into it and those rows are master data published by `seed:masters`. Deleting the
  whole table violates `legal_document_version_attachment_id_fkey` and the demo seed dies on
  its first statement. It now excludes `ownerType = LEGAL_DOCUMENT_VERSION`.
- The URL of the request's A0 does not change when the file is regenerated — a new attachment
  id, but the browser is handed the same request-scoped path — so an `<iframe>` serves the PDF
  it cached and whoever just signed sees a copy without their own name on it. The screen passes
  a `reloadKey` query parameter to bust it. Same class of problem as the `next/image` cache
  further down, different cache.
- The ThaID sandbox sits behind a WAF that blocks any user agent containing
  `HeadlessChrome` — it answers with an HTML page saying "Web Page Blocked!" instead of
  redirecting, which reads like a broken client. Screenshot runs must override the user
  agent. Its login page also polls for the QR scan forever, so `waitUntil: "networkidle"`
  never resolves there.
- The client credentials registered for this project (`assets/thaid/env_dev.txt`) are pinned to
  **`https://bdi.thammasorn.org/auth/callback/thaid` and nothing else** — `localhost:3000`, any
  other port, and the `http://` form of the public domain all answer
  `400 invalid_request — redirect url mismatch`. That is the reverse of what was true until
  2026-08-16, and DOPA changed it without telling anyone: they granted the `pid` scope and
  swapped the redirect URI in the same edit, found only by probing the authorize endpoint on
  2026-09-02. So **only `main` can use the project's own credentials**, and every dev checkout
  must use DOPA's sandbox demo client, which accepts any `redirect_uri` and grants `pid`
  (`assets/thaid/thaid sandbox.postman_environment.json`). When ThaID behaves oddly, probe
  `/api/v2/oauth2/auth/` with a deliberately wrong scope, client and redirect first: three 400s
  are what proves the endpoint is still validating rather than waving everything through.
- DOPA's `sub` is the 13-digit national ID — verified on both the demo client and the
  project's client, with `scope=openid` and nothing else. So the CID comparison is
  recoverable without the `pid` scope. It is deliberately not wired up yet: OIDC does not
  promise `sub` is anything in particular, and if production issued a pairwise opaque `sub`
  instead, comparing it to `cid` would revoke activation keys for legitimate users. Ask DOPA
  what `sub` is before relying on it — `docs/07-thaid-integration.md` §4.3. Their sandbox
  does publish `/.well-known/openid-configuration`, and it says
  `subject_type_supported: ["public"]`, so the pairwise scenario is off the table there;
  production is still a different system. That document also answers PKCE (not advertised)
  and refresh tokens (the grant is supported) — §4.4 has the whole reading of it.
- Giving BDI staff a real organisation broke every automatic assignment. The assignee picker was
  called with `organizationId: null` to mean "BDI side, no organisation", which after
  2026-08-16 matches nobody — `POST /:id/submit` answered 503 `no_reviewer` on both journeys
  while the officers were sitting right there. Its replacement `roleHolderId()` keeps the same
  trap: BDI lookups must pass `BDI_ORGANIZATION_ID`, and `undefined` (not `null`) is what means
  "any organisation".
- `publicAttachment()` used to return the slot as `attachmentType`, but every screen (and the
  `Attachment` type in `frontend/lib/types.ts`) reads `kind`. `a.kind` was `undefined`
  everywhere, so the preview page never found the generated PDF and **"นำส่งคำขอ" stayed
  disabled in both journeys** although the API had built the file. It returns `kind` now.
- `decodeOriginalName()` (multer hands `originalname` over as latin1) must only touch names
  that came in over multipart. Running it on a filename the code wrote itself turns Thai into
  mojibake — that is why uploads go through `uploadedFile(req.file)` and `storeAttachment`
  no longer decodes.
- `rows()` in `pdf.ts` measured only the value column, so a label that wrapped to two lines had
  the divider drawn through it and the next row on top of it. It takes the taller of the two now.
- Postman reads `{{var}}` from the environment before the collection, so a name declared in
  **both** scopes always comes from the environment. All three
  `docs/*.postman_environment.json` files declared an empty `organizationId` and
  `activationKeyId` — the two ids the collection's own Tests scripts capture — which shadowed
  every captured value: `POST /api/admin/invitations` went out with `"organizationId": ""` and
  answered 400 `validation`, revoke and PATCH answered 404, and `D` quietly listed *all*
  organizations instead of fetching one and still passed. Ids captured at runtime belong in
  collection variables only; an environment carries `baseUrl`, `adminToken`, `logToken` and
  `logReader` and nothing else (the last two are for `bdi-activity-log`). The same goes for the
  inputs a reader types — `readReason`, `person`, `requestNumber`, `reference`, `issueFingerprint`
  … are collection variables. The admin collection has **no** pre-request scripts: a request whose
  captured id is still empty goes out and answers 400 or 404, so read the response.
  `bdi-activity-log` has four kinds: the one-line collection script that sends `readReason` as
  `x-log-reason` (percent-encoded — a raw Thai header arrives as latin1 bytes and is refused);
  G5's, which sets the request-local `weekAgo` its `from` reads; a guard on G6, G8, E2 and E3 that
  skips the request (`pm.execution.skipRequest()`, or throws on a Postman too old to have it) and
  names what to fill in or run first; and E4's, which is that guard over **three inputs the reader
  types** (`issueFingerprint`, `issueStatus`, `issueReason`) and then sets the request-local
  `issuePath` / `issueReasonEscaped` its URL and body read. **E4 must never run on a captured
  value** — until 2026-09-30 it took E1's auto-captured `errorFingerprint` and a sample reason in
  its body, so running the collection as a whole resolved the newest open issue with the words
  "แก้แล้วในรุ่น <SHA>"; its test now blanks the three inputs after a 200, and the API refuses a
  reason still holding `<…>` or `{{…}}`. Newman sends a request whose pre-request script *throws*,
  so the skip is what actually stops it there. `console.table` does not exist in newman's
  sandbox — the collection's tests fall back to `console.log` per row, and anything a test
  captures is set before it prints.
- **An environment's `adminToken` and `logToken` are committed empty — run
  `python3 docs/tools/check-postman-secrets.py` before committing any Postman file.** `0d0a0d4` (2026-09-24) committed the real production
  token in `bdi-public`, and it reached Bitbucket and the public GitHub `origin` before anyone
  noticed; the rule above was written down and did not stop it. The check goes by variable
  *name*, not `type`, because `bdi-dev-checkout` declares its token `type: "default"`. With no
  arguments it reads every `docs/*.postman_*.json`, the collection included. In each file it checks
  environment `values`, collection and folder `variable`, headers, query params and `auth`
  parameters, and accepts only an empty value, the `dev-…-change-me` placeholder or a
  `{{variable}}` reference. Until 2026-09-29 it read only environment `values`, so a real token
  pasted into the collection's own `adminToken`, which is where its description says to paste it,
  passed with exit 0. Scripts and request bodies are still not checked. `0d0a0d4` also blanked
  every value in `.env.example`, so `new-dev.sh` checkouts could not boot until it was restored.
- Prisma reports "cannot reach the database" as **two** classes that keep the code in different
  fields. A pool that was connected and then lost the server raises
  `PrismaClientKnownRequestError` with `code: "P1001"`; a client that never connected raises
  `PrismaClientInitializationError`, which carries `errorCode` instead. Handling only the first
  looks correct — until the database is down at boot, when the API answers 500 again. Both are
  mapped in `index.ts`, and an initialization failure answers 503 even when it carries no code.
- **`req.ip` is whatever the caller wrote.** `trust proxy 1` takes it from the last
  `X-Forwarded-For` entry, and nothing in this stack appends the real peer: the backend is
  reachable without the proxy, and the Next proxy (`app/api/[...path]/route.ts`) forwards the
  browser's `X-Forwarded-For` as sent, because Next fills that header from the socket only when
  it is absent (`??=` in `base-server.js`). So through the site too it can be any text of any
  length. It is only the caller's address where an edge in front appends it. On `main` that edge
  is Cloudflare; Cloudflare's docs say it appends, but nobody has checked that for our tunnel —
  an open question, not a fact. Wherever the backend (`:4000`) or the site (`:3000`) is reached
  without Cloudflare — the LAN, every dev checkout — the address in audit is whatever the caller
  wrote. Dropping the header in the proxy is not a fix, because every user would then share
  the frontend container's address; keeping it was decided on 2026-09-30. The proxy does replace
  `x-correlation-id` with a fresh one on every request and strips `x-report-*`, so a browser
  cannot plant rows in someone else's trace or pose as the Next server's error reporter. Every `ip_address` column is `VARCHAR(64)`. Until 2026-09-28 a 100-character
  value made the OTP step answer 400, because the session insert failed, so that user could not
  log in at all. It also made every `audit_event` row of the request vanish, since `logAudit`
  swallows its own failure, and admin-token and password guessing could run with no trace.
  Take the address from the context (`currentContext()?.ipAddress`) or from `clientIp(req)` in
  `lib/context.ts`. Both keep only what `net.isIP()` accepts, with the IPv6 zone dropped. Never
  write `req.ip` to a column.
- **A middleware that calls `next` from a stream event drops the request context.** multer
  (busboy) calls it from the socket's `data`/`finish` events, which run outside the
  `AsyncLocalStorage` store of `lib/context.ts`. Every handler after a real-size upload therefore
  ran with no store: until 2026-09-29 a 759 KB appointment order was audited as actor `SYSTEM`,
  source `request-service`, no IP and a fresh correlation id, while a 45-byte test PDF looked fine
  because its body arrived with the headers. `wrap()` in `lib/async-route.ts` now binds `next` with
  `AsyncResource.bind`, so routes built on that `Router` are covered. A middleware mounted with
  `app.use` in `index.ts` is not; `express.json` is safe only because raw-body binds its own
  callback. Test uploads with a file of realistic size.
- **`req.baseUrl` and `req.originalUrl` are what the caller typed, not what Express matched.**
  Express matches mount paths case-insensitively and decodes `%xx` in route params, and
  `GET http://host/api/…` (absolute-form) routes like `/api/…`. So `/API/Admin/Users/%65…` reaches
  `GET /api/admin/users/:id`, while `baseUrl` says `/API/Admin/Users` and the raw id segment is not a
  UUID. Until 2026-10-01 the admin access record matched its subject table against that `baseUrl`
  and took the id out of `originalUrl`, so such a view of a person's e-mail and CID was recorded
  without saying whose. Take ids from `req.params` (or `routeId` in the context), and routes from
  the context, whose mount part `wrap()` lowercases. To learn whether a request reached a router,
  mark it at that router's mount (`markLogApiRequest`). Don't regex-test the URL.
- **Never print a body-parser error.** The `entity.parse.failed` error carries the raw body in
  `err.body`, and V8's message can quote it too (`Unexpected token 'S', ..."assword": S...`). The
  final error middleware used to `console.error(err)` it, so a truncated login JSON put the
  plaintext password in `docker logs`. It now answers 400 `validation`, 413 `payload_too_large` or
  415 `unsupported_media_type` from a branch that prints nothing. That branch recognises the error
  by **where it came from**, not by its shape: `parseJsonBody()` in `index.ts` wraps `express.json`
  and turns every 4xx it raises into a `RequestBodyError` that keeps only the status. Matching on
  shape (`typeof err.type === "string"`) missed a corrupt `Content-Encoding: gzip`/`deflate` body,
  which body-parser raises as `createError(400, zlibError)` with no `type`, so it still answered
  500 and printed a stack. Other 4xx branches of that middleware (`DocumentRenderError`, Prisma
  codes mapped to 409/400/404) do print, on purpose; the silence is for body errors only.
- **Never hand an error, or its `message`, to `console.*` — call `captureError()`**
  (`lib/error-capture.ts`). It prints one scrubbed line carrying the event id, with or without the
  log store, and a `console` line beside it should say only where it happened and point at that
  `[capture]` line. Raw error text carries data. When Postgres refuses a row, Prisma quotes the
  whole row in `detail: Some("Failing row contains (…)")`: actor id, before/after JSON, IP, UA and
  name. A raw query quotes it as a `DETAIL:` line. Nodemailer quotes rejected recipient addresses,
  and DOPA's `error_description` is theirs to fill. Two sources print on their own, and both are
  closed now. Prisma's `log: ["error"]` printed the whole message before the capture ran, so
  `db.ts` takes its log as events and prints `databaseLogLine()`. Express's finalhandler prints
  `err.stack` raw, so the error middleware never passes an error on with `next(err)`. After headers
  are sent, it destroys the socket itself (checked 2026-09-30, with a `CHECK (false) NOT VALID`
  probe constraint and a route that wrote before throwing). `scrubText()` in `lib/redact.ts` cuts
  the database detail first, before any other rule. Its other rules are a backstop, not a licence to
  print.
- **A changed `LOG_HASH_KEY` needs a rebuild of the Mongo copy, and a rebuild is one command.** The
  `cid#` / `email#` keys in `activity.hashKeys` are HMACs under that key, so after a rotation
  `x-log-cid` / `x-log-email` find nothing in documents written before it. The worker notices, since
  `relay_state.hashKeyFp` records the key that built the copy, but it only warns once per process
  (`log-relay:hash-key-changed`) and does not fix it. A change to the projection (`SCHEMA_VERSION`
  in `lib/activity-shape.ts`) is the same. Run this as root or `bdi_worker`:
  `db.relay_state.updateOne({_id: "audit_event"}, {$set: {rebuildRequestedAt: new Date()}})`.
  Within about 5 s the worker deletes the `source: "audit_event"` documents in chunks. It then clears
  the cursor, `hashKeyFp`, `schemaVersion` and `caughtUpAt` in one update and refills from the first
  row. **Don't** use the old two-step (`deleteMany`, then `$unset` the cursor by hand): until the
  second command lands, the cursor still stands, so an hourly reconcile counts Mongo 0 against
  Postgres N. It then warns that the relay missed N rows (43,498 on 2026-10-01). **Never delete the
  whole `relay_state` document**: it also holds the size-ceiling figures and `lastPruneAt`. A rebuild
  cannot bring back `audit_fallback` or `http` (admin access) documents, which exist only in Mongo
  and keep their old keys. Rows `seed:demo` has wiped from Postgres are gone from the copy for good.
  The header of `workers/log-relay.ts` has the whole procedure.
- **A Mongo that stops answering for a couple of seconds clears the driver's pool, whatever
  `maxTimeMS` says.** `maxTimeMS` below `socketTimeoutMS` (`MONGO_COMMAND_MAX_MS`) only makes a
  *slow but live* server cancel its own command. An operation's own socket timeout closes only its
  connection. What clears the pool is the driver's monitor. Its streaming `hello` waits
  `connectTimeoutMS` (2 s) past each 10 s heartbeat, so a pause, frozen host or network drop that
  crosses a heartbeat by more than that interrupts every in-flight command with
  `PoolClearedOnNetworkError`. Reads retry once. Writes are never retried on the standalone mongod
  every stack runs, so treat any multi-command Mongo job as one that can stop halfway. Count its
  progress as it goes, the way prune does (`runPrune` in `workers/log-relay.ts`, reproduced
  2026-10-01).
- **Anything a caller without credentials can make the backend store needs a byte budget, not
  only a per-minute cap.** A rate cap times a retention of 30 to 400 days has no practical bound,
  and reaching `LOG_STORE_MAX_MB` switches off what matters more: every server error event, and
  with it the sustained-5xx alert, which counts events. Three things draw from
  `lib/untrusted-budget.ts`, 25% of the ceiling between them per backend process: browser reports,
  `/api/admin*` calls whose token was rejected or never checked (`via: "ANONYMOUS"`), and error
  events of requests with no credential (`isAnonymousRequest()` in `lib/context.ts`: no session
  actor, no accepted admin or log token). The last one covers any route that answers 5xx to
  anyone, such as `POST /api/auth/thaid/start` → 501 wherever ThaID is not configured. Until
  2026-10-01 its reference stubs (`keepReference()`) were charged to nothing and limited only to
  120 a minute, about 170,000 a day that live 90 days. Full events stop at the reserve and stubs
  spend it; past that only the issue counter moves, and a route only anonymous callers reach then
  stores no events, so its sustained-5xx alert goes quiet too. Anonymous stubs also get at most 60
  of the 120 a minute, so signed-in users keep the other half. "Anonymous" is decided at capture
  time: a route that never reads the session (`/api/auth/*`) is anonymous even with a cookie, and
  so is a failure inside `requireAuth` itself. Anonymous admin access records live 90 days, not
  their category's 400 (`ANONYMOUS_ADMIN_ACCESS_DAYS`), and their summary never closes to open
  another; it truncates its keys instead. Admin access records whose token was **accepted** are
  written even over the ceiling, like audit fallbacks, because they are the trail step 8 exists
  for. That exemption has its own bucket, though (`admin-token`, 5% of the ceiling over 400 days,
  charged only while `over_quota`). When it runs out, singles fold into summaries that wait for
  it, and summaries still waiting at shutdown are written anyway; `/status` shows it as
  `adminTokenOverQuotaAllowance`. Before that, a leaked token's summaries closed and reopened
  without limit (`SUMMARY_CLOSED_MS` 0), so the store grew past the ceiling with no bound. Until 2026-10-01, token-less calls carrying random `?cid=` / `?q=` / `?email=`
  values, or random tokens, opened a new summary every 20 to 67 calls with no limit. So filling
  the store was the first step to reading every CID with a leaked token without leaving a record.
- **The MongoDB passwords take effect only on an empty volume.** `MONGO_ROOT_PASSWORD`,
  `MONGO_BACKEND_PASSWORD` and `MONGO_WORKER_PASSWORD` are read by the image's init and by
  `mongo/init/01-users.js` the first time `mongo-data` is empty. Changing `.env` afterwards changes
  nothing inside the volume, and backend and worker then fail to log in (`logStore: down`,
  `Authentication failed`). To change one: edit `.env`, recreate `mongo` (`up -d --no-deps mongo`)
  so the container sees it, rerun `01-users.js` as root with the command at the top of that file,
  then recreate backend and delivery-worker, whose URI was built when they were created. Skip the
  `mongo` recreate and the script writes the old password back while printing that it updated the
  user. Root's own password changes only with `db.changeUserPassword`. Passwords go into the URI
  unencoded, so use hex. The prod overlay refuses to start `mongo` with the `dev-…-change-me`
  samples. On `main/` the volume is production's log: **never `down -v` there**. `docs/21` §3.12.
- **The log store's kill switch is `LOG_STORE_ENABLED=false`, not an empty URI.** Compose never reads
  `MONGODB_URI` from `.env`. It builds the URI from the passwords, or takes `MONGODB_BACKEND_URI` /
  `MONGODB_WORKER_URI`, and `${…:-…}` treats an empty override as unset and puts the default URI
  back. So a blank URI leaves the log store on. Set the flag to `false` in `.env` and recreate
  backend and delivery-worker (`up -d --no-deps backend delivery-worker`, no build). The driver is
  then never loaded, and `/health/ready` shows `disabled`. `docs/21` §5.11.
- **The dev delivery-worker runs `tsx` without watch** (`npm run worker:delivery`), unlike the
  backend's `tsx watch`. An edit to code the worker runs (the relay, prune, the alert loop, email
  rendering, anything under `lib/` it imports) does nothing until
  `docker compose restart delivery-worker`.
- **On the shared dev machine `/` fills up, and Docker's images and build cache live there.** The
  daemon uses the containerd snapshotter, so images and BuildKit cache sit in `/var/lib/containerd`
  on `/` (about 2 GB free), even though `docker info` shows the root dir `/hdd1tb/docker`, where only
  volumes go. Compose also writes build metadata to `$TMPDIR`. Build as a separate step,
  `TMPDIR=/hdd1tb/tmp docker compose … build`, before `up -d`, so a build that fails for space
  touches nothing that is running. `docker builder prune -f` frees cache when `/` is tight. A full
  `/` makes every shell command fail.


## Notion

Work is tracked in Notion, not in this repo's issues.

- Project page: **Government Datahub Platform**
  https://app.notion.com/p/3aeee3954ee8800d9468cbb1982655e3
- Task database on that page: **Task Board**
  https://app.notion.com/p/3b9ee3954ee880b2a324ffad3a38e1ae

The spec pages (user journeys, Authentication & User Account, Database Design, Admin Portal)
hang off the project page. `docs/` is the expanded, buildable version of those — when the two
disagree, ask; don't silently follow one.

Each Task Board card is one unit of work. **Write progress back onto its card as you go — every
time, not only when asked.** The board is how everyone who is not reading the repo sees what is
happening; work that exists only as commits is invisible to them, and the questions raised along
the way get lost.

Append a dated section rather than rewriting the card, so the history reads in order. Cover what
was done, what was decided and why, what broke, what was verified, and what is still outstanding
as checkboxes. Correct anything earlier on the card that the new work has made untrue — a card
that contradicts itself is worse than one that is out of date. Say plainly when something is
*not* finished (a branch not pushed, work not merged); a card listing only successes reads as
done. Open questions belong on the card too, since that is where the person who can answer them
will look.

## Starting a task

One task, one branch, one checkout. Both the branch and the directory are named after the
Task Board card, so `git branch` and `ls dev/` answer the same question.

```bash
./new-dev.sh 04 setup-database-from-bdi-schema
#            ^^ port slot, still two digits — see the machine notes
```

That creates `dev/dev_<YYYYMMDD>_<branch>/`, checks out the branch, and writes the port
overrides. Then publish the branch immediately, before writing any code:

```bash
git push -u origin setup-database-from-bdi-schema
```

Pushing first is the point: it means the work is recoverable from the moment it starts, and
other people can see the task is being worked on rather than discovering it at merge time.

**Branch name** — the card title in kebab-case. "Setup Database from BDI Schema" becomes
`setup-database-from-bdi-schema`. No prefixes; the card title already says what it is.

**Directory** — `dev/dev_<YYYYMMDD>_<branchname>`, where the date is the day the checkout was
made. Two checkouts of the same branch on different days are a normal thing to want; the date
keeps them apart, and it makes stale checkouts obvious in `ls dev/`.

Checkouts made before this convention (`dev/dev_01`, `dev_02`, `dev_03`) keep their names.
Don't rename them — the compose project name is derived from the directory, so renaming
orphans the containers and volumes.

## Commits

Subject lines are plain statements of what changed, in the imperative, with no `feat:` /
`fix:` prefixes — read `git log` before writing one. The body explains **why**: what was
observed, what the cause turned out to be, what was decided and what was rejected. A commit
that only restates its diff in prose is not worth the body.

Cutovers that break the build halfway (a schema replacement, say) are still split into
reviewable commits, but say so in the message — someone will try to bisect it eventually.