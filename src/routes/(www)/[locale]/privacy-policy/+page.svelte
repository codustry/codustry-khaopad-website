<script lang="ts">
	import { localePath, toLocale } from '$lib/i18n';
	import { privacyPolicy, legalLinks } from '$lib/marketing/legal';
	import LegalPage from '$lib/deployment/LegalPage.svelte';

	let { data } = $props();
	const locale = $derived.by(() => toLocale(data.locale));
</script>

<LegalPage
	doc={privacyPolicy(locale)}
	otherHref={localePath(locale, '/terms-of-service')}
	otherLabel={legalLinks(locale).terms}
/>
