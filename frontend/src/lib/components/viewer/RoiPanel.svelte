<script lang="ts">
	import ScanIcon from '~icons/lucide/scan';
	import ChevronDownIcon from '~icons/lucide/chevron-down';
	import ChevronRightIcon from '~icons/lucide/chevron-right';
	import SquareDashedIcon from '~icons/lucide/square-dashed';
	import PencilLineIcon from '~icons/lucide/pencil-line';
	import CrosshairIcon from '~icons/lucide/crosshair';
	import InfoIcon from '~icons/lucide/info';
	import PlusIcon from '~icons/lucide/plus';
	import { onDestroy } from 'svelte';
	import type { Dataset, VoxelVolume } from '$lib/ivim';
	import type { RoiSession } from '$lib/roi-session.svelte';
	import { maskRois, roiStatistics, type Roi, type ViewerTool } from '$lib/roi';
	import type { FitResult } from '$lib/analysis';
	import { loadLocal } from '$lib/imports/load-local';
	import { niftiBytes } from '$lib/nifti-export';
	import { download } from '$lib/workspace';
	let {
		session,
		dataset,
		volumes,
		active,
		slice,
		tool,
		onstart,
		visible = $bindable(true),
		opacity = $bindable(0.25),
		meanVisible = $bindable(false),
		open = $bindable(true),
		result
	}: {
		session: RoiSession;
		dataset: Dataset;
		volumes: VoxelVolume[];
		active: number;
		slice: number;
		tool: ViewerTool;
		onstart: (tool: ViewerTool) => void;
		visible: boolean;
		opacity: number;
		meanVisible: boolean;
		open: boolean;
		result?: FitResult;
	} = $props();
	let metric = $state('signal');
	let rectangle = $state([0, 0, 1, 1]);
	let importing = $state(false);
	let pending = $state.raw<Roi[]>([]);
	let dialog: HTMLDialogElement;
	let controller: AbortController | undefined;
	const current = $derived(session.current);
	$effect(() => {
		if (metric !== 'signal' && !result?.maps[metric]) metric = 'signal';
	});
	const stats = $derived(
		roiStatistics(current?.indices ?? [], (i) =>
			metric === 'signal'
				? volumes[active][i] * dataset.slope + dataset.intercept
				: result?.maps.Valid[i] === 1
					? result.maps[metric][i]
					: NaN
		)
	);
	const unit = $derived(
		metric === 'signal' ? 'a.u.' : (result?.report.maps.find((m) => m.name === metric)?.unit ?? '')
	);
	onDestroy(() => controller?.abort());
	function exportMask() {
		if (!current) return;
		const mask = new Uint16Array(dataset.dimensions.slice(0, 3).reduce((a, b) => a * b, 1));
		for (const i of current.indices) mask[i] = current.label;
		download(
			new Blob([niftiBytes(dataset, [mask], true)], { type: 'application/octet-stream' }),
			`roi-${current.label}.nii`
		);
	}
	async function importMask(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		controller = new AbortController();
		importing = true;
		session.error = '';
		try {
			const decoded = await loadLocal(
				file,
				new File(['0'], 'mask.bval'),
				undefined,
				128 * 1024 * 1024,
				controller.signal
			);
			pending = maskRois(decoded.volumes[0], decoded.dataset, dataset);
			if (!pending.length) throw new Error('The mask has no nonzero labels.');
			dialog.showModal();
		} catch (e) {
			session.error = e instanceof Error ? e.message : 'Mask import failed';
		} finally {
			importing = false;
		}
	}
	function exportMean() {
		if (!current?.indices.length) return;
		const axis = dataset.viewerAxis;
		const column =
			axis?.kind === 'time'
				? 'elapsed_time_s'
				: axis?.kind === 'flip'
					? 'flip_angle_deg'
					: 'b_s_per_mm2';
		const rows = [`volume,${column},roi_voxels,mean_signal_au`];
		volumes.forEach((v, i) => {
			const coordinate = axis ? axis.values[i] : dataset.bValues[i];
			if (!v || coordinate == null) return;
			let mean = 0;
			current.indices.forEach(
				(index, n) => (mean += (v[index] * dataset.slope + dataset.intercept - mean) / (n + 1))
			);
			rows.push(`${i + 1},${coordinate},${current.indices.length},${mean}`);
		});
		download(new Blob([rows.join('\r\n')], { type: 'text/csv' }), 'roi-mean-signal.csv');
	}
</script>

<section
	data-diagnostic="roi-edit"
	class="card space-y-2.5 p-3 {open ? '' : '[&>*:not(:first-child)]:hidden'}"
>
	<div class="flex items-center gap-2">
		<h2 class="min-w-0 flex-1">
			<button
				type="button"
				class="flex min-h-8 w-full items-center gap-2 rounded-md text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-[899px]:min-h-11"
				aria-label="{open ? 'Collapse' : 'Expand'} regions of interest panel"
				aria-expanded={open}
				onclick={() => (open = !open)}
			>
				<ScanIcon class="size-4 shrink-0" aria-hidden="true" />Regions of interest
				{#if open}<ChevronDownIcon class="ml-auto size-4" />{:else}<ChevronRightIcon
						class="ml-auto size-4"
					/>{/if}
			</button>
		</h2>
		{#if open}
			<button
				class="button button-outline h-8 gap-1 px-2 text-xs max-[899px]:h-11"
				onclick={() => {
					session.add();
					onstart('rectangle');
				}}><PlusIcon class="size-4" aria-hidden="true" />New</button
			>
		{/if}
	</div>
	{#if session.rois.length}
		<select class="input w-full text-xs" aria-label="Active ROI" bind:value={session.selected}
			>{#each session.rois as roi (roi.id)}<option value={roi.id}
					>{roi.name} · {roi.indices.length} voxels</option
				>{/each}</select
		>
		{#if current}
			<div class="flex gap-2">
				<input
					class="input min-w-0 flex-1 px-2 py-1 text-xs"
					aria-label="ROI name"
					maxlength="80"
					value={current.name}
					onchange={(e) =>
						session.update(
							session.rois.map((r) =>
								r.id === current.id
									? { ...r, name: e.currentTarget.value.trim() || `ROI ${r.label}` }
									: r
							)
						)}
				/><input
					class="h-8 w-10"
					aria-label="ROI color"
					type="color"
					value={current.color}
					onchange={(e) =>
						session.update(
							session.rois.map((r) =>
								r.id === current.id ? { ...r, color: e.currentTarget.value } : r
							)
						)}
				/>
			</div>
			<div class="grid grid-cols-3 gap-1" role="group" aria-label="ROI drawing tool">
				<button
					class="button button-ghost h-8 min-w-0 gap-1 px-1 text-xs max-[899px]:h-11"
					aria-pressed={tool === 'rectangle'}
					onclick={() => onstart('rectangle')}
					><SquareDashedIcon class="size-4 shrink-0" aria-hidden="true" />Rect</button
				><button
					class="button button-ghost h-8 min-w-0 gap-1 px-1 text-xs max-[899px]:h-11"
					aria-pressed={tool === 'freehand'}
					onclick={() => onstart('freehand')}
					><PencilLineIcon class="size-4 shrink-0" aria-hidden="true" />Draw</button
				><button
					class="button button-ghost h-8 min-w-0 gap-1 px-1 text-xs max-[899px]:h-11"
					aria-pressed={tool === 'inspect'}
					onclick={() => onstart('inspect')}
					><CrosshairIcon class="size-4 shrink-0" aria-hidden="true" />Inspect</button
				>
			</div>
			<div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
				<label class="flex items-center gap-1"
					><input type="checkbox" bind:checked={session.erase} />Erase</label
				><label class="flex items-center gap-1"
					><input type="checkbox" bind:checked={visible} />Show</label
				><button class="underline" disabled={!session.history.length} onclick={() => session.undo()}
					>Undo</button
				>
			</div>
			<label class="flex items-center gap-2 text-xs"
				><span class="shrink-0">Opacity</span><input
					class="min-w-0 flex-1 accent-selection"
					type="range"
					min="0"
					max="1"
					step="0.05"
					bind:value={opacity}
				/></label
			>
			<details class="text-xs text-muted-foreground">
				<summary class="inline-flex cursor-pointer items-center gap-1 text-foreground"
					><InfoIcon class="size-3.5" aria-hidden="true" />Drawing tips</summary
				>
				<p class="mt-1">
					Draw on native slices. Freehand closes on release; Escape cancels. Undo retains 10 edits.
					No automatic slice propagation.
				</p>
			</details>
			<details class="text-xs">
				<summary class="cursor-pointer">Coordinates</summary>
				<p class="my-2 text-muted-foreground">
					Zero-based voxel-edge bounds; end edges are exclusive. Applies on slice {slice + 1}.
				</p>
				<div class="grid grid-cols-2 gap-2">
					{#each ['X start', 'Y start', 'X end', 'Y end'] as label, i (label)}<label
							>{label}<input
								class="input mt-1 w-full px-1 py-1"
								type="number"
								min="0"
								max={dataset.dimensions[i % 2]}
								step="1"
								bind:value={rectangle[i]}
							/></label
						>{/each}
				</div>
				<button
					class="button button-outline mt-2"
					onclick={() =>
						session.draw(
							[
								[rectangle[0], rectangle[1]],
								[rectangle[2], rectangle[3]]
							],
							slice,
							true
						)}>Apply rectangle</button
				>
			</details>
			<div class="flex gap-3 text-xs">
				<button
					class="underline"
					onclick={() =>
						session.update(
							session.rois.map((r) => (r.id === current.id ? { ...r, indices: [] } : r))
						)}>Clear ROI</button
				><button
					class="underline"
					onclick={() => session.update(session.rois.filter((r) => r.id !== current.id))}
					>Delete ROI</button
				>
			</div>
		{/if}
	{/if}
	{#if session.error}<p class="text-xs text-destructive" role="alert">{session.error}</p>{/if}
	<details class="text-xs">
		<summary class="cursor-pointer font-medium">Mask files</summary>
		<p class="my-2 text-muted-foreground">
			Import a 3D integer-label NIfTI matching this dataset's dimensions and affine. Exported ROI
			masks preserve geometry; names and colors can be included in a bundle.
		</p>
		<input
			class="block w-full text-xs"
			aria-label="Import ROI mask"
			type="file"
			accept=".nii,.gz"
			disabled={importing}
			onchange={importMask}
		/>{#if importing}<span role="status">Validating mask…</span>{/if}<button
			class="button button-outline mt-2"
			disabled={!current?.indices.length}
			onclick={exportMask}>Export selected ROI mask</button
		>
	</details>
	{#if current?.indices.length}
		<div class="space-y-2 border-t pt-2 text-xs">
			<div class="flex items-center justify-between gap-2">
				<h3 class="font-semibold">Summary</h3>
				<span class="text-muted-foreground">{current.indices.length} voxels</span>
			</div>
			<label class="flex items-center gap-2"
				><input type="checkbox" bind:checked={meanVisible} />Show mean in chart</label
			>
			<label class="sr-only" for="roi-measure">Measure</label><select
				id="roi-measure"
				class="input w-full text-xs"
				bind:value={metric}
				><option value="signal">Current acquisition signal</option
				>{#each result?.report.maps.filter((m) => !['Valid', 'Status'].includes(m.name)) ?? [] as map (map.name)}<option
						value={map.name}>{map.name} · {map.unit}</option
					>{/each}</select
			>
			<div class="rounded-md border bg-background/40 px-3 py-2">
				<div class="flex items-baseline justify-between gap-2">
					<span class="text-muted-foreground">Mean</span><span class="text-muted-foreground"
						>{stats.count}/{stats.selected} valid · {unit}</span
					>
				</div>
				<strong class="block text-lg font-semibold tabular-nums"
					>{typeof stats.mean === 'number' ? stats.mean.toPrecision(5) : 'Unavailable'}</strong
				>
			</div>
			<dl class="grid grid-cols-4 gap-1 text-center tabular-nums">
				{#each [['Median', stats.median], ['SD', stats.sd], ['Min', stats.min], ['Max', stats.max]] as [label, value] (label)}<div
						class="min-w-0"
					>
						<dt
							class="text-muted-foreground"
							title={label === 'SD' ? 'Population standard deviation' : String(label)}
						>
							{label}
						</dt>
						<dd
							class="truncate"
							title={typeof value === 'number' ? value.toPrecision(5) : 'Unavailable'}
						>
							{typeof value === 'number' ? value.toPrecision(4) : '—'}
						</dd>
					</div>{/each}
			</dl>
			<div class="flex items-center justify-between gap-2">
				<button class="button button-outline h-8 px-2 text-xs" onclick={exportMean}
					>Export mean CSV</button
				>
				<details class="min-w-0 flex-1 text-right text-muted-foreground">
					<summary
						class="inline-flex cursor-pointer items-center gap-1"
						aria-label="About ROI statistics"
						><InfoIcon class="size-4" aria-hidden="true" />About</summary
					>
					<p class="mt-2 text-left">
						Signal means are not fits. Map summaries average voxelwise estimates, not parameters
						fitted to an averaged signal.
					</p>
				</details>
			</div>
		</div>
	{/if}
</section>
<dialog
	bind:this={dialog}
	class="m-auto max-h-[calc(100dvh-24px)] w-[min(480px,calc(100vw-24px))] overflow-auto rounded-xl border bg-card p-4 text-foreground backdrop:bg-black/65"
	aria-labelledby="mask-import-title"
>
	<h2 id="mask-import-title" class="font-semibold">Replace ROI labels?</h2>
	<p class="my-3 text-sm">
		Geometry verified. Import {pending.length} labels, replacing this session's regions. You can undo
		this replacement.
	</p>
	<div class="flex gap-2">
		<button
			class="button button-primary"
			onclick={() => {
				session.update(pending);
				onstart('inspect');
				dialog.close();
			}}>Import labels</button
		><button class="button button-outline" onclick={() => dialog.close()}>Cancel mask import</button
		>
	</div>
</dialog>
