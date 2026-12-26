/**
 * The form editor's message for an invalid field list: which field (by
 * number and, when it has one, its field name) and what to fix, in the
 * admin's language.
 */
import * as m from "$lib/paraglide/messages";
import type { FieldListProblem } from "$lib/server/forms";

export function fieldListError(
  problem: FieldListProblem,
  fields: unknown,
): string {
  if (problem.index < 0) return m.admin_form_err_fields_shape();
  const item = Array.isArray(fields)
    ? (fields[problem.index] as { name?: unknown } | null)
    : null;
  const n = String(problem.index + 1);
  const name =
    typeof item?.name === "string" && item.name.trim() ? item.name.trim() : "";
  switch (problem.problem) {
    case "label":
      return name
        ? m.admin_form_err_field_label_named({ n, name })
        : m.admin_form_err_field_label({ n });
    case "name":
      return m.admin_form_err_field_name({ n });
    case "kind":
      return m.admin_form_err_field_kind({ n });
    default:
      return m.admin_form_err_fields_shape();
  }
}
