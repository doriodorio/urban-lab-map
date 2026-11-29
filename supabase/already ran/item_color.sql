-- A colour of its own for an item.
--
-- On the board the header strip of a card shows this colour, and with none set
-- it shows the colour of the layer it is in. So null is not "no colour" but
-- "whatever the layer says", and recolouring a layer carries every card that
-- was never given its own.
--
-- Hex rather than a name from a fixed list: groups arrive with material already
-- colour-coded elsewhere, in colours that are theirs, and what a colour means
-- is up to each group.
--
-- Safe to run twice.

alter table items add column if not exists color text;

alter table items drop constraint if exists items_color_is_hex;
alter table items
  add constraint items_color_is_hex
  check (color is null or color ~ '^#[0-9a-f]{6}$');

-- Have the API see the new column at once.
notify pgrst, 'reload schema';
