-- Frames on the board: a named rectangle a group draws around some cards.
--
-- Run this once. Safe to run twice. Needs canvas_board.sql first.
--
-- WHY A TABLE OF ITS OWN
--
-- A frame is not research material. Stored as an item it would turn up in the
-- gallery, the search, the export and the published map as a thing the group
-- found, and every one of those would need to learn to leave it out.
--
-- WHY NOTHING SAYS WHICH CARDS ARE IN WHICH FRAME
--
-- A card is in a frame when it is sitting in it. A stored membership would be a
-- second answer to a question the positions already answer, and the two would
-- disagree the first time somebody dragged a card out.
--
-- Same discipline as items.canvas: board units, a layout fact, never a
-- location.

create table if not exists board_frames (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  name text not null default '' check (char_length(name) <= 200),
  x integer not null check (x between -100000 and 100000),
  y integer not null check (y between -100000 and 100000),
  w integer not null check (w between 200 and 100000),
  h integer not null check (h between 150 and 100000),
  created_at timestamptz not null default now()
);

create index if not exists board_frames_project_id_idx
  on board_frames(project_id);

alter table board_frames enable row level security;

drop policy if exists "board_frames_all_members" on board_frames;
create policy "board_frames_all_members" on board_frames
  for all to authenticated
  using (is_project_member(project_id))
  with check (is_project_member(project_id));

/*
 * Move a frame together with what is in it.
 *
 * One function so that it is one transaction. Done as a request per card, a
 * connection dropped halfway would leave a frame in its new place with half
 * its cards in the old one, and the arrangement is the thing being saved.
 *
 * SECURITY INVOKER, on purpose: the row level security policies decide what
 * the caller may move, exactly as for any other update.
 *
 * Which cards and inner frames travel is decided by the caller, from what was
 * inside the frame on screen when it was picked up. The shift is relative, so
 * a card somebody else moved in the meantime keeps their change and shifts
 * from there.
 *
 * A shift that would carry anything past the edge of the board fails whole.
 */
create or replace function move_board_frame(
  p_project_id uuid,
  p_frame_id uuid,
  p_inner_frame_ids uuid[],
  p_item_ids uuid[],
  p_dx integer,
  p_dy integer
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  update board_frames
  set x = x + p_dx, y = y + p_dy
  where id = p_frame_id and project_id = p_project_id;

  if not found then
    return false;
  end if;

  update board_frames
  set x = x + p_dx, y = y + p_dy
  where id = any(p_inner_frame_ids)
    and id <> p_frame_id
    and project_id = p_project_id;

  update items
  set canvas = canvas || jsonb_build_object(
    'x', round((canvas->>'x')::numeric) + p_dx,
    'y', round((canvas->>'y')::numeric) + p_dy
  )
  where id = any(p_item_ids)
    and project_id = p_project_id
    and canvas is not null
    and deleted_at is null;

  if exists (
    select 1 from items
    where id = any(p_item_ids)
      and project_id = p_project_id
      and canvas is not null
      and (
        abs((canvas->>'x')::numeric) > 100000
        or abs((canvas->>'y')::numeric) > 100000
      )
  ) then
    raise exception 'That would move a card past the edge of the board.';
  end if;

  return true;
end;
$$;

grant execute on function move_board_frame(uuid, uuid, uuid[], uuid[], integer, integer)
  to authenticated;
