import axios from "axios";
import { formatDateTime } from "@/lib/format";
import { buildEventParams } from "@/lib/event-params";

// Safety cap so a huge range can't freeze the browser
export const MAX_EXPORT_ROWS = 10_000;

const STATUS_LABEL = { Held: "Pending" };
const statusLabel = (s) => STATUS_LABEL[s] ?? s ?? "";

// `pdf: false` keeps a column in the CSV only
const COLUMNS = [
    { header: "Sl", value: (r, i) => i + 1 },
    { header: "Time", value: (r) => (r.occurredAt ? formatDateTime(r.occurredAt) : "") },
    { header: "To", value: (r) => r.toAddress ?? "" },
    { header: "From", value: (r) => r.fromAddress ?? "" },
    { header: "Subject", value: (r) => r.subject ?? "" },
    { header: "Status", value: (r) => statusLabel(r.status) },
    { header: "Message ID", value: (r) => r.id ?? "", pdf: false },
];

/* ───────────── Data ───────────── */

export async function fetchAllEvents(filters, total, signal) {
    const limit = Math.min(total || MAX_EXPORT_ROWS, MAX_EXPORT_ROWS);
    const { data } = await axios.get("/api/events", {
        params: buildEventParams({ ...filters, limit }),
        signal,
    });
    const rows = (data.rows ?? []).slice(0, MAX_EXPORT_ROWS);
    const serverTotal = Number(data.total ?? rows.length);
    return { rows, total: serverTotal, truncated: serverTotal > rows.length };
}

/* ───────────── Helpers ───────────── */

export function describeFilters({ status, tenant, range, customRange, q, currentUser }) {
    const out = [];
    out.push(`Status: ${!status || status === "All" ? "All" : statusLabel(status)}`);

    const tenantName =
        currentUser?.role === "USER" ? currentUser.domain : !tenant || tenant === "all" ? "All tenants" : tenant;
    if (tenantName) out.push(`Tenant: ${tenantName}`);

    if (customRange?.from || customRange?.to) {
        const f = customRange.from ? formatDateTime(customRange.from) : "…";
        const t = customRange.to ? formatDateTime(customRange.to) : "now";
        out.push(`Period: ${f} – ${t}`);
    } else if (range && typeof range !== "object") {
        out.push(`Period: ${range}`);
    }

    if (q?.trim()) out.push(`Search: "${q.trim()}"`);
    return out;
}

function fileName(ext, { status }) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    const ts = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
    const part = status && status !== "All" ? `-${statusLabel(status).toLowerCase()}` : "";
    return `transactions${part}-${ts}.${ext}`;
}

function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ───────────── CSV ───────────── */

function csvCell(value) {
    let s = String(value ?? "");
    // Stop spreadsheet apps from running cell contents as formulas
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportCSV(rows, filters) {
    const lines = [
        COLUMNS.map((c) => csvCell(c.header)).join(","),
        ...rows.map((r, i) => COLUMNS.map((c) => csvCell(c.value(r, i))).join(",")),
    ];
    // BOM so Excel reads UTF-8 (names, non-English subjects) correctly
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    downloadBlob(blob, fileName("csv", filters));
}

/* ───────────── PDF ───────────── */

const STATUS_COLORS = {
    Sent: [22, 128, 61],
    HardFail: [194, 52, 43],
    SoftFail: [180, 110, 0],
    Held: [100, 116, 139],
};

export async function exportPDF(rows, filters) {
    // Loaded on demand so the PDF library isn't in the page bundle
    const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);

    const cols = COLUMNS.filter((c) => c.pdf !== false);
    const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const M = 40;

    // Header
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.setTextColor(20);
    doc.text("Transactions", M, M);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(100);
    const meta = [
        ...describeFilters(filters),
        `Rows: ${rows.length.toLocaleString()}`,
        `Generated: ${formatDateTime(new Date().toISOString())}`,
    ].join("    ·    ");
    const metaLines = doc.splitTextToSize(meta, pageW - M * 2);
    doc.text(metaLines, M, M + 18);

    const statusIdx = cols.findIndex((c) => c.header === "Status");

    autoTable(doc, {
        startY: M + 18 + metaLines.length * 11 + 8,
        head: [cols.map((c) => c.header)],
        body: rows.map((r, i) => cols.map((c) => String(c.value(r, i)))),
        margin: { left: M, right: M, bottom: 36 },
        styles: { font: "helvetica", fontSize: 8, cellPadding: 4, overflow: "linebreak", textColor: 30 },
        headStyles: { fillColor: [30, 41, 59], textColor: 255, fontStyle: "bold" },
        alternateRowStyles: { fillColor: [246, 247, 249] },
        columnStyles: {
            0: { cellWidth: 30, halign: "right" },
            1: { cellWidth: 105 },
            [statusIdx]: { cellWidth: 62, fontStyle: "bold" },
        },
        didParseCell: (d) => {
            if (d.section === "body" && d.column.index === statusIdx) {
                const raw = rows[d.row.index]?.status;
                if (STATUS_COLORS[raw]) d.cell.styles.textColor = STATUS_COLORS[raw];
            }
        },
    });

    // Footer with page numbers
    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
        doc.setPage(i);
        doc.setFontSize(8);
        doc.setTextColor(140);
        doc.text("Mail Dashboard · Transactions", M, pageH - 18);
        doc.text(`Page ${i} of ${pages}`, pageW - M, pageH - 18, { align: "right" });
    }

    doc.save(fileName("pdf", filters));
}