"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { TYPE_OPTIONS } from "@/lib/item-types";
import { displayTitle } from "@/lib/item-text";
// The same rule the map filters by, and the same vocabulary: see
// lib/item-filter.ts for why layers switch off while types and tags narrow.
import { isVisible, NO_LAYER } from "@/lib/item-filter";
import { Snippet } from "@/components/snippet";
import { preparePhoto } from "../photo-import";
import { linkHost } from "@/lib/embed";
import {
  IconConnect,
  IconEdit,
  IconOnMap,
  IconOffBoard,
} from "@/components/icons";
import { ProjectBar } from "@/components/project-bar";
import {
  cardHeight,
  findFreeSpot,
  GAP,
  layOutBatch,
  FRAME_MIN_HEIGHT,
  FRAME_MIN_WIDTH,
  DEFAULT_CARD_WIDTH as DEFAULT_WIDTH,
  type Box,
} from "@/lib/board-layout";
import type { CanvasSpot } from "./board-actions";
import { ColorRow, headerTint } from "./card-color";
import { CardEditor, type DetailsChange } from "./card-editor";
import { FrameShape, frameLabel, type Frame } from "./frame-layer";
import { useFrames, type FrameActions } from "./use-frames";
import { mediaSrc } from "@/lib/media-url";

type Media = { url: string; type: string };
type Item = {
  id: string;
  title: string | null;
  type: string;
  body: string | null;
  attribution: string | null;
  media: Media[] | null;
  canvas: CanvasSpot | null;
  layer_id: string | null;
  geometry: unknown | null;
  located_by: string | null;
  color: string | null;
  tags: string[] | null;
  date_start: string | null;
  category: string | null;
  created_by: string | null;
};
type ItemLink = {
  id: string;
  item_a: string;
  item_b: string;
  note: string | null;
};
type Layer = { id: string; name: string; color: string | null };
type Result = { error?: string; success?: boolean };

/** What the cards on the board can be filtered by, with how many carry each. */
type Facets = {
  layers: { layer: Layer; n: number }[];
  /** How many cards on the board belong to no layer at all. */
  unlayered: number;
  types: { value: string; n: number }[];
  tags: { tag: string; n: number }[];
};

/** A set with one member added or taken away. */
function toggled(set: Set<string>, value: string) {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

/**
 * How far out the view may be zoomed.
 *
 * MIN_SCALE is the floor for a board you can already see: below it a card is
 * a smear and zooming further only loses your place. But it is a floor, not a
 * limit on how big a board can be, and Fit used to clamp to it - which meant
 * that on a board wider than MIN_SCALE could show, the button marked Fit did
 * not fit, and the zoom-out button sat disabled at 15% with four screens of
 * cards off the right-hand edge. The קבוצה 2 import is 25,610 board units
 * across; at 15% that is 3,841 pixels of a 800-pixel window.
 *
 * So the floor gives way to the content: it is MIN_SCALE, or whatever the
 * board needs to be seen whole, whichever is smaller. ABSOLUTE_MIN is there
 * so that a stray enormous coordinate cannot drive the scale to zero.
 */
const MIN_SCALE = 0.15;
const ABSOLUTE_MIN = 0.02;
const MAX_SCALE = 2.5;

/** The scale at which these boxes all fit in a window of this size. */
function scaleToFit(boxes: Box[], rect: { width: number; height: number }) {
  if (!boxes.length) return 1;
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  // Margin in pixels, not board units. As board units it scaled with the
  // view: 60 units is a comfortable margin at life size and three pixels at
  // six per cent, so a fitted board sat flush against the window edge and
  // looked cut off even though all of it was there.
  const pad = 48;
  const scale = Math.min(
    Math.max(1, rect.width - pad * 2) / (right - left),
    Math.max(1, rect.height - pad * 2) / (bottom - top)
  );
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function typeLabel(type: string) {
  return TYPE_OPTIONS.find((t) => t.value === type)?.label ?? type;
}

/**
 * The size of type that fills a sticky.
 *
 * A sticky is read at a glance from across the board, and what makes that
 * work is that a short one is written large. Type at one fixed size gives
 * the opposite: three words marooned in a square, and a paragraph clipped
 * at the bottom with no sign of how much was lost.
 *
 * So the size comes from the text's own length against the box's area. A
 * character occupies about 0.72 of its size squared - roughly 0.55 wide by
 * 1.3 line height - and a sticky gives about half its box to text once the
 * header, the padding and a selected card's buttons have taken theirs.
 * Resizing therefore resizes the writing, because the box is the only term
 * here that the drag changes.
 *
 * The ceiling goes on the short side, not the area, so the same rule holds
 * whatever the shape: at most about three and a half lines before a sticky
 * is simply full. Taking it from the area instead would let a two-word
 * quote in a wide box ask for type taller than the box it sits in.
 */
function fitFontSize(w: number, h: number, text: string) {
  const chars = Math.max(12, text.trim().length);
  const fitted = Math.sqrt((w * h * 0.5) / (0.72 * chars));
  return Math.max(6, Math.min(Math.min(w, h) * 0.22, fitted));
}

/**
 * Where a connector should leave a card.
 *
 * The nearest point on the card's edge to the other end, so a line between
 * two cards meets both squarely instead of sprouting from a corner and
 * crossing the card it came from.
 */
function edgePoint(
  box: { x: number; y: number; w: number; h: number },
  towards: { x: number; y: number }
) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = towards.x - cx;
  const dy = towards.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };

  const scale = Math.min(
    Math.abs(dx) < 1e-6 ? Infinity : box.w / 2 / Math.abs(dx),
    Math.abs(dy) < 1e-6 ? Infinity : box.h / 2 / Math.abs(dy)
  );
  return { x: cx + dx * scale, y: cy + dy * scale };
}

export function Board({
  projectId,
  projectName,
  items,
  links,
  cardLinks,
  memberNames,
  layers,
  frames: storedFrames,
  frameActions,
  setItemCanvasAction,
  setItemCanvasManyAction,
  setItemColorAction,
  updateItemDetailsAction,
  createBoardItemAction,
  createItemAction,
  createItemLinkAction,
  deleteItemLinkAction,
}: {
  projectId: string;
  projectName: string;
  items: Item[];
  links: ItemLink[];
  /** As `links`, and also those whose other end is not on the board. */
  cardLinks: ItemLink[];
  /** Null when the members could not be read. */
  memberNames: Record<string, string> | null;
  layers: Layer[];
  /** Null when the database has no frames table yet. */
  frames: Frame[] | null;
  frameActions: FrameActions;
  setItemCanvasAction: (
    projectId: string,
    itemId: string,
    spot: CanvasSpot | null
  ) => Promise<
    Result & {
      alsoPlaced?: { id: string; spot: CanvasSpot }[];
      truncated?: boolean;
    }
  >;
  setItemCanvasManyAction: (
    projectId: string,
    placements: { id: string; spot: CanvasSpot }[]
  ) => Promise<
    Result & {
      placed?: number;
      alsoPlaced?: { id: string; spot: CanvasSpot }[];
      truncated?: boolean;
    }
  >;
  /** Null when the database has no colour column yet. */
  setItemColorAction:
    | ((
        projectId: string,
        itemId: string,
        color: string | null
      ) => Promise<Result>)
    | null;
  updateItemDetailsAction: (
    projectId: string,
    itemId: string,
    change: DetailsChange
  ) => Promise<Result>;
  createBoardItemAction: (
    projectId: string,
    input: {
      title: string;
      type: string;
      body: string | null;
      attribution: string | null;
      spot: CanvasSpot;
    }
  ) => Promise<Result & { id?: string }>;
  createItemAction: (
    projectId: string,
    prevState: Result,
    formData: FormData
  ) => Promise<Result>;
  createItemLinkAction: (
    projectId: string,
    itemId: string,
    otherItemId: string,
    note: string | null
  ) => Promise<Result>;
  deleteItemLinkAction: (projectId: string, linkId: string) => Promise<Result>;
}) {
  const router = useRouter();
  const surface = useRef<HTMLDivElement>(null);

  /**
   * Where every card is: the server's answer, with this session's unsaved
   * gestures laid over it.
   *
   * A card has to follow the finger at the frame rate, and a round trip per
   * pointer move would both lag and write hundreds of rows for one gesture.
   * So a drag writes here first and the row afterwards.
   *
   * Derived rather than copied once, which is the bug this replaces: seeding
   * a state variable from the props on first mount meant a card created on
   * the server existed in the database, came back in the next render, and was
   * invisible until the page was reloaded by hand - because the layer that
   * decides what is on the board had never heard of it.
   *
   * An override is dropped only when its save fails, so what is on screen
   * goes back to what is actually stored rather than quietly disagreeing with
   * it. Null means taken off the board.
   */
  const [overrides, setOverrides] = useState<Record<string, CanvasSpot | null>>(
    {}
  );
  const spots = useMemo(() => {
    const base: Record<string, CanvasSpot> = {};
    for (const item of items) {
      if (item.canvas) base[item.id] = item.canvas;
    }
    for (const [id, spot] of Object.entries(overrides)) {
      if (spot === null) delete base[id];
      else base[id] = spot;
    }
    return base;
  }, [items, overrides]);
  const [view, setView] = useState({ x: 120, y: 80, scale: 1 });
  /**
   * The lowest scale the wheel, the pinch and the zoom-out button will go to.
   *
   * Opened up only as far as this board actually needs, so a small board
   * keeps the 15% floor and cannot be zoomed into a speck, while a large one
   * can be seen whole. Set from the content rather than pressed into by Fit,
   * so zooming out by hand reaches the same place the button does.
   */
  const [floor, setFloor] = useState(MIN_SCALE);
  const [selected, setSelected] = useState<string | null>(null);
  const [connectingFrom, setConnectingFrom] = useState<string | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [picking, setPicking] = useState(false);
  const [composing, setComposing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const onBoard = useMemo(
    () => items.filter((i) => spots[i.id]),
    [items, spots]
  );
  const offBoard = useMemo(
    () => items.filter((i) => !spots[i.id]),
    [items, spots]
  );
  const layerById = useMemo(
    () => new Map(layers.map((l) => [l.id, l])),
    [layers]
  );

  /**
   * What the board is showing, of what is on it.
   *
   * Hiding, not taking off: a filtered card keeps its place on the canvas and
   * keeps its row. It is left out of the drawing and nothing else, so
   * switching the filter off again puts everything back exactly where it was,
   * and a new card still cannot land on top of a hidden one - `occupied`
   * below counts every card on the board, filtered or not.
   *
   * The three facets behave as they do on the map, for the reasons set out in
   * lib/item-filter.ts: layers are switches, types and tags narrow. Same
   * vocabulary on both screens, so nobody has to learn it twice.
   */
  const [hiddenLayerIds, setHiddenLayerIds] = useState<Set<string>>(new Set());
  const [activeTypes, setActiveTypes] = useState<Set<string>>(new Set());
  const [activeTags, setActiveTags] = useState<Set<string>>(new Set());
  const [filtering, setFiltering] = useState(false);

  const filterOn =
    hiddenLayerIds.size > 0 || activeTypes.size > 0 || activeTags.size > 0;
  const clearFilter = useCallback(() => {
    setHiddenLayerIds(new Set());
    setActiveTypes(new Set());
    setActiveTags(new Set());
  }, []);

  /** The cards actually drawn. */
  const shown = useMemo(
    () =>
      filterOn
        ? onBoard.filter((item) =>
            isVisible(
              item,
              hiddenLayerIds,
              activeTags,
              activeTypes,
              null,
              null,
              ""
            )
          )
        : onBoard,
    [onBoard, filterOn, hiddenLayerIds, activeTags, activeTypes]
  );
  const shownIds = useMemo(() => new Set(shown.map((i) => i.id)), [shown]);
  const hiddenCount = onBoard.length - shown.length;

  /**
   * What there is to filter by: only what is on the board.
   *
   * The full dozen item types, most of them unused in any one project, is a
   * panel nobody reads; and a layer with no card on the board would be a
   * switch that visibly does nothing. Both are offered only once something
   * here carries them.
   */
  const facets = useMemo((): Facets => {
    const types = new Map<string, number>();
    const tags = new Map<string, number>();
    const byLayer = new Map<string, number>();
    let unlayered = 0;
    for (const item of onBoard) {
      types.set(item.type, (types.get(item.type) ?? 0) + 1);
      for (const tag of item.tags ?? []) {
        tags.set(tag, (tags.get(tag) ?? 0) + 1);
      }
      if (item.layer_id) {
        byLayer.set(item.layer_id, (byLayer.get(item.layer_id) ?? 0) + 1);
      } else {
        unlayered += 1;
      }
    }
    return {
      layers: layers
        .filter((l) => byLayer.has(l.id))
        .map((l) => ({ layer: l, n: byLayer.get(l.id) ?? 0 })),
      unlayered,
      types: [...types].map(([value, n]) => ({ value, n })),
      tags: [...tags]
        .map(([tag, n]) => ({ tag, n }))
        .sort((a, b) => a.tag.localeCompare(b.tag)),
    };
  }, [onBoard, layers]);

  // Unsaved colour choices over the stored ones, as for positions above.
  const [colorOverrides, setColorOverrides] = useState<
    Record<string, string | null>
  >({});
  /** The card whose swatches are open. */
  const [coloring, setColoring] = useState<string | null>(null);

  const ownColor = (item: Item) =>
    item.id in colorOverrides ? colorOverrides[item.id] : item.color;

  const paint = async (itemId: string, color: string | null) => {
    if (!setItemColorAction) return;
    setColorOverrides((current) => ({ ...current, [itemId]: color }));
    const result = await setItemColorAction(projectId, itemId, color);
    if (result.error) {
      setError(result.error);
      setColorOverrides((current) => {
        const next = { ...current };
        delete next[itemId];
        return next;
      });
    }
    router.refresh();
  };

  /** The card opened for reading and rewriting. */
  const [editing, setEditing] = useState<string | null>(null);

  /**
   * Nothing stays selected, tinted or half-connected across a change of
   * filter.
   *
   * Done on the gesture rather than worked out afterwards, because the filter
   * only ever changes from the panel and this is the one place it can happen.
   * Left to a reconciling effect it would be cascading renders; left alone
   * entirely, the board would hold a selection nobody can see, and a
   * connection begun from a card that then vanished would land on whatever
   * was clicked next.
   */
  const changeFilter = (change: () => void) => {
    setSelected(null);
    setColoring(null);
    setConnectingFrom(null);
    setPointer(null);
    change();
  };

  /**
   * Escape gets out of drawing a connection.
   *
   * It mattered less when the button said "Connect" and the way out was
   * obvious; now that it is a mark, the state is easier to enter by accident
   * and needs the exit every other tool uses. Clicking empty board still
   * cancels too.
   */
  useEffect(() => {
    if (!connectingFrom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setConnectingFrom(null);
      setPointer(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [connectingFrom]);

  /** What the board is already using, for finding a card somewhere clear. */
  const occupied = useMemo(
    (): Box[] =>
      onBoard.map((item) => {
        const spot = spots[item.id];
        return {
          x: spot.x,
          y: spot.y,
          w: spot.w,
          h: cardHeight(item, spot.w),
        };
      }),
    [onBoard, spots]
  );

  /** The same for the cards on screen: what "Fit" should frame. */
  const shownBoxes = useMemo(
    (): Box[] =>
      shown.map((item) => {
        const spot = spots[item.id];
        return { x: spot.x, y: spot.y, w: spot.w, h: cardHeight(item, spot.w) };
      }),
    [shown, spots]
  );

  /**
   * Keep the zoom floor in step with the board.
   *
   * Without this the floor would only open up when Fit was pressed, so
   * zooming out by hand would stop at 15% on a board the button could show
   * whole - two ways to do the same thing disagreeing about how far out is
   * allowed. Recomputed when the cards or frames move, and on a resize,
   * because the floor is a question about this content in this window.
   */
  useEffect(() => {
    const surfaceEl = surface.current;
    if (!surfaceEl) return;

    const recompute = () => {
      const rect = surfaceEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const boxes = [...shownBoxes, ...(storedFrames ?? [])];
      const needed = boxes.length ? scaleToFit(boxes, rect) : 1;
      setFloor(
        Math.max(ABSOLUTE_MIN, Math.min(MIN_SCALE, needed))
      );
    };

    recompute();
    const observer = new ResizeObserver(recompute);
    observer.observe(surfaceEl);
    return () => observer.disconnect();
  }, [shownBoxes, storedFrames]);

  const frames = useFrames({
    projectId,
    frames: storedFrames ?? [],
    actions: frameActions,
    scale: view.scale,
    cardBoxes: () =>
      onBoard.map((item) => {
        const spot = spots[item.id];
        return {
          id: item.id,
          spot,
          box: { x: spot.x, y: spot.y, w: spot.w, h: cardHeight(item, spot.w) },
        };
      }),
    moveCards: (moved) => setOverrides((current) => ({ ...current, ...moved })),
    forgetCards: (ids) =>
      setOverrides((current) => {
        const next = { ...current };
        for (const id of ids) delete next[id];
        return next;
      }),
    onError: setError,
  });
  const [listingFrames, setListingFrames] = useState(false);

  /** Screen pixels to board units. */
  const toBoard = useCallback(
    (clientX: number, clientY: number) => {
      const rect = surface.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - view.x) / view.scale,
        y: (clientY - rect.top - view.y) / view.scale,
      };
    },
    [view]
  );

  const boxOf = useCallback(
    (id: string) => {
      const item = byId.get(id);
      const spot = spots[id];
      if (!item || !spot) return null;
      return { x: spot.x, y: spot.y, w: spot.w, h: cardHeight(item, spot.w) };
    },
    [byId, spots]
  );

  const save = useCallback(
    async (itemId: string, spot: CanvasSpot | null) => {
      const result = await setItemCanvasAction(projectId, itemId, spot);
      if (result.error) {
        setError(result.error);
        // Put the card back where it actually is, rather than leaving the
        // screen showing a move that did not happen.
        setOverrides((current) => {
          const next = { ...current };
          delete next[itemId];
          return next;
        });
        router.refresh();
      }
      return result;
    },
    [projectId, router, setItemCanvasAction]
  );

  // --- panning and zooming ------------------------------------------------
  const panFrom = useRef<{ x: number; y: number; vx: number; vy: number } | null>(
    null
  );

  /**
   * Every finger currently on the board.
   *
   * Kept because two of them mean something one does not. The surface is
   * `touch-none`, which hands us the gestures the browser would otherwise
   * handle itself - so we have to answer for the pinch, or there is no way
   * to zoom on a phone at all, the wheel being a thing a phone has not got.
   */
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinchFrom = useRef<{
    gap: number;
    midX: number;
    midY: number;
    scale: number;
    x: number;
    y: number;
  } | null>(null);

  /** The two fingers' distance apart, and the point between them. */
  const pinchOf = (rect: DOMRect) => {
    const [a, b] = [...touches.current.values()];
    return {
      gap: Math.hypot(a.x - b.x, a.y - b.y),
      midX: (a.x + b.x) / 2 - rect.left,
      midY: (a.y + b.y) / 2 - rect.top,
    };
  };

  const onSurfacePointerDown = (e: React.PointerEvent) => {
    // Only the background pans. A card handles its own pointer and stops the
    // event, so this never fires for one.
    if (e.button !== 0) return;
    // Nor does anything that can be pressed. A link or a button laid over the
    // board - the empty board's own two - does not stop the event, and the
    // pan below takes the pointer captive: with capture set the browser
    // retargets the click to this surface, so the link is never told it was
    // pressed and the press does nothing at all. Leaving the press alone
    // costs a pan that began on a button, which nobody means.
    if (
      (e.target as HTMLElement).closest?.("a, button, input, select, textarea")
    ) {
      return;
    }
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setSelected(null);
    frames.setSelected(null);
    setConnectingFrom(null);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    const rect = surface.current?.getBoundingClientRect();
    if (touches.current.size === 2 && rect) {
      // The second finger takes the gesture over from the first: a pinch that
      // also drifts is one movement, and leaving the pan running underneath
      // it would move the board twice over.
      panFrom.current = null;
      pinchFrom.current = {
        ...pinchOf(rect),
        scale: view.scale,
        x: view.x,
        y: view.y,
      };
      return;
    }
    panFrom.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  };

  const onSurfacePointerMove = (e: React.PointerEvent) => {
    if (connectingFrom) setPointer(toBoard(e.clientX, e.clientY));
    if (touches.current.has(e.pointerId)) {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    const pinch = pinchFrom.current;
    const rect = surface.current?.getBoundingClientRect();
    if (pinch && rect && touches.current.size === 2) {
      const now = pinchOf(rect);
      if (pinch.gap > 0) {
        const scale = Math.min(
          MAX_SCALE,
          Math.max(floor, (pinch.scale * now.gap) / pinch.gap)
        );
        const ratio = scale / pinch.scale;
        // The board point that was between the fingers stays between them,
        // which is what makes a pinch feel like handling the thing itself.
        // Reading the midpoint afresh each time is also what lets two
        // fingers moving together pan, with no second gesture for it.
        setView({
          scale,
          x: now.midX - (pinch.midX - pinch.x) * ratio,
          y: now.midY - (pinch.midY - pinch.y) * ratio,
        });
      }
      return;
    }

    const from = panFrom.current;
    if (!from) return;
    setView((v) => ({
      ...v,
      x: from.vx + (e.clientX - from.x),
      y: from.vy + (e.clientY - from.y),
    }));
  };

  const onSurfacePointerUp = (e: React.PointerEvent) => {
    touches.current.delete(e.pointerId);
    panFrom.current = null;
    // A pinch ends when either finger leaves. The one still down is not
    // promoted to a pan: it has not moved, and the board would jump by
    // however far it had travelled during the pinch.
    if (touches.current.size < 2) pinchFrom.current = null;
  };

  /** Zoom towards the cursor, so the thing under it stays under it. */
  const onWheel = (e: React.WheelEvent) => {
    const rect = surface.current?.getBoundingClientRect();
    if (!rect) return;
    const factor = Math.exp(-e.deltaY * 0.0015);
    setView((v) => {
      const scale = Math.min(MAX_SCALE, Math.max(floor, v.scale * factor));
      const ratio = scale / v.scale;
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      return { scale, x: px - (px - v.x) * ratio, y: py - (py - v.y) * ratio };
    });
  };

  /**
   * Zoom by a step, about the middle of the view.
   *
   * A button has no cursor to zoom towards, and the middle is the only
   * honest answer: whatever you were looking at is what stays.
   */
  const zoomBy = (factor: number) => {
    const rect = surface.current?.getBoundingClientRect();
    if (!rect) return;
    const px = rect.width / 2;
    const py = rect.height / 2;
    setView((v) => {
      const scale = Math.min(MAX_SCALE, Math.max(floor, v.scale * factor));
      const ratio = scale / v.scale;
      return { scale, x: px - (px - v.x) * ratio, y: py - (py - v.y) * ratio };
    });
  };

  // --- moving and resizing a card -----------------------------------------
  const dragFrom = useRef<{
    id: string;
    pointerX: number;
    pointerY: number;
    spot: CanvasSpot;
    mode: "move" | "resize";
  } | null>(null);

  const onCardPointerDown = (
    e: React.PointerEvent,
    id: string,
    mode: "move" | "resize"
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const spot = spots[id];
    if (!spot) return;
    setSelected(id);
    frames.setSelected(null);
    dragFrom.current = {
      id,
      pointerX: e.clientX,
      pointerY: e.clientY,
      spot,
      mode,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onCardPointerMove = (e: React.PointerEvent) => {
    const from = dragFrom.current;
    if (!from) return;
    e.stopPropagation();
    const dx = (e.clientX - from.pointerX) / view.scale;
    const dy = (e.clientY - from.pointerY) / view.scale;

    setOverrides((current) => ({
      ...current,
      [from.id]:
        from.mode === "move"
          ? { ...from.spot, x: Math.round(from.spot.x + dx), y: Math.round(from.spot.y + dy) }
          : {
              ...from.spot,
              w: Math.round(Math.min(1600, Math.max(140, from.spot.w + dx))),
            },
    }));
  };

  const onCardPointerUp = (e: React.PointerEvent) => {
    const from = dragFrom.current;
    if (!from) return;
    e.stopPropagation();
    dragFrom.current = null;
    const spot = spots[from.id];
    // Nothing actually moved: a click to select should not write a row.
    if (spot && (spot.x !== from.spot.x || spot.y !== from.spot.y || spot.w !== from.spot.w)) {
      void save(from.id, spot);
    }
  };

  // --- connecting ----------------------------------------------------------
  const finishConnection = async (toId: string) => {
    const fromId = connectingFrom;
    setConnectingFrom(null);
    setPointer(null);
    if (!fromId || fromId === toId) return;

    const already = links.some(
      (l) =>
        (l.item_a === fromId && l.item_b === toId) ||
        (l.item_a === toId && l.item_b === fromId)
    );
    if (already) {
      setError("Those two are already connected.");
      return;
    }

    const result = await createItemLinkAction(projectId, fromId, toId, null);
    if (result.error) setError(result.error);
    else router.refresh();
  };

  const edited = editing ? byId.get(editing) : undefined;

  /** What the opened card is linked to, whether or not that is on the board. */
  const connections = edited
    ? cardLinks.flatMap((link) => {
        if (link.item_a !== edited.id && link.item_b !== edited.id) return [];
        const other = byId.get(
          link.item_a === edited.id ? link.item_b : link.item_a
        );
        // An item in the trash keeps its links, and is not listed.
        return other
          ? [
              {
                linkId: link.id,
                otherId: other.id,
                title: other.title || "Untitled",
                note: link.note,
              },
            ]
          : [];
      })
    : [];

  const saveDetails = async (itemId: string, change: DetailsChange) => {
    const result = await updateItemDetailsAction(projectId, itemId, change);
    if (result.error) return result.error;
    setEditing(null);
    router.refresh();
    return null;
  };

  /**
   * How big the unlink badge is, in board units.
   *
   * It used to be 9/scale, which is 9 screen pixels at every zoom. Zoomed
   * out that is the one thing on the board that does not get smaller: at 6%
   * a card is a few pixels wide and the badge sits on top of the whole
   * thicket, so a board of 178 connections reads as 178 crosses with some
   * material faintly behind them. The crosses are not the work.
   *
   * Now it holds 9 pixels only while zoomed in, and from 100% down it
   * shrinks with everything else, so a connection looks like a line again.
   * Below three pixels it is not drawn at all - too small to aim at, and by
   * then it is a speck of grit rather than a control.
   */
  const badgeRadius = 9 / Math.max(1, view.scale);
  const badgeShown = badgeRadius * view.scale >= 3;

  const removeLink = async (linkId: string) => {
    const result = await deleteItemLinkAction(projectId, linkId);
    if (result.error) setError(result.error);
    else router.refresh();
  };

  /** A spot in the middle of what is currently on screen. */
  const spotInView = useCallback(
    (height = 180): CanvasSpot => {
      const rect = surface.current?.getBoundingClientRect();
      const centre = rect
        ? toBoard(rect.left + rect.width / 2, rect.top + rect.height / 3)
        : { x: 0, y: 0 };
      // Near the middle of what is on screen, but never on top of a card
      // that is already there: a card landing exactly under another one
      // looks like nothing happened.
      const free = findFreeSpot(occupied, {
        x: Math.round(centre.x - DEFAULT_WIDTH / 2),
        y: Math.round(centre.y),
        w: DEFAULT_WIDTH,
        h: height,
      });
      return { x: free.x, y: free.y, w: DEFAULT_WIDTH };
    },
    [toBoard, occupied]
  );

  /** A new frame, in the middle of what is on screen and mostly filling it. */
  const addFrame = () => {
    const rect = surface.current?.getBoundingClientRect();
    if (!rect) return;
    const centre = toBoard(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2
    );
    const w = Math.max(
      FRAME_MIN_WIDTH,
      Math.round((rect.width * 0.6) / view.scale)
    );
    const h = Math.max(
      FRAME_MIN_HEIGHT,
      Math.round((rect.height * 0.6) / view.scale)
    );
    setSelected(null);
    void frames.create({
      x: Math.round(centre.x - w / 2),
      y: Math.round(centre.y - h / 2),
      w,
      h,
    });
  };

  // --- dropping things onto it --------------------------------------------
  const [dropping, setDropping] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  /**
   * A name worth reading in a list, from a file or a URL.
   *
   * The filename without its extension, or the host, because a board of
   * cards called "IMG_4471" and "a1b2c3.pdf" is a board nobody can search.
   * It is only a starting point - the title is editable like any other.
   */
  const nameFor = (file: File) =>
    file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() ||
    "Untitled";

  /**
   * What was dropped, turned into an item of the right kind.
   *
   * Images go through preparePhoto, the same pipeline the camera and the
   * import panel use - scaled, HEIC converted, orientation baked in. One
   * upload path for the whole app means a photograph dropped here cannot
   * quietly be three times the size of the same photograph imported there,
   * which is exactly the drift that happened once already.
   *
   * A drop arrives unplaced. Dragging a file onto a board is not a claim
   * that it was found anywhere, and the one thing this column must never do
   * is invent a location.
   *
   * `keepWhatTheFileKnows` is the exception, and only the Import sheet sets
   * it. A photograph's own GPS is not an invention, it is a measurement that
   * is already in the file; dropping it on the floor would mean a group that
   * brought 40 field photographs in through the board had thrown away 40
   * readings and had to place every one by hand. The card still goes on the
   * board - an item can be on the board and on the map at once, which is
   * what "From the map" has always produced.
   */
  const dropOne = useCallback(
    async (
      payload: { file?: File; url?: string; text?: string },
      spot: CanvasSpot,
      keepWhatTheFileKnows = false
    ): Promise<{ error: string | null; located: boolean }> => {
      const form = new FormData();
      form.set("located_by", "unplaced");
      let located = false;
      form.set("canvas", JSON.stringify(spot));

      if (payload.file) {
        const file = payload.file;
        form.set("title", nameFor(file));
        if (file.type.startsWith("image/")) {
          form.set("type", "image");
          try {
            const prepared = await preparePhoto(file);
            form.set("image", prepared.file);
            if (keepWhatTheFileKnows) {
              if (prepared.coordinates) {
                form.set(
                  "geometry",
                  JSON.stringify({
                    type: "Point",
                    coordinates: prepared.coordinates,
                  })
                );
                form.set("located_by", "photo");
                located = true;
              }
              // The day it was taken is a fact in the file too, and the
              // timeline filter is only as good as the dates it has.
              if (prepared.date) form.set("date_start", prepared.date);
            }
          } catch {
            form.set("image", file);
          }
        } else if (file.type.startsWith("audio/")) {
          form.set("type", "sound");
          form.set("media_file", file);
        } else if (file.type.startsWith("video/")) {
          form.set("type", "video");
          form.set("media_file", file);
        } else {
          form.set("type", "document");
          form.set("media_file", file);
        }
      } else if (payload.url) {
        form.set("type", "link");
        form.set("title", linkHost(payload.url) ?? payload.url.slice(0, 60));
        form.set("media_url", payload.url);
        form.set("attribution", payload.url);
      } else if (payload.text) {
        const text = payload.text.trim();
        form.set("type", "text");
        // The first line names it; the whole thing is the note. A pasted
        // paragraph has no title of its own and inventing one from nowhere
        // would be worse than a truncated first line.
        form.set("title", text.split(/\r?\n/)[0].slice(0, 80) || "Note");
        form.set("body", text);
      } else {
        return { error: null, located: false };
      }

      // Returned rather than shown from in here: a drop wants one banner for
      // the batch, and the import list wants to say which file it was.
      const result = await createItemAction(projectId, {}, form);
      return { error: result.error ?? null, located };
    },
    [createItemAction, projectId]
  );

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropping(false);

    const at = toBoard(e.clientX, e.clientY);
    const files = [...e.dataTransfer.files];
    const uri = e.dataTransfer.getData("text/uri-list").trim();
    const text = e.dataTransfer.getData("text/plain").trim();

    const payloads: { file?: File; url?: string; text?: string }[] = files.length
      ? files.map((file) => ({ file }))
      : uri && /^https?:\/\//i.test(uri)
        ? [{ url: uri }]
        : text && /^https?:\/\//i.test(text)
          ? [{ url: text }]
          : text
            ? [{ text }]
            : [];

    if (!payloads.length) return;

    setBusy(
      payloads.length === 1 ? "Adding it…" : `Adding ${payloads.length} things…`
    );
    // In sequence, not at once: ten photographs through the resizer in
    // parallel is ten canvases of a phone camera's worth of pixels, which is
    // how a browser tab runs out of memory on a laptop.
    let i = 0;
    for (const payload of payloads) {
      const outcome = await dropOne(payload, {
        // Cascaded, so a batch does not land as one card on top of another.
        x: Math.round(at.x - DEFAULT_WIDTH / 2 + i * 28),
        y: Math.round(at.y + i * 28),
        w: DEFAULT_WIDTH,
      });
      if (outcome.error) setError(outcome.error);
      i += 1;
    }
    setBusy(null);
    router.refresh();
  };

  // --- importing files ----------------------------------------------------
  const [importing, setImporting] = useState(false);
  const [importRows, setImportRows] = useState<ImportProgress[]>([]);
  const [importRunning, setImportRunning] = useState(false);

  /**
   * A batch of files chosen from a dialog rather than dragged in.
   *
   * The same pipeline a drop uses, one `dropOne` per file in sequence - ten
   * photographs through the resizer at once is how a tab runs out of memory -
   * but laid out as a grid instead of cascaded. A drop lands where the hand
   * let go, and the cascade says "these arrived together"; files chosen from
   * a dialog have no such spot, and twenty in a stack is a deck somebody has
   * to deal out before they can read any of it.
   *
   * Every spot still goes through findFreeSpot inside `layOutBatch`, so the
   * grid bends around cards that are already on the board rather than landing
   * on top of them.
   */
  const importFiles = async (files: File[]) => {
    if (!files.length || importRunning) return;
    setImportRunning(true);
    setImportRows(files.map((f) => ({ name: f.name, status: "waiting" })));

    const rect = surface.current?.getBoundingClientRect();
    const topLeft = rect ? toBoard(rect.left, rect.top) : { x: 0, y: 0 };
    const across = Math.max(
      1,
      rect ? Math.floor(rect.width / view.scale / (DEFAULT_WIDTH + GAP)) : 3
    );
    // Height is guessed at one card's worth: the images are not read yet, so
    // there is nothing better to go on, and a row that turns out short only
    // leaves a little more air under it.
    const spots = layOutBatch(
      files.map((_, n) => ({ id: String(n), h: 180 })),
      { x: Math.round(topLeft.x + GAP), y: Math.round(topLeft.y + GAP) },
      across,
      DEFAULT_WIDTH,
      occupied
    );

    for (let i = 0; i < files.length; i++) {
      setImportRows((rows) =>
        rows.map((r, n) => (n === i ? { ...r, status: "adding" } : r))
      );
      const outcome = await dropOne(
        { file: files[i] },
        { x: spots[i].x, y: spots[i].y, w: spots[i].w },
        true
      );
      setImportRows((rows) =>
        rows.map((r, n) =>
          n === i
            ? {
                ...r,
                status: outcome.error ? "failed" : "done",
                detail:
                  outcome.error ??
                  (outcome.located ? "placed from photo" : undefined),
              }
            : r
        )
      );
    }

    setImportRunning(false);
    router.refresh();
  };

  /**
   * Move the view so a set of cards is on screen together.
   *
   * Used when a card arrives with others attached: they are placed around
   * it, which can be outside what is currently in view, and "2 connected
   * cards came with it" is no use at all if the two are somewhere off the
   * left edge.
   */
  const frameOn = useCallback(
    (boxes: Box[]) => {
      const rect = surface.current?.getBoundingClientRect();
      if (!rect || !boxes.length) return;

      const left = Math.min(...boxes.map((b) => b.x));
      const top = Math.min(...boxes.map((b) => b.y));
      const right = Math.max(...boxes.map((b) => b.x + b.w));
      const bottom = Math.max(...boxes.map((b) => b.y + b.h));

      // Never below ABSOLUTE_MIN, never magnified past life size, and
      // otherwise exactly what the boxes need. Clamping this to MIN_SCALE is
      // what made Fit fail to fit.
      const scale = Math.max(
        ABSOLUTE_MIN,
        Math.min(1, scaleToFit(boxes, rect))
      );
      setView({
        scale,
        x: Math.round(rect.width / 2 - ((left + right) / 2) * scale),
        y: Math.round(rect.height / 2 - ((top + bottom) / 2) * scale),
      });
    },
    []
  );

  /**
   * Put a batch of cards on the board, laid out to be read.
   *
   * A row at a time across the middle of the view, wrapping, rather than each
   * one hunting its own free spot. Twenty-one cards each placed independently
   * land in a spiral that has to be untangled before it can be arranged, and
   * untangling is not what anyone came to the board to do. Every position
   * still goes through findFreeSpot, which returns the asked-for spot when it
   * is free - so the grid stays a grid, and only bends around cards that are
   * already there.
   */
  const pullInMany = async (ids: string[]) => {
    if (!ids.length) return;

    const rect = surface.current?.getBoundingClientRect();
    const topLeft = rect
      ? toBoard(rect.left, rect.top)
      : { x: 0, y: 0 };
    const across = Math.max(
      1,
      rect ? Math.floor(rect.width / view.scale / (DEFAULT_WIDTH + GAP)) : 3
    );

    const placements = layOutBatch(
      ids.map((id) => {
        const card = byId.get(id);
        return { id, h: card ? cardHeight(card, DEFAULT_WIDTH) : 180 };
      }),
      { x: Math.round(topLeft.x + GAP), y: Math.round(topLeft.y + GAP) },
      across,
      DEFAULT_WIDTH,
      occupied
    ).map((p) => ({ id: p.id, spot: { x: p.x, y: p.y, w: p.w } }));

    setOverrides((current) => ({
      ...current,
      ...Object.fromEntries(placements.map((p) => [p.id, p.spot])),
    }));
    setPicking(false);

    const result = await setItemCanvasManyAction(projectId, placements);
    if (result.error) {
      // Put them back where they actually are - which is nowhere - rather
      // than leaving the screen showing an arrival that did not happen.
      setOverrides((current) => {
        const next = { ...current };
        for (const p of placements) delete next[p.id];
        return next;
      });
      setError(result.error);
      router.refresh();
      return;
    }

    /**
     * What came with them.
     *
     * Shown immediately rather than waiting for the reload, and announced:
     * several cards appearing from one tap is the behaviour that was asked
     * for, but unannounced it reads as a bug.
     */
    const also = result.alsoPlaced ?? [];
    const said: string[] = [];
    if (also.length) {
      setOverrides((current) => ({
        ...current,
        ...Object.fromEntries(also.map((c) => [c.id, c.spot])),
      }));
      said.push(
        result.truncated
          ? `${also.length} connected cards came too — the near end of a longer chain.`
          : also.length === 1
            ? "A connected card came too."
            : `${also.length} connected cards came too.`
      );
    }

    /**
     * Arriving behind a filter.
     *
     * Cards pulled in while a layer is switched off land on the board and are
     * not drawn, which looks exactly like the pull having failed. So it is
     * said out loud, and the view is left where it was rather than framed on
     * a patch of empty board.
     */
    const arrived = [...placements, ...also];
    const seen = filterOn
      ? arrived.filter((c) => {
          const card = byId.get(c.id);
          return (
            card &&
            isVisible(
              card,
              hiddenLayerIds,
              activeTags,
              activeTypes,
              null,
              null,
              ""
            )
          );
        })
      : arrived;
    const unseen = arrived.length - seen.length;
    if (unseen > 0) {
      said.push(
        unseen === arrived.length
          ? unseen === 1
            ? "It is on the board, but the filter is hiding it."
            : `All ${unseen} are on the board, but the filter is hiding them.`
          : `${unseen} of them are hidden by the filter.`
      );
    }
    if (said.length) setNotice(said.join(" "));

    if (seen.length) {
      frameOn(
        seen.map((c) => {
          const card = byId.get(c.id);
          return {
            x: c.spot.x,
            y: c.spot.y,
            w: c.spot.w,
            h: card ? cardHeight(card, c.spot.w) : 180,
          };
        })
      );
    }
    router.refresh();
  };

  const takeOff = async (id: string) => {
    setOverrides((current) => ({ ...current, [id]: null }));
    setSelected(null);
    await save(id, null);
    router.refresh();
  };

  return (
    <div className="relative flex h-dvh w-full flex-col overflow-hidden bg-paper">
      {/* The same bar as the map, so that the row of views is true on the
          page it points away from as well. What used to stand here - a "←
          Map" button and a "Board" label over the name - is what the Map tab
          and the underline under Board now say. */}
      <ProjectBar
        project={{ id: projectId, name: projectName }}
        view="board"
        className="z-20 shrink-0 border-b border-rule"
      />

      {/* Everything that sits over the foot of the board, in one row: what
          you put on it at the left, how close you are at the right.

          One row rather than two pinned corners, because two corners
          collide. Pinned separately, the left cluster reached 211px on a
          phone and the right one began at 207, and the only thing holding
          them apart was a width worked out by hand - which the next button
          added to either would have made wrong again. As a row they wrap
          instead, whatever they come to hold.

          The row takes no pointer of its own: the gap between the two
          clusters is board, and a finger there should pan it.

          All of it outside the surface rather than inside, which is not only
          about where it looks right - the surface pans on any pointer that
          reaches it, so a toolbar sitting in it would drag the board every
          time somebody pressed a button. */}
      <div className="pointer-events-none absolute inset-x-3 bottom-3 z-10 flex flex-wrap items-end gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-md border border-rule bg-card p-1.5">
          <button
            type="button"
            onClick={() => setComposing(true)}
            className="press rounded-xl bg-ink px-3.5 py-1.5 text-[13px] font-medium text-paper"
          >
            New card
          </button>
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="press rounded-xl px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink"
          >
            From the map
            <span className="ml-1.5 tabular-nums opacity-60">
              {offBoard.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setImporting(true)}
            className="press rounded-xl px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink"
          >
            Import
          </button>
          {storedFrames && (
            <button
              type="button"
              onClick={addFrame}
              className="press rounded-xl px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink"
            >
              New frame
            </button>
          )}
          {frames.frames.length > 0 && (
            <button
              type="button"
              onClick={() => setListingFrames(true)}
              className="press rounded-xl px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink"
            >
              Frames
              <span className="ml-1.5 tabular-nums opacity-60">
                {frames.frames.length}
              </span>
            </button>
          )}
        </div>

        {/* Zoom.

            Until now the wheel was the whole of it, which is no answer on a
            phone - a phone has no wheel, and the surface is `touch-none`, so
            the browser's own pinch is off too - and barely one on a laptop,
            where nothing on the screen said the board could zoom at all. The
            map has had these two marks in a corner since the first week and
            nobody has ever had to be told what they are.

            The two steps are for a mouse, and below md they go: the pinch
            says the same thing with the hand already holding the phone, and
            a 23px-tall button is a poor way to repeat it. What stays is what
            no gesture can do - go back to full size, and bring everything
            into view - and with the room the other two leave, those two
            become targets a thumb can actually hit.

            `ml-auto` rather than the row's own spacing, so that when the row
            wraps this cluster still finishes at the right-hand end of
            whatever line it lands on. */}
        <div className="pointer-events-auto ml-auto flex items-center gap-0.5 rounded-md border border-rule bg-card p-1">
          <button
            type="button"
            onClick={() => zoomBy(1 / 1.25)}
            disabled={view.scale <= floor}
            title="Zoom out"
            aria-label="Zoom out"
            className="press rounded-lg px-2.5 py-1 text-[15px] leading-none text-ink-secondary hover:text-ink disabled:opacity-30 max-md:hidden"
          >
            &minus;
          </button>
          {/* The reading is the control: a board at 38% says so, and pressing
              it goes back to full size without hunting for the step that
              happens to land there. */}
          <button
            type="button"
            onClick={() => zoomBy(1 / view.scale)}
            title="Back to full size"
            className="press inline-flex items-center justify-center rounded-lg px-1.5 py-1 text-[12px] tabular-nums leading-none text-ink-secondary hover:text-ink max-md:min-h-11 max-md:px-3"
          >
            {Math.round(view.scale * 100)}%
          </button>
          <button
            type="button"
            onClick={() => zoomBy(1.25)}
            disabled={view.scale >= MAX_SCALE}
            title="Zoom in"
            aria-label="Zoom in"
            className="press rounded-lg px-2.5 py-1 text-[15px] leading-none text-ink-secondary hover:text-ink disabled:opacity-30 max-md:hidden"
          >
            +
          </button>
          {(shown.length > 0 || frames.frames.length > 0) && (
            <>
              <span aria-hidden className="mx-0.5 h-4 w-px bg-ink/15" />
              {/* The way back when a card has been dragged somewhere the
                  view cannot find again - the board has no edges to stop
                  you. */}
              <button
                type="button"
                // What is on screen, not what is on the board: framing a
                // filtered-out card would zoom out to include something the
                // view then does not show.
                onClick={() => frameOn([...shownBoxes, ...frames.frames])}
                title="Bring everything on the board into view"
                className="press inline-flex items-center justify-center rounded-lg px-2 py-1 text-[12px] leading-none text-ink-secondary hover:text-ink max-md:min-h-11 max-md:px-4"
              >
                Fit
              </button>
            </>
          )}
        </div>
      </div>

      {(error ?? notice) && (
        <button
          type="button"
          onClick={() => {
            setError(null);
            setNotice(null);
          }}
          className="z-20 border-b border-rule bg-card px-4 py-2 text-left text-[13px] text-ink-secondary"
        >
          {error ?? notice} — tap to dismiss
        </button>
      )}

      <div
        ref={surface}
        onPointerDown={onSurfacePointerDown}
        onPointerMove={onSurfacePointerMove}
        onPointerUp={onSurfacePointerUp}
        // A finger the system takes back - a notification, a palm, the edge
        // of the screen - never sends pointerup, and without this the board
        // would still believe it was mid-pinch.
        onPointerCancel={onSurfacePointerUp}
        onWheel={onWheel}
        onDragOver={(e) => {
          // Without preventDefault the browser navigates away to the file
          // instead, which loses the board and looks like a crash.
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!dropping) setDropping(true);
        }}
        onDragLeave={(e) => {
          // Only when the pointer has actually left the surface, not when it
          // crosses from the background onto a card inside it.
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setDropping(false);
          }
        }}
        onDrop={onDrop}
        className={`relative flex-1 cursor-grab touch-none overflow-hidden active:cursor-grabbing ${
          dropping ? "ring-2 ring-inset ring-ink/30" : ""
        }`}
        style={{
          // A grid that scales with the board, so zoom has something to read
          // against. Without it, panning an empty board feels like nothing is
          // happening.
          backgroundImage:
            "radial-gradient(circle, color-mix(in srgb, var(--ink) 12%, transparent) 1px, transparent 1px)",
          backgroundSize: `${24 * view.scale}px ${24 * view.scale}px`,
          backgroundPosition: `${view.x}px ${view.y}px`,
        }}
      >
        {/* What the board is showing, in the top right corner of the board
            itself rather than in the row along the foot.

            Its own panel because it is a different kind of control from the
            ones down there: those make something happen once and are done,
            this one is a setting that stays on and has to be readable at a
            glance while the group argues over the cards. Up here it is also
            out of the way of the thumb, which is where the making buttons
            belong.

            Inside the surface, unlike the foot row, because it is anchored to
            the board and not to the window - so it takes the pointer back
            from the pan: a press that lands on the panel must not drag the
            board under it, and a wheel over it scrolls the list rather than
            zooming. */}
        {onBoard.length > 0 && (
          <div className="pointer-events-none absolute right-3 top-3 z-10 flex w-[262px] max-w-[calc(100%-1.5rem)] flex-col">
            <div
              className="pointer-events-auto overflow-hidden rounded-md border border-rule bg-card"
              onPointerDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
            >
              {/* Loud when it is on, and it says how many cards it is
                  holding back even while shut. A board is where the thinking
                  happens, and a quiet filter left on from yesterday is a
                  board that lies about what the group has. */}
              <button
                type="button"
                onClick={() => setFiltering((open) => !open)}
                aria-expanded={filtering}
                className={`press flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] ${
                  filterOn
                    ? "bg-ink text-paper"
                    : "text-ink-secondary hover:text-ink"
                }`}
              >
                <span className="font-medium">Filter</span>
                {hiddenCount > 0 && (
                  <span className="tabular-nums opacity-75">
                    {hiddenCount} hidden
                  </span>
                )}
                <span aria-hidden className="ml-auto text-[10px] opacity-60">
                  {filtering ? "▲" : "▼"}
                </span>
              </button>
              {filtering && (
                <FilterPanel
                  facets={facets}
                  hiddenLayerIds={hiddenLayerIds}
                  activeTypes={activeTypes}
                  activeTags={activeTags}
                  shownCount={shown.length}
                  hiddenCount={hiddenCount}
                  onToggleLayer={(id) =>
                    changeFilter(() =>
                      setHiddenLayerIds((prev) => toggled(prev, id))
                    )
                  }
                  onToggleType={(value) =>
                    changeFilter(() =>
                      setActiveTypes((prev) => toggled(prev, value))
                    )
                  }
                  onToggleTag={(tag) =>
                    changeFilter(() =>
                      setActiveTags((prev) => toggled(prev, tag))
                    )
                  }
                  onClear={clearFilter}
                />
              )}
            </div>
          </div>
        )}

        {onBoard.length === 0 && frames.frames.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 px-8 text-center">
            <p className="display text-[18px]">Nothing on the board yet</p>
            <p className="max-w-sm text-[13px] leading-relaxed text-ink-secondary">
              This is where the material without a location lives — the
              articles, the terms, the comparisons. Make a card, or pull
              something in from the map to sit beside it.
            </p>
            {/* Offered here rather than in the toolbar. It is a one-off
                migration that only works where the extraction folder is, and
                a permanent button for it would be clutter on every board
                forever; the empty board is the one moment it is useful. */}
            <Link
              href={`/projects/${projectId}/import-board`}
              className="press pointer-events-auto text-[13px] text-ink-secondary underline hover:text-ink"
            >
              Or import a Miro board
            </Link>
          </div>
        )}

        {/* A board with cards on it and none of them shown. Without this it
            reads as the empty board above, or worse as a board that lost its
            cards - so it says what happened and offers the way back. */}
        {onBoard.length > 0 && shown.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center">
            <p className="display text-[18px]">
              Nothing here matches the filter
            </p>
            <p className="max-w-sm text-[13px] leading-relaxed text-ink-secondary">
              {onBoard.length === 1
                ? "The one card on the board is hidden."
                : `All ${onBoard.length} cards on the board are hidden. They are still there, and still where you left them.`}
            </p>
            <button
              type="button"
              onClick={clearFilter}
              className="press rounded-xl bg-ink px-3.5 py-1.5 text-[13px] font-medium text-paper"
            >
              Show all
            </button>
          </div>
        )}

        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        >
          {/* Frames first: they are the ground the rest sits on. */}
          {frames.frames.map((frame) => (
            <FrameShape
              key={frame.id}
              frame={frame}
              scale={view.scale}
              selected={frames.selected === frame.id}
              renaming={frames.renaming === frame.id}
              connecting={connectingFrom !== null}
              onPointerDown={(e, mode) => {
                setSelected(null);
                frames.onPointerDown(e, frame, mode);
              }}
              onPointerMove={frames.onPointerMove}
              onPointerUp={(e) => void frames.onPointerUp(e)}
              onStartRename={() => {
                frames.setSelected(frame.id);
                frames.setRenaming(frame.id);
              }}
              onRename={(name) => void frames.rename(frame, name)}
              onRemove={() => void frames.remove(frame)}
            />
          ))}

          {/* Connections under the cards, so a line never covers a thumbnail
              and the cards stay the thing you click. */}
          <svg
            className="pointer-events-none absolute overflow-visible"
            style={{ left: 0, top: 0, width: 1, height: 1 }}
          >
            {links.map((link) => {
              const a = boxOf(link.item_a);
              const b = boxOf(link.item_b);
              if (!a || !b) return null;
              const from = edgePoint(a, {
                x: b.x + b.w / 2,
                y: b.y + b.h / 2,
              });
              const to = edgePoint(b, { x: a.x + a.w / 2, y: a.y + a.h / 2 });

              const aShown = shownIds.has(link.item_a);
              const bShown = shownIds.has(link.item_b);

              /**
               * One end hidden by the filter.
               *
               * The line still has to be there: a card's connections are the
               * argument the group is making, and a filter that silently
               * deletes half of them would make a board look like a set of
               * unrelated notes. So the line is drawn and ends in a dot
               * coloured like the card behind it - which is the thing the
               * filter was asked about in the first place, since the colour
               * names the layer.
               *
               * Drawn all the way to the hidden card's own edge rather than
               * as a stub of a fixed length, so direction and distance stay
               * true: a hidden neighbour beside the card reads as one, and
               * something on the far side of the board reads as that.
               *
               * No ✕ here. Deleting a connection whose other end you cannot
               * see is a thing to regret, and a filter is not consent.
               */
              if (!aShown || !bShown) {
                if (!aShown && !bShown) return null;
                const hidden = byId.get(aShown ? link.item_b : link.item_a);
                const stump = aShown ? to : from;
                const root = aShown ? from : to;
                const layer = hidden?.layer_id
                  ? layerById.get(hidden.layer_id)
                  : null;
                const tint =
                  (hidden ? ownColor(hidden) : null) ??
                  layer?.color ??
                  "var(--ink)";
                return (
                  <g key={link.id}>
                    {/* Hovering the dot says what is behind it. The dot takes
                        the pointer so that it can, but does not stop the
                        event, so a drag that starts on it still pans. */}
                    <title>
                      {`${hidden ? displayTitle(hidden) : "A card"} — hidden by the filter${
                        layer ? ` · ${layer.name}` : ""
                      }`}
                    </title>
                    <line
                      x1={root.x}
                      y1={root.y}
                      x2={stump.x}
                      y2={stump.y}
                      stroke={tint}
                      strokeOpacity={0.3}
                      strokeDasharray={`${5 / view.scale} ${4 / view.scale}`}
                      strokeWidth={2 / view.scale}
                    />
                    <circle
                      cx={stump.x}
                      cy={stump.y}
                      r={7 / view.scale}
                      fill={tint}
                      stroke="var(--card)"
                      strokeWidth={2 / view.scale}
                      className="pointer-events-auto"
                    />
                  </g>
                );
              }

              const mx = (from.x + to.x) / 2;
              const my = (from.y + to.y) / 2;
              return (
                <g key={link.id}>
                  <line
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke="var(--ink)"
                    strokeOpacity={0.35}
                    strokeWidth={2 / view.scale}
                  />
                  {badgeShown && (
                    <>
                      <circle
                        cx={mx}
                        cy={my}
                        r={badgeRadius}
                        fill="var(--card)"
                        stroke="var(--rule)"
                        strokeWidth={badgeRadius / 9}
                        className="pointer-events-auto cursor-pointer"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => void removeLink(link.id)}
                      />
                      <text
                        x={mx}
                        y={my + badgeRadius * 0.39}
                        textAnchor="middle"
                        fontSize={badgeRadius * 1.22}
                        fill="var(--ink-secondary)"
                        className="pointer-events-none select-none"
                      >
                        ✕
                      </text>
                    </>
                  )}
                </g>
              );
            })}

            {/* The line being drawn, following the pointer. */}
            {connectingFrom && pointer && boxOf(connectingFrom) && (
              <line
                x1={edgePoint(boxOf(connectingFrom)!, pointer).x}
                y1={edgePoint(boxOf(connectingFrom)!, pointer).y}
                x2={pointer.x}
                y2={pointer.y}
                stroke="var(--ink)"
                strokeOpacity={0.5}
                strokeDasharray={`${6 / view.scale} ${4 / view.scale}`}
                strokeWidth={2 / view.scale}
              />
            )}
          </svg>

          {shown.map((item) => {
            const spot = spots[item.id];
            const layer = item.layer_id ? layerById.get(item.layer_id) : null;
            const cover = item.media?.find((m) => m.type === "image");
            const isSelected = selected === item.id;
            const placed = item.geometry !== null;
            // Its own colour if it was given one, otherwise its layer's.
            const color = ownColor(item) ?? layer?.color ?? null;

            /**
             * Notes and quotes are drawn as stickies, the way they were
             * written - but not as the same sticky.
             *
             * Most of what arrives from a board was a sticky, and a sticky
             * is square: that is what lets a wall of them be scanned at all.
             * Rendered as a column of ragged-height cards they stop being a
             * wall and become a list, which is a different kind of thinking
             * from the one the group was doing.
             *
             * A quote is twice as wide as it is tall. Not decoration: a
             * quote is somebody else's words and a note is the group's own,
             * and on a board of five hundred the difference has to survive
             * being seen rather than read. Shape carries it at any zoom,
             * where a label in the header is gone by 40%.
             *
             * A card carrying a photograph is left alone either way. Giving
             * it a fixed box would hand the picture the whole of it and clip
             * the writing, and a card with a photograph is not a sticky.
             *
             * Everything inside is sized from the box, so dragging the
             * corner scales the sticky rather than reflowing it - the
             * header, its lettering and the dot included, which otherwise
             * stay put and swallow a small one whole.
             */
            const isSticky =
              (item.type === "text" || item.type === "quote") && !cover;
            const stickyH = item.type === "quote" ? spot.w / 2 : spot.w;
            const noteK = spot.w / DEFAULT_WIDTH;
            const noteFs = isSticky
              ? fitFontSize(spot.w, stickyH, `${item.title ?? ""} ${item.body ?? ""}`)
              : 0;

            return (
              <div
                key={item.id}
                onPointerDown={(e) => {
                  if (connectingFrom) {
                    e.stopPropagation();
                    void finishConnection(item.id);
                    return;
                  }
                  onCardPointerDown(e, item.id, "move");
                }}
                onPointerMove={onCardPointerMove}
                onPointerUp={onCardPointerUp}
                onDoubleClick={(e) => {
                  // Two quick presses on a button or a swatch are not a
                  // request to open the card.
                  const on = e.target as HTMLElement;
                  if (on.closest("button, a, [data-no-open]")) return;
                  if (!connectingFrom) setEditing(item.id);
                }}
                className={`absolute flex cursor-grab flex-col overflow-hidden rounded-xl border bg-card shadow-sm active:cursor-grabbing ${
                  isSelected ? "border-ink" : "border-rule"
                } ${connectingFrom && connectingFrom !== item.id ? "ring-2 ring-ink/20" : ""}`}
                style={{
                  left: spot.x,
                  top: spot.y,
                  width: spot.w,
                  ...(isSticky ? { height: stickyH } : null),
                }}
              >
                <div
                  className="flex shrink-0 items-center gap-1.5 border-b border-rule px-2.5 py-1.5"
                  style={{
                    ...(color ? { background: headerTint(color) } : null),
                    ...(isSticky
                      ? {
                          padding: `${6 * noteK}px ${10 * noteK}px`,
                          gap: 6 * noteK,
                        }
                      : null),
                  }}
                >
                  {/* The dot is always the layer's, so a card given its own
                      colour still says where it belongs. Ringed, or on a
                      header of the same colour it would disappear. */}
                  {layer?.color && (
                    <span
                      role="img"
                      aria-label={`Layer: ${layer.name}`}
                      title={`Layer: ${layer.name}`}
                      className="h-2 w-2 shrink-0 rounded-full ring-1 ring-card"
                      style={{
                        background: layer.color,
                        ...(isSticky
                          ? { height: 8 * noteK, width: 8 * noteK }
                          : null),
                      }}
                    />
                  )}
                  <span
                    className={`truncate text-[10px] uppercase tracking-wide ${
                      color ? "text-ink" : "text-ink-muted"
                    }`}
                    style={isSticky ? { fontSize: 10 * noteK } : undefined}
                  >
                    {typeLabel(item.type)}
                  </span>
                  {placed && (
                    <span
                      title="Also on the map"
                      className={`ml-auto shrink-0 text-[10px] ${
                        color ? "text-ink" : "text-ink-muted"
                      }`}
                    >
                      on the map
                    </span>
                  )}
                </div>

                {cover && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={mediaSrc(cover.url)}
                    alt=""
                    draggable={false}
                    className="w-full object-cover"
                    style={{ height: Math.round(spot.w * 0.62) }}
                  />
                )}

                {/* dir="auto" on each piece, not on the card: a board here
                    holds a Hebrew note beside an English citation, and a
                    direction chosen once for the whole card puts one of them
                    the wrong way round - trailing punctuation jumping to the
                    far side of the line is how it shows. Each text takes its
                    direction from its own first strong character. */}
                <div
                  className={`flex flex-col gap-1 px-2.5 py-2 ${
                    isSticky ? "min-h-0 flex-1" : ""
                  }`}
                  style={
                    isSticky
                      ? {
                          padding: `${8 * noteK}px ${10 * noteK}px`,
                          gap: 4 * noteK,
                        }
                      : undefined
                  }
                >
                  {/* A sticky with no title of its own shows none. Most
                      quotes have no title, and "Untitled" set large enough
                      to fill a box is the loudest word on the board saying
                      the least. A card with nothing in it at all still says
                      so, or it would be a blank rectangle. */}
                  {(!isSticky || item.title || !item.body) && (
                    <p
                      dir="auto"
                      className="display text-[15px] leading-tight"
                      style={isSticky ? { fontSize: noteFs * 1.15 } : undefined}
                    >
                      {item.title || "Untitled"}
                    </p>
                  )}
                  {item.body && (
                    <div
                      className={`overflow-hidden text-[12px] leading-relaxed text-ink-secondary ${
                        isSticky ? "min-h-0 flex-1" : "max-h-[220px]"
                      }`}
                      style={isSticky ? { fontSize: noteFs } : undefined}
                    >
                      {/* Line by line, for two reasons that turned up in the
                          same card. A note typed as "Entrainment" and then a
                          Hebrew definition is one block whose first strong
                          character is Latin, so dir="auto" on the whole thing
                          lays the Hebrew out left to right. And a paragraph
                          holds its newlines as spaces, so a note written in
                          lines arrived as one run-on sentence. */}
                      {item.body.split(/\r?\n/).map((line, n) => (
                        <p key={n} dir="auto" className={line.trim() ? "" : "h-2"}>
                          {line}
                        </p>
                      ))}
                    </div>
                  )}
                  {item.attribution && (
                    <p
                      dir="auto"
                      className="truncate text-[11px] text-ink-muted"
                      style={isSticky ? { fontSize: noteFs * 0.8 } : undefined}
                    >
                      {item.attribution}
                    </p>
                  )}
                </div>

                {isSelected && (
                  /* Marks rather than words. Three labelled buttons under
                     every selected card drew more attention than the card,
                     and on a board the material is supposed to be the loud
                     thing. The words survive in `title` and `aria-label`. */
                  <div className="flex items-center gap-0.5 border-t border-rule px-1.5 py-1">
                    {/* Double-clicking the card does the same, which a
                        finger and a first-time visitor would not guess. */}
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => setEditing(item.id)}
                      className="press grid size-7 place-items-center rounded-md text-ink-secondary hover:bg-paper hover:text-ink"
                      title="Open and edit (or double-click the card)"
                      aria-label="Open and edit"
                    >
                      <IconEdit />
                    </button>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => {
                        setConnectingFrom(item.id);
                        setSelected(null);
                      }}
                      className="press grid size-7 place-items-center rounded-md text-ink-secondary hover:bg-paper hover:text-ink"
                      title="Connect this to another card"
                      aria-label="Connect this to another card"
                    >
                      <IconConnect />
                    </button>
                    {setItemColorAction && (
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          setColoring((open) =>
                            open === item.id ? null : item.id
                          )
                        }
                        className="press grid size-7 place-items-center rounded-md hover:bg-paper"
                        title="Colour this card"
                        aria-label="Colour this card"
                        aria-expanded={coloring === item.id}
                      >
                        <span
                          aria-hidden
                          className="size-3.5 rounded-full border border-ink/40"
                          style={{
                            background:
                              color ??
                              "conic-gradient(#e5484d, #f2c230, #55ab3a, #3b82e6, #8e5bd9, #e5484d)",
                          }}
                        />
                      </button>
                    )}
                    <Link
                      href={`/projects/${projectId}?item=${item.id}`}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="press grid size-7 place-items-center rounded-md text-ink-secondary hover:bg-paper hover:text-ink"
                      title="Open this on the map"
                      aria-label="Open this on the map"
                    >
                      <IconOnMap />
                    </Link>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => void takeOff(item.id)}
                      className="press ml-auto grid size-7 place-items-center rounded-md text-ink-muted hover:bg-paper hover:text-ink"
                      title="Take it off the board. The item itself stays in the project."
                      aria-label="Take it off the board. The item itself stays in the project."
                    >
                      <IconOffBoard />
                    </button>
                  </div>
                )}

                {isSelected && coloring === item.id && setItemColorAction && (
                  <ColorRow
                    value={ownColor(item)}
                    layer={layer}
                    onPick={(next) => void paint(item.id, next)}
                  />
                )}

                {/* Resize handle. Bottom right, where every other tool puts
                    it, and it only widens: the height follows the content. */}
                <div
                  data-no-open=""
                  onPointerDown={(e) => onCardPointerDown(e, item.id, "resize")}
                  onPointerMove={onCardPointerMove}
                  onPointerUp={onCardPointerUp}
                  className="absolute bottom-0 right-0 h-4 w-4 cursor-ew-resize"
                  style={{
                    background:
                      "linear-gradient(135deg, transparent 50%, color-mix(in srgb, var(--ink) 25%, transparent) 50%)",
                  }}
                />
              </div>
            );
          })}
        </div>

        {connectingFrom && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
            <p className="rounded-full border border-rule bg-card px-4 py-2 text-[13px] shadow-sm">
              Tap the card to connect it to — or tap the background to stop.
            </p>
          </div>
        )}

        <div className="pointer-events-none absolute bottom-3 right-3 rounded-md border border-rule bg-card px-2 py-1 text-[11px] text-ink-muted">
          {Math.round(view.scale * 100)}%
        </div>

        {(dropping || busy) && (
          <div className="pointer-events-none absolute inset-x-0 top-4 flex justify-center">
            <p className="rounded-full border border-rule bg-card px-4 py-2 text-[13px] shadow-sm">
              {busy ??
                "Drop it anywhere — photographs, PDFs, recordings, or a link"}
            </p>
          </div>
        )}
      </div>

      {listingFrames && (
        <Sheet title="Frames" onClose={() => setListingFrames(false)}>
          <ul className="flex flex-col divide-y divide-rule">
            {/* By where they are, in reading order down the board, since the
                names are often not enough to tell them apart. */}
            {[...frames.frames]
              .sort((a, b) => a.y - b.y || a.x - b.x)
              .map((frame) => (
                <li key={frame.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setListingFrames(false);
                      frameOn([frame]);
                    }}
                    className="press block w-full py-2.5 text-left text-[14px]"
                  >
                    <span dir="auto" className="block truncate">
                      {frameLabel(frame)}
                    </span>
                  </button>
                </li>
              ))}
          </ul>
        </Sheet>
      )}

      {picking && (
        <Picker
          items={offBoard}
          onPick={(ids) => void pullInMany(ids)}
          onClose={() => setPicking(false)}
        />
      )}

      {importing && (
        <ImportSheet
          rows={importRows}
          running={importRunning}
          miroHref={`/projects/${projectId}/import-board`}
          onPick={(files) => void importFiles(files)}
          onClose={() => {
            setImporting(false);
            setImportRows([]);
          }}
        />
      )}

      {edited && (
        <CardEditor
          key={edited.id}
          projectId={projectId}
          item={edited}
          kind={typeLabel(edited.type)}
          layers={layers}
          addedBy={
            memberNames
              ? edited.created_by
                ? `Added by ${memberNames[edited.created_by] ?? "a former member"}`
                : "Added before authorship was recorded"
              : null
          }
          onMap={edited.geometry !== null}
          connections={connections}
          candidates={items
            .filter(
              (i) =>
                i.id !== edited.id &&
                !connections.some((c) => c.otherId === i.id)
            )
            .map((i) => ({
              id: i.id,
              title: i.title || "Untitled",
              text: [i.title, i.body, i.attribution, ...(i.tags ?? [])]
                .filter(Boolean)
                .join(" "),
            }))}
          onSave={(change) => saveDetails(edited.id, change)}
          onConnect={async (otherId, note) => {
            const result = await createItemLinkAction(
              projectId,
              edited.id,
              otherId,
              note
            );
            if (result.error) return result.error;
            router.refresh();
            return null;
          }}
          onDisconnect={async (linkId) => {
            const result = await deleteItemLinkAction(projectId, linkId);
            if (result.error) return result.error;
            router.refresh();
            return null;
          }}
          onClose={() => setEditing(null)}
        />
      )}

      {composing && (
        <Composer
          onCancel={() => setComposing(false)}
          onCreate={async (input) => {
            const spot = spotInView();
            const result = await createBoardItemAction(projectId, {
              ...input,
              spot,
            });
            if (result.error) {
              setError(result.error);
              return;
            }
            setComposing(false);

            /**
             * A card you just made has to be on screen.
             *
             * It arrives with no layer and no tags, so a filter narrowed to a
             * tag - or with the unlayered cards switched off - would swallow
             * it the moment it was saved. Explaining that afterwards is worse
             * than stepping aside, so the filter clears itself and says so.
             */
            if (
              filterOn &&
              !isVisible(
                {
                  layer_id: null,
                  type: input.type,
                  tags: null,
                  title: input.title,
                  body: input.body,
                  attribution: input.attribution,
                  date_start: null,
                },
                hiddenLayerIds,
                activeTags,
                activeTypes,
                null,
                null,
                ""
              )
            ) {
              clearFilter();
              setNotice("The filter would have hidden the new card, so it has been cleared.");
            }
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

/**
 * Pulling things in from the map.
 *
 * Deliberately a search rather than a wall of everything: a project with
 * three hundred photographs would otherwise open a picker nobody can read,
 * and the reason to reach for one photograph is almost always that you have
 * that one in mind.
 *
 * But the common case turned out to be the other one. A group arrives at the
 * board with a week of reading - twenty-one written notes, none of them
 * anywhere on the map - and wants them all out on the table before deciding
 * what sits next to what. One at a time, with the sheet closing after each,
 * that is twenty-one round trips before there is anything to arrange. So the
 * rows tick, and the search narrows what is on offer rather than what has
 * already been chosen: a tick survives a change of query, because picking
 * four things usually means four different searches.
 */
function Picker({
  items,
  onPick,
  onClose,
}: {
  items: Item[];
  onPick: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const matches = items
    .filter((i) =>
      query.trim()
        ? `${i.title ?? ""} ${i.body ?? ""} ${i.attribution ?? ""}`
            .toLowerCase()
            .includes(query.trim().toLowerCase())
        : true
    )
    .slice(0, 60);

  const toggle = (id: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Sheet title="Pull something in" onClose={onClose}>
      <input
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search the project…"
        className="w-full rounded-lg border border-rule bg-card px-3 py-2.5 text-[15px]"
      />
      <ul className="flex flex-col divide-y divide-rule">
        {matches.map((item) => {
          const cover = item.media?.find((m) => m.type === "image");
          return (
            <li key={item.id}>
              <label className="flex w-full cursor-pointer items-center gap-3 py-2 text-left">
                <input
                  type="checkbox"
                  checked={chosen.has(item.id)}
                  onChange={() => toggle(item.id)}
                  className="size-4 shrink-0 accent-ink"
                />
                {cover ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={mediaSrc(cover.url)}
                    alt=""
                    className="h-10 w-10 shrink-0 rounded object-cover"
                  />
                ) : (
                  <span className="h-10 w-10 shrink-0 rounded bg-ink/[0.06]" />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span dir="auto" className="truncate text-[14px]">
                    {displayTitle(item)}
                  </span>
                  <Snippet item={item} query={query} />
                  <span className="truncate text-[11px] text-ink-muted">
                    {typeLabel(item.type)}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
        {matches.length === 0 && (
          <li className="py-3 text-[13px] text-ink-secondary">
            Nothing matches. Everything else in the project is already on the
            board.
          </li>
        )}
      </ul>

      {/* Sticky, because the list scrolls and the count is the one thing a
          reader needs while scrolling it - a tick made under one search is
          easy to forget by the time it is three searches old. */}
      <div className="sticky bottom-0 -mx-4 -mb-4 flex items-center gap-3 border-t border-rule bg-card px-4 py-3">
        <button
          type="button"
          disabled={chosen.size === 0}
          onClick={() => onPick([...chosen])}
          className="press rounded-xl bg-ink px-4 py-2.5 text-[15px] font-medium text-paper disabled:opacity-40"
        >
          {chosen.size === 0
            ? "Put them on the board"
            : chosen.size === 1
              ? "Put 1 on the board"
              : `Put ${chosen.size} on the board`}
        </button>
        {chosen.size > 0 && (
          <button
            type="button"
            onClick={() => setChosen(new Set())}
            className="press text-[13px] text-ink-secondary hover:text-ink"
          >
            Clear
          </button>
        )}
      </div>
    </Sheet>
  );
}

/**
 * A new card.
 *
 * The three kinds that went to the whiteboard instead of here - a source, a
 * term, a note - are the ones offered first. Everything the project can hold
 * is still in the list below them.
 */
function Composer({
  onCreate,
  onCancel,
}: {
  onCreate: (input: {
    title: string;
    type: string;
    body: string | null;
    attribution: string | null;
  }) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [attribution, setAttribution] = useState("");
  const [type, setType] = useState("document");
  const [saving, setSaving] = useState(false);

  const quick = [
    { value: "document", label: "Source" },
    { value: "text", label: "Term / note" },
    { value: "quote", label: "Quote" },
  ];

  return (
    <Sheet title="New card" onClose={onCancel}>
      <div className="flex flex-wrap gap-1.5">
        {quick.map((q) => (
          <button
            key={q.value}
            type="button"
            onClick={() => setType(q.value)}
            className={`press rounded-xl border px-3 py-2 text-[13px] ${
              type === q.value
                ? "border-ink bg-ink text-paper"
                : "border-rule bg-card"
            }`}
          >
            {q.label}
          </button>
        ))}
      </div>

      <input
        autoFocus
        dir="auto"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Title (required)"
        className="w-full rounded-lg border border-rule bg-card px-3 py-2.5 text-[16px]"
      />
      <textarea
        dir="auto"
        rows={4}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="What it says, and why it matters here…"
        className="w-full rounded-lg border border-rule bg-card px-3 py-2.5 text-[15px]"
      />
      <input
        dir="auto"
        value={attribution}
        onChange={(e) => setAttribution(e.target.value)}
        placeholder="Author, publication, year, link…"
        className="w-full rounded-lg border border-rule bg-card px-3 py-2.5 text-[15px]"
      />
      <select
        value={type}
        onChange={(e) => setType(e.target.value)}
        className="w-full rounded-lg border border-rule bg-card px-3 py-2.5 text-[15px]"
      >
        {TYPE_OPTIONS.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>

      <p className="text-[12px] text-ink-secondary">
        Saved without a location, which is the truth about an article. It can
        be put on the map later if it turns out to belong somewhere.
      </p>

      <button
        type="button"
        disabled={saving || !title.trim()}
        onClick={async () => {
          setSaving(true);
          await onCreate({
            title,
            type,
            body: body || null,
            attribution: attribution || null,
          });
          setSaving(false);
        }}
        className="press rounded-xl bg-ink px-4 py-3 text-[15px] font-medium text-paper disabled:opacity-60"
      >
        {saving ? "Saving…" : "Put it on the board"}
      </button>
    </Sheet>
  );
}

/**
 * What the board is showing, of what is on it.
 *
 * Three facets, in the order the question usually arrives: whose layer, what
 * kind of thing, which tag. Only what the board actually carries is offered,
 * so the panel is as short as the project is - a board of photographs and
 * notes shows two types, not twelve.
 *
 * Layers are checkboxes and the other two are chips, because they are not the
 * same kind of question and should not look as if they were. A layer is a
 * place a card belongs to, switched off; a type or a tag is a thing to narrow
 * to. It is also exactly how the map's panel reads, which matters more than
 * any of it: the group learns this once.
 */
function FilterPanel({
  facets,
  hiddenLayerIds,
  activeTypes,
  activeTags,
  shownCount,
  hiddenCount,
  onToggleLayer,
  onToggleType,
  onToggleTag,
  onClear,
}: {
  facets: Facets;
  hiddenLayerIds: Set<string>;
  activeTypes: Set<string>;
  activeTags: Set<string>;
  shownCount: number;
  hiddenCount: number;
  onToggleLayer: (id: string) => void;
  onToggleType: (value: string) => void;
  onToggleTag: (tag: string) => void;
  onClear: () => void;
}) {
  const chip = (on: boolean) =>
    `press rounded-full border px-2 py-0.5 text-[12px] ${
      on
        ? "border-ink bg-ink text-paper"
        : "border-rule text-ink-secondary hover:text-ink"
    }`;

  return (
    // Capped and scrolled rather than allowed to grow: a project with forty
    // tags would otherwise reach the foot of the board and sit on top of the
    // cards it is meant to be filtering.
    <div className="flex max-h-[min(66dvh,520px)] flex-col gap-3 overflow-y-auto border-t border-rule p-3">
      <p className="text-[12px] leading-relaxed text-ink-secondary">
        {hiddenCount === 0
          ? `All ${shownCount} ${shownCount === 1 ? "card" : "cards"} are showing.`
          : `${shownCount} showing, ${hiddenCount} hidden. A hidden card keeps its place, and a connection running to one ends in a dot of its colour.`}
      </p>

      {(facets.layers.length > 0 || facets.unlayered > 0) && (
        <div className="flex flex-col gap-1">
          <p className="text-[11px] uppercase tracking-wide text-ink-muted">
            Layers
          </p>
          {facets.layers.map(({ layer, n }) => (
            <label
              key={layer.id}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1 text-[13px] hover:bg-paper"
            >
              <input
                type="checkbox"
                checked={!hiddenLayerIds.has(layer.id)}
                onChange={() => onToggleLayer(layer.id)}
                className="accent-ink"
              />
              {layer.color && (
                <span
                  aria-hidden
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ background: layer.color }}
                />
              )}
              <span dir="auto" className="truncate">
                {layer.name}
              </span>
              <span className="ml-auto shrink-0 tabular-nums text-[12px] text-ink-muted">
                {n}
              </span>
            </label>
          ))}
          {facets.unlayered > 0 && (
            // The cards made on the board itself: a term, an article, a
            // comparison. Usually most of them, and until this row existed
            // there was no way to put them aside.
            <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1 text-[13px] hover:bg-paper">
              <input
                type="checkbox"
                checked={!hiddenLayerIds.has(NO_LAYER)}
                onChange={() => onToggleLayer(NO_LAYER)}
                className="accent-ink"
              />
              <span className="text-ink-secondary">No layer</span>
              <span className="ml-auto shrink-0 tabular-nums text-[12px] text-ink-muted">
                {facets.unlayered}
              </span>
            </label>
          )}
        </div>
      )}

      {facets.types.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[11px] uppercase tracking-wide text-ink-muted">
            Kind — press to narrow
          </p>
          <div className="flex flex-wrap gap-1.5">
            {facets.types.map(({ value, n }) => (
              <button
                key={value}
                type="button"
                aria-pressed={activeTypes.has(value)}
                onClick={() => onToggleType(value)}
                className={chip(activeTypes.has(value))}
              >
                {typeLabel(value)}
                <span className="ml-1.5 tabular-nums opacity-60">{n}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {facets.tags.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[11px] uppercase tracking-wide text-ink-muted">
            Tags — press to narrow
          </p>
          <div className="flex flex-wrap gap-1.5">
            {facets.tags.map(({ tag, n }) => (
              <button
                key={tag}
                type="button"
                dir="auto"
                aria-pressed={activeTags.has(tag)}
                onClick={() => onToggleTag(tag)}
                className={chip(activeTags.has(tag))}
              >
                {tag}
                <span className="ml-1.5 tabular-nums opacity-60">{n}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={onClear}
          className="press sticky bottom-0 rounded-xl bg-ink px-3.5 py-2 text-[13px] font-medium text-paper"
        >
          Show all {shownCount + hiddenCount}
        </button>
      )}
    </div>
  );
}

/** One file's progress through an import. */
type ImportProgress = {
  name: string;
  status: "waiting" | "adding" | "done" | "failed";
  detail?: string;
};

/**
 * Files chosen from a dialog rather than dragged.
 *
 * The board has taken dropped files since it existed, and dragging is still
 * the quicker way - but nothing on the screen ever said so, and on a phone
 * there is nothing to drag from and no second window to drag out of. The map
 * has had an Import panel since the first photographs went in; this is the
 * same door, on the board.
 *
 * What it does not carry is the map's question about location. There is
 * nothing to ask here: everything that arrives on a board arrives unplaced,
 * and saying so is the point rather than a disclaimer - the board is where
 * material lives while nobody is claiming where it was.
 */
function ImportSheet({
  rows,
  running,
  miroHref,
  onPick,
  onClose,
}: {
  rows: ImportProgress[];
  running: boolean;
  miroHref: string;
  onPick: (files: File[]) => void;
  onClose: () => void;
}) {
  const done = rows.filter((r) => r.status === "done").length;
  const placed = rows.filter((r) => r.detail === "placed from photo").length;
  const failed = rows.filter((r) => r.status === "failed").length;

  return (
    <Sheet title="Import" onClose={onClose}>
      <p className="text-[13px] text-ink-secondary">
        Photographs, sound, video, documents — as many at once as you like.
        A photograph whose camera recorded where it stood keeps that reading
        and appears on the map as well; everything else arrives as a card with
        no location, and can be given one later.
      </p>

      <label className="press flex cursor-pointer flex-col items-center gap-1 rounded-xl border border-dashed border-rule px-4 py-6 text-center">
        <span className="text-[13px] text-ink">
          {running ? "Working…" : "Choose files"}
        </span>
        <span className="text-[11px] text-ink-muted">
          or drag them straight onto the board
        </span>
        <input
          type="file"
          multiple
          disabled={running}
          className="hidden"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            // Cleared so that choosing the same file again still fires.
            e.target.value = "";
            if (files.length) onPick(files);
          }}
        />
      </label>

      {rows.length > 0 && (
        <>
          <ul className="flex flex-col gap-0.5">
            {rows.map((row, n) => (
              <li
                key={`${row.name}-${n}`}
                className="flex items-baseline justify-between gap-2 text-[12px]"
              >
                <span className="truncate text-ink-secondary">{row.name}</span>
                <span
                  className={
                    row.status === "failed"
                      ? "shrink-0 text-red-600"
                      : "shrink-0 text-ink-muted"
                  }
                >
                  {row.status === "waiting"
                    ? "waiting"
                    : row.status === "adding"
                      ? "adding…"
                      : row.status === "done"
                        ? (row.detail ?? "done")
                        : (row.detail ?? "failed")}
                </span>
              </li>
            ))}
          </ul>
          {!running && (
            <p className="text-[12px] text-ink-secondary">
              {done} on the board
              {placed > 0 ? `, ${placed} of them on the map too` : ""}
              {failed > 0 ? `, ${failed} could not be added` : ""}.
            </p>
          )}
        </>
      )}

      <p className="text-[11px] text-ink-muted">
        A Miro board comes in through{" "}
        <Link href={miroHref} className="underline hover:text-ink">
          its own importer
        </Link>
        , which reads an extraction folder rather than files.
      </p>
    </Sheet>
  );
}

function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-ink/20 sm:items-center">
      <div className="flex max-h-[80dvh] w-full max-w-md flex-col gap-3 overflow-y-auto rounded-t-2xl border border-rule bg-card p-4 sm:rounded-2xl">
        <div className="flex items-center justify-between">
          <p className="display text-[16px]">{title}</p>
          <button
            type="button"
            onClick={onClose}
            className="press rounded-lg border border-rule px-3 py-1.5 text-[13px] text-ink-secondary"
          >
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
