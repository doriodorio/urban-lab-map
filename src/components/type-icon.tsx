import { ItemMark } from "@/components/margin-labels";

/**
 * One mark for each kind of item, on the same grid and in the same weight as
 * the rest of the app's icons.
 *
 * The three senses keep the marks the gallery already draws for them.
 */
const PATHS: Record<string, React.ReactNode> = {
  // A sticky note: the square with its corner peeled up.
  text: (
    <>
      <path d="M20 14V5.5A1.5 1.5 0 0 0 18.5 4h-13A1.5 1.5 0 0 0 4 5.5v13A1.5 1.5 0 0 0 5.5 20H14Z" />
      <path d="M20 14h-4.5a1.5 1.5 0 0 0-1.5 1.5V20" />
    </>
  ),
  // A page with a turned corner and ruled lines.
  document: (
    <>
      <path d="M14 3H7a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5V7.5Z" />
      <path d="M14 3v4.5h4.5" />
      <path d="M9 12.5h6M9 16.5h6" />
    </>
  ),
  // A picture: a frame, the sun and a hill.
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
      <circle cx="9" cy="9.5" r="1.6" />
      <path d="m4 17.5 5-4.5 3.5 3 3.5-4 4.5 5" />
    </>
  ),
  // The globe.
  link: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17" />
      <path d="M12 3.5c-5.3 5-5.3 12 0 17 5.3-5 5.3-12 0-17Z" />
    </>
  ),
  quote: (
    <>
      <path d="M10 7C7 8.2 5.2 10.5 5.2 13.5V17H10v-4.8H5.4" />
      <path d="M18.8 7c-3 1.2-4.8 3.5-4.8 6.5V17h4.8v-4.8h-4.6" />
    </>
  ),
  // A microphone.
  interview: (
    <>
      <rect x="9" y="3.5" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" />
    </>
  ),
  data: <path d="M4 20h16M7 20v-6M12 20V5M17 20v-10" />,
  // A film camera.
  video: (
    <>
      <rect x="3" y="6.5" width="12.5" height="11" rx="1.5" />
      <path d="m15.5 10.5 5.5-3v9l-5.5-3" />
    </>
  ),
  // Several things, one over another.
  composite: (
    <>
      <path d="M12 4 20.5 8.5 12 13 3.5 8.5Z" />
      <path d="m3.5 12.5 8.5 4.5 8.5-4.5M3.5 16.5 12 21l8.5-4.5" />
    </>
  ),
};

export function TypeIcon({
  type,
  color = "currentColor",
  size = 18,
}: {
  type: string;
  color?: string;
  size?: number;
}) {
  if (type === "sound" || type === "smell" || type === "touch") {
    return <ItemMark type={type} color={color} size={size} />;
  }
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke={color}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[type] ?? PATHS.document}
    </svg>
  );
}
