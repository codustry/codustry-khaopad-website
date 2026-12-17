<script lang="ts">
	/**
	 * Shared layout for the Privacy Policy and Terms of Service pages:
	 * the site's white/ink editorial style, a sticky contents list on
	 * desktop, and anchored, numbered sections.
	 */
	import type { LegalDoc } from '$lib/marketing/legal';

	let { doc, otherHref, otherLabel }: { doc: LegalDoc; otherHref: string; otherLabel: string } =
		$props();
</script>

<article class="bg-white text-[#181C38]">
	<div class="mx-auto max-w-7xl px-6 pt-32 pb-24 md:pt-40">
		<header class="max-w-3xl">
			<p
				class="flex items-center gap-3 text-xs font-medium tracking-[0.25em] text-[#181C38]/50 uppercase"
			>
				<span class="inline-block h-1.5 w-1.5 rotate-45 rounded-[1px] bg-[#5AEDC5]"></span>
				{doc.kicker}
			</p>
			<h1
				class="display-font mt-4 text-[clamp(2.4rem,6vw,4.4rem)] leading-[1.04] font-medium tracking-tight"
			>
				{doc.title}
			</h1>
			<p class="mt-5 text-sm text-[#181C38]/50">
				{doc.updatedLabel}: <time datetime="2026-12-18">{doc.updated}</time>
			</p>
			{#each doc.intro as p, i (i)}
				<p class="mt-6 text-lg leading-relaxed text-[#181C38]/70">{p}</p>
			{/each}
		</header>

		<div class="mt-16 grid gap-12 border-t border-[#181C38]/10 pt-12 lg:grid-cols-12">
			<nav class="lg:col-span-4" aria-label={doc.tocLabel}>
				<div class="lg:sticky lg:top-28">
					<p class="text-xs font-medium tracking-[0.2em] text-[#181C38]/45 uppercase">
						{doc.tocLabel}
					</p>
					<ol class="mt-4 space-y-2 text-sm">
						{#each doc.sections as s (s.id)}
							<li>
								<a
									href={`#${s.id}`}
									class="text-[#181C38]/60 transition-colors hover:text-[#181C38]">{s.title}</a
								>
							</li>
						{/each}
					</ol>
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- locale-prefixed path built by localePath -->
					<a
						href={otherHref}
						class="mt-8 inline-block text-sm text-[#181C38] underline decoration-[#181C38]/25 underline-offset-4 hover:decoration-[#181C38]"
						>{otherLabel} →</a
					>
				</div>
			</nav>

			<div class="max-w-3xl lg:col-span-8">
				{#each doc.sections as s (s.id)}
					<section id={s.id} class="scroll-mt-28 border-b border-[#181C38]/10 py-8 first:pt-0">
						<h2 class="display-font text-xl font-medium tracking-tight md:text-2xl">{s.title}</h2>
						{#each s.body as block, i (i)}
							{#if typeof block === 'string'}
								<p class="mt-4 leading-relaxed text-[#181C38]/70">{block}</p>
							{:else}
								<ul class="mt-4 space-y-2.5">
									{#each block.ul as item, j (j)}
										<li class="flex gap-3 leading-relaxed text-[#181C38]/70">
											<span
												class="mt-[0.6em] inline-block h-1.5 w-1.5 shrink-0 rotate-45 rounded-[1px] bg-[#181C38]/30"
												aria-hidden="true"
											></span>
											<span>{item}</span>
										</li>
									{/each}
								</ul>
							{/if}
						{/each}
					</section>
				{/each}
			</div>
		</div>
	</div>
</article>

<style>
	.display-font {
		font-family:
			'Space Grotesk',
			'IBM Plex Sans Thai',
			system-ui,
			sans-serif;
	}
</style>
