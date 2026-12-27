/**
 * What to put before a block (an image) inserted after `before`: nothing
 * at the start of the text or of an empty line, a blank line otherwise,
 * so the block never glues onto the previous sentence
 * ("**bold**![alt](…)").
 */
export function blockPrefix(before: string): string {
  if (before === "" || before.endsWith("\n\n")) return "";
  if (before.endsWith("\n")) return "\n";
  return "\n\n";
}
