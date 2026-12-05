
import dotenv from "dotenv";
import Redis from "ioredis";
import { PrismaClient } from "@prisma/client";
import os from "node:os";

// Load production environment variables
dotenv.config();

const prisma = new PrismaClient();

const redis = new Redis(process.env.REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
});

const STREAM = "mail-events";
const GROUP = "mail-workers";
const CONSUMER = `${os.hostname()}-${process.pid}`;

const BATCH_SIZE = 500;
const BLOCK_TIME = 5000;
const CLAIM_IDLE_TIME = 60000;

function toStringOrNull(value) {
  if (value === null || value === undefined) return null;

  return typeof value === "string"
    ? value
    : JSON.stringify(value);
}

function mapMailEvent(body) {
  const p = body.payload ?? {};
  const m = p.message ?? {};

  const timestamp = Number(body.timestamp ?? p.timestamp);

  if (!body.uuid || !body.event || !Number.isFinite(timestamp)) {
    throw new Error(`Invalid event: ${body.uuid ?? "unknown"}`);
  }

  const postalMsgId =
    m.id !== null && m.id !== undefined
      ? Number(m.id)
      : null;

  if (postalMsgId !== null && !Number.isSafeInteger(postalMsgId)) {
    throw new Error(`Invalid postalMsgId for event ${body.uuid}`);
  }

  const durationSec =
    p.time !== null && p.time !== undefined
      ? Number(p.time)
      : null;

  if (durationSec !== null && !Number.isFinite(durationSec)) {
    throw new Error(`Invalid durationSec for event ${body.uuid}`);
  }

  return {
    uuid: String(body.uuid),
    event: String(body.event),
    occurredAt: new Date(timestamp * 1000),

    postalMsgId,
    token: toStringOrNull(m.token),
    direction: toStringOrNull(m.direction),
    messageId: toStringOrNull(m.message_id),
    toAddress: toStringOrNull(m.to),
    fromAddress: toStringOrNull(m.from),
    subject: toStringOrNull(m.subject),

    status: toStringOrNull(p.status),
    details: toStringOrNull(p.details),
    output: toStringOrNull(p.output),

    sentWithSsl:
      typeof p.sent_with_ssl === "boolean"
        ? p.sent_with_ssl
        : null,

    durationSec,
    payload: body,
  };
}

async function setupConsumerGroup() {
  try {
    // 0 means consume existing events too.
    await redis.xgroup(
      "CREATE",
      STREAM,
      GROUP,
      "0",
      "MKSTREAM"
    );

    console.log(`[WORKER] Consumer group created: ${GROUP}`);
  } catch (error) {
    if (!error.message.includes("BUSYGROUP")) {
      throw error;
    }

    console.log(`[WORKER] Consumer group already exists: ${GROUP}`);
  }
}

function extractEvents(messages) {
  return messages.map(([id, fields]) => {
    const values = {};

    for (let i = 0; i < fields.length; i += 2) {
      values[fields[i]] = fields[i + 1];
    }

    return {
      id,
      body: JSON.parse(values.event),
    };
  });
}

async function saveBatch(messages) {
  if (!messages.length) return;

  const events = extractEvents(messages);

  // Map all records before inserting.
  const records = events.map(({ body }) =>
    mapMailEvent(body)
  );

  // PostgreSQL bulk insert.
  // Existing UUIDs are safely ignored.
  await prisma.mailEvent.createMany({
    data: records,
    skipDuplicates: true,
  });

  // Acknowledge only after successful database insertion.
  const ids = events.map(({ id }) => id);

  await redis.xack(STREAM, GROUP, ...ids);

  console.log(
    `[WORKER] Processed ${ids.length} events`
  );
}

async function recoverPendingEvents() {
  const result = await redis.xautoclaim(
    STREAM,
    GROUP,
    CONSUMER,
    CLAIM_IDLE_TIME,
    "0-0",
    "COUNT",
    BATCH_SIZE
  );

  const messages = result[1] ?? [];

  if (messages.length) {
    console.log(
      `[WORKER] Recovering ${messages.length} pending events`
    );

    await saveBatch(messages);
  }
}

async function processNewEvents() {
  const result = await redis.xreadgroup(
    "GROUP",
    GROUP,
    CONSUMER,
    "COUNT",
    BATCH_SIZE,
    "BLOCK",
    BLOCK_TIME,
    "STREAMS",
    STREAM,
    ">"
  );

  if (!result) return;

  const messages = result[0][1];

  await saveBatch(messages);
}

async function startWorker() {
  console.log("[WORKER] Starting Postal email processor...");
  console.log(`[WORKER] Consumer: ${CONSUMER}`);

  await redis.ping();
  await setupConsumerGroup();

  console.log("[WORKER] Redis connected.");
  console.log("[WORKER] Waiting for email events...");

  while (true) {
    try {
      await recoverPendingEvents();
      await processNewEvents();
    } catch (error) {
      console.error("[WORKER] Processing error:", error);
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
}

async function shutdown() {
  console.log("[WORKER] Shutting down...");

  await redis.quit();
  await prisma.$disconnect();

  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

startWorker().catch(async error => {
  console.error("[WORKER] Fatal error:", error);

  await redis.quit().catch(() => {});
  await prisma.$disconnect().catch(() => {});

  process.exit(1);
});
