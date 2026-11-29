"use client";

import { useRef } from "react";
import type { Box } from "@/lib/board-layout";

export type Frame = Box & { id: string; name: string };

export const frameLabel = (frame: Frame) => frame.name || "Untitled frame";

/**
 * One frame, drawn under the lines and the cards.
 *
 * Its inside takes no pointer at all. A frame covers most of what is on screen
 * once there are a few of them, and if its area caught the pointer the board
 * could only be panned from the gaps between them. It is held by its name and
 * sized by its corner.
 */
export function FrameShape({
  frame,
  scale,
  selected,
  renaming,
  connecting,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onStartRename,
  onRename,
  onRemove,
}: {
  frame: Frame;
  scale: number;
  selected: boolean;
  renaming: boolean;
  /** A line is being drawn, so the frame stays out of the way. */
  connecting: boolean;
  onPointerDown: (e: React.PointerEvent, mode: "move" | "resize") => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: (e: React.PointerEvent) => void;
  onStartRename: () => void;
  /** Null when the edit was abandoned. */
  onRename: (name: string | null) => void;
  onRemove: () => void;
}) {
  const abandoned = useRef(false);

  // The name keeps its size on screen however far out the board is zoomed:
  // from there the names are the only way to tell one frame from another.
  const unzoom = 1 / scale;

  return (
    <div
      className="pointer-events-none absolute"
      style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}
    >
      <div
        className="absolute inset-0 rounded-lg bg-ink/[0.025]"
        style={{
          border: `${(selected ? 2 : 1) * unzoom}px solid color-mix(in srgb, var(--ink) ${
            selected ? 70 : 28
          }%, transparent)`,
        }}
      />

      {/* Above the top edge, outside the frame, so it covers no card. No
          wider than the frame on screen, so neighbours' names do not run into
          each other - except while it is being worked on. */}
      <div
        // Over the cards while it is being worked on: a card sitting just
        // above a frame would otherwise bury the name and its buttons.
        className={`absolute left-0 flex origin-bottom-left items-center gap-1 ${
          selected || renaming ? "z-10" : ""
        }`}
        style={{
          bottom: "100%",
          transform: `scale(${unzoom})`,
          paddingBottom: 4,
          maxWidth: selected || renaming ? undefined : Math.max(48, frame.w * scale),
        }}
      >
        {renaming ? (
          <input
            autoFocus
            dir="auto"
            defaultValue={frame.name}
            maxLength={200}
            aria-label="Frame name"
            placeholder="Name this frame"
            onPointerDown={(e) => e.stopPropagation()}
            onFocus={(e) => {
              abandoned.current = false;
              e.currentTarget.select();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") abandoned.current = true;
              if (e.key === "Escape" || e.key === "Enter") {
                e.currentTarget.blur();
              }
            }}
            // Every way out ends here, so a name is saved once.
            onBlur={(e) =>
              onRename(abandoned.current ? null : e.currentTarget.value)
            }
            className="pointer-events-auto w-64 rounded-md border border-ink bg-card px-2 py-1 text-[13px] outline-none"
          />
        ) : (
          <div
            data-frame-handle=""
            onPointerDown={(e) => onPointerDown(e, "move")}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onDoubleClick={onStartRename}
            title="Drag to move the frame and what is in it. Double-click to rename."
            className={`min-w-0 cursor-move select-none truncate rounded-md border bg-card px-2 py-1 text-[13px] font-medium ${
              selected ? "border-ink" : "border-rule"
            } ${connecting ? "pointer-events-none" : "pointer-events-auto"}`}
          >
            <span dir="auto">{frameLabel(frame)}</span>
          </div>
        )}

        {selected && !renaming && (
          <>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onStartRename}
              className="press pointer-events-auto shrink-0 rounded-md border border-rule bg-card px-2 py-1 text-[12px] text-ink-secondary hover:text-ink"
            >
              Rename
            </button>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onRemove}
              title="Removes the frame only. The cards in it stay on the board."
              className="press pointer-events-auto shrink-0 rounded-md border border-rule bg-card px-2 py-1 text-[12px] text-ink-secondary hover:text-ink"
            >
              Remove frame
            </button>
          </>
        )}
      </div>

      <div
        onPointerDown={(e) => onPointerDown(e, "resize")}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        aria-label="Resize frame"
        className={`absolute bottom-0 right-0 cursor-nwse-resize rounded-br-lg ${
          connecting ? "pointer-events-none" : "pointer-events-auto"
        }`}
        style={{
          width: 18 * unzoom,
          height: 18 * unzoom,
          background:
            "linear-gradient(135deg, transparent 50%, color-mix(in srgb, var(--ink) 30%, transparent) 50%)",
        }}
      />
    </div>
  );
}
