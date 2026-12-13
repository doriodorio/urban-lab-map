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
  type MiroLink,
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
 * WHICH EXTRACTION
 *
 * There is more than one now - the חסד board and קבוצה 2 - and there will be
 * one per group per semester, so the folder is chosen rather than compiled
 * in. What arrives from the request is a name, never a path: the server lists
 * the extractions it can see, and a name that is not in that list is refused
 * before any file is opened. So ".." buys nothing - it is not a path segment
 * being joined, it is a key that has to match something already found on
 * disk. On Vercel /backups/ is not deployed, so the list is empty and the
 * page says so: the tool is local by construction rather than by a flag
 * somebody can set wrongly.
 *
 * WHAT RUNS AS WHOM
 *
 * Everything goes through the ordinary signed-in client, so RLS decides what
 * may be written exactly as it does for the New Card button. This grants
 * nobody anything they could not do by hand forty-seven times. There is no
 * service-role key in this project and this is not the feature that
 * introduces one.
 */

const BACKUPS = "backups";

/** One extraction folder, as the chooser shows it. */
export type Extraction = {
  /** The folder's own name, which is what the request sends back. */
  slug: string;
  /** How many .md files it holds. */
  files: number;
  /** Connectors in its links.json, or 0 if it has none. */
  links: number;
};

/**
 * Every extraction on this machine.
 *
 * An extraction is a folder under /backups/ with a frames/ subfolder of
 * markdown in it. That is the whole convention - no manifest, no registry -
 * because the folders are made by hand next to the board they came from, and
 * a registry is one more thing to forget to update.
 */
export async function listExtractions(): Promise<Extraction[]> {
  const root = path.join(process.cwd(), BACKUPS);
  let entries: string[];
  try {
    entries = await fs.readdir(root);
  } catch {
    return [];
  }

  const found: Extraction[] = [];
  for (const slug of entries.sort()) {
    const frames = path.join(root, slug, "frames");
    let names: string[];
    try {
      names = (await fs.readdir(frames)).filter((n) => n.endsWith(".md"));
    } catch {
      continue;
    }
    if (names.length === 0) continue;
    found.push({ slug, files: names.length, links: await countLinks(slug) });
  }
  return found;
}

async function countLinks(slug: string): Promise<number> {
  const links = await readLinks(slug);
  return links.length;
}

/**
 * A folder's connectors.
 *
 * links.json sits beside frames/, not inside it, because it is about the
 * board rather than about any one frame - and because the frames reader takes
 * every .md file it finds, so a file in there would have to be a frame.
 *
 * Missing is normal and not an error: a board can have no connectors worth
 * keeping. Malformed is not reported here either, deliberately - a links file
 * that will not parse should not stop the writing from being imported, which
 * is the part that matters. The preview shows the count, so nought where you
 * expected some is visible before anything is written.
 */
async function readLinks(slug: string): Promise<MiroLink[]> {
  let text: string;
  try {
    text = await fs.readFile(
      path.join(process.cwd(), BACKUPS, slug, "links.json"),
      "utf8"
    );
  } catch {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }

  const raw =
    parsed && typeof parsed === "object" && Array.isArray((parsed as { links?: unknown }).links)
      ? ((parsed as { links: unknown[] }).links)
      : Array.isArray(parsed)
        ? parsed
        : [];

  const links: MiroLink[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const { a, b, note } = entry as { a?: unknown; b?: unknown; note?: unknown };
    if (typeof a !== "string" || typeof b !== "string") continue;
    links.push({ a, b, note: typeof note === "string" && note.length > 0 ? note : undefined });
  }
  return links;
}

/**
 * The chosen folder, or nothing.
 *
 * `slug` has to be one of the folders listed above. It is never joined into a
 * path before that check, so a name with a separator or a `..` in it does not
 * reach the filesystem - it simply fails to match.
 */
async function resolve(slug: string | undefined): Promise<Extraction | null> {
  const all = await listExtractions();
  if (all.length === 0) return null;
  if (!slug) return all.length === 1 ? all[0] : null;
  return all.find((e) => e.slug === slug) ?? null;
}

export type ImportReport = {
  error?: string;
  framesCreated: number;
  itemsCreated: number;
  linksCreated: number;
  /** Anything that did not go in, named, so nothing is lost quietly. */
  failures: string[];
};

async function readExtraction(slug: string | undefined) {
  const chosen = await resolve(slug);
  if (!chosen) return null;

  const dir = path.join(process.cwd(), BACKUPS, chosen.slug, "frames");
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
  return { slug: chosen.slug, files, links: await readLinks(chosen.slug) };
}

/**
 * What the import would do, without doing any of it.
 *
 * The page renders this. The action recomputes it rather than trusting
 * anything sent back from the browser, for the same reason importProjects
 * re-checks its rows: what the page parsed is a convenience, not a promise.
 */
export async function previewImport(slug?: string): Promise<
  | { error: string }
  | {
      slug: string;
      frames: PlacedFrame[];
      summary: ReturnType<typeof summarise>;
      skipped: number;
      links: number;
      /** Connectors in the file, including the ones with no end to attach to. */
      linksOnBoard: number;
      /** Labelled connectors, whose label becomes the link's note. */
      linksLabelled: number;
    }
> {
  const extraction = await readExtraction(slug);
  if (!extraction) {
    const all = await listExtractions();
    return {
      error:
        all.length === 0
          ? `No extraction found under /${BACKUPS}/. Extractions are gitignored, so they exist only on the machine they were made on.`
          : slug
            ? `There is no extraction called "${slug}".`
            : "Choose which extraction to import.",
    };
  }

  const board = parseBoard(extraction.files, extraction.links);
  const frames = layOutBoard(board);

  const bad = overruns(frames);
  if (bad.length > 0) {
    return { error: `This layout will not fit on the board: ${bad.join("; ")}` };
  }

  return {
    slug: extraction.slug,
    frames,
    summary: summarise(frames),
    skipped: board.skipped.length,
    links: board.links.length,
    linksOnBoard: extraction.links.length,
    linksLabelled: board.links.filter((l) => l.note).length,
  };
}

export async function importBoard(
  projectId: string,
  slug?: string
): Promise<ImportReport> {
  const empty = { framesCreated: 0, itemsCreated: 0, linksCreated: 0, failures: [] };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ...empty, error: "You are signed out. Sign in and try again." };
  }

  const extraction = await readExtraction(slug);
  if (!extraction) {
    return {
      ...empty,
      error: slug
        ? `There is no extraction called "${slug}".`
        : "No extraction was chosen.",
    };
  }

  const board = parseBoard(extraction.files, extraction.links);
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
      .insert({ item_a, item_b, note: link.note ?? null });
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
export async function undoImport(
  projectId: string,
  slug?: string
): Promise<UndoReport> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { itemsRemoved: 0, framesRemoved: 0, error: "You are signed out. Sign in and try again." };
  }

  const extraction = await readExtraction(slug);
  if (!extraction) {
    return {
      itemsRemoved: 0,
      framesRemoved: 0,
      error: slug
        ? `There is no extraction called "${slug}".`
        : "No extraction was chosen, so there is no list of frame names to match.",
    };
  }
  const names = layOutBoard(parseBoard(extraction.files, extraction.links))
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
