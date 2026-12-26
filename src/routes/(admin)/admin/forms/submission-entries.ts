import type { FormField } from "$lib/server/content/types";

export type SubmissionEntry = { key: string; label: string; value: string };

/**
 * A submission's values in the form's field order, each with the label
 * the owner wrote ("Your name") rather than the field key ("name").
 * Keys the form no longer defines (a field deleted after the submission
 * came in) follow, under their key.
 */
export function submissionEntries(
  fields: FormField[],
  data: Record<string, string>,
): SubmissionEntry[] {
  const known = new Set(fields.map((f) => f.name));
  const entries: SubmissionEntry[] = fields
    .filter((f) => f.name in data)
    .map((f) => ({
      key: f.name,
      label: f.label.trim() || f.name,
      value: data[f.name] ?? "",
    }));
  for (const [key, value] of Object.entries(data)) {
    if (!known.has(key)) entries.push({ key, label: key, value: value ?? "" });
  }
  return entries;
}
