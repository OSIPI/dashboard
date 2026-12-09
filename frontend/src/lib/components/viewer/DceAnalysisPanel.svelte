<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { ImageOverlay } from '$lib/analysis';
	import { OSIPY_VERSION, PYODIDE_VERSION } from '$lib/browser-ivim';
	import {
		DCE_MODELS,
		P1_PROTOCOL,
		P1_AIF_URL,
		P1_AIF_SHA,
		runDceFit,
		type DceFitConfig,
		type DceFitMap,
		type DceFitResult
	} from '$lib/dce-fit';
	import { DCE_COMMIT, DCE_HASHES, DCE_VFA } from '$lib/imports/dce-catalog';
	import type { DceRequest } from '$lib/imports/dce-demo';
	import { voxelIndex, type Dataset, type VoxelVolume } from '$lib/ivim';
	import { niftiBytes } from '$lib/nifti-export';
	import { methodDescriptions } from '$lib/osipy-capabilities';
	import { download } from '$lib/workspace';

	let {
		dataset,
		kind,
		volumes,
		x,
		y,
		slice,
		roiIndices,
		initialMethod,
		open = $bindable(false),
		onoverlay
	}: {
		dataset: Dataset;
		kind: DceRequest['kind'];
		volumes: VoxelVolume[];
		x: number;
		y: number;
		slice: number;
		roiIndices: readonly number[];
		initialMethod?: string;
		open: boolean;
		onoverlay: (overlay: ImageOverlay | undefined) => void;
	} = $props();
	function initialModel(method: string | undefined) {
		return method === 'vfa' ? method : (DCE_MODELS.find((name) => name === method) ?? 'tofts');
	}
	let model = $state<DceFitConfig['model']>(initialModel(initialMethod));
	let conversion = $state<DceFitConfig['conversion']>(
		initialMethod === 'linear' ? 'linear' : 'spgr'
	);
	let scope = $state<DceFitConfig['scope']>('voxel');
	let job = $state.raw<{
		result: DceFitResult;
		config: DceFitConfig;
		geometry: Dataset;
		seconds: number;
		voxel: [number, number, number] | null;
	}>();
	let activeMap = $state('');
	let controller: AbortController | undefined;
	let progress = $state<{ text: string; done?: number; total?: number }>();
	let error = $state('');
	let message = $state('');
	const point = $derived(voxelIndex(x, y, slice, dataset.dimensions));
	const map = $derived(job?.result.maps.find((candidate) => candidate.name === activeMap));

	onDestroy(() => controller?.abort());
	$effect(() => {
		if (!job || !map || !Number.isFinite(map.min)) onoverlay(undefined);
		else
			onoverlay({
				values: map.values,
				valid: map.name === 'T1' ? job.result.t1Valid : job.result.kineticValid,
				minimum: map.min,
				maximum: map.max > map.min ? map.max : map.min + Math.max(1e-6, Math.abs(map.min) * 0.01),
				opacity: 0.65,
				showInvalid: false
			});
		return () => onoverlay(undefined);
	});

	async function start(event: SubmitEvent) {
		event.preventDefault();
		if (controller || (scope === 'roi' && !roiIndices.length)) return;
		const request = new AbortController();
		controller = request;
		const config = { model, conversion, scope };
		const geometry = dataset;
		const voxel: [number, number, number] | null = scope === 'voxel' ? [x, y, slice] : null;
		const indices =
			scope === 'dataset' ? undefined : scope === 'voxel' ? [point] : [...new Set(roiIndices)];
		const started = performance.now();
		error = '';
		message = '';
		progress = { text: 'Preparing reference data…' };
		try {
			const result = await runDceFit(
				config,
				geometry,
				kind,
				volumes,
				indices,
				request.signal,
				(text, done, total) => {
					if (!request.signal.aborted) progress = { text, done, total };
				},
				() => new Worker(new URL('../../dce-fit.worker.ts', import.meta.url), { type: 'module' })
			);
			request.signal.throwIfAborted();
			job = { result, config, geometry, voxel, seconds: (performance.now() - started) / 1000 };
			activeMap = '';
			message = 'Run complete.';
		} catch (cause) {
			if (request.signal.aborted) message = 'Run cancelled.';
			else error = cause instanceof Error ? cause.message : 'DCE fitting failed.';
		} finally {
			if (controller === request) {
				controller = undefined;
				progress = undefined;
			}
		}
	}

	function exportMap(name: string, values: Float32Array) {
		if (!job) return;
		try {
			download(
				new Blob([niftiBytes(job.geometry, [values], true)], { type: 'application/octet-stream' }),
				`p1-visit1-${name === 'R²' ? 'r2' : name.replace(/[^a-z0-9_-]/gi, '_')}.nii`
			);
			error = '';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not export the map.';
		}
	}
	function exportReport() {
		if (!job) return;
		const { result, config, geometry, seconds, voxel } = job;
		const report = {
			dataset: 'OSIPI DCE Challenge Synthetic P1 Visit 1',
			sourceCommit: DCE_COMMIT,
			dimensions: geometry.dimensions.slice(0, 3),
			affineRasMm: geometry.affine,
			vfaVolumeHashes: DCE_VFA.map(({ hash }) => hash),
			dynamicVolumeHashes: config.model === 'vfa' ? null : DCE_HASHES,
			aif: config.model === 'vfa' ? null : { url: P1_AIF_URL, sha256: P1_AIF_SHA },
			timing: 'P1 generation grid: index × 4.8 s; distinct from displayed DICOM clock',
			b1Corrected: false,
			contrastDose: null,
			contrastAdministrationRate: null,
			protocol: P1_PROTOCOL,
			engine: { osipy: OSIPY_VERSION, pyodide: PYODIDE_VERSION, python: result.pythonVersion },
			config: {
				...config,
				conversion: config.model === 'vfa' ? null : config.conversion,
				t1: 'OSIPY VFA linear',
				fitter: config.model === 'vfa' ? null : 'OSIPY Levenberg–Marquardt'
			},
			voxel,
			elapsedSeconds: seconds,
			selectedVoxels: result.selected,
			validT1Voxels: result.t1Count,
			osipyQualityKineticVoxels: config.model === 'vfa' ? null : result.kineticCount,
			boundExcludedVoxels: config.model === 'vfa' ? null : result.boundCount,
			quality:
				'OSIPY quality masks, finite outputs and no estimate on a model bound; not independent scientific validation.',
			maps: result.maps.map(({ name, units }) => ({ name, units }))
		};
		download(
			new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
			'p1-dce-fit.json'
		);
	}
	function exportTrace() {
		const trace = job?.result.voxelTrace;
		if (!trace) return;
		const csv = [
			'time_seconds,published_plasma_aif_mM,converted_tissue_concentration_mM,fitted_tissue_concentration_mM',
			...trace.timeSeconds.map(
				(t, i) => `${t},${trace.aif[i]},${trace.concentration[i]},${trace.fitted?.[i] ?? ''}`
			)
		].join('\n');
		download(new Blob([csv], { type: 'text/csv' }), 'p1-dce-voxel.csv');
	}
</script>

<details class="card p-3" bind:open id="dce-analysis">
	<summary
		class="flex min-h-9 cursor-pointer items-center justify-between gap-2 text-sm font-semibold"
	>
		DCE analysis <span class="badge">Browser · Pyodide</span>
	</summary>
	<div class="space-y-4 pt-3">
		<p class="text-xs text-muted-foreground">
			Fit the pinned P1 reference locally with OSIPY. It estimates baseline T1 from VFA without B1
			correction. Kinetic fitting uses the published AIF and nominal 4.8 s grid, not the viewer’s
			DICOM clock.
		</p>
		<form onsubmit={start} class="space-y-3">
			<fieldset disabled={!!progress} class="space-y-3">
				<legend class="sr-only">DCE run settings</legend>
				<label class="grid gap-1 text-xs font-medium">
					Operation or kinetic model
					<select class="input min-h-11 w-full" bind:value={model}>
						{#each DCE_MODELS as method (method)}
							<option value={method}>{methodDescriptions[method].label}</option>
						{/each}
						<option value="vfa">VFA T1 mapping only</option>
					</select>
				</label>
				{#if model !== 'vfa'}
					<label class="grid gap-1 text-xs font-medium">
						Signal-to-concentration conversion
						<select class="input min-h-11 w-full" bind:value={conversion}>
							<option value="spgr">Spoiled gradient echo (SPGR)</option>
							<option value="linear">Linear approximation</option>
						</select>
					</label>
				{/if}
				<label class="grid gap-1 text-xs font-medium">
					Fit scope
					<select class="input min-h-11 w-full" bind:value={scope}>
						<option value="voxel">Selected voxel ({x}, {y}, {slice})</option>
						<option value="roi" disabled={!roiIndices.length}
							>ROI voxelwise · {roiIndices.length.toLocaleString()} voxels</option
						>
						<option value="dataset">Whole dataset</option>
					</select>
				</label>
			</fieldset>
			<p class="text-xs text-muted-foreground">
				{model === 'vfa'
					? 'Uses all six VFA inputs. Unloaded inputs may require about 13 MB of downloads.'
					: 'Uses six VFA inputs and all 65 dynamics. Unloaded inputs may require about 151 MB of downloads.'}
				{scope === 'dataset' ? ' Whole-scan fitting may take a long time.' : ''}
			</p>
			{#if !progress}
				<button
					class="button button-primary min-h-11"
					type="submit"
					disabled={scope === 'roi' && !roiIndices.length}
				>
					{model === 'vfa' ? 'Run T1 mapping' : 'Run DCE fit'}
				</button>
			{/if}
		</form>
		{#if progress}
			<div class="flex flex-wrap items-center gap-2 text-xs">
				<p role="status">
					{progress.text}
					{#if progress.done !== undefined}
						· {progress.done.toLocaleString()} / {progress.total?.toLocaleString()}{/if}
				</p>
				<button
					class="button button-outline min-h-11"
					type="button"
					onclick={() => controller?.abort()}
				>
					Cancel run
				</button>
			</div>
		{:else if message}<p role="status" class="text-xs text-muted-foreground">{message}</p>{/if}
		{#if error}<p role="alert" class="text-xs text-destructive">{error}</p>{/if}
		{#if job}
			<div class="space-y-3 border-t pt-3">
				<h3 class="text-sm font-semibold">
					Latest run · {methodDescriptions[job.config.model].label}
				</h3>
				<p class="text-xs text-muted-foreground">
					{job.result.t1Count.toLocaleString()} / {job.result.selected.toLocaleString()} voxels passed
					T1 checks.
					{#if job.config.model !== 'vfa'}
						{job.result.kineticCount.toLocaleString()} passed the OSIPY kinetic quality mask and finite-output
						checks.
						{#if job.result.boundCount}
							{job.result.boundCount.toLocaleString()} were excluded because an estimate reached a model
							bound.
						{/if}
					{/if}
					Elapsed {job.seconds.toFixed(1)} s. Not a scientific validation result.
				</p>
				<label class="grid gap-1 text-xs font-medium">
					Overlay in native view
					<select class="input min-h-11 w-full" bind:value={activeMap}>
						<option value="">None</option>
						{#each job.result.maps as item (item.name)}
							<option value={item.name} disabled={!Number.isFinite(item.min)}>{item.name}</option>
						{/each}
					</select>
				</label>
				<dl class="grid grid-cols-2 gap-2 text-xs" aria-label="Values at selected voxel">
					{#each job.result.maps as item (item.name)}
						<div class="rounded-md border p-2">
							<dt class="text-muted-foreground">{item.name}</dt>
							<dd>
								{Number.isFinite(item.values[point])
									? item.values[point].toPrecision(4)
									: 'Unavailable'}
								{item.units}
							</dd>
						</div>
					{/each}
				</dl>
				<div class="flex flex-wrap gap-2">
					{#if map}<button
							class="button button-outline min-h-11 text-xs"
							onclick={() => {
								const selected: DceFitMap | undefined = map;
								if (selected) exportMap(selected.name, selected.values);
							}}>Export {map.name} NIfTI</button
						>{/if}
					<button
						class="button button-outline min-h-11 text-xs"
						onclick={() => {
							if (job) exportMap('t1-valid', job.result.t1Valid);
						}}>Export T1 mask</button
					>
					{#if job.config.model !== 'vfa'}
						<button
							class="button button-outline min-h-11 text-xs"
							onclick={() => {
								if (job) exportMap('kinetic-valid', job.result.kineticValid);
							}}>Export fit mask</button
						>
					{/if}
					<button class="button button-outline min-h-11 text-xs" onclick={exportReport}
						>Export report</button
					>
					{#if job.result.voxelTrace}
						<button class="button button-outline min-h-11 text-xs" onclick={exportTrace}
							>Export fit curve CSV</button
						>
					{/if}
				</div>
			</div>
		{/if}
	</div>
</details>
