"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  importArchive,
  previewArchive,
  undoArchiveImport,
  type ArchivePreview,
  type ArchiveReport,
  type UndoArchiveReport,
} from "./actions";

export function ImportArchiveForm({ projectId }: { projectId: string }) {
  // The file's text, held here between choosing it and importing it. Read
  // once: re-reading a File the user may have replaced on disk between the
  // preview and the button would import something they never looked at.
  const [text, setText] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArchivePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ArchiveReport | null>(null);
  const [undone, setUndone] = useState<UndoArchiveReport | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();

  const choose = (file: File | undefined) => {
    if (!file) return;
    setReport(null);
    setUndone(null);
    start(async () => {
      const contents = await file.text();
      const result = await previewArchive(contents);
      if ("error" in result) {
        setError(result.error);
        setPreview(null);
        setText(null);
        setFileName(null);
        return;
      }
      setError(null);
      setPreview(result);
      setText(contents);
      setFileName(file.name);
    });
  };

  const run = () => {
    if (!text) return;
    start(async () => {
      setUndone(null);
      setReport(await importArchive(projectId, text));
      router.refresh();
    });
  };

  const undo = () => {
    start(async () => {
      setReport(null);
      const result = await undoArchiveImport(projectId, text ?? "");
      setUndone(result);
      if (!result.error) router.refresh();
    });
  };

  if (report && !report.error) {
    return (
      <div className="flex flex-col gap-4">
        <div className="rounded-md border border-rule bg-card p-4">
          <p className="text-sm">
            {report.itemsCreated} items
            {report.layersCreated > 0 && `, ${report.layersCreated} layers`}
            {report.linksCreated > 0 && `, ${report.linksCreated} links`}
            {report.threadsCreated > 0 &&
              `, ${report.threadsCreated} thread${
                report.threadsCreated === 1 ? "" : "s"
              }`}{" "}
            are in this project.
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
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/projects/${projectId}`}
            className="press rounded-md bg-ink px-4 py-2 text-sm text-paper"
          >
            Open the project
          </Link>
          <button
            onClick={undo}
            disabled={pending}
            className="press rounded-md border border-rule px-4 py-2 text-sm disabled:opacity-60"
          >
            {pending ? "Taking it off…" : "Take this import back off"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <input
          ref={input}
          type="file"
          accept=".geojson,.json,application/geo+json,application/json"
          onChange={(e) => choose(e.target.files?.[0])}
          className="hidden"
        />
        <button
          onClick={() => input.current?.click()}
          disabled={pending}
          className="press self-start rounded-md border border-rule px-4 py-2 text-sm disabled:opacity-60"
        >
          {fileName ? "Choose a different file" : "Choose an archive…"}
        </button>
        {fileName && (
          <p className="text-[13px] text-ink-muted">
            <span className="font-mono text-[12px]">{fileName}</span>
            {preview?.sourceName && ` · exported from “${preview.sourceName}”`}
          </p>
        )}
      </div>

      {error && (
        <div className="rounded-md border border-rule bg-card p-4 text-sm text-ink-secondary">
          {error}
        </div>
      )}

      {preview && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Count n={preview.items} of="items" />
            <Count n={preview.placed} of="on the map" />
            <Count n={preview.layers} of={preview.layers === 1 ? "layer" : "layers"} />
            <Count
              n={preview.threads}
              of={preview.threads === 1 ? "thread" : "threads"}
            />
          </div>

          <div className="flex flex-col gap-2 text-sm text-ink-secondary">
            <p>
              {Object.entries(preview.byType)
                .sort((a, b) => b[1] - a[1])
                .map(([type, n]) => `${n} ${type}`)
                .join(" · ")}
              {preview.items > preview.placed &&
                ` · ${
                  preview.items - preview.placed
                } carry no location and arrive beside the map`}
            </p>

            {preview.links > 0 && (
              <p>
                {preview.links} link{preview.links === 1 ? "" : "s"} between
                items, kept where both ends come in.
              </p>
            )}

            {/* The distinction the reader exists to preserve: a file written
                before the export carried threads says nothing about them, and
                "there were none" would be a claim this import cannot make. */}
            {preview.threadsAbsent ? (
              <p>
                This archive has no threads section at all — it was exported
                before threads were included. Any guided threads that project
                had are not in this file. Export it again to carry them.
              </p>
            ) : (
              preview.threads > 0 && (
                <p>
                  {preview.threads} thread
                  {preview.threads === 1 ? "" : "s"} with {preview.threadSteps}{" "}
                  steps, with their narration. A step whose item is not in the
                  file is dropped and reported.
                </p>
              )
            )}

            {preview.rejected.length > 0 && (
              <p>
                {preview.rejected.length} feature
                {preview.rejected.length === 1 ? "" : "s"} could not be read:{" "}
                {preview.rejected.slice(0, 3).join("; ")}
                {preview.rejected.length > 3 && " …"}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <button
              onClick={run}
              disabled={pending}
              className="press self-start rounded-md bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60"
            >
              {pending
                ? `Importing ${preview.items} items…`
                : `Import ${preview.items} items`}
            </button>
            <p className="text-[13px] text-ink-muted">
              Runs as you, so it can write exactly what you could write by
              hand. Everything it adds is tagged{" "}
              <span className="font-mono text-[12px]">archive</span>
              {preview.sourceName && (
                <>
                  {" "}
                  and{" "}
                  <span className="font-mono text-[12px]">
                    from:{preview.sourceName}
                  </span>
                </>
              )}
              , so it can be taken back off.
            </p>
          </div>
        </>
      )}

      {report?.error && (
        <div className="flex flex-col gap-3 rounded-md border border-rule bg-card p-4">
          <p className="text-sm text-ink-secondary">{report.error}</p>
          <button
            onClick={undo}
            disabled={pending}
            className="press self-start rounded-md border border-rule px-4 py-2 text-sm disabled:opacity-60"
          >
            {pending ? "Taking it off…" : "Take that import back off"}
          </button>
        </div>
      )}

      {undone && (
        <div className="rounded-md border border-rule bg-card p-4 text-sm text-ink-secondary">
          {undone.error ??
            [
              `${undone.itemsRemoved} items came off`,
              undone.threadsRemoved > 0 &&
                `${undone.threadsRemoved} thread${
                  undone.threadsRemoved === 1 ? "" : "s"
                } left empty by it`,
              undone.layersRemoved > 0 &&
                `${undone.layersRemoved} layer${
                  undone.layersRemoved === 1 ? "" : "s"
                } left empty by it`,
            ]
              .filter(Boolean)
              .join(", ") + "."}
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
