import { useState } from "react";
import {
  assignBinding,
  bindingProblem,
  formatBinding,
  KEY_ACTIONS,
  pressBinding,
  resolveKeybindings,
  type KeyActionId,
  type KeybindingOverrides,
} from "../../shared/keybindings";
import { IS_MAC } from "../lib/platform";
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
  const bindings = resolveKeybindings(overrides);
  /** The action whose keys are being recorded, and why the last press was refused. */
  const [recording, setRecording] = useState<KeyActionId | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** What the last change took from another action, so it does not go unnoticed. */
  const [moved, setMoved] = useState<string | null>(null);

  const stop = () => {
    setRecording(null);
    setProblem(null);
  };

  const assign = (action: KeyActionId, binding: string | null) => {
    const previousOwner =
      binding === null
        ? undefined
        : KEY_ACTIONS.find((other) => other.id !== action && bindings[other.id] === binding);
    setMoved(
      previousOwner && binding
        ? `${formatBinding(binding, IS_MAC)} was the shortcut of “${previousOwner.label}”, which now has none.`
        : null,
    );
    onChange(assignBinding(overrides, action, binding));
    stop();
  };

  const changed = Object.keys(overrides).length > 0;

  return (
    <section className="rounded-xl border border-line bg-raised p-5 text-[13px]">
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <h2 className="text-[14px] font-semibold">Keyboard shortcuts</h2>
        <button
          type="button"
          disabled={!changed}
          onClick={() => {
            setMoved(null);
            stop();
            onChange({});
          }}
          className="h-7 rounded-md border border-line-strong px-2.5 text-[12px] hover:bg-hover disabled:opacity-50"
        >
          Reset all
        </button>
      </div>
      <p className="mb-3 leading-relaxed text-dim">
        Click a shortcut, then press the keys you want. A shortcut needs{" "}
        {IS_MAC ? "⌘, ⌃, or ⌥" : "Ctrl or Alt"} (or is a function key). Esc cancels.
      </p>
      <ul className="flex flex-col divide-y divide-line">
        {KEY_ACTIONS.map((action) => {
          const binding = bindings[action.id];
          const isRecording = recording === action.id;
          const isDefault = binding === action.default;
          return (
            <li key={action.id} className="flex min-h-11 items-center gap-3 py-1.5">
              <span className="min-w-0 flex-1">
                <span className="block">{action.label}</span>
                {isRecording && problem ? (
                  <span
                    role="alert"
                    className="mt-0.5 block text-[12px] text-red-600 dark:text-red-400"
                  >
                    {problem}
                  </span>
                ) : null}
              </span>
              {isDefault ? null : (
                <button
                  type="button"
                  onClick={() => assign(action.id, action.default)}
                  data-tooltip={`Back to ${formatBinding(action.default, IS_MAC)}`}
                  className="h-7 shrink-0 rounded-md px-2 text-[12px] text-dim hover:bg-hover hover:text-fg"
                >
                  Reset
                </button>
              )}
              <button
                type="button"
                aria-label={
                  isRecording
                    ? `Press the new shortcut for ${action.label}`
                    : `${action.label}: ${binding ? formatBinding(binding, IS_MAC) : "no shortcut"}. Change`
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
                  const reason = bindingProblem(pressed);
                  if (reason) {
                    setProblem(reason);
                  } else {
                    assign(action.id, pressed);
                  }
                }}
                className={`h-7 min-w-24 shrink-0 rounded-md border px-2.5 text-center text-[12px] ${
                  isRecording
                    ? "border-accent bg-canvas text-fg"
                    : "border-line-strong hover:bg-hover"
                } ${binding || isRecording ? "" : "text-faint"}`}
              >
                {isRecording ? "Press keys…" : binding ? formatBinding(binding, IS_MAC) : "Not set"}
              </button>
              <button
                type="button"
                aria-label={`Remove the shortcut of ${action.label}`}
                data-tooltip="Remove shortcut"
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
        <p role="status" className="mt-3 text-[12px] text-dim">
          {moved}
        </p>
      ) : null}
    </section>
  );
}
