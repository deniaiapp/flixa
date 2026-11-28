import { Hono } from "hono";
import { getClientSignalLogStats, queryClientSignalLogs } from "../../utils/deni/clientSignalLog";

export const adminLookupRouter = new Hono();

// Keep old bookmarks and authenticated API clients working without a second UI.
adminLookupRouter.get("/lookup", (c) => c.redirect("/admin/logs?view=client", 302));

adminLookupRouter.get("/lookup/api", (c) => {
  const userId = c.req.query("userId") || undefined;
  const apiKey = c.req.query("apiKey") || undefined;
  const client = c.req.query("client") || undefined;
  const outcome = c.req.query("outcome") || undefined;
  const path = c.req.query("path") || undefined;
  const allowedRaw = c.req.query("allowed");
  const limitRaw = c.req.query("limit");

  let allowed: boolean | undefined;
  if (allowedRaw === "true" || allowedRaw === "1") allowed = true;
  if (allowedRaw === "false" || allowedRaw === "0") allowed = false;

  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;

  const stats = getClientSignalLogStats();
  const entries = queryClientSignalLogs({
    userId,
    apiKey,
    client,
    outcome,
    path,
    allowed,
    limit,
  });

  return c.json({ stats, count: entries.length, entries });
});
