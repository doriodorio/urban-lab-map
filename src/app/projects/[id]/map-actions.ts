"use server";

import { revalidatePath } from "next/cache";
import { asPlacement } from "@/lib/placement";
import { createClient } from "@/lib/supabase/server";
import { placeConnected } from "./board/place-connected";
import { MAP_STYLES } from "@/lib/base-maps";
import { CATEGORIES } from "@/lib/categories";
import { readHttpUrl } from "@/lib/http-url";

type ActionResult = { error?: string; success?: boolean };

export async function createLayer(
  projectId: string,
  _prevState: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const name = (formData.get("name") as string)?.trim();
  const color = (formData.get("color") as string) || "#3b82f6";

  if (!name) {
    return { error: "Name is required." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("layers")
    .insert({ project_id: projectId, name, color });

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

/**
 * Remember the base map this project is arranged on, so the published view
 * opens on the same map rather than a global default.
 *
 * Any member can set it: the base map is a property of the project the group
 * is building together, not of the person who happened to click last.
 */
export async function updateBaseMapStyle(
  projectId: string,
  styleId: string
): Promise<ActionResult> {
  // The id is written into the project row and later used to pick a style, so
  // it is checked against the real list rather than stored as free text.
  if (!MAP_STYLES.some((s) => s.id === styleId)) {
    return { error: "Unknown base map." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("projects")
    .update({ base_map_style: styleId })
    .eq("id", projectId);

  if (error) {
    return { error: error.message };
  }

  // Deliberately no revalidatePath: the editor already shows the new base map,
  // and re-rendering the whole page under someone mid-edit to confirm what
  // they just did would cost more than it tells them.
  return { success: true };
}

export async function updateLayer(
  projectId: string,
  layerId: string,
  name: string,
  color: string
): Promise<ActionResult> {
  const trimmed = name.trim();
  if (!trimmed) {
    return { error: "Name is required." };
  }
  // The colour reaches the map as an inline style and an SVG stroke, so it is
  // checked here rather than trusted from the picker.
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
    return { error: "Colour must be a hex value like #3b82f6." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("layers")
    .update({ name: trimmed, color })
    .eq("id", layerId)
    .eq("project_id", projectId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

export async function deleteLayer(projectId: string, layerId: string) {
  const supabase = await createClient();
  const { error } = await supabase.from("layers").delete().eq("id", layerId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

async function uploadFile(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectId: string,
  file: File
) {
  const ext = file.name.split(".").pop() || "bin";
  const path = `${projectId}/${crypto.randomUUID()}.${ext}`;

  const { error } = await supabase.storage
    .from("project-media")
    .upload(path, file, { contentType: file.type });

  if (error) {
    throw new Error(error.message);
  }

  const {
    data: { publicUrl },
  } = supabase.storage.from("project-media").getPublicUrl(path);

  return publicUrl;
}

const VALID_TYPES = [
  "image",
  "text",
  "sound",
  "smell",
  "touch",
  "quote",
  "interview",
  "document",
  "data",
  "link",
  "video",
  "composite",
];

type ValidGeometry =
  | { type: "Point"; coordinates: [number, number] }
  | { type: "LineString"; coordinates: [number, number][] }
  | { type: "Polygon"; coordinates: [number, number][][] };

function isPosition(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number" &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    value[0] >= -180 &&
    value[0] <= 180 &&
    value[1] >= -90 &&
    value[1] <= 90
  );
}

/** True when at least two of the positions differ - i.e. the shape has extent. */
function hasDistinctPositions(positions: [number, number][]) {
  const [firstLng, firstLat] = positions[0];
  return positions.some(([lng, lat]) => lng !== firstLng || lat !== firstLat);
}

/**
 * Checks a geometry is actually one of the three shapes the map can draw.
 *
 * The column is `jsonb not null`, which accepts any valid JSON - so without
 * this, `"hello"` or `{}` inserts happily and then renders as nothing at all:
 * the editor matches on `geometry.type`, finds no branch, and draws neither a
 * marker nor a shape. The item exists, counts toward the project, and can't
 * be seen, selected or deleted through the UI. Better to reject it here.
 */
function parseGeometry(raw: string): ValidGeometry | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object") return null;
  const geometry = parsed as { type?: unknown; coordinates?: unknown };

  if (geometry.type === "Point") {
    return isPosition(geometry.coordinates)
      ? { type: "Point", coordinates: geometry.coordinates }
      : null;
  }

  if (geometry.type === "LineString") {
    const line = geometry.coordinates;
    if (!Array.isArray(line) || line.length < 2) return null;
    if (!line.every(isPosition)) return null;
    // Two vertices at the same place is valid GeoJSON and draws nothing: no
    // marker, because it is not a Point, and no line, because it has no
    // length. The item then exists, counts, stretches the project perimeter,
    // and cannot be seen or clicked on the map. One got into this project that
    // way. A line needs at least two distinct points.
    if (!hasDistinctPositions(line)) return null;
    return { type: "LineString", coordinates: line };
  }

  if (geometry.type === "Polygon") {
    const rings = geometry.coordinates;
    if (!Array.isArray(rings) || rings.length === 0) return null;
    for (const ring of rings) {
      // A closed ring needs at least a triangle plus the repeated first point.
      if (!Array.isArray(ring) || ring.length < 4) return null;
      if (!ring.every(isPosition)) return null;
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) return null;
      // Same trap as a zero-length line: a ring whose points coincide encloses
      // nothing and renders as nothing.
      if (!hasDistinctPositions(ring)) return null;
    }
    return { type: "Polygon", coordinates: rings };
  }

  return null;
}

/**
 * A position on the project's board, if the form carried one.
 *
 * Bounded so a bad number cannot put a card somewhere nobody can scroll to,
 * which is the same as deleting it but looks like a drawing bug. Null when
 * absent, which is every item made on the map.
 */
function readCanvas(raw: unknown): { x: number; y: number; w: number } | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const { x, y, w } = parsed;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w)) {
      return null;
    }
    const nx = x as number;
    const ny = y as number;
    if (Math.abs(nx) > 100_000 || Math.abs(ny) > 100_000) return null;
    return {
      x: Math.round(nx),
      y: Math.round(ny),
      w: Math.round(Math.min(1600, Math.max(80, w as number))),
    };
  } catch {
    return null;
  }
}

export async function createItem(
  projectId: string,
  _prevState: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const title = (formData.get("title") as string)?.trim();
  const body = (formData.get("body") as string)?.trim() || null;
  const attribution = (formData.get("attribution") as string)?.trim() || null;
  const layerId = (formData.get("layer_id") as string) || null;
  const type = (formData.get("type") as string) || "text";
  const dateStart = (formData.get("date_start") as string) || null;
  const tagsRaw = (formData.get("tags") as string) || "";
  const tags = tagsRaw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const geometryRaw = formData.get("geometry") as string;
  const image = formData.get("image") as File | null;
  const mediaFile = formData.get("media_file") as File | null;
  const mediaUrl = (formData.get("media_url") as string)?.trim() || null;
  // 'surveyed' and 'about' come from the question the form asks when the
  // photograph has not answered for itself; 'photo' and 'moved' come from the
  // EXIF read. Anything else is discarded rather than stored, so the column
  // can only ever hold a claim this app knows how to draw.
  const locatedBy = asPlacement(formData.get("located_by"));
  // Where this lands on the project's board, when it was made there rather
  // than on the map - a file dragged onto it, or a card typed into it. A
  // layout fact and never a location: see supabase/canvas_board.sql.
  const canvas = readCanvas(formData.get("canvas"));

  if (!title) {
    return { error: "Title is required." };
  }
  if (!VALID_TYPES.includes(type)) {
    return { error: "Invalid item type." };
  }
  // An unplaced item is stored with no coordinate at all. Any position it
  // appears at is worked out when the map is drawn, from the perimeter's
  // corner, and is never written here: a stored corner would show up in a
  // GeoJSON export as a tight cluster of points and read as evidence.
  const geometry = locatedBy === "unplaced" ? null : parseGeometry(geometryRaw);
  if (!geometry && locatedBy !== "unplaced") {
    return { error: "Missing or invalid map location." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const media: { url: string; type: string }[] = [];
  try {
    if (image && image.size > 0) {
      media.push({ url: await uploadFile(supabase, projectId, image), type: "image" });
    }
    if (mediaFile && mediaFile.size > 0) {
      const kind = mediaFile.type.startsWith("audio")
        ? "audio"
        : mediaFile.type.startsWith("video")
        ? "video"
        : "document";
      media.push({ url: await uploadFile(supabase, projectId, mediaFile), type: kind });
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : "File upload failed." };
  }
  if (mediaUrl) {
    const link = readHttpUrl(mediaUrl);
    if ("error" in link) {
      return link;
    }
    media.push({ url: link.url, type: "embed" });
  }

  const { error } = await supabase.from("items").insert({
    project_id: projectId,
    layer_id: layerId || null,
    type,
    geometry,
    title,
    body,
    attribution,
    tags,
    date_start: dateStart || null,
    media,
    created_by: user?.id ?? null,
    located_by: locatedBy,
    canvas,
  });

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

/**
 * Giving an item with no coordinate its first one.
 *
 * Until this existed, an item that arrived unplaced stayed unplaced forever.
 * `updateItemGeometry` below refuses anything whose geometry is not already a
 * Point - correctly, since its job is moving an existing pin and demoting the
 * claim that pin was making - and nothing else wrote a geometry after an item
 * was created. So a board import, or a photograph from a camera with no GPS,
 * landed in the margin strip and could only be placed by deleting it and
 * making it again.
 *
 * The claim is the whole point of a separate action. A coordinate that
 * someone typed in is 'surveyed' or 'about' and can never be anything else:
 * nothing measured it. Keeping this apart from the move path means neither
 * can be mistaken for the other, and means the move path's rule - that a
 * dragged instrument reading becomes 'moved' - is not quietly reachable by an
 * item that never had a reading to demote.
 */
export async function placeUnplacedItem(
  projectId: string,
  itemId: string,
  lng: number,
  lat: number,
  claim: "surveyed" | "about"
): Promise<ActionResult> {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    return { error: "Invalid coordinates." };
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { error: "Coordinates out of range." };
  }
  if (claim !== "surveyed" && claim !== "about") {
    return { error: "A typed coordinate can only be surveyed or about." };
  }

  const supabase = await createClient();

  // `is("geometry", null)` is the guard that matters: it is what keeps this
  // off items that already have a position, whose claim is someone else's to
  // change. Done as a condition on the write rather than a read-then-write so
  // that two people placing the same item cannot both succeed.
  const { error, count } = await supabase
    .from("items")
    .update(
      { geometry: { type: "Point", coordinates: [lng, lat] }, located_by: claim },
      { count: "exact" }
    )
    .eq("id", itemId)
    .eq("project_id", projectId)
    .is("geometry", null)
    .is("deleted_at", null);

  if (error) return { error: error.message };
  if (!count) {
    return {
      error:
        "That item already has a location — move it on the map instead.",
    };
  }

  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/projects/${projectId}/board`);
  return { success: true };
}

/**
 * The placements a person stated, as a filter on a write.
 *
 * The companion of `isPersonsClaim` in src/lib/placement.ts, which is the
 * same rule in the browser and carries the reasoning. Written as a PostgREST
 * `or` so that it is a condition on the update rather than something checked
 * beforehand: an item whose claim changed in between is then left alone
 * instead of quietly overwritten.
 */
const PERSONS_OWN_CLAIM = "located_by.in.(surveyed,about),located_by.is.null";

/**
 * A typed coordinate corrected.
 *
 * The same box that places an item out of the margin, offered again once it
 * is placed, because the mistake it exists for does not stop happening after
 * the first save: two digits transposed, a decimal point one place out, the
 * right street and the wrong end of it. Until this existed the only remedy
 * was to drag the pin by eye, which answers a wrong stated position with a
 * guessed one and loses the fact that anybody stated anything.
 *
 * Point to point, so the `items_keep_original_placement` trigger fires and
 * records where the pin was before the correction. That is deliberate: the
 * panel's "Return to original position" then works on a corrected coordinate
 * without any further code, and the superseded position stays readable only
 * to the project's members.
 */
export async function restateCoordinate(
  projectId: string,
  itemId: string,
  lng: number,
  lat: number,
  claim: "surveyed" | "about"
): Promise<ActionResult> {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    return { error: "Invalid coordinates." };
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { error: "Coordinates out of range." };
  }
  if (claim !== "surveyed" && claim !== "about") {
    return { error: "A typed coordinate can only be surveyed or about." };
  }

  const supabase = await createClient();
  const { error, count } = await supabase
    .from("items")
    .update(
      {
        geometry: { type: "Point", coordinates: [lng, lat] },
        located_by: claim,
      },
      { count: "exact" }
    )
    .eq("id", itemId)
    .eq("project_id", projectId)
    .eq("geometry->>type", "Point")
    .or(PERSONS_OWN_CLAIM)
    .is("deleted_at", null);

  if (error) return { error: error.message };
  if (!count) {
    return {
      error:
        "Only a stated position can be retyped — a measured one is moved on the map.",
    };
  }

  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/projects/${projectId}/board`);
  return { success: true };
}

/**
 * A location withdrawn: the item goes back to the margin.
 *
 * The counterpart to `placeUnplacedItem`, and both exist for one reason - a
 * claim about where something is has to be as easy to take back as it was to
 * make, or an archive fills up with positions nobody will stand behind and
 * nobody can remove, which is worse than material with no position at all.
 * The margin is where that material belongs and is already drawn.
 *
 * The coordinate is not kept. The trigger that saves a moved point's original
 * fires only point to point, so there is nowhere to record it - and that is
 * the right behaviour here rather than a gap to close later: a location is
 * sometimes taken off precisely so that the item stops saying where somebody
 * was, and a withdrawal that quietly kept the coordinate for the project's
 * members to read would not be a withdrawal. The confirmation says so in
 * those words before anything is written.
 *
 * Points only. A line or a region is a drawing, and nothing types one back.
 */
export async function unplaceItem(
  projectId: string,
  itemId: string
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error, count } = await supabase
    .from("items")
    .update({ geometry: null, located_by: "unplaced" }, { count: "exact" })
    .eq("id", itemId)
    .eq("project_id", projectId)
    .eq("geometry->>type", "Point")
    .or(PERSONS_OWN_CLAIM)
    .is("deleted_at", null);

  if (error) return { error: error.message };
  if (!count) {
    return {
      error:
        "Only a stated position can be taken off — a measured one is moved on the map.",
    };
  }

  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/projects/${projectId}/board`);
  return { success: true };
}

export async function updateItemGeometry(
  projectId: string,
  itemId: string,
  lng: number,
  lat: number
): Promise<ActionResult> {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    return { error: "Invalid coordinates." };
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { error: "Coordinates out of range." };
  }

  const supabase = await createClient();

  // Only point items are draggable; refuse anything else rather than
  // silently flattening a line or polygon into a single point.
  const { data: item, error: readError } = await supabase
    .from("items")
    .select("geometry, located_by")
    .eq("id", itemId)
    .maybeSingle();

  if (readError) {
    return { error: readError.message };
  }
  if (!item) {
    return { error: "Item not found." };
  }
  if ((item.geometry as { type?: string })?.type !== "Point") {
    return { error: "Only point items can be moved." };
  }

  // Dragging a photograph's own position demotes it rather than erasing it:
  // the picture still came from a camera that knew where it was, we have just
  // stopped trusting that this is the spot. A hand-placed item that gets
  // dragged was never making a claim, so it keeps not making one.
  const wasLocated =
    item.located_by === "photo" || item.located_by === "moved";

  const { error } = await supabase
    .from("items")
    .update({
      geometry: { type: "Point", coordinates: [lng, lat] },
      located_by: wasLocated ? "moved" : item.located_by,
    })
    .eq("id", itemId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

/**
 * A moved photograph, put back where its own metadata places it.
 *
 * Only for a point marked `moved`, which is one that began with a photo's
 * location; this is the one way back to the claim of `photo`. The coordinates
 * are read from the file in the browser.
 */
export async function placeAtPhotoLocation(
  projectId: string,
  itemId: string,
  lng: number,
  lat: number
): Promise<ActionResult> {
  if (
    !Number.isFinite(lng) ||
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return { error: "The photo's coordinates are not usable." };
  }

  const supabase = await createClient();
  const { error, count } = await supabase
    .from("items")
    .update(
      {
        geometry: { type: "Point", coordinates: [lng, lat] },
        located_by: "photo",
      },
      { count: "exact" }
    )
    .eq("id", itemId)
    .eq("project_id", projectId)
    .eq("located_by", "moved")
    .eq("geometry->>type", "Point")
    .is("deleted_at", null);

  if (error) return { error: error.message };
  if (!count) {
    return { error: "This item is not a moved photo point in this project." };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

export async function updateItemTags(
  projectId: string,
  itemId: string,
  tags: string[]
) {
  const supabase = await createClient();
  const { error } = await supabase
    .from("items")
    .update({ tags })
    .eq("id", itemId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

/**
 * Fix an item's title.
 *
 * Open to any project member, unlike the link edit below. A title is a
 * description someone wrote of the material, not the material itself: a typo
 * in it is a shared problem, and the person who can see it is often not the
 * person who made it. The uploaded file is untouched - it is stored under a
 * generated name precisely so that nothing user-facing depends on it.
 *
 * Validated exactly as creation validates it, and no more: required, trimmed,
 * no length limit. A cap here and not there would let a student save a title
 * they could then never edit.
 */
export async function updateItemTitle(
  projectId: string,
  itemId: string,
  title: string
): Promise<ActionResult> {
  const trimmed = title.trim();
  if (!trimmed) {
    return { error: "Title is required." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("items")
    .update({ title: trimmed, updated_at: new Date().toISOString() })
    .eq("id", itemId)
    .eq("project_id", projectId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

/**
 * The item's own text, rewritten.
 *
 * This was the one field an item could never change. Title, tags, layer,
 * link, category and coordinate all had an action; the body was written once,
 * into a three-row box, at the moment of creation - which for most items is
 * the moment someone is standing in the street holding a phone - and then
 * sealed. Writing that cannot be revised is not writing, it is a caption, and
 * the archive shows it: not one item in the database has a body longer than
 * two hundred characters, while the same groups write paragraphs elsewhere.
 *
 * Empty is allowed, unlike a title. A note that turned out to be wrong should
 * be removable without deleting the photograph it was about, and null is how
 * "no note" is already spelled everywhere else.
 *
 * Any member may edit it. That matches the title, and it matches the project:
 * the groups work on one archive together, and v1 settles a collision by last
 * write winning rather than by locking anyone out.
 */
export async function updateItemBody(
  projectId: string,
  itemId: string,
  body: string
): Promise<ActionResult> {
  const trimmed = body.trim() || null;

  const supabase = await createClient();
  const { error } = await supabase
    .from("items")
    .update({ body: trimmed, updated_at: new Date().toISOString() })
    .eq("id", itemId)
    .eq("project_id", projectId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

export async function updateItemLayer(
  projectId: string,
  itemId: string,
  layerId: string | null
) {
  const supabase = await createClient();
  const { error } = await supabase
    .from("items")
    .update({ layer_id: layerId })
    .eq("id", itemId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

// Soft delete: any member can delete any item, so a mistaken click would
// otherwise destroy someone else's work irrecoverably. Restorable from the
// editor's Trash panel via restoreItem().
export async function deleteItem(projectId: string, itemId: string) {
  const supabase = await createClient();
  const { error } = await supabase
    .from("items")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", itemId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

// Media urls are public bucket urls; the storage API needs the path within
// the bucket. Anything not served from our bucket (embedded YouTube/Vimeo
// links, for instance) has no file to remove and is skipped.
const BUCKET_MARKER = "/storage/v1/object/public/project-media/";

function storagePathFromUrl(url: string): string | null {
  const at = url.indexOf(BUCKET_MARKER);
  if (at === -1) return null;
  return decodeURIComponent(url.slice(at + BUCKET_MARKER.length));
}

/**
 * Bring this project's media files into its own storage folder.
 *
 * Files are stored as "{project_id}/{name}", and moving an item between
 * projects leaves its file behind under the old project's id. That still
 * *reads* - the bucket is public and its read policy checks nothing - so
 * nothing looks broken. What breaks is administration: the delete policy asks
 * whether you are a member of the project named in the path, so once that
 * project is gone the file can never be removed, and permanently deleting the
 * item would drop its record and orphan the file for good.
 *
 * Copy, then repoint the item, then delete the original - in that order. If it
 * fails partway, every item still points at a file that exists: the ones
 * already handled at their new home, the rest at the old one. Re-running
 * finishes the job.
 *
 * Must be run while you are still a member of the *source* project, since
 * removing the old file is checked against that membership.
 */
export async function relocateProjectMedia(
  projectId: string
): Promise<ActionResult & { moved?: number; skipped?: number }> {
  const supabase = await createClient();

  const { data: items, error: readError } = await supabase
    .from("items")
    .select("id, media")
    .eq("project_id", projectId);

  if (readError) {
    return { error: readError.message };
  }

  const bucket = supabase.storage.from("project-media");
  let moved = 0;
  let skipped = 0;
  const problems: string[] = [];

  for (const item of items ?? []) {
    const media = (item.media ?? []) as { url: string; type: string }[];
    // Collected as we go rather than carried on the entries themselves, so the
    // shape written back to the row is exactly the shape that came out of it.
    const stale: string[] = [];
    const next: { url: string; type: string }[] = [];

    for (const entry of media) {
      const path = storagePathFromUrl(entry.url);
      const rest = path ? path.split("/").slice(1).join("/") : "";
      // Not one of ours - a YouTube still, say - or already in place.
      if (!path || !rest || path.startsWith(`${projectId}/`)) {
        next.push(entry);
        continue;
      }

      const target = `${projectId}/${rest}`;
      const { error: copyError } = await bucket.copy(path, target);
      // A duplicate means an earlier run copied it and stopped before
      // repointing the item; carry on and repoint it now.
      if (copyError && !/exist/i.test(copyError.message)) {
        problems.push(copyError.message);
        skipped += 1;
        next.push(entry);
        continue;
      }

      const {
        data: { publicUrl },
      } = bucket.getPublicUrl(target);
      next.push({ ...entry, url: publicUrl });
      stale.push(path);
      moved += 1;
    }

    if (stale.length === 0) continue;

    const { error: updateError } = await supabase
      .from("items")
      .update({ media: next })
      .eq("id", item.id);

    if (updateError) {
      problems.push(updateError.message);
      continue;
    }

    // Only now is the original safe to remove: the item already points at the
    // copy, so a failed delete costs a stray file, not a picture.
    await bucket.remove(stale);
  }

  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/projects/${projectId}/settings`);

  return problems.length
    ? { error: `${moved} moved, ${skipped} could not be: ${problems[0]}` }
    : { success: true, moved, skipped };
}

// Hard delete, restricted to the item's creator. The check is enforced by the
// items_delete_creator RLS policy (see purge_items.sql); the explicit checks
// here exist to return a useful message instead of a silent no-op, since a
// blocked delete comes back as "0 rows affected" rather than an error.
/**
 * Replace the URL on a link or video item.
 *
 * Restricted to whoever added the item, matching permanent delete. A URL is
 * the whole of these items - swapping it silently replaces one person's
 * source with another's under their name, which is not the same kind of edit
 * as fixing a title.
 */
export async function updateItemUrl(
  projectId: string,
  itemId: string,
  url: string
): Promise<ActionResult> {
  const link = readHttpUrl(url);
  if ("error" in link) {
    return link;
  }
  const trimmed = link.url;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: "Not signed in." };
  }

  const { data: item, error: readError } = await supabase
    .from("items")
    .select("id, created_by, type, media")
    .eq("id", itemId)
    .eq("project_id", projectId)
    .maybeSingle();

  if (readError) {
    return { error: readError.message };
  }
  if (!item) {
    return { error: "Item not found." };
  }
  if (item.type !== "link" && item.type !== "video") {
    return { error: "Only link and video items have a link to change." };
  }
  if (item.created_by !== user.id) {
    return {
      error: item.created_by
        ? "Only the person who added this item can change its link."
        : "This item predates authorship tracking, so it has no owner who can change its link.",
    };
  }

  // The first embed is the address the item was made from. Any after it were
  // added from the board's card and are left as they are.
  const media = (item.media ?? []) as { url: string; type: string }[];
  const at = media.findIndex((m) => m.type === "embed");
  const next = media.filter((m, i) => i === at || m.url !== trimmed);
  const primary = { url: trimmed, type: "embed" };
  const { error } = await supabase
    .from("items")
    .update({
      media:
        at === -1
          ? [primary, ...next]
          : next.map((m) => (m === media[at] ? primary : m)),
      updated_at: new Date().toISOString(),
    })
    .eq("id", itemId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

/**
 * Move an item between theory and field, or hand it back to the guess.
 *
 * Null means "work it out from the type", which is the state every item starts
 * in - so clearing an override is a real operation, not a deletion.
 */
export async function updateItemCategory(
  projectId: string,
  itemId: string,
  category: string | null
): Promise<ActionResult> {
  if (category !== null && !CATEGORIES.some((c) => c.id === category)) {
    return { error: "Unknown category." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("items")
    .update({ category })
    .eq("id", itemId)
    .eq("project_id", projectId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

export async function purgeItem(
  projectId: string,
  itemId: string
): Promise<ActionResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: "Not signed in." };
  }

  const { data: item, error: readError } = await supabase
    .from("items")
    .select("id, created_by, deleted_at, media")
    .eq("id", itemId)
    .maybeSingle();

  if (readError) {
    return { error: readError.message };
  }
  if (!item) {
    return { error: "Item not found." };
  }
  if (!item.deleted_at) {
    return { error: "Delete the item first — only trashed items can be purged." };
  }
  if (item.created_by !== user.id) {
    return {
      error: item.created_by
        ? "Only the person who added this item can delete it permanently."
        : "This item predates authorship tracking, so it has no owner who can permanently delete it.",
    };
  }

  // Remove the row first: if this is blocked, the files must survive.
  const { error: deleteError, count } = await supabase
    .from("items")
    .delete({ count: "exact" })
    .eq("id", itemId);

  if (deleteError) {
    return { error: deleteError.message };
  }
  if (!count) {
    return { error: "Couldn't delete this item." };
  }

  // Best effort: the row is already gone, so a storage failure here leaves an
  // orphaned file rather than a broken item. Not worth failing the action over.
  const paths = ((item.media ?? []) as { url: string }[])
    .map((m) => storagePathFromUrl(m.url))
    .filter((p): p is string => Boolean(p));

  if (paths.length) {
    await supabase.storage.from("project-media").remove(paths);
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

export async function restoreItem(projectId: string, itemId: string) {
  const supabase = await createClient();
  const { error } = await supabase
    .from("items")
    .update({ deleted_at: null })
    .eq("id", itemId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

// Links are undirected and stored with the pair in a canonical order (see
// supabase/week5_links.sql), so both ends have to be sorted before insert or
// the unique index won't catch a duplicate created from the other direction.
export async function createItemLink(
  projectId: string,
  itemId: string,
  otherItemId: string,
  note: string | null
): Promise<ActionResult> {
  if (!otherItemId) {
    return { error: "Choose an item to link to." };
  }
  if (itemId === otherItemId) {
    return { error: "An item can't be linked to itself." };
  }

  const supabase = await createClient();

  // Both ends must live in this project - the picker only offers items from
  // it, but the id arrives from the client, so don't take that on trust.
  const { data: ends, error: endsError } = await supabase
    .from("items")
    .select("id")
    .eq("project_id", projectId)
    .in("id", [itemId, otherItemId]);

  if (endsError) {
    return { error: endsError.message };
  }
  if ((ends?.length ?? 0) !== 2) {
    return { error: "Both items must belong to this project." };
  }

  const [item_a, item_b] = [itemId, otherItemId].sort();
  const { error } = await supabase
    .from("item_links")
    .insert({ item_a, item_b, note: note?.trim() || null });

  if (error) {
    if (error.code === "23505") {
      return { error: "These items are already linked." };
    }
    return { error: error.message };
  }

  /**
   * If either end is on the board, the other one belongs there too.
   *
   * The rule holds wherever a link is made, not only on the board itself -
   * linking an article to a photograph from the map's own panel is the most
   * likely way it happens, and a rule that only applies in one screen is a
   * rule nobody can rely on.
   */
  const { data: ends2 } = await supabase
    .from("items")
    .select("id, canvas")
    .eq("project_id", projectId)
    .in("id", [item_a, item_b]);
  const seeds = (ends2 ?? [])
    .filter((e) => e.canvas !== null)
    .map((e) => e.id);
  if (seeds.length) {
    await placeConnected(supabase, projectId, seeds);
    revalidatePath(`/projects/${projectId}/board`);
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

export async function deleteItemLink(projectId: string, linkId: string) {
  const supabase = await createClient();
  const { error } = await supabase.from("item_links").delete().eq("id", linkId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

export async function setBaseMap(
  projectId: string,
  _prevState: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const image = formData.get("image") as File | null;
  const north = parseFloat(formData.get("north") as string);
  const south = parseFloat(formData.get("south") as string);
  const east = parseFloat(formData.get("east") as string);
  const west = parseFloat(formData.get("west") as string);

  if (!image || image.size === 0) {
    return { error: "Choose an image." };
  }
  if ([north, south, east, west].some((n) => Number.isNaN(n))) {
    return { error: "All four corner values are required." };
  }

  const supabase = await createClient();

  let url: string;
  try {
    url = await uploadFile(supabase, projectId, image);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Image upload failed." };
  }

  const { error } = await supabase
    .from("projects")
    .update({
      base_map_image_url: url,
      base_map_bounds: [
        [north, west],
        [south, east],
      ],
    })
    .eq("id", projectId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

export async function clearBaseMap(projectId: string) {
  const supabase = await createClient();
  const { error } = await supabase
    .from("projects")
    .update({ base_map_image_url: null, base_map_bounds: null })
    .eq("id", projectId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}
