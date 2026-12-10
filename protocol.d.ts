import { Packr, Unpackr, PackrStream, UnpackrStream, Options } from './index.js';

// Frozen option set shared by every browser/Node codec created by this module.
export const PROTOCOL_OPTIONS: Readonly<Options>;

export interface Codec {
	readonly options: Options;
	readonly packr: Packr;
	readonly unpackr: Unpackr;
	encode(value: any): Buffer | Uint8Array;
	decode(buffer: Buffer | Uint8Array): any;
}

export interface StreamCodec {
	readonly options: Options;
	readonly packStream: PackrStream;
	readonly unpackStream: UnpackrStream;
	encode(value: any): Buffer | Uint8Array;
	decode(buffer: Buffer | Uint8Array): any;
}

// One independent, state-isolated encoder/decoder pair. Create one per peer or
// per logical session; both sides must build their codecs from this module.
export function createCodec(options?: Partial<Options>): Codec;

// One per-connection streaming pair backed by the same protocol options.
export function createStreamCodec(options?: Partial<Options>): Promise<StreamCodec>;

// Stateless helpers backed by a default codec built from PROTOCOL_OPTIONS.
export function encode(value: any): Buffer | Uint8Array;
export function decode(buffer: Buffer | Uint8Array): any;

export { Packr, Unpackr };
