<script lang="ts">
	import type { Snippet } from 'svelte';
	import PanelDivider from './PanelDivider.svelte';

	let {
		seriesWidth = $bindable(),
		inspectorWidth = $bindable(),
		onreset,
		series,
		image,
		inspector
	}: {
		seriesWidth: number;
		inspectorWidth: number;
		onreset: () => void;
		series: Snippet;
		image: Snippet;
		inspector: Snippet;
	} = $props();
	let workspaceWidth = $state(0);
</script>

<div
	class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] min-[900px]:grid-cols-[min(var(--series-width),26%)_8px_minmax(0,1fr)_8px_min(var(--inspector-width),35%)]"
	style:--series-width="{seriesWidth}px"
	style:--inspector-width="{inspectorWidth}px"
	bind:clientWidth={workspaceWidth}
>
	{@render series()}
	<PanelDivider
		side="series"
		bind:value={seriesWidth}
		other={inspectorWidth}
		{workspaceWidth}
		{onreset}
	/>
	{@render image()}
	<PanelDivider
		side="inspector"
		bind:value={inspectorWidth}
		other={seriesWidth}
		{workspaceWidth}
		{onreset}
	/>
	{@render inspector()}
</div>
