import { DropdownMenu as DropdownMenuPrimitive } from "bits-ui";
import Content from "./dropdown-menu-content.svelte";
import Item from "./dropdown-menu-item.svelte";
import CheckboxItem from "./dropdown-menu-checkbox-item.svelte";
import RadioItem from "./dropdown-menu-radio-item.svelte";
import Label from "./dropdown-menu-label.svelte";
import GroupHeading from "./dropdown-menu-group-heading.svelte";
import Separator from "./dropdown-menu-separator.svelte";
import Shortcut from "./dropdown-menu-shortcut.svelte";
import SubTrigger from "./dropdown-menu-sub-trigger.svelte";
import SubContent from "./dropdown-menu-sub-content.svelte";

const Root = DropdownMenuPrimitive.Root;
const Trigger = DropdownMenuPrimitive.Trigger;
const Group = DropdownMenuPrimitive.Group;
const RadioGroup = DropdownMenuPrimitive.RadioGroup;
const Sub = DropdownMenuPrimitive.Sub;

export {
  Root,
  Trigger,
  Group,
  RadioGroup,
  Sub,
  Content,
  Item,
  CheckboxItem,
  RadioItem,
  Label,
  GroupHeading,
  Separator,
  Shortcut,
  SubTrigger,
  SubContent,
  //
  Root as DropdownMenu,
  Trigger as DropdownMenuTrigger,
  Group as DropdownMenuGroup,
  RadioGroup as DropdownMenuRadioGroup,
  Sub as DropdownMenuSub,
  Content as DropdownMenuContent,
  Item as DropdownMenuItem,
  CheckboxItem as DropdownMenuCheckboxItem,
  RadioItem as DropdownMenuRadioItem,
  Label as DropdownMenuLabel,
  GroupHeading as DropdownMenuGroupHeading,
  Separator as DropdownMenuSeparator,
  Shortcut as DropdownMenuShortcut,
  SubTrigger as DropdownMenuSubTrigger,
  SubContent as DropdownMenuSubContent,
};
