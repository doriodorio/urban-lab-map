import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ImportArchiveForm } from "./import-archive-form";

/**
 * Bringing another project's archive into this one.
 *
 * The file is chosen here rather than read off the disk, which is the
 * difference between this and the Miro import: that one reads a folder the
 * server owns, this one takes a document somebody exported, possibly from a
 * different Supabase, possibly a year ago. So the page reads it in the
 * browser, sends the text to be parsed, and shows what it found before
 * offering a button.
 */
export default async function ImportArchivePage({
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

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-8 px-6 py-12">
      <div>
        <Link
          href={`/projects/${id}`}
          className="text-sm text-ink-muted underline"
        >
          ← {project.name}
        </Link>
      </div>

      <header className="flex flex-col gap-2">
        <h1 className="display text-xl">Import a project archive</h1>
        <p className="max-w-[62ch] text-sm text-ink-secondary">
          The <span className="font-mono text-[12px]">.geojson</span> that
          another project&apos;s Export produces — its items, its layers, the
          links between them and its guided threads — added to this project.
          Nothing in the other project is touched or even written to; the file
          is the only thing that moves.
        </p>
        <p className="max-w-[62ch] text-sm text-ink-secondary">
          Photographs are referenced, not copied: an imported item points at
          the same file the original did. That means no upload and no
          duplicate, and it also means that deleting the project the archive
          came from takes the photographs of this copy with it.
        </p>
      </header>

      <ImportArchiveForm projectId={id} />
    </main>
  );
}
