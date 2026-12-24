"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { importBoard, undoImport, type ImportReport, type UndoReport } from "./actions";

type FramePreview = {
  name: string;
  kind: string;
  items: number;
  w: number;
  h: number;
  titles: string[];
};

const KIND_LABEL: Record<string, string> = {
  place: "Street",
  theme: "Theme",
  interview: "Interview",
  loose: "Loose on the canvas",
};

export function ImportBoardForm({
  projectId,
  slug,
  summary,
  skipped,
  links,
  linksOnBoard,
  linksLabelled,
  framesAlready,
  frames,
}: {
  projectId: string;
  slug: string;
  summary: {
    frames: number;
    items: number;
    withAttribution: number;
    coloured: number;
    byKind: Record<string, number>;
    byType: Record<string, number>;
    extent: { w: number; h: number };
  };
  skipped: number;
  links: number;
  linksOnBoard: number;
  linksLabelled: number;
  framesAlready: number;
  frames: FramePreview[];
}) {
  const [report, setReport] = useState<ImportReport | null>(null);
  const [undone, setUndone] = useState<UndoReport | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  function run() {
    start(async () => {
      setUndone(null);
      setReport(await importBoard(projectId, slug));
    });
  }

  function undo() {
    start(async () => {
      setReport(null);
      const result = await undoImport(projectId, slug);
      setUndone(result);
      // The board-frame count that blocks a second run is read on the server,
      // so without this the page still believes the frames are there and the
      // Import button stays hidden behind a message about frames that have
      // just gone.
      if (!result.error) router.refresh();
    });
  }

  if (report && !report.error) {
    return (
      <div className="flex flex-col gap-4">
        <div className="rounded-md border border-rule bg-card p-4">
          <p className="text-sm">
            {report.framesCreated} frames, {report.itemsCreated} cards and{" "}
            {report.linksCreated} link{report.linksCreated === 1 ? "" : "s"} are
            on the board.
          </p>
          {report.failures.length > 0 && (
            <div className="mt-3 flex flex-col gap-1">
              <p className="text-sm text-ink-secondary">
                {report.failures.length} did not go in:
              </p>
              <ul className="flex flex-col gap-1">
                {report.failures.map((failure) => (
                  <li key={failure} className="text-[13px] text-ink-secondary">
                    {failure}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <Link
          href={`/projects/${projectId}/board`}
          className="press self-start rounded-md bg-ink px-4 py-2 text-sm text-paper"
        >
          Open the board
        </Link>
      </div>
    );
  }

  const blocked = framesAlready > 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Count n={summary.items} of="cards" />
        <Count n={summary.frames} of="frames" />
        <Count n={summary.withAttribution} of="with a source" />
        <Count n={links} of={links === 1 ? "link" : "links"} />
      </div>

      <div className="flex flex-col gap-2 text-sm text-ink-secondary">
        <p>
          {Object.entries(summary.byType)
            .sort((a, b) => b[1] - a[1])
            .map(([type, n]) => `${n} ${type}`)
            .join(" · ")}
        </p>
        <p>
          {summary.coloured} keep the colour of the sticky they were ·{" "}
          {skipped} empty or junk items were left out · the arrangement spans{" "}
          {summary.extent.w.toLocaleString()} ×{" "}
          {summary.extent.h.toLocaleString()} board units
        </p>
        {linksOnBoard > 0 && (
          <p>
            {links} of {linksOnBoard} connector
            {linksOnBoard === 1 ? "" : "s"} can be made
            {linksOnBoard > links
              ? ` — the other ${
                  linksOnBoard - links
                } run to a picture, an empty sticky, or a frame this import leaves out`
              : ""}
            {linksLabelled > 0
              ? ` · ${linksLabelled} ${
                  linksLabelled === 1 ? "carries" : "carry"
                } a label of its own, which becomes the link's note`
              : ""}
            . A link here is an unordered pair, so any arrowheads are not kept.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        {frames.map((frame) => (
          <div
            key={frame.name + frame.w}
            className="rounded-md border border-rule bg-card px-3 py-2"
          >
            <div className="flex items-baseline gap-2">
              <span className="text-[11px] uppercase tracking-wide text-ink-muted">
                {KIND_LABEL[frame.kind] ?? frame.kind}
              </span>
              <span className="text-sm font-medium">
                {frame.name || "(unnamed)"}
              </span>
              <span className="ml-auto shrink-0 text-[13px] tabular-nums text-ink-muted">
                {frame.items === 0 ? "empty" : `${frame.items} cards`}
              </span>
            </div>
            {frame.titles.length > 0 && (
              <p className="mt-1 truncate text-[13px] text-ink-secondary">
                {frame.titles.join(" · ")}
              </p>
            )}
          </div>
        ))}
      </div>

      {blocked ? (
        <div className="flex flex-col gap-3 rounded-md border border-rule bg-card p-4">
          <p className="text-sm text-ink-secondary">
            This board already has {framesAlready} frame
            {framesAlready === 1 ? "" : "s"} on it. The import refuses to run
            twice, because nothing on a card records which Miro widget it came
            from and a repeat would be impossible to tell apart afterwards.
          </p>
          <p className="text-sm text-ink-secondary">
            Taking it back off removes only what this import wrote — the cards
            tagged <span className="font-mono text-[12px]">miro</span> and the
            frames named after the Miro frames. Anything the group made stays.
          </p>
          <button
            onClick={undo}
            disabled={pending}
            className="press self-start rounded-md border border-rule px-4 py-2 text-sm disabled:opacity-60"
          >
            {pending ? "Taking it off…" : "Take this import back off"}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <button
            onClick={run}
            disabled={pending}
            className="press self-start rounded-md bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60"
          >
            {pending
              ? `Importing ${summary.items} cards…`
              : `Import ${summary.items} cards into ${summary.frames} frames`}
          </button>
          <p className="text-[13px] text-ink-muted">
            Runs as you, so it can write exactly what you could write by hand.
          </p>
        </div>
      )}

      {report?.error && (
        <div className="rounded-md border border-rule bg-card p-4 text-sm text-ink-secondary">
          {report.error}
        </div>
      )}

      {undone && (
        <div className="rounded-md border border-rule bg-card p-4 text-sm text-ink-secondary">
          {undone.error ??
            `${undone.itemsRemoved} cards and ${undone.framesRemoved} frames came off the board.`}
        </div>
      )}
    </div>
  );
}

function Count({ n, of }: { n: number; of: string }) {
  return (
    <div className="rounded-md border border-rule bg-card px-3 py-2">
      <p className="display text-lg tabular-nums">{n}</p>
      <p className="text-[13px] text-ink-muted">{of}</p>
    </div>
  );
}
