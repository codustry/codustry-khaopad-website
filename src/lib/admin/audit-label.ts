/**
 * Words for an audit-log row ("discount.created", entity "discount")
 * in the admin's language. The raw verbs are for the log and the API;
 * the dashboard feed shows these instead.
 */
import * as m from "$lib/paraglide/messages";

const VERBS: Array<[RegExp, () => string]> = [
  [/^creat(e|ed)$/, m.audit_verb_create],
  [
    /^updat(e|ed)$|^edit(ed)?$|^secret_change$|^scopes_change$/,
    m.audit_verb_update,
  ],
  [/^delet(e|ed)$|_deleted$/, m.audit_verb_delete],
  [/^approv(e|ed)$|_approved$/, m.audit_verb_approve],
  [/^reject(ed)?$|_rejected$/, m.audit_verb_reject],
  [/^refund(ed)?$/, m.audit_verb_refund],
  [/^fulfill?(ed)?$/, m.audit_verb_fulfil],
  [/^deliver(ed)?$/, m.audit_verb_deliver],
  [/^cancel(l?ed)?$|_cancelled$/, m.audit_verb_cancel],
  [/^import(ed)?$/, m.audit_verb_import],
  [/^adjust(ed)?$/, m.audit_verb_adjust],
  [/^payment_recorded$/, m.audit_verb_payment],
  [/^disconnect(ed)?$/, m.audit_verb_disconnect],
  [/^connect(ed)?$|^activate$/, m.audit_verb_connect],
  [/^accept(ed)?$/, m.audit_verb_accept],
  [/^role_change$/, m.audit_verb_role],
  [/^codes_added$/, m.audit_verb_codes],
];

export function auditVerbLabel(action: string): string {
  const verb = action.split(".").pop() ?? "";
  if (/^unpublish(ed)?$/.test(verb)) return m.audit_verb_unpublish();
  if (/^publish(ed)?$/.test(verb)) return m.audit_verb_publish();
  for (const [re, label] of VERBS) if (re.test(verb)) return label();
  return m.audit_verb_other();
}

const ENTITIES: Record<string, () => string> = {
  article: m.audit_entity_article,
  page: m.audit_entity_page,
  discount: m.audit_entity_discount,
  order: m.audit_entity_order,
  product: m.audit_entity_product,
  collection: m.audit_entity_collection,
  media: m.audit_entity_media,
  user: m.audit_entity_user,
  comment: m.audit_entity_comment,
  review: m.audit_entity_review,
  settings: m.audit_entity_settings,
  setting: m.audit_entity_settings,
  form: m.audit_entity_form,
  tag: m.audit_entity_tag,
  category: m.audit_entity_category,
  inventory: m.audit_entity_inventory,
  redirect: m.audit_entity_redirect,
  connector: m.audit_entity_connector,
};

export function auditEntityLabel(
  entityType: string | null | undefined,
): string {
  const key = (entityType ?? "").split(".").pop() ?? "";
  return ENTITIES[key]?.() ?? m.audit_entity_other();
}
