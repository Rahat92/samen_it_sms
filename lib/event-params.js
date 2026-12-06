// Single source of truth for the /api/events query, so the table and the
// exports always ask the server for exactly the same rows.
export function buildEventParams({ currentUser, tenant, range, customRange, status, q, limit }) {
    return {
        limit,
        status: !status || status === "All" ? "" : status,
        tenant:
            currentUser?.role === "USER"
                ? currentUser.domain
                : !tenant || tenant === "all"
                    ? ""
                    : tenant,
        timeFrom: !range?.from ? range : "",
        from: customRange?.from,
        to: customRange?.to,
        q: q ?? "",
    };
}