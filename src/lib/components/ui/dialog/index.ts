import { Dialog as DialogPrimitive } from "bits-ui";
import Content from "./dialog-content.svelte";
import Overlay from "./dialog-overlay.svelte";
import Header from "./dialog-header.svelte";
import Body from "./dialog-body.svelte";
import Footer from "./dialog-footer.svelte";
import Title from "./dialog-title.svelte";
import Description from "./dialog-description.svelte";

const Root = DialogPrimitive.Root;
const Trigger = DialogPrimitive.Trigger;
const Close = DialogPrimitive.Close;
const Portal = DialogPrimitive.Portal;

export {
  Root,
  Trigger,
  Close,
  Portal,
  Content,
  Overlay,
  Header,
  Body,
  Footer,
  Title,
  Description,
  //
  Root as Dialog,
  Trigger as DialogTrigger,
  Close as DialogClose,
  Portal as DialogPortal,
  Content as DialogContent,
  Overlay as DialogOverlay,
  Header as DialogHeader,
  Body as DialogBody,
  Footer as DialogFooter,
  Title as DialogTitle,
  Description as DialogDescription,
};
export {
  dialogContentVariants,
  type DialogSize,
} from "./dialog-content.svelte";
