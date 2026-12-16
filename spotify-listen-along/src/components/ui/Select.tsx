import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

/**
 * A listbox dropdown that drips open, with a liquid highlight that slides between options.
 * Keyboard: Enter/Space/↓/↑ open; ↑↓ Home End move; Enter/Space pick; Esc/Tab close; typing jumps to a match.
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  placeholder = "Choose…",
  size = "md",
  className = "",
}: {
  value: T | null;
  options: readonly SelectOption<T>[];
  onChange: (v: T) => void;
  label: string;
  placeholder?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const optionRefs = useRef<(HTMLLIElement | null)[]>([]);
  const typed = useRef({ text: "", at: 0 });
  const [hl, setHl] = useState<{ top: number; height: number } | null>(null);

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null;

  const openList = (at = selectedIndex >= 0 ? selectedIndex : 0) => {
    setActive(at);
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    setHl(null);
    if (refocus) buttonRef.current?.focus();
  };
  const pick = (i: number) => {
    const o = options[i];
    if (o) onChange(o.value);
    close();
  };

  // Outside click closes.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // Focus the list on open; slide the highlight to the active option and keep it in view.
  useEffect(() => {
    if (open) listRef.current?.focus();
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const el = optionRefs.current[active];
    if (!el) return;
    setHl({ top: el.offsetTop, height: el.offsetHeight });
    el.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const typeAhead = (key: string) => {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at > 600 ? "" : typed.current.text) + key.toLowerCase(), at: now };
    const start = open ? active : Math.max(0, selectedIndex);
    for (let k = 1; k <= options.length; k++) {
      const i = (start + (typed.current.text.length > 1 ? 0 : 1) + k - 1) % options.length;
      if (options[i]!.label.toLowerCase().startsWith(typed.current.text)) return i;
    }
    return -1;
  };

  const onButtonKey = (e: KeyboardEvent) => {
    if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      openList();
    } else if (e.key.length === 1 && /\S/.test(e.key)) {
      const i = typeAhead(e.key);
      if (i >= 0) onChange(options[i]!.value);
    }
  };

  const onListKey = (e: KeyboardEvent) => {
    const last = options.length - 1;
    if (e.key === "ArrowDown") setActive((a) => Math.min(last, a + 1));
    else if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(last);
    else if (e.key === "Enter" || e.key === " ") pick(active);
    else if (e.key === "Escape") close();
    else if (e.key === "Tab") return close(false);
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      const i = typeAhead(e.key);
      if (i >= 0) setActive(i);
    } else return;
    e.preventDefault();
  };

  return (
    <div ref={rootRef} className={`select select-${size} ${open ? "is-open" : ""} ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        className="select-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-label={selected ? `${label}: ${selected.label}` : label}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onButtonKey}
      >
        <span className={`select-value ${selected ? "" : "is-placeholder"}`}>{selected?.label ?? placeholder}</span>
        <svg className="select-chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 6.5 8 10.5 12 6.5" />
        </svg>
      </button>
      {open && (
        <ul
          ref={listRef}
          id={`${id}-list`}
          className="select-list"
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={`${id}-opt-${active}`}
          onKeyDown={onListKey}
        >
          {hl && <li className="select-hl" aria-hidden role="presentation" style={{ top: hl.top, height: hl.height }} />}
          {options.map((o, i) => (
            <li
              key={o.value}
              id={`${id}-opt-${i}`}
              ref={(el) => {
                optionRefs.current[i] = el;
              }}
              role="option"
              aria-selected={i === selectedIndex}
              className={`select-option ${i === active ? "is-active" : ""}`}
              onPointerMove={() => setActive(i)}
              onClick={() => pick(i)}
            >
              <span className="select-option-label">{o.label}</span>
              {o.hint && <span className="select-option-hint">{o.hint}</span>}
              {i === selectedIndex && (
                <svg className="select-check" viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                </svg>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
