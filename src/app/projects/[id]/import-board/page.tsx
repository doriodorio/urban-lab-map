import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { previewImport } from "./actions";
import { ImportBoardForm } from "./import-board-form";

/**
 * A one-off migration, given a page because it should be looked at first.
 *
 * Forty-seven cards is more than anybody checks after the fact. So the page
 * reads the extraction, lays it out, counts what it found and shows the
 * arrangement frame by frame before offering a button. If the numbers look
 * wrong here, nothing has been written yet.
 */
export default async function ImportBoardPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: project } = await supabase
    .from("projects")
    .select("id, name")
    .eq("id", id)
    .maybeSingle();

  if (!project) {
    notFound();
  }

  const preview = await previewImport();

  // Shown so a second run is refused here rather than discovered halfway in.
  const { count: framesAlready } = await supabase
    .from("board_frames")
    .select("id", { count: "exact", head: true })
    .eq("project_id", id);

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-8 px-6 py-12">
      <div>
        <Link
          href={`/projects/${id}/board`}
          className="text-sm text-ink-muted underline"
        >
          ← {project.name} · Board
        </Link>
      </div>

      <header className="flex flex-col gap-2">
        <h1 className="display text-xl">Import a Miro board</h1>
        <p className="max-w-[62ch] text-sm text-ink-secondary">
          The writing from a Miro board — the notes, the terms, the
          transcripts — onto this project&apos;s board, each card inside a
          frame named after the frame it came from. The photographs are not
          touched: they are already on the map, with their locations.
        </p>
        <p className="max-w-[62ch] text-sm text-ink-secondary">
          Every card arrives with no location at all, which is the honest
          value for an argument about a street rather than a thing found in
          one. Nothing is added to the map and no layer is created.
        </p>
      </header>

      {"error" in preview ? (
        <div className="rounded-md border border-rule bg-card p-4 text-sm text-ink-secondary">
          {preview.error}
        </div>
      ) : (
        <ImportBoardForm
          projectId={id}
          summary={preview.summary}
          skipped={preview.skipped}
          links={preview.links}
          framesAlready={framesAlready ?? 0}
          frames={preview.frames.map((frame) => ({
            name: frame.name,
            kind: frame.kind,
            items: frame.items.length,
            w: frame.rect.w,
            h: frame.rect.h,
            titles: frame.items
              .map(
                (item) =>
                  item.title ??
                  item.body.replace(/[*_#>\-]/g, "").trim().slice(0, 70)
              )
              .slice(0, 4),
          }))}
        />
      )}
    </main>
  );
}
