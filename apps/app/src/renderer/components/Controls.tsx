import type { ApprovalLevel } from "../../shared/types";
import { APPROVAL_LEVELS } from "../../shared/types";
import { ShieldIcon } from "./Icons";
import { Picker, type PickerOption } from "./Picker";

const APPROVAL_OPTIONS: Record<ApprovalLevel, { label: string; description: string }> = {
  manual: { label: "Ask every time", description: "Every tool call waits for you." },
  safe: {
    label: "Ask for commands",
    description: "Reads and edits run; commands and network calls ask.",
  },
  auto: {
    label: "Auto (AI review)",
    description: "Everything runs; commands get a safety review first.",
  },
  full: { label: "Full access", description: "Everything runs without asking." },
};

export { useModels } from "../lib/use-models";

/** The model menu, with vendors down the side. */
export { ModelPicker as ModelSelect, ProviderModelPicker } from "./ModelPicker";

export function ApprovalSelect(props: {
  value: ApprovalLevel;
  onChange: (value: ApprovalLevel) => void;
}) {
  const options: PickerOption<ApprovalLevel>[] = APPROVAL_LEVELS.map((level) => ({
    value: level,
    ...APPROVAL_OPTIONS[level],
  }));
  return (
    <Picker
      label="Approval mode"
      value={props.value}
      options={options}
      onChange={props.onChange}
      icon={<ShieldIcon className="h-3.5 w-3.5" />}
    />
  );
}
