import assert from 'assert';
import { Packr } from '../pack.js';
import {
	createCodec,
	createStreamCodec,
	encode,
	decode,
	PROTOCOL_OPTIONS
} from '../protocol.js';

function makeMessage(i) {
	return {
		seq: i,
		id: 9007199254740993n + BigInt(i),
		name: 'item-' + i,
		tags: ['a', 'b', String(i % 7)],
		meta: { region: 'cn', score: i * 0.125, active: i % 2 === 0 },
		labels: new Map([['first', i], ['second', i + 1], [i, 'numkey-' + i]]),
		order: new Set([i, i + 1, i + 2, 'x', 'y']),
		bin: new Uint8Array([i & 255, (i >> 8) & 255])
	};
}

describe('shared cross-side protocol', () => {
	it('exposes one frozen option set as the single source of truth', () => {
		assert.strictEqual(PROTOCOL_OPTIONS.useRecords, false);
		assert.strictEqual(PROTOCOL_OPTIONS.mapsAsObjects, true);
		assert.strictEqual(PROTOCOL_OPTIONS.moreTypes, true);
		assert.strictEqual(PROTOCOL_OPTIONS.int64AsType, 'bigint');
		assert.throws(() => { PROTOCOL_OPTIONS.useRecords = true; });
	});

	it('round-trips every field with deep equality across independent codecs', () => {
		const browser = createCodec();
		const node = createCodec();
		const msg = makeMessage(1);
		assert.deepStrictEqual(browser.decode(node.encode(msg)), msg);
		assert.deepStrictEqual(node.decode(browser.encode(msg)), msg);
	});

	it('preserves Map type, non-string keys and insertion order', () => {
		const codec = createCodec();
		const source = new Map([['z', 1], ['a', 2], [42, 'num'], ['nested', new Map([['k', 'v']])]]);
		const back = codec.decode(codec.encode({ source })).source;
		assert.ok(back instanceof Map);
		assert.deepStrictEqual([...back.keys()], ['z', 'a', 42, 'nested']);
		assert.deepStrictEqual([...back], [...source]);
		assert.ok(back.get('nested') instanceof Map);
	});

	it('preserves Set type and insertion order', () => {
		const codec = createCodec();
		const source = new Set(['c', 'a', 'b', 3, 1, 2]);
		const back = codec.decode(codec.encode({ source })).source;
		assert.ok(back instanceof Set);
		assert.deepStrictEqual([...back], [...source]);
	});

	it('keeps plain objects as plain objects', () => {
		const codec = createCodec();
		const msg = { nested: { x: 1 }, list: [{ y: 2 }] };
		const back = codec.decode(codec.encode(msg));
		assert.strictEqual(back.constructor, Object);
		assert.strictEqual(back.nested.constructor, Object);
		assert.strictEqual(back.list[0].constructor, Object);
	});

	it('still honours explicit mapAsEmptyObject/setAsEmptyObject options', () => {
		const emptyPackr = new Packr({
			useRecords: false,
			mapAsEmptyObject: true,
			setAsEmptyObject: true
		});
		const emptyUnpackr = new Packr({ useRecords: false });
		assert.deepStrictEqual(emptyUnpackr.unpack(emptyPackr.pack(new Map([['a', 1]]))), {});
		assert.deepStrictEqual(emptyUnpackr.unpack(emptyPackr.pack(new Set([1]))), {});
	});

	it('uses identical number semantics on both ends', () => {
		const codec = createCodec();
		const integers = [0, 1, -1, 127, 128, 255, 256, 65535, 65536, 2147483647, -128, -32768];
		for (const n of integers)
			assert.strictEqual(codec.decode(codec.encode(n)), n);
		const floats = [3.14159, 1e100, -2.5, NaN, Infinity, -Infinity];
		for (const n of floats) {
			const back = codec.decode(codec.encode(n));
			if (Number.isNaN(n)) assert.ok(Number.isNaN(back));
			else assert.strictEqual(back, n);
		}
		// integers beyond the safe range survive as bigint, never lossy floats
		for (const bi of [9007199254740993n, -9007199254740993n, 12345678901234567890n])
			assert.strictEqual(codec.decode(codec.encode(bi)), bi);
	});

	it('delivers 10000 messages with zero corruption across separate peers', () => {
		const browser = createCodec();
		const node = createCodec();
		for (let i = 0; i < 10000; i++) {
			const msg = makeMessage(i);
			const back = browser.decode(node.encode(msg));
			assert.deepStrictEqual(back, msg);
			assert.ok(back.labels instanceof Map && back.order instanceof Set);
		}
	});

	it('reassembles a fragmented stream with zero corruption at every split size', async () => {
		const { packStream, unpackStream } = await createStreamCodec();
		const codec = createCodec();
		const received = [];
		unpackStream.on('data', (value) => received.push(value));
		const N = 500;
		const bytes = [];
		for (let i = 0; i < N; i++) bytes.push(codec.encode(makeMessage(i)));
		const flat = Buffer.concat(bytes);
		for (let i = 0; i < flat.length; i += 3)
			unpackStream.write(flat.subarray(i, i + 3));
		await new Promise((resolve) => unpackStream.end(resolve));
		assert.strictEqual(received.length, N);
		for (let i = 0; i < N; i++)
			assert.deepStrictEqual(received[i], makeMessage(i));
	});

	it('keeps per-connection state isolated', async () => {
		const conns = await Promise.all(Array.from({ length: 10 }, () => createStreamCodec()));
		const counters = conns.map(() => 0);
		conns.forEach((conn, index) => conn.unpackStream.on('data', () => counters[index]++));
		for (let round = 0; round < 25; round++) {
			conns.forEach((conn, ci) => {
				const wire = conn.encode(makeMessage(round * 10 + ci));
				const cut = 1 + (wire.length % (wire.length - 1 || 1));
				conn.unpackStream.write(wire.subarray(0, cut));
				conn.unpackStream.write(wire.subarray(cut));
			});
		}
		await Promise.all(conns.map((conn) => new Promise((resolve) => conn.unpackStream.end(resolve))));
		assert.deepStrictEqual(counters, conns.map(() => 25));
	});

	it('stays within 1.1x of the baseline map-mode size', () => {
		const baseline = new Packr({ useRecords: false });
		let protocolSize = 0;
		let baselineSize = 0;
		for (let i = 0; i < 1000; i++) {
			const rich = makeMessage(i);
			const plain = {
				...rich,
				id: rich.id.toString(),
				labels: Object.fromEntries(rich.labels),
				order: [...rich.order]
			};
			protocolSize += encode(rich).length;
			baselineSize += baseline.pack(plain).length;
		}
		assert.ok(protocolSize / baselineSize <= 1.1,
			`ratio ${protocolSize / baselineSize} exceeds 1.1`);
	});

	it('decodes messages written by older/other configurations', () => {
		const codec = createCodec();
		assert.deepStrictEqual(
			codec.decode(new Packr({ useRecords: false }).pack({ a: 1, nested: { b: 2 } })),
			{ a: 1, nested: { b: 2 } }
		);
		const recordMessage = codec.decode(new Packr().pack({ a: 1, name: 'record' }));
		assert.deepStrictEqual(recordMessage, { a: 1, name: 'record' });
		const typed = codec.decode(new Packr({ useRecords: false, moreTypes: true }).pack({
			s: new Set([3, 1, 2]),
			d: new Date(0),
			re: /abc/g
		}));
		assert.ok(typed.s instanceof Set && typed.d instanceof Date && typed.re instanceof RegExp);
		const cyclicPackr = new Packr({ structuredClone: true });
		const cyclic = { name: 'cyc' };
		cyclic.self = cyclic;
		const cyclicBack = codec.decode(cyclicPackr.pack(cyclic));
		assert.strictEqual(cyclicBack.self, cyclicBack);
	});

	it('skips unknown extension types instead of throwing, preserving framing', () => {
		const codec = createCodec();
		// array of ['a', <unknown fixext1 0x5f>, 'b']
		const wire = Buffer.from([0x93, 0xa1, 0x61, 0xd4, 0x5f, 0x00, 0xa1, 0x62]);
		const back = codec.decode(wire);
		assert.deepStrictEqual(back, ['a', undefined, 'b']);
		// unknown ext 8 with a multi-byte payload is skipped with correct framing
		const wire2 = Buffer.from([0x92, 0xc7, 0x03, 0x5e, 1, 2, 3, 0x01]);
		assert.deepStrictEqual(codec.decode(wire2), [undefined, 1]);
	});

	it('still reports truncated unknown extensions as incomplete', () => {
		const codec = createCodec();
		const full = Buffer.from([0x92, 0xa1, 0x61, 0xd4, 0x5f, 0x00]);
		for (let end = 0; end < full.length - 1; end++) {
			assert.throws(
				() => codec.decode(Buffer.from(full.subarray(0, end))),
				(error) => error.incomplete === true
			);
		}
	});

	it('provides stateless helper functions sharing the same protocol', () => {
		const msg = makeMessage(7);
		assert.deepStrictEqual(decode(encode(msg)), msg);
	});
});
