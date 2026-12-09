import { expect, test } from 'bun:test';
import {
	isVolumeWheel,
	nextOpenVolume,
	stepIndex,
	wheelSteps,
	WHEEL_STEP_PIXELS
} from '../src/lib/viewer-input';

test('volume and slice stepping stops at the dataset limits', () => {
	expect(stepIndex(0, -1, 5)).toBe(0);
	expect(stepIndex(4, 1, 5)).toBe(4);
	expect(stepIndex(2, 1, 5)).toBe(3);
	expect(stepIndex(2, -10, 5)).toBe(0);
	expect(stepIndex(2, 10, 5)).toBe(4);
	expect(stepIndex(0, 1, 1)).toBe(0);
});

test('wheel deltas accumulate into whole steps', () => {
	const state = { total: 0, last: 0 };
	// One mouse-wheel notch (100 px) is two steps; the remainder carries over.
	expect(wheelSteps(state, 100, 1000)).toBe(2);
	expect(state.total).toBe(100 - 2 * WHEEL_STEP_PIXELS);
	expect(wheelSteps(state, 20, 1050)).toBe(1);
	// Small trackpad deltas need to add up before a step.
	const pad = { total: 0, last: 0 };
	expect(wheelSteps(pad, 15, 0 + 300)).toBe(0);
	expect(wheelSteps(pad, 15, 310)).toBe(0);
	expect(wheelSteps(pad, 15, 320)).toBe(1);
	// Reversing direction starts a new gesture rather than cancelling the remainder.
	expect(wheelSteps(pad, -45, 330)).toBe(-1);
	// A pause over 200 ms discards the leftover delta.
	const paused = { total: 0, last: 0 };
	expect(wheelSteps(paused, 30, 500)).toBe(0);
	expect(wheelSteps(paused, 30, 1000)).toBe(0);

	// Volume navigation caps each event at one step and drops the excess.
	const notch = { total: 0, last: 0 };
	expect(wheelSteps(notch, 100, 2000, 1)).toBe(1);
	expect(notch.total).toBe(0);
	expect(wheelSteps(notch, 100, 2050, 1)).toBe(1);
	expect(wheelSteps(notch, -100, 2100, 1)).toBe(-1);
	// Trackpad deltas below the cap still accumulate normally.
	expect(wheelSteps(notch, -20, 2150, 1)).toBe(0);
	expect(wheelSteps(notch, -20, 2160, 1)).toBe(-1);
});

test('Ctrl/⌘ + wheel steps volumes but trackpad pinch keeps zooming', () => {
	const wheel = { ctrlKey: false, metaKey: false, deltaMode: 0, deltaY: 100 };
	expect(isVolumeWheel(wheel)).toBe(false);
	expect(isVolumeWheel({ ...wheel, ctrlKey: true })).toBe(true);
	expect(isVolumeWheel({ ...wheel, ctrlKey: true, deltaMode: 1, deltaY: 3 })).toBe(true);
	expect(isVolumeWheel({ ...wheel, metaKey: true, deltaY: 2.5 })).toBe(true);
	// Chromium/Firefox pinch: ctrlKey with fractional pixel deltas.
	expect(isVolumeWheel({ ...wheel, ctrlKey: true, deltaY: 1.37 })).toBe(false);
});

test('volume stepping skips volumes open in other panes and stops at the ends', () => {
	expect(nextOpenVolume(0, 1, 7, [0])).toBe(1);
	expect(nextOpenVolume(0, 1, 7, [0, 1, 2])).toBe(3);
	expect(nextOpenVolume(3, -1, 7, [0, 1, 2, 3])).toBe(3);
	expect(nextOpenVolume(6, 1, 7, [6])).toBe(6);
	expect(nextOpenVolume(5, 1, 7, [5, 6])).toBe(5);
	expect(nextOpenVolume(2, 2, 7, [2, 3])).toBe(5);
});
