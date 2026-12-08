import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type {
  AccountPlan,
  ModelOption,
  ProviderId,
  ProviderInfo,
  ProviderStatus,
} from "../../shared/types";
import { api } from "../lib/api";
import { formatTokens, formatUsageTier, PLAN_LABELS, planIncludes } from "../lib/format";
import { useMessages, type Translator } from "../lib/i18n";
import { ALL_GROUP, filterModels, groupModels } from "../lib/model-groups";
import { isTouchScreen } from "../lib/platform";
import { usePresence } from "../lib/use-presence";
import { useModels } from "../lib/use-models";
import { modelsMessages } from "../messages/models";
import { CheckIcon, ChevronDownIcon, SearchIcon, TierIcon } from "./Icons";
import { hasProviderLogo, ProviderLogo } from "./ProviderLogo";

type ModelsKey = keyof typeof modelsMessages.en;

/** One entry of the menu's side column. */
interface SideItem {
  id: string;
  label: string;
  /** Heading shown above the first item of each group. */
  group?: string;
  /** How many models it holds, when known. */
  count?: number;
  /** Shown before the label: the provider's or vendor's logo. */
  icon?: ReactNode;
  /** Shown but not selectable; the text says why, e.g. the provider is not set up. */
  disabledReason?: string;
}

/** Providers down the side instead of vendors: set by `ProviderModelPicker`. */
interface ProviderSide {
  items: SideItem[];
  /** The provider whose models are listed. */
  current: string;
  onSelect: (id: string) => void;
  /** Button text: the model in use, whichever provider is listed. */
  display: string;
  /** The button's tooltip: the provider and the model in use. */
  title: string;
  /** The model in use, for the chip next to the button text. */
  selected: ModelOption | undefined;
  /** Offered when the listed provider has no models, so it can still be switched to. */
  onUseProvider: () => void;
  /** The menu closed: the next time it opens, it lists the provider in use again. */
  onClosed: () => void;
}

interface ModelPickerProps {
  models: ModelOption[];
  loading: boolean;
  value: string;
  onChange: (value: string) => void;
  /** The account's plan, when known: models it does not include are shown but locked. */
  plan?: AccountPlan;
  /** Shown before the model's name on the button: the logo of the provider in use. */
  icon?: ReactNode;
  providerSide?: ProviderSide;
  /** Button's name in place of "Model", when it sets more than the model. */
  label?: string;
  /** Shown on the button right after the model's name, before its tier: e.g. the effort. */
  modelSuffix?: ReactNode;
  /** Shown on the button after the tier: the other settings the panel holds. */
  summary?: ReactNode;
  /**
   * More settings under the list (effort, approval, workspace). The menu stays open while
   * they change.
   */
  footer?: ReactNode;
  /** Picking a model leaves the menu open (with a `footer`, to set what is under the list). */
  keepOpenOnPick?: boolean;
}

/** With a side column: a fixed size, so switching entries or typing never resizes the menu. */
const WIDE = { width: 500, height: 480 };
const NARROW = { width: 340, height: 380 };
/** With settings under the list: taller, so the list keeps its room. */
const WITH_FOOTER = { width: 520, height: 600 };
/** Space kept between the menu and the window's edges, and between the menu and its button. */
const MARGIN = 8;
const GAP = 6;
/** With less room than this beside the button, the menu covers the button instead. */
const MIN_ROOM = 280;

interface Placement {
  left: number;
  width: number;
  height: number;
  /** Distance from the window's top or bottom edge, whichever the menu is anchored to. */
  top?: number;
  bottom?: number;
}

/** Where the menu goes: beside the button, and always inside the window. */
function placeMenu(button: DOMRect, size: { width: number; height: number }): Placement {
  const { innerWidth, innerHeight } = window;
  const width = Math.min(size.width, innerWidth - 2 * MARGIN);
  const left = Math.max(MARGIN, Math.min(button.left, innerWidth - width - MARGIN));
  const up = button.top >= innerHeight - button.bottom;
  const room = (up ? button.top : innerHeight - button.bottom) - GAP - MARGIN;
  const height =
    room >= MIN_ROOM
      ? Math.min(size.height, room)
      : Math.min(size.height, innerHeight - 2 * MARGIN);
  const edge = Math.min(
    (up ? innerHeight - button.top : button.bottom) + GAP,
    innerHeight - MARGIN - height,
  );
  return { left, width, height, ...(up ? { bottom: edge } : { top: edge }) };
}

/** Context window and reply limit, e.g. `400k context · 128k output`. */
function modelFacts(model: ModelOption, t: Translator<ModelsKey>): string | null {
  const facts = [
    model.contextWindow ? t("contextSize", { tokens: formatTokens(model.contextWindow) }) : null,
    model.maxOutputTokens ? t("outputSize", { tokens: formatTokens(model.maxOutputTokens) }) : null,
  ].filter((fact) => fact !== null);
  return facts.length > 0 ? facts.join(" · ") : null;
}

/**
 * The model menu: a search box, a side column, and a list of models. The side column
 * holds the models' vendors, or the app's providers when `providerSide` is set.
 */
export function ModelPicker(props: ModelPickerProps) {
  const { models, value, providerSide } = props;
  const t = useMessages(modelsMessages);
  const [open, setOpen] = useState(false);
  const { mounted, closing } = usePresence(open);
  const [query, setQuery] = useState("");
  const [vendorId, setVendorId] = useState(ALL_GROUP);
  const [active, setActive] = useState(0);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const hasFooter = Boolean(props.footer);

  const selected = providerSide ? providerSide.selected : models.find(({ id }) => id === value);
  const vendorGroups = groupModels(filterModels(models, query)).filter(
    (group) => group.models.length > 0,
  );
  // From the whole list, so the side column does not come and go while typing.
  const hasVendors = groupModels(models).length > 1;
  const hasSide = Boolean(providerSide) || hasVendors;

  /** The side column's entries, and the models listed next to it in sections. */
  let sideItems: SideItem[];
  let sideCurrent: string | undefined;
  let sections: Array<{ label: string | null; models: ModelOption[] }>;
  if (providerSide) {
    sideItems = providerSide.items;
    sideCurrent = providerSide.current;
    // With providers down the side, vendors become headings inside the list.
    sections =
      vendorGroups.length > 1
        ? vendorGroups.slice(1).map((group) => ({ label: group.label, models: group.models }))
        : [{ label: null, models: vendorGroups[0]?.models ?? [] }];
  } else {
    const group = vendorGroups.find((candidate) => candidate.id === vendorId) ?? vendorGroups[0];
    sideItems = vendorGroups.map((candidate) => ({
      id: candidate.id,
      label: candidate.label,
      count: candidate.models.length,
      icon: hasProviderLogo(candidate.id) ? <ProviderLogo id={candidate.id} /> : undefined,
    }));
    sideCurrent = group?.id;
    sections = [{ label: null, models: group?.models ?? [] }];
  }
  const list = sections.flatMap((section) => section.models);

  const isLocked = (model: ModelOption) =>
    props.plan !== undefined && !planIncludes(props.plan, model.plan);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) {
      buttonRef.current?.focus();
    }
  };

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    setPlacement(placeMenu(rect, hasFooter ? WITH_FOOTER : hasSide ? WIDE : NARROW));
    setQuery("");
    setVendorId(ALL_GROUP);
    setActive(
      Math.max(
        0,
        list.findIndex((model) => model.id === value),
      ),
    );
    setOpen(true);
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    // The menu is placed for the window's size when it opened.
    const onResize = () => setOpen(false);
    // The page behind scrolled (the menu's own lists may scroll freely).
    const onScroll = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const onClosed = useEffectEvent(() => providerSide?.onClosed());
  useEffect(() => {
    if (!open) {
      onClosed();
    }
  }, [open]);

  useEffect(() => {
    // Not on a touch screen: the keyboard would cover the list before anything is typed.
    if (open && !isTouchScreen()) {
      menuRef.current?.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      menuRef.current
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [open, active, sideCurrent, query]);

  const selectSide = (id: string) => {
    if (providerSide) {
      providerSide.onSelect(id);
    } else {
      setVendorId(id);
    }
    setActive(0);
  };

  const choose = (model: ModelOption | undefined) => {
    if (!model || (isLocked(model) && model.id !== value)) {
      return;
    }
    if (!props.keepOpenOnPick) {
      close(true);
    }
    if (model.id !== value) {
      props.onChange(model.id);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    // The settings under the list keep their own keys (the slider's arrows, Enter on a
    // button); only Escape closes from there.
    if (event.key !== "Escape" && footerRef.current?.contains(event.target as Node)) {
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((index) => Math.min(list.length - 1, index + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActive((index) => Math.max(0, index - 1));
        break;
      case "PageDown":
      case "PageUp": {
        // Move to the side entry after or before the one in view.
        event.preventDefault();
        const index = sideItems.findIndex((item) => item.id === sideCurrent);
        const step = event.key === "PageDown" ? 1 : -1;
        let next = sideItems[index + step];
        for (let at = index + step; next?.disabledReason; at += step) {
          next = sideItems[at + step];
        }
        if (next) {
          selectSide(next.id);
        }
        break;
      }
      case "Enter":
        event.preventDefault();
        choose(list[active]);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case "Tab":
        // With settings under the list, Tab moves into them; the menu closes when the
        // focus leaves it (`onBlur` below).
        if (!hasFooter) {
          close(false);
        }
        break;
    }
  };

  const multiplier = selected?.usageMultiplier;
  // The tier next to the model's name, as an icon and its number (the multiplier where
  // the model has no tier); Tier 1 (1x) needs no reminder. `chip` names it in full.
  const tier = selected?.usageTier;
  const [chip, chipValue] =
    tier !== undefined
      ? tier > 1
        ? [t("tier", { tier }), String(tier)]
        : [null, null]
      : multiplier !== undefined && multiplier !== 1
        ? [t("multiplier", { multiplier }), t("multiplier", { multiplier })]
        : [null, null];
  const display =
    providerSide?.display ??
    (props.loading ? t("loadingModels") : (selected?.label ?? (value || t("noModels"))));
  const showChip = chip !== null && (providerSide ? true : !props.loading);

  let rowIndex = -1;
  return (
    <div
      ref={rootRef}
      className="relative inline-flex min-w-0"
      onBlur={(event) => {
        // The focus went somewhere else in the window (not to the page: a click on the
        // menu's background leaves no element focused).
        const next = event.relatedTarget;
        if (open && next instanceof Node && !rootRef.current?.contains(next)) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label={props.label ?? t("model")}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        data-tooltip={providerSide?.title ?? t("model")}
        // With providers down the side, the menu is also how to leave a provider without models.
        disabled={!providerSide && (props.loading || models.length === 0)}
        onClick={() => (open ? close(false) : openMenu())}
        className={`flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-ui-12 hover:bg-hover hover:text-fg disabled:opacity-50 ${
          open ? "bg-hover text-fg" : "text-dim"
        }`}
      >
        {props.icon}
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={`truncate ${props.summary ? "max-w-48" : "max-w-64"}`}>{display}</span>
          {props.modelSuffix}
          {showChip ? (
            // Not on a phone, where the model's name needs the room; the menu shows the tier.
            <span
              aria-label={chip ?? undefined}
              className="flex shrink-0 items-center gap-0.5 rounded border border-line-strong px-1 text-ui-10.5 leading-[14px] font-medium tabular-nums max-sm:hidden"
              data-tooltip={
                multiplier === undefined || chip === null
                  ? (chip ?? undefined)
                  : t("multiplierHint", { chip, multiplier })
              }
            >
              <TierIcon className="h-2.5 w-2.5" />
              {chipValue}
            </span>
          ) : null}
        </span>
        {props.summary}
        <ChevronDownIcon className="h-3 w-3 opacity-70" />
      </button>

      {mounted && placement ? (
        <div
          ref={menuRef}
          onKeyDown={onKeyDown}
          inert={closing}
          style={{
            left: placement.left,
            top: placement.top,
            bottom: placement.bottom,
            width: placement.width,
            // A short list without a side column is only as tall as it needs to be.
            [hasSide ? "height" : "maxHeight"]: placement.height,
          }}
          // Fixed to the window, so it is never cut off by the edge of a small window.
          className={`${closing ? "pop-out" : "pop-in"} shadow-pop fixed z-50 flex flex-col overflow-hidden rounded-xl border border-line bg-canvas ${
            placement.bottom === undefined ? "origin-top-left" : "origin-bottom-left"
          }`}
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 text-dim">
            <SearchIcon className="h-3.5 w-3.5" />
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              placeholder={t("searchModelsPlaceholder")}
              aria-label={t("searchModels")}
              className="h-10 min-w-0 flex-1 bg-transparent text-ui-13 text-fg placeholder:text-faint"
            />
          </div>
          <div className="flex min-h-0 flex-1">
            {hasSide ? (
              <div
                role="group"
                aria-label={providerSide ? t("providers") : t("vendors")}
                className="flex w-40 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line bg-sidebar p-1.5"
              >
                {sideItems.map((item, index) => {
                  const current = item.id === sideCurrent;
                  // The entry in view stays usable, so its models can still be read.
                  const disabled = Boolean(item.disabledReason) && !current;
                  const heading =
                    item.group && item.group !== sideItems[index - 1]?.group ? item.group : null;
                  return (
                    <div key={item.id} className="shrink-0">
                      {heading ? (
                        <div className="px-2.5 pt-2 pb-1 text-ui-11 font-medium text-faint">
                          {heading}
                        </div>
                      ) : null}
                      <button
                        type="button"
                        aria-pressed={current}
                        disabled={disabled}
                        data-tooltip={disabled ? item.disabledReason : undefined}
                        // The search box keeps the focus, so typing and the arrow keys go on working.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectSide(item.id)}
                        className={`flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-ui-12.5 ${
                          current
                            ? "bg-canvas font-medium text-fg shadow-sm"
                            : disabled
                              ? "text-faint opacity-60"
                              : "text-dim hover:bg-hover hover:text-fg"
                        }`}
                      >
                        {item.icon}
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {item.count === undefined ? null : (
                          <span className="shrink-0 text-ui-11 text-faint tabular-nums">
                            {item.count}
                          </span>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : null}
            <div
              id={listId}
              role="listbox"
              aria-label={t("model")}
              className="flex min-h-0 min-w-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5"
            >
              {list.length > 0 ? null : props.loading ? (
                <p className="px-2.5 py-6 text-center text-ui-12 text-faint">
                  {t("loadingModels")}
                </p>
              ) : query.trim() || !providerSide ? (
                <p className="px-2.5 py-6 text-center text-ui-12 text-faint">
                  {t("noModelsMatch")}
                </p>
              ) : (
                <div className="flex flex-col items-center gap-2.5 px-2.5 py-6 text-center text-ui-12 text-faint">
                  <p>{t("noModelsToList")}</p>
                  <button
                    type="button"
                    onClick={() => {
                      close(true);
                      providerSide.onUseProvider();
                    }}
                    className="h-7 rounded-md border border-line-strong px-2.5 text-fg hover:bg-hover"
                  >
                    {t("useThisProvider")}
                  </button>
                </div>
              )}
              {sections.map((section) => (
                <div key={section.label ?? ""} className="flex shrink-0 flex-col gap-0.5">
                  {section.label ? (
                    <div className="px-2.5 pt-2 pb-0.5 text-ui-11 font-medium text-faint">
                      {section.label}
                    </div>
                  ) : null}
                  {section.models.map((model) => {
                    rowIndex += 1;
                    const index = rowIndex;
                    const isSelected = model.id === value;
                    const locked = isLocked(model);
                    const tier = formatUsageTier(model);
                    const facts = modelFacts(model, t);
                    return (
                      <div
                        key={model.id}
                        role="option"
                        aria-selected={isSelected}
                        aria-disabled={(locked && !isSelected) || undefined}
                        data-active={index === active}
                        onPointerMove={() => setActive(index)}
                        onClick={() => choose(model)}
                        data-tooltip={
                          [model.description, facts].filter(Boolean).join("\n") || undefined
                        }
                        className={`flex flex-col gap-1 rounded-lg px-3 py-2.5 ${
                          isSelected ? "bg-hover" : index === active ? "bg-hover/60" : ""
                        } ${locked && !isSelected ? "opacity-50" : ""}`}
                      >
                        <span className="flex items-start gap-2 text-ui-13 leading-tight">
                          {/* The name in full: the tier and plan go to the next line when
                              the menu is too narrow for both (a phone). */}
                          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
                            <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                              {model.label}
                            </span>
                            {tier ? (
                              <span className="rounded-md border border-line-strong px-1.5 py-px text-ui-10.5 font-medium whitespace-nowrap text-dim tabular-nums">
                                {tier}
                              </span>
                            ) : null}
                            {locked && model.plan && model.plan !== "free" ? (
                              <span
                                className="rounded-md bg-accent/12 px-1.5 py-px text-ui-10.5 font-medium whitespace-nowrap text-accent"
                                data-tooltip={t("needsPlan", { plan: PLAN_LABELS[model.plan] })}
                              >
                                {PLAN_LABELS[model.plan]}
                              </span>
                            ) : null}
                          </span>
                          {isSelected ? (
                            <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent" />
                          ) : null}
                        </span>
                        {model.description ? (
                          // One line; the row's tooltip has the whole text and the limits.
                          <span className="truncate text-ui-11.5 leading-snug text-dim">
                            {model.description}
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          {props.footer ? (
            <div ref={footerRef} className="shrink-0 border-t border-line bg-sidebar">
              {props.footer}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The kinds of provider in the side column's order, each with the message key of its heading. */
const KIND_GROUPS: Array<{ kind: ProviderInfo["kind"]; label: ModelsKey }> = [
  { kind: "flixa", label: "groupDeniAi" },
  { kind: "agent", label: "groupAgents" },
  { kind: "api", label: "groupApiKeys" },
];

/**
 * Statuses from the last time the menu loaded them, used until fresh ones arrive, so a
 * provider that is not set up does not show for a moment and then go.
 */
let knownStatuses: Partial<Record<ProviderId, ProviderStatus>> = {};

/**
 * The model menu of a new thread: the app's providers down the side, each with its own
 * models, so one pick sets both the provider and the model.
 */
export function ProviderModelPicker(props: {
  providers: ProviderInfo[];
  provider: ProviderId;
  /** The model in use, and the list of the provider in use it comes from. */
  model: string;
  models: ModelOption[];
  loading: boolean;
  /** The Deni AI account's plan, when known. */
  plan?: AccountPlan;
  projectId: string;
  /** Change to reload the lists, e.g. after signing in. */
  version: unknown;
  /** `model` is null when the provider was picked without one (it lists no models). */
  onPick: (provider: ProviderId, model: string | null) => void;
  /** See `ModelPicker`: the button's name, the other settings on it, and their controls. */
  label?: string;
  modelSuffix?: ReactNode;
  summary?: ReactNode;
  footer?: ReactNode;
  /** More lines for the button's tooltip, after the provider and the model. */
  details?: string[];
  keepOpenOnPick?: boolean;
}) {
  const t = useMessages(modelsMessages);
  // The provider whose models the open menu lists; the one in use until another is clicked.
  const [picked, setBrowsed] = useState<ProviderId | null>(null);
  const browsed = picked ?? props.provider;
  const listed = useModels(browsed, props.version, props.projectId);
  const [statuses, setStatuses] = useState(knownStatuses);
  // One string, so the statuses reload when the set of providers changes, not on every render.
  const providerIds = props.providers.map((provider) => provider.id).join("\n");
  useEffect(() => {
    let cancelled = false;
    for (const id of providerIds ? (providerIds.split("\n") as ProviderId[]) : []) {
      api.providerStatus(id).then(
        (status) => {
          knownStatuses = { ...knownStatuses, [id]: status };
          if (!cancelled) setStatuses((previous) => ({ ...previous, [id]: status }));
        },
        () => undefined,
      );
    }
    return () => {
      cancelled = true;
    };
  }, [providerIds, props.version]);
  const items = KIND_GROUPS.flatMap((group) =>
    props.providers
      .filter((provider) => provider.kind === group.kind)
      // Only providers that are set up, and the one in use. Until its status is known, a
      // provider is taken to be ready.
      .filter((provider) => {
        const state = statuses[provider.id]?.state;
        return provider.id === props.provider || state === undefined || state === "ready";
      })
      .map((provider) => {
        const status = statuses[provider.id];
        return {
          id: provider.id,
          label: provider.label,
          group: t(group.label),
          icon: <ProviderLogo id={provider.id} />,
          disabledReason:
            status && status.state !== "ready"
              ? (status.detail ?? t("providerNotSetUp", { provider: provider.label }))
              : undefined,
        };
      }),
  );
  const providerLabel =
    props.providers.find((provider) => provider.id === props.provider)?.label ?? props.provider;
  const selected = props.models.find((model) => model.id === props.model);
  const modelLabel = props.loading
    ? t("loadingModels")
    : (selected?.label ?? (props.model || t("noModels")));

  return (
    <ModelPicker
      models={listed.models}
      loading={listed.loading}
      value={browsed === props.provider ? props.model : ""}
      onChange={(model) => props.onPick(browsed, model)}
      plan={browsed === "flixa" ? props.plan : undefined}
      icon={<ProviderLogo id={props.provider} />}
      label={props.label}
      modelSuffix={props.modelSuffix}
      summary={props.summary}
      footer={props.footer}
      keepOpenOnPick={props.keepOpenOnPick}
      providerSide={{
        items,
        current: browsed,
        onSelect: (id) => setBrowsed(id as ProviderId),
        display: modelLabel,
        title: [`${providerLabel} · ${modelLabel}`, ...(props.details ?? [])].join("\n"),
        selected: props.loading ? undefined : selected,
        onUseProvider: () => props.onPick(browsed, null),
        onClosed: () => setBrowsed(null),
      }}
    />
  );
}
