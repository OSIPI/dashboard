<script lang="ts">
	import { onMount } from 'svelte';
	import type { LocalDicomImage, LocalDicomResponse } from '$lib/imports/local-dicom';
	import NumericControl from '$lib/components/NumericControl.svelte';

	let { files, name }: { files: File[]; name: string } = $props();
	let worker: Worker;
	let canvas = $state<HTMLCanvasElement>();
	let image = $state.raw<LocalDicomImage>();
	let count = $state(0);
	let index = $state(0);
	let location = $state(0);
	let center = $state(0);
	let width = $state(1);
	let busy = $state('Checking the DICOM stack…');
	let error = $state('');
	let renderError = $state('');
	let requestId = 0;

	function resetWindow(next: LocalDicomImage) {
		const range = next.maximum - next.minimum;
		center = next.window?.center ?? next.minimum + range / 2;
		width = next.window?.width ?? Math.max(1, range + 1);
	}

	function openSlice(next: number) {
		if (!Number.isSafeInteger(next) || next < 0 || next >= count) return;
		busy = 'Decoding slice…';
		error = '';
		worker.postMessage({ type: 'slice', index: next, requestId: ++requestId });
	}

	onMount(() => {
		try {
			worker = new Worker(new URL('../../imports/local-dicom.worker.ts', import.meta.url), {
				type: 'module'
			});
			worker.onmessage = ({ data }: MessageEvent<LocalDicomResponse>) => {
				if ('requestId' in data && data.requestId !== undefined && data.requestId !== requestId)
					return;
				if (data.type === 'progress') {
					busy = `Checking DICOM files · ${data.completed} of ${data.total}`;
				} else if (data.type === 'ready') {
					count = data.count;
					openSlice(Math.floor(count / 2));
				} else if (data.type === 'image') {
					if (!image) resetWindow(data.image);
					image = data.image;
					index = data.index;
					location = data.location;
					busy = '';
				} else {
					error = data.message;
					busy = '';
				}
			};
			worker.onerror = () => {
				error = 'The DICOM worker stopped. Close the preview and try opening it again.';
				busy = '';
				count = 0;
			};
			worker.postMessage({ type: 'open', files });
		} catch {
			error = 'The browser could not start the local DICOM preview.';
			busy = '';
		}
		return () => worker?.terminate();
	});

	$effect(() => {
		if (!canvas || !image) return;
		const { columns, rows, samples, invert } = image;
		const level = center - 0.5;
		const span = width - 1;
		try {
			const context = canvas.getContext('2d');
			if (!context) throw new Error();
			const pixels = context.createImageData(columns, rows);
			for (let i = 0; i < samples.length; i++) {
				const value = samples[i];
				const ratio = span === 0 ? Number(value > level) : (value - level) / span + 0.5;
				const gray = Math.max(0, Math.min(1, ratio)) * 255;
				const offset = i * 4;
				pixels.data[offset] =
					pixels.data[offset + 1] =
					pixels.data[offset + 2] =
						invert ? 255 - gray : gray;
				pixels.data[offset + 3] = 255;
			}
			context.putImageData(pixels, 0, 0);
			renderError = '';
		} catch {
			renderError = 'This browser could not render a canvas at the DICOM image dimensions.';
		}
	});
</script>

<section class="space-y-4 p-4 sm:p-5" aria-label="Local DICOM preview">
	<div class="space-y-1">
		<h3 class="text-lg font-semibold [overflow-wrap:anywhere]">{name}</h3>
		<p class="text-sm text-muted-foreground">
			Native DICOM slices · Viewing only · Not saved or uploaded
		</p>
	</div>
	{#if busy}<p class="text-sm text-muted-foreground" role="status">{busy}</p>{/if}
	{#if error || renderError}<p class="text-sm text-destructive" role="alert">
			{error || renderError}
		</p>{/if}
	{#if image}
		{@const aspect = (image.columns * image.spacing[1]) / (image.rows * image.spacing[0])}
		<div class="grid place-items-center overflow-hidden rounded-lg bg-black p-2">
			<div class="w-full" style:aspect-ratio={aspect} style:max-width={`calc(55dvh * ${aspect})`}>
				<canvas
					bind:this={canvas}
					width={image.columns}
					height={image.rows}
					class="block size-full [image-rendering:pixelated]"
					aria-label={`Native DICOM slice ${index + 1} of ${count}`}
					>Native DICOM slice {index + 1} of {count}</canvas
				>
			</div>
		</div>
		<p class="text-xs text-muted-foreground">
			{image.columns} × {image.rows} pixels · Stack position {location.toFixed(2)} mm · {image.syntax}
		</p>
		{#if count > 1}
			<fieldset class="flex flex-wrap items-center gap-2" disabled={!!busy}>
				<legend class="sr-only">Navigate DICOM slices</legend>
				<button
					class="button button-outline min-h-11"
					disabled={index === 0}
					onclick={() => openSlice(index - 1)}>Previous slice</button
				>
				<NumericControl
					label="Slice"
					value={index + 1}
					min={1}
					max={count}
					kind="slider"
					onchange={(value) => openSlice(value - 1)}
				/>
				<button
					class="button button-outline min-h-11"
					disabled={index === count - 1}
					onclick={() => openSlice(index + 1)}>Next slice</button
				>
			</fieldset>
		{/if}
		<div class="grid gap-3 sm:grid-cols-2">
			<label class="grid gap-1 text-sm">
				Window center
				<input
					class="input min-h-11"
					type="number"
					step="any"
					value={center}
					onchange={(event) => {
						const value = event.currentTarget.valueAsNumber;
						if (Number.isFinite(value)) center = value;
						event.currentTarget.value = String(center);
					}}
				/>
			</label>
			<label class="grid gap-1 text-sm">
				Window width
				<input
					class="input min-h-11"
					type="number"
					min="1"
					step="any"
					value={width}
					onchange={(event) => {
						const value = event.currentTarget.valueAsNumber;
						if (Number.isFinite(value) && value >= 1) width = value;
						event.currentTarget.value = String(width);
					}}
				/>
			</label>
		</div>
		<button class="button button-outline min-h-11" onclick={() => image && resetWindow(image)}
			>Reset window from slice</button
		>
	{/if}
</section>
