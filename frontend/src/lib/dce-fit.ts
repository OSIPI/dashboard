import type { Dataset, VoxelVolume } from './ivim';
import { DCE_COMMIT, DCE_HASHES, DCE_VFA } from './imports/dce-catalog';
import { loadDceVolume, type DceRequest } from './imports/dce-demo';

export const DCE_MODELS = ['tofts', 'extended_tofts', 'patlak', '2cxm', '2cum'] as const;
export const DCE_CONVERSIONS = ['spgr', 'linear'] as const;
export const DCE_METHODS = [...DCE_MODELS, ...DCE_CONVERSIONS, 'vfa'] as const;
export const P1_PROTOCOL = {
	timeStepSeconds: 4.8,
	baselineFrames: 5,
	relaxivity: 3.9,
	dynamicTrMs: 3.8,
	dynamicFlipDegrees: 25,
	vfaTrMs: 4.43,
	vfaFlipDegrees: DCE_VFA.map(({ angle }) => angle)
};
export const P1_AIF_URL =
	`https://raw.githubusercontent.com/OSIPI/TF6.2_DCE-DSC-MRI_Challenges/${DCE_COMMIT}/` +
	'additionalDROData/NIfTI/Synthetic_P1/AIF.txt';
export const P1_AIF_SHA = 'fc0793a4328723cc336c3f27384211756678368251617cf3f5b937e0b6f19b1a';

export type DceFitConfig = {
	model: (typeof DCE_MODELS)[number] | 'vfa';
	conversion: (typeof DCE_CONVERSIONS)[number];
	scope: 'voxel' | 'roi' | 'dataset';
};
export type DceFitInput = {
	config: DceFitConfig;
	gridSize: number;
	indices?: number[];
	vfa: Float32Array[];
	dynamic: Float32Array[];
};
export type DceFitMap = {
	name: string;
	units: string;
	values: Float32Array<ArrayBuffer>;
	min: number;
	max: number;
};
export type DceFitResult = {
	maps: DceFitMap[];
	t1Valid: Float32Array;
	kineticValid: Float32Array;
	t1Count: number;
	kineticCount: number;
	/** Voxels excluded because an estimate sits on an OSIPY model bound. */
	boundCount: number;
	selected: number;
	pythonVersion: string;
	voxelTrace?: {
		timeSeconds: number[];
		aif: number[];
		concentration: number[];
		fitted: (number | null)[] | null;
	};
};
export type DceFitMessage =
	| { type: 'progress'; text: string; done?: number; total?: number }
	| { type: 'result'; result: DceFitResult }
	| { type: 'error'; error: string };
type Progress = (text: string, done?: number, total?: number) => void;

export async function runDceFit(
	config: DceFitConfig,
	dataset: Dataset,
	activeKind: DceRequest['kind'],
	activeVolumes: VoxelVolume[],
	indices: number[] | undefined,
	signal: AbortSignal,
	progress: Progress,
	createWorker: () => Worker
): Promise<DceFitResult> {
	const gridSize = dataset.dimensions.slice(0, 3).reduce((a, b) => a * b, 1);
	if (
		!Number.isSafeInteger(gridSize) ||
		gridSize < 1 ||
		(config.scope === 'dataset' ? indices !== undefined : !indices?.length) ||
		indices?.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= gridSize)
	)
		throw new Error('Select at least one valid voxel or a nonempty ROI.');
	const vfa: Float32Array[] = [],
		dynamic: Float32Array[] = [];
	const total = DCE_VFA.length + (config.model === 'vfa' ? 0 : DCE_HASHES.length);
	let done = 0;
	// Scope samples are copied before transfer; never detach the viewer's live image buffers.
	// For missing whole-scan volumes, use the decoder's buffer directly without a second copy.
	for (const [kind, count, target] of [
		['vfa', DCE_VFA.length, vfa],
		['dynamic', config.model === 'vfa' ? 0 : DCE_HASHES.length, dynamic]
	] as const) {
		for (let index = 0; index < count; index++) {
			signal.throwIfAborted();
			progress(`Preparing ${kind === 'vfa' ? 'VFA inputs' : 'DCE timepoints'}`, done, total);
			const cached = kind === activeKind ? activeVolumes[index] : undefined;
			const fresh = cached ? undefined : await loadDceVolume({ kind, index }, signal, () => {});
			if (fresh) {
				const origin = [-dataset.affine[0][3], -dataset.affine[1][3], dataset.affine[2][3]];
				if (
					fresh.originLps.some((value, i) => Math.abs(value - origin[i]) > 0.0001) ||
					fresh.spacing.some((value, i) => Math.abs(value - dataset.spacing[i]) > 0.0001)
				)
					throw new Error('The pinned VFA and DCE volumes do not share the expected native grid.');
			}
			const samples = cached ?? fresh!.samples;
			if (samples.length !== gridSize) throw new Error('An input volume has a mismatched grid.');
			target.push(
				indices
					? Float32Array.from(indices, (i) => samples[i])
					: (fresh?.samples ?? Float32Array.from(samples))
			);
			done++;
			// Let progress and cancellation render even when all volumes are cached.
			if (cached) await new Promise<void>((resolve) => setTimeout(resolve, 0));
		}
	}
	signal.throwIfAborted();
	progress('Starting browser Python…');
	return new Promise<DceFitResult>((resolve, reject) => {
		const worker = createWorker();
		const cleanup = () => {
			worker.terminate();
			signal.removeEventListener('abort', abort);
		};
		const abort = () => {
			cleanup();
			reject(signal.reason ?? new DOMException('Fit cancelled', 'AbortError'));
		};
		signal.addEventListener('abort', abort, { once: true });
		worker.onmessage = ({ data }: MessageEvent<DceFitMessage>) => {
			if (data.type === 'progress') return progress(data.text, data.done, data.total);
			cleanup();
			if (data.type === 'result') resolve(data.result);
			else reject(new Error(data.error));
		};
		worker.onerror = () => {
			cleanup();
			reject(new Error('The browser DCE fit worker stopped unexpectedly.'));
		};
		try {
			worker.postMessage(
				{ config, gridSize, indices, vfa, dynamic } satisfies DceFitInput,
				[...vfa, ...dynamic].map((volume) => volume.buffer)
			);
		} catch (error) {
			cleanup();
			reject(error);
		}
	});
}
