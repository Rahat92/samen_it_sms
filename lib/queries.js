import { prisma } from "@/lib/prisma";

/* ───────────────────────── Constants ───────────────────────── */

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const MAX_LOOKBACK = 31 * 24 * HOUR; // server-side cap for the "last 30 days" rule
const TZ_OFFSET_S = 6 * 3600; // Asia/Dhaka (UTC+6, no DST)

// A message with more than one HardFail event is reported as this status
const MULTI_HARDFAIL_STATUS = "SoftFail";

// A message's final status is decided from its events in the viewed window PLUS this margin on
// both sides, so a message that fails at 09:50 and is delivered at 10:05 is "Sent" whether you look
// at the 09:00 hour, the 10:00 hour or the whole day. Retries slower than this can still disagree.
const STATUS_CONTEXT_MS = 24 * HOUR;

// Only these columns are needed for counts and charts; keeps big columns (payload, output, ...)
// out of the window functions and the sort
const LEAN_COLUMNS = `e."id", e."status", e."occurredAt"`;

// Dhaka midnight at or before t (epoch ms)
const dayStart = (t) => Math.floor((t + TZ_OFFSET_S * 1000) / DAY) * DAY - TZ_OFFSET_S * 1000;

/**
 * The period VolumeChart draws for "last N hours": whole Dhaka days ending today
 * (24 -> today, 72 -> today and the 2 days before). Pass this as `range` to getStats and
 * getGraphEvents / getGraphBuckets so the tiles and the chart cover exactly the same period.
 * A plain hours number is a rolling window ("now minus N hours"), which does not line up
 * with the chart's midnight-to-midnight bars.
 */
export function dhakaDaysRange(hours, now = Date.now()) {
  const h = Number(hours);
  const days = Math.max(1, Math.ceil((Number.isFinite(h) && h > 0 ? h : 24) / 24));
  const end = dayStart(now) + DAY; // next Dhaka midnight
  return { from: end - days * DAY, to: end - 1 }; // occurredAtFilter caps `to` at now
}

/* ───────────────────────── Helpers ───────────────────────── */

// Converts a date value to epoch ms.
// 'YYYY-MM-DD' becomes the start/end of that calendar day in Asia/Dhaka.
const toMs = (v, edge) => {
  if (v === null || v === undefined || v === "") return NaN;
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const time = edge === "start" ? "00:00:00" : "23:59:59.999";
    return new Date(`${s}T${time}+06:00`).getTime();
  }
  if (/^\d+$/.test(s)) return Number(s); // epoch ms as a string
  return Date.parse(s); // other ISO strings
};

/**
 * Turns a range into a Prisma `occurredAt` filter.
 * Accepts:
 *   - hours as a number or numeric string                -> { gte: now - hours }
 *   - { from, to } (ms, Date, ISO, or 'YYYY-MM-DD'), or a JSON string of it -> { gte, lte }
 * Returns undefined when there is no usable range.
 */
function occurredAtFilter(range) {
  if (range === undefined || range === null || range === "") return undefined;
  const now = Date.now();
  let from;
  let to = null;

  let r = range;
  if (typeof r === "string" && r.trim().startsWith("{")) {
    try {
      r = JSON.parse(r);
    } catch {
      return undefined;
    }
  }

  if (typeof r === "object") {
    from = toMs(r.from, "start");
    to = toMs(r.to, "end");
    if (!Number.isFinite(from) || !Number.isFinite(to)) return undefined;
  } else {
    const hours = Number(r);
    if (!Number.isFinite(hours) || hours <= 0) return undefined;
    from = now - hours * HOUR;
  }

  // Never look further back than 30 days (or into the future)
  from = Math.max(from, now - MAX_LOOKBACK);
  if (to !== null) to = Math.min(to, now);

  // Window entirely outside the allowed period: match nothing (don't fall back to "all")
  if (to !== null && from > to) return { gte: new Date(0), lt: new Date(0) };

  return to === null
    ? { gte: new Date(from) }
    : { gte: new Date(from), lte: new Date(to) };
}

const escapeLike = (v) => String(v).replace(/[\\%_]/g, "\\$&"); // match %, _ and \ literally

// Same grouping key everywhere: messageId + recipient, else Postal token, else the event on its own
const MESSAGE_KEY_SQL = `COALESCE(
  'm:' || NULLIF("messageId", '') || chr(1) || lower(btrim(COALESCE(substring("toAddress" from '<([^>]+)>'), "toAddress", ''))),
  't:' || NULLIF("token", ''),
  'e:' || "id"::text
)`;

/**
 * THE single definition of "one row per message with its final status".
 * getStats (tiles), getEvents (list) and getGraphEvents / getGraphBuckets (chart) all build on it,
 * so for the same window they always agree.
 *
 *   1. Events are loaded for the window plus STATUS_CONTEXT_MS on both sides (and the q / event /
 *      tenant filters), then grouped per message to decide its final status.
 *   2. A message belongs to the window when its representative event (the earliest one with the
 *      final status) falls inside it. That is also the time the chart uses.
 *   3. The status filter applies to the final status.
 *
 * Returns:
 *   cte        – WITH ... picked AS (...): one row per message, with `final_status`
 *   params     – positional parameters for everything above
 *   outerWhere – "WHERE ..." to put on `FROM picked` (window membership + status filter), or ""
 *
 * `baseColumns` is what to carry through the CTE. It must include "id", "status" and "occurredAt".
 */
function buildMessageQuery({ q, status, event, tenant, range, baseColumns = "e.*" }) {
  const params = [];
  const baseConds = [];
  const outerConds = [];
  const add = (list, sql, value) => {
    params.push(value);
    list.push(sql.replaceAll("?", `$${params.length}`));
  };

  const f = occurredAtFilter(range);

  // 1. events used to decide final statuses: the window widened by the margin
  if (f) {
    const lower = f.gte ?? f.gt;
    const upper = f.lte ?? f.lt;
    if (lower) add(baseConds, `"occurredAt" >= ?`, new Date(+lower - STATUS_CONTEXT_MS));
    if (upper) add(baseConds, `"occurredAt" <= ?`, new Date(Math.min(+upper + STATUS_CONTEXT_MS, Date.now())));
  }
  if (event) add(baseConds, `"event" = ?`, event);
  if (tenant && tenant !== "all") add(baseConds, `"fromAddress" ILIKE ?`, `%@${escapeLike(tenant)}%`);
  if (q) {
    add(
      baseConds,
      `("toAddress" ILIKE ? OR "fromAddress" ILIKE ? OR "subject" ILIKE ? OR "messageId" ILIKE ?)`,
      `%${escapeLike(q)}%`
    );
  }
  const baseWhere = baseConds.length ? `WHERE ${baseConds.join(" AND ")}` : "";

  // 2 + 3. applied once the final status and representative event are known
  const wantedStatus = status && status !== "All" ? status : null;
  if (wantedStatus) add(outerConds, `final_status = ?`, wantedStatus);
  if (f) {
    const ops = { gte: ">=", gt: ">", lte: "<=", lt: "<" };
    for (const [key, op] of Object.entries(ops)) {
      if (f[key] != null) add(outerConds, `"occurredAt" ${op} ?`, new Date(f[key]));
    }
  }
  const outerWhere = outerConds.length ? `WHERE ${outerConds.join(" AND ")}` : "";

  const cte = `
    WITH base AS (
      SELECT ${baseColumns}, ${MESSAGE_KEY_SQL} AS mkey
        FROM "MailEvent" e
        ${baseWhere}
    ),
    agg AS (
      SELECT base.*,
             bool_or("status" = 'Sent')     OVER w AS has_sent,
             bool_or("status" = 'SoftFail') OVER w AS has_soft,
             bool_or("status" = 'Held')     OVER w AS has_held,
             (count(*) FILTER (WHERE "status" = 'HardFail') OVER w)::int AS hard_n,
             (count(*) OVER w)::int AS event_count,
             min("status") OVER w AS min_status
        FROM base
      WINDOW w AS (PARTITION BY mkey)
    ),
    resolved AS (
      SELECT agg.*,
             CASE
               WHEN has_sent THEN 'Sent'
               WHEN has_soft THEN 'SoftFail'
               WHEN hard_n = 1 THEN 'HardFail'
               WHEN hard_n > 1 THEN '${MULTI_HARDFAIL_STATUS}'
               WHEN has_held THEN 'Held'
               ELSE min_status
             END AS final_status
        FROM agg
    ),
    picked AS (
      -- the message's representative event: the FIRST (earliest) one that has the final status
      SELECT DISTINCT ON (mkey) *
        FROM resolved
       ORDER BY mkey, ("status" IS NOT DISTINCT FROM final_status) DESC, "occurredAt" ASC, "id" ASC
    )`;

  return { cte, params, outerWhere };
}

/* ───────────────────────── Stats (tiles) ───────────────────────── */

/**
 * Message counts by final status for the window (same rules as the list and the chart).
 *
 * Rules: any Sent -> Sent; else any SoftFail -> SoftFail; else exactly one HardFail -> HardFail;
 * several HardFails -> MULTI_HARDFAIL_STATUS; else Held; else the alphabetically first status.
 */
export async function getStats(tenant, range) {
  const { cte, params, outerWhere } = buildMessageQuery({ tenant, range, baseColumns: LEAN_COLUMNS });

  const rows = await prisma.$queryRawUnsafe(
    `${cte}
     SELECT final_status AS status, count(*)::int AS n
       FROM picked
       ${outerWhere}
      GROUP BY 1`,
    ...params
  );

  const counts = {};
  for (const r of rows) counts[r.status] = Number(r.n);

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const sent = counts.Sent ?? 0;
  const softFail = counts.SoftFail ?? 0;
  const hardFail = counts.HardFail ?? 0;
  const held = counts.Held ?? 0;

  return {
    total,
    last24h: total,
    sent,
    softFail,
    hardFail,
    held,
    other: total - sent - softFail - hardFail - held,
    // "Failed" = every message whose final status is not Sent (SoftFail, HardFail, Held/pending, anything else)
    failed: total - sent,
    pending: held,
    rate: total > 0 ? (sent / total) * 100 : 0,
  };
}

/* ───────────────────────── Transactions list ───────────────────────── */

export async function getEvents({ q, status, event, tenant, page = 1, pageSize = 20, range }) {
  const size = Math.max(1, Number(pageSize) || 20);
  const pageNo = Math.max(1, Number(page) || 1);

  const { cte, params, outerWhere } = buildMessageQuery({ q, status, event, tenant, range });

  const pageParams = [...params, size, (pageNo - 1) * size];
  const result = await prisma.$queryRawUnsafe(
    `${cte}
     SELECT picked.*, (count(*) OVER())::int AS total_count
       FROM picked
       ${outerWhere}
      ORDER BY "occurredAt" DESC, "id" DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    ...pageParams
  );

  const rows = result.map(
    ({ mkey, has_sent, has_soft, has_held, hard_n, min_status, total_count, event_count, final_status, ...row }) => ({
      ...row,
      status: final_status, // the message's final status, not the representative event's
      eventCount: Number(event_count), // how many events (attempts) this message has
    })
  );

  let total = result.length ? Number(result[0].total_count) : 0;
  if (!result.length && pageNo > 1) {
    // asked for a page past the end: still report the real total
    const [{ n }] = await prisma.$queryRawUnsafe(
      `${cte} SELECT count(*)::int AS n FROM picked ${outerWhere}`,
      ...params
    );
    total = Number(n);
  }

  return { rows, total };
}

/* ───────────────────────── Chart data ───────────────────────── */

/**
 * Chart rows: ONE ROW PER MESSAGE, same filters and final-status rules as getEvents.
 * Each row is { status, occurredAt } (the same shape as before, so VolumeChart keeps working):
 *   status     – the message's final status
 *   occurredAt – time of the message's representative event (the earliest one with that status)
 */
export async function getGraphEvents({ q, status, event, tenant, range = 24 }) {
  const { cte, params, outerWhere } = buildMessageQuery({
    q, status, event, tenant, range, baseColumns: LEAN_COLUMNS,
  });

  const result = await prisma.$queryRawUnsafe(
    `${cte}
     SELECT final_status AS status, "occurredAt"
       FROM picked
       ${outerWhere}
      ORDER BY "occurredAt" DESC`,
    ...params
  );

  const rows = result.map((r) => ({ status: r.status, occurredAt: r.occurredAt }));
  return { rows, total: rows.length };
}

/**
 * Same data as getGraphEvents, but bucketed in SQL so only a few dozen rows leave the database:
 * hourly up to 48h, daily (Dhaka midnight) beyond. Use this once VolumeChart can draw buckets.
 * Returns { buckets: [{ t, sent, other }], bucketMs, total } where t = bucket start in epoch ms.
 */
export async function getGraphBuckets({ q, status, event, tenant, range = 24 }) {
  const { cte, params, outerWhere } = buildMessageQuery({
    q, status, event, tenant, range, baseColumns: LEAN_COLUMNS,
  });

  const f = occurredAtFilter(range);
  const spanMs = f ? (f.lte ? +f.lte : Date.now()) - +f.gte : 24 * HOUR;
  const size = spanMs <= 48 * HOUR ? 3600 : 86400; // seconds, a trusted constant

  // epoch math works whether the column is `timestamp` (stored as UTC by Prisma) or `timestamptz`
  const rows = await prisma.$queryRawUnsafe(
    `${cte}
     SELECT (floor((extract(epoch FROM "occurredAt") + ${TZ_OFFSET_S}) / ${size}) * ${size} - ${TZ_OFFSET_S})::bigint AS bucket_s,
            count(*) FILTER (WHERE final_status = 'Sent')::int AS sent,
            count(*) FILTER (WHERE final_status IS DISTINCT FROM 'Sent')::int AS other
       FROM picked
       ${outerWhere}
      GROUP BY 1
      ORDER BY 1`,
    ...params
  );

  const buckets = rows.map((r) => ({
    t: Number(r.bucket_s) * 1000,
    sent: Number(r.sent),
    other: Number(r.other),
  }));
  return {
    buckets,
    bucketMs: size * 1000,
    total: buckets.reduce((n, b) => n + b.sent + b.other, 0),
  };
}

/* ───────────────────────── Daily series ───────────────────────── */

export async function getDaily() {
  // to_timestamp(extract(epoch ...)) gives the true instant for both `timestamp` (UTC) and
  // `timestamptz` columns, so the Dhaka day boundary is correct either way.
  const rows = await prisma.$queryRaw`
    SELECT
      to_char(d, 'DD Mon') AS day,
      COUNT(*) FILTER (WHERE status = 'Sent') AS sent,
      COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'Sent') AS other
    FROM (
      SELECT (to_timestamp(extract(epoch FROM "occurredAt")) AT TIME ZONE 'Asia/Dhaka')::date AS d, status
      FROM "MailEvent"
      WHERE "occurredAt" > NOW() - INTERVAL '14 days'
    ) t
    GROUP BY d
    ORDER BY d
  `;
  // COUNT returns BigInt in raw queries, so convert for JSON/props
  return rows.map((r) => ({
    day: r.day,
    sent: Number(r.sent),
    other: Number(r.other),
  }));
}

/* ───────────────────────── Filter options ───────────────────────── */

// DISTINCT over the whole table is a full scan, so cache the result for a few minutes.
const OPTIONS_TTL_MS = 5 * 60 * 1000;
let optionsCache = { at: 0, value: null };

export async function getFilterOptions() {
  if (optionsCache.value && Date.now() - optionsCache.at < OPTIONS_TTL_MS) {
    return optionsCache.value;
  }

  const [s, e] = await Promise.all([
    prisma.mailEvent.findMany({
      where: { status: { not: null } },
      distinct: ["status"],
      select: { status: true },
      orderBy: { status: "asc" },
    }),
    prisma.mailEvent.findMany({
      distinct: ["event"],
      select: { event: true },
      orderBy: { event: "asc" },
    }),
  ]);

  const value = {
    statuses: s.map((r) => r.status),
    events: e.map((r) => r.event),
  };
  optionsCache = { at: Date.now(), value };
  return value;
}