import { bodySnippet } from "@/lib/item-text";

/**
 * The line of an item's text that answers "why did this come back".
 *
 * Marked rather than merely shown: in a list of eight results the useful
 * information is which word matched and where, and a reader should not have
 * to re-read the sentence hunting for their own query.
 *
 * Shared between the map editor's lists and the board's picker because they
 * are the same list with different furniture, and a note that reads as
 * "Untitled" in one of them is just as lost as in the other.
 */
export function Snippet({
  item,
  query,
  className = "",
}: {
  item: { title: string | null; body: string | null };
  query: string;
  className?: string;
}) {
  const piece = bodySnippet(item, query);
  if (!piece) return null;
  return (
    <span
      dir="auto"
      // Two lines: enough to carry a claim, not enough to turn the list into
      // the thing the list is for finding.
      className={`line-clamp-2 text-[11px] leading-snug text-ink-secondary ${className}`}
    >
      {piece.before}
      {piece.match && (
        <mark className="bg-amber-200/70 text-ink dark:bg-amber-300/30">
          {piece.match}
        </mark>
      )}
      {piece.after}
    </span>
  );
}
