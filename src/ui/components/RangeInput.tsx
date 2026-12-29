import type { CSSProperties, InputHTMLAttributes } from "react";
import "./range-input.css";

interface RangeInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "min" | "max" | "value" | "defaultValue"> {
  min: number;
  max: number;
  value: number;
}

export function RangeInput({ min, max, value, style, ...props }: RangeInputProps) {
  const progress = ((value - min) / (max - min)) * 100;
  return (
    <input
      {...props}
      type="range"
      data-slot="range-input"
      min={min}
      max={max}
      value={value}
      style={{ ...style, "--range-progress": `${progress}%` } as CSSProperties}
    />
  );
}
