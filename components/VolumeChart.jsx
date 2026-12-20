"use client";

import { useEffect, useMemo, useState } from "react";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const DHAKA_OFFSET = 6 * HOUR; // Bangladesh is UTC+6 all year (no DST)

// hourCycle "h23" keeps midnight as 00:00 (never 24:00)
const timeFmt = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Dhaka",
});
const dateFmt = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  timeZone: "Asia/Dhaka",
});
const hm = (t) => timeFmt.format(new Date(t));
const dm = (t) => dateFmt.format(new Date(t));
const dhm = (t) => `${dm(t)} ${hm(t)}`;

// Dhaka midnight at or before t
const dayStart = (t) => Math.floor((t + DHAKA_OFFSET) / DAY) * DAY - DHAKA_OFFSET;

// "00", "1", "2" ... "23": the hour a bar starts at (bar "1" means 1 to 2)
const hourNum = (t) => {
  const h = Number(hm(t).slice(0, 2));
  return h === 0 ? "00" : String(h);
};

// "2026-12-10" (a Dhaka calendar date), a timestamp in ms, or any date string -> ms
const parseDate = (v) => {
  if (typeof v === "number") return v;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) {
    return Date.parse(`${v.trim()}T00:00:00+06:00`);
  }
  return Date.parse(v);
};

/* ───────────────────────── Loading / error pieces ───────────────────────── */

// Placeholder bars with fixed, varied heights (no randomness, so no hydration mismatch)
function SkeletonBars({ n }) {
  return (
    <div className="relative flex h-full items-end gap-[3px]" aria-hidden="true">
      {Array.from({ length: n }, (_, k) => (
        <div key={k} className="flex h-full flex-1 flex-col justify-end">
          <div
            className="w-full animate-pulse rounded-t-[3px] bg-slate-200 motion-reduce:animate-none dark:bg-slate-800"
            style={{ height: `${25 + ((k * 53) % 55)}%`, animationDelay: `${(k % 8) * 90}ms` }}
          />
        </div>
      ))}
    </div>
  );
}

function ChartHeader({ subtitle = "" }) {
  return (
    <>
      <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Email volume</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">Sent versus failed or delayed{subtitle}</p>
    </>
  );
}

function Legend({ note }) {
  return (
    <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-slate-600 dark:text-slate-300">
      <span className="inline-flex items-center gap-2">
        <i className="size-3 rounded-[3px] bg-[#2e9e6b]" />
        Total Emails
      </span>
      {/* <span className="inline-flex items-center gap-2">
        <i className="size-3 rounded-[3px] bg-[#d9534f]" />
        Failed or delayed
      </span> */}
      <span className="text-slate-500 dark:text-slate-400">{note}</span>
    </div>
  );
}

// Shown before the first window has been computed (first paint): same layout as the real chart
function ChartSkeleton() {
  const ticks = [0, 1, 2, 3, 4];
  return (
    <div
      className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      aria-busy="true"
    >
      <ChartHeader />
      <div className="mt-6 flex gap-4">
        <div className="flex h-56 flex-col justify-between">
          {ticks.map((t) => (
            <span
              key={t}
              className="h-2 w-5 animate-pulse rounded bg-slate-200 motion-reduce:animate-none dark:bg-slate-800"
            />
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-56">
            <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
              {ticks.map((t) => (
                <div key={t} className="border-t border-slate-200 dark:border-slate-800" />
              ))}
            </div>
            <SkeletonBars n={24} />
          </div>
          <div className="mt-3 h-4" />
        </div>
      </div>
      <Legend note="Times in Dhaka (UTC+6)" />
      <span role="status" className="sr-only">
        Loading email volume
      </span>
    </div>
  );
}

/**
 * Window rules (always Dhaka time, always midnight to midnight):
 *   - customRange { from, to } (dates, both inclusive)
 *       one day   -> 24 hourly bars for that day
 *       2+ days   -> one bar per day
 *   - range / hours (number of hours) -> whole days ending today
 *       up to 3 days -> hourly bars, longer -> daily bars
 *   - range as { from, to } in ms -> same as customRange
 *
 * States:
 *   - loading: axes and legend stay, bars are replaced by a shimmer placeholder
 *   - error:   a message with an optional "Try again" button (onRetry)
 *   - empty:   a quiet "No emails in this period" note over the empty grid
 */
export default function VolumeChart({
  events = [],
  range,
  hours = 24,
  customRange,
  slotMin,
  labelEvery,
  loading = false,
  error = null,
  onRetry,
}) {
  const spec = range ?? hours;

  const [now, setNow] = useState(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const customFrom = customRange?.from;
  const customTo = customRange?.to;

  const data = useMemo(() => {
    if (now === null) return null;

    // 1. Resolve the window, snapped to Dhaka midnights
    let start;
    let end;
    let custom = false;

    const cFrom = customFrom ? parseDate(customFrom) : NaN;
    const cTo = customTo ? parseDate(customTo) : NaN;

    if (Number.isFinite(cFrom) && Number.isFinite(cTo)) {
      // Date range picked by the user: the "to" date is included
      const a = dayStart(Math.min(cFrom, cTo));
      const b = dayStart(Math.max(cFrom, cTo));
      start = a;
      end = b + DAY;
      custom = true;
    } else if (spec && typeof spec === "object" && Number.isFinite(spec.from) && Number.isFinite(spec.to)) {
      start = dayStart(spec.from);
      end = dayStart(Math.max(spec.to - 1, spec.from)) + DAY;
      custom = true;
    } else {
      const h = Number(spec);
      const days = Math.max(1, Math.ceil((Number.isFinite(h) && h > 0 ? h : 24) / 24));
      end = dayStart(now) + DAY; // next midnight
      start = end - days * DAY;
    }
    const span = end - start;

    // 2. Bar size: a multi-day custom range is shown day by day;
    //    everything else is hourly up to 3 days, then daily.
    let size;
    if (slotMin) size = slotMin * MIN;
    else if (custom) size = span > DAY ? DAY : HOUR;
    else size = span <= 3 * DAY ? HOUR : DAY;
    if (span / size > 400) size = DAY;
    const n = Math.max(1, Math.ceil(span / size));

    // 3. Bucket the events
    const sent = Array(n).fill(0);
    const bad = Array(n).fill(0);
    for (const e of events) {
      const t = new Date(e.occurredAt).getTime();
      if (Number.isNaN(t) || t < start || t > end) continue;
      const i = Math.min(n - 1, Math.max(0, Math.floor((t - start) / size)));
      // Sent only when status is "Sent"; any other status counts as failed
      if (e.status === "Sent") sent[i]++;
      else bad[i]++;
    }

    const peak = Math.max(0, ...sent.map((v, i) => v + bad[i]));
    const max = Math.max(4, Math.ceil(peak / 4) * 4);
    const oneDay = size === HOUR && n === 24;
    return { n, size, start, end, sent, bad, max, oneDay, total: sent.reduce((a, v, i) => a + v + bad[i], 0) };
  }, [events, spec, customFrom, customTo, slotMin, now]);

  if (!data) return <ChartSkeleton />;

  const { n, size, start, end, sent, bad, max, oneDay, total } = data;
  const daily = size >= DAY;
  const ticks = [max, (max * 3) / 4, max / 2, max / 4, 0];
  const showBars = !loading && !error;
  const isEmpty = showBars && total === 0;

  // Tooltip text: "18 Dec 06:00 to 07:00" or "10 Dec"
  const slotLabel = (a) => (daily ? dm(a) : `${dm(a)} ${hm(a)} to ${hm(a + size)}`);

  // X axis labels.
  // Single day: 00, 1, 2 ... 23, then 00 on the right edge, each on the left edge of its bar.
  // Daily bars: the date, centered under its bar.
  // Several days of hourly bars: every few bars, with the date.
  const every = oneDay ? 1 : labelEvery ?? Math.max(1, Math.ceil(n / 6));
  const axisLabel = (a) => {
    if (oneDay) return hourNum(a);
    if (daily) return dm(a);
    return dhm(a);
  };

  const subtitle = oneDay
    ? ` · ${dm(start)}`
    : daily
      ? ` · ${dm(start)} to ${dm(end - DAY)}`
      : "";

  return (
    <div
      className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      aria-busy={loading}
    >
      <ChartHeader subtitle={subtitle} />

      <div className="mt-6 flex gap-4">
        {/* Y axis (muted while the numbers are not known yet) */}
        <div
          className={
            "flex h-56 flex-col justify-between text-right font-mono text-xs tabular-nums text-slate-500 transition-opacity dark:text-slate-400 " +
            (loading ? "opacity-30" : "opacity-100")
          }
        >
          {ticks.map((v) => (
            <span key={v} className="leading-none">
              {Number.isInteger(v) ? v : v.toFixed(1)}
            </span>
          ))}
        </div>

        <div className="min-w-0 flex-1">
          {/* Plot */}
          <div className="relative h-56">
            {/* Grid lines */}
            <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
              {ticks.map((v) => (
                <div key={v} className="border-t border-slate-200 dark:border-slate-800" />
              ))}
            </div>

            {/* Loading: shimmer bars on the new window */}
            {loading && <SkeletonBars n={n} />}

            {/* Error */}
            {!loading && error && (
              <div
                role="alert"
                className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center"
              >
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Couldn&apos;t load email volume.
                </p>
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e9e6b] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Try again
                  </button>
                )}
              </div>
            )}

            {/* Empty */}
            {isEmpty && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <p className="rounded-md bg-white/80 px-3 py-1 text-sm text-slate-500 dark:bg-slate-900/80 dark:text-slate-400">
                  No emails in this period
                </p>
              </div>
            )}

            {/* Bars */}
            {showBars && (
              <div className="relative flex h-full items-end gap-[3px]">
                {sent.map((o, k) => {
                  const b = bad[k];
                  const a = start + k * size;
                  const title = `${slotLabel(a)}: ${o} sent, ${b} failed or delayed`;
                  return (
                    <div key={k} title={title} className="group flex h-full flex-1 flex-col justify-end">
                      {b > 0 && (
                        <div
                          className="w-full rounded-t-[3px] bg-[#2e9e6b] transition-opacity group-hover:opacity-80"
                          style={{ height: `${(b / max) * 100}%` }}
                        />
                      )}
                      {o > 0 && (
                        <div
                          className={`w-full bg-[#2e9e6b] transition-opacity group-hover:opacity-80 ${b ? "" : "rounded-t-[3px]"}`}
                          style={{ height: `${(o / max) * 100}%` }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* X axis */}
          <div className="relative mt-3 h-4 font-mono text-[10px] text-slate-500 sm:text-xs dark:text-slate-400">
            {Array.from({ length: n }, (_, k) =>
              k % every === 0 ? (
                <span
                  key={k}
                  // On narrow screens show every second hour so labels don't collide
                  className={
                    "absolute top-0 whitespace-nowrap " +
                    (daily ? "-translate-x-1/2 " : "") +
                    (oneDay && k % 2 === 1 ? "hidden sm:inline" : "")
                  }
                  style={{ left: `${((k + (daily ? 0.5 : 0)) / n) * 100}%` }}
                >
                  {axisLabel(start + k * size)}
                </span>
              ) : null
            )}
            {oneDay && (
              <span className="absolute right-0 top-0 whitespace-nowrap" aria-hidden="true">
                {hourNum(end)}
              </span>
            )}
          </div>
        </div>
      </div>

      <Legend
        note={`Times in Dhaka (UTC+6)${oneDay ? " · each number is the hour a bar starts, e.g. 1 = 1 to 2" : ""}`}
      />

      {loading && (
        <span role="status" className="sr-only">
          Loading email volume
        </span>
      )}
    </div>
  );
}