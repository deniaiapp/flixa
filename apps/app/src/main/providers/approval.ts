import type { ApprovalMode } from "@deniai/flixa-core";
import type { ApprovalLevel } from "../../shared/types";

/** The app approval levels expressed as the Flixa clients' approval modes. */
export const FLIXA_APPROVAL_MODES: Readonly<Record<ApprovalLevel, ApprovalMode>> = {
  manual: "MANUAL_APPROVE",
  safe: "SAFE_APPROVE",
  auto: "AUTO_APPROVE",
  full: "ALL_APPROVE",
};
