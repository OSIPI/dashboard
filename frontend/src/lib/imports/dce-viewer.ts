import type { Dataset } from '$lib/ivim';
import { DCE_HASHES, DCE_REFERENCE_ID, DCE_VFA } from './dce-catalog';
import type { DceRequest, DceVolume } from './dce-demo';

export async function dceDataset(kind: DceRequest['kind'], first: DceVolume): Promise<Dataset> {
	const dynamic = kind === 'dynamic';
	const hashes = dynamic ? DCE_HASHES : DCE_VFA.map((entry) => entry.hash);
	// The collection fingerprint identifies the ordered list of pinned DICOM volume hashes.
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(hashes.join('')));
	const [x, y, z] = first.originLps;
	// The worker validates the pinned axial row/column and increasing slice directions.
	// Convert the native grid's LPS affine to RAS without reorienting samples.
	return {
		schema: 1,
		id: `${DCE_REFERENCE_ID}-${kind}`,
		name: 'OSIPI Synthetic P1 · Visit 1',
		dimensions: [256, 256, 16, hashes.length],
		spacing: [1, 1, 5],
		spatialUnit: 'mm',
		affine: [
			[-1, 0, 0, -x],
			[0, -1, 0, -y],
			[0, 0, 5, z],
			[0, 0, 0, 1]
		],
		axisCodes: ['L', 'P', 'S'],
		slope: 1,
		intercept: 0,
		bValues: [],
		bVectors: [],
		viewerAxis: {
			kind: dynamic ? 'time' : 'flip',
			values: dynamic ? Array(hashes.length).fill(null) : DCE_VFA.map((entry) => entry.angle)
		},
		dtype: 'float32',
		order: 'x-fastest',
		byteLength: first.samples.byteLength * hashes.length,
		sha256: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
			''
		),
		signalRange: [first.minimum, Math.max(first.minimum + 1, first.maximum)],
		window: [(first.minimum + first.maximum) / 2, Math.max(1, first.maximum - first.minimum)]
	};
}

export function checkDceAcquisition(dataset: Dataset, index: number, volume: DceVolume) {
	const origin = [-dataset.affine[0][3], -dataset.affine[1][3], dataset.affine[2][3]];
	if (!origin.every((value, i) => Math.abs(value - volume.originLps[i]) <= 0.0001))
		throw new Error(
			'DICOM geometry differs from the active series. This acquisition was not loaded.'
		);
	const axis = dataset.viewerAxis!;
	if (axis.kind !== 'time') return;
	const elapsed = volume.elapsedSeconds;
	if (
		elapsed === null ||
		(index === 0 && elapsed !== 0) ||
		axis.values.some(
			(t, i) => t !== null && ((i < index && t >= elapsed) || (i > index && t <= elapsed))
		)
	)
		throw new Error('Unexpected DICOM acquisition timing. This timepoint was not loaded.');
}
