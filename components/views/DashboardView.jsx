"use client";

import { useDashboard } from "../DashboardProvider";
import StatTiles from "../StatTiles";
import VolumeChart from "../VolumeChart";
import { useRouter } from "next/navigation";
import { totals } from "@/lib/stats";
import { useEffect, useState } from "react";
import axios from "axios";

export default function DashboardView({ sent, currentUser }) {
  const router = useRouter();
  const { scoped, range, tenant, graphRows, setGraphRows, customRange } = useDashboard();
  const [stats, setStats] = useState({});
  const [graphLoading, setGraphLoading] = useState(true);
  const [graphError, setGraphError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0); // bump to retry
  const t = totals(scoped);

  useEffect(() => {
    if (!currentUser) return;

    // Cancels in-flight requests when filters change or the page unmounts,
    // so a slow old response can never overwrite a newer one.
    const controller = new AbortController();
    const { signal } = controller;

    const isUser = currentUser.role == "USER";
    const isAdmin = currentUser.role == "ADMIN";
    if (!isUser && !isAdmin) return;

    const adminTenant = tenant === "all" ? "" : tenant;
    const statsTenant = isUser ? currentUser.domain : adminTenant;
    const graphTenant = isUser ? currentUser.email.split("@")[1] : adminTenant;

    const fetchStats = async () => {
      try {
        const { data } = await axios.get(
          `/api/stats?tenant=${statsTenant}&timeFrom=${range}&from=${customRange.from}&to=${customRange.to}`,
          { signal }
        );
        setStats(data);
      } catch (err) {
        if (!axios.isCancel(err)) console.error("Failed to load stats", err);
      }
    };

    const fetchGraphRows = async () => {
      setGraphLoading(true);
      setGraphError(null);
      try {
        const { data } = await axios.get(
          `/api/graph-events?limit=&status=&tenant=${graphTenant}&timeFrom=${range}&from=${customRange.from}&to=${customRange.to}`,
          { signal }
        );
        setGraphRows(data.rows);
      } catch (err) {
        if (axios.isCancel(err)) return; // a newer request replaced this one
        console.error("Failed to load email volume", err);
        setGraphError("Couldn't load email volume");
      } finally {
        if (!signal.aborted) setGraphLoading(false);
      }
    };

    fetchGraphRows();
    fetchStats();

    return () => controller.abort();
  }, [tenant, range, currentUser, customRange, reloadKey]);

  return (
    <>
      <StatTiles t={t} stats={stats} sent={sent} />
      <div className="grid-1">
        <section className="card">
          {/* <header><div><h2>Email volume</h2><p className="hint">Sent versus failed or delayed</p></div></header> */}
          <div className="pad">
            <VolumeChart
              events={graphRows}
              hours={range}
              customRange={range ? null : customRange}
              loading={graphLoading}
              error={graphError}
              onRetry={() => setReloadKey((k) => k + 1)}
              onBarClick={({ from, to }) => router.push(`/transactions?from=${from}&to=${to}`)}

            />
          </div>
        </section>
        {/* <section className="card">
          <header>
            <div><h2>Failures</h2><p className="hint">Errors and troubleshooting</p></div>
            <Link className="link" href="/failures">View all</Link>
          </header>
          <div className="pad"><FailureList stats={stats} limit={5} /></div>
        </section> */}
      </div>
      {/* <div className="grid-2">
        <section className="card">
          <header>
            <div><h2>Recent transactions</h2><p className="hint">Click a row for the full detail</p></div>
            <Link className="link" href="/transactions">View all</Link>
          </header>
          <TxTable list={result.rows} limit={6} status={'All'} q="" compact tenant={tenant} currentUser={currentUser} />
        </section>
        <section className="card">
          <header>
            <div><h2>Blocked recipients</h2><p className="hint">{blocked.length} blocked</p></div>
            <Link className="link" href="/blocklist">Manage</Link>
          </header>
          <BlockTable compact />
        </section>
      </div> */}
    </>
  );
}