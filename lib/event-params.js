// Single source of truth for the /api/events query, so the table and the
// exports always ask the server for exactly the same rows.
export function buildEventParams({ currentUser, tenant, range, customRange, status, q, limit }) {
  // A clicked chart bar passes its time slot as { from, to } in ms
  const slot =
    range && typeof range === "object" && Number.isFinite(range.from) && Number.isFinite(range.to)
      ? range
      : null;

  return {
    limit,
    status: !status || status === "All" ? "" : status,
    tenant:
      currentUser?.role === "USER"
        ? currentUser.domain
        : !tenant || tenant === "all"
          ? ""
          : tenant,
    // hours-based range, only when there is no slot
    timeFrom: slot ? "" : !range?.from ? range : "",
    // slot wins over the date picker; both are sent as ms
    from: slot ? slot.from : customRange?.from,
    to: slot ? slot.to : customRange?.to,
    q: q ?? "",
  };
}