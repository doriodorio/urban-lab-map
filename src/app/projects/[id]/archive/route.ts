import { createClient } from "@/lib/supabase/server";
import {
  buildArchive,
  contentDisposition,
  isFailure,
  type ArchiveFile,
} from "@/lib/project-archive";
import { assertFitsInZip, zipStream, type ZipEntry } from "@/lib/zip";

/**
 * The whole project in one download: the GeoJSON, and every photograph,
 * recording and document it names.
 *
 * The GeoJSON route has existed for a while and says of itself that "an
 * export and a backup folder together are a complete archive". That was true
 * and it was also unreachable: the backup half is scripts/backup.mjs, which
 * needs the repository, a terminal and the service keys. Precisely one person
 * can run it. Everyone else downloaded a file whose `file` paths pointed into
 * a folder they had no way to produce - an index of photographs they could
 * not open, for a project whose entire content is photographs.
 *
 * So the layout here is not a new one. It is backupPath's layout, unchanged:
 *
 *   <project name> <date>.geojson
 *   media/<project-id>/<file>
 *
 * which means the `file` field each feature already carries resolves inside
 * this zip with nothing rewritten, and a zip and a backup folder are
 * interchangeable halves.
 */

/**
 * Long enough for the largest real project over a slow connection, and no
 * longer. Vercel's own default is "set by the deployment platform", which is
 * not a number anyone can plan against.
 *
 * Projects today run from 4.7 MB to 34 MB, bar one 311 MB leftover that is
 * about to be deleted. At 34 MB this spends most of its time waiting on
 * Supabase, not on CPU - there is no compression here by design.
 */
export const maxDuration = 300;

/** Fetched one at a time, so memory stays the size of a single photograph. */
async function* fetchEntries(
  files: ArchiveFile[],
  geojson: ZipEntry
): AsyncGenerator<ZipEntry> {
  yield geojson;

  for (const file of files) {
    const response = await fetch(file.url);

    // A missing file is reported, not skipped. An archive that quietly omits
    // a photograph is the failure this whole route exists to prevent, and the
    // stream has already started, so there is no status code left to send:
    // the only honest signal is to break the download.
    if (!response.ok) {
      throw new Error(
        `${file.path} could not be read from storage (${response.status}).`
      );
    }

    yield {
      path: file.path,
      bytes: new Uint8Array(await response.arrayBuffer()),
    };
  }
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();

  const archive = await buildArchive(supabase, id);
  if (isFailure(archive)) {
    return new Response(archive.message, { status: archive.status });
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const geojson: ZipEntry = {
    path: `${archive.project.name} ${stamp}.geojson`,
    bytes: new TextEncoder().encode(
      JSON.stringify(archive.collection, null, 2)
    ),
  };

  // Checked before a byte is sent, because once the stream is open a failure
  // can only truncate the download. The sizes of the media files are not known
  // yet; zipStream carries the same check for what this one cannot see.
  try {
    assertFitsInZip(archive.files.length + 1, geojson.bytes.length);
  } catch (error) {
    return new Response(
      error instanceof Error ? error.message : "Archive too large",
      { status: 413 }
    );
  }

  // Async iterator to ReadableStream, the pattern the Next.js docs give for a
  // route handler that streams (03-file-conventions/route.md).
  const bytes = zipStream(fetchEntries(archive.files, geojson));
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await bytes.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": contentDisposition(
        archive.project.name,
        stamp,
        "zip"
      ),
      // No length: the total is only known once every file has been read, and
      // reading them all first is the one thing streaming is here to avoid.
      "Cache-Control": "no-store, private",
    },
  });
}
