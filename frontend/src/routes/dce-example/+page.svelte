<script lang="ts">
	import { onDestroy } from 'svelte';
	import { resolve } from '$app/paths';
	import Header from '$lib/components/ui/Header.svelte';
	import { DCE_COMMIT, DCE_ORIGINAL, DCE_VFA } from '$lib/imports/dce-catalog';
	import { loadDceVolume, type DceRequest, type DceVolume } from '$lib/imports/dce-demo';

	let volume = $state.raw<DceVolume>();
	let selection = $state<DceRequest>({ kind: 'dynamic', index: 0 });
	let slice = $state(7);
	let low = $state(0),
		high = $state(1000);
	let busy = $state(false),
		completed = $state(0),
		error = $state('');
	let canvas: HTMLCanvasElement;
	let controller: AbortController | undefined;
	const cache = new Map<string, DceVolume>();
	const key = (request: DceRequest) => `${request.kind}:${request.index}`;
	const label = $derived(
		selection.kind === 'dynamic'
			? `Timepoint ${selection.index + 1} of 65`
			: `VFA input · ${DCE_VFA[selection.index].angle}°`
	);

	onDestroy(() => {
		controller?.abort();
		cache.clear();
	});

	async function open(request: DceRequest) {
		controller?.abort();
		const active = new AbortController();
		controller = active;
		busy = true;
		error = '';
		completed = 0;
		try {
			let next = cache.get(key(request));
			if (!next) {
				next = await loadDceVolume(request, active.signal, (count) => {
					completed = count;
				});
				if (active.signal.aborted) return;
				// FIFO cache capped at three 4 MiB volumes; nothing is persisted.
				if (cache.size >= 3) cache.delete(cache.keys().next().value!);
				cache.set(key(request), next);
			}
			volume = next;
			selection = request;
			if (high <= low || cache.size === 1) {
				low = next.minimum;
				high = Math.max(low + 1, next.maximum);
			}
		} catch (cause) {
			if (!active.signal.aborted)
				error = cause instanceof Error ? cause.message : 'DCE loading failed.';
		} finally {
			if (controller === active) {
				busy = false;
				controller = undefined;
			}
		}
	}

	function cancel() {
		controller?.abort();
		busy = false;
	}

	$effect(() => {
		if (!canvas) return;
		const context = canvas.getContext('2d');
		if (!context) {
			error = 'This browser cannot create a 2D image canvas.';
			return;
		}
		context.clearRect(0, 0, 256, 256);
		if (!volume) return;
		const pixels = context.createImageData(256, 256);
		const start = slice * 256 * 256;
		const width = Number.isFinite(high - low) && high > low ? high - low : 1;
		for (let i = 0; i < 256 * 256; i++) {
			const gray = Math.round(
				Math.max(0, Math.min(1, (volume.samples[start + i] - low) / width)) * 255
			);
			pixels.data[i * 4] = gray;
			pixels.data[i * 4 + 1] = gray;
			pixels.data[i * 4 + 2] = gray;
			pixels.data[i * 4 + 3] = 255;
		}
		context.putImageData(pixels, 0, 0);
	});
</script>

<svelte:head>
	<title>Synthetic DCE example | OSIPY</title>
	<meta
		name="description"
		content="Explore OSIPI synthetic P1 visit 1 DCE and VFA images directly from the official public source. No fitting or uploads."
	/>
</svelte:head>

<Header>
	<span class="text-sm font-semibold">Synthetic DCE example</span>
	<a class="button button-outline ml-auto" href={resolve('/')}>Local datasets</a>
</Header>
<main class="min-h-0 flex-1 overflow-auto overscroll-contain p-4 sm:p-6">
	<div class="mx-auto max-w-6xl space-y-4">
		<div class="flex flex-wrap items-start justify-between gap-4">
			<div>
				<h1 class="text-xl font-semibold">OSIPI synthetic P1 · Visit 1</h1>
				<p class="mt-2 max-w-2xl text-sm text-muted-foreground">
					Digital reference object based on RIDER anatomy. DCE and VFA signals are simulated, not
					acquired clinical perfusion. Native images only; no parameter maps or fitting.
				</p>
			</div>
			<a class="button button-outline min-h-11" href={DCE_ORIGINAL} rel="noreferrer">
				Download original ZIP from OSF · 201 MB
			</a>
		</div>

		{#if error}
			<div
				class="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm"
				role="alert"
			>
				<p>{error}</p>
				<p class="mt-2">
					The previous image, if any, is unchanged. Check internet access to
					raw.githubusercontent.com, then retry. No proxy or alternate host is used.
				</p>
				<button
					class="button button-outline mt-3 min-h-11"
					disabled={busy}
					onclick={() => open(selection)}>Retry displayed selection</button
				>
			</div>
		{/if}

		<div class="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
			<section class="min-w-0 rounded-lg border bg-card p-4" aria-label="DCE image">
				<div class="mb-3 flex flex-wrap items-center justify-between gap-3">
					<h2 class="text-sm font-semibold">{volume ? label : 'Open the public example'}</h2>
					{#if volume}
						<span class="text-xs text-muted-foreground">
							{volume.elapsedSeconds === null
								? 'T1 mapping input'
								: `${volume.elapsedSeconds.toFixed(3)} s · header elapsed`}
						</span>
					{/if}
				</div>
				{#if !volume}
					<div
						class="flex aspect-square flex-col items-center justify-center gap-4 rounded-lg bg-secondary p-6 text-center"
					>
						<p class="max-w-sm text-sm text-muted-foreground">
							Load 16 original DICOM slices, about 2.1 MB, directly from the official OSIPI GitHub
							repository.
						</p>
						<button
							class="button min-h-11"
							disabled={busy}
							onclick={() => open({ kind: 'dynamic', index: 0 })}>Open synthetic DCE example</button
						>
					</div>
				{/if}
				<canvas
					bind:this={canvas}
					width="256"
					height="256"
					class={volume ? 'mx-auto aspect-square w-full max-w-xl bg-black' : 'hidden'}
					aria-label={`${label}, native slice ${slice + 1} of 16. DICOM row order with no reorientation.`}
					>Native MRI image. Use the acquisition and slice controls to navigate.</canvas
				>
				{#if busy}
					<div class="mt-4 flex flex-wrap items-center gap-3" role="status">
						<span class="text-sm">Loading and verifying volume · {completed}/16 slices</span>
						<progress class="h-2 w-24" value={completed} max="16" aria-label="Downloaded slices"
						></progress>
						<button class="button button-outline min-h-11" onclick={cancel}>Cancel</button>
					</div>
				{/if}
				{#if volume}
					<p class="mt-3 text-xs text-muted-foreground">
						256 × 256 × 16 · 1 × 1 × 5 mm · native DICOM rows and columns, no reorientation. Slice
						position: {(volume.originLps[2] + slice * 5).toFixed(3)} mm LPS z.
					</p>
				{/if}
			</section>

			<section class="min-w-0 space-y-4 rounded-lg border bg-card p-4" aria-label="Image controls">
				<h2 class="text-sm font-semibold">Acquisition and display</h2>
				<label class="block text-sm" for="dce-acquisition">Acquisition</label>
				<select
					id="dce-acquisition"
					class="input min-h-11 w-full"
					disabled={busy || !volume}
					value={selection.kind}
					onchange={(event) => {
						const kind = event.currentTarget.value === 'vfa' ? 'vfa' : 'dynamic';
						event.currentTarget.value = selection.kind;
						void open({ kind, index: 0 });
					}}
				>
					<option value="dynamic">DCE time series · 65 timepoints</option>
					<option value="vfa">VFA inputs for T1 mapping · 6 flip angles</option>
				</select>
				{#if selection.kind === 'dynamic'}
					<label class="block text-sm" for="dce-timepoint"
						>Timepoint · {selection.index + 1} / 65</label
					>
					<input
						id="dce-timepoint"
						class="min-h-11 w-full accent-selection"
						type="range"
						min="0"
						max="64"
						step="1"
						value={selection.index}
						disabled={busy || !volume}
						onchange={(event) => {
							const index = Number(event.currentTarget.value);
							event.currentTarget.value = String(selection.index);
							void open({ kind: 'dynamic', index });
						}}
					/>
					<div class="flex flex-wrap gap-3">
						<button
							class="button button-outline min-h-11"
							disabled={busy || !volume || selection.index === 0}
							onclick={() => open({ kind: 'dynamic', index: selection.index - 1 })}
							>Previous timepoint</button
						>
						<button
							class="button button-outline min-h-11"
							disabled={busy || !volume || selection.index === 64}
							onclick={() => open({ kind: 'dynamic', index: selection.index + 1 })}
							>Next timepoint</button
						>
					</div>
				{:else}
					<label class="block text-sm" for="dce-flip">Flip angle input</label>
					<select
						id="dce-flip"
						class="input min-h-11 w-full"
						disabled={busy || !volume}
						value={selection.index}
						onchange={(event) => {
							const index = Number(event.currentTarget.value);
							event.currentTarget.value = String(selection.index);
							void open({ kind: 'vfa', index });
						}}
					>
						{#each DCE_VFA as input, index}<option value={index}>{input.angle}°</option>{/each}
					</select>
				{/if}
				<label class="block text-sm" for="dce-slice">Native slice · {slice + 1} / 16</label>
				<input
					id="dce-slice"
					class="min-h-11 w-full accent-selection"
					type="range"
					min="0"
					max="15"
					step="1"
					bind:value={slice}
					disabled={!volume}
				/>
				<div class="grid grid-cols-2 gap-3">
					<label class="text-sm"
						>Window minimum
						<input
							class="input mt-2 min-h-11 w-full"
							type="number"
							bind:value={low}
							disabled={!volume}
						/>
					</label>
					<label class="text-sm"
						>Window maximum
						<input
							class="input mt-2 min-h-11 w-full"
							type="number"
							bind:value={high}
							disabled={!volume}
						/>
					</label>
				</div>
				{#if !Number.isFinite(low) || !Number.isFinite(high) || high <= low}
					<p class="text-xs text-destructive" role="status">
						Enter finite window limits with maximum greater than minimum.
					</p>
				{/if}
				{#if volume}
					<button
						class="button button-outline min-h-11"
						onclick={() => {
							low = volume!.minimum;
							high = Math.max(low + 1, volume!.maximum);
						}}>Reset window to volume range</button
					>
					<p class="text-xs text-muted-foreground">
						Header QA passed: 16 consistent slices, pixel encoding, geometry and acquisition order.
						TR {volume.trMs} ms · TE {volume.teMs} ms · flip {volume.flipAngle}°. Display windowing
						does not change source signal.
					</p>
				{/if}
			</section>
		</div>
		<section class="rounded-lg border bg-card p-4 text-sm">
			<h2 class="font-semibold">Timing and T1 provenance</h2>
			<p class="mt-2 text-muted-foreground">
				Timepoint labels use DICOM AcquisitionTime relative to the first volume: 0 to 304.752521 s,
				with approximately 4.762 s between headers. The challenge documents a nominal 4.8 s
				simulation interval; these are different clocks. Header elapsed time is for browsing, not a
				substituted pharmacokinetic time axis. VFA images are separate flip angle inputs, not
				timepoints.
			</p>
			<p class="mt-3 text-muted-foreground">
				Six synthetic VFA stacks are available for inspection at 5°, 10°, 15°, 20°, 25° and 30° (TR
				4.43 ms, TE 2.1 ms). No B1 map was identified. No T1 estimation, B1 correction, AIF fitting
				or Ktrans calculation is performed. Supplied R10 and AIF in the challenge repository are
				reference inputs, not computed results from this viewer.
			</p>
		</section>
		<details class="rounded-lg border bg-card p-4 text-sm">
			<summary class="cursor-pointer font-semibold">Source, attribution and loading limits</summary>
			<div class="mt-3 space-y-3 break-words text-muted-foreground">
				<p>
					CC BY 4.0 · Kazerooni, Shalom, Ahmed, van der Heijden, Zhao, Kim and Sourbron (2021),
					OSIPI DCE Challenge. Derived from RIDER Neuro MRI, Barboriak (2015), TCIA. Retain the
					challenge publication and repository citations when reusing the data.
				</p>
				<p>
					<a class="underline" href="https://osf.io/u7a6f/" rel="noreferrer"
						>Challenge and license</a
					>
					·
					<a class="underline" href="https://osf.io/download/qagc3/" rel="noreferrer">Guidelines</a>
					·
					<a class="underline" href="https://doi.org/10.7937/K9/TCIA.2015.VOSN3HN1" rel="noreferrer"
						>RIDER provenance</a
					>
					·
					<a
						class="underline"
						href={`https://github.com/OSIPI/TF6.2_DCE-DSC-MRI_Challenges/tree/${DCE_COMMIT}`}
						rel="noreferrer">Pinned official source</a
					>
				</p>
				<p>
					Original ZIP: 200,646,930 bytes; SHA256
					fa05af5208b75976918910f2ab2ceb134cd7decb13cc704a261cdd15de98c093. The OSF link downloads
					the original archive; it is not the in-app loading transport.
				</p>
				<p>
					The viewer fetches only the requested volume from raw.githubusercontent.com at commit {DCE_COMMIT},
					verifies its pinned SHA256 before decoding, and retains at most three decoded volumes (12
					MiB) in memory. Four requests at once, 140 KB maximum per DICOM, 30 s timeout per request.
					No ZIP extraction, bulk study download, uploads, local archive dependency, persistent scan
					storage or new proxy. Opening every dynamic timepoint transfers about 138 MB.
					Public-source availability and browser/network restrictions still apply.
				</p>
				<p>Research use only. Not for diagnosis.</p>
			</div>
		</details>
	</div>
</main>
