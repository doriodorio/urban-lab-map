-- Close the last way in.
--
-- WHAT IS STILL OPEN
--
-- private_media.sql turned the bucket private and added a read policy that
-- asks who is being served. Turning it private worked - direct
-- .../object/public/... urls fail now. The policy did nothing, because this
-- sat beside it:
--
--   project_media_read_public | SELECT | {public} | (bucket_id = 'project-media')
--
-- Everyone, every file, no question asked. Postgres combines permissive
-- policies with OR, so a row is readable if ANY of them allows it: the
-- strict policy could only ever widen what this one already granted, never
-- narrow it.
--
-- What that leaves open is signing. The anon key is public by design - it is
-- in every page of the app - so anyone holding it can ask storage to sign a
-- path and read the file, without going near the app. Checked, not assumed:
-- a signed link minted that way for a project nobody has published returned
-- the whole image.
--
-- WHAT THIS DOES
--
-- Drops that one policy. Nothing replaces it; the policy added in
-- private_media.sql is already in place and takes over - a member of the
-- project, or anybody once the project is published.
--
-- WHAT IT DOES NOT TOUCH
--
-- Uploading and deleting, which are governed by separate policies for
-- authenticated members:
--
--   project_media_insert_members | INSERT
--   project_media_delete_members | DELETE
--
-- Both stay. The app makes no other storage calls - it uploads and it signs,
-- it never lists a folder or upserts - so dropping a SELECT policy cannot
-- reach them.
--
-- IF SOMETHING BREAKS
--
-- Putting it back is one statement, and it returns the bucket to being
-- readable by anyone:
--
--   create policy project_media_read_public on storage.objects
--     for select to public using (bucket_id = 'project-media'::text);

drop policy if exists project_media_read_public on storage.objects;

-- What remains on the bucket. Expect three rows: the SELECT policy that asks
-- can_read_project_media, and the INSERT and DELETE policies for members.
select policyname, cmd, roles::text as granted_to
from pg_policies
where schemaname = 'storage' and tablename = 'objects'
order by cmd, policyname;
