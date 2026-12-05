/**
 * Showing a list what an item actually says.
 *
 * Every list in this app was built for photographs: a thumbnail, a title, a
 * type and a date. For a photograph that is right - the picture is the
 * content and the title is a label for it. For a written claim it is exactly
 * backwards. The body is the content, and the title is whatever someone typed
 * in a hurry on a street corner, or "Untitled".
 *
 * Which did not matter while nothing long could be written. It does now. The
 * search already reads the body; it simply had no way to show it, so a query
 * that matched a sentence in the middle of a paragraph returned a row bearing
 * a title that does not contain the word at all - and no way to tell which of
 * eight identical rows was the one meant.
 */

/** The item fields these helpers need. Deliberately narrow, so callers in
 *  the editor and the board can both pass their own row type. */
export type TextualItem = {
  title: string | null;
  body: string | null;
};

/** Lines a reader would see, with the blank ones between paragraphs dropped. */
function lines(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * What to call an item in a list.
 *
 * An untitled note is not nameless - it is a note whose name is its first
 * sentence, which is how every notes app has always done it and how a sticky
 * works. "Untitled" is reserved for an item that genuinely has no words.
 */
export function displayTitle(item: TextualItem): string {
  const title = item.title?.trim();
  if (title) return title;
  const first = item.body ? lines(item.body)[0] : undefined;
  if (first) return first;
  return "Untitled";
}

/**
 * A piece of the body to put under the title, split around the query so the
 * caller can mark the match.
 *
 * Centred on the match rather than the start: the reason to show a snippet at
 * all is to answer "why did this come back", and the first line of a long
 * note usually does not. With no query it falls back to the opening, which is
 * the ordinary preview.
 *
 * Returns null when there is nothing worth showing - no body, or a body whose
 * only line is already being used as the title.
 */
export function bodySnippet(
  item: TextualItem,
  query: string,
  { radius = 90 }: { radius?: number } = {}
): { before: string; match: string; after: string } | null {
  if (!item.body) return null;

  const all = lines(item.body);
  if (all.length === 0) return null;

  // The title is standing in for the first line; repeating it underneath is
  // noise rather than information.
  const borrowed = !item.title?.trim();
  const available = borrowed ? all.slice(1) : all;
  if (available.length === 0) return null;

  const text = available.join(" ");
  const needle = query.trim().toLowerCase();

  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at === -1) {
    return { before: clip(text, radius * 2), match: "", after: "" };
  }

  // Back up to a word boundary so the snippet does not begin mid-word.
  const from = Math.max(0, at - radius);
  const lead = text.slice(from, at);
  const trimmedLead = from === 0 ? lead : lead.replace(/^\S*\s/, "");

  return {
    before: (from === 0 ? "" : "…") + trimmedLead,
    match: text.slice(at, at + needle.length),
    after: clip(text.slice(at + needle.length), radius),
  };
}

function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return (space > limit * 0.6 ? cut.slice(0, space) : cut) + "…";
}
