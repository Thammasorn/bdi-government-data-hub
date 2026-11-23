/**
 * เก็บค่าของเอกสาร (`legal.document_snapshot`) ให้การลงนามที่เกิดก่อนมีตารางนี้
 * (card "[Enhance] Legal Document Management" 2026-11-23, กรณีทดสอบชุด J ใน docs/26)
 *
 * ตั้งแต่มีตารางนี้ ทุกครั้งที่ลงนาม ระบบเก็บค่าของทุกช่องในเอกสาร ณ ตอนนั้น และเอกสารที่ลงนามแล้วพิมพ์จากค่านั้น
 * (สดแค่บรรทัดพิมพ์) การลงนามก่อนหน้านี้ไม่มีค่าเก็บไว้ จึงยัง render สดจากข้อมูลปัจจุบัน — สคริปต์นี้เก็บให้ด้วย
 * **ข้อมูล ณ ตอนที่รัน** ซึ่งดีที่สุดที่ทำได้ (ย้อนรู้ไม่ได้ว่าตอนลงนามข้อมูลเป็นอย่างไร) และเป็นสิ่งที่เอกสารแสดงอยู่แล้วก่อนรัน
 * เนื้อหาจึงไม่เปลี่ยน แต่หลังรัน การแก้ข้อมูลหน่วยงานหรือเปลี่ยนผู้มีอำนาจจะไม่เปลี่ยนเอกสารที่ลงนามแล้วอีก
 *
 * - คำขอลงทะเบียนหน่วยงาน / ชุดข้อมูล: ข้อมูลของคำขอ (เหมือนที่ render อยู่)
 * - งานลงนามเวอร์ชันใหม่: ข้อมูลหน่วยงานปัจจุบัน + บัญชีของผู้มีอำนาจที่ลงนามงานนั้น
 * - ไล่ตามเวลาลงนาม: แถวของ BDI ต่อจากค่าของหน่วยงานที่เพิ่งเก็บ
 *
 * **รอบแรกพิมพ์รายงานอย่างเดียว** ใส่ --write เพื่อบันทึก · รันซ้ำได้ ด่านที่มีค่าแล้วถูกข้าม
 *
 *   docker compose exec backend npm run backfill:signed-document-values
 *   docker compose exec backend npm run backfill:signed-document-values -- --write
 *   docker compose exec backend npm run backfill:signed-document-values:prod -- --write   # main (production build)
 */
import { prisma } from "../db.js";
import { backfillSignedDocumentValues } from "../lib/signed-document-backfill.js";

await backfillSignedDocumentValues(process.argv.includes("--write"));
await prisma.$disconnect();
