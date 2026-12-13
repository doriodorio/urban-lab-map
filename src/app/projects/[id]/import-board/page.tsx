import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { listExtractions, previewImport } from "./actions";
import { ImportBoardForm } from "./import-board-form";

/**
 * Bringing a board's writing in, given a page because it should be looked at
 * first.
 *
 * Forty-seven cards was more than anybody checks after the fact, and קבוצה 2
 * is five hundred. So the page reads the chosen extraction, lays it out,
 * counts what it found and shows the arrangement frame by frame before
 * offering a button. If the numbers look wrong here, nothing has been written
 * yet.
 *
 * Which extraction is a search param rather than a state: it is a page you
 * arrive at, look at, and either run or leave, so the chosen folder belongs
 * in the URL where a reload keeps it and the back button undoes it.
 */
export default async function ImportBoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string }>;
}) {
  const { id } = await params;
  const { from } = await searchParams;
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

  const extractions = await listExtractions();
  const preview = await previewImport(from);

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

      {extractions.length > 1 && (
        <nav className="flex flex-col gap-2">
          <p className="text-[11px] uppercase tracking-wide text-ink-muted">
            Extraction
          </p>
          <div className="flex flex-wrap gap-2">
            {extractions.map((extraction) => {
              const chosen =
                !("error" in preview) && preview.slug === extraction.slug;
              return (
                <Link
                  key={extraction.slug}
                  href={`/projects/${id}/import-board?from=${encodeURIComponent(
                    extraction.slug
                  )}`}
                  aria-current={chosen ? "true" : undefined}
                  className={`press rounded-md border px-3 py-2 text-sm ${
                    chosen
                      ? "border-ink bg-ink text-paper"
                      : "border-rule bg-card"
                  }`}
                >
                  {extraction.slug}
                  <span
                    className={`ml-2 text-[12px] tabular-nums ${
                      chosen ? "opacity-70" : "text-ink-muted"
                    }`}
                  >
                    {extraction.files} files
                    {extraction.links > 0 ? ` · ${extraction.links} links` : ""}
                  </span>
                </Link>
              );
            })}
          </div>
        </nav>
      )}

      {"error" in preview ? (
        <div className="rounded-md border border-rule bg-card p-4 text-sm text-ink-secondary">
          {preview.error}
        </div>
      ) : (
        <ImportBoardForm
          projectId={id}
          slug={preview.slug}
          summary={preview.summary}
          skipped={preview.skipped}
          links={preview.links}
          linksOnBoard={preview.linksOnBoard}
          linksLabelled={preview.linksLabelled}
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
