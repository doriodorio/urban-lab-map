-- One question, so the editor shows its answer.
--
-- WHY THIS IS NEEDED
--
-- private_media.sql added a read policy saying a file is readable only by
-- someone who may see its project, and turned the bucket private. Turning it
-- private worked: direct .../object/public/... urls now fail.
--
-- The policy changed nothing. Postgres combines permissive policies with OR,
-- so a strict policy added beside an existing permissive one grants
-- everything the permissive one granted - a row is visible if ANY of them
-- says so. A bucket that was public almost certainly already has such a
-- policy, added when it was set up.
--
-- Checked, not assumed. Using the anon key - which is public by design, in
-- every page of the app - a signed link was minted for a project nobody has
-- published, and fetching it returned the whole image. The app's own route
-- now asks can_read_project_media before it signs, so that path is closed.
-- This is the path that goes straight to storage and never touches the app.
--
-- WHAT TO DO
--
-- Run this. It only reads. Look for a SELECT policy whose using_clause does
-- NOT mention can_read_project_media - most likely named something like
-- "Public Access", with a clause of just (bucket_id = 'project-media') or
-- plain true. Send back what it prints.
--
-- The name is not guessed at here on purpose: dropping the wrong policy
-- would break uploading, which is governed by the INSERT and UPDATE policies
-- in the same list.

select
  policyname,
  cmd,
  roles::text      as granted_to,
  qual::text       as using_clause,
  with_check::text as with_check_clause
from pg_policies
where schemaname = 'storage'
  and tablename = 'objects'
order by cmd, policyname;
