<script lang="ts">
	/**
	 * Codustry AI — the "AI house" section on the homepage, in the site's own
	 * editorial language (white, ink, small brand-colour hits).
	 * Our AI products first → live line demo → what we build → why us.
	 *
	 * Scroll reveals use the page-level `.reveal-up` / `.ai-product` /
	 * `.ai-cap-row` hooks animated by CodustryHome's GSAP context.
	 */
	import type { AiSection } from '$lib/marketing/content';
	import { BRAND } from '$lib/marketing/content';
	import AiLineDemo from './AiLineDemo.svelte';

	let { ai }: { ai: AiSection } = $props();

	const featured = $derived(ai.proof.filter((p) => p.image));
	const more = $derived(ai.proof.filter((p) => !p.image));
</script>

<section id="ai" class="border-t border-[#181C38]/10">
	<div class="mx-auto max-w-7xl px-6 pt-24 pb-4 md:pt-32 md:pb-8">
		<!-- Header -->
		<p
			class="reveal-up flex items-center gap-3 text-xs font-medium tracking-[0.25em] text-[#181C38]/50 uppercase"
		>
			<span class="inline-block h-1.5 w-1.5 rotate-45 rounded-[1px] bg-[#5AEDC5]"></span>
			{ai.kicker}
		</p>
		<h2
			class="reveal-up display-font mt-4 max-w-4xl text-[clamp(2.2rem,5.6vw,4.6rem)] leading-[1.04] font-medium tracking-tight text-balance"
		>
			{ai.title}
		</h2>
		<p class="reveal-up mt-6 max-w-2xl text-lg leading-relaxed text-[#181C38]/60">{ai.sub}</p>

		<!-- Our AI products -->
		<div class="mt-20">
			<h3 class="reveal-up display-font text-2xl font-medium tracking-tight md:text-3xl">
				{ai.proofTitle}
			</h3>
			<p class="reveal-up mt-2 max-w-xl text-[#181C38]/55">{ai.proofSub}</p>

			<div class="ai-products mt-10 grid gap-10 md:grid-cols-3 md:gap-8">
				{#each featured as item, i (item.product)}
					<a
						href={item.href}
						target="_blank"
						rel="noopener noreferrer"
						class="ai-product group block"
					>
						<div class="overflow-hidden rounded-lg">
							<img
								src={item.image}
								alt={item.product}
								loading="lazy"
								class="aspect-[4/3] w-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.04]"
							/>
						</div>
						<p class="mt-5 text-xs font-medium tracking-[0.25em] text-[#181C38]/40 uppercase">
							{String(i + 1).padStart(2, '0')} — {item.tags.join(' · ')}
						</p>
						<h4 class="display-font mt-2 text-2xl font-medium tracking-tight">
							<span class="ai-underline">{item.product}</span>
							<span
								class="ml-1.5 inline-block h-2 w-2 rotate-45 rounded-[2px] align-middle"
								style={`background:${item.color}`}
								aria-hidden="true"
							></span>
						</h4>
						<p class="mt-3 leading-relaxed text-[#181C38]/65">{item.what}</p>
					</a>
				{/each}
			</div>

			{#if more.length}
				<ul class="mt-14">
					{#each more as item, i (item.product)}
						<li
							class="reveal-up group grid gap-2 border-t border-[#181C38]/10 py-6 md:grid-cols-12 md:gap-8"
						>
							<p class="text-xs font-medium tracking-[0.25em] text-[#181C38]/40 md:col-span-1 md:pt-1.5">
								{String(featured.length + i + 1).padStart(2, '0')}
							</p>
							<h4
								class="display-font text-xl font-medium tracking-tight transition-transform duration-300 group-hover:translate-x-1.5 md:col-span-4"
							>
								{item.product}
								<span
									class="ml-1.5 inline-block h-2 w-2 rotate-45 rounded-[2px] align-middle"
									style={`background:${item.color}`}
									aria-hidden="true"
								></span>
							</h4>
							<p class="leading-relaxed text-[#181C38]/60 md:col-span-5">{item.what}</p>
							<p
								class="text-xs tracking-wide text-[#181C38]/45 uppercase md:col-span-2 md:pt-1.5 md:text-right"
							>
								{item.tags.join(' · ')}
							</p>
						</li>
					{/each}
				</ul>
			{/if}
		</div>

		<!-- Live line demo -->
		<div class="reveal-up mt-24">
			<AiLineDemo demo={ai.demo} />
		</div>

		<!-- What we build -->
		<div class="mt-28">
			<h3
				class="reveal-up display-font max-w-3xl text-3xl leading-snug font-medium tracking-tight md:text-4xl"
			>
				{ai.capabilitiesTitle}
			</h3>
			<div class="ai-caps mt-12">
				{#each ai.capabilities as cap, i (cap.key)}
					<div
						class="ai-cap-row group grid gap-2 border-t border-[#181C38]/10 py-7 md:grid-cols-12 md:gap-8"
					>
						<p class="text-xs font-medium tracking-[0.25em] text-[#181C38]/40 md:col-span-1 md:pt-1.5">
							{String(i + 1).padStart(2, '0')}
						</p>
						<h4
							class="display-font text-xl font-medium tracking-tight transition-transform duration-300 group-hover:translate-x-2 md:col-span-4 md:text-2xl"
						>
							{cap.title}
							<span
								class="ml-2 inline-block h-2 w-2 rotate-45 rounded-[2px] align-middle"
								style={`background:${cap.color}`}
								aria-hidden="true"
							></span>
						</h4>
						<div class="md:col-span-7">
							<p class="leading-relaxed text-[#181C38]/60">{cap.description}</p>
							<p class="mt-3 text-xs tracking-wide text-[#181C38]/45 uppercase">
								{cap.examples.join('  ·  ')}
							</p>
						</div>
					</div>
				{/each}
			</div>
		</div>

		<!-- Why us -->
		<div class="mt-28">
			<h3
				class="reveal-up display-font max-w-3xl text-3xl leading-snug font-medium tracking-tight md:text-4xl"
			>
				{ai.edgeTitle}
			</h3>
			<div class="mt-12 grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
				{#each ai.edge as pt, i (pt.title)}
					<div class="reveal-up border-t border-[#181C38]/15 pt-6">
						<span
							class="inline-block h-2 w-2 rotate-45 rounded-[2px]"
							style={`background:${[BRAND.mint, BRAND.cyan, BRAND.amber, BRAND.pink][i % 4]}`}
							aria-hidden="true"
						></span>
						<h4 class="display-font mt-4 text-lg font-medium tracking-tight">{pt.title}</h4>
						<p class="mt-2 leading-relaxed text-[#181C38]/60">{pt.description}</p>
					</div>
				{/each}
			</div>
		</div>
	</div>
</section>

<style>
	.display-font {
		font-family:
			'Space Grotesk',
			'IBM Plex Sans Thai',
			system-ui,
			sans-serif;
	}
	.ai-underline {
		background-image: linear-gradient(currentColor, currentColor);
		background-size: 0% 1.5px;
		background-position: 0 100%;
		background-repeat: no-repeat;
		transition: background-size 0.35s cubic-bezier(0.22, 1, 0.36, 1);
	}
	.ai-product:hover .ai-underline {
		background-size: 100% 1.5px;
	}
</style>
