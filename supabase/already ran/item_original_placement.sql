-- Where a point was before anybody moved it, so that it can be put back.
--
-- Run this once. Safe to run twice.
--
-- Points moved before this was run were not recorded and cannot be recovered
-- by it.
--
-- WHY A TABLE OF ITS OWN
--
-- get_public_project() sends the whole of each item's row to anyone with the
-- published link. A column on items would publish the old position too, and a
-- point is sometimes moved so that it no longer says where somebody was. Here
-- only the project's members can read it.
--
-- WHY A TRIGGER
--
-- The first move is the one moment the original is still there to be copied.
-- Done here, the copy and the move succeed or fail together, whatever made the
-- change.
--
-- A point placed from its photo's own location (located_by becomes 'photo') is
-- being put back rather than moved: nothing is recorded, and any saved row is
-- dropped.
--
-- A point put back exactly where it started also gets back its `located_by`:
-- the claim about how the place is known was true of that position, and the
-- row is dropped, since the point has not been moved.

create table if not exists item_original_placements (
  item_id uuid primary key references items(id) on delete cascade,
  geometry jsonb not null,
  located_by text,
  recorded_at timestamptz not null default now()
);

alter table item_original_placements enable row level security;

-- Reading only. There is no policy for writing: the trigger below is the one
-- writer, so an original cannot be rewritten from a browser.
drop policy if exists "original_placements_read_by_members"
  on item_original_placements;
create policy "original_placements_read_by_members"
  on item_original_placements
  for select to authenticated
  using (
    exists (
      select 1 from items i
      where i.id = item_id and is_project_member(i.project_id)
    )
  );

/*
 * SECURITY DEFINER so that it can write to a table nobody else may write to.
 * It runs only as part of an update to items that the row level security there
 * has already allowed.
 */
create or replace function keep_original_placement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  original item_original_placements%rowtype;
begin
  if old.geometry->>'type' is distinct from 'Point'
     or new.geometry->>'type' is distinct from 'Point'
     or new.geometry->'coordinates' = old.geometry->'coordinates'
  then
    return new;
  end if;

  -- Dragging never claims 'photo'; only placing a point from its photo does.
  if new.located_by = 'photo' and old.located_by = 'moved' then
    delete from item_original_placements where item_id = old.id;
    return new;
  end if;

  select * into original
  from item_original_placements
  where item_id = old.id;

  if not found then
    insert into item_original_placements (item_id, geometry, located_by)
    values (old.id, old.geometry, old.located_by)
    on conflict (item_id) do nothing;
  elsif new.geometry->'coordinates' = original.geometry->'coordinates' then
    new.geometry := original.geometry;
    new.located_by := original.located_by;
    delete from item_original_placements where item_id = old.id;
  end if;

  return new;
end;
$$;

revoke all on function keep_original_placement() from public;

drop trigger if exists items_keep_original_placement on items;
create trigger items_keep_original_placement
  before update of geometry on items
  for each row
  execute function keep_original_placement();

-- So the API sees the new table without waiting.
notify pgrst, 'reload schema';
