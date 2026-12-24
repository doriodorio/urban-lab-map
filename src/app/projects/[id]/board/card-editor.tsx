"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { LinkPreview } from "@/components/link-preview";
import { CATEGORIES, defaultCategory } from "@/lib/categories";
import { readHttpUrl, withScheme } from "@/lib/http-url";
import { mediaSrc } from "@/lib/media-url";

/** Only what was changed, so that saving cannot write back stale fields. */
export type DetailsChange = {
  title?: string;
  body?: string;
  attribution?: string;
  layerId?: string | null;
  category?: string | null;
  dateStart?: string | null;
  tags?: string[];
  addLinks?: string[];
  removeLinks?: string[];
};

export type CardDetails = {
  id: string;
  type: string;
  title: string | null;
  body: string | null;
  attribution: string | null;
  media: { url: string; type: string }[] | null;
  layer_id: string | null;
  category: string | null;
  date_start: string | null;
  tags: string[] | null;
};

export type Connection = { linkId: string; title: string; note: string | null };

const readTags = (text: string) =>
  text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

const field = "w-full rounded-lg border border-rule bg-card px-3 py-2";

/**
 * A card, opened: everything the item holds, to be read and rewritten.
 *
 * The same item the map's panel shows. The card itself clips its text, so this
 * is also the only place on the board where a long note can be read to the end.
 */
export function CardEditor({
  projectId,
  item,
  kind,
  layers,
  addedBy,
  onMap,
  connections,
  candidates,
  onSave,
  onConnect,
  onDisconnect,
  onClose,
}: {
  projectId: string;
  item: CardDetails;
  /** What sort of item it is, as the card's header says it. */
  kind: string;
  layers: { id: string; name: string }[];
  /** Null when the members could not be read. */
  addedBy: string | null;
  onMap: boolean;
  connections: Connection[];
  /** Items this one could be connected to. */
  candidates: { id: string; title: string; text: string }[];
  /** These three resolve to what went wrong, or null once done. */
  onSave: (change: DetailsChange) => Promise<string | null>;
  onConnect: (otherId: string, note: string | null) => Promise<string | null>;
  onDisconnect: (linkId: string) => Promise<string | null>;
  onClose: () => void;
}) {
  // What it was when opened: changes are measured against this, not against
  // whatever a refresh brings in while it is being written.
  const [start] = useState(() => ({
    title: item.title ?? "",
    // A textarea hands its text back with bare newlines. Compared against
    // stored CRLF, an untouched imported note would look edited.
    body: (item.body ?? "").replace(/\r\n/g, "\n"),
    attribution: item.attribution ?? "",
    layerId: item.layer_id ?? "",
    category: item.category ?? "",
    dateStart: item.date_start ?? "",
    tags: (item.tags ?? []).join(", "),
  }));
  const [fields, setFields] = useState(start);
  const [added, setAdded] = useState<string[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [linkDraft, setLinkDraft] = useState("");
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectProblem, setConnectProblem] = useState<string | null>(null);

  const media = item.media ?? [];
  // The address a link or video item was made from is the item itself. It is
  // changed from the map's panel, by whoever added it, and not removed here.
  const primary =
    item.type === "link" || item.type === "video"
      ? media.find((m) => m.type === "embed")?.url
      : undefined;
  const outside = media.filter((m) => m.type === "embed");

  const change: DetailsChange = {};
  if (fields.title !== start.title) change.title = fields.title;
  if (fields.body !== start.body) change.body = fields.body;
  if (fields.attribution !== start.attribution) {
    change.attribution = fields.attribution;
  }
  if (fields.layerId !== start.layerId) change.layerId = fields.layerId || null;
  if (fields.category !== start.category) {
    change.category = fields.category || null;
  }
  if (fields.dateStart !== start.dateStart) {
    change.dateStart = fields.dateStart || null;
  }
  if (readTags(fields.tags).join(",") !== readTags(start.tags).join(",")) {
    change.tags = readTags(fields.tags);
  }
  if (added.length) change.addLinks = added;
  if (removed.length) change.removeLinks = removed;

  // A link typed and not yet added is still something that would be lost.
  const dirty = Object.keys(change).length > 0 || linkDraft.trim() !== "";
  const unsent = dirty || target !== null;
  // A title may be left empty if it already was, but not emptied.
  const emptied = change.title !== undefined && !change.title.trim();

  useEffect(() => {
    if (!unsent) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsent]);

  const close = () => {
    if (saving) return;
    if (unsent) setLeaving(true);
    else onClose();
  };

  const set = (key: keyof typeof start) => (value: string) => {
    setLeaving(false);
    setFields((current) => ({ ...current, [key]: value }));
  };

  /** The typed address as it would be stored, or null if it is not one. */
  const takeLink = () => {
    const link = readHttpUrl(withScheme(linkDraft));
    if ("error" in link) {
      setLinkProblem(link.error);
      return null;
    }
    setLinkProblem(null);
    return link.url;
  };

  const addLink = () => {
    const url = takeLink();
    if (!url) return;
    if (removed.includes(url)) {
      setRemoved((current) => current.filter((u) => u !== url));
    } else if (!added.includes(url) && !outside.some((m) => m.url === url)) {
      setAdded((current) => [...current, url]);
    }
    setLinkDraft("");
  };

  const save = async () => {
    if (saving || emptied) return;
    const sending = { ...change };
    // Saving with an address still in the box means that one too.
    if (linkDraft.trim()) {
      const url = takeLink();
      if (!url) return;
      sending.addLinks = [...new Set([...added, url])];
    }
    if (!Object.keys(sending).length) {
      onClose();
      return;
    }
    setSaving(true);
    setFailure(null);
    let problem: string | null;
    try {
      problem = await onSave(sending);
    } catch {
      problem = "Couldn't reach the server. Your changes are still here.";
    }
    // On success the editor is closed from outside; on failure it stays, with
    // everything that was typed.
    if (problem) {
      setFailure(problem);
      setSaving(false);
    }
  };

  const connect = async () => {
    if (!target) return;
    setConnectBusy(true);
    setConnectProblem(null);
    const problem = await onConnect(target, note.trim() || null);
    setConnectBusy(false);
    if (problem) {
      setConnectProblem(problem);
      return;
    }
    setTarget(null);
    setNote("");
    setQuery("");
  };

  const disconnect = async (linkId: string) => {
    setConnectProblem(null);
    const problem = await onDisconnect(linkId);
    if (problem) setConnectProblem(problem);
  };

  const chosen = candidates.find((c) => c.id === target);
  const wanted = query.trim().toLowerCase();
  const found = wanted
    ? candidates.filter((c) => c.text.toLowerCase().includes(wanted))
    : [];

  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-ink/20 sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Card details"
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void save();
        }}
        className="flex h-[92%] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-rule bg-card sm:h-full sm:max-h-[48rem] sm:rounded-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-rule px-4 py-2.5">
          <p className="label truncate">{kind}</p>
          <button
            type="button"
            onClick={close}
            className="press shrink-0 rounded-lg border border-rule px-3 py-1.5 text-[13px] text-ink-secondary"
          >
            Close
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 *:shrink-0">
          {media.map((m, i) => {
            if (m.type === "embed") return null;
            if (m.type === "image") {
              return (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={i}
                  src={mediaSrc(m.url)}
                  alt={item.title ?? ""}
                  className="max-h-64 w-full rounded-lg object-contain"
                />
              );
            }
            if (m.type === "audio") {
              return <audio key={i} controls src={mediaSrc(m.url)} className="w-full" />;
            }
            if (m.type === "video") {
              return (
                <video
                  key={i}
                  controls
                  src={mediaSrc(m.url)}
                  className="max-h-72 w-full rounded-lg"
                />
              );
            }
            return <LinkPreview key={i} url={m.url} />;
          })}

          <input
            dir="auto"
            value={fields.title}
            onChange={(e) => set("title")(e.target.value)}
            aria-label="Title"
            placeholder="Title"
            className={`${field} display text-[17px]`}
          />
          <textarea
            autoFocus
            dir="auto"
            rows={10}
            value={fields.body}
            onChange={(e) => set("body")(e.target.value)}
            aria-label="Text"
            placeholder="What it says, and why it matters here…"
            // plaintext gives every paragraph its own direction, so a Hebrew
            // one under an English heading is not laid out left to right.
            style={{ unicodeBidi: "plaintext" }}
            className={`${field} min-h-32 resize-y text-[15px] leading-relaxed`}
          />
          <input
            dir="auto"
            value={fields.attribution}
            onChange={(e) => set("attribution")(e.target.value)}
            aria-label="Source or credit"
            placeholder="Source or credit — author, publication, interviewee…"
            className={`${field} text-[14px]`}
          />

          <section className="flex flex-col gap-2 border-t border-rule pt-3">
            <p className="label">External links</p>
            {outside
              .filter((m) => !removed.includes(m.url))
              .map((m) => (
                <div key={m.url} className="flex flex-col gap-1">
                  <LinkPreview url={m.url} />
                  {m.url !== primary && (
                    <button
                      type="button"
                      onClick={() =>
                        setRemoved((current) => [...current, m.url])
                      }
                      className="self-start text-[12px] text-ink-muted underline"
                    >
                      Remove link
                    </button>
                  )}
                </div>
              ))}
            {added.map((url) => (
              <div key={url} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px]">
                  {url}
                </span>
                <span className="shrink-0 text-[11px] text-ink-muted">
                  not saved yet
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setAdded((current) => current.filter((u) => u !== url))
                  }
                  className="shrink-0 text-[12px] text-ink-muted underline"
                >
                  Remove
                </button>
              </div>
            ))}
            <div className="flex gap-2">
              <input
                type="url"
                inputMode="url"
                value={linkDraft}
                onChange={(e) => {
                  setLeaving(false);
                  setLinkProblem(null);
                  setLinkDraft(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
                    e.preventDefault();
                    addLink();
                  }
                }}
                aria-label="Address of a link to add"
                placeholder="Paste a link…"
                className={`${field} text-[14px]`}
              />
              <button
                type="button"
                onClick={addLink}
                disabled={!linkDraft.trim()}
                className="press shrink-0 rounded-lg border border-rule px-3 text-[13px] disabled:opacity-50"
              >
                Add link
              </button>
            </div>
            {linkProblem && (
              <p role="alert" className="text-[12px] text-accession">
                {linkProblem}
              </p>
            )}
          </section>

          <section className="grid grid-cols-1 gap-2.5 border-t border-rule pt-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
              Layer
              <select
                value={fields.layerId}
                onChange={(e) => set("layerId")(e.target.value)}
                className={`${field} text-[14px] text-ink`}
              >
                <option value="">No layer</option>
                {layers.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
              Category
              <select
                value={fields.category}
                onChange={(e) => set("category")(e.target.value)}
                className={`${field} text-[14px] text-ink`}
              >
                <option value="">
                  Auto ·{" "}
                  {
                    CATEGORIES.find((c) => c.id === defaultCategory(item.type))
                      ?.label
                  }
                </option>
                {CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
              Date
              <input
                type="date"
                value={fields.dateStart}
                onChange={(e) => set("dateStart")(e.target.value)}
                className={`${field} text-[14px] text-ink`}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
              Tags
              <input
                dir="auto"
                value={fields.tags}
                onChange={(e) => set("tags")(e.target.value)}
                placeholder="comma, separated, tags"
                className={`${field} text-[14px] text-ink`}
              />
            </label>
          </section>

          <section className="flex flex-col gap-2 border-t border-rule pt-3">
            <div className="flex items-baseline justify-between gap-2">
              <p className="label">Linked items</p>
              <p className="text-[11px] text-ink-muted">
                Changes here save at once
              </p>
            </div>
            {connections.length === 0 && (
              <p className="text-[13px] text-ink-muted">
                Not linked to anything yet.
              </p>
            )}
            <ul className="flex flex-col gap-2">
              {connections.map((c) => (
                <li key={c.linkId} className="flex flex-col">
                  <div className="flex items-start justify-between gap-2">
                    <span dir="auto" className="min-w-0 flex-1 text-[14px]">
                      {c.title}
                    </span>
                    <button
                      type="button"
                      onClick={() => void disconnect(c.linkId)}
                      className="shrink-0 text-[12px] text-ink-muted underline"
                    >
                      Unlink
                    </button>
                  </div>
                  {c.note && (
                    <span dir="auto" className="text-[12px] text-ink-secondary">
                      {c.note}
                    </span>
                  )}
                </li>
              ))}
            </ul>

            {chosen ? (
              <div className="flex flex-col gap-2 rounded-lg border border-rule p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <span dir="auto" className="text-[14px] font-medium">
                    {chosen.title}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTarget(null);
                      setNote("");
                      setLeaving(false);
                    }}
                    className="shrink-0 text-[12px] text-ink-muted underline"
                  >
                    Change
                  </button>
                </div>
                <input
                  dir="auto"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  aria-label="How they are related"
                  placeholder="How are they related? (optional)"
                  className={`${field} text-[14px]`}
                />
                <button
                  type="button"
                  onClick={() => void connect()}
                  disabled={connectBusy}
                  className="press self-start rounded-md bg-ink px-4 py-1.5 text-[13px] font-medium text-paper disabled:opacity-50"
                >
                  {connectBusy ? "Linking…" : "Link them"}
                </button>
              </div>
            ) : (
              <>
                <input
                  type="search"
                  dir="auto"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Find an item to link to"
                  placeholder="Link to… search by title, text, tag"
                  className={`${field} text-[14px]`}
                />
                {found.slice(0, 8).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    dir="auto"
                    onClick={() => setTarget(c.id)}
                    className="truncate text-start text-[13px] text-blue-600 underline"
                  >
                    {c.title}
                  </button>
                ))}
                {wanted && found.length === 0 && (
                  <p className="text-[13px] text-ink-muted">Nothing matches.</p>
                )}
                {found.length > 8 && (
                  <p className="text-[12px] text-ink-muted">
                    {found.length - 8} more — keep typing to narrow.
                  </p>
                )}
              </>
            )}
            {connectProblem && (
              <p role="alert" className="text-[12px] text-accession">
                {connectProblem}
              </p>
            )}
          </section>

          <p className="border-t border-rule pt-3 text-[12px] text-ink-muted">
            {addedBy && <>{addedBy} · </>}
            {onMap ? "On the map" : "No location"} ·{" "}
            {/* Leaving the page would drop what has not been saved. */}
            {unsent ? (
              "save before opening it on the map"
            ) : (
              <Link
                href={`/projects/${projectId}?item=${item.id}`}
                className="underline"
              >
                Open on the map
              </Link>
            )}
          </p>
        </div>

        <div className="flex flex-col gap-2 border-t border-rule p-3">
          {(failure || emptied) && (
            <p role="alert" className="text-[13px] text-accession">
              {failure ?? "A card needs a title."}
            </p>
          )}
          {leaving ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="mr-auto text-[13px]">Your changes are not saved.</p>
              <button
                type="button"
                onClick={onClose}
                className="press rounded-xl border border-rule px-4 py-2.5 text-[14px]"
              >
                Discard them
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => setLeaving(false)}
                className="press rounded-xl bg-ink px-4 py-2.5 text-[14px] font-medium text-paper"
              >
                Keep editing
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={saving || !dirty || emptied}
              onClick={() => void save()}
              className="press rounded-xl bg-ink px-4 py-2.5 text-[15px] font-medium text-paper disabled:opacity-60"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
