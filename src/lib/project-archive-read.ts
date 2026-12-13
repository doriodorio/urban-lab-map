/**
 * Reading a project archive back in.
 *
 * The other direction of `project-archive.ts`, and deliberately a separate
 * file: that one answers "what is this project, written down so it outlives
 * Supabase", and this one answers "what of a written-down project can be
 * rebuilt here". They are not mirror images, and pretending they were would
 * hide the places they differ.
 *
 * WHAT COMES BACK, AND WHAT CANNOT
 *
 * Items, layers, links and threads all come back. Threads were not in the
 * archive at first, and were added to the export on 2026-12-13 rather than
 * documented as a loss: a thread is the one part of a project that is purely
 * the group's argument - the order they decided to walk somebody through
 * what they found, and the narration saying why each step follows the last.
 * An archive that kept the findings and dropped the telling is not a backup
 * of the work. An older file has no `threads` key, which this reader reports
 * as absent rather than as none.
 *
 * Media is referenced, not copied. Each entry keeps the `url` it had, which
 * works because project-media is a public bucket - a photograph's URL is
 * readable without an account and is not scoped to the project that uploaded
 * it. That is what makes this cheap. It also means an imported item depends
 * on the source project's files continuing to exist: delete the source and
 * the photograph goes with it. `file` is dropped, because it is a path inside
 * a ZIP and means nothing in the database.
 *
 * WHY IT VALIDATES RATHER THAN TRUSTS
 *
 * This file arrives from somebody's disk, not from a folder the server
 * controls. Every field is checked and anything unrecognised is left out
 * rather than written through: an archive is a document, and a document can
 * be edited, truncated, or be a different file with the same extension.
 */

export type ArchiveLayer = { id: string; name: string; color: string | null };

export type ArchiveItem = {
  /** The id it had in the project it came from, for re-joining the links. */
  sourceId: string | null;
  type: string;
  category: string | null;
  title: string | null;
  body: string | null;
  attribution: string | null;
  tags: string[];
  dateStart: string | null;
  locatedBy: string | null;
  geometry: unknown | null;
  layerName: string | null;
  layerColor: string | null;
  media: { url: string; type: string | null }[];
};

export type ArchiveLink = { from: string; to: string; note: string | null };

export type ArchiveThread = {
  name: string;
  description: string | null;
  steps: { item: string; order: number; narration: string | null }[];
};

export type ReadArchive = {
  /** The project the file says it came from. Used for a provenance tag. */
  sourceName: string | null;
  items: ArchiveItem[];
  layers: ArchiveLayer[];
  links: ArchiveLink[];
  threads: ArchiveThread[];
  /**
   * True when the file has no `threads` key at all - written before the
   * export carried them. Different from a project that simply has none, and
   * the importer says which, because "your tours were not in this file" and
   * "there were no tours" send a reader to different places.
   */
  threadsAbsent: boolean;
  /** Features that were dropped, and why, so nothing vanishes silently. */
  rejected: string[];
};

const FORMAT = 1;

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/**
 * GeoJSON geometry, loosely.
 *
 * Loosely on purpose: the column is jsonb and the map draws what it is given,
 * so the question here is only "is this shaped like a geometry at all", not
 * "is every ring closed". A stricter check would reject valid work over a
 * detail this import has no opinion about.
 */
function geometry(value: unknown): unknown | null {
  if (!value || typeof value !== "object") return null;
  const type = (value as { type?: unknown }).type;
  return typeof type === "string" && "coordinates" in value ? value : null;
}

export function readArchive(text: string): { error: string } | ReadArchive {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: "That file is not JSON. An archive is the .geojson a project's Export produces." };
  }

  if (!parsed || typeof parsed !== "object") {
    return { error: "That file is JSON, but not a GeoJSON collection." };
  }

  const root = parsed as Record<string, unknown>;
  if (root.type !== "FeatureCollection" || !Array.isArray(root.features)) {
    return {
      error:
        "That is not a FeatureCollection. Use the .geojson from a project's Export, not the ZIP and not a map file from elsewhere.",
    };
  }

  const meta = (root.urban_lab ?? null) as Record<string, unknown> | null;
  if (!meta) {
    return {
      error:
        "That GeoJSON has no `urban_lab` section, so it was not written by this tool. Only an archive this app exported can be read back.",
    };
  }
  // Newer than this reader is a refusal; older is not. Fields have only
  // been added so far, and rejecting last month's export because this
  // month's writes one more key would make every archive perishable - the
  // opposite of the point.
  if (typeof meta.format === "number" && meta.format > FORMAT) {
    return {
      error: `That archive is format ${meta.format}; this version reads up to format ${FORMAT}. Update the app and try again.`,
    };
  }

  const project = (meta.project ?? null) as Record<string, unknown> | null;

  const layers: ArchiveLayer[] = Array.isArray(meta.layers)
    ? meta.layers.flatMap((l) => {
        if (!l || typeof l !== "object") return [];
        const row = l as Record<string, unknown>;
        const name = str(row.name);
        if (!name) return [];
        return [{ id: str(row.id) ?? name, name, color: str(row.color) }];
      })
    : [];

  const links: ArchiveLink[] = Array.isArray(meta.links)
    ? meta.links.flatMap((l) => {
        if (!l || typeof l !== "object") return [];
        const row = l as Record<string, unknown>;
        const from = str(row.from);
        const to = str(row.to);
        if (!from || !to || from === to) return [];
        return [{ from, to, note: str(row.note) }];
      })
    : [];

  const threadsAbsent = !("threads" in meta);
  const threads: ArchiveThread[] = Array.isArray(meta.threads)
    ? meta.threads.flatMap((t) => {
        if (!t || typeof t !== "object") return [];
        const row = t as Record<string, unknown>;
        const name = str(row.name);
        if (!name) return [];
        const steps = Array.isArray(row.steps)
          ? row.steps.flatMap((s) => {
              if (!s || typeof s !== "object") return [];
              const step = s as Record<string, unknown>;
              const item = str(step.item);
              if (!item) return [];
              return [
                {
                  item,
                  order: typeof step.order === "number" ? step.order : 0,
                  narration: str(step.narration),
                },
              ];
            })
          : [];
        return [{ name, description: str(row.description), steps }];
      })
    : [];

  const items: ArchiveItem[] = [];
  const rejected: string[] = [];

  root.features.forEach((feature, at) => {
    if (!feature || typeof feature !== "object") {
      rejected.push(`feature ${at + 1}: not an object`);
      return;
    }
    const props = ((feature as Record<string, unknown>).properties ?? null) as
      | Record<string, unknown>
      | null;
    if (!props) {
      rejected.push(`feature ${at + 1}: no properties`);
      return;
    }

    const type = str(props.type);
    if (!type) {
      // The column is `not null`, so an insert would fail on this row anyway.
      // Better to say which feature, here, than to report it halfway through
      // a write.
      rejected.push(`feature ${at + 1}: no type`);
      return;
    }

    items.push({
      sourceId: str(props.id),
      type,
      category: str(props.category),
      title: str(props.title),
      body: str(props.body),
      attribution: str(props.attribution),
      tags: strings(props.tags),
      dateStart: str(props.date),
      locatedBy: str(props.located_by),
      geometry: geometry((feature as Record<string, unknown>).geometry),
      layerName: str(props.layer),
      layerColor: str(props.layer_color),
      media: Array.isArray(props.media)
        ? props.media.flatMap((m) => {
            if (!m || typeof m !== "object") return [];
            const row = m as Record<string, unknown>;
            const url = str(row.url);
            // `file` is a path inside the ZIP. It is the archive's business,
            // not the database's, and carrying it through would put a dead
            // path in every imported item's media.
            return url ? [{ url, type: str(row.type) }] : [];
          })
        : [],
    });
  });

  if (items.length === 0) {
    return { error: "That archive holds no items this import can read." };
  }

  return {
    sourceName: str(project?.name),
    items,
    layers,
    links,
    threads,
    threadsAbsent,
    rejected,
  };
}

/** The tags every imported item carries, and that undo matches on. */
export function provenanceTags(sourceName: string | null): string[] {
  // `archive` is the counterpart of the Miro import's `miro`: one tag that
  // selects everything an import wrote, because no column records where a
  // card came from. The second names the source, so undoing one import does
  // not take another one off with it - and so that a year later the filter
  // panel can still answer "where did these come from".
  return sourceName ? ["archive", `from:${sourceName}`] : ["archive"];
}
