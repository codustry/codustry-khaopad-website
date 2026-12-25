import { Combobox as ComboboxPrimitive } from "bits-ui";
import Input from "./combobox-input.svelte";
import Content from "./combobox-content.svelte";
import Item from "./combobox-item.svelte";
import Combobox from "./combobox.svelte";

const Root = ComboboxPrimitive.Root;
const Trigger = ComboboxPrimitive.Trigger;
const Group = ComboboxPrimitive.Group;
const GroupHeading = ComboboxPrimitive.GroupHeading;

export {
  Root,
  Trigger,
  Group,
  GroupHeading,
  Input,
  Content,
  Item,
  //
  Combobox,
  Root as ComboboxRoot,
  Trigger as ComboboxTrigger,
  Input as ComboboxInput,
  Content as ComboboxContent,
  Item as ComboboxItem,
};
export type { ComboboxOption } from "./combobox.svelte";
export {
  filterOptions,
  normalizeForSearch,
  type FilterableOption,
} from "./filter";
