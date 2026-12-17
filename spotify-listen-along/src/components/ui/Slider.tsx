import { useId, type CSSProperties } from "react";

/**
 * A labelled range slider. A native <input type="range"> underneath (keyboard, screen readers and touch for free),
 * drawn as a liquid fill with a rounded nose, and a droplet thumb that stretches while it's dragged.
 */
export function Slider({
  label,
  value,
  onChange,
  min = 0,
  max = 1,
  step = 0.01,
  format,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** How to show the value; defaults to a 0–100 percentage of the range. */
  format?: (v: number) => string;
}) {
  const id = useId();
  const p = max > min ? (value - min) / (max - min) : 0;
  const shown = format ? format(value) : `${Math.round(p * 100)}`;
  return (
    <div className="slider" style={{ "--p": p } as CSSProperties}>
      <div className="slider-head">
        <label htmlFor={id}>{label}</label>
        <output htmlFor={id} className="slider-value">
          {shown}
        </output>
      </div>
      <div className="slider-track">
        <span className="slider-fill" aria-hidden />
        <input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={shown} onChange={(e) => onChange(Number(e.target.value))} />
      </div>
    </div>
  );
}
