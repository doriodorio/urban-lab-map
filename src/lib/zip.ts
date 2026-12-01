/**
 * A ZIP file written as it is sent, with nothing held in memory but the file
 * being written at that moment.
 *
 * Why by hand, in a project that has nine dependencies and means it:
 *
 * Everything in these archives is a photograph - JPEG, PNG, HEIC - and every
 * one of those is already compressed. Running deflate over them costs CPU on
 * every download and returns, measurably, nothing. So the only thing a zip
 * library would do here is the part this file does: lay out headers. The
 * format has been frozen since 1989 and the stored method is its simplest
 * corner.
 *
 * Stored entries also make streaming straightforward: compressed size equals
 * uncompressed size, so no header has to wait for a compressor to finish
 * before its lengths are known.
 *
 * Two compatibility choices, both deliberate:
 *
 *  - The CRC goes in the local header, not a trailing data descriptor. A
 *    descriptor is the usual streaming trick, but it needs bit 3 set and some
 *    readers - Windows Explorer among them, historically - handle those
 *    badly. Reading each file fully before writing its header costs us one
 *    file in memory, and the largest file in this archive is under 3 MB. That
 *    is a cheap price for a file that opens everywhere.
 *  - Bit 11 is set, which declares entry names UTF-8 (APPNOTE 4.4.4).
 *    Without it a project named in Hebrew unpacks to mojibake.
 *
 * Not implemented: compression, encryption, ZIP64. The first two are not
 * wanted. The third is a real limit, so it is checked rather than hoped for -
 * see assertFitsInZip.
 */

/** Set on every entry: names are UTF-8, not the 1989 default of CP437. */
const UTF8_NAMES = 0x0800;
/** 2.0 - the lowest version the stored method with UTF-8 names needs. */
const VERSION = 20;

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;

/** A ZIP without ZIP64 cannot address past these. */
const MAX_ENTRIES = 0xffff;
const MAX_OFFSET = 0xffffffff;

/** Fixed overhead of one entry: its local header plus its name twice over. */
const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_RECORD_SIZE = 22;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * MS-DOS date and time, which is what ZIP stores: two-second resolution and
 * years counted from 1980. Local time, because the format has no field to say
 * otherwise and a reader will show it as local regardless.
 */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    time:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      (Math.floor(date.getSeconds() / 2) & 0x1f),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

export type ZipEntry = {
  /** Path inside the archive. Forward slashes, no leading slash. */
  path: string;
  bytes: Uint8Array;
  modified?: Date;
};

/**
 * Refuse a download that would silently produce a broken file.
 *
 * Both limits are ZIP64's reason for existing. We are nowhere near either -
 * the largest project is 356 files and 311 MB - but "nowhere near" is a fact
 * about today's data, and a check that fails with a sentence is worth more
 * than an archive that unpacks to nothing in five years.
 */
export function assertFitsInZip(entryCount: number, totalBytes: number): void {
  if (entryCount > MAX_ENTRIES) {
    throw new Error(
      `This project has ${entryCount} files, past the ${MAX_ENTRIES} a plain ZIP can hold. It needs ZIP64, which this writer does not implement.`
    );
  }
  if (totalBytes > MAX_OFFSET) {
    throw new Error(
      `This project is ${(totalBytes / 1024 ** 3).toFixed(
        1
      )} GB, past the 4 GB a plain ZIP can address. It needs ZIP64, which this writer does not implement.`
    );
  }
}

type CentralRecord = {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  time: number;
  date: number;
};

function localHeader(
  name: Uint8Array,
  crc: number,
  size: number,
  time: number,
  date: number
): Uint8Array {
  const buffer = new Uint8Array(LOCAL_HEADER_SIZE + name.length);
  const view = new DataView(buffer.buffer);
  view.setUint32(0, LOCAL_SIGNATURE, true);
  view.setUint16(4, VERSION, true);
  view.setUint16(6, UTF8_NAMES, true);
  view.setUint16(8, 0, true); // stored
  view.setUint16(10, time, true);
  view.setUint16(12, date, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, size, true); // compressed
  view.setUint32(22, size, true); // uncompressed - the same, stored
  view.setUint16(26, name.length, true);
  view.setUint16(28, 0, true); // no extra field
  buffer.set(name, LOCAL_HEADER_SIZE);
  return buffer;
}

/**
 * The central directory and the record that ends the file.
 *
 * This is the one part of ZIP that cannot be streamed: it comes last and it
 * has to know where every entry started, which is why zipStream keeps a small
 * record per entry rather than nothing at all.
 */
function centralDirectory(
  records: CentralRecord[],
  directoryOffset: number
): Uint8Array {
  const size = records.reduce(
    (total, r) => total + CENTRAL_HEADER_SIZE + r.name.length,
    0
  );
  const buffer = new Uint8Array(size + END_RECORD_SIZE);
  const view = new DataView(buffer.buffer);

  let at = 0;
  for (const r of records) {
    view.setUint32(at, CENTRAL_SIGNATURE, true);
    view.setUint16(at + 4, VERSION, true); // made by
    view.setUint16(at + 6, VERSION, true); // needed to extract
    view.setUint16(at + 8, UTF8_NAMES, true);
    view.setUint16(at + 10, 0, true); // stored
    view.setUint16(at + 12, r.time, true);
    view.setUint16(at + 14, r.date, true);
    view.setUint32(at + 16, r.crc, true);
    view.setUint32(at + 20, r.size, true);
    view.setUint32(at + 24, r.size, true);
    view.setUint16(at + 28, r.name.length, true);
    view.setUint16(at + 30, 0, true); // extra
    view.setUint16(at + 32, 0, true); // comment
    view.setUint16(at + 34, 0, true); // disk number
    view.setUint16(at + 36, 0, true); // internal attributes
    view.setUint32(at + 38, 0, true); // external attributes
    view.setUint32(at + 42, r.offset, true);
    buffer.set(r.name, at + CENTRAL_HEADER_SIZE);
    at += CENTRAL_HEADER_SIZE + r.name.length;
  }

  view.setUint32(at, END_SIGNATURE, true);
  view.setUint16(at + 4, 0, true); // this disk
  view.setUint16(at + 6, 0, true); // disk holding the directory
  view.setUint16(at + 8, records.length, true);
  view.setUint16(at + 10, records.length, true);
  view.setUint32(at + 12, size, true);
  view.setUint32(at + 16, directoryOffset, true);
  view.setUint16(at + 20, 0, true); // no archive comment
  return buffer;
}

/**
 * Turn entries into the bytes of a ZIP file, one entry at a time.
 *
 * The entries arrive as an async iterable so the caller can fetch each file
 * only when it is about to be written.
 */
export async function* zipStream(
  entries: AsyncIterable<ZipEntry>
): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  const records: CentralRecord[] = [];
  let offset = 0;

  for await (const entry of entries) {
    const name = encoder.encode(entry.path);
    const { time, date } = dosDateTime(entry.modified ?? new Date());
    const crc = crc32(entry.bytes);
    const written = LOCAL_HEADER_SIZE + name.length + entry.bytes.length;

    // assertFitsInZip is the caller's guard and runs on sizes known up front.
    // This one catches the case where those sizes were wrong.
    if (offset + written > MAX_OFFSET) {
      throw new Error(
        "This archive passed 4 GB while being written; it needs ZIP64."
      );
    }

    yield localHeader(name, crc, entry.bytes.length, time, date);
    yield entry.bytes;

    records.push({ name, crc, size: entry.bytes.length, offset, time, date });
    offset += written;
  }

  yield centralDirectory(records, offset);
}
