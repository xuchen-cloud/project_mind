import { ToggleGroup, ToggleGroupItem } from "../shadcn/toggle-group";
import type { ReactNode } from "react";
import "./single-choice.css";

interface SingleChoiceProps<T extends string> {
  ariaLabel: string;
  value: T;
  options: readonly { value: T; label: ReactNode; disabled?: boolean }[];
  onValueChange: (value: T) => void;
  appearance?: "segmented" | "underline";
}

export function SingleChoice<T extends string>({
  ariaLabel, value, options, onValueChange, appearance = "segmented",
}: SingleChoiceProps<T>) {
  return (
    <ToggleGroup
      type="single"
      role="radiogroup"
      aria-label={ariaLabel}
      orientation="horizontal"
      value={value}
      className="single-choice"
      data-appearance={appearance}
      onValueChange={next => {
        const option = options.find(item => item.value === next);
        if (option) onValueChange(option.value);
      }}
    >
      {options.map(item => (
        <ToggleGroupItem key={item.value} value={item.value} disabled={item.disabled}>
          {item.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
