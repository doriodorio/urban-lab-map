import { TYPE_OPTIONS } from "./item-types";

/**
 * What counts as visible, for every view that hides things.
 *
 * This lived inside the map editor until the board needed it too. One copy
 * each would have been two definitions of the same sentence, and they would
 * have parted ways the first time one of them learned about a new field - a
 * layer switched off on the map still showing its cards on the board, or the
 * reverse, with nothing on either screen to say which was right.
 *
 * The three facets are not symmetrical, and that is deliberate rather than an
 * oversight:
 *
 *   Layers are a partition - every item has exactly one, or none - so the
 *   natural control is a switch per layer, and what is stored is which ones
 *   are OFF. Stored that way round because a layer made while the panel is
 *   open should arrive visible, and a set of the shown ones would have hidden
 *   it until someone noticed and pressed it.
 *
 *   Types are also a partition, but there are a dozen of them and a researcher
 *   asking about type usually wants one: "the interviews". So an empty set
 *   means all of them, and pressing one narrows to it.
 *
 *   Tags are not a partition at all - an item carries several or none - so
 *   exclusion has no single meaning ("hide #noise" when a card is both #noise
 *   and #night hides what?). An empty set means all, and any tag pressed
 *   narrows to the items carrying at least one of them.
 */

/** The layer key of an item that belongs to no layer. */
export const NO_LAYER = "unassigned";

/** Only the fields the rule reads, so every view's own Item type fits. */
export type FilterableItem = {
  layer_id: string | null;
  type: string;
  tags: string[] | null;
  title: string | null;
  body: string | null;
  attribution: string | null;
  date_start: string | null;
};

// Searches the text a researcher would actually recall: title, body, the
// attribution (interviewee, source, citation), and tags.
export function matchesQuery(
  item: Pick<FilterableItem, "title" | "body" | "attribution" | "tags" | "type">,
  query: string
) {
  if (!query) return true;
  const q = query.toLowerCase();
  return [
    item.title,
    item.body,
    item.attribution,
    ...(item.tags ?? []),
    TYPE_OPTIONS.find((t) => t.value === item.type)?.label,
  ].some((field) => field?.toLowerCase().includes(q));
}

export function isVisible(
  item: FilterableItem,
  hiddenLayerIds: Set<string>,
  activeTags: Set<string>,
  activeTypes: Set<string>,
  dateFrom: string | null,
  dateTo: string | null,
  query: string
) {
  if (hiddenLayerIds.has(item.layer_id ?? NO_LAYER)) return false;
  // None pressed means every type, as with the tags.
  if (activeTypes.size > 0 && !activeTypes.has(item.type)) return false;
  if (activeTags.size > 0 && !(item.tags ?? []).some((t) => activeTags.has(t))) {
    return false;
  }
  if (item.date_start) {
    if (dateFrom && item.date_start < dateFrom) return false;
    if (dateTo && item.date_start > dateTo) return false;
  }
  if (!matchesQuery(item, query)) return false;
  return true;
}
