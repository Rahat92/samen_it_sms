"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Icon from "../Icon";
import TxTable from "../TxTable";
import ExportButtons from "../ExportButtons";
import { useDashboard } from "../DashboardProvider";
import { CAT_ORDER } from "@/lib/sample-data";

const STATUSES = ["All", "Sent", "HardFail", "SoftFail", "Held"];
const PAGE = 12;

const slotFmt = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Dhaka",
});

export default function TransactionsView({ currentUser }) {
  const { q, setQ, total, tenant, range, customRange } = useDashboard();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const status = STATUSES.includes(params.get("status")) ? params.get("status") : "All";
  const cat = CAT_ORDER.includes(params.get("cat")) ? params.get("cat") : "all"; // kept from your original
  const [limit, setLimit] = useState(PAGE);

  // Time slot from a clicked chart bar (?from=<ms>&to=<ms>)
  const fromParam = params.get("from");
  const toParam = params.get("to");
  const slot = useMemo(() => {
    const from = Number(fromParam);
    const to = Number(toParam);
    return fromParam && toParam && Number.isFinite(from) && Number.isFinite(to) && from > 0 && to >= from
      ? { from, to }
      : null;
  }, [fromParam, toParam]);

  // Same filters the table uses, so the download matches what's on screen
  const exportFilters = useMemo(
    () => ({
      currentUser,
      tenant,
      range: slot ?? range,
      customRange: slot ? undefined : customRange,
      status,
      q,
    }),
    [currentUser, tenant, range, customRange, slot, status, q]
  );

  function setParam(key, value, empty) {
    const next = new URLSearchParams(params.toString());
    if (value === empty) next.delete(key);
    else next.set(key, value);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    setLimit(PAGE);
  }

  function clearSlot() {
    const next = new URLSearchParams(params.toString());
    next.delete("from");
    next.delete("to");
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    setLimit(PAGE);
  }

  return (
    <>
      <div className="toolbar">
        <label className="search">
          <Icon name="search" />
          <input
            type="search"
            placeholder="Search recipient, subject or ID"
            value={q}
            onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }}
          />
        </label>
        <div className="chips" role="group" aria-label="Status">
          {STATUSES.map((s) => (
            <button key={s} className="chip" aria-pressed={status === s} onClick={() => setParam("status", s, "All")}>
              {s === "Held" ? "Pending" : s}
            </button>
          ))}
        </div>
      </div>

      {slot && (
        <div className="chips" style={{ marginBottom: 8 }}>
          <button className="chip" aria-pressed="true" onClick={clearSlot} title="Clear time filter">
            {slotFmt.format(slot.from)} to {slotFmt.format(slot.to + 1)} ✕
          </button>
        </div>
      )}

      <section className="card">
        <TxTable
          limit={limit}
          status={status}
          tenant={tenant}
          customRange={customRange}
          slot={slot}
          q={q}
          currentUser={currentUser}
        />
        <div className="tfoot" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span>Showing {Math.min(limit, total)} of {total}</span>
          </div>
          <ExportButtons filters={exportFilters} total={total} />
          {total > limit && (
            <button className="btn sm" onClick={() => setLimit((l) => l + PAGE)}>Show {PAGE} more</button>
          )}
        </div>
      </section>
    </>
  );
}