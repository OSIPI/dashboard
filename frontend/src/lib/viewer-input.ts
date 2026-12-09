export const INPUT_ACTIONS = [
	['inspect', 'Voxel tool', 'v'],
	['pan', 'Pan tool', 'p'],
	['slice', 'Slice drag tool', 's'],
	['window', 'Window and level tool', 'w'],
	['window-region', 'Regional window tool', 'e'],
	['rectangle', 'Rectangle ROI tool', 'r'],
	['freehand', 'Freehand ROI tool', 'f'],
	['previousSlice', 'Previous slice', 'PageUp'],
	['nextSlice', 'Next slice', 'PageDown'],
	['previousVolume', 'Previous acquisition', '['],
	['nextVolume', 'Next acquisition', ']'],
	['zoomIn', 'Zoom in', '='],
	['zoomOut', 'Zoom out', '-'],
	['reset', 'Reset display', '0']
] as const;
export type InputAction = (typeof INPUT_ACTIONS)[number][0];
export type InputPreferences = {
	wheel: 'zoom' | 'slice';
	drag: 'tool' | 'slice';
	shortcuts: Record<InputAction, string>;
};
export const defaultInputPreferences = (): InputPreferences => ({
	wheel: 'zoom',
	drag: 'tool',
	shortcuts: Object.fromEntries(INPUT_ACTIONS.map(([id, , key]) => [id, key])) as Record<
		InputAction,
		string
	>
});
// Keep browser/system combinations and native focus/voxel keys reserved.
export function shortcutKey(key: string): string | undefined {
	if (/^[a-z0-9]$/i.test(key) || (key.length === 1 && '[]=-,.;/'.includes(key)))
		return key.toLowerCase();
	if (key === 'PageUp' || key === 'PageDown') return key;
	return undefined;
}
export function readInputPreferences(raw: string): InputPreferences {
	const defaults = defaultInputPreferences();
	try {
		const value = JSON.parse(raw);
		if (
			!value ||
			!['zoom', 'slice'].includes(value.wheel) ||
			!['tool', 'slice'].includes(value.drag)
		)
			return defaults;
		const keys = INPUT_ACTIONS.map(([id]) => value.shortcuts?.[id]);
		if (keys.some((key) => typeof key !== 'string' || (key !== '' && shortcutKey(key) !== key)))
			return defaults;
		const assigned = keys.filter(Boolean);
		if (new Set(assigned).size !== assigned.length) return defaults;
		return {
			wheel: value.wheel,
			drag: value.drag,
			shortcuts: Object.fromEntries(INPUT_ACTIONS.map(([id], i) => [id, keys[i]])) as Record<
				InputAction,
				string
			>
		};
	} catch {
		return defaults;
	}
}

/** Pixels of wheel travel per slice or volume step. */
export const WHEEL_STEP_PIXELS = 40;
export type WheelAccumulator = { total: number; last: number };
/**
 * Turn wheel/trackpad deltas into whole navigation steps. Small trackpad deltas
 * accumulate; a pause over 200 ms or a direction change starts a new gesture.
 * `maxPerEvent` caps how far one event can move (one mouse-wheel notch is usually
 * 100 px); travel beyond the cap is dropped rather than carried into the next event.
 */
export function wheelSteps(
	state: WheelAccumulator,
	deltaPixels: number,
	now: number,
	maxPerEvent = Infinity
): number {
	if (now - state.last > 200 || Math.sign(state.total) !== Math.sign(deltaPixels)) state.total = 0;
	state.last = now;
	state.total += deltaPixels;
	const whole = Math.trunc(state.total / WHEEL_STEP_PIXELS) || 0;
	const steps = Math.max(-maxPerEvent, Math.min(maxPerEvent, whole));
	state.total = steps === whole ? state.total - steps * WHEEL_STEP_PIXELS : 0;
	return steps;
}
/** Clamp a stepped index to the dataset range; navigation never wraps. */
export function stepIndex(current: number, delta: number, count: number): number {
	return Math.max(0, Math.min(count - 1, current + delta));
}
