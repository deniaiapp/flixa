import { Hono } from "hono";
import { validateAgentApiKey } from "../../middleware/validateAgentAuth";
import {
  parseWebSearchRequest,
  requestDeniSearch,
  searchReservationUnits,
  searchUsageUnits,
  WebSearchError,
} from "../../utils/agent/webSearch";
import { isAuthDisabledMode } from "../../utils/authMode";
import {
  getDeniBillingProfile,
  getUpgradeUrl,
  getVerifyUrl,
  reserveUsageQuota,
  settleUsageQuota,
  USAGE_UNIT,
  type UsageReservation,
} from "../../utils/deni";

const router = new Hono<{ Variables: { agentUserId: string } }>();

/**
 * `POST /v1/agent/search`: the web search behind the agent's `WebSearch` tool.
 *
 * Any plan may search; it is paid from the usage every model draws on. The
 * expected cost is reserved first, and what the search did cost is settled
 * afterwards. A search that fails costs nothing.
 */
router.post("/agent/search", validateAgentApiKey, async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  const parsed = parseWebSearchRequest(body);
  if (!("request" in parsed)) {
    return c.json(
      {
        error: {
          message: parsed.message,
          type: "invalid_request_error",
          param: parsed.param,
          code: "invalid_parameter",
        },
      },
      400,
    );
  }
  const { request } = parsed;
  const userId = c.get("agentUserId");

  let reservation: UsageReservation | undefined;
  if (!isAuthDisabledMode()) {
    const profile = await getDeniBillingProfile(userId);
    const amount = searchReservationUnits(request.num_results);
    const reserved = await reserveUsageQuota(
      userId,
      // One pool for every model and for search; `basic` is the row it is kept in.
      "basic",
      profile.tier,
      profile.hasVerifiedPaymentMethod,
      amount,
      profile,
    );
    if (!reserved.allowed) {
      return c.json(
        {
          error: {
            message: `Insufficient monthly usage left for a web search (${amount} estimated usage units). Please upgrade your plan or wait for the usage reset.`,
            type: "quota_exceeded",
            param: null,
            code: "USAGE_LIMIT_EXCEEDED",
            category: "basic",
            tier: profile.tier,
            canVerifyForBoost: profile.tier === "free" && !profile.hasVerifiedPaymentMethod,
            canUpgrade: profile.tier !== "pro",
            verifyUrl: getVerifyUrl(),
            upgradeUrl: getUpgradeUrl(),
          },
        },
        429,
      );
    }
    reservation = reserved.reservation;
  }

  /** Exactly once: the reservation becomes the charge, or is given back with 0. */
  const settle = async (units: number): Promise<void> => {
    if (!reservation) return;
    const settling = reservation;
    reservation = undefined;
    await settleUsageQuota(settling, units).catch((error: unknown) => {
      // The reservation stays charged and on record for reconciliation.
      console.error(`[Usage] Search settlement failed reservation=${settling.id}:`, error);
    });
  };

  let outcome;
  try {
    outcome = await requestDeniSearch(request, { signal: c.req.raw.signal });
  } catch (error) {
    await settle(0);
    if (error instanceof WebSearchError) {
      return c.json(
        {
          error: {
            message: error.message,
            type: "server_error",
            param: null,
            code: error.code,
          },
        },
        error.status,
      );
    }
    throw error;
  }

  const units = searchUsageUnits(outcome.costMicros);
  await settle(units);
  return c.json({
    object: "search",
    query: request.query,
    results: outcome.results,
    usage: { units, unit: USAGE_UNIT },
  });
});

export { router as searchRouter };
