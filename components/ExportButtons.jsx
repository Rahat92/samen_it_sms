"use client";

import { useEffect, useRef, useState } from "react";
import axios from "axios";
import { MAX_EXPORT_ROWS, exportCSV, exportPDF, fetchAllEvents } from "@/lib/export-events";

function DownloadIcon() {
    return (
        <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
        </svg>
    );
}

/**
 * Downloads every row matching the current filters (not just the visible page).
 * `filters`: { currentUser, tenant, range, customRange, status, q }
 */
export default function ExportButtons({ filters, total }) {
    const [busy, setBusy] = useState(null); // "csv" | "pdf" | null
    const [note, setNote] = useState(null); // { tone: "info" | "error", text }
    const abortRef = useRef(null);

    // Cancel an in-flight export if the user leaves the page
    useEffect(() => () => abortRef.current?.abort(), []);

    // A message about the previous export is stale once the filters change
    const filterKey = JSON.stringify([filters.status, filters.tenant, filters.range, filters.customRange, filters.q]);
    useEffect(() => setNote(null), [filterKey]);

    const run = async (kind) => {
        if (busy) return;
        const controller = new AbortController();
        abortRef.current = controller;
        setBusy(kind);
        setNote(null);
        try {
            const { rows, truncated, total: all } = await fetchAllEvents(filters, total, controller.signal);
            if (!rows.length) {
                setNote({ tone: "info", text: "Nothing to export for these filters." });
                return;
            }
            if (kind === "csv") exportCSV(rows, filters);
            else await exportPDF(rows, filters);

            if (truncated) {
                setNote({
                    tone: "info",
                    text: `Exported the first ${rows.length.toLocaleString()} of ${all.toLocaleString()} rows. Narrow the filters to export the rest.`,
                });
            }
        } catch (err) {
            if (axios.isCancel(err)) return;
            console.error(`${kind.toUpperCase()} export failed:`, err);
            setNote({ tone: "error", text: "Export failed. Please try again." });
        } finally {
            if (!controller.signal.aborted) setBusy(null);
        }
    };

    const disabled = !total || !!busy;
    const count = Math.min(total || 0, MAX_EXPORT_ROWS).toLocaleString();

    return (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {note && (
                <span
                    role={note.tone === "error" ? "alert" : "status"}
                    style={{ fontSize: 12, color: note.tone === "error" ? "var(--bad)" : "var(--muted)" }}
                >
                    {note.text}
                </span>
            )}
            <div role="group" aria-label="Download" style={{ display: "flex", gap: 6 }}>
                {[
                    { kind: "pdf", label: "PDF" },
                    { kind: "csv", label: "CSV" },
                ].map(({ kind, label }) => (
                    <button
                        key={kind}
                        type="button"
                        className="btn sm"
                        onClick={() => run(kind)}
                        disabled={disabled}
                        aria-busy={busy === kind}
                        title={total ? `Download ${count} rows as ${label}` : "No rows to download"}
                        style={{ display: "inline-flex", alignItems: "center", gap: 6, opacity: disabled && busy !== kind ? 0.6 : 1 }}
                    >
                        <DownloadIcon />
                        {busy === kind ? `Preparing ${label}…` : label}
                    </button>
                ))}
            </div>
        </div>
    );
}