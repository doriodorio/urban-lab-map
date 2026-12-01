import { createClient } from "@/lib/supabase/server";
import {
  buildArchive,
  contentDisposition,
  isFailure,
} from "@/lib/project-archive";

/**
 * The project as a GeoJSON file.
 *
 * The collection itself, and the reasoning behind every field in it, lives in
 * `@/lib/project-archive` - shared with the ZIP download, which is the same
 * collection plus the photographs it names.
 */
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

  return new Response(JSON.stringify(archive.collection, null, 2), {
    headers: {
      "Content-Type": "application/geo+json; charset=utf-8",
      "Content-Disposition": contentDisposition(
        archive.project.name,
        stamp,
        "geojson"
      ),
      // The archive is the members' own material; nothing should hold a copy
      // between them and it.
      "Cache-Control": "no-store, private",
    },
  });
}
