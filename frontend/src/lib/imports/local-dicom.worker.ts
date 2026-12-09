import {
	decodeDicomSlice,
	indexDicomSlice,
	orderDicomStack,
	type LocalDicomRequest,
	type LocalDicomResponse
} from './local-dicom';

let stack: ReturnType<typeof orderDicomStack> = [];
const send = (message: LocalDicomResponse, transfer: ArrayBuffer[] = []) =>
	self.postMessage(message, { transfer });

self.onmessage = async ({ data }: MessageEvent<LocalDicomRequest>) => {
	try {
		if (data.type === 'open') {
			const slices: Awaited<ReturnType<typeof indexDicomSlice>>[] = [];
			for (const file of data.files) {
				slices.push(await indexDicomSlice(file));
				if (slices.length % 16 === 0 || slices.length === data.files.length)
					send({ type: 'progress', completed: slices.length, total: data.files.length });
			}
			stack = orderDicomStack(slices);
			send({ type: 'ready', count: stack.length });
		} else {
			const entry = stack[data.index];
			if (!Number.isSafeInteger(data.index) || !entry)
				throw new Error('Slice is outside the DICOM stack.');
			const image = await decodeDicomSlice(entry.slice);
			send(
				{
					type: 'image',
					requestId: data.requestId,
					index: data.index,
					location: entry.location,
					image
				},
				[image.samples.buffer]
			);
		}
	} catch (error) {
		send({
			type: 'error',
			message: error instanceof Error ? error.message : 'The DICOM file could not be decoded.',
			requestId: data.type === 'slice' ? data.requestId : undefined
		});
	}
};
