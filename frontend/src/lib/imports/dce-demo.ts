export type DceRequest = { kind: 'dynamic' | 'vfa'; index: number };
export type DceVolume = {
	samples: Float32Array;
	elapsedSeconds: number | null;
	flipAngle: number;
	trMs: number;
	teMs: number;
	originLps: number[];
	orientationLps: number[];
	spacing: number[];
	minimum: number;
	maximum: number;
};

/** One native volume at a time; cancelling terminates decoding and all its network requests. */
export function loadDceVolume(
	request: DceRequest,
	signal: AbortSignal,
	onProgress: (completed: number) => void
): Promise<DceVolume> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new DOMException('DCE load cancelled', 'AbortError'));
			return;
		}
		const worker = new Worker(new URL('./dce-demo.worker.ts', import.meta.url), {
			type: 'module'
		});
		const cleanup = () => {
			worker.terminate();
			signal.removeEventListener('abort', abort);
		};
		const abort = () => {
			cleanup();
			reject(new DOMException('DCE load cancelled', 'AbortError'));
		};
		signal.addEventListener('abort', abort, { once: true });
		worker.onmessage = (event) => {
			if (typeof event.data.completed === 'number') {
				onProgress(event.data.completed);
				return;
			}
			cleanup();
			if (event.data.volume) resolve(event.data.volume);
			else reject(new Error(event.data.error || 'DCE loading failed.'));
		};
		worker.onerror = () => {
			cleanup();
			reject(new Error('DCE worker failed. Retry or download the original from OSF.'));
		};
		try {
			worker.postMessage(request);
		} catch (error) {
			cleanup();
			reject(error);
		}
	});
}
