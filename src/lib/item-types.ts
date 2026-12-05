/**
 * The kinds of thing a group can record, and what the long field is called
 * for each.
 *
 * Lives here rather than in the map editor because the editor is not the only
 * place items are made any more: the field page records them from the street
 * and must offer exactly the same vocabulary. Two lists would drift, and the
 * drift would show up as a type that exists on one screen and not the other.
 *
 * `bodyLabel` is the prompt inside an empty box, so it is phrased as an
 * invitation. `textLabel` names the same field in running text - a heading
 * above it, or a button offering to write one - where "Add a stat, number, or
 * short data note" would be absurd. They are separate because the two jobs
 * pull in opposite directions: the prompt wants to explain, the label wants
 * to be a noun.
 */
export const TYPE_OPTIONS: {
  value: string;
  label: string;
  bodyLabel: string;
  textLabel: string;
}[] = [
  { value: "text", label: "Text / Note", bodyLabel: "Notes, reflection…", textLabel: "Notes" },
  { value: "quote", label: "Quote", bodyLabel: "The quoted text", textLabel: "Quote" },
  { value: "interview", label: "Interview", bodyLabel: "Transcript (full or excerpt)", textLabel: "Transcript" },
  { value: "document", label: "Document / Citation", bodyLabel: "Description", textLabel: "Description" },
  { value: "data", label: "Data", bodyLabel: "A stat, number, or short data note", textLabel: "Data note" },
  { value: "image", label: "Image", bodyLabel: "Caption", textLabel: "Caption" },
  // The senses a street is recorded through besides looking. Kept as separate
  // types rather than tags because they behave differently: sound carries a
  // recording, smell and touch are described in words and can only be
  // photographed at second hand.
  { value: "sound", label: "Sound", bodyLabel: "What is heard here", textLabel: "Notes" },
  { value: "smell", label: "Smell", bodyLabel: "What it smells of, and when", textLabel: "Notes" },
  { value: "touch", label: "Touch / Material", bodyLabel: "Surface, texture, temperature", textLabel: "Notes" },
  { value: "link", label: "Web link", bodyLabel: "What's at this link, and why it matters", textLabel: "Notes" },
  { value: "video", label: "Video", bodyLabel: "Notes on the video", textLabel: "Notes" },
  { value: "composite", label: "Composite (mixed)", bodyLabel: "Notes", textLabel: "Notes" },
];

/** How a field button gets its material: hardware, hardware, or words. */
export type FieldCapture = "camera" | "record" | "write";

/**
 * The buttons on the field screen, in order.
 *
 * A photograph, and then the three senses that have no file to carry them -
 * which are the whole reason a reading has to be taken on the spot, since
 * nothing in a sound or a smell records where it was. A plain note closes the
 * set. The rest are a tap further on, in the full list on the details screen.
 *
 * This list is the whole definition: the screen renders it and dispatches on
 * `how`, so a button is added, renamed or reordered here and nowhere else.
 * It replaces FIELD_FIRST_TYPES, which said the same thing as a list of bare
 * type names and was imported by nothing - so this file claimed five senses
 * while the screen had three hard-coded buttons, and the only way to find out
 * was to read both.
 *
 * `label` is the button's own word, not the type's, and that is not a slip.
 * The type called "Image" has been reached by a button called "Photo" since
 * the first version of this screen, because one names a kind of row in a
 * select and the other names what a thumb is about to do. Holding both in one
 * place makes the difference a decision instead of an accident.
 *
 * `how` is the mechanism, and there are only three of them. Smell, touch and a
 * plain note share the last one and differ only in the type they start from -
 * which is the point, since a smell is only ever words.
 */
export const FIELD_BUTTONS: {
  type: string;
  label: string;
  hint: string;
  how: FieldCapture;
}[] = [
  { type: "image", label: "Photo", hint: "Camera", how: "camera" },
  { type: "sound", label: "Sound / People", hint: "Record", how: "record" },
  { type: "smell", label: "Smell", hint: "Describe", how: "write" },
  { type: "touch", label: "Touch", hint: "Describe", how: "write" },
  { type: "text", label: "Write", hint: "A note", how: "write" },
];
