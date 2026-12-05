"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { CATEGORIES } from "@/lib/categories";
import { readHttpUrl } from "@/lib/http-url";
import { placeConnected } from "./place-connected";

type ActionResult = { error?: string; success?: boolean };

/**
 * Where an item sits on the project's board.
 *
 * Board units, not degrees. See supabase/canvas_board.sql: this is a layout
 * fact and carries no claim about anywhere in the world. The one rule that
 * matters is that it never touches `geometry` and `geometry` never touches
 * it.
 */
export type CanvasSpot = { x: number; y: number; w: number };

/**
 * Bounds on a position, so that a bad number cannot put a card somewhere
 * nobody can scroll to and lose it.
 *
 * Generous rather than tight - a board is meant to be sprawled over - but
 * finite, because "lost somewhere past a million" is the same as deleted, and
 * worse because it looks like a bug in the drawing code.
 */
const LIMIT = 100_000;
const MIN_WIDTH = 80;
const MAX_WIDTH = 1600;

function readSpot(spot: unknown): CanvasSpot | null {
  if (!spot || typeof spot !== "object") return null;
  const { x, y, w } = spot as Record<string, unknown>;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w)) {
    return null;
  }
  const nx = x as number;
  const ny = y as number;
  const nw = w as number;
  if (Math.abs(nx) > LIMIT || Math.abs(ny) > LIMIT) return null;
  return {
    x: Math.round(nx),
    y: Math.round(ny),
    w: Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, nw))),
  };
}

/**
 * Put an item on the board, move it, resize it, or take it off.
 *
 * Taking it off is `null`, and it removes the item from the board only -
 * never from the project. A card dragged off a board should not be a
 * deletion, and the one thing a research archive must not do is lose
 * something because of where it was dragged.
 *
 * No membership check of its own: this goes through the same RLS policy the
 * rest of the app does, so a stranger's update matches no rows and the count
 * below catches it.
 */
export async function setItemCanvas(
  projectId: string,
  itemId: string,
  spot: CanvasSpot | null
): Promise<
  ActionResult & {
    alsoPlaced?: { id: string; spot: CanvasSpot }[];
    truncated?: boolean;
  }
> {
  const canvas = spot === null ? null : readSpot(spot);
  if (spot !== null && canvas === null) {
    return { error: "Invalid position on the board." };
  }

  const supabase = await createClient();

  /**
   * Was it on the board before this?
   *
   * Only an arrival brings the things it is connected to with it. A drag and
   * a resize are the same call, and a card already on the board should not
   * re-run the cascade every time somebody nudges it - the chain is already
   * here, and re-placing it would move cards the group had arranged by hand.
   */
  const { data: before } = await supabase
    .from("items")
    .select("canvas")
    .eq("id", itemId)
    .eq("project_id", projectId)
    .is("deleted_at", null)
    .maybeSingle();
  const arriving = canvas !== null && (before?.canvas ?? null) === null;

  const { error, count } = await supabase
    .from("items")
    .update({ canvas }, { count: "exact" })
    .eq("id", itemId)
    .eq("project_id", projectId)
    .is("deleted_at", null);

  if (error) {
    return { error: error.message };
  }
  if (!count) {
    return { error: "That item is not in this project, or is in the trash." };
  }

  const cascade = arriving
    ? await placeConnected(supabase, projectId, [itemId])
    : { cards: [], truncated: false };

  revalidatePath(`/projects/${projectId}/board`);
  revalidatePath(`/projects/${projectId}`);
  return {
    success: true,
    alsoPlaced: cascade.cards,
    truncated: cascade.truncated,
  };
}

/**
 * Several cards onto the board at once.
 *
 * The board was reachable only one card at a time: pick from a list, the
 * sheet closes, open it again for the next one. That is a reasonable way to
 * fetch a particular thing and a hopeless way to bring in a week's reading.
 * A group with twenty-one written notes - which is what a real group's work
 * turns out to look like - had twenty-one round trips to make before there
 * was anything on the board to arrange, and arranging is the whole point of
 * the board.
 *
 * One call rather than one per card, for two reasons. The cascade below
 * follows links outward from everything arriving, and run once per card it
 * would walk the same chains repeatedly and place their far ends in whatever
 * order the requests happened to finish. And a revalidate per card would make
 * the page rebuild twenty-one times while the cards were still landing.
 *
 * Positions are the caller's: it knows where the view is and lays the batch
 * out to be read. Here they are only checked.
 */
export async function setItemCanvasMany(
  projectId: string,
  placements: { id: string; spot: CanvasSpot }[]
): Promise<
  ActionResult & {
    placed?: number;
    alsoPlaced?: { id: string; spot: CanvasSpot }[];
    truncated?: boolean;
  }
> {
  if (!placements.length) return { success: true, placed: 0 };

  const checked: { id: string; canvas: CanvasSpot }[] = [];
  for (const placement of placements) {
    const canvas = readSpot(placement.spot);
    if (canvas === null) {
      return { error: "Invalid position on the board." };
    }
    checked.push({ id: placement.id, canvas });
  }

  const supabase = await createClient();

  // Which of them are arriving rather than being moved. Only an arrival
  // brings its connections with it, exactly as the single-card call decides.
  const ids = checked.map((c) => c.id);
  const { data: before, error: beforeError } = await supabase
    .from("items")
    .select("id, canvas")
    .eq("project_id", projectId)
    .is("deleted_at", null)
    .in("id", ids);

  if (beforeError) return { error: beforeError.message };

  const known = new Set((before ?? []).map((row) => row.id));
  const arriving = (before ?? [])
    .filter((row) => (row.canvas ?? null) === null)
    .map((row) => row.id);

  // Anything the caller named that is not in this project, or is in the
  // trash, is refused outright rather than half-applied: a batch that
  // silently drops a card looks exactly like one that worked.
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length) {
    return {
      error:
        missing.length === 1
          ? "One of those items is not in this project, or is in the trash."
          : `${missing.length} of those items are not in this project, or are in the trash.`,
    };
  }

  // Postgres has no way to give each row a different value in one statement
  // without a join, and the batch is a screenful of cards rather than a
  // migration, so one update each inside the one action is honest and fast
  // enough. Sequential, so an error stops the rest rather than racing it.
  for (const { id, canvas } of checked) {
    const { error } = await supabase
      .from("items")
      .update({ canvas })
      .eq("id", id)
      .eq("project_id", projectId)
      .is("deleted_at", null);
    if (error) return { error: error.message };
  }

  const cascade = arriving.length
    ? await placeConnected(supabase, projectId, arriving)
    : { cards: [], truncated: false };

  revalidatePath(`/projects/${projectId}/board`);
  revalidatePath(`/projects/${projectId}`);
  return {
    success: true,
    placed: checked.length,
    alsoPlaced: cascade.cards,
    truncated: cascade.truncated,
  };
}

/**
 * A card's own colour. Null gives it back to its layer's.
 *
 * See item_color.sql in supabase/.
 */
export async function setItemColor(
  projectId: string,
  itemId: string,
  color: string | null
): Promise<ActionResult> {
  if (color !== null && !/^#[0-9a-f]{6}$/.test(color)) {
    return { error: "That is not a colour a card can be." };
  }

  const supabase = await createClient();
  const { error, count } = await supabase
    .from("items")
    .update({ color }, { count: "exact" })
    .eq("id", itemId)
    .eq("project_id", projectId)
    .is("deleted_at", null);

  if (error) return { error: error.message };
  if (!count) {
    return { error: "That item is not in this project, or is in the trash." };
  }

  revalidatePath(`/projects/${projectId}/board`);
  return { success: true };
}

/**
 * An item's details, rewritten from its card.
 *
 * Only the fields sent are written. Two people can have the same card open,
 * and the one who fixes a title should not put back the text as it was before
 * the other rewrote it. Within one field the last save wins. Links are sent as
 * what to add and what to remove, for the same reason.
 */
export async function updateItemDetails(
  projectId: string,
  itemId: string,
  change: {
    title?: string;
    body?: string;
    attribution?: string;
    layerId?: string | null;
    category?: string | null;
    dateStart?: string | null;
    tags?: string[];
    addLinks?: string[];
    removeLinks?: string[];
  }
): Promise<ActionResult> {
  const values: Record<string, unknown> = {};
  if (change.title !== undefined) {
    const title = change.title.trim();
    if (!title) return { error: "A card needs a title." };
    values.title = title;
  }
  if (change.body !== undefined) values.body = change.body.trim() || null;
  if (change.attribution !== undefined) {
    values.attribution = change.attribution.trim() || null;
  }
  if (change.category !== undefined) {
    if (
      change.category !== null &&
      !CATEGORIES.some((c) => c.id === change.category)
    ) {
      return { error: "Unknown category." };
    }
    values.category = change.category;
  }
  if (change.dateStart !== undefined) {
    if (
      change.dateStart !== null &&
      !/^\d{4}-\d{2}-\d{2}$/.test(change.dateStart)
    ) {
      return { error: "That isn't a date." };
    }
    values.date_start = change.dateStart;
  }
  if (change.tags !== undefined) {
    values.tags = change.tags.map((t) => t.trim()).filter(Boolean);
  }

  const adding: string[] = [];
  for (const raw of change.addLinks ?? []) {
    const link = readHttpUrl(raw);
    if ("error" in link) return link;
    adding.push(link.url);
  }
  const removing = new Set(change.removeLinks ?? []);

  const supabase = await createClient();

  if (change.layerId !== undefined) {
    // The id arrives from the client, and another project's layer would be
    // accepted by the foreign key.
    if (change.layerId !== null) {
      const { data: layer, error } = await supabase
        .from("layers")
        .select("id")
        .eq("id", change.layerId)
        .eq("project_id", projectId)
        .maybeSingle();
      if (error) return { error: error.message };
      if (!layer) return { error: "That layer is no longer in this project." };
    }
    values.layer_id = change.layerId;
  }

  if (adding.length || removing.size) {
    const { data: item, error } = await supabase
      .from("items")
      .select("type, media")
      .eq("id", itemId)
      .eq("project_id", projectId)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) return { error: error.message };
    if (!item) {
      return { error: "That item is not in this project, or is in the trash." };
    }

    const media = (item.media ?? []) as { url: string; type: string }[];
    // The address a link or video item was made from is the item itself, and
    // only its owner changes it. See updateItemUrl.
    const primary =
      item.type === "link" || item.type === "video"
        ? media.find((m) => m.type === "embed")
        : undefined;
    const kept = media.filter(
      (m) => m === primary || m.type !== "embed" || !removing.has(m.url)
    );
    for (const url of adding) {
      if (!kept.some((m) => m.type === "embed" && m.url === url)) {
        kept.push({ url, type: "embed" });
      }
    }
    values.media = kept;
  }

  if (!Object.keys(values).length) return { success: true };

  const { error, count } = await supabase
    .from("items")
    .update(
      { ...values, updated_at: new Date().toISOString() },
      { count: "exact" }
    )
    .eq("id", itemId)
    .eq("project_id", projectId)
    .is("deleted_at", null);

  if (error) return { error: error.message };
  if (!count) {
    return { error: "That item is not in this project, or is in the trash." };
  }

  revalidatePath(`/projects/${projectId}/board`);
  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

/**
 * A new item made on the board rather than on the map.
 *
 * This is the whole point of the board, so it is worth being explicit about
 * what it writes: `geometry` null and `located_by` 'unplaced'. An article
 * about a street has no coordinate, and the archive says so in its own
 * vocabulary rather than borrowing the corner of the map.
 *
 * Nothing stops it being placed later - a card can be put on the map, and is
 * then asked what the coordinate claims, like anything else.
 */
export async function createBoardItem(
  projectId: string,
  input: {
    title: string;
    type: string;
    body: string | null;
    attribution: string | null;
    spot: CanvasSpot;
  }
): Promise<ActionResult & { id?: string }> {
  const title = input.title.trim();
  if (!title) return { error: "Give it a title." };

  const canvas = readSpot(input.spot);
  if (!canvas) return { error: "Invalid position on the board." };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { data, error } = await supabase
    .from("items")
    .insert({
      project_id: projectId,
      type: input.type,
      title,
      body: input.body?.trim() || null,
      attribution: input.attribution?.trim() || null,
      geometry: null,
      located_by: "unplaced",
      canvas,
      created_by: user?.id ?? null,
    })
    .select("id")
    .single();

  if (error) return { error: error.message };

  revalidatePath(`/projects/${projectId}/board`);
  revalidatePath(`/projects/${projectId}`);
  return { success: true, id: data.id };
}
