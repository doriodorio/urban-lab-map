"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  holdsCard,
  holdsFrame,
  BOARD_LIMIT,
  FRAME_MIN_HEIGHT,
  FRAME_MIN_WIDTH,
  type Box,
} from "@/lib/board-layout";
import type { CanvasSpot } from "./board-actions";
import type { Frame } from "./frame-layer";

type Result = { error?: string; success?: boolean };

export type FrameActions = {
  create: (projectId: string, box: Box) => Promise<Result & { id?: string }>;
  update: (
    projectId: string,
    frameId: string,
    change: { name: string } | { w: number; h: number }
  ) => Promise<Result>;
  move: (
    projectId: string,
    frameId: string,
    move: {
      dx: number;
      dy: number;
      itemIds: string[];
      innerFrameIds: string[];
    }
  ) => Promise<Result>;
  remove: (projectId: string, frameId: string) => Promise<Result>;
};

type Drag = {
  mode: "move" | "resize";
  pointerX: number;
  pointerY: number;
  frame: Frame;
  /** What was in the frame when it was picked up, and where it was. */
  cards: { id: string; spot: CanvasSpot }[];
  inner: Frame[];
  dx: number;
  dy: number;
};

/**
 * The frames on a board: the server's answer with this session's unsaved
 * gestures laid over it, the same arrangement the cards use.
 */
export function useFrames({
  projectId,
  frames: stored,
  actions,
  scale,
  cardBoxes,
  moveCards,
  forgetCards,
  onError,
}: {
  projectId: string;
  frames: Frame[];
  actions: FrameActions;
  scale: number;
  /** Every card on the board, with the room it takes up. */
  cardBoxes: () => { id: string; spot: CanvasSpot; box: Box }[];
  moveCards: (spots: Record<string, CanvasSpot>) => void;
  /** Go back to what is stored for these, after a save that failed. */
  forgetCards: (ids: string[]) => void;
  onError: (message: string) => void;
}) {
  const router = useRouter();

  // Null means removed.
  const [overrides, setOverrides] = useState<Record<string, Frame | null>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const frames = useMemo(() => {
    const byId = new Map(stored.map((f) => [f.id, f]));
    for (const [id, frame] of Object.entries(overrides)) {
      if (frame === null) byId.delete(id);
      else byId.set(id, frame);
    }
    // Largest first, so a frame inside another is drawn on top of it and its
    // corner can still be reached.
    return [...byId.values()].sort((a, b) => b.w * b.h - a.w * a.h);
  }, [stored, overrides]);

  const forget = useCallback((ids: string[]) => {
    setOverrides((current) => {
      const next = { ...current };
      for (const id of ids) delete next[id];
      return next;
    });
  }, []);

  const drag = useRef<Drag | null>(null);

  const onPointerDown = (
    e: React.PointerEvent,
    frame: Frame,
    mode: "move" | "resize"
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelected(frame.id);
    const moving = mode === "move";
    drag.current = {
      mode,
      pointerX: e.clientX,
      pointerY: e.clientY,
      frame,
      cards: moving
        ? cardBoxes()
            .filter((c) => holdsCard(frame, c.box))
            .map(({ id, spot }) => ({ id, spot }))
        : [],
      inner: moving
        ? frames.filter((f) => f.id !== frame.id && holdsFrame(frame, f))
        : [],
      dx: 0,
      dy: 0,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const from = drag.current;
    if (!from) return;
    e.stopPropagation();
    const dx = Math.round((e.clientX - from.pointerX) / scale);
    const dy = Math.round((e.clientY - from.pointerY) / scale);
    from.dx = dx;
    from.dy = dy;

    if (from.mode === "resize") {
      setOverrides((current) => ({
        ...current,
        [from.frame.id]: {
          ...from.frame,
          w: Math.min(BOARD_LIMIT, Math.max(FRAME_MIN_WIDTH, from.frame.w + dx)),
          h: Math.min(BOARD_LIMIT, Math.max(FRAME_MIN_HEIGHT, from.frame.h + dy)),
        },
      }));
      return;
    }

    setOverrides((current) => ({
      ...current,
      ...Object.fromEntries(
        [from.frame, ...from.inner].map((f) => [
          f.id,
          { ...f, x: f.x + dx, y: f.y + dy },
        ])
      ),
    }));
    moveCards(
      Object.fromEntries(
        from.cards.map(({ id, spot }) => [
          id,
          { ...spot, x: spot.x + dx, y: spot.y + dy },
        ])
      )
    );
  };

  const onPointerUp = async (e: React.PointerEvent) => {
    const from = drag.current;
    if (!from) return;
    e.stopPropagation();
    drag.current = null;
    // A click to select should not write anything.
    if (from.dx === 0 && from.dy === 0) return;

    const { id } = from.frame;
    const result =
      from.mode === "resize"
        ? await actions.update(projectId, id, {
            w: Math.max(FRAME_MIN_WIDTH, from.frame.w + from.dx),
            h: Math.max(FRAME_MIN_HEIGHT, from.frame.h + from.dy),
          })
        : await actions.move(projectId, id, {
            dx: from.dx,
            dy: from.dy,
            itemIds: from.cards.map((c) => c.id),
            innerFrameIds: from.inner.map((f) => f.id),
          });

    if (result.error) {
      onError(result.error);
      forget([id, ...from.inner.map((f) => f.id)]);
      forgetCards(from.cards.map((c) => c.id));
      router.refresh();
    }
  };

  const create = async (box: Box) => {
    const result = await actions.create(projectId, box);
    if (result.error || !result.id) {
      onError(result.error ?? "Couldn't make a frame.");
      return;
    }
    const frame = { ...box, id: result.id, name: "" };
    setOverrides((current) => ({ ...current, [frame.id]: frame }));
    setSelected(frame.id);
    setRenaming(frame.id);
    router.refresh();
  };

  const rename = async (frame: Frame, name: string | null) => {
    setRenaming(null);
    if (name === null || name.trim() === frame.name) return;
    setOverrides((current) => ({
      ...current,
      [frame.id]: { ...frame, name: name.trim() },
    }));
    const result = await actions.update(projectId, frame.id, { name });
    if (result.error) {
      onError(result.error);
      forget([frame.id]);
    }
    router.refresh();
  };

  const remove = async (frame: Frame) => {
    setSelected(null);
    setOverrides((current) => ({ ...current, [frame.id]: null }));
    const result = await actions.remove(projectId, frame.id);
    if (result.error) {
      onError(result.error);
      forget([frame.id]);
    }
    router.refresh();
  };

  return {
    frames,
    selected,
    setSelected,
    renaming,
    setRenaming,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    create,
    rename,
    remove,
  };
}
