import { parseDicom } from 'dicom-parser';
import { DCE_HASHES, DCE_SOURCE, DCE_VFA } from './dce-catalog';
import type { DceRequest, DceVolume } from './dce-demo';

const fail = (message: string): never => {
	throw new Error(message);
};
const finite = (value: string | undefined, label: string) => {
	if (!value?.trim()) return fail(`Missing DICOM ${label}.`);
	const result = Number(value);
	if (!Number.isFinite(result)) return fail(`Invalid DICOM ${label}.`);
	return result;
};
const vector = (value: string | undefined, length: number, label: string) => {
	const result = value?.split('\\').map((part) => finite(part, label));
	if (result?.length !== length) return fail(`Invalid DICOM ${label}.`);
	return result;
};
const close = (a: number[], b: number[], tolerance = 0.0001) =>
	a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) < tolerance);
const clock = (value: string | undefined) => {
	if (!value || !/^\d{6}(?:\.\d+)?$/.test(value)) return fail('Invalid DICOM acquisition time.');
	const h = Number(value.slice(0, 2)),
		m = Number(value.slice(2, 4)),
		s = Number(value.slice(4));
	if (h > 23 || m > 59 || s >= 60) return fail('Invalid DICOM acquisition time.');
	return h * 3600 + m * 60 + s;
};

async function readSlice(path: string): Promise<Uint8Array> {
	// No caller-controlled URLs, redirects, cookies, tokens, local files or proxy.
	const response = await fetch(DCE_SOURCE + path.split('/').map(encodeURIComponent).join('/'), {
		mode: 'cors',
		cache: 'no-store',
		credentials: 'omit',
		referrerPolicy: 'no-referrer',
		redirect: 'error',
		signal: AbortSignal.timeout(30_000)
	});
	if (!response.ok) return fail(`Official DICOM source returned HTTP ${response.status}.`);
	const maximum = 140_000;
	const declared = response.headers.get('content-length');
	if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum))
		return fail('DICOM response exceeds its size limit.');
	const reader = response.body?.getReader();
	if (!reader) return fail('DICOM source returned no readable data.');
	const buffer = new Uint8Array(maximum);
	let length = 0;
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			if (length + value.byteLength > maximum)
				return fail('DICOM response exceeds its size limit.');
			buffer.set(value, length);
			length += value.byteLength;
		}
	} finally {
		await reader.cancel();
		reader.releaseLock();
	}
	return buffer.slice(0, length);
}

self.onmessage = async (event: MessageEvent<DceRequest>) => {
	try {
		const { kind, index } = event.data;
		if (
			!Number.isInteger(index) ||
			index < 0 ||
			(kind === 'dynamic' ? index >= 65 : kind !== 'vfa' || index >= 6)
		)
			fail('Invalid DCE example selection.');
		const vfa = kind === 'vfa' ? DCE_VFA[index] : undefined;
		const series = vfa?.series ?? '13.000000-perfusion-96844';
		const frame = String(index + 1).padStart(2, '0');
		const files: Uint8Array[] = new Array(16);
		let next = 0,
			completed = 0;
		// Four bounded requests, one 16-slice volume, never the entire study/ZIP.
		await Promise.all(
			Array.from({ length: 4 }, async () => {
				while (next < 16) {
					const slice = next++;
					const filename = vfa
						? `1-${String(slice + 1).padStart(2, '0')}.dcm`
						: `${frame}-${String(slice + 1).padStart(4, '0')}.dcm`;
					files[slice] = await readSlice(`${series}/${filename}`);
					self.postMessage({ completed: ++completed });
				}
			})
		);
		const bytes = new Uint8Array(files.reduce((sum, file) => sum + file.byteLength, 0));
		let offset = 0;
		for (const file of files) {
			bytes.set(file, offset);
			offset += file.byteLength;
		}
		const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
			byte.toString(16).padStart(2, '0')
		).join('');
		if (hash !== (vfa?.hash ?? DCE_HASHES[index]))
			fail('DICOM SHA-256 mismatch. No image was loaded.');

		const samples = new Float32Array(256 * 256 * 16);
		let reference: Omit<DceVolume, 'samples' | 'minimum' | 'maximum'> | undefined;
		let minimum = Infinity,
			maximum = -Infinity;
		for (let slice = 0; slice < 16; slice++) {
			const file = files[slice];
			const data = parseDicom(file);
			if (
				data.string('x00020010') !== '1.2.840.10008.1.2.1' ||
				data.uint16('x00280010') !== 256 ||
				data.uint16('x00280011') !== 256 ||
				data.uint16('x00280002') !== 1 ||
				data.uint16('x00280100') !== 16 ||
				data.uint16('x00280101') !== 12 ||
				data.uint16('x00280102') !== 11 ||
				data.uint16('x00280103') !== 0 ||
				data.string('x00280004') !== 'MONOCHROME2' ||
				(data.string('x00280008') !== undefined && data.string('x00280008') !== '1')
			)
				fail('Unsupported DICOM encoding or dimensions in the pinned example.');
			if (finite(data.string('x00200012'), 'acquisition number') !== (vfa ? 1 : index + 1))
				fail('DICOM acquisition order mismatch.');
			const position = vector(data.string('x00200032'), 3, 'position');
			const orientation = vector(data.string('x00200037'), 6, 'orientation');
			const spacing = vector(data.string('x00280030'), 2, 'spacing');
			const acquisition = clock(data.string('x00080032'));
			const current = {
				elapsedSeconds: vfa ? null : acquisition - clock('074201.112484'),
				flipAngle: finite(data.string('x00181314'), 'flip angle'),
				trMs: finite(data.string('x00180080'), 'TR'),
				teMs: finite(data.string('x00180081'), 'TE'),
				originLps: position,
				orientationLps: orientation,
				spacing: [spacing[1], spacing[0], 5]
			};
			// This deliberately supports only this pinned, native axial example.
			if (
				!close(orientation, [1, 0, 0, 0, 1, 0]) ||
				!close(spacing, [1, 1]) ||
				Math.abs(finite(data.string('x00180050'), 'slice thickness') - 5) > 0.0001 ||
				current.flipAngle !== (vfa?.angle ?? 25) ||
				Math.abs(current.trMs - (vfa ? 4.43 : 3.8)) > 0.0001 ||
				Math.abs(current.teMs - (vfa ? 2.1 : 1.81)) > 0.0001 ||
				(current.elapsedSeconds !== null &&
					(current.elapsedSeconds < 0 || current.elapsedSeconds > 305))
			)
				fail('Unexpected acquisition geometry or sequence metadata.');
			if (!reference) reference = current;
			if (
				!close(position, [
					reference.originLps[0],
					reference.originLps[1],
					reference.originLps[2] + slice * 5
				]) ||
				current.elapsedSeconds !== reference.elapsedSeconds
			)
				fail('DICOM slices do not form one consistent native volume.');
			const pixels = data.elements.x7fe00010;
			if (
				!pixels ||
				pixels.length !== 256 * 256 * 2 ||
				pixels.dataOffset + pixels.length > file.byteLength
			)
				fail('Invalid DICOM pixel payload.');
			const slope =
				data.string('x00281053') === undefined ? 1 : finite(data.string('x00281053'), 'slope');
			const intercept =
				data.string('x00281052') === undefined ? 0 : finite(data.string('x00281052'), 'intercept');
			const view = new DataView(file.buffer, file.byteOffset + pixels.dataOffset, pixels.length);
			for (let i = 0; i < 256 * 256; i++) {
				const value = (view.getUint16(i * 2, true) & 0x0fff) * slope + intercept;
				if (!Number.isFinite(value) || Math.abs(value) > 3.4e38) fail('Non-finite DICOM signal.');
				samples[slice * 256 * 256 + i] = value;
				minimum = Math.min(minimum, value);
				maximum = Math.max(maximum, value);
			}
		}
		const volume: DceVolume = { ...reference!, samples, minimum, maximum };
		self.postMessage({ volume }, { transfer: [samples.buffer] });
	} catch (error) {
		self.postMessage({
			error:
				error instanceof Error
					? error.message
					: 'DCE loading failed. Check source access or download the original from OSF.'
		});
	}
};
