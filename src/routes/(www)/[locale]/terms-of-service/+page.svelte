<script lang="ts">
	import { localePath, toLocale } from '$lib/i18n';
	import { termsOfService, legalLinks } from '$lib/marketing/legal';
	import LegalPage from '$lib/deployment/LegalPage.svelte';

	let { data } = $props();
	const locale = $derived.by(() => toLocale(data.locale));
</script>

<LegalPage
	doc={termsOfService(locale)}
	otherHref={localePath(locale, '/privacy-policy')}
	otherLabel={legalLinks(locale).privacy}
/>
