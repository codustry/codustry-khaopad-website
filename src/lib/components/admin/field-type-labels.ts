/**
 * Thai/English labels for field-type keys shown in admin editors.
 *
 * The stored value stays the raw key (`text`, `richtext`, …); only the
 * visible label is translated. An unknown key is shown as-is.
 */
import * as m from "$lib/paraglide/messages";

const FIELD_TYPE: Record<string, () => string> = {
  text: m.admin_field_type_text,
  richtext: m.admin_field_type_richtext,
  number: m.admin_field_type_number,
  boolean: m.admin_field_type_boolean,
  date: m.admin_field_type_date,
  datetime: m.admin_field_type_datetime,
  email: m.admin_field_type_email,
  url: m.admin_field_type_url,
  slug: m.admin_field_type_slug,
  enum: m.admin_field_type_enum,
  json: m.admin_field_type_json,
  media: m.admin_field_type_media,
  relation: m.admin_field_type_relation,
  component: m.admin_field_type_component,
  textarea: m.admin_field_type_textarea,
  checkbox: m.admin_field_type_checkbox,
};

export function fieldTypeLabel(type: string): string {
  return FIELD_TYPE[type]?.() ?? type;
}

const COLLECTION_KIND: Record<string, () => string> = {
  collection: m.admin_content_kind_label_collection,
  single: m.admin_content_kind_label_single,
  component: m.admin_content_kind_label_component,
};

export function collectionKindLabel(kind: string): string {
  return COLLECTION_KIND[kind]?.() ?? kind;
}
