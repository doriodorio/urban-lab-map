/**
 * A link a student typed, or the reason it cannot be stored.
 *
 * Only http and https. A URL goes into an `href` that is rendered to whoever
 * opens the published map, and a `javascript:` or `data:` one in that slot is
 * code that runs in a reader's browser under this site's origin - the group
 * that typed it would be running script on every visitor to their own map.
 * Nothing about a field labelled "link" suggests that, so the protocol is
 * checked rather than trusted.
 *
 * One function for every path that accepts a URL. The edit path checked this
 * and the create path did not, which is the only way a rule like this ever
 * fails: not by being wrong, but by being in one place of two.
 */
export function readHttpUrl(raw: string): { url: string } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: "A link is required." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: "That isn't a valid link." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { error: "Links must start with http:// or https://" };
  }

  return { url: trimmed };
}

/** Gives an address pasted without its scheme, "www.…", the one it means. */
export function withScheme(raw: string) {
  const trimmed = raw.trim();
  return /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(trimmed)
    ? `https://${trimmed}`
    : trimmed;
}
