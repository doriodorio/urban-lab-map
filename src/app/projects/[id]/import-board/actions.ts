"use server";

import fs from "node:fs/promises";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  layOutBoard,
  overruns,
  parseBoard,
  summarise,
  type PlacedFrame,
} from "@/lib/miro-board";

/**
 * Bringing a Miro board's writing onto a project's board.
 *
 * WHY IT READS THE DISK
 *
 * The extraction lives in /backups/, which is gitignored because it holds
 * students' material and three real interviewees' words. The dev server runs
 * on the same machine as that folder, so the files are read here rather than
 * pasted into a textarea - twenty-one files of Hebrew prose is not something
 * to move through a clipboard, and a transcription slip in an interview is
 * not a typo, it is a misquotation of a person.
 *
 * The path is a constant. Nothing about it comes from the request, so there
 * is no directory for anyone to traverse. On Vercel /backups/ is not
 * deployed, so the page finds nothing and says so: the tool is local by
 * construction rather than by a flag somebody can set wrongly.
 *
 * WHAT RUNS AS WHOM
 *
 * Everything goes through the ordinary signed-in client, so RLS decides what
 * may be written exactly as it does for the New Card button. This grants
 * nobody anything they could not do by hand forty-seven times. There is no
 * service-role key in this project and this is not the feature that
 * introduces one.
 */

const EXTRACTION = path.join(
  "backups",
  "miro-chesed-2026-12-05",
  "frames"
);

/**
 * The connectors worth importing, as pairs of Miro ids.
 *
 * One, of the fifteen on the board. Four are inside the three personal
 * wandering frames the import skips, six inside untitled frames outside its
 * scope, one is a self-loop Miro recorded as start and end on the same text
 * area, and three join items that sit in no frame. This pair is two typology
 * stickies on Malchei Yisrael - "ליד change, בנקים" and "גדרות" - and the
 * students drew the line themselves.
 *
 * Kept here rather than in the extraction because it is one pair and the
 * reasoning about the other fourteen is in that folder's README.
 */
const LINKS = [{ a: "3458764692569900341", b: "3458764692569900342" }];

export type ImportReport = {
  error?: string;
  framesCreated: number;
  itemsCreated: number;
  linksCreated: number;
  /** Anything that did not go in, named, so nothing is lost quietly. */
  failures: string[];
};

async function readExtraction() {
  const dir = path.join(process.cwd(), EXTRACTION);
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith(".md")).sort();
  } catch {
    return null;
  }
  if (names.length === 0) return null;

  const files: { name: string; text: string }[] = [];
  for (const name of names) {
    files.push({ name, text: await fs.readFile(path.join(dir, name), "utf8") });
  }
  return files;
}

/**
 * What the import would do, without doing any of it.
 *
 * The page renders this. The action recomputes it rather than trusting
 * anything sent back from the browser, for the same reason importProjects
 * re-checks its rows: what the page parsed is a convenience, not a promise.
 */
export async function previewImport(): Promise<
  | { error: string }
  | {
      frames: PlacedFrame[];
      summary: ReturnType<typeof summarise>;
      skipped: number;
      links: number;
    }
> {
  const files = await readExtraction();
  if (!files) {
    return {
      error: `No extraction found at ${EXTRACTION}. It is gitignored, so it exists only on the machine it was made on.`,
    };
  }

  const board = parseBoard(files, LINKS);
  const frames = layOutBoard(board);

  const bad = overruns(frames);
  if (bad.length > 0) {
    return { error: `This layout will not fit on the board: ${bad.join("; ")}` };
  }

  return {
    frames,
    summary: summarise(frames),
    skipped: board.skipped.length,
    links: board.links.length,
  };
}

export async function importBoard(projectId: string): Promise<ImportReport> {
  const empty = { framesCreated: 0, itemsCreated: 0, linksCreated: 0, failures: [] };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ...empty, error: "You are signed out. Sign in and try again." };
  }

  const files = await readExtraction();
  if (!files) {
    return { ...empty, error: `No extraction found at ${EXTRACTION}.` };
  }

  const board = parseBoard(files, LINKS);
  const frames = layOutBoard(board);

  const bad = overruns(frames);
  if (bad.length > 0) {
    return { ...empty, error: `This layout will not fit on the board: ${bad.join("; ")}` };
  }

  // Refuse a second run.
  //
  // Nothing on an item records which Miro widget it came from, so a repeat
  // would not be detected afterwards - it would be forty-seven duplicate
  // cards sitting on top of forty-seven originals, and the only way back
  // would be deleting the right half of each pair by hand. The frame names
  // are the one thing this import creates that is both unique and visible,
  // so they are what it checks.
  const names = frames.map((f) => f.name).filter((n) => n.length > 0);
  const { data: already, error: lookupError } = await supabase
    .from("board_frames")
    .select("name")
    .eq("project_id", projectId)
    .in("name", names);

  if (lookupError) {
    return { ...empty, error: lookupError.message };
  }
  if (already && already.length > 0) {
    return {
      ...empty,
      error: `This board already holds ${already.length} frame${
        already.length === 1 ? "" : "s"
      } from this import, starting with "${already[0].name}". Nothing was written. Delete those frames first if you mean to import again.`,
    };
  }

  const report: ImportReport = { ...empty, failures: [] };

  // Frames first, so that a card arriving next has something to land in.
  // There is no foreign key between the two: a card is in a frame because of
  // where it is, which is board_frames.sql's own design and the reason the
  // two inserts are independent rather than ordered by id.
  for (const frame of frames) {
    const { error } = await supabase.from("board_frames").insert({
      project_id: projectId,
      name: frame.name.slice(0, 200),
      x: frame.rect.x,
      y: frame.rect.y,
      w: frame.rect.w,
      h: frame.rect.h,
    });
    if (error) report.failures.push(`frame "${frame.name}": ${error.message}`);
    else report.framesCreated += 1;
  }

  // Items one at a time, reporting each, so that one bad row does not cost
  // the other forty-six. A half-finished import that says which half is far
  // easier to finish than a rollback that says nothing.
  const idByMiroId = new Map<string, string>();

  for (const frame of frames) {
    for (const item of frame.items) {
      const tags = [
        // Provenance, and the way back. The board's filter panel groups by
        // tag, so this one selects everything the import brought in - which
        // is what somebody wanting to undo it needs, there being no column
        // that records where a card came from.
        "miro",
        ...(item.role ? [item.role] : []),
      ];

      const { data, error } = await supabase
        .from("items")
        .insert({
          project_id: projectId,
          layer_id: null,
          type: item.type,
          // Null, and deliberately. These items have no location, so there
          // is no claim to make about how they got one; located_by exists to
          // keep that distinction, and canvas is a layout fact, never a
          // place.
          geometry: null,
          located_by: null,
          title: item.title,
          body: item.body,
          attribution: item.attribution,
          tags,
          color: item.color,
          media: item.url ? [{ url: item.url, type: "embed" }] : [],
          created_by: user.id,
          canvas: item.canvas,
        })
        .select("id")
        .single();

      if (error || !data) {
        report.failures.push(
          `card ${item.miroId} in "${frame.name}": ${error?.message ?? "no id returned"}`
        );
        continue;
      }
      idByMiroId.set(item.miroId, data.id as string);
      report.itemsCreated += 1;
    }
  }

  for (const link of board.links) {
    const a = idByMiroId.get(link.a);
    const b = idByMiroId.get(link.b);
    if (!a || !b) {
      report.failures.push(`link ${link.a}–${link.b}: one end was not created`);
      continue;
    }
    // Sorted, because item_links carries a check constraint that the smaller
    // id goes first - that ordering is how the table stops the same pair
    // being stored twice, once each way round. Which of the two Miro ids ends
    // up smaller is decided by gen_random_uuid() a few lines earlier, so an
    // unsorted insert is a coin flip: the first run of this import happened
    // to win it and the second did not.
    const [item_a, item_b] = [a, b].sort();
    const { error } = await supabase
      .from("item_links")
      .insert({ item_a, item_b });
    if (error) report.failures.push(`link ${link.a}–${link.b}: ${error.message}`);
    else report.linksCreated += 1;
  }

  revalidatePath(`/projects/${projectId}/board`);
  revalidatePath(`/projects/${projectId}`);
  return report;
}

export type UndoReport = {
  error?: string;
  itemsRemoved: number;
  framesRemoved: number;
};

/**
 * Taking the import back off again.
 *
 * The page refuses a second run and tells you to delete the frames first,
 * which until now meant twenty-three frames through the frame list and
 * forty-eight cards one at a time - an instruction nobody could follow,
 * printed by the thing that caused the problem. An import worth offering is
 * one that can be undone, and the first run of this one proved it: the cards
 * all arrived, correctly, in a layout spread so wide it was unreadable, and
 * fixing the layout meant getting them off the board again.
 *
 * Hard, not the soft `deleted_at` the rest of the app uses for a card a
 * person wrote. These rows were written by a machine and nobody has touched
 * them; leaving forty-eight tombstones in a student's project so a mistaken
 * import stays theoretically recoverable is the worse of the two. The tag is
 * what makes that safe - only cards this import wrote carry `miro`, so a
 * card the group made afterwards is not in the net even if it sits inside
 * one of these frames. Links go with their cards, by the cascade item_links
 * declares.
 *
 * Frames are matched by name against what the extraction would produce now,
 * so a frame the group drew themselves is never caught.
 */
export async function undoImport(projectId: string): Promise<UndoReport> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { itemsRemoved: 0, framesRemoved: 0, error: "You are signed out. Sign in and try again." };
  }

  const files = await readExtraction();
  if (!files) {
    return { itemsRemoved: 0, framesRemoved: 0, error: `No extraction found at ${EXTRACTION}.` };
  }
  const names = layOutBoard(parseBoard(files, LINKS))
    .map((f) => f.name)
    .filter((n) => n.length > 0);

  const { data: goneItems, error: itemsError } = await supabase
    .from("items")
    .delete()
    .eq("project_id", projectId)
    .contains("tags", ["miro"])
    .select("id");

  if (itemsError) {
    return { itemsRemoved: 0, framesRemoved: 0, error: itemsError.message };
  }

  const { data: goneFrames, error: framesError } = await supabase
    .from("board_frames")
    .delete()
    .eq("project_id", projectId)
    .in("name", names)
    .select("id");

  revalidatePath(`/projects/${projectId}/board`);
  revalidatePath(`/projects/${projectId}`);

  return {
    itemsRemoved: goneItems?.length ?? 0,
    framesRemoved: goneFrames?.length ?? 0,
    error: framesError
      ? `${goneItems?.length ?? 0} cards came off, but the frames did not: ${framesError.message}`
      : undefined,
  };
}
