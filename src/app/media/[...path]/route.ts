import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * The gate in front of a project's files.
 *
 * Everything the app displays - a photograph, a recording, a document -
 * is asked for here rather than fetched from storage directly, because
 * storage urls carry no notion of who is asking. This hands back a redirect
 * to a signed link that stops working in a minute.
 *
 * WHO DECIDES
 *
 * The rule itself lives in the database, in can_read_project_media: a member
 * of the project, or anybody at all once that project is published. This
 * route asks it that question and enforces the answer. It does not restate
 * the rule - there is one copy and it is the function - but it does not
 * assume anyone else is applying it either.
 *
 * That distinction was learned the hard way. The first version of this file
 * asked storage to sign the path and treated a successful signature as
 * permission, on the reasoning that the storage policy was the single source
 * of truth and a second check here would be a second thing to keep in step.
 * It signed for everyone. Postgres combines permissive policies with OR, so
 * the restrictive policy that was added sat alongside whatever already
 * granted read on the bucket and changed nothing; a request carrying no
 * cookie at all came back with the full image of an unpublished project.
 *
 * Hence the explicit call. Asking the question costs a round trip and
 * removes the dependency on every other policy in the database being right.
 *
 * This is still not sufficient on its own, and the SQL file says so: the
 * anon key is public, so anyone can ask storage to sign a path without
 * coming through here. The storage policy has to be correct as well. This
 * route is the half that is enforced in code, where it can be read.
 *
 * A refusal leaves as a 404, not a 403: a 403 would confirm that the file
 * exists, which is most of what someone guessing wants to know.
 */

// A minute is longer than a page takes to load and shorter than a link is
// worth passing on. The browser follows the redirect immediately; what it
// caches is the redirect, not a key.
const TTL_SECONDS = 60;

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  const { path } = await ctx.params;

  // Each segment is decoded on its own, so a file whose name contains a
  // slash cannot climb out of its project's folder by arriving encoded.
  const key = path.map((segment) => decodeURIComponent(segment)).join("/");

  if (!key || key.includes("..")) {
    return new NextResponse(null, { status: 404 });
  }

  // Files are stored as <project id>/<uuid>.<ext>, so the first folder is
  // the project whose rules apply.
  const projectId = path[0];
  if (!projectId) {
    return new NextResponse(null, { status: 404 });
  }

  const supabase = await createClient();

  const { data: allowed, error: ruleError } = await supabase.rpc(
    "can_read_project_media",
    { project_id: projectId }
  );

  if (ruleError || allowed !== true) {
    return new NextResponse(null, { status: 404 });
  }

  const { data, error } = await supabase.storage
    .from("project-media")
    .createSignedUrl(key, TTL_SECONDS);

  if (error || !data?.signedUrl) {
    return new NextResponse(null, { status: 404 });
  }

  // 307, not 301 or 302: a signed url is good for a minute, and a cached
  // permanent redirect to an expired key is a broken image that survives a
  // reload. The browser is told plainly not to keep this.
  return NextResponse.redirect(data.signedUrl, {
    status: 307,
    headers: { "Cache-Control": "private, no-store" },
  });
}
