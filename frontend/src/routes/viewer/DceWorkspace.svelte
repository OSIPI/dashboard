<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Header from '$lib/components/ui/Header.svelte';
	import SeriesBrowser from '$lib/components/viewer/SeriesBrowser.svelte';
	import ViewerPanel from '$lib/components/viewer/ViewerPanel.svelte';
	import ImageControls from '$lib/components/viewer/ImageControls.svelte';
	import RoiPanel from '$lib/components/viewer/RoiPanel.svelte';
	import SavedVoxels from '$lib/components/viewer/SavedVoxels.svelte';
	import SignalPanel from '$lib/components/viewer/SignalPanel.svelte';
	import WorkspaceGrid from '$lib/components/viewer/WorkspaceGrid.svelte';
	import DceAnalysisPanel from '$lib/components/viewer/DceAnalysisPanel.svelte';
	import type { ImageOverlay } from '$lib/analysis';
	import { DEFAULT_LAYOUT, parseLayout } from '$lib/layout-preferences';
	import { persistedPreference } from '$lib/persisted-preference.svelte';
	import { DCE_COMMIT, DCE_HASHES, DCE_ORIGINAL, DCE_VFA } from '$lib/imports/dce-catalog';
	import { loadDceVolume, type DceRequest } from '$lib/imports/dce-demo';
	import { checkDceAcquisition, dceDataset } from '$lib/imports/dce-viewer';
	import type { Bookmark, Dataset, VoxelVolume } from '$lib/ivim';
	import { RoiSession } from '$lib/roi-session.svelte';
	import { roiOverlay, type ViewerTool } from '$lib/roi';
	import { autoWindow, defaultDisplay, replaceActiveVolume, type Display } from '$lib/workspace';

	const panels = ['Image', 'Controls', 'Series', 'Inspector'] as const;
	const preferences = persistedPreference(
		'osipy.viewer.dce.layout',
		{ ...DEFAULT_LAYOUT },
		parseLayout
	);
	const layout = $derived(preferences.current);
	let kind = $state<DceRequest['kind']>('dynamic');
	let dataset = $state<Dataset>();
	let volumes = $state.raw<VoxelVolume[]>([]);
	let roiSession = $state.raw<RoiSession>();
	const roiSessions = new Map<string, RoiSession>();
	let saved = $state<Record<DceRequest['kind'], Bookmark[]>>({ dynamic: [], vfa: [] });
	let compared = $state<string[]>([]);
	let note = $state('');
	let message = $state('');
	let showData = $state(false);
	let roiOpen = $state(true);
	let analysisOpen = $state(false);
	let overlay = $state.raw<ImageOverlay>();
	let error = $state('');
	let progress = $state<{ index: number; count: number; kind: DceRequest['kind'] }>();
	let controller: AbortController | undefined;
	let loadingSeries = false;
	let retry = () => selectVolume(0);
	let active = $state(0);
	let selected = $state([0]);
	let slice = $state(7);
	let x = $state(128);
	let y = $state(128);
	let display = $state<Display>({ zoom: 1, panX: 0, panY: 0, center: 500, width: 1000 });
	let tiles = $state<Record<string, Display>>({});
	let tool = $state<ViewerTool>('inspect');
	let scope = $state<'slice' | 'volume'>('slice');
	let search = $state('');
	const loaded = $derived(volumes.reduce((n) => n + 1, 0));
	const expected = $derived(kind === 'dynamic' ? DCE_HASHES.length : DCE_VFA.length);
	const activeDisplay = $derived(layout.linked ? display : (tiles[active] ?? display));
	const region = $derived(
		dataset && layout.roiVisible
			? roiOverlay(roiSession?.current, dataset, layout.roiOpacity)
			: undefined
	);
	const roiMean = $derived.by(() => {
		const roi = roiSession?.current;
		if (!dataset || !layout.roiMean || !roi?.indices.length) return undefined;
		return {
			label: `ROI mean · ${roi.name} (${roi.indices.length} voxels)`,
			values: Array.from(volumes, (volume) => {
				if (!volume) return NaN;
				let mean = 0;
				roi.indices.forEach((i, n) => (mean += (volume[i] - mean) / (n + 1)));
				return mean;
			})
		};
	});

	onMount(() => {
		if (page.url.searchParams.get('panel') === 'Analyze') void openAnalysis();
		selectVolume(0);
		return () => controller?.abort();
	});

	async function openAnalysis() {
		analysisOpen = true;
		layout.panel = 'Inspector';
		await tick();
		document.getElementById('dce-analysis')?.scrollIntoView({ block: 'nearest' });
	}

	async function run(
		action: (signal: AbortSignal) => Promise<void>,
		again: () => void,
		background = false
	) {
		controller?.abort();
		const job = new AbortController();
		controller = job;
		loadingSeries = background;
		error = '';
		retry = again;
		try {
			await action(job.signal);
		} catch (cause) {
			if (!job.signal.aborted)
				error = cause instanceof Error ? cause.message : 'DCE loading failed.';
		} finally {
			if (controller === job) {
				progress = undefined;
				controller = undefined;
				loadingSeries = false;
			}
		}
	}

	function supersedeSelection() {
		if (!loadingSeries) {
			controller?.abort();
			progress = undefined;
			error = '';
		}
	}

	async function ensure(request: DceRequest, signal: AbortSignal) {
		if (request.kind === kind && volumes[request.index]) return;
		signal.throwIfAborted();
		const { index } = request;
		progress = { index, count: 0, kind: request.kind };
		const volume = await loadDceVolume(request, signal, (count) => {
			if (!signal.aborted) progress = { index, count, kind: request.kind };
		});
		const switching = !dataset || kind !== request.kind;
		const target = switching ? await dceDataset(request.kind, volume) : dataset!;
		signal.throwIfAborted();
		checkDceAcquisition(target, index, volume);
		if (switching) {
			kind = request.kind;
			dataset = target;
			volumes = new Array(target.dimensions[3]);
			roiSession = roiSessions.get(target.id) ?? new RoiSession(target);
			roiSessions.set(target.id, roiSession);
			active = index;
			selected = [index];
			compared = [];
			note = '';
			search = '';
			tool = 'inspect';
			x = 128;
			y = 128;
			slice = 7;
			display = defaultDisplay(target);
			tiles = {};
		}
		const current = dataset!;
		if (current.viewerAxis?.kind === 'time' && volume.elapsedSeconds !== null)
			current.viewerAxis.values[index] = Number(volume.elapsedSeconds.toFixed(6));
		current.signalRange[0] = Math.min(current.signalRange[0], volume.minimum);
		current.signalRange[1] = Math.max(current.signalRange[1], volume.maximum);
		const next = volumes.slice();
		next[index] = volume.samples;
		volumes = next;
	}

	function activate(index: number) {
		if (!layout.linked && !selected.includes(index)) tiles[index] = { ...activeDisplay };
		selected = replaceActiveVolume(selected, active, index);
		active = index;
	}

	function selectVolume(index: number, done?: () => void, target = kind) {
		if (
			!Number.isInteger(index) ||
			index < 0 ||
			index >= (target === 'dynamic' ? DCE_HASHES.length : DCE_VFA.length)
		)
			return;
		if (target === kind && volumes[index]) {
			supersedeSelection();
			activate(index);
			done?.();
			return;
		}
		void run(
			async (signal) => {
				await ensure({ kind: target, index }, signal);
				signal.throwIfAborted();
				activate(index);
				done?.();
			},
			() => selectVolume(index, done, target)
		);
	}

	function loadSeries() {
		if (!dataset || loaded === expected) return;
		const target = kind;
		const count = expected;
		void run(
			async (signal) => {
				for (let index = 0; index < count; index++) {
					signal.throwIfAborted();
					if (!volumes[index]) await ensure({ kind: target, index }, signal);
				}
			},
			loadSeries,
			true
		);
	}

	function toggleVolume(index: number) {
		const toggle = () => {
			selected = selected.includes(index)
				? selected.filter((i) => i !== index)
				: [...selected, index];
			if (selected.length && !selected.includes(active)) active = selected[0];
		};
		if (volumes[index]) {
			supersedeSelection();
			toggle();
		} else
			void run(
				async (signal) => {
					await ensure({ kind, index }, signal);
					signal.throwIfAborted();
					toggle();
				},
				() => toggleVolume(index)
			);
	}

	function setDisplay(next: Display, index = active) {
		if (layout.linked) display = next;
		else tiles[index] = next;
	}

	function auto(robust: boolean) {
		if (dataset)
			setDisplay({
				...activeDisplay,
				...autoWindow(volumes[active], dataset, scope === 'slice' ? slice : undefined, robust)
			});
	}

	function bookmark() {
		if (!dataset || saved[kind].length >= 30) return;
		saved[kind] = [
			...saved[kind],
			{
				id: crypto.randomUUID(),
				datasetId: dataset.id,
				b: active,
				x,
				y,
				z: slice,
				note: note.trim()
			}
		];
		note = '';
	}
</script>

<svelte:head>
	<title>DCE Viewer | OSIPY Dashboard</title>
	<meta
		name="description"
		content="Inspect public OSIPI synthetic P1 data and run DCE fitting with OSIPY in the browser."
	/>
</svelte:head>

<Header technique="DCE" publicReference>
	<h1 class="min-w-0 text-sm font-semibold max-[899px]:w-full max-[899px]:text-xs">
		DCE explorer <span class="text-muted-foreground">/</span> OSIPI Synthetic P1 · Visit 1
	</h1>
	<a class="button button-outline" href={resolve('/')}>Datasets</a>
	<span class="badge">{expected} {kind === 'dynamic' ? 'timepoints' : 'flip angles'}</span>
	<span class="badge">16 slices</span>
	<button class="button button-outline" disabled={!dataset} onclick={openAnalysis}>Analyze</button>
	<span class="badge ml-auto">Public reference</span>
</Header>

<main
	class="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3 max-[899px]:gap-1 max-[899px]:p-1"
>
	{#if progress}
		<div
			class="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-1 text-xs"
		>
			<span
				>Loading {progress.kind === 'dynamic' ? 'timepoint' : 'VFA input'}
				{progress.index + 1}</span
			>
			<progress
				class="h-2 w-24"
				value={progress.count}
				max="16"
				aria-label="DICOM slices downloaded"
			></progress>
			<button
				class="button button-outline min-h-9 max-[899px]:min-h-11"
				onclick={() => controller?.abort()}>Cancel</button
			>
		</div>
	{/if}
	{#if error}
		<div class="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm" role="alert">
			{error}
			{dataset ? 'The previous image is unchanged.' : ''}
			<button class="button button-outline ml-2 min-h-11" onclick={() => retry()}>Retry load</button
			>
		</div>
	{/if}
	{#if !dataset || !roiSession}
		<div class="card m-auto max-w-md space-y-3 p-5 text-center">
			<h2 class="font-semibold">Open the public DCE dataset</h2>
			<p class="text-sm text-muted-foreground">
				Images load directly from the official OSIPI GitHub source.
			</p>
			<button
				class="button button-outline min-h-11"
				disabled={!!progress}
				onclick={() => selectVolume(0)}>Load first timepoint</button
			>
			<a class="button button-ghost min-h-11" href={DCE_ORIGINAL} rel="noreferrer"
				>Download ZIP from OSF</a
			>
		</div>
	{:else}
		{@const imageDataset = dataset}
		{@const session = roiSession}
		<nav class="flex shrink-0 min-[900px]:hidden" aria-label="Workspace panels">
			{#each panels as name (name)}
				<button
					class="button h-11 flex-1 px-2 text-xs {layout.panel === name
						? 'button-primary'
						: 'button-ghost'}"
					aria-pressed={layout.panel === name}
					onclick={() => (layout.panel = name)}>{name}</button
				>
			{/each}
		</nav>
		<WorkspaceGrid
			bind:seriesWidth={layout.seriesWidth}
			bind:inspectorWidth={layout.inspectorWidth}
			onreset={() => (preferences.current = { ...DEFAULT_LAYOUT, linked: layout.linked })}
		>
			{#snippet series()}
				<aside
					class="card min-h-0 min-w-0 overflow-auto overscroll-contain [scrollbar-width:thin] {layout.panel ===
					'Series'
						? ''
						: 'hidden min-[900px]:block'}"
					aria-label="Series browser"
				>
					<div class="space-y-2 border-b p-3 text-xs">
						<label class="block" for="dce-series">Acquisition series</label>
						<select
							id="dce-series"
							class="input min-h-9 w-full max-[899px]:min-h-11"
							value={kind}
							onchange={(event) => {
								const target = event.currentTarget.value === 'vfa' ? 'vfa' : 'dynamic';
								event.currentTarget.value = kind;
								if (target !== kind) selectVolume(0, undefined, target);
							}}
						>
							<option value="dynamic">DCE time series</option>
							<option value="vfa">VFA flip angles</option>
						</select>
						<p class="text-muted-foreground">{loaded} / {expected} acquisitions loaded</p>
						{#if loaded < expected}
							<button
								class="button button-outline min-h-9 w-full max-[899px]:min-h-11"
								disabled={!!progress}
								onclick={loadSeries}
								>Load full series · ~{Math.ceil((expected - loaded) * 2.13)} MB</button
							>
							<p class="text-muted-foreground">
								Load the full series for the complete signal plot and acquisition cine.
							</p>
						{/if}
					</div>
					<SeriesBrowser
						dataset={imageDataset}
						{volumes}
						{active}
						{selected}
						bind:search
						bind:layout={layout.seriesLayout}
						onselect={(index) => selectVolume(index, () => (layout.panel = 'Image'))}
						ontoggle={toggleVolume}
						onselectmany={(indices) => {
							supersedeSelection();
							selected = [...new Set([...selected, ...indices])];
							if (selected.length && !selected.includes(active)) active = selected[0];
						}}
						onclear={() => {
							supersedeSelection();
							selected = [];
						}}
					/>
				</aside>
			{/snippet}
			{#snippet image()}
				<ViewerPanel
					dataset={imageDataset}
					{volumes}
					bind:active={
						() => active,
						(index) => {
							supersedeSelection();
							active = index;
						}
					}
					{selected}
					{slice}
					{x}
					{y}
					{display}
					{tiles}
					linked={layout.linked}
					panel={layout.panel}
					bind:navigationOpen={layout.navigationOpen}
					bind:gridLayout={layout.gridLayout}
					bind:tool
					roi={region}
					{overlay}
					onroi={(points, z, rectangle) => session.draw(points, z, rectangle)}
					onundo={() => session.undo()}
					onslice={(value) => (slice = value)}
					onvolume={selectVolume}
					cineContext={kind}
					acquisitionReady={loaded === expected}
					onlink={() => {
						if (layout.linked)
							tiles = Object.fromEntries(selected.map((index) => [index, { ...display }]));
						else display = { ...activeDisplay };
						layout.linked = !layout.linked;
					}}
					onselect={(vx, vy) => {
						x = vx;
						y = vy;
					}}
					onspatialselect={(vx, vy, vz) => {
						x = vx;
						y = vy;
						slice = vz;
					}}
					ondisplay={setDisplay}
					onreset={() => setDisplay(defaultDisplay(imageDataset))}
				>
					{#snippet controls()}
						<ImageControls
							dataset={imageDataset}
							volume={volumes[active]}
							{slice}
							{active}
							display={activeDisplay}
							linked={layout.linked}
							bind:scope
							onslice={(value) => (slice = value)}
							onvolume={selectVolume}
							ondisplay={setDisplay}
							onauto={auto}
							onregion={() => {
								tool = 'window-region';
								layout.panel = 'Image';
							}}
						/>
					{/snippet}
				</ViewerPanel>
			{/snippet}
			{#snippet inspector()}
				<aside
					class="min-h-0 min-w-0 space-y-3 overflow-auto overscroll-contain [overflow-wrap:anywhere] [scrollbar-width:thin] {layout.panel ===
					'Inspector'
						? ''
						: 'hidden min-[900px]:block'}"
					aria-label="Inspector"
				>
					<SignalPanel
						dataset={imageDataset}
						{volumes}
						{active}
						{x}
						{y}
						{slice}
						{compared}
						{roiMean}
						bookmarks={saved[kind]}
						bind:open={layout.signalOpen}
						bind:valuesOpen={layout.signalValuesOpen}
						onselect={(index) => selectVolume(index)}
						onerror={(text) => (message = text)}
						onanalysis={openAnalysis}
					/>
					<DceAnalysisPanel
						dataset={imageDataset}
						{kind}
						{volumes}
						{x}
						{y}
						{slice}
						roiIndices={session.current?.indices ?? []}
						initialMethod={page.url.searchParams.get('method') ?? undefined}
						bind:open={analysisOpen}
						onoverlay={(value) => (overlay = value)}
					/>
					<div
						class="grid grid-cols-3 gap-1 rounded-lg border bg-card p-1"
						role="group"
						aria-label="Inspector sections"
					>
						<button
							class="button button-ghost min-h-9 px-1 text-xs aria-pressed:bg-muted max-[899px]:min-h-11"
							aria-pressed={!showData && roiOpen}
							onclick={() => {
								showData = false;
								roiOpen = true;
							}}>ROI</button
						>
						<button
							class="button button-ghost min-h-9 px-1 text-xs aria-pressed:bg-muted max-[899px]:min-h-11"
							aria-pressed={!showData && !roiOpen}
							onclick={() => {
								showData = false;
								roiOpen = false;
							}}>Saved</button
						>
						<button
							class="button button-ghost min-h-9 px-1 text-xs aria-pressed:bg-muted max-[899px]:min-h-11"
							aria-pressed={showData}
							onclick={() => (showData = true)}>Data &amp; export</button
						>
					</div>
					<div class={showData || !roiOpen ? 'hidden' : ''}>
						<RoiPanel
							{session}
							dataset={imageDataset}
							{volumes}
							{active}
							{slice}
							{tool}
							bind:visible={layout.roiVisible}
							bind:opacity={layout.roiOpacity}
							bind:meanVisible={layout.roiMean}
							bind:open={layout.roiOpen}
							onstart={(value) => {
								tool = value;
								layout.panel = 'Image';
							}}
						/>
					</div>
					<div class={showData || roiOpen ? 'hidden' : ''}>
						<SavedVoxels
							dataset={imageDataset}
							bookmarks={saved[kind]}
							bind:compared
							bind:note
							message="Saved for this viewer session only."
							bind:open={layout.savedVoxelsOpen}
							onsave={bookmark}
							onrestore={(view) =>
								selectVolume(view.b, () => {
									x = view.x;
									y = view.y;
									slice = view.z;
									layout.panel = 'Image';
								})}
							ondelete={(id) => {
								saved[kind] = saved[kind].filter((view) => view.id !== id);
								compared = compared.filter((key) => key !== id);
							}}
						/>
					</div>
					{#if showData}
						<section class="card space-y-3 p-3 text-sm">
							<h2 class="font-semibold">Dataset details</h2>
							<p class="text-muted-foreground">
								Simulated DCE and VFA signals based on RIDER anatomy. Native DICOM grid: 256 × 256 ×
								16, spacing 1 × 1 × 5 mm. Research use only.
							</p>
							<p class="text-muted-foreground">
								Elapsed time is from the DICOM headers, not the nominal 4.8 s simulation interval.
								Analyze uses the nominal simulation interval with the published AIF. VFA is a
								separate series of inputs for T1 estimation; no B1 correction is applied.
							</p>
							<a class="button button-outline min-h-11" href={DCE_ORIGINAL} rel="noreferrer"
								>Download ZIP from OSF · 201 MB</a
							>
							<p class="text-xs text-muted-foreground">
								CC BY 4.0 · <a class="underline" href="https://osf.io/u7a6f/">OSIPI DCE Challenge</a
								>
								(Kazerooni et al., 2021). Derived from
								<a class="underline" href="https://doi.org/10.7937/K9/TCIA.2015.VOSN3HN1"
									>RIDER Neuro MRI</a
								>
								(Barboriak, 2015).
								<a
									class="underline"
									href={`https://github.com/OSIPI/TF6.2_DCE-DSC-MRI_Challenges/tree/${DCE_COMMIT}`}
									>Pinned DICOM source</a
								>.
							</p>
						</section>
					{/if}
				</aside>
			{/snippet}
		</WorkspaceGrid>
	{/if}
	{#if message}
		<div class="flex shrink-0 items-center gap-2 px-2 text-xs" role="status">
			{message}<button class="button button-ghost" onclick={() => (message = '')}>Dismiss</button>
		</div>
	{/if}
</main>
