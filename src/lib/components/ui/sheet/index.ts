import { Dialog as SheetPrimitive } from "bits-ui";
import Content from "./sheet-content.svelte";
import Header from "./sheet-header.svelte";
import Body from "./sheet-body.svelte";
import Footer from "./sheet-footer.svelte";
import Title from "./sheet-title.svelte";
import Description from "./sheet-description.svelte";

const Root = SheetPrimitive.Root;
const Trigger = SheetPrimitive.Trigger;
const Close = SheetPrimitive.Close;
const Portal = SheetPrimitive.Portal;

export {
  Root,
  Trigger,
  Close,
  Portal,
  Content,
  Header,
  Body,
  Footer,
  Title,
  Description,
  //
  Root as Sheet,
  Trigger as SheetTrigger,
  Close as SheetClose,
  Portal as SheetPortal,
  Content as SheetContent,
  Header as SheetHeader,
  Body as SheetBody,
  Footer as SheetFooter,
  Title as SheetTitle,
  Description as SheetDescription,
};
export { sheetVariants, type SheetSide } from "./sheet-content.svelte";
