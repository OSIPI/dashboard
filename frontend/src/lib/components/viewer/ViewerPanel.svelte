<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Dataset, VoxelVolume } from '$lib/ivim';
	import { GRID_LAYOUTS, gridVolumes, type GridLayout, type Display } from '$lib/workspace';
	import ViewerTile from '../ViewerTile.svelte';
	import InspectionControls from './InspectionControls.svelte';
	import type { ImageOverlay } from '$lib/analysis';
	import type { ViewerTool, PixelPoint, RoiOverlay } from '$lib/roi';
	import SpatialViewer from './SpatialViewer.svelte';
	import CineControls from './CineControls.svelte';
	import CrosshairIcon from '~icons/lucide/crosshair';
	import HandIcon from '~icons/lucide/hand';
	import ContrastIcon from '~icons/lucide/contrast';
	import ScanIcon from '~icons/lucide/scan';
	import RotateCcwIcon from '~icons/lucide/rotate-ccw';
	import GridIcon from '~icons/lucide/layout-grid';
	import BoxIcon from '~icons/lucide/box';
	import CircleHelpIcon from '~icons/lucide/circle-help';
	import XIcon from '~icons/lucide/x';
	import MouseIcon from '~icons/lucide/mouse';
	import KeyboardIcon from '~icons/lucide/keyboard';
	import InputPreferences from './InputPreferences.svelte';
	import {
		INPUT_ACTIONS,
		defaultInputPreferences,
		nextOpenVolume,
		stepIndex,
		readInputPreferences,
		shortcutKey,
		type InputAction
	} from '$lib/viewer-input';
	import { persistedPreference } from '$lib/persisted-preference.svelte';
	let {
		dataset,
		volumes,
		active = $bindable(0),
		selected,
		slice,
		x,
		y,
		display,
		overlay,
		roi,
		onroi,
		onundo,
		tiles,
		linked,
		showLink = true,
		navigationOpen = $bindable(false),
		compareMode = $bindable(false),
		onlink,
		oncompare,
		singleScan = false,
		gridLayout = $bindable('auto'),
		tool = $bindable('inspect'),
		panel,
		controls,
		comparison,
		onselect,
		onspatialselect,
		ondisplay,
		onslice,
		onvolume,
		cineContext = '',
		acquisitionReady = true,
		onreset
	}: {
		dataset: Dataset;
		volumes: VoxelVolume[];
		active: number;
		selected: number[];
		slice: number;
		x: number;
		y: number;
		display: Display;
		overlay?: ImageOverlay;
		roi?: RoiOverlay;
		onroi?: (points: PixelPoint[], slice: number, rectangle: boolean) => void;
		onundo?: () => void;
		tiles: Record<string, Display>;
		linked: boolean;
		showLink?: boolean;
		navigationOpen: boolean;
		compareMode?: boolean;
		onlink?: () => void;
		oncompare?: () => void;
		singleScan?: boolean;
		gridLayout: GridLayout;
		tool: ViewerTool;
		panel: string;
		controls: Snippet;
		comparison?: Snippet;
		onselect: (x: number, y: number) => void;
		onspatialselect: (x: number, y: number, z: number) => void;
		ondisplay: (view: Display, index: number) => void;
		onslice?: (index: number) => void;
		onvolume?: (index: number) => void;
		cineContext?: string;
		acquisitionReady?: boolean;
		onreset: () => void;
	} = $props();
	const input = persistedPreference(
		'osipy.viewer.input',
		defaultInputPreferences(),
		readInputPreferences
	);
	function selectSlice(value: number) {
		if (Number.isFinite(value))
			onspatialselect(x, y, Math.max(0, Math.min(dataset.dimensions[2] - 1, Math.round(value))));
	}
	function runAction(action: InputAction, index = active) {
		active = index;
		if (action === 'previousSlice' || action === 'nextSlice')
			selectSlice(slice + (action === 'nextSlice' ? 1 : -1));
		else if (action === 'previousVolume' || action === 'nextVolume')
			onvolume?.(stepIndex(index, action === 'nextVolume' ? 1 : -1, dataset.dimensions[3]));
		else if (action === 'reset') onreset();
		else if (action === 'zoomIn' || action === 'zoomOut') {
			const view = linked ? display : (tiles[index] ?? display);
			ondisplay(
				{
					...view,
					zoom: Math.max(1, Math.min(4, view.zoom + (action === 'zoomIn' ? 0.25 : -0.25)))
				},
				index
			);
		} else if ((action !== 'rectangle' && action !== 'freehand') || onroi) tool = action;
	}
	function shortcut(event: KeyboardEvent, index: number) {
		const key = shortcutKey(event.key);
		const action = INPUT_ACTIONS.find(([id]) => key && input.current.shortcuts[id] === key)?.[0];
		if (!action) return;
		event.preventDefault();
		event.stopPropagation();
		runAction(action, index);
	}
	let layoutMenu: HTMLDivElement;
	let layoutTrigger = $state<HTMLButtonElement>();
	let menuPosition = $state({ left: 12, top: 12, width: 340, height: 400 });
	function positionLayoutMenu() {
		if (!layoutTrigger || !layoutMenu?.matches(':popover-open')) return;
		const trigger = layoutTrigger.getBoundingClientRect();
		const width = Math.min(340, window.innerWidth - 24);
		const below = window.innerHeight - trigger.bottom - 20;
		const above = trigger.top - 20;
		const flip = below < 120 && above > below;
		const height = Math.max(0, flip ? above : below);
		const top = flip
			? Math.max(12, trigger.top - Math.min(layoutMenu.scrollHeight, height) - 8)
			: trigger.bottom + 8;
		menuPosition = {
			left: Math.max(12, Math.min(trigger.left, window.innerWidth - width - 12)),
			top,
			width,
			height
		};
	}
	const menuId = $props.id();
	let imageStage = $state<HTMLDivElement>();
	let spacePan = $state(false);
	let spatial = $state(false);
	let windowWidth = $state(0);
	let magnification = $state(0);
	let cineOpen = $state(false);
	function startSpacePan(event: KeyboardEvent) {
		if (event.defaultPrevented || event.isComposing || spatial) return;
		const target = event.target instanceof Element ? event.target : undefined;
		const imageFocused = target?.closest('[data-viewer-tile]') && imageStage?.contains(target);
		if (target?.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return;
		if (
			!imageFocused &&
			(!imageStage?.matches(':hover') ||
				target?.closest(
					'input, textarea, select, button, a, summary, [contenteditable], [role="textbox"]'
				))
		)
			return;
		if (
			onundo &&
			(event.ctrlKey || event.metaKey) &&
			event.key.toLowerCase() === 'z' &&
			!event.shiftKey
		) {
			event.preventDefault();
			onundo();
			return;
		}
		if (event.code !== 'Space' || event.altKey || event.ctrlKey || event.metaKey) return;
		event.preventDefault();
		spacePan = true;
	}
	function endSpacePan(event: KeyboardEvent) {
		if (event.code !== 'Space') return;
		if (spacePan) event.preventDefault();
		spacePan = false;
	}
	const montage = $derived(selected.length > 1);
	const grid = $derived(GRID_LAYOUTS.find((g) => g.id === gridLayout)!);
	const gridPage = $derived(
		grid.capacity ? Math.floor(Math.max(0, selected.indexOf(active)) / grid.capacity) : 0
	);
	const gridPages = $derived(
		grid.capacity ? Math.max(1, Math.ceil(selected.length / grid.capacity)) : 1
	);
	const visible = $derived(gridVolumes(selected, active, gridLayout));
</script>

<svelte:window
	bind:innerWidth={windowWidth}
	onresize={positionLayoutMenu}
	onscroll={positionLayoutMenu}
	onkeydown={startSpacePan}
	onkeyup={endSpacePan}
	onblur={() => (spacePan = false)}
	onfocusin={(event) => {
		if (
			event.target instanceof Element &&
			event.target.closest('input, textarea, select, [contenteditable]')
		)
			spacePan = false;
	}}
/>
<svelte:document
	onvisibilitychange={() => {
		if (document.hidden) spacePan = false;
	}}
/>

<section
	data-diagnostic="view"
	class="viewer-panel card @container min-h-0 min-w-0 flex-col overflow-hidden {panel === 'Image' ||
	panel === 'Controls'
		? 'flex'
		: 'hidden min-[900px]:flex'}"
	aria-label="Image viewer"
>
	<div
		class="relative flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2.5 max-[899px]:grid max-[899px]:grid-cols-[minmax(0,1fr)_auto_auto] max-[899px]:gap-1 max-[899px]:px-2 max-[899px]:py-1 {panel ===
		'Controls'
			? 'max-[899px]:hidden'
			: ''}"
	>
		{#if singleScan}<h3 class="text-xs font-semibold">Native view</h3>{:else}<div
				class="flex items-center gap-1 max-[899px]:col-start-1 max-[899px]:row-start-1"
				role="group"
				aria-label="View modes"
			>
				<button
					class="button button-ghost max-[899px]:h-11 max-[899px]:px-1"
					popovertarget={menuId}
					bind:this={layoutTrigger}
					aria-label="Choose view layout"
					onclick={() => {
						spatial = false;
						compareMode = false;
					}}
					><GridIcon class="size-4" /><span class="max-[899px]:hidden"
						>{montage ? 'Multiview' : 'Native view'}</span
					><span class="min-[900px]:hidden">View</span> ▾</button
				>
				{#if comparison}<button
						class="button button-ghost text-xs max-[899px]:h-11"
						aria-pressed={compareMode}
						onclick={() => {
							compareMode = !compareMode;
							spatial = false;
							if (compareMode) oncompare?.();
						}}>Compare<span class="max-[899px]:hidden"> fits</span></button
					>{/if}
				<button
					class="button button-ghost text-xs max-[899px]:h-11 max-[899px]:px-1"
					aria-label="3D + slices"
					aria-pressed={spatial}
					title="Open linked spatial views (overlays are shown in Native view)"
					onclick={() => {
						spatial = !spatial;
						compareMode = false;
					}}
					><BoxIcon class="size-4" aria-hidden="true" /><span class="max-[899px]:hidden"
						>3D + slices</span
					><span class="min-[900px]:hidden">3D</span></button
				>
			</div>{/if}
		{#if showLink && selected.length > 1 && !compareMode}<button
				class="button button-ghost gap-2 px-2 text-xs max-[899px]:col-span-3 max-[899px]:row-start-3 max-[899px]:h-11"
				aria-label="Link views: zoom, pan, window, level and display transforms"
				aria-pressed={linked}
				title="Link zoom, pan, window, level, rotation, flips and inversion across views. Slice and voxel stay linked."
				onclick={onlink}
				>Link views
				<span
					class="relative h-5 w-9 rounded-full transition-colors {linked
						? 'bg-selection'
						: 'bg-muted'}"
					aria-hidden="true"
					><span
						class="absolute top-0.5 size-4 rounded-full bg-white shadow-sm transition-[left] {linked
							? 'left-[18px]'
							: 'left-0.5'}"
					></span></span
				></button
			>{/if}
		<div
			class="ml-auto flex flex-wrap items-center justify-end gap-1 max-[899px]:contents max-[899px]:[&_.button]:h-11"
		>
			{#if !spatial && !compareMode}<details
					class="relative max-[899px]:col-start-2 max-[899px]:row-start-1"
				>
					<summary
						class="button button-ghost flex cursor-pointer list-none items-center px-2 [&::-webkit-details-marker]:hidden"
						aria-label="Display transforms and inspection controls">Display ▾</summary
					>
					<div
						class="absolute top-full right-0 z-30 mt-1 max-w-[calc(100vw-24px)] rounded-lg bg-card p-3 shadow-lg"
					>
						<InspectionControls
							view={linked ? display : (tiles[active] ?? display)}
							onchange={(view) => ondisplay(view, active)}
							bind:magnification
						/>
					</div>
				</details>{/if}
			{#if !spatial && !compareMode && gridPages > 1}<div
					class="flex items-center gap-1 text-xs max-[899px]:col-span-3 max-[899px]:row-start-4"
				>
					<button
						class="button button-ghost"
						aria-label="Previous grid page"
						disabled={gridPage === 0}
						onclick={() => (active = selected[(gridPage - 1) * grid.capacity])}>‹</button
					><span>{gridPage + 1}/{gridPages}</span><button
						class="button button-ghost"
						aria-label="Next grid page"
						disabled={gridPage >= gridPages - 1}
						onclick={() => (active = selected[(gridPage + 1) * grid.capacity])}>›</button
					>
				</div>{/if}
			{#if !spatial && !compareMode}<div
					class="flex items-center gap-0.5 rounded-lg border bg-muted/20 p-0.5 max-[899px]:col-span-3 max-[899px]:row-start-2 max-[899px]:justify-center [&_.button]:px-2.5 [&_.button]:text-xs max-[899px]:[&_.button]:min-w-11 max-[899px]:[&_.button]:gap-1 max-[899px]:[&_.button]:px-1"
					role="group"
					aria-label="Image tools"
				>
					<button
						class="button button-ghost"
						aria-pressed={tool === 'inspect'}
						onclick={() => (tool = 'inspect')}
						><CrosshairIcon class="size-4" /><span class="max-[899px]:sr-only">Voxel</span></button
					>
					<button
						class="button button-ghost"
						aria-pressed={tool === 'pan'}
						title="Pan tool. Hold Space over an image to pan temporarily."
						onclick={() => (tool = 'pan')}
						><HandIcon class="size-4" /><span class="max-[899px]:sr-only">Pan</span></button
					>
					<button
						class="button button-ghost max-[899px]:min-w-11"
						aria-label="Window and level tool"
						aria-pressed={tool === 'window'}
						title="Drag right to widen the window, up to raise the level. Numeric controls are in Display."
						onclick={() => (tool = 'window')}
						><ContrastIcon class="size-4" /><span class="max-[899px]:sr-only">W/L</span></button
					>
					<button
						class="button button-ghost max-[899px]:min-w-11"
						aria-label="Regional window tool"
						aria-pressed={tool === 'window-region'}
						title="Draw a temporary rectangle: 2–98% of scaled native values, without changing analysis ROIs."
						onclick={() => (tool = 'window-region')}
						><ScanIcon class="size-4" /><span class="max-[899px]:sr-only">Region</span></button
					>
					<button class="button button-ghost" onclick={onreset}
						><RotateCcwIcon class="size-4" /><span class="max-[899px]:sr-only">Reset</span></button
					>
					<button
						class="button button-ghost"
						aria-pressed={tool === 'slice'}
						title="Drag vertically to step through native slices. Arrow keys still select a voxel."
						onclick={() => (tool = 'slice')}
						><MouseIcon class="hidden size-4 max-[899px]:block" /><span class="max-[899px]:sr-only"
							>Slice</span
						></button
					>
				</div>{/if}
			<details
				class="relative text-xs max-[899px]:col-start-3 max-[899px]:row-start-1"
				bind:open={navigationOpen}
			>
				<summary
					class="button button-ghost flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground hover:text-foreground max-[899px]:h-11 [&::-webkit-details-marker]:hidden"
					aria-label="View navigation shortcuts"
					title="View navigation shortcuts"
					><CircleHelpIcon class="size-4" aria-hidden="true" /></summary
				>
				<div
					class="fixed inset-3 z-50 overflow-auto rounded-md border bg-background p-3 text-left leading-5 text-foreground shadow-lg min-[900px]:absolute min-[900px]:inset-auto min-[900px]:right-0 min-[900px]:mt-2 min-[900px]:max-h-[min(70dvh,24rem)] min-[900px]:w-[min(22rem,calc(100vw-2rem))]"
				>
					<div class="mb-2 flex items-center justify-between gap-2 font-semibold">
						<span>Navigate the image</span>
						<button
							class="button button-ghost h-9 px-2 max-[899px]:h-11"
							aria-label="Close navigation shortcuts"
							onclick={() => (navigationOpen = false)}><XIcon class="size-4" /></button
						>
					</div>
					<ul
						class="space-y-2 text-muted-foreground [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0"
					>
						<li class="flex gap-2">
							<MouseIcon aria-hidden="true" /><span
								><strong class="text-foreground">Scroll</strong> · {input.current.wheel === 'zoom'
									? 'Zoom at pointer (1–4×)'
									: 'Step through slices'}</span
							>
						</li>
						{#if onvolume}<li class="flex gap-2">
								<MouseIcon aria-hidden="true" /><span
									><kbd>Ctrl</kbd>/<kbd>⌘</kbd> + scroll · Step through volumes; stops at the first and
									last</span
								>
							</li>{/if}
						<li class="flex gap-2">
							<HandIcon aria-hidden="true" /><span><kbd>Space</kbd> + drag · Pan temporarily</span>
						</li>
						<li class="flex gap-2">
							<ContrastIcon aria-hidden="true" /><span
								><strong class="text-foreground">W/L</strong> · Drag right to widen, up to raise level.
								Display has numeric controls and reset.</span
							>
						</li>
						<li class="flex gap-2">
							<ScanIcon aria-hidden="true" /><span
								><strong class="text-foreground">Region</strong> · Draw a temporary rectangle for slice-local
								2–98% windowing. Escape cancels; analysis ROIs are unchanged.</span
							>
						</li>
						<li class="flex gap-2">
							<KeyboardIcon aria-hidden="true" /><span
								><kbd>Arrow keys</kbd> · {tool === 'pan'
									? 'Pan the focused image'
									: tool === 'window' || tool === 'window-region'
										? 'Use Display numeric controls for windowing'
										: 'Move the selected voxel'}</span
							>
						</li>
						<li class="flex gap-2">
							<CrosshairIcon aria-hidden="true" /><span
								><strong class="text-foreground">Click</strong> · Inspect a voxel</span
							>
						</li>
						<li class="flex gap-2">
							<KeyboardIcon aria-hidden="true" /><span
								><kbd>Shift</kbd> + scroll · Move through a multiview grid</span
							>
						</li>
						<li class="flex gap-2">
							<RotateCcwIcon aria-hidden="true" /><span
								><strong class="text-foreground">Reset</strong> · Restore zoom, pan and windowing</span
							>
						</li>
					</ul>
					<div
						role="group"
						aria-label="Keyboard accessible navigation"
						class="mt-3 flex flex-wrap gap-1"
					>
						{#each INPUT_ACTIONS.filter(([id]) => !['inspect', 'pan', 'slice'].includes(id) && (onroi || !['rectangle', 'freehand'].includes(id)) && (onvolume || !['previousVolume', 'nextVolume'].includes(id))) as [id, label] (id)}
							<button class="button button-outline min-h-11" onclick={() => runAction(id)}
								>{label}</button
							>
						{/each}
					</div>
					<InputPreferences bind:value={input.current} />
					<p class="mt-3 border-t pt-2 text-muted-foreground">
						{showLink
							? 'Slice and voxel stay linked.'
							: 'Scan navigation links only with a verified physical-position match.'}
						{showLink &&
							(linked
								? ' Display applies to all linked views.'
								: ` Display applies to volume ${active + 1}.`)}
						Native indices · {dataset.axisCodes.join(' / ')} · Display transforms never change source
						voxels.
					</p>
				</div>
			</details>
		</div>
	</div>
	{#if onslice && onvolume && !spatial && !compareMode}
		<button
			class="button button-ghost shrink-0 rounded-none border-b text-xs min-[900px]:hidden {panel ===
			'Controls'
				? 'hidden'
				: ''}"
			aria-expanded={cineOpen}
			onclick={() => (cineOpen = !cineOpen)}>Cine playback {cineOpen ? '▴' : '▾'}</button
		>
		<div class="shrink-0 {panel === 'Controls' ? 'max-[899px]:hidden' : ''}">
			<div class={!cineOpen ? 'max-[899px]:hidden' : ''}>
				<CineControls
					{dataset}
					context={cineContext}
					{acquisitionReady}
					enabled={windowWidth >= 900 || (panel === 'Image' && cineOpen)}
					{slice}
					{active}
					{onslice}
					{onvolume}
				/>
			</div>
		</div>
	{/if}
	{#if compareMode && comparison}
		{@render comparison()}
	{:else if spatial}
		<div
			class="min-h-0 flex-1 flex-col {panel === 'Controls' ? 'hidden min-[900px]:flex' : 'flex'}"
		>
			<svelte:boundary>
				<SpatialViewer
					{dataset}
					volume={volumes[active]}
					{active}
					voxel={[x, y, slice]}
					display={linked ? display : (tiles[active] ?? display)}
					onselect={onspatialselect}
				/>
				{#snippet failed(error)}
					<p role="alert" class="overflow-auto p-4 text-sm">
						{error instanceof Error ? error.message : 'Spatial viewing is unavailable.'} Use Native view
						to continue inspecting acquired slices.
					</p>
				{/snippet}
			</svelte:boundary>
		</div>
	{:else}
		<div
			bind:this={imageStage}
			class="image-stage min-h-0 flex-1 bg-[#080808] text-[#e0e0e0] {panel === 'Controls'
				? 'hidden min-[900px]:grid'
				: 'grid'} {montage && grid.capacity
				? 'auto-rows-[minmax(0,1fr)] grid-cols-[repeat(var(--grid-columns),minmax(0,1fr))] grid-rows-[repeat(var(--grid-rows),minmax(0,1fr))] gap-1 overflow-hidden'
				: montage
					? 'auto-rows-[minmax(190px,1fr)] grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-1 overflow-auto'
					: 'overflow-auto'}"
			style:--grid-columns={grid.columns}
			style:--grid-rows={grid.rows}
		>
			{#each visible as index (index)}<div class="min-h-0 min-w-0">
					<ViewerTile
						{roi}
						{onroi}
						{overlay}
						volume={volumes[index]}
						{dataset}
						{index}
						{slice}
						{x}
						{y}
						{tool}
						wheel={input.current.wheel}
						dragBinding={input.current.drag}
						onslice={selectSlice}
						onvolumestep={onvolume
							? (delta) => {
									active = index;
									const next = nextOpenVolume(index, delta, dataset.dimensions[3], selected);
									if (next !== index) onvolume?.(next);
								}
							: undefined}
						onshortcut={(event) => shortcut(event, index)}
						linkedViews={linked && showLink}
						magnification={index === active ? magnification : 0}
						temporaryPan={spacePan}
						active={montage && index === active}
						scrollable={montage}
						view={linked ? display : (tiles[index] ?? display)}
						onactivate={() => (active = index)}
						{onselect}
						onview={(v) => ondisplay(v, index)}
						onlayout={() => {
							if (!singleScan) layoutMenu.showPopover();
						}}
					/>
				</div>{/each}
		</div>
	{/if}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		class="viewer-controls @container min-h-0 flex-[0_1_auto] space-y-2 overflow-auto overscroll-contain border-t p-3 max-[899px]:flex-1 {spatial
			? 'min-[900px]:max-h-[25%]'
			: 'min-[900px]:max-h-[35%]'} {panel === 'Image' ? 'hidden min-[900px]:block' : ''}"
		tabindex="0"
		role="region"
		aria-label="Image controls"
	>
		{@render controls()}
	</div>
</section>

<div
	id={menuId}
	bind:this={layoutMenu}
	popover="auto"
	ontoggle={positionLayoutMenu}
	style:left="{menuPosition.left}px"
	style:top="{menuPosition.top}px"
	style:width="{menuPosition.width}px"
	style:max-height="{menuPosition.height}px"
	class="fixed inset-auto m-0 overflow-auto rounded-xl border bg-card p-4 text-foreground shadow-[0_8px_32px_#0005]"
	aria-label="View layout"
>
	<h2 class="mb-3 text-sm font-semibold">Arrange selected volumes</h2>
	<div class="grid grid-cols-2 gap-2">
		{#each GRID_LAYOUTS as option (option.id)}
			<button
				class="grid gap-2 rounded-lg border p-2.5 text-left text-xs aria-pressed:border-selection aria-pressed:bg-selection-surface aria-pressed:text-selection"
				aria-pressed={gridLayout === option.id}
				onclick={() => {
					gridLayout = option.id;
					layoutMenu.hidePopover();
				}}
			>
				<span
					class="grid h-[42px] gap-[3px]"
					style:grid-template-columns="repeat({option.columns},1fr)"
					aria-hidden="true"
					>{#each [...Array(option.columns * option.rows).keys()] as i (i)}<span
							class="rounded-xs border border-current opacity-70"
						></span>{/each}</span
				><span>{option.label}</span>
			</button>
		{/each}
	</div>
	<p class="mt-3 text-xs text-muted-foreground">
		Automatic shows all selections together. Fixed grids page through additional volumes. Slice and
		voxel stay linked.
	</p>
</div>
