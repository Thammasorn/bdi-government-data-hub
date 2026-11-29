# 27 · ขึ้นระบบ: ค่าของเอกสารที่ลงนามแล้ว (`legal.document_snapshot`)

คู่มือสำหรับผู้ดูแลระบบที่นำเวอร์ชันนี้ขึ้น production **ทุกแห่ง** (เครื่อง `main/` ของโครงการ, Azure หรือที่อื่น)
ที่มาและการทำงานอยู่ใน `docs/22` §7 · กรณีทดสอบชุด J ใน `docs/26`

## 1 · เปลี่ยนอะไร

ก่อนเวอร์ชันนี้ เอกสารที่ลงนามแล้ว (A0–A3, A4) ถูกสร้างใหม่ทุกครั้งที่เปิด ด้วยข้อมูล**ปัจจุบัน** — แก้ชื่อหน่วยงาน ที่อยู่
หรือเปลี่ยนผู้มีอำนาจแล้ว เอกสารที่ลงนามไปแล้วเปลี่ยนตาม ตั้งแต่เวอร์ชันนี้ ทุกครั้งที่ลงนาม ระบบเก็บค่าของทุกช่องในเอกสาร
ลงตาราง `legal.document_snapshot` และเอกสารที่ลงนามแล้วพิมพ์จากค่านั้น สดอยู่แค่บรรทัด "พิมพ์จากระบบโดย … เมื่อ …"

การขึ้นระบบมีสองส่วน และต้องทำ**ทั้งสองส่วน**:

| ส่วน | ทำอะไร | ทำเองไหม |
|---|---|---|
| migration `20261123151159_document_snapshot` | สร้างตาราง `legal.document_snapshot` (ตารางใหม่อย่างเดียว ไม่แก้ข้อมูลเดิม) | อัตโนมัติ — backend รัน `prisma migrate deploy` ตอนบูต |
| backfill `backfill:signed-document-values` | เก็บค่าให้การลงนามที่เกิด**ก่อน**ขึ้นเวอร์ชันนี้ | **ต้องสั่งเอง หนึ่งครั้ง** |

ถ้าข้ามการ backfill เอกสารที่ลงนามก่อนขึ้นเวอร์ชันนี้จะยังอ่านข้อมูลปัจจุบันเหมือนเดิม (ไม่พัง แต่ยังเปลี่ยนตามเมื่อมีคนแก้ข้อมูลหน่วยงาน)

**ข้อจำกัดของ backfill ที่ต้องรู้**: ระบบย้อนรู้ไม่ได้ว่าตอนลงนามข้อมูลเป็นอย่างไร backfill จึงเก็บข้อมูล **ณ ตอนที่รัน** —
ซึ่งเท่ากับสิ่งที่เอกสารแสดงอยู่แล้ว เนื้อหาเอกสารจึงไม่เปลี่ยนตอนรัน แต่หลังจากนั้นจะไม่เปลี่ยนอีก
**ให้รันทันทีหลังขึ้นระบบ ก่อนมีใครแก้ข้อมูลหน่วยงานหรือเปลี่ยนผู้มีอำนาจ**

## 2 · ก่อนเริ่ม

- เวอร์ชันที่จะขึ้นต้องมี migration ก่อนหน้าครบ โดยเฉพาะ `20261119120000_organization_access_and_legal_reacceptance`
  — ไม่ต้องทำอะไรเพิ่ม `migrate deploy` รันตามลำดับให้เอง
- เครื่องที่ดิสก์เต็มง่าย (เช่นเครื่องโครงการ `/` ~97%): `docker builder prune -af` ก่อน build
- **สำรองฐานข้อมูลก่อนทุกครั้ง**

## 3 · ขั้นตอน (docker compose — เครื่อง `main/` และเครื่องที่ใช้ compose แบบเดียวกัน)

```bash
cd <โฟลเดอร์ที่รัน production>          # เครื่องโครงการ: /hdd1tb/bdi-project/main

# 1) สำรองฐานข้อมูล
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  > ../backups/bdi-<site>-$(date +%Y%m%d)-before-document-snapshot.sql
tail -c 200 ../backups/bdi-<site>-*-before-document-snapshot.sql   # ต้องจบด้วยบรรทัด \unrestrict … = dump ครบ

# 2) เอาโค้ดเวอร์ชันใหม่มา (pull / merge ตามที่ไซต์นั้นทำ)

# 3) build แยกขั้น — build พังก็ไม่แตะของที่รันอยู่ · ต้องใช้ไฟล์ compose ทั้งสองไฟล์
TMPDIR=<โฟลเดอร์ชั่วคราวนอก /> GIT_SHA=$(git rev-parse --short HEAD) \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml build

# 4) ขึ้นระบบ — backend รัน migrate deploy ตอนบูต
GIT_SHA=$(git rev-parse --short HEAD) \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build
docker compose logs backend --since 5m | grep -iE 'migrat|listening|error'
#   ต้องเห็น "Applying migration `20261123151159_document_snapshot`" (หรือ "No pending migrations" ถ้าเคยรันแล้ว)
#   และ "[backend] listening on …"

# 5) ตรวจว่าตารางมีแล้ว
docker compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"select count(*) from legal.document_snapshot\""

# 6) backfill — รอบแรกดูอย่างเดียว ไม่เขียนอะไร
docker compose exec backend npm run backfill:signed-document-values:prod
#   พิมพ์: "การลงนามทั้งหมด N · ยังไม่มีค่าของเอกสาร M" และ "จะเก็บ X ด่าน · ข้าม Y"
#   แถว "ข้าม …" = ไม่พบข้อมูลคำขอหรือเวอร์ชันที่ลงนาม (ปกติไม่มี) — จดไว้ ดูข้อ 5

# 7) backfill จริง
docker compose exec backend npm run backfill:signed-document-values:prod -- --write
#   พิมพ์: "เก็บแล้ว X ด่าน · ข้าม Y"

# 8) ตรวจผล — การลงนามที่ยังไม่มีค่าต้องเป็น 0 (หรือเท่ากับจำนวนที่ "ข้าม")
docker compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"
  select count(*) as signatures_without_snapshot
  from signature.signature_confirmation c
  where c.subject_type in ('ORGANIZATION_REGISTRATION_REQUEST','ORGANIZATION_LEGAL_APPROVAL','DATASET_REGISTRATION_REQUEST')
    and not exists (select 1 from legal.document_snapshot s where s.review_task_id = c.review_task_id)\""
```

`:prod` คือสคริปต์ที่คอมไพล์แล้ว (`node dist/scripts/backfill-signed-document-values.js`) — image ของ production ไม่มี `tsx`
บน dev checkout ใช้ `npm run backfill:signed-document-values` (ไม่มี `:prod`)

## 4 · ไซต์ที่ไม่ได้ใช้ docker compose (เช่น Azure Container Apps ตาม `docs/20`)

ลำดับเหมือนข้อ 3 ทุกขั้น ต่างแค่วิธีสั่ง:

1. สำรองฐานข้อมูล (snapshot ของ Azure Database for PostgreSQL หรือ `pg_dump` จากเครื่องที่ต่อถึง)
2. deploy image ใหม่ของ backend, worker, frontend — backend รัน `npx prisma migrate deploy` ตอนบูตเหมือนกัน
   ตรวจ log ของ backend ว่ามี migration `20261123151159_document_snapshot` และบรรทัด `listening`
3. backfill จาก container ของ backend ตัวใดตัวหนึ่ง (รันครั้งเดียวพอ ไม่ต้องทุก replica):
   ```bash
   node dist/scripts/backfill-signed-document-values.js            # ดูอย่างเดียว
   node dist/scripts/backfill-signed-document-values.js --write    # เขียนจริง
   ```
   (Azure: `az containerapp exec --name <backend-app> --resource-group <rg> --command "<คำสั่งข้างบน>"`
   หรือสั่งเป็น job ครั้งเดียวจาก image เดียวกัน โดยใช้ environment variables ชุดเดียวกับ backend)
4. ตรวจผลด้วย SQL ในข้อ 3 ขั้นที่ 8

## 5 · หลังขึ้นระบบ

- **ตรวจด้วยตา**: เปิดเอกสาร A0 ที่ลงนามแล้วของหน่วยงานหนึ่ง (เมนู หน่วยงาน → เอกสารทางกฎหมาย → ดูรายละเอียด → ดูเอกสาร) จดชื่อหน่วยงาน
  ผู้มีอำนาจ และวันที่ แล้วเปิดอีกครั้งด้วยบัญชีอื่น — ต่างได้เฉพาะบรรทัด "พิมพ์จากระบบโดย" กับเวลาใต้บรรทัดนั้น
- **แถวที่ "ข้าม"**: การลงนามที่หาข้อมูลคำขอหรือเวอร์ชันไม่เจอ (เช่นคำขอที่ถูกลบไปแล้ว) เอกสารพวกนั้นยัง render สดเหมือนก่อนขึ้นระบบ
  ไม่ต้องทำอะไรถ้าไม่มีใครเปิดได้แล้ว ถ้าเปิดได้ ให้แจ้งทีมพัฒนาพร้อม id ที่สคริปต์พิมพ์
- **รันซ้ำได้**: การลงนามที่มีค่าแล้วถูกข้าม — รันซ้ำไม่เขียนทับค่าเดิม
- การลงนามหลังขึ้นระบบได้ค่าอัตโนมัติ ไม่ต้องรัน backfill อีก

## 6 · ถ้าต้องย้อน

- **ย้อนโค้ด** ไปเวอร์ชันก่อนหน้าได้เลยโดยไม่ต้องแตะฐานข้อมูล — โค้ดเดิมไม่รู้จักตาราง `legal.document_snapshot` และไม่อ่านมัน
  (เอกสารกลับไปอ่านข้อมูลปัจจุบันเหมือนก่อนขึ้นระบบ) ขึ้นเวอร์ชันนี้อีกครั้งภายหลัง ค่าที่เก็บไว้ยังใช้ได้ ไม่ต้อง backfill ซ้ำ
- **ไม่ต้องลบตาราง** ถ้าจำเป็นจริง: กู้จาก backup ของข้อ 3 ขั้นที่ 1 — อย่าลบตารางหรือแถวใน `_prisma_migrations` ด้วยมือ
  เพราะ `migrate deploy` ครั้งถัดไปจะสร้างซ้ำหรือปฏิเสธการบูต
- ข้อควรระวังหลังขึ้นระบบ: ทุกอย่างที่ลบ `review.review_task` ต้องลบ `legal.document_snapshot` ของ task นั้นก่อน (FK แบบ Restrict)
  โค้ดในระบบ (`seed:demo`, การลบคำขอชุดข้อมูลของแอดมิน) ทำให้แล้ว — สคริปต์ SQL ที่ลบด้วยมือต้องทำเอง

## 7 · บันทึกการขึ้นระบบ

**หมายเหตุจากการขึ้นระบบครั้งแรก (`main/`, 2026-11-23)**: ไซต์ที่เคย**ลบเวอร์ชันเอกสารด้วยมือ** (production ของโครงการล้างเวอร์ชันเก่า
2026-09-10 และ 2026-09-20 — ย้าย `legal_acceptance` ไปเวอร์ชันที่เหลือ แต่ `documentVersionIds` ใน payload ของการลงนามยังชี้เวอร์ชันที่ถูกลบ)
ใช้สคริปต์รุ่นแรกแล้วได้ "เก็บแล้ว N ด่าน · ข้าม 0" แต่ SQL ในข้อ 3 ขั้นที่ 8 ยังเหลือแถว — สคริปต์รุ่นปัจจุบันเลือกเฉพาะเวอร์ชันที่ยังมีอยู่
แล้วตกไปแหล่งถัดไปเอง **ให้รัน SQL ขั้นที่ 8 ทุกครั้ง** อย่าเชื่อแค่ข้อความสรุปของสคริปต์

| ไซต์ | วันที่ | commit | ผล backfill (เก็บ / ข้าม) | ผู้ทำ |
|---|---|---|---|---|
| `main/` (bdi-project) | 2026-11-23 | `5586ad9` + backfill fix | รอบแรก 85 / 0 — เหลือ 19 แถว A4 ที่ payload ชี้เวอร์ชันที่ถูกลบ (ดูหมายเหตุ) แก้แล้วรันซ้ำ | Claude (ตามคำสั่งเจ้าของงาน) |
