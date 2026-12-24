import Link from "next/link";
import { ProjectBar } from "@/components/project-bar";
import { notFound, redirect } from "next/navigation";
import { isProjectId } from "@/lib/project-id";
import { createClient } from "@/lib/supabase/server";
import {
  updateProject,
  deleteProject,
  inviteMember,
  removeMember,
  cancelInvitation,
  publishProject,
  unpublishProject,
} from "../actions";
import { relocateProjectMedia } from "../map-actions";
import {
  EditProjectForm,
  InviteMemberForm,
  RemoveMemberButton,
  CancelInvitationButton,
  RelocateMediaButton,
  DeleteProjectButton,
  PublishControls,
} from "./project-forms";

export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  // Not a uuid, so not a project. See lib/project-id.ts: without this
  // a typo in the address becomes a 500 about running a migration.
  if (!isProjectId(id)) {
    notFound();
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: project, error: projectError } = await supabase
    .from("projects")
    .select("id, name, description, public_slug, statement, cover_image_url, doco_url")
    .eq("id", id)
    .maybeSingle();

  // Same reason as the editor page: a failed query is not a missing project,
  // and reporting it as one sends you looking for a deleted row when a
  // migration is what is actually missing.
  if (projectError) {
    throw new Error(
      `Couldn't load this project: ${projectError.message}. If this names a column, a migration in supabase/ still needs running.`
    );
  }

  if (!project) {
    notFound();
  }

  const { data: members } = (await supabase.rpc("get_project_members", {
    p_project_id: id,
  })) as {
    data:
      | {
          user_id: string;
          email: string;
          role: string;
          display_name: string | null;
        }[]
      | null;
  };

  // People asked to join who have not signed in yet. They become members the
  // moment they do, so this list is a waiting room, not a permission.
  const { data: invitations } = await supabase
    .from("project_invitations")
    .select("email, created_at")
    .eq("project_id", id)
    .order("created_at");

  // Files are stored as "{project_id}/{name}". A file under a different id
  // belongs to a project this item was moved out of - it still displays, but
  // it can only be deleted by a member of that other project.
  const { data: mediaItems } = await supabase
    .from("items")
    .select("media")
    .eq("project_id", id);

  const marker = "/storage/v1/object/public/project-media/";
  const strayFiles = (mediaItems ?? []).reduce((count, row) => {
    const media = (row.media ?? []) as { url: string }[];
    return (
      count +
      media.filter((m) => {
        const at = m.url?.indexOf(marker);
        if (at === undefined || at === -1) return false;
        return !m.url.slice(at + marker.length).startsWith(`${id}/`);
      }).length
    );
  }, 0);

  return (
    <>
      {/* The cog in the bar is the mark for this page, so here it is the one
          that is lit and none of the four views is. Sticky, because the page
          is long and the bar is the way out of it. */}
      <ProjectBar
        project={project}
        view="settings"
        className="sticky top-0 z-20 border-b border-rule"
      />
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-8 px-6 py-12">
      <section className="flex flex-col gap-3">
        <h1 className="display text-xl">Settings</h1>
        <EditProjectForm
          action={updateProject.bind(null, project.id)}
          name={project.name}
          description={project.description}
          statement={project.statement}
          coverImageUrl={project.cover_image_url}
          docoUrl={project.doco_url}
        />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
          Publishing
        </h2>
        <PublishControls
          publicSlug={project.public_slug}
          publishAction={publishProject.bind(null, project.id)}
          unpublishAction={unpublishProject.bind(null, project.id)}
        />
      </section>

      {/* Deliberately its own section rather than a line under Publishing.
          Publishing is about showing the work to readers; this is about the
          work surviving without us. A group should be able to leave with
          their archive the way they would leave a library with their notes. */}
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
          The archive
        </h2>
        <p className="max-w-[60ch] text-sm leading-relaxed text-ink-secondary">
          Every item, its layer, its tags and what its coordinate claims, as a
          GeoJSON file. It opens in QGIS and anything else that reads maps.
          Items with no location are in the file with no coordinate, which is
          the truth about them. Keep a copy at the end of the semester.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`/projects/${project.id}/archive`}
            download
            className="press self-start rounded-md border border-rule bg-card px-3.5 py-2 text-sm"
          >
            Download everything
          </a>
          <a
            href={`/projects/${project.id}/export`}
            download
            className="press self-start rounded-md px-2 py-2 text-sm text-ink-muted underline hover:text-ink"
          >
            GeoJSON only
          </a>
        </div>
        <p className="max-w-[60ch] text-sm leading-relaxed text-ink-secondary">
          &ldquo;Everything&rdquo; is a ZIP: the same GeoJSON, and every
          photograph, recording and document it names, in the folders the file
          already points at. That pairing is what makes it an archive rather
          than an index — it opens in ten years with no account and no network.
          The large ones take a minute.
        </p>
        <p className="max-w-[60ch] text-sm leading-relaxed text-ink-secondary">
          An archive goes back in as well as out:{" "}
          <Link
            href={`/projects/${project.id}/import-archive`}
            className="underline"
          >
            import one into this project
          </Link>{" "}
          to bring another project&apos;s items, layers, links and threads
          here without working in that project at all.
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
          Members
        </h2>
        <ul className="flex flex-col gap-2">
          {members?.map((member) => (
            <li
              key={member.user_id}
              className="flex items-center justify-between text-sm"
            >
              <span>
                {member.display_name ? (
                  <>
                    {member.display_name}{" "}
                    <span className="text-ink-muted">({member.email})</span>
                  </>
                ) : (
                  member.email
                )}
                {member.role === "instructor" && (
                  <span className="ml-2 rounded bg-paper px-1.5 py-0.5 text-xs text-ink-secondary">
                    instructor
                  </span>
                )}
              </span>
              {member.user_id !== user.id && (
                <RemoveMemberButton
                  action={removeMember.bind(null, project.id, member.user_id)}
                />
              )}
            </li>
          ))}
        </ul>
        {invitations && invitations.length > 0 && (
          <div className="flex flex-col gap-2 border-t border-rule pt-3">
            <p className="label">Invited, not yet signed in</p>
            <ul className="flex flex-col gap-2">
              {invitations.map((invitation) => (
                <li
                  key={invitation.email}
                  className="flex items-center justify-between text-sm"
                >
                  <span className="text-ink-secondary">{invitation.email}</span>
                  <CancelInvitationButton
                    action={cancelInvitation.bind(
                      null,
                      project.id,
                      invitation.email
                    )}
                  />
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-ink-muted">
              They join this project automatically the first time they sign in.
              Nothing is emailed by the tool &mdash; send them the address of
              the site yourself.
            </p>
          </div>
        )}

        <InviteMemberForm action={inviteMember.bind(null, project.id)} />
      </section>

      {strayFiles > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="label">Files</h2>
          <p className="text-[13px] text-ink-secondary">
            {strayFiles === 1
              ? "One file in this project is"
              : `${strayFiles} files in this project are`}{" "}
            still stored under another project&apos;s folder, from being moved
            here. They display normally, but they can only be deleted by
            someone who belongs to that other project &mdash; and if it is ever
            deleted, they can never be tidied up at all.
          </p>
          <RelocateMediaButton
            action={relocateProjectMedia.bind(null, project.id)}
          />
        </section>
      )}

      <section className="border-t border-rule pt-6">
        <DeleteProjectButton action={deleteProject.bind(null, project.id)} />
      </section>
      </main>
    </>
  );
}
