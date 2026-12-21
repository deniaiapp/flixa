import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getModelCategory, getRequiredTierForModel, isTierSufficient } from "../utils/deni/models";
import {
  ANTHROPIC_MODEL_DEFINITIONS,
  getLongContextUsageMultiplier,
  getModelContextWindow,
  getModelDefinition,
  getModelTokenUsageMultiplier,
  getUsagePromotionFactor,
  isPremiumModelDefinition,
  DEFAULT_MODEL,
  listModelDefinitions,
  MODEL_DEFINITIONS,
  resolveAvailableModelId,
  USAGE_PROMOTIONS,
} from "../utils/agent/models";

describe("Claude Fable 5.2 model support", () => {
  test("registers the official model id, limits, pricing tier, and efforts", () => {
    const model = getModelDefinition("claude-fable-5-2");
    const anthropicModel = ANTHROPIC_MODEL_DEFINITIONS.find(
      (entry) => entry.id === "claude-fable-5-2",
    );

    assert.equal(model?.id, "anthropic/claude-fable-5.2");
    assert.equal(model?.tier, "plus");
    assert.equal(getRequiredTierForModel("claude-fable-5-2"), "plus");
    assert.equal(model?.contextWindow, 1_000_000);
    assert.equal(model?.maxOutputTokens, 128_000);
    assert.deepEqual(model?.efforts, ["low", "medium", "high", "xhigh", "max"]);
    // Base tier outside the v8 launch promotion (25% off through 2026-12-01 JST).
    const afterPromotions = new Date("2027-01-01T00:00:00Z");
    assert.equal(getModelTokenUsageMultiplier("claude-fable-5-2", undefined, afterPromotions), 16);
    assert.equal(
      getModelTokenUsageMultiplier(
        "claude-fable-5-2",
        undefined,
        new Date("2026-11-20T12:00:00+09:00"),
      ),
      12,
    );
    assert.equal(
      resolveAvailableModelId("anthropic/claude-fable-5-2"),
      "anthropic/claude-fable-5.2",
    );
    assert.partialDeepStrictEqual(anthropicModel, {
      display_name: "Claude Fable 5.2",
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
    });
    assert.deepEqual(anthropicModel?.capabilities.effort.xhigh, {
      supported: true,
    });
    assert.deepEqual(anthropicModel?.capabilities.thinking.types.enabled, {
      supported: false,
    });
  });
});

describe("Claude Sonnet 5.5 model support", () => {
  test("registers the official model id, limits, pricing tier, and efforts", () => {
    const model = getModelDefinition("claude-sonnet-5-5");
    const anthropicModel = ANTHROPIC_MODEL_DEFINITIONS.find(
      (entry) => entry.id === "claude-sonnet-5-5",
    );

    assert.equal(model?.id, "anthropic/claude-sonnet-5.5");
    assert.equal(model?.tier, "free");
    assert.equal(getModelCategory("claude-sonnet-5-5"), "basic");
    assert.equal(getRequiredTierForModel("claude-sonnet-5-5"), null);
    assert.equal(model?.contextWindow, 1_000_000);
    assert.equal(model?.maxOutputTokens, 128_000);
    assert.deepEqual(model?.efforts, ["low", "medium", "high", "xhigh", "max"]);
    assert.equal(getModelTokenUsageMultiplier("claude-sonnet-5-5"), 4);
    assert.equal(
      resolveAvailableModelId("anthropic/claude-sonnet-5-5"),
      "anthropic/claude-sonnet-5.5",
    );
    assert.partialDeepStrictEqual(anthropicModel, {
      display_name: "Claude Sonnet 5.5",
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
    });
    assert.deepEqual(anthropicModel?.capabilities.effort.xhigh, {
      supported: true,
    });
  });
});

describe("Claude Opus 5.6 and Claude Sonnet 5.6 model support", () => {
  test("registers Claude Opus 5.6 as Claude Opus 5.5: same tier, plan, limits and efforts", () => {
    const model = getModelDefinition("claude-opus-5-6");
    const previous = getModelDefinition("claude-opus-5-5");

    assert.equal(model?.id, "anthropic/claude-opus-5.6");
    assert.equal(model?.tier, "plus");
    assert.equal(getRequiredTierForModel("claude-opus-5-6"), "plus");
    assert.equal(model?.usageTier, 4);
    assert.equal(getModelTokenUsageMultiplier("claude-opus-5-6"), 8);
    for (const key of [
      "usageTier",
      "tier",
      "contextWindow",
      "maxOutputTokens",
      "efforts",
    ] as const) {
      assert.deepEqual(model?.[key], previous?.[key], key);
    }
    assert.equal(resolveAvailableModelId("anthropic/claude-opus-5-6"), "anthropic/claude-opus-5.6");
    // The v8 launch promotion was Claude Opus 5.5's alone.
    assert.equal(
      getUsagePromotionFactor("claude-opus-5-6", new Date("2026-11-20T12:00:00+09:00")),
      1,
    );
  });

  test("registers Claude Sonnet 5.6 as Claude Sonnet 5.5: same tier, plan, limits and efforts", () => {
    const model = getModelDefinition("claude-sonnet-5-6");
    const previous = getModelDefinition("claude-sonnet-5-5");

    assert.equal(model?.id, "anthropic/claude-sonnet-5.6");
    assert.equal(model?.tier, "free");
    assert.equal(getModelCategory("claude-sonnet-5-6"), "basic");
    assert.equal(getRequiredTierForModel("claude-sonnet-5-6"), null);
    assert.equal(getModelTokenUsageMultiplier("claude-sonnet-5-6"), 4);
    assert.equal(getModelTokenUsageMultiplier("claude-sonnet-5-6", "free"), 4);
    for (const key of [
      "usageTier",
      "tier",
      "contextWindow",
      "maxOutputTokens",
      "efforts",
    ] as const) {
      assert.deepEqual(model?.[key], previous?.[key], key);
    }
    assert.equal(
      resolveAvailableModelId("anthropic/claude-sonnet-5-6"),
      "anthropic/claude-sonnet-5.6",
    );
  });

  test("lists both in Anthropic's format, with thinking that cannot be given a budget", () => {
    for (const [id, name] of [
      ["claude-opus-5-6", "Claude Opus 5.6"],
      ["claude-sonnet-5-6", "Claude Sonnet 5.6"],
    ] as const) {
      const anthropicModel = ANTHROPIC_MODEL_DEFINITIONS.find((entry) => entry.id === id);
      assert.partialDeepStrictEqual(anthropicModel, {
        display_name: name,
        max_input_tokens: 1_000_000,
        max_tokens: 128_000,
      });
      assert.deepEqual(anthropicModel?.capabilities.effort.xhigh, { supported: true });
      assert.deepEqual(anthropicModel?.capabilities.thinking.types, {
        enabled: { supported: false },
        adaptive: { supported: true },
      });
    }
  });
});

describe("Claude Haiku 5.5 model support", () => {
  test("registers the official model id, limits, pricing tier, and efforts", () => {
    const model = getModelDefinition("claude-haiku-5-5");
    const anthropicModel = ANTHROPIC_MODEL_DEFINITIONS.find(
      (entry) => entry.id === "claude-haiku-5-5",
    );

    assert.equal(model?.id, "anthropic/claude-haiku-5.5");
    assert.equal(model?.tier, "free");
    assert.equal(getModelCategory("claude-haiku-5-5"), "basic");
    assert.equal(getRequiredTierForModel("claude-haiku-5-5"), null);
    assert.equal(model?.contextWindow, 1_000_000);
    assert.equal(model?.maxOutputTokens, 128_000);
    assert.deepEqual(model?.efforts, ["low", "medium", "high", "xhigh", "max"]);
    assert.equal(getModelTokenUsageMultiplier("claude-haiku-5-5"), 1);
    assert.equal(
      resolveAvailableModelId("anthropic/claude-haiku-5-5"),
      "anthropic/claude-haiku-5.5",
    );
    assert.partialDeepStrictEqual(anthropicModel, {
      display_name: "Claude Haiku 5.5",
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
    });
    assert.deepEqual(anthropicModel?.capabilities.effort.xhigh, {
      supported: true,
    });
  });
});

describe("Codex long-context model support", () => {
  test("registers GPT-6.2 Astra at the Claude Fable 5.2 usage tier", () => {
    const definition = getModelDefinition("gpt-6.2-astra");

    assert.equal(definition?.id, "openai/gpt-6.2-astra");
    assert.equal(definition?.usageTier, 5);
    assert.equal(getModelTokenUsageMultiplier("gpt-6.2-astra"), 16);
  });

  test("registers GPT-6.3 Astra as GPT-6.2 Astra: same tier, limits and efforts", () => {
    const definition = getModelDefinition("gpt-6.3-astra");
    const previous = getModelDefinition("openai/gpt-6.2-astra");

    assert.equal(definition?.id, "openai/gpt-6.3-astra");
    assert.equal(definition?.label, "GPT-6.3 Astra");
    assert.equal(definition?.usageTier, 5);
    assert.equal(definition?.tier, "plus");
    assert.equal(definition?.images, true);
    assert.equal(getModelTokenUsageMultiplier("gpt-6.3-astra"), 16);
    assert.equal(definition?.contextWindow, previous?.contextWindow);
    assert.equal(definition?.maxOutputTokens, previous?.maxOutputTokens);
    assert.equal(definition?.longContextThreshold, 272_000);
    assert.deepEqual(definition?.efforts, previous?.efforts);
  });

  test("registers GPT-6.2 Sol and GPT-6 Luna with current context limits", () => {
    for (const slug of ["gpt-6.2-sol", "gpt-6-luna"]) {
      const definition = getModelDefinition(slug);

      assert.equal(definition?.id, `openai/${slug}`);
      assert.equal(definition?.contextWindow, 1_050_000);
      assert.equal(definition?.maxOutputTokens, 128_000);
      assert.ok(definition?.tags.includes("long-context"));
      assert.equal(getModelTokenUsageMultiplier(slug), slug === "gpt-6.2-sol" ? 4 : 1);
    }
  });

  test("registers GPT-6.1 Terra with the official limits and supported efforts", () => {
    const model = getModelDefinition("gpt-6.1-terra");

    assert.equal(model?.id, "openai/gpt-6.1-terra");
    assert.equal(model?.label, "GPT-6.1 Terra");
    assert.equal(model?.usageTier, 2);
    assert.equal(model?.contextWindow, 1_050_000);
    assert.equal(model?.maxOutputTokens, 128_000);
    assert.deepEqual(model?.efforts, ["none", "low", "medium", "high", "xhigh", "max"]);
    assert.equal(resolveAvailableModelId("gpt-6.1-terra"), "openai/gpt-6.1-terra");
    assert.equal(getLongContextUsageMultiplier("gpt-6.1-terra", { input_tokens: 272_001 }), 2);
    assert.equal(getLongContextUsageMultiplier("gpt-6.1-terra", { input_tokens: 272_000 }), 1);
  });

  test("registers DeepSeek V4.1 Flash as a Tier 2 free model without a long-context surcharge", () => {
    const model = getModelDefinition("deepseek-v4.1-flash");

    assert.equal(model?.id, "deepseek/deepseek-v4.1-flash");
    assert.equal(model?.tier, "free");
    assert.equal(model?.contextWindow, 1_000_000);
    assert.equal(model?.maxOutputTokens, 384_000);
    assert.deepEqual(model?.efforts, ["low", "high", "max"]);
    assert.equal(resolveAvailableModelId("deepseek-v4.1-flash"), "deepseek/deepseek-v4.1-flash");
    assert.equal(model?.usageTier, 2);
    assert.equal(getModelTokenUsageMultiplier("deepseek-v4.1-flash"), 2);
    assert.equal(getModelTokenUsageMultiplier("deepseek-v4.1-flash", "free"), 2);
    assert.equal(
      getLongContextUsageMultiplier("deepseek-v4.1-flash", { input_tokens: 500_000 }),
      1,
    );
  });

  test("exposes the 1M context limits on the Codex GPT-6 models", () => {
    for (const model of ["openai/gpt-6.2-sol", "openai/gpt-6-luna"]) {
      const definition = getModelDefinition(model);

      assert.equal(definition?.contextWindow, 1_050_000);
      assert.equal(definition?.maxOutputTokens, 128_000);
      assert.ok(definition?.tags.includes("codex"));
    }
    assert.equal(getModelContextWindow("gpt-6.2-sol"), 1_050_000);
  });

  test("no longer registers the removed GPT-5.6 models", () => {
    for (const model of ["openai/gpt-5.6-sol", "openai/gpt-5.6-terra", "openai/gpt-5.6-luna"]) {
      assert.equal(getModelDefinition(model), undefined);
    }
  });

  test("offers the current model of each line, and the one before it of three", () => {
    assert.deepEqual(MODEL_DEFINITIONS.map((model) => model.id).sort(), [
      "anthropic/claude-fable-5.2",
      "anthropic/claude-haiku-5.5",
      "anthropic/claude-opus-5.5",
      "anthropic/claude-opus-5.6",
      "anthropic/claude-sonnet-5.5",
      "anthropic/claude-sonnet-5.6",
      "deepseek/deepseek-v4.1-flash",
      "openai/gpt-6-luna",
      "openai/gpt-6.1-terra",
      "openai/gpt-6.2-astra",
      "openai/gpt-6.2-sol",
      "openai/gpt-6.3-astra",
    ]);
    assert.equal(getModelDefinition("anthropic/claude-fable-5.1"), undefined);
    assert.equal(getModelDefinition("claude-fable-5-1"), undefined);
  });

  test("no longer registers the GPT-6 models that GPT-6.2 replaced", () => {
    for (const model of ["openai/gpt-6-astra", "openai/gpt-6-sol", "openai/gpt-6.1-sol"]) {
      assert.equal(getModelDefinition(model), undefined);
    }
  });

  test("resolves GPT-6 slugs without a provider prefix", () => {
    assert.equal(resolveAvailableModelId("gpt-6.2-sol"), "openai/gpt-6.2-sol");
    assert.equal(resolveAvailableModelId("gpt-6-luna"), "openai/gpt-6-luna");
  });

  test("resolves the Codex gpt-5.6 alias to the Sol model", () => {
    assert.equal(resolveAvailableModelId("gpt-5.6"), "openai/gpt-5.6-sol");
    assert.equal(resolveAvailableModelId("openai/gpt-5.6"), "openai/gpt-5.6-sol");
  });

  test("keeps the existing long-context quota multiplier", () => {
    assert.equal(
      getLongContextUsageMultiplier("gpt-6-luna", {
        input_tokens: 900_000,
      }),
      2,
    );
    assert.equal(
      getLongContextUsageMultiplier("gpt-6-luna", {
        input_tokens: 200_000,
      }),
      1,
    );
  });

  test("allows only GPT-6 Luna, GPT-6.1 Terra, DeepSeek V4.1 Flash, Haiku 5.5, and Sonnet 5.6 / 5.5 on the free plan and flags it as default", () => {
    const free = MODEL_DEFINITIONS.filter((model) => model.tier === "free");
    const defaults = listModelDefinitions().filter((model) => model.default);

    assert.deepEqual(free.map((model) => model.id).sort(), [
      "anthropic/claude-haiku-5.5",
      "anthropic/claude-sonnet-5.5",
      "anthropic/claude-sonnet-5.6",
      "deepseek/deepseek-v4.1-flash",
      "openai/gpt-6-luna",
      "openai/gpt-6.1-terra",
    ]);
    assert.deepEqual(
      defaults.map((model) => model.id),
      [DEFAULT_MODEL],
    );
    assert.equal(DEFAULT_MODEL, "openai/gpt-6-luna");
  });

  test("requires a paid plan for unlisted and removed models", () => {
    assert.equal(getRequiredTierForModel("openai/gpt-6-luna"), null);
    assert.equal(getRequiredTierForModel("openai/gpt-5.5"), "plus");
    assert.equal(getRequiredTierForModel("anthropic/claude-opus-4.8"), "plus");
  });

  test("Go reaches free-tier models only", () => {
    assert.equal(isTierSufficient("go", "plus"), false);
    assert.equal(isTierSufficient("go", "pro"), false);
    assert.equal(isTierSufficient("plus", "plus"), true);
    assert.equal(isTierSufficient("pro", "plus"), true);
  });

  test("charges Sonnet 5.5 at 4x on every plan", () => {
    assert.equal(getModelTokenUsageMultiplier("claude-sonnet-5-5", "free"), 4);
    assert.equal(getModelTokenUsageMultiplier("claude-sonnet-5-5", "plus"), 4);
    assert.equal(getModelTokenUsageMultiplier("claude-sonnet-5-5"), 4);
    assert.equal(getModelTokenUsageMultiplier("gpt-6-luna", "free"), 1);
  });

  test("assigns cost tiers explicitly to every registered model", () => {
    assert.equal(
      MODEL_DEFINITIONS.every((model) => typeof model.usageTier === "number"),
      true,
    );
    // Base tiers, outside any usage promotion.
    const afterPromotions = new Date("2027-01-01T00:00:00Z");
    assert.equal(getModelTokenUsageMultiplier("openai/gpt-6.2-sol", undefined, afterPromotions), 4);
    assert.equal(
      getModelTokenUsageMultiplier("anthropic/claude-opus-5.5", undefined, afterPromotions),
      8,
    );
    assert.equal(
      getModelTokenUsageMultiplier("anthropic/claude-fable-5.2", undefined, afterPromotions),
      16,
    );
  });

  test("v8 launch: Claude Opus 5.5 counts half through 2026-12-01 (JST)", () => {
    const during = new Date("2026-11-20T12:00:00+09:00");
    const lastMoment = new Date("2026-12-01T23:59:59+09:00");
    const after = new Date("2026-12-02T00:00:00+09:00");
    for (const id of ["anthropic/claude-opus-5.5", "claude-opus-5-5"]) {
      assert.equal(getUsagePromotionFactor(id, during), 0.5);
      assert.equal(getUsagePromotionFactor(id, lastMoment), 0.5);
      assert.equal(getUsagePromotionFactor(id, after), 1);
    }
    assert.equal(getModelTokenUsageMultiplier("anthropic/claude-opus-5.5", undefined, during), 4);
    assert.equal(getModelTokenUsageMultiplier("anthropic/claude-opus-5.5", undefined, after), 8);
    // Fable 5.2 counts three quarters (25% off); other models are unaffected.
    assert.equal(
      USAGE_PROMOTIONS.find((entry) => entry.models.includes("anthropic/claude-fable-5.2"))?.factor,
      0.75,
    );
    assert.equal(getUsagePromotionFactor("anthropic/claude-sonnet-5.5", during), 1);
    assert.equal(getUsagePromotionFactor("openai/gpt-6.2-sol", during), 1);
  });

  test("exposes provider-supported efforts and excludes Voids models", () => {
    assert.equal(
      MODEL_DEFINITIONS.every((model) => Array.isArray(model.efforts)),
      true,
    );
    assert.deepEqual(getModelDefinition("openai/gpt-6.2-astra")?.efforts, [
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    assert.deepEqual(getModelDefinition("anthropic/claude-sonnet-5.5")?.efforts, [
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    assert.equal(getModelDefinition("glm-4.6"), undefined);
    assert.equal(getModelDefinition("grok-code-fast-1"), undefined);
  });
});

describe("usage tiers", () => {
  test("usage is not split by model class: every model spends the one pool", () => {
    for (const model of MODEL_DEFINITIONS) {
      assert.equal(getModelCategory(model.id), "basic");
    }
    assert.equal(getModelCategory("anthropic/claude-sonnet-5.5"), "basic");
  });

  test("older clients still get a premium flag for Tier 4 and above", () => {
    for (const model of MODEL_DEFINITIONS) {
      assert.equal(isPremiumModelDefinition(model), model.usageTier >= 4);
    }
  });

  test("clients still receive the multiplier and premium flag", () => {
    const astra = listModelDefinitions().find((model) => model.id === "openai/gpt-6.2-astra");
    assert.partialDeepStrictEqual(astra, {
      usageTier: 5,
      tokenUsageMultiplier: 16,
      premium: true,
    });
    const luna = listModelDefinitions().find((model) => model.id === "openai/gpt-6-luna");
    assert.partialDeepStrictEqual(luna, { usageTier: 1, tokenUsageMultiplier: 1, premium: false });
  });

  test("Claude Sonnet 5.5 is Tier 3 (4x) on every plan", () => {
    assert.equal(getModelTokenUsageMultiplier("anthropic/claude-sonnet-5.5"), 4);
    assert.equal(getModelTokenUsageMultiplier("anthropic/claude-sonnet-5.5", "free"), 4);
  });
});

describe("image input", () => {
  test("every model says whether it takes images, and all of today's do", () => {
    const models = listModelDefinitions();
    assert.ok(models.length > 0);
    for (const model of models) {
      assert.equal(model.images, true, model.id);
    }
  });
});
