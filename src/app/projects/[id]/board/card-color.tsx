"use client";

/**
 * The colours a card can be given, spread far enough apart that two of them
 * are still told apart once they are only a tint behind the text.
 */
export const CARD_COLORS = [
  { value: "#f2c230", label: "Yellow" },
  { value: "#f28c28", label: "Orange" },
  { value: "#e5484d", label: "Red" },
  { value: "#e868b0", label: "Pink" },
  { value: "#8e5bd9", label: "Purple" },
  { value: "#3b82e6", label: "Blue" },
  { value: "#17a8a0", label: "Teal" },
  { value: "#55ab3a", label: "Green" },
  { value: "#7d858e", label: "Grey" },
];

/**
 * A card's header strip in a colour. Mixed with the paper so that the label on
 * it stays readable, including on a layer colour somebody picked very dark.
 * The rest of the card stays white, under the text and the photographs.
 */
export function headerTint(color: string) {
  return `color-mix(in srgb, ${color} 38%, var(--card))`;
}

export function ColorRow({
  value,
  layer,
  onPick,
}: {
  /** The card's own colour; null while it follows its layer. */
  value: string | null;
  layer: { name: string; color: string | null } | null | undefined;
  onPick: (color: string | null) => void;
}) {
  const fallback = layer
    ? `Use the layer's colour (${layer.name})`
    : "No colour";
  const ring = (on: boolean) =>
    on ? "ring-2 ring-ink ring-offset-1 ring-offset-card" : "";

  return (
    // Right padding keeps the last swatch clear of the resize corner.
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className="flex cursor-default flex-wrap items-center gap-1.5 border-t border-rule bg-card py-2 pl-2.5 pr-5"
    >
      <button
        type="button"
        onClick={() => onPick(null)}
        title={fallback}
        aria-label={fallback}
        aria-pressed={value === null}
        className={`press grid size-5 shrink-0 place-items-center rounded-full border border-rule text-[10px] leading-none text-ink-muted ${ring(
          value === null
        )}`}
        style={layer?.color ? { background: layer.color } : undefined}
      >
        {layer?.color ? "" : "∅"}
      </button>
      <span aria-hidden className="h-4 w-px bg-rule" />
      {CARD_COLORS.map((c) => (
        <button
          key={c.value}
          type="button"
          onClick={() => onPick(c.value)}
          title={c.label}
          aria-label={c.label}
          aria-pressed={value === c.value}
          className={`press size-5 shrink-0 rounded-full ${ring(value === c.value)}`}
          style={{ background: c.value }}
        />
      ))}
    </div>
  );
}
