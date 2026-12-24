/**
 * Is this route parameter capable of being a project id?
 *
 * `/projects/[id]` matches anything that is not one of its sibling routes, so
 * a typo, a stale bookmark or a crawler following a half-built link arrives
 * here as an id. Postgres then rejects it as malformed uuid, the page turns
 * that into a thrown error, and the visitor gets a 500 whose message talks
 * about running a migration - advice for a problem they do not have, about a
 * database they cannot see.
 *
 * The pages are right to throw on a query error rather than swallow it: a
 * failed query is not a missing project, and swallowing one turned a pending
 * migration into "not found" once already. This is the one case that really
 * is a missing project. Checked before the query rather than caught after it,
 * because a string that cannot be a uuid cannot name a row, and asking the
 * database to confirm that is a round trip to be told what the shape already
 * says.
 *
 * Any uuid version, and case-insensitive: this is a guard against text that
 * could not possibly be an id, not an opinion about which ids are good.
 */
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isProjectId(id: string): boolean {
  return UUID.test(id);
}
