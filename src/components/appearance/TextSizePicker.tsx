import { useSyncExternalStore } from "react";
import { TEXT_SIZES, textSizeLabel, type TextSizeController } from "../../lib/textSize";

export interface TextSizePickerProps {
  controller: Pick<TextSizeController, "subscribe" | "getState" | "choose">;
}

/**
 * The Text size choice, under Appearance: everything in the window drawn
 * bigger, for a window on a stream. Ctrl and +, - or 0 do the same.
 */
export function TextSizePicker({ controller }: TextSizePickerProps) {
  const size = useSyncExternalStore(controller.subscribe, controller.getState);
  return (
    <label
      className="appearance-choice"
      title="Draw everything bigger, for a window on a stream. Ctrl and +, - or 0 do the same."
    >
      Text size
      <select value={String(size)} onChange={(event) => controller.choose(Number(event.target.value))}>
        {TEXT_SIZES.map((value) => (
          <option key={value} value={String(value)}>
            {textSizeLabel(value)}
          </option>
        ))}
      </select>
    </label>
  );
}
