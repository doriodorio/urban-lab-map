"use client";

import { useRef, useState } from "react";
import { gps as exifGps, parse as exifParse } from "exifr";
import { askConfirm } from "@/lib/ask-confirm";

type Reading = {
  /** [lng, lat] in GeoJSON order. */
  point: [number, number];
  /** YYYY-MM-DD the picture was taken, when the file says. */
  date: string | null;
};

/** What a picture's own metadata says about where it was taken. */
async function readLocation(source: Blob): Promise<Reading | null> {
  let point: [number, number];
  try {
    const found = await exifGps(source);
    if (
      !found ||
      !Number.isFinite(found.latitude) ||
      !Number.isFinite(found.longitude)
    ) {
      return null;
    }
    point = [found.longitude, found.latitude];
  } catch {
    return null;
  }
  let date: string | null = null;
  try {
    const meta = await exifParse(source, ["DateTimeOriginal"]);
    if (meta?.DateTimeOriginal instanceof Date) {
      date = meta.DateTimeOriginal.toISOString().slice(0, 10);
    }
  } catch {
    // The date is only there to catch the wrong file being chosen.
  }
  return { point, date };
}

/**
 * Putting a moved photograph back where its camera said it was.
 *
 * The saved copy is asked first. Most have lost their metadata - a photo that
 * was shrunk or converted on the way in is re-encoded - so the original file
 * can be chosen instead. It is read here in the browser and not uploaded.
 */
export function PhotoLocation({
  imageUrl,
  takenOn,
  onPlace,
}: {
  imageUrl: string | null;
  /** The item's date, which came from the photo it was made from. */
  takenOn: string | null;
  /** Resolves to what went wrong, or null once the point has moved. */
  onPlace: (point: [number, number]) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [needsFile, setNeedsFile] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  async function offer(reading: Reading, from: string) {
    const [lng, lat] = reading.point;
    // Nothing ties a chosen file to this item, so a date that disagrees is
    // said before anything moves.
    const doubt =
      takenOn && reading.date && reading.date !== takenOn
        ? `\n\nCheck that this is the right picture: it was taken on ${reading.date}, and this item is dated ${takenOn}.`
        : "";
    if (
      !(await askConfirm(
        `Move this point to the location in ${from}?\n${lat.toFixed(5)}, ${lng.toFixed(5)}${doubt}`,
        { ok: "Move it" }
      ))
    ) {
      return;
    }
    setProblem(await onPlace(reading.point));
  }

  async function fromSavedCopy() {
    setBusy(true);
    setProblem(null);
    let reading: Reading | null = null;
    try {
      if (imageUrl) {
        const response = await fetch(imageUrl);
        if (response.ok) reading = await readLocation(await response.blob());
      }
    } catch {
      // As good as a copy with no location: the original can still be chosen.
    }
    if (reading) await offer(reading, "the saved photo");
    else setNeedsFile(true);
    setBusy(false);
  }

  async function fromFile(file: File) {
    setBusy(true);
    setProblem(null);
    const reading = await readLocation(file);
    if (reading) await offer(reading, file.name);
    else setProblem(`${file.name} has no location in it.`);
    setBusy(false);
  }

  const button =
    "press rounded-lg border border-rule px-3 py-1.5 text-[13px] text-ink-secondary hover:text-ink disabled:opacity-50";

  return (
    <div className="flex flex-col items-start gap-1">
      {needsFile ? (
        <>
          <p className="text-xs text-ink-muted">
            The saved copy has no location in it. Choose the original file, from
            the camera or phone. It is only read, not uploaded.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => picker.current?.click()}
            className={button}
          >
            {busy ? "Reading…" : "Choose the original photo"}
          </button>
          <input
            ref={picker}
            type="file"
            accept="image/*,.heic,.heif"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Cleared so that choosing the same file again is noticed.
              e.target.value = "";
              if (file) void fromFile(file);
            }}
          />
        </>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => void fromSavedCopy()}
          className={button}
        >
          {busy ? "Reading…" : "Return to the photo’s location"}
        </button>
      )}
      {problem && (
        <p role="alert" className="text-xs text-red-600">
          {problem}
        </p>
      )}
    </div>
  );
}
