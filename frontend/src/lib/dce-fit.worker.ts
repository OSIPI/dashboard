import { loadBrowserPython } from './browser-python';
import { OSIPY_VERSION } from './browser-ivim';
import {
	DCE_MODELS,
	DCE_CONVERSIONS,
	P1_PROTOCOL,
	P1_AIF_URL,
	P1_AIF_SHA,
	type DceFitInput,
	type DceFitMap,
	type DceFitMessage,
	type DceFitResult
} from './dce-fit';
import { DCE_HASHES } from './imports/dce-catalog';
import pythonProgram from './dce-fit.py?raw';

const BATCH = 256; // Bounds transient Python/JS memory, not the requested fit size.
const send = (message: DceFitMessage, transfer: ArrayBuffer[] = []) =>
	self.postMessage(message, { transfer });

async function loadAif() {
	const response = await fetch(P1_AIF_URL, {
		credentials: 'omit',
		redirect: 'error',
		referrerPolicy: 'no-referrer',
		signal: AbortSignal.timeout(30_000)
	});
	const reader = response.body?.getReader();
	if (!response.ok || !reader) throw new Error('The published P1 AIF could not be downloaded.');
	// Exact verified bytes of this immutable scientific input, not a workload limit.
	const bytes = new Uint8Array(1628);
	let offset = 0;
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			if (offset + value.length > bytes.length)
				throw new Error('Unexpected published P1 AIF size.');
			bytes.set(value, offset);
			offset += value.length;
		}
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	const hash = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, '0')
	).join('');
	if (offset !== bytes.length || hash !== P1_AIF_SHA)
		throw new Error('Published P1 AIF checksum mismatch.');
	const aif = new TextDecoder().decode(bytes).trim().split(/\s+/).map(Number);
	if (aif.length !== DCE_HASHES.length || aif.some((value) => !Number.isFinite(value)))
		throw new Error('Published P1 AIF does not match the number of DCE timepoints.');
	return aif;
}

type Batch = {
	maps: { name: string; units: string; values: (number | null)[] }[];
	t1Valid: number[];
	kineticValid: number[];
	atBound: number;
	trace: Pick<NonNullable<DceFitResult['voxelTrace']>, 'concentration' | 'fitted'> | null;
};

self.onmessage = async ({ data }: MessageEvent<DceFitInput>) => {
	try {
		const { config, indices, gridSize, dynamic, vfa } = data;
		const vfaOnly = config.model === 'vfa';
		const count = indices?.length ?? gridSize;
		if (
			(!vfaOnly && !DCE_MODELS.includes(config.model as (typeof DCE_MODELS)[number])) ||
			!DCE_CONVERSIONS.includes(config.conversion) ||
			!count ||
			vfa.length !== P1_PROTOCOL.vfaFlipDegrees.length ||
			dynamic.length !== (vfaOnly ? 0 : DCE_HASHES.length) ||
			[...vfa, ...dynamic].some((volume) => volume.length !== count)
		)
			throw new Error('The selected DCE operation or input series is invalid.');
		if (!vfaOnly)
			send({ type: 'progress', text: 'Loading the published P1 arterial input function…' });
		const aif = vfaOnly ? [] : await loadAif();
		// The AIF is indexed on the challenge's generation grid, not the DICOM clock.
		const time = aif.map((_, i) => i * P1_PROTOCOL.timeStepSeconds);
		send({ type: 'progress', text: 'Starting browser Python…' });
		const python = await loadBrowserPython();
		const versions = String(
			await python.runPythonAsync(
				`${pythonProgram}\njson.dumps([osipy.__version__, sys.version.split()[0]])`
			)
		);
		const [osipyVersion, pythonVersion] = JSON.parse(versions) as [string, string];
		if (osipyVersion !== OSIPY_VERSION)
			throw new Error(`Unexpected OSIPY version ${osipyVersion}.`);

		const maps = new Map<string, DceFitMap>();
		const t1Valid = new Float32Array(gridSize);
		const kineticValid = new Float32Array(gridSize);
		let t1Count = 0,
			kineticCount = 0,
			boundCount = 0,
			lastUpdate = 0;
		let voxelTrace: DceFitResult['voxelTrace'];
		for (let start = 0; start < count; start += BATCH) {
			const end = Math.min(start + BATCH, count);
			const batch = (volumes: Float32Array[]) =>
				volumes.map((volume) => Array.from(volume.subarray(start, end)));
			python.globals.set(
				'dce_request',
				JSON.stringify({
					model: config.model,
					conversion: config.conversion,
					time,
					aif,
					protocol: P1_PROTOCOL,
					vfa: batch(vfa),
					dynamic: batch(dynamic),
					trace: config.scope === 'voxel'
				})
			);
			let output: Batch;
			try {
				output = JSON.parse(String(await python.runPythonAsync('dce_batch(dce_request)'))) as Batch;
			} finally {
				python.globals.delete('dce_request');
			}
			if (output.t1Valid.length !== end - start || output.kineticValid.length !== end - start)
				throw new Error('OSIPY returned a mismatched DCE fit grid.');
			for (const { name, units, values } of output.maps) {
				if (values.length !== end - start)
					throw new Error('OSIPY returned a mismatched parameter map.');
				let map = maps.get(name);
				if (!map) {
					map = {
						name,
						units,
						values: new Float32Array(gridSize).fill(NaN),
						min: Infinity,
						max: -Infinity
					};
					maps.set(name, map);
				}
				for (let i = 0; i < values.length; i++) {
					const value = values[i];
					if (value === null || !Number.isFinite(Math.fround(value))) continue;
					map.values[indices?.[start + i] ?? start + i] = value;
					map.min = Math.min(map.min, value);
					map.max = Math.max(map.max, value);
				}
			}
			for (let i = 0; i < end - start; i++) {
				const voxel = indices?.[start + i] ?? start + i;
				if (output.t1Valid[i] === 1) {
					t1Valid[voxel] = 1;
					t1Count++;
				}
				if (output.kineticValid[i] === 1) {
					kineticValid[voxel] = 1;
					kineticCount++;
				}
			}
			boundCount += output.atBound;
			if (output.trace) voxelTrace = { ...output.trace, timeSeconds: time, aif };
			if (end === count || performance.now() - lastUpdate > 100) {
				send({
					type: 'progress',
					text: vfaOnly ? 'Estimating T1' : 'Fitting DCE model',
					done: end,
					total: count
				});
				lastUpdate = performance.now();
			}
		}
		const allMaps = [...maps.values()];
		send(
			{
				type: 'result',
				result: {
					maps: allMaps,
					t1Valid,
					kineticValid,
					t1Count,
					kineticCount,
					boundCount,
					selected: count,
					pythonVersion,
					voxelTrace
				}
			},
			[...allMaps.map((map) => map.values.buffer), t1Valid.buffer, kineticValid.buffer]
		);
	} catch (error) {
		send({ type: 'error', error: error instanceof Error ? error.message : 'DCE fitting failed.' });
	}
};
