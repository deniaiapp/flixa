import type { ModelOption } from "../../shared/types";
import { modelsMessages } from "../messages/models";
import { messagesFor } from "./i18n";

/** The group that lists every model. */
export const ALL_GROUP = "all";

export interface ModelGroup {
  /** `ALL_GROUP`, or the vendor's key. */
  id: string;
  label: string;
  models: ModelOption[];
}

/** Vendor keys that name the same vendor. */
const VENDOR_ALIASES: Record<string, string> = {
  "x-ai": "xai",
  "meta-llama": "meta",
  mistralai: "mistral",
  moonshotai: "moonshot",
};

const VENDOR_LABELS: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI",
  meta: "Meta",
  mistral: "Mistral",
  deepseek: "DeepSeek",
  moonshot: "Moonshot AI",
  qwen: "Qwen",
};

/** The vendor a model id starts with (`openai/gpt-5` gives `openai`), or null without one. */
export function modelVendor(id: string): string | null {
  const slash = id.indexOf("/");
  if (slash <= 0) {
    return null;
  }
  const vendor = id.slice(0, slash).toLowerCase();
  return VENDOR_ALIASES[vendor] ?? vendor;
}

function vendorLabel(vendor: string): string {
  return VENDOR_LABELS[vendor] ?? vendor.charAt(0).toUpperCase() + vendor.slice(1);
}

/**
 * The picker's sidebar: every model, then one group per vendor in the order the list
 * first names them. A list from one vendor, or without vendors, is a single group.
 */
export function groupModels(models: readonly ModelOption[]): ModelGroup[] {
  const t = messagesFor(modelsMessages);
  const all: ModelGroup = { id: ALL_GROUP, label: t("allModels"), models: [...models] };
  const vendors = new Map<string, ModelGroup>();
  for (const model of models) {
    const vendor = modelVendor(model.id) ?? "other";
    let group = vendors.get(vendor);
    if (!group) {
      group = {
        id: vendor,
        label: vendor === "other" ? t("otherVendors") : vendorLabel(vendor),
        models: [],
      };
      vendors.set(vendor, group);
    }
    group.models.push(model);
  }
  return vendors.size < 2 ? [all] : [all, ...vendors.values()];
}

/** Models whose name, id, vendor, or description contains the query. */
export function filterModels(models: readonly ModelOption[], query: string): ModelOption[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...models];
  }
  return models.filter((model) => {
    const vendor = modelVendor(model.id);
    return [model.label, model.id, vendor ? vendorLabel(vendor) : "", model.description ?? ""]
      .join("\n")
      .toLowerCase()
      .includes(needle);
  });
}
