/**
 * Where a piece of media is actually fetched from.
 *
 * Stored media urls are absolute links into the storage bucket, written at
 * upload time and kept in `items.media`. That was fine while the bucket was
 * public and is wrong now it is not, so nothing renders a stored url
 * directly any more: it goes through `/media/<path>`, which checks who is
 * asking before handing out a short-lived signed link.
 *
 * Rewritten here at render time rather than migrated in the table, for two
 * reasons. The stored url is the only record of where a file really lives,
 * and an archive exported before this change still carries it - a reader
 * that can turn one into the other keeps those files findable. And a
 * migration would have to run against every row of every project at once,
 * where this takes effect the moment a page renders.
 *
 * Anything that is not one of our bucket's urls is returned untouched. An
 * item may legitimately point at a video on someone else's site, and that
 * is not ours to route or to gate.
 */
const PUBLIC_MARKER = "/storage/v1/object/public/project-media/";
const SIGNED_MARKER = "/storage/v1/object/sign/project-media/";

export function mediaSrc(url: string | null | undefined): string {
  if (!url) return "";

  // Already pointing at the gate - an upload made since this change.
  if (url.startsWith("/media/")) return url;

  for (const marker of [PUBLIC_MARKER, SIGNED_MARKER]) {
    const at = url.indexOf(marker);
    if (at === -1) continue;
    // The path keeps whatever encoding it was stored with: the route
    // decodes each segment itself, and re-encoding here would double it.
    const path = url.slice(at + marker.length).split("?")[0];
    return `/media/${path}`;
  }

  return url;
}

/**
 * The storage path inside the bucket, or null for anything we do not host.
 * Used when a file has to be addressed as a file - removing it, say - rather
 * than fetched.
 */
export function storagePath(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("/media/")) {
    return decodeURIComponent(url.slice("/media/".length));
  }
  for (const marker of [PUBLIC_MARKER, SIGNED_MARKER]) {
    const at = url.indexOf(marker);
    if (at === -1) continue;
    return decodeURIComponent(url.slice(at + marker.length).split("?")[0]);
  }
  return null;
}

/**
 * Where a newly stored file should say it lives: the gate, not the bucket.
 * Each segment is encoded on its own so the slashes that separate a
 * project's folder from its file survive, and anything else does not.
 */
export function mediaHref(path: string): string {
  return `/media/${path.split("/").map(encodeURIComponent).join("/")}`;
}
