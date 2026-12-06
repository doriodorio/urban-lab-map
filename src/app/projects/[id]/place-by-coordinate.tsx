"use client";

import { useState } from "react";
import { formatCoordinate, parseCoordinate } from "@/lib/coordinate";

/**
 * Placing an item whose location is known but was never measured.
 *
 * The case this is for: a photograph named after the junction it was taken
 * at, from a camera with no GPS receiver. The place is not in doubt and never
 * was - it is written in the filename - but nothing in the archive could
 * accept it, because every other way in starts from an instrument. So the
 * material sat in the margin.
 *
 * Two things this is careful about.
 *
 * The reading is shown back before anything is written. A latitude and
 * longitude the wrong way round is the one mistake the parser cannot catch
 * when both numbers are small enough to be either, which near Jerusalem -
 * 31 and 35 - they are. Printing what was understood, and letting the person
 * compare it to what they pasted, is the only guard that works.
 *
 * Offered twice: to place an item that has no coordinate, and to correct one
 * it already has. The second is the same act as the first - a person stating
 * a position - and a correction that had to be made by dragging the pin would
 * answer a mistyped statement with a guess. Only for a position a person
 * stated: see `isPersonsClaim`.
 *
 * And it will not offer to call this a measurement. A typed coordinate is
 * 'surveyed' at best: someone states the place. Writing it into a
 * photograph's EXIF and re-importing would come back as 'photo' - the
 * camera's own GPS - which is how a written claim becomes a false instrument
 * reading. The claim and the coordinate have to arrive together, which is why
 * they are one form.
 */
export function PlaceByCoordinate({
  onPlace,
  label = "Place it by coordinate",
  action = "Place it",
  current,
  initialClaim = "surveyed",
}: {
  /** Resolves to what went wrong, or null once the item has a location. */
  onPlace: (
    point: [number, number],
    claim: "surveyed" | "about"
  ) => Promise<string | null>;
  /** The closed button's text. */
  label?: string;
  /** The committing button's text. */
  action?: string;
  /**
   * The coordinate the item already has, when there is one.
   *
   * Filled into the box rather than shown beside it, because the correction
   * this is for is usually one character of it - and retyping all twelve
   * digits to fix one is how the second mistake gets made. Callers remount on
   * change (a `key` holding the coordinate), so the box never sits on a
   * position that has since moved.
   */
  current?: [number, number];
  initialClaim?: "surveyed" | "about";
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(current ? formatCoordinate(current) : "");
  const [claim, setClaim] = useState<"surveyed" | "about">(initialClaim);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="press my-1 self-start rounded-lg border border-rule px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink"
      >
        {label}
      </button>
    );
  }

  // Only read once there is something to read, so the box does not open
  // already complaining.
  const reading = text.trim() ? parseCoordinate(text) : null;

  return (
    <div className="my-1 flex flex-col gap-2 rounded-lg border border-rule bg-card p-2.5">
      <label className="flex flex-col gap-1 text-xs text-ink-secondary">
        Latitude, longitude
        <input
          type="text"
          autoFocus
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setProblem(null);
          }}
          placeholder="31.771629, 35.182036"
          className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
        />
      </label>

      {reading &&
        (reading.ok ? (
          <p className="text-xs text-ink-muted">
            Reads as{" "}
            <span className="text-ink">{formatCoordinate(reading.point)}</span>{" "}
            — {reading.point[1] >= 0 ? "north" : "south"},{" "}
            {reading.point[0] >= 0 ? "east" : "west"}. Check it is that way
            round before placing.
          </p>
        ) : (
          <p className="text-xs text-ink-muted">{reading.why}</p>
        ))}

      <fieldset className="flex flex-col gap-1.5">
        <legend className="label">This pin</legend>
        {(
          [
            ["surveyed", "Found here", "Someone states the material is from this spot."],
            [
              "about",
              "About here",
              "Refers to this place. Made somewhere else.",
            ],
          ] as const
        ).map(([value, label, hint]) => (
          <label
            key={value}
            className="flex cursor-pointer items-start gap-2 text-[13px]"
          >
            <input
              type="radio"
              name="coordinate_claim"
              checked={claim === value}
              onChange={() => setClaim(value)}
              className="mt-[3px]"
            />
            <span className="flex flex-col">
              <span className="text-ink">{label}</span>
              <span className="text-[11px] text-ink-muted">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <p className="text-[11px] text-ink-muted">
        Not a measurement — nothing here was measured by an instrument. A
        coordinate typed in records that someone knows the place, which is a
        claim, and the map draws it as one.
      </p>

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={busy || !reading?.ok}
          onClick={async () => {
            if (!reading?.ok) return;
            setBusy(true);
            setProblem(null);
            const failed = await onPlace(reading.point, claim);
            setBusy(false);
            if (failed) {
              setProblem(failed);
              return;
            }
            setOpen(false);
            setText(current ? formatCoordinate(current) : "");
          }}
          className="press rounded-md bg-ink px-4 py-1.5 text-[13px] font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? "Placing…" : action}
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setText(current ? formatCoordinate(current) : "");
            setProblem(null);
          }}
          className="rounded px-3 py-1.5 text-sm text-ink-secondary"
        >
          Cancel
        </button>
      </div>

      {problem && <p className="text-xs text-red-600">{problem}</p>}
    </div>
  );
}
