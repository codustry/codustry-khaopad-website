<script lang="ts">
	import { AlertDialog as AlertDialogPrimitive } from 'bits-ui';
	import { setAlertDialogContext } from './context';

	let { open = $bindable(false), ...restProps }: AlertDialogPrimitive.RootProps = $props();

	// bits-ui's Action does not close the dialog (so an async action can
	// keep it open while pending). Our Action closes it after its click
	// handler unless the handler calls preventDefault().
	setAlertDialogContext({ close: () => (open = false) });
</script>

<AlertDialogPrimitive.Root bind:open {...restProps} />
