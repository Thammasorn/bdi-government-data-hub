-- ตารางจำนวนหลังดำเนินการ ณ ตอนที่คำขอเปลี่ยนแปลงผู้แทนปิด (ยืนยัน · ไม่อนุมัติ · ยกเลิก)
-- คำขอที่ปิดไปก่อนหน้านี้ไม่มีค่า และหน้าจอไม่แสดงตาราง — ไม่ต้อง backfill
ALTER TABLE "organization"."representative_change_request" ADD COLUMN "headcount_snapshot_json" JSONB;
