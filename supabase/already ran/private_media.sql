-- Make project-media private, and say in one place who may read a file.
--
-- WHAT IS WRONG TODAY
--
-- The bucket is public. Every photograph a group uploads gets a permanent
-- unauthenticated URL, and nothing about that URL is scoped to the project
-- it belongs to. A project with public_slug null - one nobody has published -
-- still serves its photographs to anyone who has the address. This was
-- checked, not assumed: a file belonging to an unpublished project answered
-- 200 to a request carrying no cookie at all.
--
-- So "unpublished project" has never meant "private photographs", and the
-- group was never told that.
--
-- WHAT THIS DOES
--
-- Turns the bucket private and adds one read policy, so a file is readable
-- only by someone who may see the project it sits in - a member of it, or
-- anybody at all once that project has been published. Uploading is not
-- touched: whatever policies already govern insert, update and delete stay
-- exactly as they are.
--
-- Files are addressed as <project id>/<uuid>.<ext>, so the first folder of
-- the object's name is the project. That is how the policy finds it.
--
-- AFTER RUNNING THIS
--
-- The app stops linking to storage directly and asks /media/<path> instead,
-- which checks this policy by asking for a signed URL and sends the browser
-- on to it. Nothing else needs changing.
--
-- Two consequences worth knowing before you run it:
--
--   * Any image URL already written into an exported .geojson stops
--     resolving. The ZIP export is unaffected - it carries the files
--     themselves, which is exactly why it exists.
--   * An item imported from another project's archive points at that
--     project's file. It keeps working while the source project is
--     published or the reader belongs to it, and stops when neither is
--     true. That is the correct answer, but it is a change: today it always
--     works, because today everything is public.

-- Who may read a file, asked of the project id in its path.
--
-- security definer because the caller may be anonymous and has no business
-- reading the projects table directly; this answers one boolean and nothing
-- else. The project id arrives as text straight from the object's name, so
-- it is compared as text - casting unknown input to uuid would raise on a
-- stray folder instead of simply saying no.
create or replace function public.can_read_project_media(project_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from projects p
    where p.id::text = project_id
      and (
        p.public_slug is not null
        or exists (
          select 1
          from project_members m
          where m.project_id = p.id
            and m.user_id = auth.uid()
        )
      )
  );
$$;

revoke all on function public.can_read_project_media(text) from public;
grant execute on function public.can_read_project_media(text) to anon, authenticated;

drop policy if exists "project media is readable by those who may see it"
  on storage.objects;

create policy "project media is readable by those who may see it"
  on storage.objects
  for select
  to anon, authenticated
  using (
    bucket_id = 'project-media'
    and public.can_read_project_media((storage.foldername(name))[1])
  );

-- Last, because until this line the policy above has no effect: a public
-- bucket serves reads without consulting it.
update storage.buckets set public = false where id = 'project-media';
