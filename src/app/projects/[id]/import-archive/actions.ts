"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  provenanceTags,
  readArchive,
  type ReadArchive,
} from "@/lib/project-archive-read";

/**
 * Taking a project archive into this project.
 *
 * The other half of Export, and the way to move work between projects without
 * either project reaching into the other. There is no "copy from project X"
 * here on purpose: a file works across Supabase instances, across semesters
 * and from a backup, where a live project-to-project copy works only while
 * both projects exist in one database, and needs a second code path doing the
 * same job.
 *
 * WHAT ARRIVES AS WHOM
 *
 * Everything goes through the ordinary signed-in client, so RLS decides what
 * may be written exactly as it does for the New Card button. Reading the file
 * grants nothing: it is text the person already had.
 *
 * MEDIA IS REFERENCED, NOT COPIED
 *
 * An imported photograph keeps the URL it had. project-media is a public
 * bucket, so that URL is readable without an account and is not scoped to the
 * project that uploaded it - which is what makes this cheap, and which is
 * also why the page says plainly that deleting the source project takes the
 * photographs of the copy with it.
 */

export type ArchivePreview = {
  sourceName: string | null;
  items: number;
  placed: number;
  layers: number;
  links: number;
  threads: number;
  threadSteps: number;
  threadsAbsent: boolean;
  byType: Record<string, number>;
  rejected: string[];
};

export type ArchiveReport = {
  error?: string;
  itemsCreated: number;
  layersCreated: number;
  linksCreated: number;
  threadsCreated: number;
  failures: string[];
};

function summarise(archive: ReadArchive): ArchivePreview {
  const byType: Record<string, number> = {};
  for (const item of archive.items) {
    byType[item.type] = (byType[item.type] ?? 0) + 1;
  }
  return {
    sourceName: archive.sourceName,
    items: archive.items.length,
    placed: archive.items.filter((i) => i.geometry).length,
    // Only layers something actually sits in. An archive lists every layer
    // the project defined, and two of group2's three held nothing at all;
    // creating those here would furnish a board with empty drawers.
    layers: new Set(
      archive.items.map((i) => i.layerName).filter((n): n is string => !!n)
    ).size,
    links: archive.links.length,
    threads: archive.threads.length,
    threadSteps: archive.threads.reduce((n, t) => n + t.steps.length, 0),
    threadsAbsent: archive.threadsAbsent,
    byType,
    rejected: archive.rejected,
  };
}

export async function previewArchive(
  text: string
): Promise<{ error: string } | ArchivePreview> {
  const archive = readArchive(text);
  if ("error" in archive) return archive;
  return summarise(archive);
}

export async function importArchive(
  projectId: string,
  text: string
): Promise<ArchiveReport> {
  const empty = {
    itemsCreated: 0,
    layersCreated: 0,
    linksCreated: 0,
    threadsCreated: 0,
    failures: [],
  };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ...empty, error: "You are signed out. Sign in and try again." };
  }

  const archive = readArchive(text);
  if ("error" in archive) return { ...empty, error: archive.error };

  const tags = provenanceTags(archive.sourceName);

  // Refuse a second run of the same archive.
  //
  // The provenance tag names its source, so this catches importing group2
  // twice while leaving an import from somewhere else alone. Without it a
  // repeat is undetectable afterwards: nothing on an item records which file
  // it came from beyond these tags.
  const { data: already, error: lookupError } = await supabase
    .from("items")
    .select("id")
    .eq("project_id", projectId)
    .is("deleted_at", null)
    .contains("tags", tags)
    .limit(1);

  if (lookupError) return { ...empty, error: lookupError.message };
  if (already && already.length > 0) {
    return {
      ...empty,
      error: `This project already holds items from ${
        archive.sourceName ? `"${archive.sourceName}"` : "an archive"
      }. Nothing was written. Take that import back off first if you mean to run it again.`,
    };
  }

  const report: ArchiveReport = { ...empty, failures: [] };

  // Layers first, so an item arriving next has one to go in. Matched by name
  // against what this project already has, because a layer's identity to a
  // reader is its name - and because the archive deliberately records the
  // name rather than the id for exactly this reason.
  const { data: existing } = await supabase
    .from("layers")
    .select("id, name")
    .eq("project_id", projectId);

  const layerIdByName = new Map(
    (existing ?? []).map((l) => [l.name as string, l.id as string])
  );

  const wanted = new Map<string, string | null>();
  for (const item of archive.items) {
    if (item.layerName && !wanted.has(item.layerName)) {
      wanted.set(item.layerName, item.layerColor);
    }
  }

  for (const [name, color] of wanted) {
    if (layerIdByName.has(name)) continue;
    const { data, error } = await supabase
      .from("layers")
      .insert({ project_id: projectId, name, color })
      .select("id")
      .single();
    if (error || !data) {
      report.failures.push(`layer "${name}": ${error?.message ?? "no id returned"}`);
      continue;
    }
    layerIdByName.set(name, data.id as string);
    report.layersCreated += 1;
  }

  // Items one at a time, reporting each, so one bad row does not cost the
  // rest. A half-finished import that says which half is far easier to
  // finish than a rollback that says nothing.
  const idBySourceId = new Map<string, string>();

  for (const item of archive.items) {
    const { data, error } = await supabase
      .from("items")
      .insert({
        project_id: projectId,
        layer_id: item.layerName ? layerIdByName.get(item.layerName) ?? null : null,
        type: item.type,
        category: item.category,
        geometry: item.geometry,
        // Carried over, not re-derived. located_by is a claim about where a
        // coordinate came from, and copying the coordinate while inventing a
        // stronger claim for it would be the one dishonest thing this import
        // could do.
        located_by: item.locatedBy,
        title: item.title,
        body: item.body,
        attribution: item.attribution,
        tags: [...new Set([...item.tags, ...tags])],
        date_start: item.dateStart,
        media: item.media.map((m) => ({ url: m.url, type: m.type ?? "image" })),
        created_by: user.id,
      })
      .select("id")
      .single();

    if (error || !data) {
      report.failures.push(
        `item "${item.title ?? item.sourceId ?? "untitled"}": ${
          error?.message ?? "no id returned"
        }`
      );
      continue;
    }
    if (item.sourceId) idBySourceId.set(item.sourceId, data.id as string);
    report.itemsCreated += 1;
  }

  for (const link of archive.links) {
    const a = idBySourceId.get(link.from);
    const b = idBySourceId.get(link.to);
    if (!a || !b) {
      report.failures.push(`link ${link.from}–${link.to}: one end was not imported`);
      continue;
    }
    // Sorted, because item_links carries a check constraint that the smaller
    // id goes first: that ordering is how the table stops the same pair being
    // stored twice, once each way round.
    const [item_a, item_b] = [a, b].sort();
    const { error } = await supabase
      .from("item_links")
      .insert({ item_a, item_b, note: link.note });
    if (error) report.failures.push(`link ${link.from}–${link.to}: ${error.message}`);
    else report.linksCreated += 1;
  }

  for (const thread of archive.threads) {
    const steps = thread.steps
      .map((s) => ({ ...s, id: idBySourceId.get(s.item) }))
      .filter((s): s is typeof s & { id: string } => !!s.id);

    if (steps.length === 0) {
      report.failures.push(
        `thread "${thread.name}": none of its ${thread.steps.length} steps were imported`
      );
      continue;
    }

    const { data, error } = await supabase
      .from("threads")
      .insert({
        project_id: projectId,
        name: thread.name,
        description: thread.description,
      })
      .select("id")
      .single();

    if (error || !data) {
      report.failures.push(`thread "${thread.name}": ${error?.message ?? "no id returned"}`);
      continue;
    }

    // Renumbered from zero rather than carrying order_index across. The
    // archive's numbers need not be contiguous - a step whose item was
    // trashed leaves a gap - and the order is what matters, not the
    // arithmetic that happened to express it.
    const rows = steps
      .sort((x, y) => x.order - y.order)
      .map((s, at) => ({
        thread_id: data.id as string,
        item_id: s.id,
        order_index: at,
        narration: s.narration,
      }));

    const { error: stepsError } = await supabase.from("thread_items").insert(rows);
    if (stepsError) {
      report.failures.push(`thread "${thread.name}" steps: ${stepsError.message}`);
      continue;
    }
    report.threadsCreated += 1;

    if (steps.length < thread.steps.length) {
      report.failures.push(
        `thread "${thread.name}": ${
          thread.steps.length - steps.length
        } of its steps point at items that were not imported`
      );
    }
  }

  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/projects/${projectId}/board`);
  revalidatePath(`/projects/${projectId}/threads`);
  return report;
}

export type UndoArchiveReport = {
  error?: string;
  itemsRemoved: number;
  threadsRemoved: number;
  layersRemoved: number;
};

/**
 * Taking an archive import back off.
 *
 * Items are matched on both provenance tags, so undoing an import from one
 * project leaves an import from another in place, and items this project made
 * itself are never in the net.
 *
 * Hard, not the soft `deleted_at` the rest of the app uses for a card a
 * person wrote: these rows were written by a machine and nobody has touched
 * them. Links and thread steps go with their items by the cascades
 * item_links and thread_items declare.
 *
 * THE EMPTY SHELLS
 *
 * Deleting the items leaves the threads and layers that held them standing
 * and empty, because neither table has tags to match on. An undo that leaves
 * five empty layers and a thread with no steps has not undone the import; it
 * has left litter with the group's project's name on it, which is worse than
 * not offering undo at all. The first version of this did exactly that - the
 * test that imported a thread and took it off again is what found it.
 *
 * So the archive is read again here, and a thread or layer is removed when
 * BOTH its name is one this archive would have created AND nothing is left in
 * it. Both conditions, because a layer the group already had and filled
 * themselves can share a name with one in the file, and emptiness alone would
 * take a layer they made and have not used yet. Matching by name follows the
 * Miro import, which matches its frames the same way and for the same reason.
 */
export async function undoArchiveImport(
  projectId: string,
  text: string
): Promise<UndoArchiveReport> {
  const empty = { itemsRemoved: 0, threadsRemoved: 0, layersRemoved: 0 };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ...empty, error: "You are signed out. Sign in and try again." };
  }

  const archive = readArchive(text);
  if ("error" in archive) return { ...empty, error: archive.error };

  const { data: gone, error } = await supabase
    .from("items")
    .delete()
    .eq("project_id", projectId)
    .contains("tags", provenanceTags(archive.sourceName))
    .select("id");

  if (error) return { ...empty, error: error.message };
  const itemsRemoved = gone?.length ?? 0;

  // Threads the archive named, that now have no steps.
  let threadsRemoved = 0;
  const threadNames = archive.threads.map((t) => t.name);
  if (threadNames.length > 0) {
    const { data: candidates } = await supabase
      .from("threads")
      .select("id, name, thread_items(count)")
      .eq("project_id", projectId)
      .in("name", threadNames);

    const bare = (candidates ?? [])
      .filter((t) => {
        const steps = t.thread_items as unknown as { count: number }[] | null;
        return (steps?.[0]?.count ?? 0) === 0;
      })
      .map((t) => t.id as string);

    if (bare.length > 0) {
      const { data: goneThreads } = await supabase
        .from("threads")
        .delete()
        .in("id", bare)
        .select("id");
      threadsRemoved = goneThreads?.length ?? 0;
    }
  }

  // Layers the archive named, that now hold nothing.
  let layersRemoved = 0;
  const layerNames = [
    ...new Set(archive.items.map((i) => i.layerName).filter((n): n is string => !!n)),
  ];
  if (layerNames.length > 0) {
    const { data: candidates } = await supabase
      .from("layers")
      .select("id, name, items(count)")
      .eq("project_id", projectId)
      .in("name", layerNames);

    const bare = (candidates ?? [])
      .filter((l) => {
        const held = l.items as unknown as { count: number }[] | null;
        return (held?.[0]?.count ?? 0) === 0;
      })
      .map((l) => l.id as string);

    if (bare.length > 0) {
      const { data: goneLayers } = await supabase
        .from("layers")
        .delete()
        .in("id", bare)
        .select("id");
      layersRemoved = goneLayers?.length ?? 0;
    }
  }

  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/projects/${projectId}/board`);
  revalidatePath(`/projects/${projectId}/threads`);

  return { itemsRemoved, threadsRemoved, layersRemoved };
}
