"use client";

import { useEffect, useRef, useState } from "react";
import { useActionState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { preparePhoto } from "./photo-import";
import { PhotoLocation } from "./photo-location";
import { PlaceByCoordinate } from "./place-by-coordinate";
import { toVideoEmbed } from "@/lib/embed";
import {
  IconPoint,
  IconHere,
  IconNoPlace,
  IconLine,
  IconRegion,
} from "@/components/icons";
import { ProjectBar } from "@/components/project-bar";
import { LinkPreview } from "@/components/link-preview";
import { ItemPopup } from "@/components/item-popup";
import { askConfirm } from "@/lib/ask-confirm";
import { TypeIcon } from "@/components/type-icon";
import {
  CATEGORIES,
  defaultCategory,
  itemCategory,
} from "@/lib/categories";
import {
  asksPlacement,
  isPersonsClaim,
  markStyle,
  surveyedGeometries,
} from "@/lib/placement";
import {
  projectPerimeter,
  ensurePerimeterLayers,
  perimeterFeatures,
} from "@/lib/perimeter";
// The same rule the board filters by. Shared rather than copied: see
// lib/item-filter.ts for why the three facets behave differently.
import { isVisible, matchesQuery } from "@/lib/item-filter";
import { whenStyleReady } from "@/lib/map-ready";
import { useHere, MEASURED_WITHIN_METRES, type Fix } from "@/lib/here";
import {
  MAP_STYLES,
  DEFAULT_STYLE_ID,
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  findStyle,
  buildRasterStyle,
  RASTER_ATTRIBUTION,
} from "@/lib/base-maps";
import { ensureRtlTextSupport } from "@/lib/rtl-text";
import { TYPE_OPTIONS } from "@/lib/item-types";
import { displayTitle } from "@/lib/item-text";
import { Snippet } from "@/components/snippet";
import {
  MarginLabels,
  useMarginLabels,
  galleryImage,
  type GalleryEntry,
} from "@/components/margin-labels";
import {
  MarginColumn,
  useMarginColumn,
  useSheetAboveMargin,
  type MarginEntry,
} from "@/components/margin-column";
import { mediaSrc } from "@/lib/media-url";

type Layer = { id: string; name: string; color: string | null };
type Geometry =
  | { type: "Point"; coordinates: [number, number] }
  | { type: "LineString"; coordinates: [number, number][] }
  | { type: "Polygon"; coordinates: [number, number][][] };
type Item = {
  id: string;
  layer_id: string | null;
  type: string;
  title: string | null;
  body: string | null;
  attribution: string | null;
  tags: string[] | null;
  date_start: string | null;
  media: { url: string; type: string }[] | null;
  // Null for an item with no location at all - a theoretical note, a
  // general source. It is drawn in the margin beside the map, never on it.
  geometry: Geometry | null;
  created_by: string | null;
  /** null means "take it from the type" - see lib/categories. */
  category: string | null;
  /** "photo" when the point came off the photograph's own GPS; see paintMarker. */
  located_by: string | null;
};
type Project = {
  id: string;
  name: string;
  base_map_image_url: string | null;
  base_map_bounds: [[number, number], [number, number]] | null;
    /** The base map this project is arranged on; null falls back to default. */
    base_map_style: string | null;
};
type ItemLink = {
  id: string;
  item_a: string;
  item_b: string;
  note: string | null;
};

type ActionResult = { error?: string; success?: boolean };
type BoundAction = (
  prevState: ActionResult,
  formData: FormData
) => Promise<ActionResult>;


// Idempotent: safe to call from multiple effects regardless of ordering, so
// nothing that needs these sources ever silently no-ops because it ran
// before whichever effect happened to create them first.
function ensureShapeLayers(map: maplibregl.Map) {
  if (!map.getSource("item-lines")) {
    map.addSource("item-lines", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addLayer({
      id: "item-lines-layer",
      type: "line",
      source: "item-lines",
      paint: { "line-color": ["get", "color"], "line-width": 3 },
    });
  }

  if (!map.getSource("item-polygons")) {
    map.addSource("item-polygons", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addLayer({
      id: "item-polygons-fill",
      type: "fill",
      source: "item-polygons",
      paint: { "fill-color": ["get", "color"], "fill-opacity": 0.25 },
    });
    map.addLayer({
      id: "item-polygons-outline",
      type: "line",
      source: "item-polygons",
      paint: { "line-color": ["get", "color"], "line-width": 2 },
    });
  }

  // Perimeter above the item shapes, below the draw preview: the shape under
  // the cursor should never be hidden by a frame.
  ensurePerimeterLayers(map);

  if (!map.getSource("draw-preview")) {
    map.addSource("draw-preview", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addLayer({
      id: "draw-preview-layer",
      type: "line",
      source: "draw-preview",
      paint: {
        "line-color": "#111",
        "line-width": 2,
        "line-dasharray": [2, 2],
      },
    });
  }
}
const UNASSIGNED_COLOR = "#737373";


/** Types whose whole point is a URL, so the field is shown prominently. */
const URL_FIRST_TYPES = new Set(["link", "video"]);

/** Types where a picture illustrates the item rather than being the item. */
const COVER_IMAGE_TYPES = new Set([
  "text",
  "document",
  // A sensory item is words plus, at best, a picture of whatever produced the
  // smell or the surface - the photograph illustrates it rather than being it.
  "sound",
  "smell",
  "touch",
]);

/** Types whose substance is a recording. */
const AUDIO_TYPES = new Set(["sound"]);

/** Whether a type offers a picture at all - as the item, or as a cover. */
function showsImage(type: string) {
  return type === "image" || type === "composite" || COVER_IMAGE_TYPES.has(type);
}

/**
 * Types that are nothing without the file. An image item with no image is an
 * empty record that still takes up a pin on the map, so the form refuses to
 * make one. Everywhere else the file illustrates something that stands on its
 * own - a note, a citation - and withholding the button would be wrong.
 */
function requiresImage(type: string) {
  return type === "image";
}

/**
 * The field that carries each type's substance, where that substance is an
 * upload or a link rather than words. It is asked for directly under the
 * title: those two together are the item, and the fields below them -
 * caption, attribution, tags, date, layer - all describe something that has
 * to exist first.
 *
 * Interview is deliberately absent. Its substance is as often a transcript
 * typed into the body as it is a recording, so its file stays down with the
 * optional fields rather than opening the form with a demand.
 *
 * A cover image is never a substance - it illustrates a note or a citation
 * that stands perfectly well without it - so on sound, smell, touch, text
 * and document it stays below even though those types' own file has moved
 * up.
 */
const PRIMARY_FIELD: Record<string, "image" | "audio" | "media" | "url"> = {
  image: "image",
  // Mixed, but the picture is what a composite is usually built around, and
  // it is the one field that can also place the item.
  composite: "image",
  sound: "audio",
  document: "media",
  link: "url",
  video: "url",
};

function bodyLabelFor(type: string) {
  return TYPE_OPTIONS.find((t) => t.value === type)?.bodyLabel ?? "Notes";
}

/** The same field named as a noun, for a heading or a button. */
function bodyNameFor(type: string) {
  return TYPE_OPTIONS.find((t) => t.value === type)?.textLabel ?? "Notes";
}


// A link's other end, resolved against the live items. Soft-deleted items
// drop out here rather than rendering as a dead entry; restoring one brings
// its links back with it.
function linkedItemsFor(itemId: string, links: ItemLink[], items: Item[]) {
  return links
    .filter((l) => l.item_a === itemId || l.item_b === itemId)
    .map((l) => ({
      link: l,
      other: items.find(
        (i) => i.id === (l.item_a === itemId ? l.item_b : l.item_a)
      ),
    }))
    .filter((x): x is { link: ItemLink; other: Item } => Boolean(x.other));
}

function centroid(geometry: Geometry): [number, number] {
  if (geometry.type === "Point") return geometry.coordinates;
  const ring =
    geometry.type === "LineString"
      ? geometry.coordinates
      : geometry.coordinates[0];
  const sum = ring.reduce<[number, number]>(
    (acc, [lng, lat]) => [acc[0] + lng, acc[1] + lat],
    [0, 0]
  );
  return [sum[0] / ring.length, sum[1] / ring.length];
}

type DrawMode = "point" | "line" | "polygon" | null;

/**
 * Items describing the same place from different layers sit at the same
 * coordinates, and a marker carries no offset - so they land exactly on top of
 * each other and only the top one can be clicked.
 *
 * Coincidence is judged geographically, not in screen pixels: the case this
 * exists for is deliberate (three views of one doorway), and those items are
 * within a metre of each other at every zoom. Judging it by pixels would
 * instead catch every unrelated item that happens to overlap when zoomed out,
 * which is clustering - a different feature - and would make markers change
 * shape as you zoom.
 */
const STACK_PRECISION = 5; // ~1m at these latitudes

function stackedItemIds(items: Item[]): Set<string> {
  const byPlace = new Map<string, string[]>();
  for (const item of items) {
    if (item.geometry?.type !== "Point") continue;
    const [lng, lat] = item.geometry.coordinates;
    const key = `${lng.toFixed(STACK_PRECISION)},${lat.toFixed(STACK_PRECISION)}`;
    byPlace.set(key, [...(byPlace.get(key) ?? []), item.id]);
  }
  const stacked = new Set<string>();
  for (const ids of byPlace.values()) {
    if (ids.length > 1) for (const id of ids) stacked.add(id);
  }
  return stacked;
}

/**
 * A cross reads as a distinct mark at each 15 degrees, but it has four-fold
 * symmetry - at 90 degrees it is back where it started. So the angles wrap
 * after six layers, and layer colour, not angle, is what ultimately tells two
 * marks apart. Angle is keyed to the layer's own position in the list so a
 * layer's mark never changes when an unrelated layer is added.
 */
const STACK_ANGLE_STEP = 15;
const STACK_DISTINCT_ANGLES = 90 / STACK_ANGLE_STEP;

/**
 * How sure we are of where this point is, said in its shape.
 *
 *   filled circle  a photograph's own GPS put it here, within a few metres
 *   hollow circle  it came from such a photograph and was then moved
 *   square         placed by hand, or a photograph that carried no GPS
 *
 * The hollow circle is the useful one: it says the picture is still evidence
 * while the position is now someone's judgement, which is exactly the state a
 * lot of this material ends up in. A blank would have lost that.
 *
 * Unknown draws as a square. Every item made before this was recorded has no
 * answer, and claiming a precision nobody can vouch for is the worse mistake.
 *
 * Stacking overrides all three: a cross means "several things are recorded
 * here", which is about being able to reach them at all, and that has to win.
 */
function paintMarker(
  el: HTMLElement,
  opts: {
    stacked: boolean;
    color: string;
    angle: number;
    located: string | null;
  }
) {
  const { stacked, color, angle, located } = opts;
  if (!stacked) {
    el.replaceChildren();
    // Shared with the published view, so a shape cannot come to mean one
    // thing in the editor and another to a reader.
    const mark = markStyle(located, color);
    el.style.width = `${mark.size}px`;
    el.style.height = `${mark.size}px`;
    el.style.borderRadius = mark.borderRadius;
    el.style.border = mark.border;
    el.style.background = mark.background;
    el.style.boxShadow = "0 0 0 1px rgba(0,0,0,0.3)";
    return;
  }

  el.style.width = "22px";
  el.style.height = "22px";
  el.style.borderRadius = "0";
  el.style.border = "none";
  el.style.background = "transparent";
  el.style.boxShadow = "none";

  // The white pass underneath is the same halo the circle gets from its
  // border - without it a dark mark disappears against a dark base map.
  const svg = `<svg viewBox="0 0 22 22" width="22" height="22" style="transform:rotate(${angle}deg);display:block">
    <g stroke-linecap="round">
      <path d="M11 3v16M3 11h16" stroke="white" stroke-width="6"/>
      <path d="M11 3v16M3 11h16" stroke="${color}" stroke-width="3.5"/>
    </g>
  </svg>`;
  if (el.dataset.mark !== svg) {
    el.innerHTML = svg;
    el.dataset.mark = svg;
  }
}

export function MapEditor({
  project,
  layers,
  items,
  deletedItems,
  links,
  memberNames,
  originalPoints,
  currentUserId,
  createLayerAction,
  deleteLayerAction,
  updateLayerAction,
  updateBaseMapStyleAction,
  createItemAction,
  deleteItemAction,
  restoreItemAction,
  purgeItemAction,
  updateItemLayerAction,
  updateItemUrlAction,
  updateItemTitleAction,
  updateItemBodyAction,
  updateItemCategoryAction,
  updateItemTagsAction,
  updateItemGeometryAction,
  placeAtPhotoLocationAction,
  placeUnplacedItemAction,
  restateCoordinateAction,
  unplaceItemAction,
  createItemLinkAction,
  deleteItemLinkAction,
  setBaseMapAction,
  clearBaseMapAction,
}: {
  project: Project;
  layers: Layer[];
  items: Item[];
  deletedItems: (Item & { deleted_at: string | null })[];
  links: ItemLink[];
  memberNames: Record<string, string>;
  /** [lng, lat] of each moved point before its first move. */
  originalPoints: Record<string, [number, number]>;
  currentUserId: string;
  createLayerAction: BoundAction;
  deleteLayerAction: (layerId: string) => Promise<ActionResult>;
  updateBaseMapStyleAction: (styleId: string) => Promise<ActionResult>;
  updateLayerAction: (
    layerId: string,
    name: string,
    color: string
  ) => Promise<ActionResult>;
  createItemAction: BoundAction;
  deleteItemAction: (itemId: string) => Promise<ActionResult>;
  restoreItemAction: (itemId: string) => Promise<ActionResult>;
  purgeItemAction: (itemId: string) => Promise<ActionResult>;
  updateItemLayerAction: (
    itemId: string,
    layerId: string | null
  ) => Promise<ActionResult>;
  updateItemUrlAction: (itemId: string, url: string) => Promise<ActionResult>;
  updateItemTitleAction: (
    itemId: string,
    title: string
  ) => Promise<ActionResult>;
  updateItemBodyAction: (
    itemId: string,
    body: string
  ) => Promise<ActionResult>;
  updateItemCategoryAction: (
    itemId: string,
    category: string | null
  ) => Promise<ActionResult>;
  updateItemTagsAction: (
    itemId: string,
    tags: string[]
  ) => Promise<ActionResult>;
  updateItemGeometryAction: (
    itemId: string,
    lng: number,
    lat: number
  ) => Promise<ActionResult>;
  placeAtPhotoLocationAction: (
    itemId: string,
    lng: number,
    lat: number
  ) => Promise<ActionResult>;
  placeUnplacedItemAction: (
    itemId: string,
    lng: number,
    lat: number,
    claim: "surveyed" | "about"
  ) => Promise<ActionResult>;
  restateCoordinateAction: (
    itemId: string,
    lng: number,
    lat: number,
    claim: "surveyed" | "about"
  ) => Promise<ActionResult>;
  unplaceItemAction: (itemId: string) => Promise<ActionResult>;
  createItemLinkAction: (
    itemId: string,
    otherItemId: string,
    note: string | null
  ) => Promise<ActionResult>;
  deleteItemLinkAction: (linkId: string) => Promise<ActionResult>;
  setBaseMapAction: BoundAction;
  clearBaseMapAction: () => Promise<ActionResult>;
}) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  /**
   * The cluster at the foot of the map: the drawing tools, and the
   * Finish/Cancel row while a shape is being drawn. The margin strip
   * measures it so it can rest just above it, at whatever height it is.
   */
  const bottomToolsRef = useRef<HTMLDivElement | null>(null);
  /** The margin strip itself, so the opening view can come to rest on it. */
  const marginPanelRef = useRef<HTMLDivElement | null>(null);
  /**
   * The project bar, for the same reason as the tools below: on a phone it
   * lies across the head of the left-hand column of gallery cards, and the
   * column is laid out starting underneath it.
   */
  const projectBarRef = useRef<HTMLDivElement | null>(null);
  const markersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  // Set while a drag is in flight so the render effect doesn't yank the
  // marker back to its stored position mid-gesture.
  const draggingRef = useRef(false);
  // The dragend handler is attached once per marker and would otherwise close
  // over the items from that render, so "where did this come from" could be
  // read off a stale snapshot and Undo would restore the wrong position.
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  // Tracks which layers are *hidden* rather than which are shown, so a layer
  // created after mount is visible by default - seeding a "visible" set from
  // `layers` would only run once and leave every new layer switched off.
  const [hiddenLayerIds, setHiddenLayerIds] = useState<Set<string>>(new Set());
  const [activeTags, setActiveTags] = useState<Set<string>>(new Set());
  const [activeTypes, setActiveTypes] = useState<Set<string>>(new Set());
  const [dateFrom, setDateFrom] = useState<string | null>(null);
  const [dateTo, setDateTo] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const [drawMode, setDrawMode] = useState<DrawMode>(null);
  // Composing an item that has no location at all. Not a draw mode: there is
  // nothing to draw, and the map is not involved.
  const [composingSource, setComposingSource] = useState(false);
  const [drawPoints, setDrawPoints] = useState<[number, number][]>([]);
  const [pendingGeometry, setPendingGeometry] = useState<Geometry | null>(
    null
  );
  /**
   * The device's own reading for the point being composed, when it was tight
   * enough to count as one. Cleared with the form, so a reading never
   * survives into an item it did not place.
   */
  const [deviceCoords, setDeviceCoords] = useState<[number, number] | null>(
    null
  );
  /** Said once, under the toolbar, when a fix was too loose to be a claim. */
  const [looseFix, setLooseFix] = useState<number | null>(null);

  // Held as an id and resolved against the current `items` on every render.
  // Storing the object itself would freeze a snapshot: marker click listeners
  // are attached once per marker and would keep handing back the item as it
  // looked when the marker was created, so edits made through the detail
  // panel wouldn't show up on reopening it.
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const selectedItem = items.find((i) => i.id === selectedItemId) ?? null;
  // The point being moved. Asked for from its window, which then has to get
  // out of the way: the map cannot be reached while it is open.
  const [movingItemId, setMovingItemId] = useState<string | null>(null);
  const movingItem = items.find((i) => i.id === movingItemId) ?? null;
  // Below md the side panel cannot stand beside the map - it is 384px wide on
  // a 375px screen - so it becomes a sheet over the map, closed by default.
  //
  // Derived rather than kept in an effect: the panel opens itself whenever it
  // holds something the tap just produced. Without that, selecting a marker or
  // pressing "Here" on a phone looks like it did nothing at all, because the
  // result appears in a panel that is off-screen.
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetShown =
    sheetOpen || Boolean(pendingGeometry || composingSource);
  const [panel, setPanel] = useState<
    "layers" | "items" | "import" | "basemap" | "trash" | null
  >("layers");
  // Seeded from the project so the editor opens on the map the group chose,
  // and so what a visitor sees matches what was arranged here.
  const [mapStyleId, setMapStyleId] = useState(
    project.base_map_style ?? DEFAULT_STYLE_ID
  );
  // Gallery view: items show as thumbnails and their titles run down the
  // margins with leader lines, so the map reads as an annotated plate rather
  // than a set of pins you have to click one at a time.
  //
  // On by default. Nearly everything these groups collect is a photograph,
  // and a map of identical pins says nothing about what was found there -
  // opening on the plate shows the material itself, and the pins are one
  // press away for the moments when the arrangement matters more than the
  // pictures.
  const [previewMode, setPreviewMode] = useState(true);
  // On by default: the perimeter is the project's own extent, and a group that
  // has just defined it should see it without going looking for a switch.
  const [showPerimeter, setShowPerimeter] = useState(true);
  // Bumped whenever setStyle() replaces the whole style, which discards every
  // source and layer we added. Effects that build our own layers depend on it
  // so they re-run and put everything back.
  const [styleEpoch, setStyleEpoch] = useState(0);
  const [styleSaveError, setStyleSaveError] = useState<string | null>(null);

  // Remembers where a dragged item came from so the move can be undone.
  // There's no undo anywhere else in the app, and an accidental drag would
  // otherwise be unrecoverable - nobody records the original coordinates.
  const [lastMove, setLastMove] = useState<{
    itemId: string;
    from: [number, number];
  } | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);

  async function handleMarkerDrop(itemId: string, lng: number, lat: number) {
    const before = itemsRef.current.find((i) => i.id === itemId);
    const from =
      before?.geometry?.type === "Point"
        ? (before.geometry.coordinates as [number, number])
        : null;

    draggingRef.current = false;
    setMoveError(null);

    const result = await updateItemGeometryAction(itemId, lng, lat);
    if (result.error) {
      setMoveError(result.error);
      // Put it back: the save failed, so the stored position is unchanged.
      const marker = markersRef.current.get(itemId);
      if (marker && from) marker.setLngLat(from);
      return;
    }
    if (from) setLastMove({ itemId, from });
  }

  async function undoMove() {
    if (!lastMove) return;
    const { itemId, from } = lastMove;
    setLastMove(null);
    const result = await updateItemGeometryAction(itemId, from[0], from[1]);
    if (result.error) {
      setMoveError(result.error);
      return;
    }
    markersRef.current.get(itemId)?.setLngLat(from);
  }

  async function returnToOriginal(item: Item) {
    const original = originalPoints[item.id];
    if (!original) return;
    setMoveError(null);
    // An ordinary move back to those coordinates: the database recognises
    // them, and restores how the place was known along with them.
    const result = await updateItemGeometryAction(
      item.id,
      original[0],
      original[1]
    );
    if (result.error) {
      setMoveError(result.error);
      return;
    }
    // "Undo" would now mean leaving the original again.
    if (lastMove?.itemId === item.id) setLastMove(null);
    markersRef.current.get(item.id)?.setLngLat(original);
    mapRef.current?.easeTo({ center: original, duration: 600 });
  }

  async function placeAtPhoto(item: Item, point: [number, number]) {
    const result = await placeAtPhotoLocationAction(
      item.id,
      point[0],
      point[1]
    );
    if (result.error) return result.error;
    if (lastMove?.itemId === item.id) setLastMove(null);
    markersRef.current.get(item.id)?.setLngLat(point);
    mapRef.current?.easeTo({ center: point, duration: 600 });
    return null;
  }

  /**
   * An item from the margin given its first coordinate.
   *
   * Nothing to put back if it fails and no marker to move on success - there
   * was no pin until now. The map is sent to the new point so the placement
   * can be seen rather than taken on trust, and the item stays selected.
   */
  async function placeByCoordinate(
    item: Item,
    point: [number, number],
    claim: "surveyed" | "about"
  ) {
    const result = await placeUnplacedItemAction(
      item.id,
      point[0],
      point[1],
      claim
    );
    if (result.error) return result.error;
    mapRef.current?.easeTo({ center: point, zoom: 17, duration: 800 });
    return null;
  }

  /**
   * A stated position corrected.
   *
   * The pin moves under the existing marker rather than waiting for the
   * refresh, so the correction can be checked against the street it was
   * supposed to be on. Any pending "Undo move" is dropped: it would now mean
   * undoing to a position that this correction has superseded, which is not
   * what the word promises.
   */
  async function restateCoordinate(
    item: Item,
    point: [number, number],
    claim: "surveyed" | "about"
  ) {
    const result = await restateCoordinateAction(
      item.id,
      point[0],
      point[1],
      claim
    );
    if (result.error) return result.error;
    if (lastMove?.itemId === item.id) setLastMove(null);
    markersRef.current.get(item.id)?.setLngLat(point);
    mapRef.current?.easeTo({ center: point, zoom: 17, duration: 800 });
    return null;
  }

  /**
   * A position withdrawn.
   *
   * The pin is taken off here rather than left to the refresh, because a mark
   * still standing on the map after the location was removed is the one piece
   * of feedback that would say the opposite of what happened. The panel stays
   * open on the item, where it now offers the typing box again.
   */
  async function unplace(item: Item) {
    setMoveError(null);
    const result = await unplaceItemAction(item.id);
    if (result.error) {
      setMoveError(result.error);
      return;
    }
    if (lastMove?.itemId === item.id) setLastMove(null);
    markersRef.current.get(item.id)?.remove();
    markersRef.current.delete(item.id);
  }

  const layerColor = (layerId: string | null) =>
    layers.find((l) => l.id === layerId)?.color || UNASSIGNED_COLOR;

  // Rotation is per layer, so the same layer always tilts its mark the same
  // way across every stacked place on the map.
  const layerAngle = (layerId: string | null) => {
    const index = layers.findIndex((l) => l.id === layerId);
    if (index < 0) return 0;
    return (index % STACK_DISTINCT_ANGLES) * STACK_ANGLE_STEP;
  };

  // Everything currently passing the layer, tag, date and search filters.
  // Declared here because the map effects below read it, not just the panels.
  const visibleItems = items.filter((i) =>
    isVisible(
      i,
      hiddenLayerIds,
      activeTags,
      activeTypes,
      dateFrom,
      dateTo,
      query
    )
  );

  // Initialize map once.
  useEffect(() => {
    if (!mapContainer.current || mapRef.current) return;

    // Turbopack doesn't correctly bundle MapLibre's internal worker script,
    // which silently breaks all GeoJSON-backed rendering (lines/polygons) -
    // point markers still work since they're plain DOM elements that never
    // touch the worker. Point at MapLibre's prebuilt worker bundle served as
    // a static file instead (both maplibre-gl-worker.mjs and the
    // maplibre-gl-shared.mjs it imports live in public/, copied from
    // node_modules/maplibre-gl/dist/ - re-copy both after any maplibre-gl
    // version upgrade).
    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
    ensureRtlTextSupport();

    const initial = findStyle(mapStyleId);
    // Open on the project's own extent. The perimeter already works this out,
    // and it carries a margin, so the material sits inside the frame instead
    // of touching its edges. A project with nothing in it yet has no extent to
    // fit, and opens on the city the course works in.
    const opening = projectPerimeter(surveyedGeometries(items));
    const map = new maplibregl.Map({
      container: mapContainer.current,
      // Collapsed to a single button. Expanded, the attribution wraps to two
      // lines on a phone, spans the full width and sits on top of the
      // toolbar - measured at 375px, 64px of a 812px screen. Compact keeps
      // the credit one tap away, which is what the licence asks for.
      attributionControl: { compact: true },
      style: initial.kind === "vector" ? initial.url : buildRasterStyle(initial),
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      ...(opening
        ? {
            bounds: [
              opening[0][0],
              opening[0][1],
              opening[2][0],
              opening[2][1],
            ] as [number, number, number, number],
            // A single item, or several at one address, gives a box a few
            // metres across - close enough to be inside a building. Stop at
            // street level.
            fitBoundsOptions: { padding: 24, maxZoom: 17 },
          }
        : {}),
    });
    map.addControl(new maplibregl.NavigationControl(), "top-right");
    mapRef.current = map;
    const markers = markersRef.current;

    return () => {
      map.remove();
      mapRef.current = null;
      // map.remove() destroys the markers' DOM along with the map, but the
      // ref would still hold them. The marker effect treats a cache hit as
      // "already on the map" and skips addTo(), so leaving stale entries here
      // means every existing item silently fails to render on the next map -
      // in dev that's StrictMode's remount, in production it's navigating
      // away and back. Only items created after that point would appear.
      markers.clear();
    };
    // Only the style picked at mount matters here - later changes go
    // through the dedicated setTiles() effect below, not a re-init.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Swap the base map when the user picks a different style.
  //
  // Raster -> raster rebuilds just the `base` source rather than calling
  // setTiles(), because setTiles only replaces tile URLs - `maxzoom` keeps
  // whatever the style at mount declared. That left Terrain asking
  // opentopomap for z18-22 tiles it doesn't serve, and the map went blank
  // past z17 instead of overzooming what it had. There's no public setter for
  // maxzoom, so the source is recreated and re-inserted underneath our own
  // layers.
  //
  // Anything involving a vector style needs a full setStyle(), since a vector
  // style is a whole document, not a tile URL. That discards every source and
  // layer we added, so styleEpoch is bumped once the new style settles and
  // the effects that build our layers put them back.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const style = findStyle(mapStyleId);

    const apply = () => {
      const baseSource = map.getSource("base") as
        | maplibregl.RasterTileSource
        | undefined;
      // Our raster styles are the only ones that create a `base` source, so
      // its absence means a vector style is currently loaded.
      const onRaster = Boolean(baseSource);

      if (style.kind === "vector") {
        map.setStyle(style.url);
        map.once("idle", () => setStyleEpoch((e) => e + 1));
        return;
      }

      if (!onRaster) {
        // Coming back from a vector style: same full replacement.
        map.setStyle(buildRasterStyle(style));
        map.once("idle", () => setStyleEpoch((e) => e + 1));
        return;
      }

      // Already showing this exact raster style (the mount case).
      if (baseSource?.tiles?.[0] === style.tiles[0]) return;

      if (map.getLayer("base")) map.removeLayer("base");
      if (map.getSource("base")) map.removeSource("base");

      map.addSource("base", {
        type: "raster",
        tiles: style.tiles,
        tileSize: 256,
        maxzoom: style.maxzoom,
        attribution: RASTER_ATTRIBUTION,
      });

      const firstOtherLayer = map.getStyle().layers.find((l) => l.id !== "base");
      map.addLayer(
        { id: "base", type: "raster", source: "base" },
        firstOtherLayer?.id
      );
    };

    return whenStyleReady(map, apply);
  }, [mapStyleId]);

  // Custom base-map image overlay.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applyOverlay = () => {
      if (map.getLayer("base-map-overlay")) map.removeLayer("base-map-overlay");
      if (map.getSource("base-map-overlay")) map.removeSource("base-map-overlay");

      if (!project.base_map_image_url || !project.base_map_bounds) return;

      const [[north, west], [south, east]] = project.base_map_bounds;
      map.addSource("base-map-overlay", {
        type: "image",
        url: mediaSrc(project.base_map_image_url),
        coordinates: [
          [west, north],
          [east, north],
          [east, south],
          [west, south],
        ],
      });
      // Insert *below* the item shape layers. addLayer() appends to the top of
      // the stack by default, so re-applying an overlay on an already-open map
      // would otherwise paint it over every line and polygon item.
      ensureShapeLayers(map);
      map.addLayer(
        {
          id: "base-map-overlay",
          type: "raster",
          source: "base-map-overlay",
          paint: { "raster-opacity": 0.85 },
        },
        "item-lines-layer"
      );
    };

    return whenStyleReady(map, applyOverlay);
  }, [project.base_map_image_url, project.base_map_bounds, styleEpoch]);

  // Set up shape sources/layers. Re-runs after a style swap, which discards
  // them along with everything else the old style owned.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    return whenStyleReady(map, () => ensureShapeLayers(map));
  }, [styleEpoch]);

  // Click-to-place / draw-vertex handling.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const handleClick = (e: maplibregl.MapMouseEvent) => {
      if (drawMode === "point") {
        setPendingGeometry({
          type: "Point",
          coordinates: [e.lngLat.lng, e.lngLat.lat],
        });
        setDrawMode(null);
      } else if (drawMode === "line" || drawMode === "polygon") {
        setDrawPoints((prev) => [...prev, [e.lngLat.lng, e.lngLat.lat]]);
      } else {
        // Clicking bare map puts the open item away, the way clicking outside
        // anything does everywhere else.
        //
        // Which features are under the cursor is asked directly rather than
        // left to handler ordering: a line or polygon click also reaches this
        // listener, and whether it or the layer's own handler runs first is not
        // something MapLibre promises. Markers need no such care - they are
        // DOM siblings of the canvas, so a click on one never reaches the map.
        //
        // The perimeter is deliberately not in this list. It is an annotation
        // over the map, not a thing to select, so clicking it should put the
        // open item away like any other empty ground.
        const shapeLayers = [
          "item-lines-layer",
          "item-polygons-fill",
        ].filter((id) => map.getLayer(id));

        const onShape =
          shapeLayers.length > 0 &&
          map.queryRenderedFeatures(e.point, { layers: shapeLayers }).length > 0;

        if (!onShape) setSelectedItemId(null);
      }
    };

    map.on("click", handleClick);
    return () => {
      map.off("click", handleClick);
    };
  }, [drawMode]);

  // Feature click handlers for line/polygon items (set up once shapes exist).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const onFeatureClick = (
      e: maplibregl.MapLayerMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }
    ) => {
      const id = e.features?.[0]?.properties?.id;
      if (typeof id === "string") setSelectedItemId(id);
    };

    const showPointer = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const clearPointer = () => {
      map.getCanvas().style.cursor = "";
    };

    const attach = () => {
      ensureShapeLayers(map);
      map.on("click", "item-lines-layer", onFeatureClick);
      map.on("click", "item-polygons-fill", onFeatureClick);
      map.on("mouseenter", "item-lines-layer", showPointer);
      map.on("mouseleave", "item-lines-layer", clearPointer);
      map.on("mouseenter", "item-polygons-fill", showPointer);
      map.on("mouseleave", "item-polygons-fill", clearPointer);
    };

    const stopWaiting = whenStyleReady(map, attach);

    return () => {
      stopWaiting();
      map.off("click", "item-lines-layer", onFeatureClick);
      map.off("click", "item-polygons-fill", onFeatureClick);
      map.off("mouseenter", "item-lines-layer", showPointer);
      map.off("mouseleave", "item-lines-layer", clearPointer);
      map.off("mouseenter", "item-polygons-fill", showPointer);
      map.off("mouseleave", "item-polygons-fill", clearPointer);
    };
    // Runs once: the handlers only close over setState, never over `items`,
    // so there's nothing to re-bind when items change (and re-running would
    // re-register the hover handlers on every edit).
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (map) {
      map.getCanvas().style.cursor = drawMode ? "crosshair" : "";
    }
  }, [drawMode]);

  // Draw-in-progress / pending-item preview. Stays visible continuously
  // from the first click through to the item actually being created -
  // otherwise the shape flashes away the instant "Finish" is clicked (drawing
  // state clears) and only reappears once the new item round-trips through
  // the database, which reads as a glitch.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    let previewCoords: [number, number][] | null = null;
    if (pendingGeometry?.type === "LineString") {
      previewCoords = pendingGeometry.coordinates;
    } else if (pendingGeometry?.type === "Polygon") {
      previewCoords = pendingGeometry.coordinates[0];
    } else if (drawPoints.length > 1) {
      previewCoords = drawPoints;
    }

    const update = () => {
      ensureShapeLayers(map);
      const source = map.getSource("draw-preview") as maplibregl.GeoJSONSource;
      source.setData({
        type: "FeatureCollection",
        features: previewCoords
          ? [
              {
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: previewCoords },
              },
            ]
          : [],
      });
    };

    return whenStyleReady(map, update);
  }, [drawPoints, pendingGeometry, styleEpoch]);

  // Render point-item markers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const pointItems = items.filter(
      (i): i is Item & { geometry: { type: "Point"; coordinates: [number, number] } } =>
        i.geometry?.type === "Point"
    );
    // Judged across all point items, not just visible ones, so a mark does not
    // change shape when a filter hides the item it was sharing a spot with.
    const stacked = stackedItemIds(pointItems);
    const existingIds = new Set(pointItems.map((i) => i.id));
    for (const [id, marker] of markersRef.current) {
      if (!existingIds.has(id)) {
        marker.remove();
        markersRef.current.delete(id);
      }
    }

    for (const item of pointItems) {
      const visible = isVisible(item, hiddenLayerIds, activeTags, activeTypes, dateFrom, dateTo, query);
      let marker = markersRef.current.get(item.id);

      if (!marker) {
        const el = document.createElement("button");
        el.type = "button";
        el.style.cursor = "pointer";
        // Capturing the id (stable) rather than the item object (a per-render
        // snapshot) keeps this listener correct for the marker's whole life -
        // it's attached once, on creation, and never re-bound.
        const itemId = item.id;
        el.addEventListener("click", (ev) => {
          ev.stopPropagation();
          setSelectedItemId(itemId);
        });

        marker = new maplibregl.Marker({ element: el, draggable: true })
          .setLngLat(item.geometry.coordinates)
          .addTo(map);

        marker.on("dragstart", () => {
          draggingRef.current = true;
        });
        marker.on("dragend", () => {
          const { lng, lat } = marker!.getLngLat();
          void handleMarkerDrop(itemId, lng, lat);
        });

        markersRef.current.set(item.id, marker);
      }

      const el = marker.getElement();
      paintMarker(el, {
        stacked: stacked.has(item.id),
        color: layerColor(item.layer_id),
        angle: layerAngle(item.layer_id),
        located: item.located_by,
      });
      el.style.display = visible ? "block" : "none";

      // Only the item being moved can be dragged. Leaving every marker
      // draggable makes it far too easy to nudge someone else's item while
      // panning, and a moved item has no trace of where it used to be.
      const moving = item.id === movingItemId;
      const marked = moving || item.id === selectedItemId;
      marker.setDraggable(moving);
      el.style.cursor = moving ? "move" : "pointer";
      el.style.outline = marked ? "2px solid #111" : "";
      el.style.outlineOffset = marked ? "2px" : "";

      // Keep the marker in step with the stored position: after a drag the
      // server round-trip returns fresh coordinates, and on a failed save
      // this snaps it back to where it actually still is.
      if (!marker.isDraggable() || !draggingRef.current) {
        const [lng, lat] = item.geometry.coordinates;
        const at = marker.getLngLat();
        if (at.lng !== lng || at.lat !== lat) marker.setLngLat([lng, lat]);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, hiddenLayerIds, activeTags, activeTypes, dateFrom, dateTo, query, layers, selectedItemId, movingItemId, previewMode]);

  // The project perimeter, drawn from every item rather than the filtered set:
  // it is the extent of the project, not of whatever the filters leave showing.
  // Hiding a layer should not shrink the study area.
  const perimeter = showPerimeter
    ? projectPerimeter(surveyedGeometries(items))
    : null;

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const update = () => {
      ensureShapeLayers(map);
      const source = map.getSource(
        "project-perimeter"
      ) as maplibregl.GeoJSONSource | undefined;
      if (!source) return;
      source.setData(perimeterFeatures(perimeter, project.name));
    };

    return whenStyleReady(map, update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [perimeter && perimeter.flat().join(","), project.name, styleEpoch]);

  // Gallery cards, laid out by the shared hook so the published view and this
  // one cannot drift apart.
  const galleryEntries: GalleryEntry[] = visibleItems
    // A gallery card is a leader line back to a point on the map. An item
    // with no location has no point to lead back to, so it sits this view
    // out; the margin column is where it appears instead.
    .filter((item) => item.geometry !== null)
    .map((item) => ({
      id: item.id,
      title: item.title || "Untitled",
      type: item.type,
      image: galleryImage(item.media),
      color: layerColor(item.layer_id),
      lngLat: centroid(item.geometry!),
    }));
  // Both pieces of chrome that reach the left-hand column. The bar takes the
  // head of it and the drawing tools the foot, and a card under either one is
  // covered and unclickable - the tap lands on the chrome.
  const labels = useMarginLabels(mapRef, galleryEntries, previewMode, [
    projectBarRef,
    bottomToolsRef,
  ]);

  // Sources with no location, stacked in the margin outside the perimeter's
  // bottom edge. Entry order, because the order a group gathered its
  // reading is itself part of the record.
  const marginEntries: MarginEntry[] = visibleItems
    .filter((item) => item.geometry === null)
    .map((item) => ({
      id: item.id,
      // A note whose name is its first sentence, rather than a strip of
      // identical "Untitled" marks. This material is the most likely in the
      // project to have been written straight into the text with no title at
      // all - it is the material that has no photograph to name it either.
      title: displayTitle(item),
      color: layerColor(item.layer_id),
    }));

  // Pinned to the perimeter's edge whether or not the perimeter is drawn:
  // hiding the outline is a display preference, and it should not take the
  // sources off the screen with it.
  const sheet = projectPerimeter(surveyedGeometries(items));
  const marginBox = useMarginColumn(
    mapRef,
    marginEntries,
    sheet,
    bottomToolsRef
  );
  // And the sheet settles onto the strip as the project opens, so the two
  // read as one page instead of as a frame with a panel under it.
  useSheetAboveMargin(mapRef, sheet, marginBox, marginPanelRef);

  // Render line/polygon items.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const update = () => {
      ensureShapeLayers(map);
      const lineSource = map.getSource("item-lines") as maplibregl.GeoJSONSource;
      const polySource = map.getSource("item-polygons") as maplibregl.GeoJSONSource;

      const lineFeatures: GeoJSON.Feature[] = [];
      const polyFeatures: GeoJSON.Feature[] = [];

      for (const item of items) {
        const visible = isVisible(item, hiddenLayerIds, activeTags, activeTypes, dateFrom, dateTo, query);
        if (!visible) continue;

        const geometry = item.geometry;
        if (!geometry) continue;

        const color = layerColor(item.layer_id);
        if (geometry.type === "LineString") {
          lineFeatures.push({
            type: "Feature",
            properties: { id: item.id, color },
            geometry,
          });
        } else if (geometry.type === "Polygon") {
          polyFeatures.push({
            type: "Feature",
            properties: { id: item.id, color },
            geometry,
          });
        }
      }

      lineSource.setData({ type: "FeatureCollection", features: lineFeatures });
      polySource.setData({ type: "FeatureCollection", features: polyFeatures });
    };

    return whenStyleReady(map, update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, hiddenLayerIds, activeTags, activeTypes, dateFrom, dateTo, query, layers, styleEpoch]);

  // Marker for a pending new Point item.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pendingGeometry || pendingGeometry.type !== "Point") return;

    const el = document.createElement("div");
    el.style.width = "16px";
    el.style.height = "16px";
    el.style.borderRadius = "50%";
    el.style.border = "2px dashed #111";
    el.style.background = "rgba(0,0,0,0.1)";

    const marker = new maplibregl.Marker({ element: el })
      .setLngLat(pendingGeometry.coordinates)
      .addTo(map);

    return () => {
      marker.remove();
    };
  }, [pendingGeometry]);

  function toggleLayer(id: string) {
    setHiddenLayerIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // Select an item and bring it into view - used by search results and by
  // following a link, where the target is often off-screen.
  function focusPoint(item: Item) {
    if (item.geometry) {
      mapRef.current?.easeTo({ center: centroid(item.geometry), duration: 600 });
    }
  }

  function focusItem(item: Item) {
    setSelectedItemId(item.id);
    // An item in the margin column is always on screen already - it is
    // pinned to the perimeter's corner, not to the ground - so there is
    // nowhere to move the camera to.
    focusPoint(item);
  }

  function toggleType(type: string) {
    setActiveTypes((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }

  function toggleTag(tag: string) {
    setActiveTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  }

  /**
   * Opens the new-item form on the spot the device reports.
   *
   * A loose fix is not thrown away. Someone indoors, or in a street the
   * satellites cannot see into, still gets taken to roughly the right place,
   * which beats scrolling across a city - it simply arrives as a point they
   * placed, and the form asks what it means as usual. Only a tight reading
   * is recorded as a measurement.
   */
  function useFix(fix: Fix) {
    const map = mapRef.current;
    setDrawMode(null);
    setComposingSource(false);
    setDrawPoints([]);
    setPendingGeometry({ type: "Point", coordinates: fix.coordinates });
    setDeviceCoords(fix.measured ? fix.coordinates : null);
    setLooseFix(fix.measured ? null : fix.accuracy);
    // Never zoom out. A group working at street level has chosen that scale,
    // and the fix is a point on it, not a reason to leave.
    map?.easeTo({
      center: fix.coordinates,
      zoom: Math.max(map.getZoom(), 16),
      duration: 600,
    });
  }

  const { locate, locating, error: hereError, clearError } = useHere(useFix);

  function toggleDrawMode(mode: DrawMode) {
    if (drawMode === mode) {
      setDrawMode(null);
      setDrawPoints([]);
    } else {
      setDrawMode(mode);
      setDrawPoints([]);
    }
  }

  function finishDrawing() {
    if (drawMode === "line" && drawPoints.length >= 2) {
      setPendingGeometry({ type: "LineString", coordinates: drawPoints });
    } else if (drawMode === "polygon" && drawPoints.length >= 3) {
      setPendingGeometry({
        type: "Polygon",
        coordinates: [[...drawPoints, drawPoints[0]]],
      });
    }
    setDrawMode(null);
    setDrawPoints([]);
  }

  const minPointsMet =
    (drawMode === "line" && drawPoints.length >= 2) ||
    (drawMode === "polygon" && drawPoints.length >= 3);

  return (
    // dvh, not vh: on a phone 100vh counts the space under the browser's own
    // chrome, which would put the toolbar below the visible edge.
    <div className="relative flex h-dvh w-full">
      <div className="relative flex-1">
        <div ref={mapContainer} className="h-full w-full" />

        {/* The way back to the panel once it has been closed. Top right
            because the project chip holds the top left and the drawing tools
            hold the bottom; on a 375px screen those are the only two edges
            already spoken for. */}
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          className="press absolute right-3 top-3 z-20 rounded-md border border-rule bg-card px-3 py-2 text-[13px] md:hidden"
        >
          Panel
        </button>

        {previewMode && (
          <MarginLabels labels={labels} onSelect={setSelectedItemId} />
        )}

        <MarginColumn
          box={marginBox}
          entries={marginEntries}
          selectedId={selectedItemId}
          onSelect={setSelectedItemId}
          boardHref={`/projects/${project.id}/board`}
          panelRef={marginPanelRef}
        />

        {/* Right-bounded below md, short of the Panel button, so that the
            rows scroll sideways within those bounds instead of running off
            the edge of the screen. */}
        <ProjectBar
          ref={projectBarRef}
          project={project}
          view="map"
          className="absolute left-3 top-3 rounded-md border border-rule max-md:right-20"
        >
          <button
            onClick={() => setPreviewMode((p) => !p)}
            aria-pressed={previewMode}
            title="Show items as thumbnails with their titles in the margins"
            className={`press rounded-lg border px-2 py-1 text-[13px] font-medium ${
              previewMode
                ? "border-ink bg-ink text-white"
                : "border-rule text-ink-secondary hover:bg-ink/[0.06]"
            }`}
          >
            Gallery
          </button>

          <select
            value={mapStyleId}
            onChange={(e) => {
              const next = e.target.value;
              // Switch immediately, then record it. The map is the feedback,
              // so it should not wait on a round trip; if the save fails the
              // choice is simply not remembered for the published view, which
              // the notice below says.
              setMapStyleId(next);
              void updateBaseMapStyleAction(next).then((result) => {
                setStyleSaveError(result?.error ?? null);
              });
            }}
            aria-label="Base map style"
            // Capped on a phone: it is the widest thing in the row and the
            // least often reached for, so it is the one that gives way.
            className="rounded-lg border border-rule bg-card px-2 py-1 text-[13px] outline-none focus:border-ink-muted max-md:max-w-[6.5rem]"
          >
            {MAP_STYLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          {styleSaveError && (
            <span className="text-[11px] text-red-600">
              Shown here, but not saved for the published view.
            </span>
          )}
        </ProjectBar>

        {/* Bounded on the right as well, so that on a narrow screen the row of
            drawing tools scrolls sideways within the viewport instead of
            running off the edge of it.

            Transparent to clicks, with the boxes inside it taking them back:
            the strip now reaches the full width of the map, and without this
            it would swallow every click along the bottom of the canvas -
            including the one that places a point there. */}
        <div
          ref={bottomToolsRef}
          className="absolute bottom-3 left-3 right-3 z-10 flex flex-col items-start gap-2 pointer-events-none max-md:bottom-12 [&>*]:pointer-events-auto"
        >
          {movingItem && !selectedItem && (
            <div className="step-forward flex max-w-full flex-wrap items-center gap-2 rounded-md border border-rule bg-card p-1.5 pl-3">
              <p className="min-w-0 text-[13px]">
                Drag the marked point to move{" "}
                <bdi className="font-medium">
                  {movingItem.title || "Untitled"}
                </bdi>
              </p>
              {lastMove?.itemId === movingItem.id && (
                <button
                  type="button"
                  onClick={undoMove}
                  className="press rounded-xl px-3 py-1.5 text-[13px] text-ink-secondary underline hover:text-ink"
                >
                  Undo move
                </button>
              )}
              <button
                type="button"
                onClick={() => setMovingItemId(null)}
                className="press rounded-xl bg-ink px-3.5 py-1.5 text-[13px] font-medium text-white"
              >
                Done
              </button>
              {moveError && (
                <p role="alert" className="w-full text-[12px] text-red-600">
                  {moveError}
                </p>
              )}
            </div>
          )}

          {/* Finish/Cancel appear above the tools, anchored to them, so the
              choice shows up next to the thing that raised it. */}
          {(drawMode === "line" || drawMode === "polygon") &&
            drawPoints.length > 0 && (
              <div className="step-forward flex items-center gap-2 rounded-md border border-rule bg-card p-1.5">
                <button
                  onClick={finishDrawing}
                  disabled={!minPointsMet}
                  className="press rounded-xl bg-ink px-3.5 py-1.5 text-[13px] font-medium text-white disabled:opacity-35"
                >
                  Finish
                  <span className="ml-1.5 tabular-nums opacity-60">
                    {drawPoints.length}
                  </span>
                </button>
                <button
                  onClick={() => toggleDrawMode(drawMode)}
                  className="press rounded-xl px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink"
                >
                  Cancel
                </button>
              </div>
            )}

          {/* One segmented control rather than four separate pills: they're
              mutually exclusive answers to the same question, "where does
              this go?".

              The order is by use, not by geometry. Point and No place are
              how material is filed - a photograph at a spot, a source at
              none - and between them they take nearly every item a group
              adds. Line and Region are for drawing a route or an area, which
              a group does a few times a semester. The rule separates the two
              jobs, so the pair reached for constantly sits first and the
              reader is not made to walk past the rare tools to find them. */}
          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-rule bg-card p-1.5">
            <DrawTool
              label="Point — click the map to place it"
              icon={<IconPoint className="size-[18px]" />}
              active={drawMode === "point"}
              onClick={() => toggleDrawMode("point")}
            />
            {/* The field button. A sound, a smell or the feel of a wall has
                no file for the app to read, and those are exactly the things
                that can only be recorded by standing there - so this is the
                one tool whose answer is a measurement rather than a guess at
                where you are on a map. */}
            <DrawTool
              label={locating ? "Locating…" : "Here — use where this device is"}
              icon={<IconHere className="size-[18px]" />}
              active={locating}
              busy={locating}
              onClick={locate}
            />
            <DrawTool
              label="No place — a source that was not found anywhere"
              icon={<IconNoPlace className="size-[18px]" />}
              active={composingSource}
              onClick={() => {
                setDrawMode(null);
                setComposingSource((on) => !on);
              }}
            />
            <span className="mx-1 h-5 w-px bg-rule" />
            <DrawTool
              label="Line — draw a route"
              icon={<IconLine className="size-[18px]" />}
              active={drawMode === "line"}
              onClick={() => toggleDrawMode("line")}
            />
            <DrawTool
              label="Region — draw an area"
              icon={<IconRegion className="size-[18px]" />}
              active={drawMode === "polygon"}
              onClick={() => toggleDrawMode("polygon")}
            />
            {drawMode && (
              <span className="px-2 text-[12px] text-ink-secondary">
                {drawMode === "point"
                  ? "Click the map"
                  : "Click to add points"}
              </span>
            )}
          </div>

          {/* Under the toolbar rather than over the map: a message about a
              tool belongs with the tool, and the map is where the answer
              already is. */}
          {hereError && (
            <p className="max-w-[46ch] rounded-md border border-rule bg-card px-3 py-2 text-[12px] leading-relaxed text-ink-secondary">
              {hereError}{" "}
              <button
                type="button"
                onClick={clearError}
                className="underline"
              >
                Dismiss
              </button>
            </p>
          )}
        </div>
      </div>

      {/* Widened from 320px: five tabs plus an item detail panel were fighting
          for the same strip, and "Base map" wrapped. */}
      {/* Beside the map on a desktop; a sheet over it on a phone, where 384px
          of panel and 375px of screen cannot both exist. The map keeps its
          full width underneath either way. */}
      {/* Below md the children are reordered rather than rewritten: whatever
          the last tap produced - the form behind a dropped point - comes
          first, and the search, the tabs and the panels follow it.

          Written in the order a laptop wants, where the panel stands beside
          the map and all of it is on screen at once. On a phone the sheet is
          68dvh and the panels are tall, so the same order put what the tap
          opened at y=708 of 812 - a strip a hundred pixels high at the bottom
          edge, with five hundred more below the fold. */}
      <aside
        className={`flex flex-col overflow-y-auto border-rule bg-card transition-transform duration-200 max-md:absolute max-md:inset-x-0 max-md:bottom-0 max-md:z-30 max-md:h-[68dvh] max-md:rounded-t-xl max-md:border-t max-md:shadow-[0_-8px_24px_rgba(0,0,0,0.14)] md:w-96 md:border-l ${
          sheetShown
            ? ""
            : "max-md:pointer-events-none max-md:translate-y-full"
        }`}
      >
        {/* Only reachable below md, where the panel covers the map. Clearing
            the selection as well is deliberate: leaving an item selected
            behind a closed sheet leaves the map marked up with no way to see
            why. */}
        <button
          type="button"
          onClick={() => {
            setSheetOpen(false);
            setSelectedItemId(null);
          }}
          className="press sticky top-0 z-20 flex h-10 w-full shrink-0 items-center justify-center border-b border-rule bg-card max-md:order-first md:hidden"
        >
          <span aria-hidden className="h-1 w-9 rounded-full bg-ink/20" />
          <span className="sr-only">Close the panel</span>
        </button>
        {/* Search sits above the tabs rather than inside Items: it's reached
            constantly, and shouldn't cost a tab switch to get to. */}
        <SearchBox
          query={query}
          onQueryChange={setQuery}
          results={visibleItems}
          totalCount={items.length}
          onSelectResult={focusItem}
          // The Items tab lists the same matches just below.
          showResults={panel !== "items"}
        />

        <div className="sticky top-0 z-10 flex border-b border-rule bg-card max-md:top-10">
          <PanelTab
            label="Layers"
            active={panel === "layers"}
            onClick={() => setPanel("layers")}
          />
          <PanelTab
            label="Items"
            active={panel === "items"}
            onClick={() => setPanel("items")}
          />
          <PanelTab
            label="Import"
            active={panel === "import"}
            onClick={() => setPanel("import")}
          />
          <PanelTab
            label="Base map"
            active={panel === "basemap"}
            onClick={() => setPanel("basemap")}
          />
          <PanelTab
            label="Trash"
            count={deletedItems.length}
            active={panel === "trash"}
            onClick={() => setPanel("trash")}
          />
        </div>

        {panel === "layers" && (
          <LayerPanel
            layers={layers}
            hiddenLayerIds={hiddenLayerIds}
            onToggle={toggleLayer}
            createLayerAction={createLayerAction}
            deleteLayerAction={deleteLayerAction}
            updateLayerAction={updateLayerAction}
            items={items}
            showPerimeter={showPerimeter}
            onTogglePerimeter={() => setShowPerimeter((on) => !on)}
            hasPerimeter={Boolean(projectPerimeter(surveyedGeometries(items)))}
          />
        )}

        {panel === "items" && (
          <ItemsPanel
            items={items}
            results={visibleItems}
            layerColor={layerColor}
            query={query}
            onSelect={focusItem}
            onClear={() => {
              setQuery("");
              setActiveTags(new Set());
              setActiveTypes(new Set());
              setDateFrom(null);
              setDateTo(null);
              setHiddenLayerIds(new Set());
            }}
            activeTypes={activeTypes}
            onToggleType={toggleType}
            activeTags={activeTags}
            onToggleTag={toggleTag}
            dateFrom={dateFrom}
            dateTo={dateTo}
            onDateFromChange={setDateFrom}
            onDateToChange={setDateTo}
          />
        )}

        {panel === "import" && (
          <ImportPanel
            layers={layers}
            createItemAction={createItemAction}
            mapCenter={() => {
              const c = mapRef.current?.getCenter();
              return c ? ([c.lng, c.lat] as [number, number]) : DEFAULT_CENTER;
            }}
          />
        )}

        {panel === "basemap" && (
          <BaseMapPanel
            project={project}
            setBaseMapAction={setBaseMapAction}
            clearBaseMapAction={clearBaseMapAction}
          />
        )}

        {panel === "trash" && (
          <TrashPanel
            deletedItems={deletedItems}
            restoreItemAction={restoreItemAction}
            purgeItemAction={purgeItemAction}
            currentUserId={currentUserId}
          />
        )}

        {(pendingGeometry || composingSource) && (
          <NewItemForm
            geometry={pendingGeometry}
            onGeometryChange={setPendingGeometry}
            deviceCoords={deviceCoords}
            looseAccuracy={looseFix}
            layers={layers}
            createItemAction={createItemAction}
            onDone={() => {
              setPendingGeometry(null);
              setComposingSource(false);
              setDeviceCoords(null);
              setLooseFix(null);
            }}
            onCancel={() => {
              setPendingGeometry(null);
              setComposingSource(false);
              setDeviceCoords(null);
              setLooseFix(null);
            }}
          />
        )}

      </aside>

      {selectedItem && (
        <ItemPopup
          label={selectedItem.title || "Untitled"}
          onClose={() => {
            setSelectedItemId(null);
            setMovingItemId(null);
          }}
        >
          <ItemDetail
            // Remount per item: the details seed their layer/tag inputs from
            // props in useState initializers, which would otherwise carry the
            // previous item's values over when following a link.
            key={selectedItem.id}
            item={selectedItem}
            layers={layers}
            allItems={items}
            linked={linkedItemsFor(selectedItem.id, links, items)}
            memberNames={memberNames}
            canUndoMove={lastMove?.itemId === selectedItem.id}
            onUndoMove={undoMove}
            moveError={moveError}
            deleteItemAction={deleteItemAction}
            updateItemLayerAction={updateItemLayerAction}
            updateItemUrlAction={updateItemUrlAction}
            updateItemTitleAction={updateItemTitleAction}
            updateItemBodyAction={updateItemBodyAction}
            updateItemCategoryAction={updateItemCategoryAction}
            currentUserId={currentUserId}
            updateItemTagsAction={updateItemTagsAction}
            createItemLinkAction={createItemLinkAction}
            deleteItemLinkAction={deleteItemLinkAction}
            onFollowLink={focusItem}
            originalPoint={originalPoints[selectedItem.id] ?? null}
            onReturn={() => returnToOriginal(selectedItem)}
            onPlaceAtPhoto={(point) => placeAtPhoto(selectedItem, point)}
            onPlaceByCoordinate={(point, claim) =>
              placeByCoordinate(selectedItem, point, claim)
            }
            onRestateCoordinate={(point, claim) =>
              restateCoordinate(selectedItem, point, claim)
            }
            onUnplace={() => unplace(selectedItem)}
            onMove={() => {
              setMovingItemId(selectedItem.id);
              setSelectedItemId(null);
              setSheetOpen(false);
              focusPoint(selectedItem);
            }}
            onClose={() => {
              setSelectedItemId(null);
              setMovingItemId(null);
            }}
          />
        </ItemPopup>
      )}
    </div>
  );
}

/**
 * Renaming or recolouring a layer is a bulk edit - it reaches every item in
 * that layer at once, which nothing else in this panel does. So the change is
 * held until it is confirmed, and the confirmation says how many items it
 * touches and what will actually happen to them.
 */
function LayerEditRow({
  layer,
  itemCount,
  onCancel,
  onSave,
}: {
  layer: Layer;
  itemCount: number;
  onCancel: () => void;
  onSave: (name: string, color: string) => Promise<string | null>;
}) {
  const [name, setName] = useState(layer.name);
  const [color, setColor] = useState(layer.color ?? UNASSIGNED_COLOR);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const renamed = name.trim() !== layer.name;
  const recoloured = color !== (layer.color ?? UNASSIGNED_COLOR);
  const changed = renamed || recoloured;

  const confirmMessage = () => {
    const what: string[] = [];
    if (renamed) what.push(`rename it to "${name.trim()}"`);
    if (recoloured) what.push("change its colour");
    const items =
      itemCount === 1 ? "1 item" : `${itemCount} items`;
    const effect = recoloured
      ? `\n\nEvery one of them changes colour on the map straight away, including in the published view if this project is published.`
      : `\n\nThe new name shows everywhere the layer appears, including in the published view if this project is published.`;
    return `This will ${what.join(" and ")}.\n\n"${layer.name}" holds ${items}.${effect}\n\nGo ahead?`;
  };

  return (
    <li className="flex flex-col gap-2 rounded-lg bg-ink/[0.04] px-2 py-2">
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={color}
          onChange={(e) => setColor(e.target.value)}
          aria-label={`Colour for ${layer.name}`}
          className="h-8 w-8 shrink-0 cursor-pointer rounded-lg border border-rule bg-card p-1"
        />
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label={`Name for ${layer.name}`}
          autoFocus
          className="min-w-0 flex-1 rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
        />
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={!changed || saving || !name.trim()}
          onClick={async () => {
            if (!(await askConfirm(confirmMessage(), { ok: "Save layer" }))) {
              return;
            }
            setSaving(true);
            setError(await onSave(name, color));
            setSaving(false);
          }}
          className="press rounded-md bg-ink px-3.5 py-1 text-[12px] font-medium text-white disabled:opacity-40"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="press rounded-full px-3 py-1 text-[12px] text-ink-secondary hover:text-ink"
        >
          Cancel
        </button>
        <span className="ml-auto text-[11px] text-ink-muted">
          {itemCount === 1 ? "1 item" : `${itemCount} items`}
        </span>
      </div>
      {error && <p className="text-[12px] text-red-600">{error}</p>}
    </li>
  );
}

function LayerPanel({
  layers,
  items,
  showPerimeter,
  onTogglePerimeter,
  hasPerimeter,
  hiddenLayerIds,
  onToggle,
  createLayerAction,
  deleteLayerAction,
  updateLayerAction,
}: {
  layers: Layer[];
  items: Item[];
  showPerimeter: boolean;
  onTogglePerimeter: () => void;
  hasPerimeter: boolean;
  hiddenLayerIds: Set<string>;
  onToggle: (id: string) => void;
  createLayerAction: BoundAction;
  deleteLayerAction: (layerId: string) => Promise<ActionResult>;
  updateLayerAction: (
    layerId: string,
    name: string,
    color: string
  ) => Promise<ActionResult>;
}) {
  const [state, formAction, pending] = useActionState(createLayerAction, {});
  const [editingId, setEditingId] = useState<string | null>(null);

  // How many items each change would reach - shown in the confirmation, since
  // a layer edit is a bulk edit and nothing else in the panel is.
  const itemCounts = new Map<string, number>();
  for (const item of items) {
    if (!item.layer_id) continue;
    itemCounts.set(item.layer_id, (itemCounts.get(item.layer_id) ?? 0) + 1);
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="-mx-2 border-b border-rule pb-2">
        <label className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] hover:bg-ink/[0.04]">
          <input
            type="checkbox"
            checked={showPerimeter}
            onChange={onTogglePerimeter}
            disabled={!hasPerimeter}
            className="size-4 shrink-0 accent-ink"
          />
          {/* A dashed swatch, matching how it is drawn, rather than the solid
              dot a real layer gets - it is an annotation, not content. */}
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-dashed border-ink"
            aria-hidden="true"
          />
          <span className="flex-1 truncate">Project perimeter</span>
          <span className="code shrink-0">PRM</span>
        </label>
        <p className="px-2 text-[11px] text-ink-muted">
          {hasPerimeter
            ? "A box around everything placed, with a 10% margin. Follows the items."
            : "Appears once the project has its first item."}
        </p>
      </div>

      <ul className="-mx-2 flex flex-col">
        {layers.map((layer) =>
          editingId === layer.id ? (
            <LayerEditRow
              key={layer.id}
              layer={layer}
              itemCount={itemCounts.get(layer.id) ?? 0}
              onCancel={() => setEditingId(null)}
              onSave={async (name, color) => {
                const result = await updateLayerAction(layer.id, name, color);
                if (result?.error) return result.error;
                setEditingId(null);
                return null;
              }}
            />
          ) : (
          <li
            key={layer.id}
            // Edit and delete only surface on hover/focus-within: they sit next
            // to a control people toggle constantly, and shouldn't be equally
            // reachable by accident.
            className="group flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] hover:bg-ink/[0.04]"
          >
            {/* The box, the colour and the name are one target, the way the
                perimeter's row above already is. A browser's checkbox is
                13px across, and hiding a layer is the thing in this panel
                people do most; the row it sits in is the size it should
                always have been. The edit and delete marks stay outside the
                label, or pressing one would toggle the layer as well. */}
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1 max-md:py-2">
              <input
                type="checkbox"
                checked={!hiddenLayerIds.has(layer.id)}
                onChange={() => onToggle(layer.id)}
                className="size-4 shrink-0 accent-ink"
              />
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/10"
                style={{ background: layer.color ?? UNASSIGNED_COLOR }}
              />
              <span className="flex-1 truncate">{layer.name}</span>
            </label>
            <span className="code shrink-0 tabular-nums opacity-70 group-hover:opacity-0">
              LYR&middot;{String(layers.indexOf(layer) + 1).padStart(3, "0")}
            </span>
            <button
              type="button"
              onClick={() => setEditingId(layer.id)}
              className="press rounded-md px-1.5 py-0.5 text-[12px] text-ink-muted opacity-0 transition-opacity hover:text-ink focus:opacity-100 group-hover:opacity-100"
            >
              Edit
            </button>
            <form
              action={async () => {
                const sure = await askConfirm(
                  `Delete the layer "${layer.name}"? Its items are kept, but they'll no longer belong to any layer. This can't be undone.`,
                  { ok: "Delete layer", danger: true }
                );
                if (!sure) return;
                await deleteLayerAction(layer.id);
              }}
            >
              <button
                type="submit"
                className="press rounded-md px-1.5 py-0.5 text-[12px] text-ink-muted opacity-0 transition-opacity hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
              >
                Delete
              </button>
            </form>
          </li>
          )
        )}
        {layers.length === 0 && (
          <li className="px-2 text-[13px] text-ink-muted">No layers yet.</li>
        )}
      </ul>

      <form
        action={formAction}
        className="flex flex-col gap-2 border-t border-rule pt-3"
      >
        <p className="label">
          New layer
        </p>
        <div className="flex gap-2">
          <input
            type="color"
            name="color"
            defaultValue="#3b82f6"
            aria-label="Layer colour"
            className="h-9 w-9 cursor-pointer rounded-lg border border-rule bg-card p-1"
          />
          <input
            type="text"
            name="name"
            required
            placeholder="e.g. Interviews"
            className="flex-1 rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
          />
        </div>
        <button
          type="submit"
          disabled={pending}
          className="press self-start rounded-md bg-ink px-4 py-1.5 text-[13px] font-medium text-white disabled:opacity-40"
        >
          {pending ? "Adding…" : "Add layer"}
        </button>
        {state?.error && (
          <p className="text-[13px] text-red-600">{state.error}</p>
        )}
      </form>
    </div>
  );
}

/**
 * The link on a link/video item, with an editor for whoever added it.
 *
 * `onSave` is absent for everyone else, which is what hides the control - the
 * server enforces the same rule, so this only spares people a button that
 * would refuse them.
 */
/**
 * The item's title, editable in place.
 *
 * Until now a title was fixed at creation, and the only way to fix a typo was
 * to delete the item and upload the file again. The title is the only
 * description most items carry - the stored file is named by a generated id,
 * so nothing else says what the material is - which makes a wrong one costly
 * rather than untidy.
 *
 * It stays a heading until asked, so the panel reads as a record and not as a
 * form; the same restraint the link edit shows.
 */
function EditableTitle({
  title,
  onSave,
}: {
  title: string;
  onSave: (next: string) => Promise<string | null>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    const next = draft.trim();
    if (!next || next === title) {
      setEditing(false);
      setDraft(title);
      return;
    }
    setSaving(true);
    const message = await onSave(next);
    setSaving(false);
    if (message) setError(message);
    else setEditing(false);
  }

  if (editing) {
    return (
      <div className="flex flex-col gap-1.5">
        <label className="label" htmlFor="item-title">
          Title
        </label>
        <input
          id="item-title"
          type="text"
          value={draft}
          autoFocus
          disabled={saving}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save();
            }
            // Escape abandons the edit. Without it the only way out of the
            // field is to restore the old text by hand.
            if (e.key === "Escape") {
              setDraft(title);
              setError(null);
              setEditing(false);
            }
          }}
          className="display w-full rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[18px] leading-[1.15] outline-none focus:border-ink-muted"
        />
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving || !draft.trim() || draft.trim() === title}
            onClick={save}
            className="press rounded-md bg-ink px-3.5 py-1 text-[12px] font-medium text-white disabled:opacity-40"
          >
            {saving ? "Saving…" : "Save title"}
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(title);
              setError(null);
              setEditing(false);
            }}
            className="press rounded-md px-3 py-1 text-[12px] text-ink-muted hover:text-ink"
          >
            Cancel
          </button>
        </div>
        {!draft.trim() && (
          <p className="text-[11px] text-ink-muted">A title is required.</p>
        )}
        {error && <p className="text-[12px] text-red-600">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex items-start gap-2">
      <h3 dir="auto" className="display flex-1 text-[22px] leading-[1.2]">
        {title}
      </h3>
      <button
        type="button"
        onClick={() => {
          setDraft(title);
          setEditing(true);
        }}
        className="press label mt-1.5 shrink-0 hover:text-ink"
      >
        Rename
      </button>
    </div>
  );
}

/**
 * The item's own text, editable in place, and askable for when there is none.
 *
 * The body was the last field fixed at creation. It was asked for once, in a
 * three-row box, usually while someone was standing in the street with a
 * phone, and then it could never be touched again - and an item saved without
 * one had nowhere in the interface to ever gain one. The result is a database
 * in which no item has a body over two hundred characters, by the same groups
 * who write paragraphs in Miro. They were not asked twice.
 *
 * So it reads as prose until asked, like the title does, and when there is no
 * prose it offers to take some.
 *
 * Enter does not save here, unlike the title: this field is for paragraphs
 * and a writer pressing Enter means a new line. Escape still abandons, and
 * the save is a button, which is the ordinary arrangement for a long field.
 */
function EditableBody({
  body,
  label,
  onSave,
}: {
  body: string | null;
  /** What this kind of item calls its text - "Notes", "Transcript"… */
  label: string;
  onSave: (next: string) => Promise<string | null>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement | null>(null);

  // Grown to its content rather than scrolled inside a fixed box. A box that
  // stays three rows tall while the text runs past it is the thing that told
  // everyone to keep it short.
  function fit(element: HTMLTextAreaElement | null) {
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }

  useEffect(() => {
    if (editing) fit(field.current);
  }, [editing]);

  async function save() {
    const next = draft.trim();
    if (next === (body ?? "")) {
      setEditing(false);
      return;
    }
    setSaving(true);
    const message = await onSave(next);
    setSaving(false);
    if (message) setError(message);
    else setEditing(false);
  }

  function abandon() {
    setDraft(body ?? "");
    setError(null);
    setEditing(false);
  }

  if (editing) {
    return (
      <div className="flex flex-col gap-1.5">
        <label className="label" htmlFor="item-body">
          {label}
        </label>
        <textarea
          id="item-body"
          ref={field}
          value={draft}
          autoFocus
          disabled={saving}
          dir="auto"
          rows={4}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
            fit(e.target);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") abandon();
          }}
          className="w-full resize-none overflow-hidden rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[15px] leading-relaxed outline-none focus:border-ink-muted"
        />
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving || draft.trim() === (body ?? "")}
            onClick={save}
            className="press rounded-md bg-ink px-3.5 py-1 text-[12px] font-medium text-white disabled:opacity-40"
          >
            {saving ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            onClick={abandon}
            className="press label hover:text-ink"
          >
            Cancel
          </button>
          {error && <span className="text-[12px] text-red-600">{error}</span>}
        </div>
      </div>
    );
  }

  if (!body) {
    return (
      <button
        type="button"
        onClick={() => {
          setDraft("");
          setEditing(true);
        }}
        className="press label self-start hover:text-ink"
      >
        Add {label.toLowerCase()}
      </button>
    );
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <p
        // plaintext gives every paragraph its own direction, so a Hebrew
        // one under an English heading is not laid out left to right.
        style={{ unicodeBidi: "plaintext" }}
        className="whitespace-pre-wrap break-words text-start text-[16px] leading-relaxed text-ink"
      >
        {body}
      </p>
      <button
        type="button"
        onClick={() => {
          setDraft(body);
          setEditing(true);
        }}
        className="press label shrink-0 hover:text-ink"
      >
        Edit {label.toLowerCase()}
      </button>
    </div>
  );
}

function EmbeddedLink({
  url,
  onSave,
}: {
  url: string;
  onSave?: (next: string) => Promise<string | null>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(url);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (editing && onSave) {
    const preview = toVideoEmbed(draft);
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-2.5">
        <label className="label" htmlFor="item-url">
          Link
        </label>
        <input
          id="item-url"
          type="url"
          value={draft}
          autoFocus
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          className="w-full rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
        />
        {/* Says up front whether the new link will play or fall back to a
            plain link, so the difference isn't a surprise after saving. */}
        <p className="text-[11px] text-ink-muted">
          {draft.trim() === ""
            ? "A link is required."
            : preview
              ? "This one plays in place."
              : "Kept as a link — only YouTube and Vimeo play in place."}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving || !draft.trim() || draft.trim() === url}
            onClick={async () => {
              setSaving(true);
              const message = await onSave(draft.trim());
              setSaving(false);
              if (message) setError(message);
              else setEditing(false);
            }}
            className="press rounded-md bg-ink px-3.5 py-1 text-[12px] font-medium text-white disabled:opacity-40"
          >
            {saving ? "Saving…" : "Save link"}
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(url);
              setError(null);
              setEditing(false);
            }}
            className="press rounded-md px-3 py-1 text-[12px] text-ink-muted hover:text-ink"
          >
            Cancel
          </button>
        </div>
        {error && <p className="text-[12px] text-red-600">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <LinkPreview url={url} />
      {onSave && (
        <button
          type="button"
          onClick={() => {
            setDraft(url);
            setEditing(true);
          }}
          className="press label self-start hover:text-ink"
        >
          Change link
        </button>
      )}
    </div>
  );
}

/**
 * A photograph in the item panel, with its address one click away.
 *
 * The address is needed to set a project's opening image, and the only way to
 * get it was right-click, "Copy image address" - which is browser folklore
 * rather than something the tool told anyone. Students would never find it.
 */
function ItemImage({ url, alt }: { url: string; alt: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="group/img relative">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt={alt}
        draggable={false}
        // Capped by the window's height, so that a portrait photograph does
        // not push its own text out of sight.
        className="max-h-[48dvh] w-full rounded-md border border-rule object-contain"
      />
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            // Clipboard access can be refused; select the address instead so
            // it can still be copied by hand rather than leaving a dead
            // button.
            window.prompt("Copy this address:", url);
          }
        }}
        className="press label absolute bottom-2 right-2 rounded border border-rule bg-card px-2 py-1 opacity-0 transition-opacity hover:text-ink focus:opacity-100 group-hover/img:opacity-100"
      >
        {copied ? "Copied" : "Copy address"}
      </button>
    </div>
  );
}

/**
 * One of the five answers to "where does this go?".
 *
 * A mark rather than a word. Five labelled pills sat above the map as the
 * loudest thing on the screen, competing with the material they are used to
 * file - and the row had to be scrolled sideways on a phone.
 *
 * The words stay in `title` and `aria-label`, and the hint beside the
 * toolbar still names what the chosen tool expects. `aria-pressed` is what
 * makes the dark square mean "this one is on" to a reader who cannot see
 * it.
 */
function DrawTool({
  label,
  icon,
  active,
  busy = false,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  active: boolean;
  busy?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      title={label}
      aria-label={label}
      className={`press grid size-10 shrink-0 place-items-center rounded-xl ${
        active ? "bg-ink text-white" : "text-ink hover:bg-ink/[0.06]"
      } ${busy ? "animate-pulse" : ""}`}
    >
      {icon}
    </button>
  );
}

function PanelTab({
  label,
  active,
  count,
  onClick,
}: {
  label: string;
  active: boolean;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`press relative flex-1 whitespace-nowrap px-1 py-2.5 text-[12px] ${
        active ? "font-semibold text-ink" : "text-ink-secondary"
      }`}
    >
      {label}
      {count ? (
        <span className="ml-1 rounded-full bg-ink/10 px-1.5 py-0.5 text-[10px] tabular-nums">
          {count}
        </span>
      ) : null}
      {/* Indicator under the active tab instead of a full-width rule, so the
          bar stays a floating layer rather than a hard divider. */}
      <span
        aria-hidden
        className={`absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-ink transition-opacity duration-200 ${
          active ? "opacity-100" : "opacity-0"
        }`}
      />
    </button>
  );
}

function SearchBox({
  query,
  onQueryChange,
  results,
  totalCount,
  onSelectResult,
  showResults,
}: {
  query: string;
  onQueryChange: (v: string) => void;
  results: Item[];
  totalCount: number;
  onSelectResult: (item: Item) => void;
  showResults: boolean;
}) {
  const placedCount = results.filter((i) => i.geometry !== null).length;
  const unplacedCount = results.length - placedCount;

  return (
    <div className="flex flex-col gap-2 border-b border-rule p-3">
      <div className="relative">
        <input
          type="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="Search title, text, source, tag…"
          className="w-full rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
        />
      </div>

      {/* Only takes up space once there's something to show - an always-open
          result list would push the panels below it off-screen. */}
      {query && showResults && (
        <>
          {/* Counted apart, because they are found in different places. An
              item with no coordinate is not on the map and never was; saying
              it is shown there sends a reader to look for a pin that cannot
              exist, and those are exactly the items a text search turns up. */}
          <p className="text-xs text-ink-muted">
            {placedCount} of {totalCount} shown on the map
            {unplacedCount > 0 && (
              <>
                {" · "}
                {unplacedCount} with no location, in the margin
              </>
            )}
          </p>
          <ul className="flex max-h-64 flex-col overflow-y-auto">
            {results.slice(0, 50).map((item) => (
              <li key={item.id}>
                <button
                  onClick={() => onSelectResult(item)}
                  className="flex w-full flex-col gap-0.5 py-1 text-left"
                >
                  <span
                    dir="auto"
                    className="truncate text-sm text-blue-600 underline"
                  >
                    {displayTitle(item)}
                  </span>
                  <Snippet item={item} query={query} />
                </button>
              </li>
            ))}
          </ul>
          {results.length === 0 && (
            <p className="text-sm text-ink-muted">No matches.</p>
          )}
          {results.length > 50 && (
            <p className="text-xs text-ink-muted">
              Showing the first 50 — narrow the search to see more.
            </p>
          )}
        </>
      )}
    </div>
  );
}

type ImportRow = {
  name: string;
  status: "waiting" | "reading" | "uploading" | "done" | "skipped" | "error";
  detail?: string;
  located?: boolean;
};

function ImportPanel({
  layers,
  createItemAction,
  mapCenter,
}: {
  layers: Layer[];
  createItemAction: BoundAction;
  mapCenter: () => [number, number];
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [layerId, setLayerId] = useState("");
  const [includeUnlocated, setIncludeUnlocated] = useState(true);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [running, setRunning] = useState(false);

  // Photos with no GPS all land wherever the map is centred. Stacking them on
  // the exact same point would make every marker but the top one impossible
  // to grab, so they're fanned out on a small spiral - close enough to read as
  // "these still need placing", far enough apart to drag individually.
  function spiralOffset(n: number, center: [number, number]): [number, number] {
    const golden = 2.399963;
    const radius = 0.00012 * Math.sqrt(n + 1);
    return [
      center[0] + radius * Math.cos(n * golden),
      center[1] + radius * Math.sin(n * golden),
    ];
  }

  async function runImport() {
    if (!files.length || running) return;
    setRunning(true);

    const center = mapCenter();
    let unlocatedCount = 0;
    const next: ImportRow[] = files.map((f) => ({
      name: f.name,
      status: "waiting",
    }));
    setRows([...next]);

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const update = (patch: Partial<ImportRow>) => {
        next[i] = { ...next[i], ...patch };
        setRows([...next]);
      };

      try {
        update({ status: "reading" });
        const prepared = await preparePhoto(file);

        if (!prepared.coordinates && !includeUnlocated) {
          update({ status: "skipped", detail: "no location" });
          continue;
        }

        const coordinates =
          prepared.coordinates ?? spiralOffset(unlocatedCount++, center);

        update({
          status: "uploading",
          located: Boolean(prepared.coordinates),
        });
        const notes = [
          prepared.converted ? "converted from HEIC" : null,
          prepared.resized ? "scaled to 2400px" : null,
        ].filter(Boolean);

        // Goes through the same server action as a hand-made item, so
        // validation, storage and authorship all behave identically.
        const form = new FormData();
        form.set("title", file.name.replace(/\.[^.]+$/, ""));
        form.set("type", "image");
        form.set("layer_id", layerId);
        form.set("geometry", JSON.stringify({ type: "Point", coordinates }));
        form.set("image", prepared.file);
        if (prepared.coordinates) form.set("located_by", "photo");
        if (prepared.date) form.set("date_start", prepared.date);

        const result = await createItemAction({}, form);
        if (result.error) {
          update({ status: "error", detail: result.error });
        } else {
          update({
            status: "done",
            detail: [
              prepared.coordinates ? "placed from photo" : "needs placing",
              ...notes,
            ].join(" · "),
          });
        }
      } catch (e) {
        update({
          status: "error",
          detail: e instanceof Error ? e.message : "failed",
        });
      }
    }

    setRunning(false);
  }

  const done = rows.filter((r) => r.status === "done").length;
  const located = rows.filter((r) => r.located).length;
  const failed = rows.filter((r) => r.status === "error").length;

  return (
    <div className="flex flex-col gap-3 p-4">
      <p className="text-xs text-ink-secondary">
        Add a folder of photos at once. Each becomes its own image item, placed
        from the photo&apos;s own GPS where it has any. HEIC files are converted
        to JPEG, since browsers can&apos;t display them.
      </p>

      <input
        type="file"
        accept="image/*,.heic,.heif"
        multiple
        disabled={running}
        onChange={(e) => {
          setFiles(Array.from(e.target.files ?? []));
          setRows([]);
        }}
        className="text-sm"
      />

      <select
        value={layerId}
        onChange={(e) => setLayerId(e.target.value)}
        disabled={running}
        className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
      >
        <option value="">No layer</option>
        {layers.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>

      <label className="flex items-start gap-2 text-xs text-ink-secondary">
        <input
          type="checkbox"
          checked={includeUnlocated}
          onChange={(e) => setIncludeUnlocated(e.target.checked)}
          disabled={running}
          className="mt-0.5"
        />
        <span>
          Also add photos with no GPS, near the middle of the current map view.
          They&apos;ll need dragging into place.
        </span>
      </label>

      <button
        onClick={runImport}
        disabled={running || files.length === 0}
        className="press self-start rounded-md bg-ink px-4 py-1.5 text-[13px] font-medium text-white disabled:opacity-40"
      >
        {running
          ? `Importing… ${done + failed} of ${files.length}`
          : files.length
          ? `Import ${files.length} photo${files.length === 1 ? "" : "s"}`
          : "Choose photos first"}
      </button>

      {rows.length > 0 && (
        <>
          <p className="text-xs text-ink-secondary">
            {done} added ({located} placed from GPS)
            {failed > 0 && `, ${failed} failed`}
          </p>
          <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {rows.map((row, i) => (
              <li key={`${row.name}-${i}`} className="flex flex-col text-xs">
                <span className="truncate">
                  {row.status === "done"
                    ? "✓"
                    : row.status === "error"
                    ? "✕"
                    : row.status === "skipped"
                    ? "–"
                    : "…"}{" "}
                  {row.name}
                </span>
                {row.detail && (
                  <span
                    className={`pl-4 ${
                      row.status === "error"
                        ? "text-red-600"
                        : "text-ink-muted"
                    }`}
                  >
                    {row.detail}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function TrashPanel({
  deletedItems,
  restoreItemAction,
  purgeItemAction,
  currentUserId,
}: {
  deletedItems: (Item & { deleted_at: string | null })[];
  restoreItemAction: (itemId: string) => Promise<ActionResult>;
  purgeItemAction: (itemId: string) => Promise<ActionResult>;
  currentUserId: string;
}) {
  return (
    <div className="flex flex-col gap-3 p-4">
      <p className="text-xs text-ink-secondary">
        Deleted items are kept here indefinitely, so anyone in the project can
        undo a mistaken delete. Only the person who added an item can remove
        it for good.
      </p>

      {deletedItems.length === 0 && (
        <p className="text-sm text-ink-muted">Nothing deleted.</p>
      )}

      <ul className="flex flex-col gap-3">
        {deletedItems.map((item) => (
          <li
            key={item.id}
            className="flex flex-col gap-1 border-b border-rule pb-3"
          >
            <span className="text-sm font-medium">
              {item.title || "Untitled"}
            </span>
            <span className="text-xs text-ink-muted">
              {TYPE_OPTIONS.find((t) => t.value === item.type)?.label ??
                item.type}
              {item.deleted_at &&
                ` · deleted ${new Date(item.deleted_at).toLocaleDateString()}`}
            </span>
            <div className="flex items-center gap-3">
              <form
                action={async () => {
                  await restoreItemAction(item.id);
                }}
              >
                <button
                  type="submit"
                  className="text-xs text-blue-600 underline"
                >
                  Restore
                </button>
              </form>

              {/* Only the creator can purge - matches the RLS policy, so an
                  absent button and a blocked request agree with each other. */}
              {item.created_by === currentUserId && (
                <form
                  action={async () => {
                    const sure = await askConfirm(
                      `Permanently delete "${item.title || "this item"}"? This also removes any uploaded files and cannot be undone.`,
                      { ok: "Delete for good", danger: true }
                    );
                    if (!sure) return;
                    await purgeItemAction(item.id);
                  }}
                >
                  <button
                    type="submit"
                    className="text-xs text-ink-muted underline hover:text-red-600"
                  >
                    Delete permanently
                  </button>
                </form>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Everything in the project, and the means of narrowing it.
 *
 * The list starts whole and shrinks as filters are applied, matching what the
 * map is showing. The controls are kept short so that it starts in sight.
 */
function ItemsPanel({
  items,
  results,
  layerColor,
  query,
  activeTypes,
  onToggleType,
  activeTags,
  onToggleTag,
  dateFrom,
  dateTo,
  onDateFromChange,
  onDateToChange,
  onSelect,
  onClear,
}: {
  items: Item[];
  /** What passes the layers, tags, dates and search, as on the map. */
  results: Item[];
  layerColor: (layerId: string | null) => string;
  query: string;
  activeTypes: Set<string>;
  onToggleType: (type: string) => void;
  activeTags: Set<string>;
  onToggleTag: (tag: string) => void;
  dateFrom: string | null;
  dateTo: string | null;
  onDateFromChange: (v: string | null) => void;
  onDateToChange: (v: string | null) => void;
  onSelect: (item: Item) => void;
  onClear: () => void;
}) {
  const allTags = Array.from(
    new Set(items.flatMap((i) => i.tags ?? []))
  ).sort();
  // Only the types the project holds, in the order the new-item form offers
  // them: a button that could only ever empty the list is no use. Anything the
  // form no longer offers follows under its stored name.
  const typeCounts = new Map<string, number>();
  for (const item of items) {
    typeCounts.set(item.type, (typeCounts.get(item.type) ?? 0) + 1);
  }
  const known: string[] = TYPE_OPTIONS.map((t) => t.value);
  const types = [
    ...known.filter((t) => typeCounts.has(t)),
    ...[...typeCounts.keys()].filter((t) => !known.includes(t)),
  ];
  const typeName = (type: string) =>
    TYPE_OPTIONS.find((t) => t.value === type)?.label ?? type;
  // A hidden layer narrows the list too, so it counts as a filter even though
  // it is switched in another tab.
  const narrowed =
    results.length < items.length ||
    Boolean(
      query || activeTypes.size || activeTags.size || dateFrom || dateTo
    );

  return (
    <div className="flex flex-col gap-4 p-4">
      {types.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="label">Type</p>
          <ul className="flex flex-wrap gap-1.5">
            {types.map((type) => {
              const name = typeName(type);
              return (
                <li key={type}>
                  {/* The name is in the tooltip and in what a screen reader
                      says; the count stays on show. */}
                  <button
                    type="button"
                    title={name}
                    aria-label={`${name} (${typeCounts.get(type)})`}
                    aria-pressed={activeTypes.has(type)}
                    onClick={() => onToggleType(type)}
                    className={`press flex h-9 items-center gap-1.5 rounded-lg border px-2.5 max-md:h-11 ${
                      activeTypes.has(type)
                        ? "border-ink bg-ink text-white"
                        : "border-rule text-ink-secondary hover:bg-ink/[0.06]"
                    }`}
                  >
                    <TypeIcon type={type} />
                    <span className="text-[11px] tabular-nums opacity-60">
                      {typeCounts.get(type)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {/* A finger has no tooltip: what is pressed is also said in words. */}
          {activeTypes.size > 0 && (
            <p className="text-xs text-ink-muted">
              {types
                .filter((type) => activeTypes.has(type))
                .map(typeName)
                .join(" · ")}
            </p>
          )}
        </div>
      )}

      <div
        className={`flex flex-col gap-2 ${types.length > 0 ? "border-t border-rule pt-3" : ""}`}
      >
        <p className="label">Tags</p>
        {allTags.length === 0 ? (
          <p className="text-sm text-ink-muted">No tags yet.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {allTags.map((tag) => (
              <li key={tag}>
                <button
                  type="button"
                  dir="auto"
                  aria-pressed={activeTags.has(tag)}
                  onClick={() => onToggleTag(tag)}
                  className={`press rounded-full border px-2.5 py-1 text-[12px] max-md:py-2 ${
                    activeTags.has(tag)
                      ? "border-ink bg-ink text-white"
                      : "border-rule text-ink-secondary hover:bg-ink/[0.06]"
                  }`}
                >
                  {tag}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-rule pt-3">
        <p className="label">Timeline</p>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex min-w-0 flex-col gap-1 text-xs text-ink-secondary">
            From
            <input
              type="date"
              value={dateFrom ?? ""}
              onChange={(e) => onDateFromChange(e.target.value || null)}
              className="w-full min-w-0 rounded-lg border border-rule bg-card px-2 py-1.5 text-[13px] outline-none focus:border-ink-muted"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-xs text-ink-secondary">
            To
            <input
              type="date"
              value={dateTo ?? ""}
              onChange={(e) => onDateToChange(e.target.value || null)}
              className="w-full min-w-0 rounded-lg border border-rule bg-card px-2 py-1.5 text-[13px] outline-none focus:border-ink-muted"
            />
          </label>
        </div>
        {(dateFrom || dateTo) && (
          <p className="text-xs text-ink-muted">
            Items without a date are always shown.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1 border-t border-rule pt-3">
        <div className="flex items-baseline justify-between gap-2">
          <p className="label" aria-live="polite">
            {narrowed
              ? `${results.length} of ${items.length} items`
              : `All items · ${items.length}`}
          </p>
          {narrowed && (
            <button
              type="button"
              onClick={onClear}
              className="text-xs text-ink-muted underline hover:text-ink"
            >
              Show all
            </button>
          )}
        </div>

        {items.length === 0 ? (
          <p className="text-sm text-ink-muted">Nothing here yet.</p>
        ) : results.length === 0 ? (
          <p className="text-sm text-ink-muted">Nothing matches.</p>
        ) : (
          <ul className="-mx-2 flex flex-col">
            {results.map((item) => {
              const image = galleryImage(item.media);
              const color = layerColor(item.layer_id);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(item)}
                    className="press flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-ink/[0.05]"
                  >
                    {image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={mediaSrc(image)}
                        alt=""
                        loading="lazy"
                        className="size-10 shrink-0 rounded border border-rule object-cover"
                      />
                    ) : (
                      <span
                        className="grid size-10 shrink-0 place-items-center rounded border border-rule"
                        style={{ background: `${color}1f` }}
                      >
                        <TypeIcon type={item.type} color={color} />
                      </span>
                    )}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span dir="auto" className="truncate text-[13px] text-ink">
                        {displayTitle(item)}
                      </span>
                      <Snippet item={item} query={query} />
                      <span className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                        <span
                          aria-hidden
                          className="size-2 shrink-0 rounded-full"
                          style={{ background: color }}
                        />
                        <span className="truncate">
                          {TYPE_OPTIONS.find((t) => t.value === item.type)
                            ?.label ?? item.type}
                          {item.date_start && <> &middot; {item.date_start}</>}
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function geometryLabel(geometry: Geometry) {
  if (geometry.type === "Point") {
    return `${geometry.coordinates[1].toFixed(5)}, ${geometry.coordinates[0].toFixed(5)}`;
  }
  if (geometry.type === "LineString") {
    return `Line — ${geometry.coordinates.length} points`;
  }
  return `Polygon — ${geometry.coordinates[0].length - 1} points`;
}

/**
 * The mark on a field that will not let you past it.
 *
 * Red, and not the catalog crimson: crimson means "this is an accession
 * reference" and is spent on nothing else, so borrowing it here would start
 * teaching people the wrong thing about the colour. An asterisk is read as
 * "required" rather than as "something has gone wrong", which the same red on
 * a sentence of its own would be.
 */
function RequiredMark() {
  return (
    <>
      <span aria-hidden className="text-red-700">
        {" *"}
      </span>
      <span className="sr-only"> (required)</span>
    </>
  );
}

/**
 * A file field you can see.
 *
 * The native control is a small grey "Choose File" button with no border,
 * sitting in a column of bordered inputs - it reads as caption text rather
 * than as something to press, and people looked straight past it. The input
 * underneath is unchanged: same name, same files, so the form and the EXIF
 * reader behave exactly as before. What changed is that it is now a
 * full-width target the size of every other field, it says what it wants, it
 * takes a dropped file, and once a file is chosen it says which one - the
 * native control reports "No file chosen" in the same breath as the button,
 * which is the one state people misread as "chosen".
 */
function FileField({
  name,
  accept,
  label,
  hint,
  required,
  onChange,
  onFile,
}: {
  name: string;
  accept: string;
  label: React.ReactNode;
  hint?: React.ReactNode;
  required?: boolean;
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void | Promise<void>;
  onFile?: (file: File | null) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  async function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    // Read off the element now: React clears currentTarget once the handler
    // yields, and this one awaits.
    const input = e.currentTarget;
    setFileName(input.files?.[0]?.name ?? null);
    onFile?.(input.files?.[0] ?? null);
    if (!onChange) return;
    await onChange(e);
    // The handler may have swapped the file in - a HEIC converted, an
    // oversized photo scaled - and that renames it.
    setFileName(input.files?.[0]?.name ?? null);
    onFile?.(input.files?.[0] ?? null);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    const input = inputRef.current;
    if (!file || !input) return;
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    // Assigning .files fires nothing, so without this the rest of the form -
    // the EXIF read, the submit button - never hears about a dropped file.
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  return (
    <label className="flex flex-col gap-1 text-xs text-ink-secondary">
      <span>
        {label}
        {required && <RequiredMark />}
      </span>
      {/* Dashed while it is empty - that is what says "something goes in
          here" - and solid once it is filled, so it settles into the column
          of ordinary fields instead of still asking. */}
      <span
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-[13px] ${
          fileName ? "border-solid" : "border-dashed"
        } ${
          dragging
            ? "border-ink bg-paper"
            : "border-rule bg-card hover:border-ink-muted"
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          name={name}
          accept={accept}
          required={required}
          onChange={handleChange}
          className="sr-only"
        />
        <span className={fileName ? "truncate text-ink" : "text-ink-muted"}>
          {fileName ?? "Choose a file, or drag one here"}
        </span>
        {fileName && (
          <span className="label ml-auto shrink-0">Change</span>
        )}
      </span>
      {hint && <span className="text-[11px] text-ink-muted">{hint}</span>}
    </label>
  );
}

function NewItemForm({
  geometry,
  onGeometryChange,
  deviceCoords,
  looseAccuracy,
  layers,
  createItemAction,
  onDone,
  onCancel,
}: {
  geometry: Geometry | null;
  onGeometryChange: (geometry: Geometry) => void;
  /**
   * Where the device measured, when this point came from the Here button and
   * the fix was tight enough to be called a measurement. Null otherwise,
   * including for a loose fix - the position is still offered then, but as
   * an ordinary hand-placed point.
   */
  deviceCoords: [number, number] | null;
  /**
   * The radius the device admitted to, when that was too wide to record as a
   * measurement. The point is still offered - a rough centre beats scrolling
   * across a city - but the student is told why it is being treated as one
   * they placed.
   */
  looseAccuracy: number | null;
  layers: Layer[];
  createItemAction: BoundAction;
  onDone: () => void;
  onCancel: () => void;
}) {
  const wrappedAction: BoundAction = async (prevState, formData) => {
    const result = await createItemAction(prevState, formData);
    if (result.success) onDone();
    return result;
  };
  const [state, formAction, pending] = useActionState(wrappedAction, {});
  const [type, setType] = useState("text");
  // Tracked, rather than left to the browser's own validation, because the
  // submit button says whether the form is ready before it is pressed - and
  // a button that looks pressable and then does nothing is the thing being
  // fixed here, not a thing to reproduce.
  const [title, setTitle] = useState("");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [mediaUrl, setMediaUrl] = useState("");
  // What the coordinate means, when the photograph has not already said.
  // Starts unanswered on purpose: defaulting it to "found here" would make
  // the honest answer the one that costs a click, and the whole value of the
  // field is that it was actually answered.
  const [claim, setClaim] = useState<
    "surveyed" | "about" | "unplaced" | null
  >(null);
  const [photoCoords, setPhotoCoords] = useState<[number, number] | null>(
    null
  );
  const [checkingExif, setCheckingExif] = useState(false);
  const [exifChecked, setExifChecked] = useState(false);
  const [photoNote, setPhotoNote] = useState<string | null>(null);

  async function handleImageChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    setPhotoCoords(null);
    setExifChecked(false);
    setPhotoNote(null);
    if (!file) return;

    setCheckingExif(true);
    try {
      const prepared = await preparePhoto(file);
      if (prepared.coordinates) setPhotoCoords(prepared.coordinates);

      // Swap in the prepared file before submit. A HEIC can't be displayed by
      // any browser, and a full-resolution original is far larger than the
      // map ever needs - so whichever applies, the original shouldn't be what
      // gets uploaded.
      if (prepared.converted || prepared.resized) {
        const dt = new DataTransfer();
        dt.items.add(prepared.file);
        input.files = dt.files;
        setPhotoNote(
          [
            prepared.converted ? "Converted from HEIC so browsers can show it" : null,
            prepared.resized ? "scaled down to 2400px" : null,
          ]
            .filter(Boolean)
            .join(", ") + "."
        );
      }
    } catch {
      // Unreadable metadata or a failed conversion: leave the original file
      // in place rather than blocking the upload.
    } finally {
      setCheckingExif(false);
      setExifChecked(true);
    }
  }

  const photoCoordsDiffer =
    geometry?.type === "Point" &&
    photoCoords &&
    (photoCoords[0] !== geometry.coordinates[0] ||
      photoCoords[1] !== geometry.coordinates[1]);

  const deviceCoordsDiffer =
    geometry?.type === "Point" &&
    deviceCoords &&
    (deviceCoords[0] !== geometry.coordinates[0] ||
      deviceCoords[1] !== geometry.coordinates[1]);

  // Three answers, not two. Sitting exactly on the instrument's own point is a
  // measurement; sitting somewhere else while still having come from an
  // instrument that knew where it was is a demotion, not a blank. Compared
  // rather than remembered, so nudging the pin changes the answer by itself.
  //
  // A photograph wins over a device fix where both exist, because the picture
  // is the item and the reading belongs to it: a student who stood in one
  // place and photographed something across the street is describing the
  // thing photographed.
  const locatedBy = photoCoords
    ? photoCoordsDiffer
      ? "moved"
      : "photo"
    : deviceCoords
      ? deviceCoordsDiffer
        ? "moved"
        : "device"
      : null;

  // A photo is the substance of an image item and illustrative on a note or a
  // citation, so all of them offer the field - but only the first kind offers
  // to take the item's location from the photo. A cover picked to illustrate a
  // note, or the jacket of a book being cited, was often taken somewhere else
  // entirely, and offering to move the item there would be wrong more often
  // than right.
  const isCover = COVER_IMAGE_TYPES.has(type);
  const showImage = showsImage(type);
  const offerPhotoLocation = type === "image" || type === "composite";
  const urlFirst = URL_FIRST_TYPES.has(type);
  const showMedia =
    type === "interview" || type === "document" || type === "composite";
  const showAudio = AUDIO_TYPES.has(type);
  const showAttribution = type !== "text" && type !== "data";

  // What the button is waiting for. A grey button on its own is a dead end -
  // it is pressed, nothing happens, and nothing on the screen says why - so
  // the same check that greys it writes the line underneath it.
  // Nothing to ask when there is no coordinate: the item is unplaced by
  // construction and the question was settled before the form opened.
  const askPlacement = geometry !== null && asksPlacement(type, locatedBy);
  const missing = [
    title.trim() ? null : "a title",
    requiresImage(type) && !imageFile ? "an image file" : null,
    urlFirst && !mediaUrl.trim() ? "a link" : null,
    askPlacement && !claim ? "what this pin means" : null,
  ].filter((m): m is string => m !== null);
  const ready = missing.length === 0;

  // Which field carries this type's substance. Where that substance is a
  // file or a link rather than words, it is asked for directly under the
  // title: those two together are the item, and everything below them -
  // caption, attribution, tags, date, layer - describes something that has
  // to exist first.
  const primary = PRIMARY_FIELD[type];

  // Each block is built once and placed in one of two positions, so a field
  // never drifts apart from the notes that belong to it - the EXIF reading
  // and the "use this location" offer move with the image field.
  const imageBlock = showImage ? (
    <>
      <FileField
        name="image"
        accept="image/*"
        label={isCover ? "Cover image (optional)" : "Image"}
        required={requiresImage(type)}
        onChange={offerPhotoLocation ? handleImageChange : undefined}
        onFile={setImageFile}
      />
      {checkingExif && <p className="text-xs text-ink-muted">Reading photo…</p>}
      {photoNote && !checkingExif && (
        <p className="text-xs text-ink-secondary">{photoNote}</p>
      )}
      {exifChecked && !checkingExif && !photoCoords && offerPhotoLocation && (
        <p className="text-xs text-ink-muted">
          No location data found in this photo.
        </p>
      )}
      {photoCoordsDiffer && (
        <div className="flex items-center justify-between rounded bg-blue-50 px-2 py-1.5 text-xs text-blue-800">
          <span>
            📍 Photo taken at {photoCoords[1].toFixed(5)},{" "}
            {photoCoords[0].toFixed(5)}
          </span>
          <button
            type="button"
            onClick={() =>
              onGeometryChange({ type: "Point", coordinates: photoCoords })
            }
            className="font-medium underline"
          >
            Use this location
          </button>
        </div>
      )}
    </>
  ) : null;

  const urlBlock = urlFirst ? (
    <label className="flex flex-col gap-1 text-xs text-ink-secondary">
      <span>
        {type === "video" ? "Video link" : "Web address"}
        <RequiredMark />
      </span>
      <input
        type="url"
        name="media_url"
        required
        value={mediaUrl}
        onChange={(e) => setMediaUrl(e.target.value)}
        placeholder={
          type === "video" ? "https://youtube.com/watch?v=…" : "https://…"
        }
        className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
      />
      {type === "video" && (
        <span className="text-[11px] text-ink-muted">
          YouTube and Vimeo links play in place. Anything else is kept as a
          link.
        </span>
      )}
    </label>
  ) : null;

  const mediaBlock = showMedia ? (
    <>
      <FileField
        name="media_file"
        accept="audio/*,video/*,application/pdf"
        label="Audio / video / document file"
      />
      <input
        type="text"
        name="media_url"
        placeholder="or paste a link (YouTube, Vimeo, SoundCloud…)"
        className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
      />
    </>
  ) : null;

  const audioBlock = showAudio ? (
    <FileField
      name="media_file"
      accept="audio/*"
      label="Recording"
      hint="The sound itself. Describe it above as well — a recording without words is hard to search and impossible to skim."
    />
  ) : null;

  return (
    <form
      action={formAction}
      // Ahead of the panels below md: this form is what pressing Here or
      // dropping a point just produced, and it is not something to go looking
      // for.
      className="flex flex-col gap-2 border-t border-rule p-4 max-md:order-[-1]"
    >
      <p className="label">
        {geometry ? `New item — ${geometryLabel(geometry)}` : "New source — no location"}
      </p>
      {geometry && (
        <input type="hidden" name="geometry" value={JSON.stringify(geometry)} />
      )}
      {/* With no geometry there is nothing to ask: the item is unplaced by
          construction, and the claim is settled before the form opens. */}
      <input
        type="hidden"
        name="located_by"
        value={geometry ? (locatedBy ?? claim ?? "") : "unplaced"}
      />
      <input type="hidden" name="type" value={type} />

      <select
        value={type}
        onChange={(e) => {
          const next = e.target.value;
          setType(next);
          // The field unmounts with the type, taking the chosen file with
          // it, so the state that gates the button has to go too.
          if (!showsImage(next)) setImageFile(null);
        }}
        className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
      >
        {TYPE_OPTIONS.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>

      <label className="flex flex-col gap-1 text-xs text-ink-secondary">
        <span>
          Title
          <RequiredMark />
        </span>
        <input
          type="text"
          name="title"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What is this, in a few words"
          className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
        />
      </label>

      {primary === "url" && urlBlock}
      {primary === "media" && mediaBlock}
      {primary === "audio" && audioBlock}
      {primary === "image" && imageBlock}

      {looseAccuracy !== null && (
        <p className="rounded-lg border border-rule bg-card px-2.5 py-2 text-xs leading-relaxed text-ink-secondary">
          Your device is only sure of this to about {looseAccuracy}m, so it is
          not recorded as a measurement — anything looser than{" "}
          {MEASURED_WITHIN_METRES}m could be the wrong street. Drag the pin to
          where you are standing, then say what it means.
        </p>
      )}

      {/* Said rather than asked. The device has already answered the question
          the fieldset below would put, and the student should be able to see
          what is being recorded on their behalf - including that dragging
          the pin gives the reading up. */}
      {deviceCoords && !photoCoords && (
        <p className="rounded-lg bg-blue-50 px-2.5 py-2 text-xs leading-relaxed text-blue-800">
          {deviceCoordsDiffer ? (
            <>
              Moved off the measured spot. Recorded as a position someone set
              by hand.{" "}
              <button
                type="button"
                onClick={() =>
                  onGeometryChange({ type: "Point", coordinates: deviceCoords })
                }
                className="font-medium underline"
              >
                Put it back
              </button>
            </>
          ) : (
            <>
              Measured here by your device. Drag the pin and it becomes a
              hand-placed point instead.
            </>
          )}
        </p>
      )}

      {/* Asked at the moment of entry, because nobody can reconstruct it in
          March. Required, and with nothing pre-selected: a default of "found
          here" would make the honest answer the one that costs a click. */}
      {askPlacement && (
        <fieldset className="rounded-lg border border-rule bg-card px-2.5 py-2">
          <legend className="label px-1">
            This pin
            <RequiredMark />
          </legend>
          <div className="flex flex-col gap-1.5">
            {(
              [
                ["surveyed", "Found here", "Recorded at this spot."],
                [
                  "about",
                  "About here",
                  "Refers to this place. Made somewhere else.",
                ],
                [
                  "unplaced",
                  "Nowhere",
                  "Has no location. Goes in the margin beside the map.",
                ],
              ] as const
            ).map(([value, label, hint]) => (
              <label
                key={value}
                className="flex cursor-pointer items-start gap-2 text-[13px]"
              >
                <input
                  type="radio"
                  name="placement_claim"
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
          </div>
        </fieldset>
      )}

      {/* Grows with what is typed. At a fixed three rows the box itself said
          how much was wanted, and everyone believed it. The note can also be
          rewritten later from the item's own panel, which it could not be
          when this was the only chance to write one. */}
      <textarea
        name="body"
        rows={3}
        dir="auto"
        placeholder={bodyLabelFor(type)}
        onInput={(e) => {
          const field = e.currentTarget;
          field.style.height = "auto";
          field.style.height = `${field.scrollHeight}px`;
        }}
        className="resize-none overflow-hidden rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
      />
      {showAttribution && (
        <input
          type="text"
          name="attribution"
          placeholder="Attribution (interviewee, source, citation…)"
          className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
        />
      )}
      <input
        type="text"
        name="tags"
        placeholder="Tags, comma separated"
        className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
      />
      <label className="flex flex-col gap-1 text-xs text-ink-secondary">
        Date
        <input
          type="date"
          name="date_start"
          className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
        />
      </label>
      <select
        name="layer_id"
        className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
        defaultValue=""
      >
        <option value="">No layer</option>
        {layers.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>

      {primary !== "url" && urlBlock}
      {primary !== "media" && mediaBlock}
      {primary !== "audio" && audioBlock}
      {primary !== "image" && imageBlock}

      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={pending || !ready}
          className="press self-start rounded-md bg-ink px-4 py-1.5 text-[13px] font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          {pending ? "Saving…" : "Add item"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded px-3 py-1.5 text-sm text-ink-secondary"
        >
          Cancel
        </button>
        {!ready && !pending && (
          <span className="text-[11px] text-ink-muted">
            Still needs {missing.join(" and ")}.
          </span>
        )}
      </div>
      {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
    </form>
  );
}

function ItemDetail({
  item,
  layers,
  allItems,
  linked,
  memberNames,
  currentUserId,
  canUndoMove,
  onUndoMove,
  moveError,
  deleteItemAction,
  updateItemLayerAction,
  updateItemUrlAction,
  updateItemTitleAction,
  updateItemBodyAction,
  updateItemCategoryAction,
  updateItemTagsAction,
  createItemLinkAction,
  deleteItemLinkAction,
  onFollowLink,
  onMove,
  originalPoint,
  onReturn,
  onPlaceAtPhoto,
  onPlaceByCoordinate,
  onRestateCoordinate,
  onUnplace,
  onClose,
}: {
  item: Item;
  layers: Layer[];
  allItems: Item[];
  linked: { link: ItemLink; other: Item }[];
  memberNames: Record<string, string>;
  currentUserId: string;
  canUndoMove: boolean;
  onUndoMove: () => void;
  moveError: string | null;
  deleteItemAction: (itemId: string) => Promise<ActionResult>;
  updateItemLayerAction: (
    itemId: string,
    layerId: string | null
  ) => Promise<ActionResult>;
  updateItemUrlAction: (itemId: string, url: string) => Promise<ActionResult>;
  updateItemTitleAction: (
    itemId: string,
    title: string
  ) => Promise<ActionResult>;
  updateItemBodyAction: (
    itemId: string,
    body: string
  ) => Promise<ActionResult>;
  updateItemCategoryAction: (
    itemId: string,
    category: string | null
  ) => Promise<ActionResult>;
  updateItemTagsAction: (
    itemId: string,
    tags: string[]
  ) => Promise<ActionResult>;
  createItemLinkAction: (
    itemId: string,
    otherItemId: string,
    note: string | null
  ) => Promise<ActionResult>;
  deleteItemLinkAction: (linkId: string) => Promise<ActionResult>;
  onFollowLink: (item: Item) => void;
  onMove: () => void;
  originalPoint: [number, number] | null;
  onReturn: () => Promise<void>;
  onPlaceAtPhoto: (point: [number, number]) => Promise<string | null>;
  onPlaceByCoordinate: (
    point: [number, number],
    claim: "surveyed" | "about"
  ) => Promise<string | null>;
  onRestateCoordinate: (
    point: [number, number],
    claim: "surveyed" | "about"
  ) => Promise<string | null>;
  onUnplace: () => Promise<void>;
  onClose: () => void;
}) {
  const [returning, setReturning] = useState(false);
  const [unplacing, setUnplacing] = useState(false);
  const [layerId, setLayerId] = useState(item.layer_id ?? "");
  const [savingLayer, setSavingLayer] = useState(false);
  // "" is the automatic setting - the guess from the item's type. It is a real
  // choice a reader can return to, not the absence of one.
  const [category, setCategory] = useState(item.category ?? "");
  const [savingCategory, setSavingCategory] = useState(false);
  const [tagsInput, setTagsInput] = useState((item.tags ?? []).join(", "));
  const [linkTarget, setLinkTarget] = useState("");
  const [linkQuery, setLinkQuery] = useState("");
  const [linkNote, setLinkNote] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const alreadyLinked = new Set(linked.map((l) => l.other.id));
  const linkCandidates = allItems.filter(
    (i) => i.id !== item.id && !alreadyLinked.has(i.id)
  );
  // Same matcher the map search uses, so "find the item I'm thinking of"
  // behaves identically in both places.
  const matchingCandidates = linkCandidates.filter((i) =>
    matchesQuery(i, linkQuery)
  );
  const selectedTarget = linkCandidates.find((i) => i.id === linkTarget);

  async function handleCreateLink() {
    setLinking(true);
    setLinkError(null);
    const result = await createItemLinkAction(
      item.id,
      linkTarget,
      linkNote || null
    );
    setLinking(false);
    if (result.error) {
      setLinkError(result.error);
    } else {
      setLinkTarget("");
      setLinkNote("");
      setLinkQuery("");
    }
  }

  async function handleLayerChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const value = e.target.value;
    setLayerId(value);
    setSavingLayer(true);
    await updateItemLayerAction(item.id, value || null);
    setSavingLayer(false);
  }

  async function handleTagsBlur() {
    const tags = tagsInput
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    await updateItemTagsAction(item.id, tags);
  }

  const layer = layers.find((l) => l.id === layerId);

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-rule px-5 py-3">
        <p className="label flex min-w-0 items-center gap-2">
          {layer && (
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-full"
              style={{ background: layer.color || UNASSIGNED_COLOR }}
            />
          )}
          <span className="truncate">
            {TYPE_OPTIONS.find((t) => t.value === item.type)?.label ??
              item.type}
            {layer && <> &middot; {layer.name}</>}
          </span>
        </p>
        <button
          type="button"
          onClick={onClose}
          className="press shrink-0 rounded-lg border border-rule px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink"
        >
          Close
        </button>
      </div>

      {/* What it is comes first, to be read; how it is filed comes after. */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5 *:shrink-0">
        <EditableTitle
          title={item.title || "Untitled"}
          onSave={async (next) => {
            const result = await updateItemTitleAction(item.id, next);
            return result?.error ?? null;
          }}
        />

        {item.attribution && (
          <p
            dir="auto"
            className="-mt-2 text-[14px] italic leading-snug text-ink-secondary"
          >
            — {item.attribution}
          </p>
        )}

        {item.media?.map((m, i) => {
          if (m.type === "image") {
            return <ItemImage key={i} url={m.url} alt={item.title ?? ""} />;
          }
          if (m.type === "audio") {
            return <audio key={i} controls src={mediaSrc(m.url)} className="w-full" />;
          }
          if (m.type === "video") {
            return (
              <video key={i} controls src={mediaSrc(m.url)} className="w-full rounded-xl" />
            );
          }
          return (
            <EmbeddedLink
              key={i}
              url={m.url}
              onSave={
                // Only the address the item was made from, not links added
                // beside it.
                i === item.media?.findIndex((x) => x.type === "embed") &&
                item.created_by &&
                item.created_by === currentUserId
                  ? async (next) => {
                      const result = await updateItemUrlAction(item.id, next);
                      return result?.error ?? null;
                    }
                  : undefined
              }
            />
          );
        })}

        {/* Always rendered, even with nothing in it: an item saved without a
            note had no way to ever gain one. */}
        <EditableBody
          body={item.body}
          label={bodyNameFor(item.type)}
          onSave={async (next) => {
            const result = await updateItemBodyAction(item.id, next);
            return result?.error ?? null;
          }}
        />

        <div className="grid grid-cols-1 gap-3 border-t border-rule pt-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
            Layer
            <select
              value={layerId}
              onChange={handleLayerChange}
              disabled={savingLayer}
              className="rounded-lg border border-rule bg-card px-2.5 py-2 text-[14px] text-ink outline-none focus:border-ink-muted"
            >
              <option value="">No layer</option>
              {layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>

          {/* Theory or field - which section of the published collection this
              lands in. Automatic reads the item's type; the named options
              overrule it, for the cases the type gets wrong. */}
          <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
            Category
            <select
              value={category}
              disabled={savingCategory}
              onChange={async (e) => {
                const next = e.target.value;
                setCategory(next);
                setSavingCategory(true);
                await updateItemCategoryAction(
                  item.id,
                  next === "" ? null : next
                );
                setSavingCategory(false);
              }}
              className="rounded-lg border border-rule bg-card px-2.5 py-2 text-[14px] text-ink outline-none focus:border-ink-muted"
            >
              <option value="">
                Auto &middot;{" "}
                {
                  CATEGORIES.find((c) => c.id === defaultCategory(item.type))
                    ?.label
                }
              </option>
              {CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            {item.category && (
              <span className="text-[11px] text-ink-muted">
                set by hand &mdash; now {itemCategory(item)}
              </span>
            )}
          </label>

          <label className="flex flex-col gap-1 text-[12px] text-ink-secondary sm:col-span-2">
            Tags
            <input
              type="text"
              dir="auto"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              onBlur={handleTagsBlur}
              placeholder="comma, separated, tags"
              className="rounded-lg border border-rule bg-card px-2.5 py-2 text-[14px] text-ink outline-none focus:border-ink-muted"
            />
          </label>
        </div>

      <div className="flex flex-col gap-2 border-t border-rule pt-3">
        <p className="label">
          Linked items
        </p>

        {linked.length === 0 && (
          <p className="text-sm text-ink-muted">
            Not linked to anything yet.
          </p>
        )}

        <ul className="flex flex-col gap-2">
          {linked.map(({ link, other }) => (
            <li key={link.id} className="flex flex-col gap-0.5">
              <div className="flex items-start justify-between gap-2">
                <button
                  dir="auto"
                  onClick={() => onFollowLink(other)}
                  className="flex-1 text-start text-sm text-blue-600 underline"
                >
                  {other.title || "Untitled"}
                </button>
                <form
                  action={async () => {
                    await deleteItemLinkAction(link.id);
                  }}
                >
                  <button
                    type="submit"
                    className="text-xs text-ink-muted underline hover:text-red-600"
                  >
                    Unlink
                  </button>
                </form>
              </div>
              {link.note && (
                <span dir="auto" className="text-xs text-ink-secondary">
                  {link.note}
                </span>
              )}
            </li>
          ))}
        </ul>

        {linkCandidates.length > 0 && (
          <div className="flex flex-col gap-2 pt-1">
            {selectedTarget ? (
              // Chosen: confirm what's being linked, and why.
              <div className="flex flex-col gap-2 rounded border border-rule p-2">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-medium">
                    {selectedTarget.title || "Untitled"}
                  </span>
                  <button
                    onClick={() => {
                      setLinkTarget("");
                      setLinkError(null);
                    }}
                    className="text-xs text-ink-muted underline"
                  >
                    Change
                  </button>
                </div>
                <input
                  type="text"
                  value={linkNote}
                  onChange={(e) => setLinkNote(e.target.value)}
                  placeholder="How are they related? (optional)"
                  className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
                />
                <button
                  onClick={handleCreateLink}
                  disabled={linking}
                  className="press self-start rounded-md bg-ink px-4 py-1.5 text-[13px] font-medium text-white disabled:opacity-40"
                >
                  {linking ? "Linking…" : "Add link"}
                </button>
              </div>
            ) : (
              <>
                <input
                  type="search"
                  value={linkQuery}
                  onChange={(e) => setLinkQuery(e.target.value)}
                  placeholder="Link to… search by title, text, tag"
                  className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
                />
                {/* Nothing is listed until it is asked for: every other item
                    in the project would bury what this window is about. */}
                {linkQuery.trim() && (
                  <>
                    <ul className="flex max-h-48 flex-col overflow-y-auto">
                      {matchingCandidates.slice(0, 30).map((i) => (
                        <li key={i.id}>
                          <button
                            onClick={() => {
                              setLinkTarget(i.id);
                              setLinkQuery("");
                            }}
                            className="w-full truncate py-1 text-left text-sm text-blue-600 underline"
                          >
                            {i.title || "Untitled"}
                          </button>
                        </li>
                      ))}
                    </ul>
                    {matchingCandidates.length === 0 && (
                      <p className="text-sm text-ink-muted">
                        No items match “{linkQuery}”.
                      </p>
                    )}
                    {matchingCandidates.length > 30 && (
                      <p className="text-xs text-ink-muted">
                        Showing the first 30 — keep typing to narrow.
                      </p>
                    )}
                  </>
                )}
              </>
            )}
            {linkError && (
              <p className="text-sm text-red-600">{linkError}</p>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1 border-t border-rule pt-4">
        {item.date_start && (
          <p className="text-xs text-ink-muted">{item.date_start}</p>
        )}

        <p className="text-xs text-ink-muted">
          {item.created_by
            ? `Added by ${memberNames[item.created_by] ?? "a former member"}`
            : "Added before authorship was recorded"}
        </p>

        {!item.geometry ? (
          <div className="flex flex-col gap-0.5">
            <p className="text-xs text-ink-muted">
              No location — shown in the margin beside the map, in the order it
              was added
            </p>
            <PlaceByCoordinate onPlace={onPlaceByCoordinate} />
          </div>
        ) : item.geometry.type === "Point" ? (
          <div className="flex flex-col gap-0.5">
            <p className="text-xs text-ink-muted">
              {item.geometry.coordinates[1].toFixed(5)},{" "}
              {item.geometry.coordinates[0].toFixed(5)}
            </p>
            <button
              type="button"
              onClick={onMove}
              className="press my-1 self-start rounded-lg border border-rule px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink"
            >
              Move on the map
            </button>
            {/* Correcting and withdrawing are offered only for a position
                somebody stated, which is the one kind that can be restated or
                taken back without destroying a reading. A measured point has
                "Move on the map" above and, for a photograph, its own way
                back. See `isPersonsClaim`. */}
            {isPersonsClaim(item.located_by) && (
              <div className="flex flex-col items-start gap-1">
                <PlaceByCoordinate
                  key={item.geometry.coordinates.join(",")}
                  onPlace={onRestateCoordinate}
                  label="Type a corrected coordinate"
                  action="Correct it"
                  current={[
                    item.geometry.coordinates[0],
                    item.geometry.coordinates[1],
                  ]}
                  initialClaim={
                    item.located_by === "about" ? "about" : "surveyed"
                  }
                />
                <button
                  type="button"
                  disabled={unplacing}
                  onClick={async () => {
                    if (
                      !(await askConfirm(
                        "Take the location off this item?\n\nIt goes back to the margin beside the map, with the rest of the material that has no position. This coordinate is not kept — write it down first if you want it.",
                        { ok: "Take it off", danger: true }
                      ))
                    ) {
                      return;
                    }
                    setUnplacing(true);
                    await onUnplace();
                    setUnplacing(false);
                  }}
                  className="press rounded-lg border border-rule px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink disabled:opacity-50"
                >
                  {unplacing ? "Taking it off…" : "Take the location off"}
                </button>
              </div>
            )}
            {originalPoint && (
              <div className="flex flex-col items-start gap-1">
                <p className="text-xs text-ink-muted">
                  Originally at {originalPoint[1].toFixed(5)},{" "}
                  {originalPoint[0].toFixed(5)}
                </p>
                <button
                  type="button"
                  disabled={returning}
                  onClick={async () => {
                    if (
                      !(await askConfirm(
                        "Return this point to where it was before it was first moved?",
                        { ok: "Return it" }
                      ))
                    ) {
                      return;
                    }
                    setReturning(true);
                    await onReturn();
                    setReturning(false);
                  }}
                  className="press rounded-lg border border-rule px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink disabled:opacity-50"
                >
                  {returning ? "Returning…" : "Return to original position"}
                </button>
              </div>
            )}
            {/* "moved" is a point that began where a photo put it. With no
                saved original - moved before one was kept - the photo is
                still a record of where that was. */}
            {!originalPoint && item.located_by === "moved" && (
              <PhotoLocation
                imageUrl={
                  item.media?.find((m) => m.type === "image")?.url ?? null
                }
                takenOn={item.date_start}
                onPlace={onPlaceAtPhoto}
              />
            )}
            {canUndoMove && (
              <button
                onClick={onUndoMove}
                className="self-start text-xs text-blue-600 underline"
              >
                Undo move
              </button>
            )}
            {moveError && <p className="text-xs text-red-600">{moveError}</p>}
          </div>
        ) : (
          <p className="text-xs text-ink-muted">
            {item.geometry.type === "LineString" ? "Line" : "Region"} — drawn
            shapes can&apos;t be moved yet
          </p>
        )}
      </div>

      <form
        action={async () => {
          const sure = await askConfirm(
            `Delete "${item.title || "this item"}"? You can restore it from the Trash panel.`,
            { ok: "Delete item", danger: true }
          );
          if (!sure) return;
          await deleteItemAction(item.id);
          onClose();
        }}
      >
        <button type="submit" className="text-sm text-red-600 underline">
          Delete item
        </button>
      </form>
      </div>
    </>
  );
}

function BaseMapPanel({
  project,
  setBaseMapAction,
  clearBaseMapAction,
}: {
  project: Project;
  setBaseMapAction: BoundAction;
  clearBaseMapAction: () => Promise<ActionResult>;
}) {
  const [state, formAction, pending] = useActionState(setBaseMapAction, {});

  return (
    <div className="flex flex-col gap-3 p-4">
      <p className="text-xs text-ink-secondary">
        Overlay a custom (e.g. historical) map image, positioned by its
        corner coordinates. It renders on top of the standard base map.
      </p>

      {project.base_map_image_url && (
        <form
          action={async () => {
            await clearBaseMapAction();
          }}
        >
          <button
            type="submit"
            className="text-sm text-red-600 underline"
          >
            Remove current overlay
          </button>
        </form>
      )}

      <form action={formAction} className="flex flex-col gap-2">
        <input type="file" name="image" accept="image/*" required className="text-sm" />
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            North (lat)
            <input
              name="north"
              type="number"
              step="any"
              required
              className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            South (lat)
            <input
              name="south"
              type="number"
              step="any"
              required
              className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            West (lng)
            <input
              name="west"
              type="number"
              step="any"
              required
              className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            East (lng)
            <input
              name="east"
              type="number"
              step="any"
              required
              className="rounded-lg border border-rule bg-card px-2.5 py-1.5 text-[13px] outline-none focus:border-ink-muted"
            />
          </label>
        </div>
        <button
          type="submit"
          disabled={pending}
          className="press self-start rounded-md bg-ink px-4 py-1.5 text-[13px] font-medium text-white disabled:opacity-40"
        >
          {pending ? "Uploading…" : "Set base map"}
        </button>
        {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
      </form>
    </div>
  );
}
