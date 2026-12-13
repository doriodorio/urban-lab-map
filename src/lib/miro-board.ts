/**
 * Reading a Miro board extraction, and laying it out on this project's board.
 *
 * WHY THIS IS A FILE FORMAT AND NOT AN API CALL
 *
 * Miro's own API needs a token this app does not have and should not have:
 * the board belongs to the course's Miro account, not to the website. So a
 * board arrives here the way last term's spreadsheet arrives at
 * projects/import - as text somebody already pulled out, checked, and in this
 * case anonymised. The extraction is a reviewable artefact in /backups/, and
 * that is the point: the interviewees are real people, and the step where a
 * name becomes an initial is a step a person signs off, not one a parser does
 * silently at three in the morning.
 *
 * WHAT THE FORMAT IS
 *
 * One markdown file per Miro frame. YAML-ish front matter describes the
 * frame; each `## ` section is one item, its heading carrying the Miro id,
 * the Miro type and the Miro rectangle:
 *
 *     ---
 *     miroId: "3458764692569900603"
 *     title: "אמונה, הלכה וחסד כאובייקט מרחבי"
 *     kind: theme
 *     frame: { x: 83449, y: 27467, w: 21130, h: 10688 }
 *     ---
 *
 *     ## 3458764692569900604 · textArea · x=718 y=2019 w=19693 h=7429
 *     attribution: ת. יצרן קופות
 *
 *     body markdown, as many paragraphs as it takes
 *
 * Deliberately forgiving, for the same reason parse.ts is: the file is
 * written by hand against a board that does not care about parsers. An
 * unknown key is ignored rather than fatal, a section with no body is
 * skipped, and whatever could not be read is reported rather than dropped.
 *
 * WHY POSITIONS ARE SCALED AND NOT COPIED
 *
 * Miro's canvas runs from x=-197586 to x=181264 on this board. `board_frames`
 * bounds x and y to +/-100000, so copying the coordinates across does not
 * produce a wrong-looking board, it produces a failed insert. The frames are
 * therefore re-packed, and only each item's position *within its own frame*
 * is carried over, scaled.
 *
 * That distinction is the whole of the layout policy, and it is chosen
 * because on this board position is sometimes the data. Three stickies
 * reading אפשרי / אפשרי (פחות) / הזוי? are an axis, and the images between
 * them are sorted along it. Four stickies sharing an x and descending in y
 * are a list under a heading. Re-flowing those into reading order would
 * destroy an argument the group made and leave no trace that it had been
 * there. So relative position survives; absolute position does not.
 */

import {
  BOARD_LIMIT,
  DEFAULT_CARD_WIDTH,
  FRAME_MIN_HEIGHT,
  FRAME_MIN_WIDTH,
  GAP,
  cardHeight,
  findFreeSpot,
  type Box,
} from "./board-layout";

/**
 * How far apart two neighbouring cards should sit, in board units.
 *
 * WHY A PITCH AND NOT A SCALE
 *
 * The first version of this was a single ratio, 0.15, calibrated on the one
 * arrangement whose spacing is tightest: the vertical list in loose-spine,
 * whose stickies sit 2254 Miro units apart. It held that list together and
 * ruined everything else. A Miro board has no fixed unit - a group zooms out
 * and drags two stickies 24,000 units apart because on screen that looked
 * like a hand's width - so a ratio that suits one frame leaves another's
 * cards a dozen screens from each other. Imported at 0.15, this board came
 * out 30,381 units across with 260-wide cards adrift in the gaps: every card
 * present, every position faithful, and nothing readable.
 *
 * Nor can the scale come from the widths. A Miro text area is as wide as the
 * student dragged it, which on this board means a median of 85 units in one
 * frame and 50,900 in another, for text of much the same length.
 *
 * What the arrangement actually means is relative: this one is left of that
 * one, these two sit together, that one is set apart. All of that survives
 * any uniform scale. So each frame gets its own, taken from the distance
 * between neighbours - the real unit of a hand-made arrangement - and set so
 * that neighbours land one card apart here. A card is 260 wide; 340 leaves 80
 * between two side by side.
 */
const TARGET_PITCH = 340;

/**
 * How far a frame's cards may spread, whatever the pitch suggests.
 *
 * Two stickies a group dropped almost on top of each other would otherwise
 * set a pitch that throws the rest of the frame across the board.
 *
 * It grows with the square root of the card count, which is what a square
 * arrangement of n cards actually needs. A flat ceiling instead gave three
 * image labels the same 2,600 units as a dozen, and the frames that were
 * mostly air stacked up: the whole board came out 9,035 tall, too much for
 * the board's own Fit to show at once.
 */
function maxSpan(n: number) {
  return TARGET_PITCH * 1.6 * Math.sqrt(n);
}

/**
 * The scale for one frame's cards: Miro units to board units.
 *
 * The median distance from each item to its nearest neighbour, mapped onto
 * TARGET_PITCH. The median rather than the mean because one item parked in a
 * far corner - and there is one in nearly every frame - would otherwise drag
 * the whole frame's spacing with it.
 */
function frameScale(items: MiroItem[]): number {
  if (items.length < 2) return 1;

  const nearest: number[] = [];
  for (const a of items) {
    let best = Infinity;
    for (const b of items) {
      if (a === b) continue;
      best = Math.min(best, Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y));
    }
    if (Number.isFinite(best) && best > 0) nearest.push(best);
  }
  if (nearest.length === 0) return 1;

  nearest.sort((a, b) => a - b);
  const median = nearest[Math.floor((nearest.length - 1) / 2)];

  const spanX = Math.max(...items.map((i) => i.at.x)) - Math.min(...items.map((i) => i.at.x));
  const spanY = Math.max(...items.map((i) => i.at.y)) - Math.min(...items.map((i) => i.at.y));

  const cap = maxSpan(items.length);
  return Math.min(
    TARGET_PITCH / median,
    spanX > 0 ? cap / spanX : Infinity,
    spanY > 0 ? cap / spanY : Infinity
  );
}

/**
 * The longest a body can be and still be read as a label rather than a note.
 *
 * Eighty characters is about a line of Hebrew in a card 260 wide. Above that
 * the text wraps, and a wrapped heading is a paragraph wearing a heading's
 * clothes.
 */
const LABEL_LENGTH = 80;

/** Padding between a frame's edge and the cards inside it, in board units. */
const FRAME_PADDING = 56;

/**
 * Frames are packed in rows this many across.
 *
 * Five, because it is what comes out closest to square: 5,748 by 5,738
 * against four's 4,516 by 6,806. The board is panned in both directions and
 * at forty-eight cards it is larger than one screen either way - the board's
 * own zoom stops at 15%, where a card is 39 pixels wide and there is no point
 * going further out - so the shape to aim for is the screen's, not the
 * smallest area.
 */
const FRAMES_ACROSS = 5;

/** Room left between packed frames. */
const FRAME_GAP = 220;

/**
 * A frame holding no text at all still becomes a frame, at this size.
 *
 * Three of the place frames are walls of photographs and carry no writing.
 * They are imported as empty labelled containers so the photographs already
 * on the map have somewhere named to be pulled into - which is a container,
 * not a position, and so does not breach canvas_board.sql's rule against
 * inventing an arrangement nobody chose.
 */
const EMPTY_FRAME: { w: number; h: number } = { w: 900, h: 640 };

/** Miro's named sticky colours, as the hex items.color will accept. */
const COLORS: Record<string, string> = {
  red: "#f24726",
  pink: "#ea94bb",
  yellow: "#f5d128",
  light_yellow: "#fff9b1",
  light_blue: "#a6ccf5",
  light_green: "#d5f692",
  green: "#8fd14f",
  orange: "#ff9d48",
  violet: "#9510ac",
  gray: "#d5d5d5",
};

/**
 * Miro's item types, as this project's item types.
 *
 * `quote` is not reachable from the Miro type alone - a sticky is a sticky
 * whether it holds somebody's words or the group's own. The extraction says
 * so with an explicit `type:` line, and that always wins.
 */
const TYPES: Record<string, string> = {
  textArea: "text",
  sticky: "text",
  doc: "text",
  document: "document",
  // A Miro embed is a URL with a title, which is what `link` is for. It was
  // `document` first; `link`'s own prompt - "what's at this link, and why it
  // matters" - is the question the card should be asking.
  embed: "link",
  image: "image",
};

export type MiroFrameKind = "place" | "theme" | "interview" | "loose";

export type MiroItem = {
  miroId: string;
  /** The Miro widget type, as the extraction recorded it. */
  source: string;
  /** This project's item type. */
  type: string;
  title: string | null;
  body: string;
  attribution: string | null;
  /** Hex, from the sticky's Miro colour. Null for anything uncoloured. */
  color: string | null;
  /** The students' own word for what this item is doing: thesis, axis-label… */
  role: string | null;
  url: string | null;
  /** The item's rectangle on the Miro canvas, relative to its frame. */
  at: Box;
};

export type MiroFrame = {
  miroId: string;
  name: string;
  kind: MiroFrameKind;
  /** Null for the loose files, whose items sat in no frame at all. */
  at: Box | null;
  items: MiroItem[];
  /** Miro ids of images in this frame. Recorded, never imported. */
  images: string[];
};

/**
 * A connector, as the extraction's links.json records one.
 *
 * `note` is the connector's own label, which Miro lets you write along the
 * line. One edge on the קבוצה 2 board carries one; item_links has a note
 * column, so it survives the import.
 *
 * Direction is deliberately absent. 139 of that board's 209 connectors have
 * an arrowhead and the group used it to mean something, but item_links is an
 * unordered pair with a check constraint that sorts its two ends, so there is
 * nowhere to put it. Recording it as text in the note would make a label out
 * of something that is not one. The import counts the arrows it is dropping
 * and says so, which is the honest thing a schema can do here.
 */
export type MiroLink = { a: string; b: string; note?: string };

export type MiroBoard = {
  frames: MiroFrame[];
  links: MiroLink[];
  /** Everything the parser chose not to import, and why. */
  skipped: { miroId: string; reason: string }[];
};

const HEADING =
  /^##\s+(\S+)\s+·\s+(\w+)(?:\s+·\s+x=(-?\d+)\s+y=(-?\d+)(?:\s+w=(\d+)\s+h=(\d+))?)?\s*$/;

/** `key: value`, or `key: "value"`, on a line of its own. */
const FIELD = /^([a-zA-Z][a-zA-Z0-9_]*):\s*(.*)$/;

const RECT = /x:\s*(-?\d+)[,\s]+y:\s*(-?\d+)[,\s]+w:\s*(\d+)[,\s]+h:\s*(\d+)/;

function unquote(raw: string) {
  const text = raw.trim();
  const quoted = /^"(.*)"$/.exec(text) ?? /^'(.*)'$/.exec(text);
  return (quoted ? quoted[1] : text).replace(/\\"/g, '"').trim();
}

function idList(raw: string) {
  return Array.from(raw.matchAll(/"([^"]+)"/g)).map((m) => m[1]);
}

/**
 * The body with my own annotations taken out of it.
 *
 * Every HTML comment in the extraction was written by me, not by the group:
 * why an item was skipped, which item a label duplicates, where a title came
 * from. A comment alone in a section marks a junk item kept as a stub, so the
 * count still reconciles against Miro's 867 - that much the first version of
 * this got right. But a comment also sits beside real text: three image
 * labels in `haredi-street-2056.md` carry `<!-- duplicate of ... -->` above
 * the words the group wrote, and only a section that was *nothing but* a
 * comment was recognised. The rest went into the body, so three cards would
 * have reached the board reading "<! duplicate of 3458764692569900452" - my
 * annotation, in a student's voice, on a student's card. An annotation
 * misattributed is worse than one lost, so they come out everywhere.
 */
function stripAnnotations(raw: string) {
  return raw
    .replace(/<!--[\s\S]*?-->/g, "")
    // An unterminated comment, in case a hand-edit to the extraction loses
    // the closing marker: better an empty body, which the count flags, than
    // my text arriving as somebody else's.
    .replace(/<!--[\s\S]*$/, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function commentOnly(body: string) {
  return body.length === 0;
}

function parseFrontMatter(text: string) {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const field = FIELD.exec(line.trim());
    if (field) fields.set(field[1], field[2]);
  }
  return fields;
}

/**
 * One extraction file.
 *
 * Returns the frames it declares - normally one, from the front matter, but
 * `places-images-only.md` declares several, each as a `## <id> · frame`
 * section. That shape exists because three place frames hold no text, and a
 * file per empty frame would be five lines of front matter and nothing else.
 */
export function parseFrameFile(
  text: string,
  fileName = "unnamed"
): {
  frames: MiroFrame[];
  skipped: { miroId: string; reason: string }[];
} {
  const flat = text.replace(/\r\n?/g, "\n");
  const matter = /^---\n([\s\S]*?)\n---\n?/.exec(flat);
  const head = parseFrontMatter(matter ? matter[1] : "");
  const rest = matter ? flat.slice(matter[0].length) : flat;

  const kind = (head.get("kind") ?? "theme").trim() as MiroFrameKind;
  const frameRect = head.get("frame") ? RECT.exec(head.get("frame")!) : null;

  // Two files describe items that sat in no Miro frame at all - the loose
  // clusters on the open canvas, which include the three quotes attributed to
  // the manufacturer and the sticky the project is named after. They have no
  // miroId to inherit because there is no frame, so the file stands in as
  // one: without this they parse to nothing and eleven of the best items on
  // the board are silently dropped. The first version of this function did
  // exactly that, and the layout test is what noticed.
  const outer: MiroFrame | null =
    head.get("miroId") || /##\s/.test(rest)
      ? {
          miroId: head.get("miroId") ? unquote(head.get("miroId")!) : `file:${fileName}`,
          name: head.get("title") ? unquote(head.get("title")!) : "",
          kind,
          at: frameRect
            ? {
                x: Number(frameRect[1]),
                y: Number(frameRect[2]),
                w: Number(frameRect[3]),
                h: Number(frameRect[4]),
              }
            : null,
          items: [],
          images: head.get("images") ? idList(head.get("images")!) : [],
        }
      : null;

  const declared: MiroFrame[] = [];
  const skipped: { miroId: string; reason: string }[] = [];

  // Split on the `## ` headings, keeping each heading with its section.
  const sections = rest.split(/\n(?=##\s)/);

  for (const section of sections) {
    const newline = section.indexOf("\n");
    const headingLine = (newline === -1 ? section : section.slice(0, newline)).trim();
    const heading = HEADING.exec(headingLine);
    if (!heading) continue;

    const [, miroId, source, x, y, w, h] = heading;
    const lines = (newline === -1 ? "" : section.slice(newline + 1)).split("\n");

    // Leading `key: value` lines belong to the item; the rest is its body.
    const fields = new Map<string, string>();
    let at = 0;
    for (; at < lines.length; at += 1) {
      const line = lines[at].trim();
      if (line.length === 0) continue;
      const field = FIELD.exec(line);
      if (!field) break;
      fields.set(field[1], field[2]);
    }
    const body = stripAnnotations(lines.slice(at).join("\n"));

    // A `· frame` section declares a frame of its own, not an item.
    if (source === "frame") {
      const rect = fields.get("frame") ? RECT.exec(fields.get("frame")!) : null;
      declared.push({
        miroId,
        name: fields.get("title") ? unquote(fields.get("title")!) : "",
        kind: (fields.get("kind") ?? kind).trim() as MiroFrameKind,
        at: rect
          ? {
              x: Number(rect[1]),
              y: Number(rect[2]),
              w: Number(rect[3]),
              h: Number(rect[4]),
            }
          : null,
        items: [],
        images: fields.get("images") ? idList(fields.get("images")!) : [],
      });
      continue;
    }

    if (commentOnly(body)) {
      skipped.push({ miroId, reason: "no body — junk or a recorded stub" });
      continue;
    }

    // A title that was its own Miro text area is merged into the item it
    // titles, and the title's own section never appears. Nothing to skip:
    // the extraction simply does not give it a section of its own.
    const explicit = fields.get("type");
    const given = fields.get("title") ? unquote(fields.get("title")!) : null;

    // A sticky of a few words is a label, and a label belongs in the title.
    //
    // Miro has one text field, so "גדרות" - the typology of where a charity
    // box is fixed - arrives as a body with nothing above it, and a card
    // shows a bold "Untitled" over six characters of Hebrew. On forty of the
    // forty-eight cards, "Untitled" was the largest text on the board.
    //
    // Nothing is invented here and nothing is dropped: the group's own words
    // move from one field to the other, which is where a reader of the card
    // would have put them. Only a single line, and only a short one - a
    // paragraph is an argument, not a name for one, and promoting its first
    // sentence would be writing a heading nobody wrote.
    const label =
      !given && body.length <= LABEL_LENGTH && !body.includes("\n")
        ? body.replace(/^\*\*(.+)\*\*$/, "$1").trim()
        : null;

    const item: MiroItem = {
      miroId,
      source,
      type: (explicit ? explicit.trim() : TYPES[source]) ?? "text",
      title: given ?? label,
      body: label ? "" : body,
      attribution: fields.get("attribution")
        ? unquote(fields.get("attribution")!)
        : null,
      color: fields.get("color")
        ? (COLORS[fields.get("color")!.trim()] ?? null)
        : null,
      role: fields.get("role") ? fields.get("role")!.trim() : null,
      url: fields.get("url") ? unquote(fields.get("url")!) : null,
      at: {
        x: x === undefined ? 0 : Number(x),
        y: y === undefined ? 0 : Number(y),
        w: w === undefined ? 1000 : Number(w),
        h: h === undefined ? 1000 : Number(h),
      },
    };

    const target = declared.find((f) => f.miroId === fields.get("in")) ?? outer;
    if (target) target.items.push(item);
    else skipped.push({ miroId, reason: "no frame to belong to" });
  }

  const frames = outer ? [outer, ...declared] : declared;
  return { frames: frames.filter((f) => f.items.length > 0 || f.at), skipped };
}

export function parseBoard(
  files: { name: string; text: string }[],
  links: MiroLink[] = []
): MiroBoard {
  const frames: MiroFrame[] = [];
  const skipped: { miroId: string; reason: string }[] = [];

  for (const file of files) {
    const parsed = parseFrameFile(file.text, file.name);
    frames.push(...parsed.frames);
    skipped.push(...parsed.skipped);
  }

  // Only a link with both ends present can be made, and only an item the
  // parser kept has an end. An extraction's links.json lists every connector
  // on its board, including the ones running to a photograph, to an empty
  // sticky, or into a frame this import does not take, so the filtering
  // happens here rather than in the file: the file records the board, this
  // records what can be built from it.
  //
  // On the חסד board that was one connector of fifteen. On קבוצה 2 it is 178
  // of 209, and two of its frames are rhizomatic maps that are nothing but
  // their edges.
  const known = new Set(frames.flatMap((f) => f.items.map((i) => i.miroId)));
  const usable = links.filter((l) => known.has(l.a) && known.has(l.b) && l.a !== l.b);

  return { frames, links: usable, skipped };
}

export type PlacedItem = MiroItem & {
  canvas: { x: number; y: number; w: number };
  /**
   * The height the layout reserved, which `canvas` deliberately does not
   * carry: a card's real height is whatever the browser makes of its text,
   * and storing an estimate would freeze a guess into the row. Returned so
   * that a caller - the preview, or the overlap test - can reason about the
   * arrangement without re-deriving it.
   */
  h: number;
};
export type PlacedFrame = {
  miroId: string;
  name: string;
  kind: MiroFrameKind;
  rect: Box;
  items: PlacedItem[];
};

/**
 * Where everything goes on the board.
 *
 * Frames are packed in rows, grouped so that a frame's neighbours are frames
 * of its own kind: the streets together, the themes together, the interviews
 * together. Inside a frame each card keeps its position relative to the
 * others, at a scale taken from that frame's own spacing, and then goes
 * through findFreeSpot so that
 * two cards the scaling brought too close do not land on top of each other.
 *
 * Pure, and returns everything it decided, so the whole layout can be
 * checked without a database or a browser.
 */
export function layOutBoard(board: MiroBoard, origin = { x: 0, y: 0 }): PlacedFrame[] {
  const order: MiroFrameKind[] = ["place", "theme", "interview", "loose"];
  const sorted = [...board.frames].sort(
    (a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)
  );

  const out: PlacedFrame[] = [];
  let column = 0;
  let rowTop = origin.y;
  let rowHeight = 0;
  let rowLeft = origin.x;

  for (const frame of sorted) {
    // Place the cards first, in a space of their own starting at zero, so the
    // frame can be sized to whatever they turned out to need.
    const taken: Box[] = [];
    const placed: PlacedItem[] = [];

    // The cards' own top-left corner, not the Miro frame's.
    //
    // This used to be `Math.min(..., 0)`, which means zero whenever every
    // card sits at a positive offset - which is to say nearly always, since
    // Miro offsets are measured from the frame's centre and the extraction
    // records them as given. A card 12,000 units into its frame then kept
    // all 12,000 as board units, and a frame holding one card came out
    // 12,928 wide with the card alone in the far corner. Nothing about that
    // corner is the group's decision: it is where Miro's origin happened to
    // be. What they chose is where the cards sit relative to each other.
    const left = frame.items.length
      ? Math.min(...frame.items.map((i) => i.at.x))
      : 0;
    const top = frame.items.length
      ? Math.min(...frame.items.map((i) => i.at.y))
      : 0;
    const scale = frameScale(frame.items);

    for (const item of frame.items) {
      const w = DEFAULT_CARD_WIDTH;
      // Rounded here, not at the end. cardHeight multiplies the body length
      // by 0.36 and so returns a fraction; carried through, that fraction
      // reaches board_frames.h, which is an integer column, and the insert
      // fails on the type rather than on anything a reader would recognise.
      const h = Math.ceil(
        cardHeight({ body: item.body, attribution: item.attribution }, w)
      );
      const want = {
        x: Math.round((item.at.x - left) * scale),
        y: Math.round((item.at.y - top) * scale),
        w,
        h,
      };
      const free = findFreeSpot(taken, want);
      taken.push({ ...want, x: free.x, y: free.y });
      placed.push({ ...item, canvas: { x: free.x, y: free.y, w }, h });
    }

    // findFreeSpot looks in every direction, so a card it shoulders out of
    // the way can end up above or left of where the frame's own corner was
    // assumed to be - at a negative offset. Measuring the span from zero
    // then leaves that card hanging outside the frame drawn around it, which
    // is what the containment check caught: one quote in the loose-quotes
    // frame, 56 units above its own lid.
    const shiftX = Math.min(0, ...taken.map((b) => b.x));
    const shiftY = Math.min(0, ...taken.map((b) => b.y));

    const span = taken.length
      ? {
          w: Math.max(...taken.map((b) => b.x - shiftX + b.w)),
          h: Math.max(...taken.map((b) => b.y - shiftY + b.h)),
        }
      : EMPTY_FRAME;

    const rect: Box = {
      x: Math.round(rowLeft),
      y: Math.round(rowTop),
      w: Math.round(Math.max(FRAME_MIN_WIDTH, span.w + FRAME_PADDING * 2)),
      h: Math.round(Math.max(FRAME_MIN_HEIGHT, span.h + FRAME_PADDING * 2)),
    };

    out.push({
      miroId: frame.miroId,
      name: frame.name,
      kind: frame.kind,
      rect,
      items: placed.map((item) => ({
        ...item,
        canvas: {
          ...item.canvas,
          x: Math.round(rect.x + FRAME_PADDING + item.canvas.x - shiftX),
          y: Math.round(rect.y + FRAME_PADDING + item.canvas.y - shiftY),
        },
      })),
    });

    rowHeight = Math.max(rowHeight, rect.h);
    column += 1;
    if (column >= FRAMES_ACROSS) {
      column = 0;
      rowLeft = origin.x;
      rowTop += rowHeight + FRAME_GAP;
      rowHeight = 0;
    } else {
      rowLeft += rect.w + FRAME_GAP;
    }
  }

  return out;
}

/**
 * Does this layout fit on the board at all?
 *
 * board_frames bounds x and y to +/-100000 and move_board_frame bounds a
 * card the same way, so a layout that overruns is not an ugly board, it is a
 * failed insert partway through. Checked before anything is written.
 */
export function overruns(frames: PlacedFrame[]): string[] {
  const bad: string[] = [];
  const far = (n: number) => Math.abs(n) > BOARD_LIMIT;

  for (const frame of frames) {
    if (far(frame.rect.x) || far(frame.rect.y)) {
      bad.push(`frame "${frame.name || frame.miroId}" at ${frame.rect.x},${frame.rect.y}`);
    }
    if (frame.rect.w < FRAME_MIN_WIDTH || frame.rect.h < FRAME_MIN_HEIGHT) {
      bad.push(`frame "${frame.name || frame.miroId}" is smaller than the minimum`);
    }
    for (const item of frame.items) {
      if (far(item.canvas.x) || far(item.canvas.y)) {
        bad.push(`card ${item.miroId} at ${item.canvas.x},${item.canvas.y}`);
      }
    }
  }
  return bad;
}

/** What the preview counts, so the page and the action agree about it. */
export function summarise(frames: PlacedFrame[]) {
  const items = frames.flatMap((f) => f.items);
  const byKind = new Map<MiroFrameKind, number>();
  for (const frame of frames) {
    byKind.set(frame.kind, (byKind.get(frame.kind) ?? 0) + 1);
  }
  return {
    frames: frames.length,
    items: items.length,
    withAttribution: items.filter((i) => i.attribution).length,
    coloured: items.filter((i) => i.color).length,
    byKind: Object.fromEntries(byKind) as Record<MiroFrameKind, number>,
    byType: items.reduce<Record<string, number>>((acc, item) => {
      acc[item.type] = (acc[item.type] ?? 0) + 1;
      return acc;
    }, {}),
    extent: {
      w: Math.max(0, ...frames.map((f) => f.rect.x + f.rect.w)),
      h: Math.max(0, ...frames.map((f) => f.rect.y + f.rect.h)),
    },
    gap: GAP,
  };
}
