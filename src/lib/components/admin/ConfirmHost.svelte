<script lang="ts">
	/**
	 * Renders the dialog for `confirmAction()`. Mounted once by the admin
	 * layout; while it is mounted, `confirmAction()` uses it instead of
	 * `window.confirm`.
	 */
	import { onMount } from 'svelte';
	import ConfirmDialog from './ConfirmDialog.svelte';
	import { confirmState } from './confirm.svelte';

	onMount(() => {
		confirmState.hosts += 1;
		return () => {
			confirmState.hosts -= 1;
			confirmState.settle(false);
		};
	});

	const pending = $derived(confirmState.current);
</script>

{#if pending}
	<ConfirmDialog
		open={true}
		title={pending.title}
		body={pending.body}
		confirmLabel={pending.confirmLabel}
		cancelLabel={pending.cancelLabel}
		tone={pending.tone}
		onConfirm={() => confirmState.settle(true)}
		onCancel={() => confirmState.settle(false)}
	/>
{/if}
