import { getContext, setContext } from "svelte";

const KEY = Symbol("alert-dialog");

export type AlertDialogContext = { close: () => void };

export function setAlertDialogContext(ctx: AlertDialogContext): void {
  setContext(KEY, ctx);
}

export function getAlertDialogContext(): AlertDialogContext | undefined {
  return getContext<AlertDialogContext | undefined>(KEY);
}
