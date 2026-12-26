import { decodeFrame, encodeFrame, setText, TEXT } from '@brian/sync';
import * as Y from 'yjs';
import { call } from './helpers';

type Frame = { header: Record<string, unknown>; payloads: Uint8Array[] };

export const pid = () => `p_${crypto.randomUUID()}`;

/** A device: one sync WebSocket, requests matched to replies by ref, and the pushes it received. */
export class Device {
	private ref = 0;
	private waiting = new Map<number, (frame: Frame) => void>();
	readonly pushes: Frame[] = [];
	private pushWaiters: (() => void)[] = [];
	closed: number | null = null;

	private constructor(readonly ws: WebSocket) {
		// Delivered in order, whatever form the data comes in (a Blob here, an ArrayBuffer in browsers set up for it).
		let queue = Promise.resolve();
		ws.addEventListener('message', (event) => {
			const data = event.data as ArrayBuffer | Blob;
			queue = queue.then(async () => this.deliver(decodeFrame(data instanceof Blob ? await data.arrayBuffer() : data)));
		});
		ws.addEventListener('close', (event) => {
			this.closed = event.code;
		});
	}

	private deliver(frame: Frame): void {
		{
			const ref = frame.header.ref as number | undefined;
			if (ref && this.waiting.has(ref)) {
				this.waiting.get(ref)!(frame);
				this.waiting.delete(ref);
			} else {
				this.pushes.push(frame);
				this.pushWaiters.splice(0).forEach((wake) => wake());
			}
		}
	}

	static async open(ticket: string): Promise<Device> {
		const response = await call(`/sync/socket?ticket=${encodeURIComponent(ticket)}`, { headers: { Upgrade: 'websocket' } });
		if (!response.webSocket) throw new Error(`No socket: ${response.status} ${await response.text()}`);
		response.webSocket.accept();
		return new Device(response.webSocket);
	}

	request(header: Record<string, unknown>, payloads: Uint8Array[] = []): Promise<Frame> {
		const ref = ++this.ref;
		const reply = new Promise<Frame>((resolve) => this.waiting.set(ref, resolve));
		this.ws.send(encodeFrame({ ...header, ref }, payloads));
		return reply;
	}

	/** Waits until at least `count` pushes have arrived. */
	async received(count: number): Promise<Frame[]> {
		for (let i = 0; i < 50 && this.pushes.length < count; i++) {
			await Promise.race([new Promise<void>((wake) => this.pushWaiters.push(wake)), new Promise((r) => setTimeout(r, 20))]);
		}
		return this.pushes;
	}
}

/** A Yjs document holding `text`, as a device would make for a new page. */
export function docOf(text: string): Y.Doc {
	const doc = new Y.Doc();
	doc.getText(TEXT).insert(0, text);
	return doc;
}

/** Changes `doc` to read `text` and returns just that edit, as an update. */
export function edit(doc: Y.Doc, text: string): Uint8Array {
	const before = Y.encodeStateVector(doc);
	doc.transact(() => setText(doc.getText(TEXT), text));
	return Y.encodeStateAsUpdate(doc, before);
}
