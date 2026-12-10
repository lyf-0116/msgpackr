import { Packr, addExtension } from './pack.js';
import { Unpackr } from './unpack.js';

// Extension type id for an explicitly-typed Map on the wire. Built-in ids in
// use are 0 (undefined), 0x42 (bigint), 0x62 (string bundle), 0x65 (error),
// 0x69/0x70 (structured-clone id/pointer), 0x73 (Set), 0x74 (typed array),
// 0x78 (RegExp) and 0xff (Date); 0x27 sits clear of all of them.
const MAP_EXTENSION_TYPE = 0x27;

let mapExtensionRegistered = false;

// A Map cannot be told apart from a plain object from its MessagePack map
// header alone, so the protocol wraps every Map in a typed extension carrying
// its ordered [key, value] entries. Plain objects stay plain maps, Sets keep
// the built-in 0x73 extension, and insertion order is preserved on both.
function registerMapExtension() {
	if (mapExtensionRegistered)
		return;
	addExtension({
		Class: Map,
		type: MAP_EXTENSION_TYPE,
		write: (map) => Array.from(map),
		read: (entries) => new Map(entries)
	});
	mapExtensionRegistered = true;
}

// Single source of truth for the wire protocol shared by the browser and Node
// sides. Every encoder/decoder (one-shot message or per-connection stream) is
// built from these options so neither peer can invent a framing the other one
// cannot read.
//
// Design notes mapping to the cross-side failure modes:
//  - useRecords:false disables the record-structure extension. Record ids are
//    per-connection dictionary state; a packer and an unpacker that did not
//    learn the same shape table silently misframe everything past the first
//    divergence. Plain MessagePack maps carry their own keys, so a message is
//    self-describing on any connection, in any order, after a reconnect.
//  - Maps are wrapped in the explicit Map extension (see above) so they decode
//    back into a Map with non-string keys and insertion order preserved, while
//    plain objects stay plain objects. Sets use the built-in 0x73 extension
//    and also round-trip with order and type intact.
//  - moreTypes:true keeps Set (and the other structured types) on the wire as
//    typed extensions instead of flattening them to arrays/objects.
//  - int64AsType:'bigint' gives one deterministic 64-bit representation on
//    both ends instead of one side writing floats and the other varints.
//  - No useFloat32: every non-integral number keeps full float64 precision, so
//    a value encoded as a number decodes bit-for-bit equal.
registerMapExtension();

export const PROTOCOL_OPTIONS = Object.freeze({
	useRecords: false,
	mapsAsObjects: true,
	moreTypes: true,
	// enabled so legacy messages carrying structured-clone id/pointer
	// extensions (0x69/0x70, including cyclic references) still decode; it adds
	// no bytes to messages that do not use those extensions
	structuredClone: true,
	int64AsType: 'bigint',
	variableMapSize: true,
	copyBuffers: true
});

// Build one independent pair of codecs. Each connection gets its own pair so
// no mutable state (buffers, structure tables) is shared across connections.
export function createCodec(options) {
	const merged = options ? { ...PROTOCOL_OPTIONS, ...options } : PROTOCOL_OPTIONS;
	const packr = new Packr(merged);
	const unpackr = new Unpackr(merged);
	return {
		options: merged,
		packr,
		unpackr,
		encode(value) {
			return packr.pack(value);
		},
		decode(buffer) {
			return unpackr.unpack(buffer);
		}
	};
}

// Per-connection streaming pair. The two streams share identical protocol
// options, and each stream instance owns its own reassembly/structure state.
// The Node stream implementation is imported lazily so bundlers targeting the
// browser never pull in the Node-only `stream` module through this file.
export async function createStreamCodec(options) {
	const merged = options ? { ...PROTOCOL_OPTIONS, ...options } : PROTOCOL_OPTIONS;
	const { PackrStream, UnpackrStream } = await import('./stream.js');
	const packStream = new PackrStream({ ...merged });
	const unpackStream = new UnpackrStream({ ...merged });
	return {
		options: merged,
		packStream,
		unpackStream,
		encode(value) {
			return packStream.packr.pack(value);
		},
		decode(buffer) {
			return unpackStream.unpackr.unpack(buffer);
		}
	};
}

// Convenience stateless helpers for callers that just need a message pair.
const defaultCodec = createCodec();
export const encode = (value) => defaultCodec.encode(value);
export const decode = (buffer) => defaultCodec.decode(buffer);

export { Packr, Unpackr };
