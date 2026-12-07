import { useState } from "react";
import {
  assignBinding,
  bindingProblemKind,
  formatBinding,
  KEY_ACTIONS,
  pressBinding,
  resolveKeybindings,
  type BindingProblem,
  type KeyActionId,
  type KeybindingOverrides,
} from "../../shared/keybindings";
import { useMessages } from "../lib/i18n";
import { IS_MAC } from "../lib/platform";
import { bindingProblemMessages, keyActionMessages, keyboardMessages } from "../messages/keyboard";
import { XIcon } from "./Icons";

interface KeybindingsPanelProps {
  overrides: KeybindingOverrides;
  onChange: (overrides: KeybindingOverrides) => void;
}

/**
 * The app's shortcuts, one row each. Click a shortcut and press the new keys; a combination
 * another action had moves over, and that action is left without one.
 */
export function KeybindingsPanel({ overrides, onChange }: KeybindingsPanelProps) {
  const t = useMessages(keyboardMessages);
  const actionName = useMessages(keyActionMessages);
  const problemText = useMessages(bindingProblemMessages);
  const bindings = resolveKeybindings(overrides);
  /** The action whose keys are being recorded, and why the last press was refused. */
  const [recording, setRecording] = useState<KeyActionId | null>(null);
  const [problem, setProblem] = useState<BindingProblem | null>(null);
  /** What the last change took from another action, so it does not go unnoticed. */
  const [moved, setMoved] = useState<{ binding: string; from: KeyActionId } | null>(null);

  const stop = () => {
    setRecording(null);
    setProblem(null);
  };

  const assign = (action: KeyActionId, binding: string | null) => {
    const previousOwner =
      binding === null
        ? undefined
        : KEY_ACTIONS.find((other) => other.id !== action && bindings[other.id] === binding);
    setMoved(previousOwner && binding ? { binding, from: previousOwner.id } : null);
    onChange(assignBinding(overrides, action, binding));
    stop();
  };

  const changed = Object.keys(overrides).length > 0;

  return (
    <section className="rounded-xl border border-line bg-raised p-5 text-ui-13">
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <h2 className="text-ui-14 font-semibold">{t("title")}</h2>
        <button
          type="button"
          disabled={!changed}
          onClick={() => {
            setMoved(null);
            stop();
            onChange({});
          }}
          className="h-7 rounded-md border border-line-strong px-2.5 text-ui-12 hover:bg-hover disabled:opacity-50"
        >
          {t("resetAll")}
        </button>
      </div>
      <p className="mb-3 leading-relaxed text-dim">{t(IS_MAC ? "introMac" : "intro")}</p>
      <ul className="flex flex-col divide-y divide-line">
        {KEY_ACTIONS.map((action) => {
          const binding = bindings[action.id];
          const isRecording = recording === action.id;
          const isDefault = binding === action.default;
          const name = actionName(action.id);
          return (
            <li key={action.id} className="flex min-h-11 items-center gap-3 py-1.5">
              <span className="min-w-0 flex-1">
                <span className="block">{name}</span>
                {isRecording && problem ? (
                  <span
                    role="alert"
                    className="mt-0.5 block text-ui-12 text-red-600 dark:text-red-400"
                  >
                    {problemText(problem)}
                  </span>
                ) : null}
              </span>
              {isDefault ? null : (
                <button
                  type="button"
                  onClick={() => assign(action.id, action.default)}
                  data-tooltip={t("backTo", { keys: formatBinding(action.default, IS_MAC) })}
                  className="h-7 shrink-0 rounded-md px-2 text-ui-12 text-dim hover:bg-hover hover:text-fg"
                >
                  {t("reset")}
                </button>
              )}
              <button
                type="button"
                aria-label={
                  isRecording
                    ? t("pressNewShortcut", { action: name })
                    : binding
                      ? t("changeShortcut", { action: name, keys: formatBinding(binding, IS_MAC) })
                      : t("changeNoShortcut", { action: name })
                }
                onClick={() => {
                  setMoved(null);
                  setProblem(null);
                  setRecording(isRecording ? null : action.id);
                }}
                onBlur={() => {
                  if (isRecording) stop();
                }}
                onKeyDown={(event) => {
                  if (!isRecording) {
                    return;
                  }
                  // While recording, every key is for this row: not the app's shortcuts,
                  // and not the button's own Enter and Space.
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === "Escape") {
                    stop();
                    return;
                  }
                  const pressed = pressBinding(event, IS_MAC);
                  if (!pressed) {
                    return;
                  }
                  const reason = bindingProblemKind(pressed);
                  if (reason) {
                    setProblem(reason);
                  } else {
                    assign(action.id, pressed);
                  }
                }}
                className={`h-7 min-w-24 shrink-0 rounded-md border px-2.5 text-center text-ui-12 ${
                  isRecording
                    ? "border-accent bg-canvas text-fg"
                    : "border-line-strong hover:bg-hover"
                } ${binding || isRecording ? "" : "text-faint"}`}
              >
                {isRecording
                  ? t("pressKeys")
                  : binding
                    ? formatBinding(binding, IS_MAC)
                    : t("notSet")}
              </button>
              <button
                type="button"
                aria-label={t("removeShortcutOf", { action: name })}
                data-tooltip={t("removeShortcut")}
                disabled={binding === null}
                onClick={() => {
                  setMoved(null);
                  assign(action.id, null);
                }}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg disabled:opacity-30"
              >
                <XIcon className="h-3.5 w-3.5" />
              </button>
            </li>
          );
        })}
      </ul>
      {moved ? (
        <p role="status" className="mt-3 text-ui-12 text-dim">
          {t("moved", {
            keys: formatBinding(moved.binding, IS_MAC),
            action: actionName(moved.from),
          })}
        </p>
      ) : null}
    </section>
  );
}
