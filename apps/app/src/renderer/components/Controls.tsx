import type { ApprovalLevel } from "../../shared/types";
import { APPROVAL_LEVELS } from "../../shared/types";
import { useMessages } from "../lib/i18n";
import { modelsMessages } from "../messages/models";
import { ShieldIcon } from "./Icons";
import { Picker, type PickerOption } from "./Picker";

type ModelsKey = keyof typeof modelsMessages.en;

/** Message keys of each approval mode's name and what it does. */
export const APPROVAL_OPTIONS: Record<ApprovalLevel, { label: ModelsKey; description: ModelsKey }> =
  {
    manual: { label: "approvalManual", description: "approvalManualDescription" },
    safe: { label: "approvalSafe", description: "approvalSafeDescription" },
    auto: { label: "approvalAuto", description: "approvalAutoDescription" },
    full: { label: "approvalFull", description: "approvalFullDescription" },
  };

export { useModels } from "../lib/use-models";

/** The model menu, with vendors down the side. */
export { ModelPicker as ModelSelect, ProviderModelPicker } from "./ModelPicker";

export function ApprovalSelect(props: {
  value: ApprovalLevel;
  onChange: (value: ApprovalLevel) => void;
}) {
  const t = useMessages(modelsMessages);
  const options: PickerOption<ApprovalLevel>[] = APPROVAL_LEVELS.map((level) => ({
    value: level,
    label: t(APPROVAL_OPTIONS[level].label),
    description: t(APPROVAL_OPTIONS[level].description),
  }));
  return (
    <Picker
      label={t("approvalMode")}
      value={props.value}
      options={options}
      onChange={props.onChange}
      icon={<ShieldIcon className="h-3.5 w-3.5" />}
    />
  );
}
