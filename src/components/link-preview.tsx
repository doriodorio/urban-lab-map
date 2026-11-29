import { toVideoEmbed, linkHost } from "@/lib/embed";

/** An outside link as an item shows it: a player where one is safe to embed. */
export function LinkPreview({ url }: { url: string }) {
  const embed = toVideoEmbed(url);

  if (embed) {
    return (
      <div className="overflow-hidden rounded-xl bg-black/5">
        <iframe
          src={embed}
          title="Embedded video"
          allow="accelerometer; clipboard-write; encrypted-media; picture-in-picture"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
          className="aspect-video w-full border-0"
        />
      </div>
    );
  }

  const host = linkHost(url);
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      className="press flex flex-col gap-0.5 rounded-lg border border-rule bg-card px-2.5 py-2 hover:border-ink-muted"
    >
      {host && <span className="label">{host}</span>}
      <span className="break-all text-[13px] text-blue-600 underline">
        {url}
      </span>
    </a>
  );
}
