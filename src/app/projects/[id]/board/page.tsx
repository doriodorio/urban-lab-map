import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isProjectId } from "@/lib/project-id";
import { createClient } from "@/lib/supabase/server";
import { createItem, createItemLink, deleteItemLink } from "../map-actions";
import {
  setItemCanvas,
  setItemCanvasMany,
  setItemColor,
  updateItemDetails,
  createBoardItem,
} from "./board-actions";
import {
  createFrame,
  updateFrame,
  moveFrame,
  deleteFrame,
} from "./frame-actions";
import { Board } from "./board";

/**
 * The board: the project's other view.
 *
 * Not a second workspace. The same items as the map, arranged by hand instead
 * of by coordinate - because half of this research has no coordinate and
 * never will. An article about a street was not written on it; a concept is
 * not anywhere at all.
 *
 * Until this existed the archive had nowhere to put that half, and it showed:
 * of 463 items, 449 were photographs and not one had a body longer than two
 * hundred characters. The reading, the terms and the comparisons went to a
 * whiteboard tool instead, where they sit in a file that has never heard of
 * Jerusalem.
 *
 * The argument for keeping them here instead is not that this is a better
 * whiteboard. It is that a card on this board and a pin on that map are the
 * same row, so an article can be joined to the photograph that answers it,
 * and either can be opened from the other. That is the thing a separate tool
 * cannot do at any price.
 */
export default async function BoardPage({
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
    .select("id, name")
    .eq("id", id)
    .maybeSingle();

  if (projectError) {
    throw new Error(`Couldn't load this project: ${projectError.message}`);
  }
  if (!project) {
    notFound();
  }

  const [itemsResult, layersResult, framesResult, colorsResult] =
    await Promise.all([
      supabase
        .from("items")
        .select(
          "id, title, type, body, attribution, media, canvas, layer_id, geometry, located_by, tags, date_start, category, created_by"
        )
        .eq("project_id", id)
        .is("deleted_at", null)
        .order("created_at"),
      supabase
        .from("layers")
        .select("id, name, color")
        .eq("project_id", id)
        .order("created_at"),
      supabase
        .from("board_frames")
        .select("id, name, x, y, w, h")
        .eq("project_id", id)
        .order("created_at"),
      // Asked for apart from the items, so that a database without the column
      // yet costs the board its card colours and not its cards.
      supabase
        .from("items")
        .select("id, color")
        .eq("project_id", id)
        .is("deleted_at", null)
        .not("color", "is", null),
    ]);

  // The one failure the board opens through: the table not being there yet,
  // when the code has been deployed ahead of board_frames.sql. There
  // are no frames to lose in that case, and the cards should not wait for
  // them. PostgREST and Postgres each have their own code for it.
  const noFramesTable = ["PGRST205", "42P01"].includes(
    framesResult.error?.code ?? ""
  );
  const framesError = noFramesTable ? null : framesResult.error;

  // The same for card colours ahead of item_color.sql.
  const noColorColumn = ["PGRST204", "42703"].includes(
    colorsResult.error?.code ?? ""
  );
  const colorsError = noColorColumn ? null : colorsResult.error;

  // A board that silently drops half the cards is worse than one that will
  // not open: the group would rearrange what was left and believe it.
  if (itemsResult.error || layersResult.error || framesError || colorsError) {
    const message =
      (
        itemsResult.error ??
        layersResult.error ??
        framesError ??
        colorsError
      )?.message ?? "";
    return (
      <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center gap-4 px-6">
        <h1 className="display text-lg">Couldn&apos;t open the board</h1>
        <p className="text-sm text-ink-secondary">
          Nothing is lost — this is a problem reading the project, not a
          deletion.
        </p>
        <pre className="overflow-x-auto rounded bg-paper p-3 text-xs">
          {message}
          {message.includes("canvas")
            ? "\n\nThis names the `canvas` column: supabase/canvas_board.sql still needs running."
            : ""}
        </pre>
        <Link href={`/projects/${id}`} className="text-sm underline">
          Back to the map
        </Link>
      </main>
    );
  }

  const colorOf = new Map(
    (colorsResult.data ?? []).map((row) => [row.id, row.color as string])
  );
  const items = (itemsResult.data ?? []).map((item) => ({
    ...item,
    color: colorOf.get(item.id) ?? null,
  }));
  const onBoard = items.filter((i) => i.canvas !== null);

  /**
   * The links between cards on the board.
   *
   * Both ends, because both ends are here: anything connected to a card is
   * brought onto the board when that card arrives - see place-connected.ts.
   * A link with a missing end survives only until someone takes a card off
   * again, and it would draw as nothing, so it is left out rather than sent
   * and skipped.
   *
   * Two queries rather than one `or`: the filter is a list of ids on each
   * side, and an `or` of two `in`s has to be built as a string, which is the
   * kind of query that breaks silently on an id containing the wrong
   * character.
   */
  const onBoardIds = [...new Set(onBoard.map((i) => i.id))];
  const here = new Set(onBoardIds);
  const [fromRows, toRows] = onBoardIds.length
    ? await Promise.all([
        supabase
          .from("item_links")
          .select("id, item_a, item_b, note")
          .in("item_a", onBoardIds),
        supabase
          .from("item_links")
          .select("id, item_a, item_b, note")
          .in("item_b", onBoardIds),
      ])
    : [{ data: [] }, { data: [] }];

  // Every link touching a card, for the card's own list of what it is linked
  // to; the lines drawn are the ones with both ends here.
  const cardLinks = [
    ...new Map(
      [...(fromRows.data ?? []), ...(toRows.data ?? [])].map((l) => [l.id, l])
    ).values(),
  ];
  const links = cardLinks.filter(
    (l) => here.has(l.item_a) && here.has(l.item_b)
  );

  // Who added each item, as the map names them. Not worth refusing the board
  // over: if this fails, the card leaves the line out.
  const { data: members } = (await supabase.rpc("get_project_members", {
    p_project_id: id,
  })) as {
    data:
      | { user_id: string; email: string; display_name: string | null }[]
      | null;
  };
  const memberNames = members
    ? Object.fromEntries(
        members.map((m) => [m.user_id, m.display_name || m.email])
      )
    : null;

  return (
    <Board
      projectId={project.id}
      projectName={project.name}
      items={items}
      links={links}
      cardLinks={cardLinks}
      layers={layersResult.data ?? []}
      frames={noFramesTable ? null : framesResult.data ?? []}
      frameActions={{
        create: createFrame,
        update: updateFrame,
        move: moveFrame,
        remove: deleteFrame,
      }}
      setItemCanvasAction={setItemCanvas}
      setItemCanvasManyAction={setItemCanvasMany}
      setItemColorAction={noColorColumn ? null : setItemColor}
      updateItemDetailsAction={updateItemDetails}
      memberNames={memberNames}
      createBoardItemAction={createBoardItem}
      createItemAction={createItem}
      createItemLinkAction={createItemLink}
      deleteItemLinkAction={deleteItemLink}
    />
  );
}
