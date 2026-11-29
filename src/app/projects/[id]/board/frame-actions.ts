"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  FRAME_MIN_HEIGHT,
  FRAME_MIN_WIDTH,
  BOARD_LIMIT,
  type Box,
} from "@/lib/board-layout";

/**
 * Frames: named rectangles on the board. See supabase/board_frames.sql.
 *
 * No membership check of their own, for the same reason setItemCanvas has
 * none: row level security matches no rows for a stranger, and each action
 * here notices that nothing was written.
 */

type ActionResult = { error?: string; success?: boolean };

const NAME_LIMIT = 200;
const GONE = "That frame is no longer on this board.";

/** Rounded and bounded, or null for numbers that are not numbers. */
function readBox(box: Box | null | undefined): Box | null {
  if (!box) return null;
  const { x, y, w, h } = box;
  if (![x, y, w, h].every(Number.isFinite)) return null;
  if (Math.abs(x) > BOARD_LIMIT || Math.abs(y) > BOARD_LIMIT) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(Math.min(BOARD_LIMIT, Math.max(FRAME_MIN_WIDTH, w))),
    h: Math.round(Math.min(BOARD_LIMIT, Math.max(FRAME_MIN_HEIGHT, h))),
  };
}

export async function createFrame(
  projectId: string,
  box: Box
): Promise<ActionResult & { id?: string }> {
  const clean = readBox(box);
  if (!clean) return { error: "Invalid position on the board." };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("board_frames")
    .insert({ project_id: projectId, name: "", ...clean })
    .select("id")
    .single();

  if (error) return { error: error.message };

  revalidatePath(`/projects/${projectId}/board`);
  return { success: true, id: data.id };
}

/** Rename a frame, or give it a new size. Moving it is moveFrame's job. */
export async function updateFrame(
  projectId: string,
  frameId: string,
  change: { name: string } | { w: number; h: number }
): Promise<ActionResult> {
  let values: { name: string } | { w: number; h: number };
  if ("name" in change) {
    values = { name: String(change.name).trim().slice(0, NAME_LIMIT) };
  } else {
    const size = readBox({ x: 0, y: 0, w: change.w, h: change.h });
    if (!size) return { error: "Invalid frame size." };
    values = { w: size.w, h: size.h };
  }

  const supabase = await createClient();
  const { error, count } = await supabase
    .from("board_frames")
    .update(values, { count: "exact" })
    .eq("id", frameId)
    .eq("project_id", projectId);

  if (error) return { error: error.message };
  if (!count) return { error: GONE };

  revalidatePath(`/projects/${projectId}/board`);
  return { success: true };
}

export async function moveFrame(
  projectId: string,
  frameId: string,
  move: {
    dx: number;
    dy: number;
    itemIds: string[];
    innerFrameIds: string[];
  }
): Promise<ActionResult> {
  const dx = Math.round(move.dx);
  const dy = Math.round(move.dy);
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    Math.abs(dx) > BOARD_LIMIT * 2 ||
    Math.abs(dy) > BOARD_LIMIT * 2
  ) {
    return { error: "Invalid position on the board." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("move_board_frame", {
    p_project_id: projectId,
    p_frame_id: frameId,
    p_inner_frame_ids: move.innerFrameIds,
    p_item_ids: move.itemIds,
    p_dx: dx,
    p_dy: dy,
  });

  if (error) return { error: error.message };
  if (data !== true) return { error: GONE };

  revalidatePath(`/projects/${projectId}/board`);
  return { success: true };
}

/** The rectangle and its name only. Every card in it stays where it is. */
export async function deleteFrame(
  projectId: string,
  frameId: string
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error, count } = await supabase
    .from("board_frames")
    .delete({ count: "exact" })
    .eq("id", frameId)
    .eq("project_id", projectId);

  if (error) return { error: error.message };
  if (!count) return { error: GONE };

  revalidatePath(`/projects/${projectId}/board`);
  return { success: true };
}
