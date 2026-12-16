/** An on/off switch: the knob stretches while pressed, and the track floods with colour from the knob. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`switch ${checked ? "is-on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-flood" aria-hidden />
      <span className="switch-knob" aria-hidden />
    </button>
  );
}
