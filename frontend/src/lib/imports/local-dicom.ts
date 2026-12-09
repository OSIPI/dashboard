import { parseDicom, readPart10Header, type DataSet } from 'dicom-parser';

const MR_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.4';
const PIXEL_DATA = 'x7fe00010';
const SYNTAXES: Readonly<Record<string, string>> = {
	'1.2.840.10008.1.2': 'Implicit VR Little Endian',
	'1.2.840.10008.1.2.1': 'Explicit VR Little Endian'
};

// Bound parsing of untrusted pre-pixel metadata, not pixel payload or series size.
const HEADER_BUDGET = 4 * 1024 * 1024;
export async function readDicomHeader(file: File): Promise<DataSet> {
	const bytes = new Uint8Array(await file.slice(0, HEADER_BUDGET).arrayBuffer());
	const syntax = readPart10Header(bytes).string('x00020010');
	if (syntax === '1.2.840.10008.1.2.1.99')
		throw new Error('Deflated DICOM datasets cannot be indexed without decompression.');
	return parseDicom(bytes, { untilTag: PIXEL_DATA });
}

export function dicomPreviewIssue(header: DataSet): string | undefined {
	if (
		header.string('x00080016') !== MR_IMAGE_STORAGE ||
		header.string('x00020002') !== MR_IMAGE_STORAGE
	)
		return 'Pixel viewing supports classic MR Image Storage only.';
	if (!SYNTAXES[header.string('x00020010') ?? ''])
		return 'Pixel viewing requires uncompressed Implicit or Explicit VR Little Endian.';
	const frames = header.string('x00280008');
	if (frames !== undefined && (!/^\+?\d+$/.test(frames) || Number(frames) !== 1))
		return 'Multiframe DICOM is not supported.';
	if (
		header.uint16('x00280002') !== 1 ||
		!['MONOCHROME1', 'MONOCHROME2'].includes(header.string('x00280004') ?? '')
	)
		return 'Pixel viewing supports grayscale images only.';
	return undefined;
}

type Vec3 = [number, number, number];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const close = (a: number[], b: number[], tolerance = 0.0001) =>
	a.every((value, i) => Math.abs(value - b[i]) <= tolerance);
const dsNumber = (text: string | undefined, label: string) => {
	if (!text?.trim() || !Number.isFinite(Number(text)))
		throw new Error(`Missing or invalid DICOM ${label}.`);
	return Number(text);
};
function vector(header: DataSet, tag: string, count: number, label: string) {
	const values = header.string(tag)?.split('\\');
	if (values?.length !== count) throw new Error(`Missing or invalid DICOM ${label}.`);
	return values.map((value) => dsNumber(value, label));
}
function uid(header: DataSet, tag: string) {
	const value = header.string(tag);
	if (!value || value.length > 64 || !/^\d+(?:\.\d+)+$/.test(value))
		throw new Error('The series has missing or invalid DICOM identifiers.');
	return value;
}

export async function indexDicomSlice(file: File) {
	const header = await readDicomHeader(file);
	const unsupported = dicomPreviewIssue(header);
	if (unsupported) throw new Error(unsupported);
	const columns = header.uint16('x00280011'),
		rows = header.uint16('x00280010'),
		bits = header.uint16('x00280100'),
		stored = header.uint16('x00280101'),
		high = header.uint16('x00280102'),
		representation = header.uint16('x00280103');
	if (
		!columns ||
		!rows ||
		(bits !== 8 && bits !== 16) ||
		!stored ||
		stored > bits ||
		high !== stored - 1 ||
		(representation !== 0 && representation !== 1)
	)
		throw new Error('Invalid or unsupported DICOM pixel dimensions or bit layout.');
	const pixels = header.elements[PIXEL_DATA];
	const bytesPerPixel = bits / 8;
	const pixelBytes = columns * rows * bytesPerPixel;
	if (
		!pixels ||
		pixels.hadUndefinedLength ||
		(pixels.vr !== undefined && pixels.vr !== 'OW' && (pixels.vr !== 'OB' || bits !== 8)) ||
		pixels.length !== pixelBytes + (pixelBytes % 2) ||
		pixels.dataOffset + pixels.length > file.size
	)
		throw new Error(
			'DICOM pixel data is missing, truncated or inconsistent with the image dimensions.'
		);
	if (header.string('x00281056') && header.string('x00281056') !== 'LINEAR')
		throw new Error('Nonlinear DICOM window functions are not supported.');
	const presentation = header.string('x20500020');
	if (
		header.elements.x00283000 ||
		header.elements.x00283010 ||
		header.elements.x20500010 ||
		(presentation && presentation !== 'IDENTITY')
	)
		throw new Error('DICOM modality, VOI or presentation lookup tables are not supported.');
	const spacing = vector(header, 'x00280030', 2, 'pixel spacing') as [number, number];
	const position = vector(header, 'x00200032', 3, 'image position') as Vec3;
	const orientation = vector(header, 'x00200037', 6, 'image orientation');
	const row = orientation.slice(0, 3) as Vec3,
		column = orientation.slice(3) as Vec3;
	const aspect = (columns * spacing[1]) / (rows * spacing[0]);
	if (
		spacing.some((n) => n <= 0) ||
		!Number.isFinite(aspect) ||
		aspect <= 0 ||
		!close([dot(row, row), dot(column, column), dot(row, column)], [1, 1, 0])
	)
		throw new Error('Invalid DICOM image geometry.');
	const slopeText = header.string('x00281053'),
		interceptText = header.string('x00281052');
	if ((slopeText === undefined) !== (interceptText === undefined))
		throw new Error('DICOM rescale requires both slope and intercept.');
	const slope = slopeText === undefined ? 1 : dsNumber(slopeText, 'rescale slope');
	const intercept = interceptText === undefined ? 0 : dsNumber(interceptText, 'rescale intercept');
	if (slope === 0) throw new Error('DICOM rescale slope must not be zero.');
	const center = Number(header.string('x00281050', 0) ?? NaN);
	const width = Number(header.string('x00281051', 0) ?? NaN);
	const instance = uid(header, 'x00080018');
	if (instance !== uid(header, 'x00020003'))
		throw new Error('DICOM instance identifiers disagree.');
	return {
		file,
		columns,
		rows,
		spacing,
		position,
		orientation,
		row,
		column,
		study: uid(header, 'x0020000d'),
		series: uid(header, 'x0020000e'),
		frame: uid(header, 'x00200052'),
		instance,
		syntax: SYNTAXES[header.string('x00020010')!],
		invert: header.string('x00280004') === 'MONOCHROME1',
		bytesPerPixel,
		pixelBytes,
		offset: pixels.dataOffset,
		stored,
		signed: representation === 1,
		slope,
		intercept,
		window:
			Number.isFinite(center) && Number.isFinite(width) && width >= 1
				? { center, width }
				: undefined
	};
}

type IndexedSlice = Awaited<ReturnType<typeof indexDicomSlice>>;

export function orderDicomStack(slices: IndexedSlice[]) {
	const first = slices[0];
	if (!first) throw new Error('Choose at least one DICOM image.');
	const instances = new Set<string>();
	const [a, b, c] = first.row,
		[d, e, f] = first.column;
	const normal: Vec3 = [b * f - c * e, c * d - a * f, a * e - b * d];
	const stack = slices
		.map((slice) => {
			if (
				slice.study !== first.study ||
				slice.series !== first.series ||
				slice.frame !== first.frame ||
				slice.columns !== first.columns ||
				slice.rows !== first.rows ||
				!close(slice.spacing, first.spacing) ||
				!close(slice.orientation, first.orientation)
			)
				throw new Error('The selected files do not form one DICOM stack with matching geometry.');
			if (instances.has(slice.instance))
				throw new Error('The series contains a duplicate DICOM instance.');
			instances.add(slice.instance);
			const location = dot(normal, slice.position);
			if (!Number.isFinite(location)) throw new Error('The series has an invalid slice position.');
			return { slice, location };
		})
		.sort((left, right) => left.location - right.location);
	if (stack.some(({ location }, i) => i > 0 && location - stack[i - 1].location <= 0.0001))
		throw new Error(
			'Slices share a position. Multiple acquisitions in one DICOM series are not supported.'
		);
	return stack;
}

export async function decodeDicomSlice(slice: IndexedSlice) {
	const bytes = await slice.file.slice(slice.offset, slice.offset + slice.pixelBytes).arrayBuffer();
	if (bytes.byteLength !== slice.pixelBytes) throw new Error('DICOM pixel data is truncated.');
	const source = new DataView(bytes);
	const samples = new Float64Array(slice.columns * slice.rows);
	const range = 2 ** slice.stored;
	let minimum = Infinity,
		maximum = -Infinity;
	for (let i = 0; i < samples.length; i++) {
		const word = slice.bytesPerPixel === 1 ? source.getUint8(i) : source.getUint16(i * 2, true);
		const stored = word % range;
		const raw = slice.signed && stored >= range / 2 ? stored - range : stored;
		const value = raw * slice.slope + slice.intercept;
		if (!Number.isFinite(value)) throw new Error('DICOM rescale produced a non-finite value.');
		samples[i] = value;
		minimum = Math.min(minimum, value);
		maximum = Math.max(maximum, value);
	}
	if (!Number.isFinite(maximum - minimum))
		throw new Error('DICOM rescale produced an invalid display range.');
	return {
		samples,
		minimum,
		maximum,
		invert: slice.invert,
		columns: slice.columns,
		rows: slice.rows,
		spacing: slice.spacing,
		window: slice.window,
		syntax: slice.syntax
	};
}

export type LocalDicomImage = Awaited<ReturnType<typeof decodeDicomSlice>>;
export type LocalDicomRequest =
	| { type: 'open'; files: File[] }
	| { type: 'slice'; index: number; requestId: number };
export type LocalDicomResponse =
	| { type: 'progress'; completed: number; total: number }
	| { type: 'ready'; count: number }
	| { type: 'image'; requestId: number; index: number; location: number; image: LocalDicomImage }
	| { type: 'error'; message: string; requestId?: number };
