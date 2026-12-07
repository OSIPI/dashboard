import { AnalysisClient } from './analysis-client.svelte';
import { SvelteDate, SvelteSet } from 'svelte/reactivity';
import { fitCurveAtVoxel, predictIvim } from './analysis';
import type { Catalog, FitConfig, FitJob, FitResult, VoxelFit } from './analysis';
import type { Dataset, VoxelVolume } from './ivim';
import { voxelIndex } from './ivim';
import {
	diagnostic,
	diagnosticChoice,
	diagnosticDataset,
	diagnosticError,
	diagnosticOperation
} from './diagnostics';
import {
	IVIM_MODELS,
	IVIM_METHODS,
	OSIPY_VERSION,
	PYODIDE_VERSION,
	validateBrowserIvimRequest,
	validateBrowserIvimResult,
	type BrowserIvimRequest,
	type BrowserIvimResult,
	type BrowserIvimWorkerResponse
} from './browser-ivim';

const statusCodes = {
	'0': 'not selected',
	'1': 'post fit quality passed · convergence unavailable',
	'2': 'unavailable or failed quality checks'
};
// Bound uninterrupted UI-thread work, not the total number of voxels.
const MAP_CHUNK = 65_536;
const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const browserCatalog: Catalog = {
	osipyVersion: OSIPY_VERSION,
	library: [{ technique: 'IVIM', groups: [{ label: 'Models', methods: [...IVIM_MODELS] }] }],
	models: IVIM_MODELS.map((id) => ({
		id,
		label: id === 'biexponential' ? 'Biexponential IVIM' : 'Simplified IVIM',
		parameters: (id === 'biexponential' ? ['D', 'D*', 'f', 'S0'] : ['D', 'f', 'S0']).map(
			(name) => ({
				name,
				unit: name.startsWith('D') ? 'mm²/s' : name === 'S0' ? 'a.u.' : '',
				bounds: [null, null] as [null, null]
			})
		),
		fitterStrategies: [...IVIM_METHODS],
		reference: 'Published OSIPY · Pyodide browser worker'
	})),
	defaults: { model: 'biexponential', method: 'segmented', bThreshold: 200 },
	statusCodes
};

export class BrowserAnalysisClient extends AnalysisClient {
	override readonly engine = 'browser' as const;
	private worker?: Worker;
	private sequence = 0;
	private epoch = 0;
	private rejectPending?: (reason: Error) => void;
	private trace?: ReturnType<typeof diagnosticOperation>;
	private loggedReady = false;

	override async connect() {
		this.catalog = browserCatalog;
		this.stage = 'Ready · browser fitting';
		this.error = '';
	}

	private fit(request: BrowserIvimRequest): Promise<BrowserIvimResult> {
		if (!this.worker)
			// Vite requires this literal URL constructor to bundle the worker.
			// eslint-disable-next-line svelte/prefer-svelte-reactivity
			this.worker = new Worker(new URL('./browser-ivim.worker.ts', import.meta.url), {
				type: 'module'
			});
		const worker = this.worker,
			jobId = ++this.sequence;
		return new Promise<BrowserIvimResult>((resolve, reject) => {
			this.rejectPending = reject;
			worker.onerror = () =>
				reject(
					new Error('The browser Python worker failed. Cancel and retry, or use local Python.')
				);
			worker.onmessage = (event: MessageEvent<BrowserIvimWorkerResponse>) => {
				if (event.data.jobId !== jobId) return;
				if (event.data.phase === 'ready') {
					this.stage = 'Fitting in browser';
					if (!this.loggedReady) {
						this.loggedReady = true;
						this.trace?.stage('ready');
					}
				} else if (event.data.phase === 'error') reject(new Error(event.data.error));
				else {
					try {
						resolve(validateBrowserIvimResult(event.data.result, request.signal.length));
					} catch (error) {
						reject(error);
					}
				}
			};
			worker.postMessage({ jobId, request });
		}).finally(() => {
			if (this.sequence === jobId) this.rejectPending = undefined;
		});
	}

	override async start(
		dataset: Dataset,
		volumes: VoxelVolume[],
		config: FitConfig,
		scope: 'voxel' | 'roi' | 'dataset',
		indices: number[]
	) {
		if (this.busy) return;
		this.loggedReady = false;
		const trace = diagnosticOperation('browser-fit', {
			model: diagnosticChoice(config.model),
			method: diagnosticChoice(config.method),
			dataset: diagnosticDataset(dataset),
			engine: 'browser',
			scope: scope === 'voxel' ? 'voxel-scope' : scope,
			bytes: dataset.byteLength,
			volumes: volumes.length
		});
		this.trace = trace;
		this.error = '';
		const count = dataset.dimensions.slice(0, 3).reduce((a, b) => a * b, 1);
		// Traverse the whole grid by index instead of allocating a second copy of its indices.
		const selected = scope === 'dataset' ? undefined : [...new SvelteSet(indices)];
		const selectedCount = selected?.length ?? count;
		try {
			if (
				!Number.isSafeInteger(count) ||
				count <= 0 ||
				!selectedCount ||
				selected?.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= count)
			)
				throw new Error('Select at least one in-bounds voxel for browser fitting.');
			if (volumes.length !== dataset.bValues.length || volumes.some((v) => v.length !== count))
				throw new Error('Scan samples do not match the dataset geometry.');
			validateBrowserIvimRequest(
				{
					...config,
					model: config.model as BrowserIvimRequest['model'],
					method: config.method as BrowserIvimRequest['method'],
					bValues: dataset.bValues,
					signal: dataset.bValues.map(() => 1)
				},
				Infinity
			);
		} catch (error) {
			trace.end('rejected', { category: 'validation' });
			this.error = error instanceof Error ? error.message : 'Invalid browser fit';
			return;
		}

		const epoch = ++this.epoch;
		const job: FitJob = {
			id: `browser-${crypto.randomUUID()}`,
			datasetId: dataset.sha256,
			sourceHash: dataset.sha256,
			state: 'running',
			progress: 0,
			scope,
			config: { ...config, bThreshold: config.method === 'full' ? 0 : config.bThreshold },
			startedAt: new SvelteDate().toISOString()
		};
		this.runs = [...this.runs, job];
		this.selected = job.id;
		this.busy = true;
		this.stage = this.worker ? 'Fitting in browser' : 'Downloading browser Python and OSIPY…';
		trace.stage(this.worker ? 'ready' : 'read', { selectedVoxels: selectedCount });
		const started = performance.now();
		const descriptors = browserCatalog.models.find((m) => m.id === config.model)!.parameters;
		const mapDescriptors = [
			...descriptors,
			{ name: 'R2', unit: '' },
			{ name: 'Valid', unit: 'mask' },
			{ name: 'Status', unit: 'code' }
		];
		const maps: Record<string, Float32Array> = {};
		const errors: string[] = [];
		let valid = 0,
			computeMs = 0,
			pythonVersion = '';
		let lastUpdate = started;
		try {
			this.stage = 'Preparing browser parameter maps…';
			await yieldToUi();
			if (epoch !== this.epoch) return;
			for (const { name } of mapDescriptors) {
				const values = (maps[name] = new Float32Array(count));
				if (name === 'Valid' || name === 'Status') continue;
				for (let offset = 0; offset < count; offset += MAP_CHUNK) {
					values.fill(NaN, offset, Math.min(count, offset + MAP_CHUNK));
					if (performance.now() - lastUpdate >= 50) {
						await yieldToUi();
						if (epoch !== this.epoch) return;
						lastUpdate = performance.now();
					}
				}
			}
			this.stage = this.worker ? 'Fitting in browser' : 'Downloading browser Python and OSIPY…';
			for (let n = 0; n < selectedCount; n++) {
				if (epoch !== this.epoch) return;
				const index = selected?.[n] ?? n;
				const signal = volumes.map((v) => v[index] * dataset.slope + dataset.intercept);
				maps.Status[index] = 2;
				// Do not drop, clamp or fabricate invalid input samples, including background zeros.
				if (signal.some((v) => !Number.isFinite(v) || v <= 0 || v > 1e9)) {
					if (errors.length < 10) {
						const [width, height] = dataset.dimensions;
						const voxel = [
							index % width,
							Math.floor(index / width) % height,
							Math.floor(index / (width * height))
						];
						errors.push(
							`Voxel (${voxel.join(', ')}): signals must be finite, positive and at most 1e9; no samples were changed.`
						);
					}
				} else {
					const fitted = await this.fit({
						...job.config,
						model: config.model as BrowserIvimRequest['model'],
						method: config.method as BrowserIvimRequest['method'],
						bValues: dataset.bValues,
						signal
					});
					if (epoch !== this.epoch) return;
					pythonVersion = fitted.pythonVersion;
					computeMs += fitted.computeMs;
					const passed = fitted.passesRestQualityPolicy;
					const params: Record<string, number> = {
						D: fitted.params.d,
						f: fitted.params.f,
						S0: fitted.params.s0,
						bThreshold: fitted.effectiveBThreshold
					};
					if (fitted.params.dStar !== undefined) params['D*'] = fitted.params.dStar;
					if (passed) {
						valid++;
						for (const p of descriptors) maps[p.name][index] = params[p.name];
						maps.Valid[index] = 1;
						maps.Status[index] = 1;
					}
					maps.R2[index] = fitted.rSquared ?? NaN;
				}
				const progress = (n + 1) / selectedCount;
				if (Math.floor(progress * 10) !== Math.floor((n * 10) / selectedCount))
					diagnostic('analysis.state', {
						operation: trace.id,
						engine: 'browser',
						state: 'running',
						progress
					});
				if (performance.now() - lastUpdate >= 50) {
					this.runs = this.runs.map((r) => (r.id === job.id ? { ...r, progress } : r));
					// Background voxels skip the worker; yield so long stretches remain cancellable.
					await yieldToUi();
					if (epoch !== this.epoch) return;
					lastUpdate = performance.now();
				}
			}
			this.stage = 'Preparing browser fit results…';
			await yieldToUi();
			if (epoch !== this.epoch) return;
			const mapRanges = [];
			for (const { name, unit } of mapDescriptors) {
				const values = maps[name];
				let min = Infinity;
				let max = -Infinity;
				for (let offset = 0; offset < count; offset += MAP_CHUNK) {
					const end = Math.min(count, offset + MAP_CHUNK);
					for (let i = offset; i < end; i++) {
						const value = values[i];
						if (!Number.isFinite(value)) continue;
						min = Math.min(min, value);
						max = Math.max(max, value);
					}
					if (performance.now() - lastUpdate >= 50) {
						await yieldToUi();
						if (epoch !== this.epoch) return;
						lastUpdate = performance.now();
					}
				}
				mapRanges.push({ name, unit, ...this.normalizeRange(min, max) });
			}
			const completedAt = new SvelteDate().toISOString();
			const durationSeconds = (performance.now() - started) / 1000;
			const result: FitResult = {
				id: job.id,
				maps,
				report: {
					schema: 1,
					dataset: {
						dimensions: dataset.dimensions,
						affine: dataset.affine,
						bValues: dataset.bValues,
						sha256: dataset.sha256,
						slope: dataset.slope,
						intercept: dataset.intercept,
						name: dataset.name
					},
					model: config.model,
					fitter: config.method,
					osipyVersion: OSIPY_VERSION,
					config: job.config,
					scope,
					selectedVoxels: selectedCount,
					validVoxels: valid,
					statusCodes,
					statusCounts: { '0': count - selectedCount, '1': valid, '2': selectedCount - valid },
					durationSeconds,
					completedAt,
					maps: mapRanges,
					errors,
					samplePolicy:
						'All acquired samples in original order, including repetitions; original scalar scaling; no averaging',
					qualityPolicy:
						'Fit attempted, finite physical parameters and R² > 0.5. Per-voxel convergence unavailable. Nonpositive or invalid input signals are marked unavailable, never changed.',
					provenance: {
						engine: 'browser',
						pyodide_version: PYODIDE_VERSION,
						python_version: pythonVersion || null,
						osipy_version: OSIPY_VERSION,
						fitter: config.method,
						effective_b_threshold: job.config.bThreshold,
						model_cutoff: config.model === 'simplified' ? job.config.bThreshold : null,
						compute_ms: computeMs,
						source_sha256: dataset.sha256,
						created_at: completedAt
					}
				}
			};
			this.results = [...this.results, result];
			this.runs = this.runs.map((r) =>
				r.id === job.id
					? {
							...r,
							state: 'completed',
							progress: 1,
							finishedAt: completedAt,
							summary: { validVoxels: valid, selectedVoxels: selectedCount, durationSeconds }
						}
					: r
			);
			this.map = 'none';
			this.onresult?.(result);
			this.stage = 'Ready · browser fitting';
			trace.end('success', { selectedVoxels: selectedCount, validVoxels: valid });
		} catch (error) {
			if (epoch !== this.epoch) return;
			trace.end('failed', { category: diagnosticError(error) });
			this.stopWorker();
			this.error = error instanceof Error ? error.message : 'Browser fitting failed';
			this.runs = this.runs.map((r) =>
				r.id === job.id ? { ...r, state: 'failed', error: this.error } : r
			);
			this.stage = 'Ready · browser fitting';
		} finally {
			if (epoch === this.epoch) this.busy = false;
		}
	}

	override async voxel(
		job: FitJob,
		x: number,
		y: number,
		z: number,
		scan?: { dataset: Dataset; volumes: VoxelVolume[] }
	): Promise<VoxelFit> {
		const result = this.results.find((r) => r.id === job.id);
		if (!result) throw new Error('Browser result is no longer available.');
		const { dimensions, bValues, sha256, slope, intercept } = result.report.dataset;
		const voxel = [x, y, z];
		if (
			voxel.some(
				(value, axis) => !Number.isSafeInteger(value) || value < 0 || value >= dimensions[axis]
			)
		)
			throw new Error('Voxel is outside the fitted scan.');
		const index = voxelIndex(x, y, z, dimensions);
		const selected = result.maps.Status[index] !== 0;
		const curve = fitCurveAtVoxel(result, index);
		const params = curve?.valid ? curve.parameters : null;
		const rSquared = result.maps.R2[index];
		return {
			voxel,
			b_values: bValues,
			signal:
				selected && scan?.dataset.sha256 === sha256
					? scan.volumes.map((volume) => volume[index] * slope + intercept)
					: [],
			available: params !== null,
			reason: params ? null : selected ? 'invalid_estimate' : 'not_selected',
			params,
			fitted_curve: params ? bValues.map((b) => predictIvim(b, params)) : null,
			r_squared: params && Number.isFinite(rSquared) ? rSquared : null
		};
	}
	override async loadResult(job: FitJob) {
		this.selected = job.id;
		this.map = 'none';
	}
	override async release(job: FitJob) {
		if (!['completed', 'failed', 'cancelled'].includes(job.state)) return;
		this.runs = this.runs.filter((r) => r.id !== job.id);
		this.results = this.results.filter((r) => r.id !== job.id);
	}
	private stopWorker() {
		this.worker?.terminate();
		this.worker = undefined;
		this.rejectPending?.(new Error('Browser fit cancelled.'));
		this.rejectPending = undefined;
	}
	override async cancel(job: FitJob) {
		if (!['running', 'pending', 'cancelling'].includes(job.state)) return;
		this.epoch++;
		this.trace?.end('cancelled');
		this.stopWorker();
		this.runs = this.runs.map((r) =>
			r.id === job.id ? { ...r, state: 'cancelled', finishedAt: new SvelteDate().toISOString() } : r
		);
		this.busy = false;
		this.stage = 'Cancelled · browser runtime cleared';
	}
	override dispose() {
		this.trace?.end('cancelled');
		this.epoch++;
		this.stopWorker();
		super.dispose();
	}
}
