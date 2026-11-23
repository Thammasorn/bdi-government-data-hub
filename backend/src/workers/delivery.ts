/**
 * Delivery worker — ตัวส่งของ outbox `notification.notification_delivery`
 *
 * ก่อนย้ายสคีมา lib/mail.ts ถูกเรียกตรง ๆ ใน request handler ถ้า SMTP ช้าหรือล่ม
 * ผู้ใช้จะค้างรอไปด้วย และอีเมลที่ส่งไม่สำเร็จก็หายไปเฉย ๆ
 *
 * ดีไซน์กำหนดให้ delivery เป็นคิว มี attempt_count / next_retry_at / DEAD_LETTER
 * งานของ worker คือหยิบแถวที่ถึงเวลาแล้วมาส่ง และบันทึกผลกลับ
 *
 * ข้อกำหนดจากภาพใน sheet `notification_delivery`:
 * - "Delivery Worker ต้องใช้ Row Lock หรือกลไกเทียบเท่า เพื่อป้องกัน Worker หลายตัว
 *    ส่งรายการเดียวกันพร้อมกัน" → ใช้ SELECT … FOR UPDATE SKIP LOCKED
 * - attempt_count เริ่มที่ 0 · SENT ต้องมี sent_at · retry ต้องกำหนด next_retry_at
 * - "Sensitive Token หรือ Credential ห้ามเก็บในรูป Plain Text" → เก็บแค่ title/message
 *   ของ notification ไม่เก็บ payload ที่มีความลับ
 */
import { DeliveryStatus, OrganizationStatus, PrismaClient, SubjectType } from "@prisma/client";
import pg from "pg";

import { runWithContext } from "../lib/context.js";
import {
  FLUSH_ON_EXIT_MS,
  captureError,
  exitAfterFatal,
  flushErrors,
  initErrorCapture,
  recordRuntimeEvent,
} from "../lib/error-capture.js";
import { closeLogStore, startLogStore } from "../lib/log-store.js";
import { classifyDeliveryError } from "../lib/delivery-errors.js";
import { OUTBOX_CHANNEL } from "../lib/notify.js";
import { OutboxSecretError, decryptSecret } from "../lib/outbox-secret.js";
import { env } from "../env.js";
import { isOrganizationFrozen } from "../lib/organization-freeze.js";
import { startErrorAlerts, stopErrorAlerts } from "./error-alerts.js";
import { startInvitationReminders, stopInvitationReminders } from "./invitation-reminders.js";
import { startJiraWorker, stopJiraWorker } from "./jira.js";
import { startLogRelay, stopLogRelay } from "./log-relay.js";
import { startLogUpkeep, stopLogUpkeep } from "./log-upkeep.js";
import { renderAndSend } from "./render.js";

const prisma = new PrismaClient();

const BATCH_SIZE = 20;
const POLL_INTERVAL_MS = Number(process.env.DELIVERY_POLL_INTERVAL_MS ?? 15_000);
const MAX_ATTEMPTS = Number(process.env.DELIVERY_MAX_ATTEMPTS ?? 5);

/** exponential backoff แบบง่าย — 1, 2, 4, 8 นาที */
const backoffMs = (attempt: number) => Math.min(2 ** attempt, 16) * 60_000;

interface Claimed {
  id: string;
  notification_id: string;
  destination: string;
  attempt_count: number;
  correlation_id: string;
  secret_payload: string | null;
}

/** สถานะที่จบแล้ว — secret ต้องไม่อยู่ต่อแม้วินาทีเดียว (`notification_delivery.secret_payload`) */
const CLEAR_SECRET = { secretPayload: null, secretExpiresAt: null } as const;

/**
 * หยิบงานที่ถึงเวลาส่งแล้ว และล็อกไว้ในคำสั่งเดียว
 * SKIP LOCKED ทำให้ worker ตัวที่สองข้ามแถวที่ตัวแรกถืออยู่แทนที่จะรอ
 */
async function claimBatch(): Promise<Claimed[]> {
  return prisma.$queryRaw<Claimed[]>`
    UPDATE notification.notification_delivery d
       SET status = ${DeliveryStatus.PROCESSING}::notification."DeliveryStatus",
           processing_at = now(),
           updated_at = now(),
           version = d.version + 1
     WHERE d.id IN (
       SELECT id
         FROM notification.notification_delivery
        WHERE (
                status IN (${DeliveryStatus.PENDING}::notification."DeliveryStatus",
                           ${DeliveryStatus.FAILED}::notification."DeliveryStatus")
            AND scheduled_at <= now()
            AND (next_retry_at IS NULL OR next_retry_at <= now())
          )
          -- แถวที่ถูกหยิบแล้วค้างที่ PROCESSING เกิน 10 นาที = worker ตัวที่หยิบตายหรือถูก restart กลางชุด (bug scan ข้อ 4)
          -- เดิมไม่มีใครหยิบซ้ำ อีเมลไม่ถูกส่งตลอดไปและกดส่งซ้ำจากหน้าจอก็ไม่ได้ (still_sending) การส่งหนึ่งฉบับมีเพดานเวลา
          -- ไม่ถึงนาที (lib/mail.ts) แถวที่เก่ากว่านี้จึงไม่มีใครถืออยู่จริง — เหมือนที่ workers/jira.ts ทำกับงานของมัน
          OR (
                status = ${DeliveryStatus.PROCESSING}::notification."DeliveryStatus"
            AND processing_at < now() - interval '10 minutes'
          )
        ORDER BY scheduled_at
        LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
     )
    RETURNING d.id, d.notification_id, d.destination, d.attempt_count, d.correlation_id, d.secret_payload`;
}

/**
 * secret ที่เลยอายุ — อีเมลที่ยังไม่ออก (รอคิวหรือรอ retry) ถูกยกเลิกพร้อมลบ secret: รหัส/ลิงก์ที่หมดอายุแล้วส่งไปก็ใช้ไม่ได้ และ secret
 * ไม่ควรค้างในฐานข้อมูลนานกว่าที่มันใช้ได้ คำสั่งที่สองเป็นตาข่าย: แถวที่จบแล้วแต่ยังมี secret (ไม่ควรเกิด) ถูกลบทิ้ง
 */
async function expireSecrets(): Promise<void> {
  await prisma.$executeRaw`
    UPDATE notification.notification_delivery
       SET status = ${DeliveryStatus.CANCELLED}::notification."DeliveryStatus",
           secret_payload = NULL, secret_expires_at = NULL, next_retry_at = NULL,
           last_error_code = 'SECRET_EXPIRED',
           last_error_message = 'รหัสหรือลิงก์ในอีเมลหมดอายุก่อนส่งสำเร็จ จึงยกเลิกและลบทิ้ง',
           updated_at = now()
     WHERE secret_payload IS NOT NULL
       AND secret_expires_at <= now()
       AND status IN (${DeliveryStatus.PENDING}::notification."DeliveryStatus",
                      ${DeliveryStatus.FAILED}::notification."DeliveryStatus")`;
  await prisma.$executeRaw`
    UPDATE notification.notification_delivery
       SET secret_payload = NULL, secret_expires_at = NULL, updated_at = now()
     WHERE secret_payload IS NOT NULL
       AND status IN (${DeliveryStatus.SENT}::notification."DeliveryStatus",
                      ${DeliveryStatus.CANCELLED}::notification."DeliveryStatus",
                      ${DeliveryStatus.DEAD_LETTER}::notification."DeliveryStatus")`;
}

/**
 * รหัสของ SMTP ที่ใช้จัดกลุ่ม — `responseCode` ของ server (535 login ไม่ผ่าน, 550 ผู้รับถูกปฏิเสธ, 421 ช้าเกิน/เกินโควตา)
 * หรือ `code` แบบ `E…` ของ nodemailer และ socket (EAUTH, ECONNECTION, ETIMEDOUT, ECONNREFUSED) — ไม่ใช่ error ของ
 * SMTP (เช่น notification ถูกลบไปแล้ว P2025) ได้ null แล้วใช้ fingerprint ตั้งต้น
 */
function smtpCode(err: unknown): string | null {
  const { responseCode, code } = err as { responseCode?: unknown; code?: unknown };
  if (typeof responseCode === "number") return String(responseCode);
  if (typeof code === "string" && /^E[A-Z]+$/.test(code)) return code;
  return null;
}

/**
 * จดหมายที่เข้าคิวก่อนหน่วยงานของคำขอถูกระงับหรือยุติ — ยกเลิก ไม่ส่ง (การ์ด "ระงับหน่วยงาน" 2026-10-31)
 *
 * เช่น "รอคุณลงนาม" ที่ตั้งเวลาไว้หนึ่งนาทีหลังคำเชิญ แล้วผู้ดูแลระบบระงับหน่วยงานในนาทีนั้น — ผู้รับจะกดลิงก์
 * ไปเจอ banner แทนปุ่มที่จดหมายบอกให้กด จดหมายที่เกิด**หลัง**การระงับยังส่งตามปกติ เพราะส่วนใหญ่คือผลของงานผู้ดูแลระบบ
 * (ปรับกลับเป็นฉบับร่าง ยกเลิกคำขอ) ที่หน่วยงานต้องรู้ จึงเทียบเวลา ไม่ใช่ดูแค่สถานะ
 */
async function queuedBeforeFreeze(n: {
  subjectType: string | null;
  subjectId: string | null;
  createdAt: Date;
}): Promise<boolean> {
  if (!n.subjectId) return false;
  const select = { organization: { select: { status: true, suspendedAt: true, deactivatedAt: true } } };
  const request =
    n.subjectType === SubjectType.ORGANIZATION_REGISTRATION_REQUEST
      ? await prisma.organizationRegistrationRequest.findUnique({ where: { id: n.subjectId }, select })
      : n.subjectType === SubjectType.DATASET_REGISTRATION_REQUEST
        ? await prisma.datasetRegistrationRequest.findUnique({ where: { id: n.subjectId }, select })
        : null;
  const organization = request?.organization;
  if (!organization || !isOrganizationFrozen(organization.status)) return false;
  const frozenAt =
    organization.status === OrganizationStatus.SUSPENDED ? organization.suspendedAt : organization.deactivatedAt;
  return frozenAt !== null && n.createdAt < frozenAt;
}

async function deliver(row: Claimed) {
  const attempt = row.attempt_count + 1;
  let notificationType: string | null = null;

  try {
    const notification = await prisma.notification.findUniqueOrThrow({
      where: { id: row.notification_id },
      select: {
        createdAt: true,
        notificationType: true,
        title: true,
        message: true,
        subjectType: true,
        subjectId: true,
      },
    });

    notificationType = notification.notificationType;

    if (await queuedBeforeFreeze(notification)) {
      await prisma.notificationDelivery.update({
        where: { id: row.id },
        data: {
          ...CLEAR_SECRET,
          status: DeliveryStatus.CANCELLED,
          lastAttemptAt: new Date(),
          nextRetryAt: null,
          lastErrorCode: "ORGANIZATION_FROZEN",
          lastErrorMessage: "หน่วยงานถูกระงับหรือยุติหลังจดหมายฉบับนี้เข้าคิว จึงยกเลิกไม่ส่ง",
        },
      });
      return;
    }

    // เนื้ออีเมลถูกประกอบตอนนี้ ไม่ได้เก็บไว้ในตาราง — ดู workers/render.ts
    // secret ของอีเมลระบบ (คำเชิญ ลิงก์ตั้งรหัสผ่าน OTP) — ถอดไม่ออก (กุญแจถูกหมุน แถวถูกแก้) = ยกเลิก ไม่ส่งของที่อาจผิด
    let secret: Record<string, unknown> | null = null;
    if (row.secret_payload) {
      try {
        secret = decryptSecret(row.secret_payload);
      } catch (err) {
        if (!(err instanceof OutboxSecretError)) throw err;
        await prisma.notificationDelivery.update({
          where: { id: row.id },
          data: {
            ...CLEAR_SECRET,
            status: DeliveryStatus.CANCELLED,
            lastAttemptAt: new Date(),
            nextRetryAt: null,
            lastErrorCode: "SECRET_UNREADABLE",
            lastErrorMessage: err.message,
          },
        });
        captureError(err, { level: "error", tag: "delivery.secret-unreadable", extra: { deliveryId: row.id, notificationType } });
        return;
      }
    }

    const outcome = await renderAndSend(prisma, row.destination, notification, secret);
    if (outcome?.cancelled) {
      await prisma.notificationDelivery.update({
        where: { id: row.id },
        data: {
          ...CLEAR_SECRET,
          status: DeliveryStatus.CANCELLED,
          lastAttemptAt: new Date(),
          nextRetryAt: null,
          lastErrorCode: outcome.cancelled.code,
          lastErrorMessage: outcome.cancelled.message,
        },
      });
      return;
    }

    await prisma.notificationDelivery.update({
      where: { id: row.id },
      data: {
        ...CLEAR_SECRET,
        status: DeliveryStatus.SENT,
        sentAt: new Date(),
        attemptCount: attempt,
        lastAttemptAt: new Date(),
        nextRetryAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // ปลายทางปฏิเสธถาวร (ไม่มีกล่องจดหมายนี้) — ลองอีกสี่ครั้งตลอด 45 นาทีก็ได้ผลเดิม และผู้ดูแลรอคำตอบอยู่ (lib/delivery-errors.ts)
    const failure = classifyDeliveryError(err);
    const exhausted = failure.permanent || attempt >= MAX_ATTEMPTS;

    await prisma.notificationDelivery.update({
      where: { id: row.id },
      data: {
        ...(exhausted ? CLEAR_SECRET : {}),
        status: exhausted ? DeliveryStatus.DEAD_LETTER : DeliveryStatus.FAILED,
        attemptCount: attempt,
        lastAttemptAt: new Date(),
        nextRetryAt: exhausted ? null : new Date(Date.now() + backoffMs(attempt)),
        // หมวดของความล้มเหลว ไม่ใช่ "ครบจำนวนครั้ง" — สถานะ DEAD_LETTER บอกอย่างหลังอยู่แล้ว หน้าจอแปลหมวดเป็นประโยคภาษาไทย
        lastErrorCode: failure.code,
        // ข้อความ error ถูกตัดความยาว และไม่ควรมี credential อยู่แล้ว
        lastErrorMessage: message.slice(0, 500),
      },
    });

    /**
     * บรรทัดนี้บอกแค่ว่าเกิดที่ไหน ครั้งที่เท่าไร กับรหัสของ SMTP แล้วชี้ไปที่บรรทัด [capture] ถัดไป — ไม่พิมพ์ข้อความ
     * ของ error แม้จะกวาดแล้ว: captureError พิมพ์ฉบับที่กวาดแล้วอยู่แล้ว สองบรรทัดที่มีข้อความเดียวกันซ้ำกันเปล่า ๆ
     * และข้อความของ SMTP ยกที่อยู่ผู้รับมาได้ ("550 5.1.1 <…>: Recipient address rejected") ที่เดียวที่กวาดจึงดีกว่าสองที่
     */
    const code = smtpCode(err);
    console.error(`[delivery] ส่งไม่สำเร็จ ครั้งที่ ${attempt}${code ? ` (${code})` : ""} — ดูบรรทัด [capture] ถัดไป`);

    // ทุกครั้งที่ล้มเป็น warning จัดกลุ่มตามรหัสของ SMTP — ล้มครั้งเดียวแล้ว retry ผ่านเป็นเรื่องปกติ
    captureError(err, {
      level: "warning",
      tag: "delivery.send-failed",
      fingerprint: code ? `smtp:${code}` : undefined,
      extra: { deliveryId: row.id, attempt, notificationType },
    });
    /**
     * ครบจำนวนครั้งแล้วเลิกส่ง — error ของตัวเอง แยก issue ตามชนิดของ notification เพราะนี่คืออีเมลที่ผู้รับจะไม่ได้
     * เลย และก่อนหน้านี้ไม่มีใครเห็นนอกจากแถว DEAD_LETTER ในตาราง correlation id ของแถวยังเป็นของคำขอที่สร้างมัน
     * (runWithContext ใน tick) event นี้จึงอยู่ในเส้นทางเดียวกับการกดปุ่มที่ทำให้เกิดอีเมลฉบับนั้น
     */
    if (exhausted) {
      captureError(
        new Error(`อีเมล ${notificationType ?? "(ไม่ทราบชนิด)"} ส่งไม่สำเร็จครบ ${MAX_ATTEMPTS} ครั้ง — เลิกส่ง (DEAD_LETTER)`, {
          cause: err,
        }),
        {
          level: "error",
          tag: "delivery.dead-letter",
          fingerprint: `delivery:dead-letter:${notificationType ?? "unknown"}`,
          extra: { notificationType, deliveryId: row.id, attempts: attempt },
        },
      );
    }
  }
}

/** คืนจำนวนแถวที่หยิบ — เต็ม batch แปลว่าอาจยังมีค้าง ลูปหลักจึงวนต่อทันทีไม่รอ */
async function tick(): Promise<number> {
  await expireSecrets();
  const batch = await claimBatch();
  if (batch.length === 0) return 0;

  console.log(`[delivery] หยิบงาน ${batch.length} รายการ`);
  for (const row of batch) {
    // แต่ละงานอยู่ใน correlation ของตัวเอง เพื่อให้ audit ตามรอยกลับไปหา request ต้นทางได้
    try {
      await runWithContext(
        { correlationId: row.correlation_id, sourceComponent: "notification-worker" },
        () => deliver(row),
      );
    } catch (err) {
      // แถวหนึ่งล้ม (เช่นแถว notification ถูกลบไประหว่างทาง หรือฐานข้อมูลสะดุด) ต้องไม่ทิ้งแถวที่เหลือของชุดไว้ที่ PROCESSING
      console.error("[delivery] ส่งรายการหนึ่งไม่สำเร็จ — ดูบรรทัด [capture] ถัดไป");
      captureError(err, { tag: "delivery.row" });
    }
  }
  return batch.length;
}

/**
 * ปลุก worker ทันทีที่มีอีเมลเข้าคิว — API ส่ง `pg_notify('outbox_wakeup')` ตอน commit (lib/notify.ts) OTP จึงถึงในราววินาที ไม่ต้องรอรอบ
 * 15 วินาที รอบ 15 วินาทียังอยู่เป็นตาข่าย: การเชื่อมต่อ LISTEN หลุด (ต่อใหม่เองทุก 5 วินาที) หรืองานที่ตั้งเวลาไว้ (`scheduled_at`) ยังถูกหยิบตามรอบ
 * Prisma ทำ LISTEN ไม่ได้ จึงใช้ `pg` หนึ่งการเชื่อมต่อแยก — ตัดพารามิเตอร์ของ Prisma (`?schema=…`) ออกจาก URL ก่อน
 */
let wake: (() => void) | null = null;
/**
 * มี NOTIFY เข้ามาระหว่างที่ลูปกำลังส่งอีเมลอยู่ (ยังไม่ได้หลับ) — จำไว้แล้วข้ามการหลับรอบถัดไป
 * เดิมสัญญาณนั้นหายไปเฉย ๆ OTP ที่เข้าคิวระหว่างส่งฉบับอื่นจึงรอครบรอบ 15 วินาที (bug scan ข้อ 63)
 */
let wakePending = false;
let listener: pg.Client | null = null;
let listening = true;

function connectListener(): void {
  if (!listening) return;
  const client = new pg.Client({ connectionString: env.databaseUrl.split("?")[0] });
  let retried = false;
  const retry = () => {
    if (retried) return;
    retried = true;
    if (listener === client) listener = null;
    client.end().catch(() => undefined);
    if (listening) setTimeout(connectListener, 5_000);
  };
  client.on("notification", () => {
    if (wake) wake();
    else wakePending = true;
  });
  client.on("error", (err) => {
    console.error("[delivery] การเชื่อมต่อ LISTEN หลุด — ต่อใหม่ใน 5 วินาที (ระหว่างนี้ใช้รอบปกติ)");
    captureError(err, { level: "warning", tag: "delivery.listen" });
    retry();
  });
  client.on("end", () => {
    if (listening) retry();
  });
  client
    .connect()
    .then(() => client.query(`LISTEN ${OUTBOX_CHANNEL}`))
    .then(() => {
      listener = client;
      console.log(`[delivery] ฟังช่อง ${OUTBOX_CHANNEL} — อีเมลออกทันทีที่เข้าคิว`);
    })
    .catch((err: unknown) => {
      captureError(err, { level: "warning", tag: "delivery.listen" });
      retry();
    });
}

/** รอจนครบรอบ หรือจนมีอีเมลเข้าคิว แล้วแต่อะไรมาก่อน */
function sleepUntilWoken(ms: number): Promise<void> {
  if (wakePending) {
    wakePending = false;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      wake = null;
      resolve();
    }
    wake = done;
  });
}

async function main() {
  // ตัวดัก unhandledRejection / uncaughtException และคิวของ error — ก่อนอย่างอื่น (ดู lib/error-capture.ts)
  initErrorCapture({ service: "delivery-worker" });
  console.log(`[delivery] เริ่มทำงาน — poll ทุก ${POLL_INTERVAL_MS} ms, retry สูงสุด ${MAX_ATTEMPTS} ครั้ง`);

  /**
   * log store (MongoDB) — ไม่ await โดยตั้งใจ: ลูปส่งอีเมลข้างล่างต้องเริ่มทันทีและต้องไม่ผูกกับ Mongo เลย
   * startLogStore ไม่ reject และปิดอยู่ก็ไม่โหลด driver (ดู lib/log-store.ts) งานดูแล (index, เพดานขนาด) และ relay ที่
   * คัดลอก audit_event ลง Mongo (workers/log-relay.ts) เป็นลูปของตัวเองทั้งคู่ — ใช้ PrismaClient ตัวเดียวกับลูปอีเมล
   * และอ่านทีละคำสั่ง ปกติจึงถือ connection ของ pool ครั้งละหนึ่งตัวต่อลูป ยกเว้นตอน Postgres ช้าจนคำสั่งเกิน 15 วินาที:
   * `withTimeout` ใน log-relay.ts เลิกรอแต่ไม่ได้ยกเลิก คำสั่งนั้นถือ connection ต่อจนจบ ขณะที่รอบถัดไปเริ่มคำสั่งใหม่ —
   * ช่วงนั้น relay ถือได้หลายตัว และลูปอีเมลรอ connection นานขึ้น (ช้าเพราะ Postgres ตัวเดียวกันอยู่แล้ว) Mongo ไม่เกี่ยว
   */
  void startLogStore({ service: "delivery-worker", maxPoolSize: 3 });
  startLogUpkeep();
  startLogRelay(prisma);
  // อีเมลสรุป error — ลูปของตัวเอง ไม่อยู่ใน tick() ข้างล่าง: ส่งทีละฉบับผ่าน sendRaw เพดาน 30 วินาทีต่อฉบับ SMTP ที่ช้าจึงไม่รั้ง
  // outbox ไว้ ปิดอยู่จนกว่าจะตั้ง ERROR_ALERT_EMAILS (workers/error-alerts.ts)
  startErrorAlerts();
  // อีเมลเตือนคำเชิญใกล้หมดอายุ — ลูปของตัวเองที่แค่เข้าคิว อีเมลออกทาง tick() ข้างล่างเหมือนฉบับอื่น (workers/invitation-reminders.ts)
  startInvitationReminders(prisma);
  // การ์ด Jira ของผู้เชี่ยวชาญ — คิวงานส่ง Jira และตัวติดตาม Done เป็นลูปของตัวเอง ปิดการเชื่อมต่ออยู่ก็ไม่เรียก Jira (workers/jira.ts)
  startJiraWorker(prisma);
  recordRuntimeEvent("start", { node: process.version });

  let running = true;
  const stop = async (signal: string) => {
    console.log(`[delivery] ${signal} received, shutting down`);
    running = false;
    stopLogUpkeep();
    stopErrorAlerts();
    stopInvitationReminders();
    stopJiraWorker();
    listening = false;
    wake?.();
    await listener?.end().catch(() => undefined);
    // รอบของ relay ที่กำลังเขียนไม่เกิน 1.5 วินาที — ที่ค้างอ่านซ้ำตอนเริ่มใหม่ได้
    await stopLogRelay();
    // เข้าคิว และเขียนป้าย "ปิดตามปกติ" ลงไฟล์ใน container — บันทึกในคิวหายได้ถ้า Mongo หยุดพร้อมกัน ป้ายไม่หาย (lib/error-capture.ts)
    recordRuntimeEvent("shutdown", { signal });
    // ไม่เกิน 1.5 + 2 + 1.5 วินาที — อยู่ใน 10 วินาทีของ compose
    await flushErrors(FLUSH_ON_EXIT_MS);
    await closeLogStore();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));

  connectListener();
  while (running) {
    let claimed = 0;
    try {
      claimed = await tick();
    } catch (err) {
      // ไม่พิมพ์ `err` ดิบ — error ของ Prisma/SMTP ยกแถวหรือที่อยู่ผู้รับมาได้ captureError พิมพ์ฉบับที่กวาดแล้ว
      console.error("[delivery] รอบนี้ล้มเหลว — ดูบรรทัด [capture] ถัดไป");
      captureError(err, { tag: "delivery.tick" });
    }
    if (claimed >= BATCH_SIZE) continue;
    await sleepUntilWoken(POLL_INTERVAL_MS);
  }
}

main().catch((err: unknown) => {
  console.error("[delivery] fatal — ดูบรรทัด [capture] ถัดไป");
  exitAfterFatal(err, { mechanism: "captured", tag: "delivery.main" });
});
