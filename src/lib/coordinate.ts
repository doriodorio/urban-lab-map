/**
 * Reading a coordinate that somebody typed or pasted.
 *
 * This exists because of a gap in how the archive could record a place. A
 * photograph with GPS places itself; a person standing in the street can
 * press Here and let the device measure. But a great deal of field material
 * arrives knowing exactly where it is and carrying no coordinate at all - a
 * photograph named after the junction it was taken at, a scan of a document
 * about a specific address, a picture from a camera with no GPS receiver at
 * all. Until there was a way to type a coordinate in, the only honest options
 * were to leave that material in the margin or to drag a pin by eye, and
 * neither records what the person actually knows.
 *
 * What is typed in is a claim, not a measurement, and the placement
 * vocabulary already has the word for that: 'surveyed'. The one thing this
 * must never do is let a typed coordinate be mistaken for an instrument
 * reading. See `./placement`.
 *
 * The parser is deliberately strict and deliberately explains itself. A
 * coordinate read wrongly is worse than one refused: a refusal is visible
 * immediately, while a silent transposition of latitude and longitude puts
 * the material in another country and still looks like a successful
 * placement. So anything ambiguous is rejected with a reason, and the caller
 * is expected to show the reading back before it is committed.
 */

export type CoordinateReading =
  | { ok: true; /** [lng, lat], GeoJSON order. */ point: [number, number] }
  | { ok: false; why: string };

/** Degree, minute and second marks, in the several forms keyboards produce. */
const DEGREE = /[°º˚]/g;
const MINUTE = /['′´’]/g;
const SECOND = /["″”]/g;

/**
 * One half of a coordinate: a number, or degrees/minutes/seconds, with an
 * optional hemisphere letter on either side.
 *
 * Returns the signed value and which axis the letter named, if it named one.
 */
function readPart(
  raw: string
): { value: number; axis: "lat" | "lng" | null } | null {
  let s = raw.trim();
  if (!s) return null;

  let axis: "lat" | "lng" | null = null;
  let sign: number | null = null;

  // A hemisphere letter may lead or trail, with or without a space between:
  // "N 31.77", "31.77 N", "31.77N", "31.76830° N". Pulling every letter out
  // at once rather than matching a shape means a stray word is caught here
  // instead of being quietly ignored.
  const letters = s.match(/[A-Za-z]/g) ?? [];
  if (letters.length > 1) return null;
  if (letters.length === 1) {
    const l = letters[0].toUpperCase();
    if (!"NSEW".includes(l)) return null;
    axis = l === "N" || l === "S" ? "lat" : "lng";
    sign = l === "S" || l === "W" ? -1 : 1;
    s = s.replace(/[A-Za-z]/, " ").trim();
  }

  if (s.startsWith("-") || s.startsWith("+")) {
    // A letter and a sign both claim the hemisphere, and "-31.77 S" means
    // either -31.77 or +31.77 depending on which you believe. Refuse rather
    // than pick.
    if (sign !== null) return null;
    sign = s.startsWith("-") ? -1 : 1;
    s = s.slice(1).trim();
  }

  s = s.replace(DEGREE, " ").replace(MINUTE, " ").replace(SECOND, " ");
  const numbers = s.split(/[\s]+/).filter((t) => t.length > 0);
  if (numbers.length === 0 || numbers.length > 3) return null;
  if (!numbers.every((n) => /^\d+(\.\d+)?$/.test(n))) return null;

  const [d, m = "0", sec = "0"] = numbers;
  const degrees = Number(d);
  const minutes = Number(m);
  const seconds = Number(sec);
  // Minutes and seconds are sixtieths. Sixty of either is the next unit up,
  // so a value at or past it means the text was not what it looked like.
  if (numbers.length > 1 && (minutes >= 60 || seconds >= 60)) return null;
  // Only the last part given may be fractional: 31.5°30' is not a coordinate.
  if (numbers.length > 1 && !Number.isInteger(degrees)) return null;
  if (numbers.length > 2 && !Number.isInteger(minutes)) return null;

  return {
    value: (sign ?? 1) * (degrees + minutes / 60 + seconds / 3600),
    axis,
  };
}

/**
 * A coordinate out of free text.
 *
 * Accepts what people actually paste: "31.771629, 35.182036" from a map's
 * copy button, "31.76830° N, 35.21370° E" from a geotagging site,
 * "31°46'17.9\"N 35°10'55.3\"E" from Google Maps' own panel.
 *
 * Latitude first unless hemisphere letters say otherwise, which is the
 * convention every one of those sources follows. Where the letters disagree
 * with the order, the letters win - they are explicit and the order is a
 * habit.
 */
export function parseCoordinate(raw: string): CoordinateReading {
  const text = (raw ?? "").trim();
  if (!text) return { ok: false, why: "Nothing to read." };

  // Split into two halves: on a comma, or on a hemisphere letter that ends
  // the first half, or on whitespace as a last resort.
  let halves: string[];
  if (text.includes(",")) {
    halves = text.split(",");
  } else {
    const split = text.match(/^(.*?[NSnsEWew])\s+(.*)$/);
    halves = split ? [split[1], split[2]] : text.split(/\s+/);
  }
  if (halves.length !== 2) {
    return {
      ok: false,
      why: "Expected two numbers — latitude, then longitude.",
    };
  }

  const first = readPart(halves[0]);
  const second = readPart(halves[1]);
  if (!first || !second) {
    return { ok: false, why: "That doesn't read as a pair of coordinates." };
  }
  if (first.axis && second.axis && first.axis === second.axis) {
    return {
      ok: false,
      why: `Both halves name ${first.axis === "lat" ? "a latitude" : "a longitude"}.`,
    };
  }

  // The letters decide the order when there are any; otherwise latitude
  // first, as every source that produces these writes it.
  const latFirst = first.axis ? first.axis === "lat" : second.axis !== "lat";
  const lat = latFirst ? first.value : second.value;
  const lng = latFirst ? second.value : first.value;

  if (lat < -90 || lat > 90) {
    return { ok: false, why: `${lat} is not a latitude — it must be -90 to 90.` };
  }
  if (lng < -180 || lng > 180) {
    return {
      ok: false,
      why: `${lng} is not a longitude — it must be -180 to 180.`,
    };
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { ok: false, why: "Those numbers don't work out." };
  }

  return { ok: true, point: [lng, lat] };
}

/**
 * A coordinate written back out, for showing a reading before it is kept.
 *
 * Five decimal places is about a metre, which is finer than any claim this
 * records and fine enough that a transposition is obvious on sight.
 */
export function formatCoordinate(point: [number, number]): string {
  return `${point[1].toFixed(5)}, ${point[0].toFixed(5)}`;
}
