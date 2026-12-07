import type { Dataset } from './ivim';

export function acquisitionUnit(dataset: Dataset) {
	return dataset.viewerAxis?.kind === 'time'
		? 's'
		: dataset.viewerAxis?.kind === 'flip'
			? '°'
			: 's/mm²';
}

export function acquisitionAxisLabel(dataset: Dataset) {
	return dataset.viewerAxis?.kind === 'time'
		? 'Elapsed time (s)'
		: dataset.viewerAxis?.kind === 'flip'
			? 'Flip angle (°)'
			: 'b-value (s/mm²)';
}

export function acquisitionAxisMax(dataset: Dataset) {
	// Stable plot domains for the pinned reference, even while only one image is loaded.
	return dataset.viewerAxis
		? dataset.viewerAxis.kind === 'time'
			? 305
			: 30
		: Math.max(1, ...dataset.bValues);
}

export function acquisitionLabel(dataset: Dataset, index: number) {
	const axis = dataset.viewerAxis;
	if (!axis) return `b ${dataset.bValues[index]} s/mm²`;
	const value = axis.values[index];
	if (axis.kind === 'flip') return value == null ? 'Flip angle not loaded' : `${value}°`;
	return value == null ? 'Elapsed time not loaded' : `${value.toFixed(3)} s`;
}

export function acquisitionName(dataset: Dataset) {
	return dataset.viewerAxis?.kind === 'time'
		? 'Timepoint'
		: dataset.viewerAxis?.kind === 'flip'
			? 'Flip angle'
			: 'Volume';
}
