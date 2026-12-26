import * as m from "$lib/paraglide/messages";

const ROLE_LABELS: Record<string, () => string> = {
  super_admin: m.cms_role_super_admin,
  admin: m.cms_role_admin,
  editor: m.cms_role_editor,
  author: m.cms_role_author,
};

/** A role's name in the admin language ("บรรณาธิการ"), never the stored value. */
export function roleLabel(role: string): string {
  return ROLE_LABELS[role]?.() ?? role;
}
