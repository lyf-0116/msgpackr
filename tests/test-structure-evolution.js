import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Packr, Unpackr } from '../node-index.js';

const meta = new Packr({ useRecords: false });
const baseKeys = ['symbol', 'price', 'volume'];
const v2Keys = ['symbol', 'price', 'volume', 'indicator'];

function encodeTable(table) {
	return Buffer.from(meta.pack(table.map((keys) => keys.slice())));
}

function decodeTable(blob) {
	return meta.unpack(blob).map((keys) => keys.map(String));
}

function makeTick(index, extra = {}) {
	return {
		symbol: index % 3 === 0 ? 'AAPL' : index % 3 === 1 ? 'MSFT' : 'BTCUSDT',
		price: 100 + (index % 997) / 10 + index * 0.0001,
		volume: 1000 + (index % 5000),
		indicator: ((index % 31) - 15) * 0.25,
		...extra
	};
}

function memoryStore(initial = [baseKeys]) {
	let table = initial.map((keys) => keys.slice());
	return {
		getStructures() {
			return table.map((keys) => keys.slice());
		},
		saveStructures(structures, isCompatible) {
			const current = table.map((keys) => keys.slice());
			const compatible = typeof isCompatible === 'function' ? isCompatible(current) : true;
			if (!compatible)
				return false;
			table = structures.map((keys) => Array.isArray(keys) ? keys.slice() : keys);
			return true;
		},
		blob() {
			return encodeTable(table);
		}
	};
}

suite('market record structure evolution', () => {
	test('same archive decodes field-by-field identically on two readers', () => {
		const store = memoryStore([baseKeys]);
		const writer = new Packr({ getStructures: store.getStructures, saveStructures: store.saveStructures, maxSharedStructures: 64 });
		const records = Array.from({ length: 120 }, (_, index) => makeTick(index));
		const archive = Buffer.concat(records.map((record) => writer.pack(record)));
		const tableBlob = store.blob();
		assert.deepEqual(decodeTable(tableBlob), [baseKeys, v2Keys]);
		const readers = [
			new Unpackr({ getStructures: () => decodeTable(tableBlob) }),
			new Unpackr({ getStructures: () => decodeTable(tableBlob) })
		];
		const decoded = readers.map((reader) => reader.unpackMultiple(archive));
		assert.deepEqual(decoded[0], records);
		assert.deepEqual(decoded[1], records);
		for (let index = 0; index < records.length; index++)
			assert.deepEqual(decoded[0][index], decoded[1][index]);
	});

	test('stale old table decodes appended and reordered additive fields correctly', () => {
		const canonical = [baseKeys.slice(), v2Keys.slice()];
		const record = makeTick(12, { indicator: -3.25 });
		const buffer = new Packr({ structures: canonical.map((keys) => keys.slice()), maxSharedStructures: 64 }).pack(record);
		assert.equal(buffer[0], 0x41);
		const reader = new Unpackr({ structures: [baseKeys.slice()], getStructures: () => canonical.map((keys) => keys.slice()) });
		for (let repeat = 0; repeat < 10; repeat++)
			assert.deepEqual(reader.unpack(buffer), record);

		const insertedKeys = ['symbol', 'indicator', 'price', 'volume'];
		const insertedRecord = { symbol: 'AAPL', indicator: 42.5, price: 188.5, volume: 12345 };
		const insertedBuffer = new Packr({ structures: [insertedKeys.slice()], maxSharedStructures: 64 }).pack(insertedRecord);
		const insertedReader = new Unpackr({ structures: [baseKeys.slice()], getStructures: () => [insertedKeys.slice()] });
		assert.deepEqual(insertedReader.unpack(insertedBuffer), insertedRecord);

		const many = Buffer.concat(Array.from({ length: 200 }, (_, index) => {
			const value = { ...insertedRecord, indicator: index * 0.5, price: 100 + index, volume: 1000 + index };
			return new Packr({ structures: [insertedKeys.slice()], maxSharedStructures: 64 }).pack(value);
		}));
		const streamReader = new Unpackr({ structures: [baseKeys.slice()], getStructures: () => [insertedKeys.slice()] });
		const decoded = streamReader.unpackMultiple(many);
		assert.equal(decoded.length, 200);
		decoded.forEach((value, index) => {
			assert.equal(value.indicator, index * 0.5);
			assert.equal(value.price, 100 + index);
			assert.equal(value.volume, 1000 + index);
		});
	});

	test('concurrent writers converge and their first messages use complete structures', () => {
		const store = memoryStore([baseKeys]);
		const options = { maxSharedStructures: 64, getStructures: store.getStructures, saveStructures: store.saveStructures };
		const writerA = new Packr({ ...options, structures: [baseKeys.slice()] });
		const writerB = new Packr({ ...options, structures: [baseKeys.slice()] });
		const recordA = makeTick(1, { indicator: 11 });
		const recordB = makeTick(2, { indicator: 22, bid: 188.49 });
		const bufferA = writerA.pack(recordA);
		const bufferB = writerB.pack(recordB);
		const table = decodeTable(store.blob());
		assert.equal(table.length, 3);
		const reader = new Unpackr({ getStructures: () => table.map((keys) => keys.slice()) });
		assert.deepEqual(reader.unpack(bufferA), recordA);
		assert.deepEqual(reader.unpack(bufferB), recordB);
		const nextRecord = makeTick(3, { indicator: 23, bid: 188.5 });
		assert.deepEqual(reader.unpack(writerB.pack(nextRecord)), nextRecord);
	});

	test('identical additive upgrade from two replicas does not count a conflict', () => {
		const store = memoryStore([baseKeys]);
		let compatibilityDeclines = 0;
		const saveStructures = (structures, isCompatible) => {
			const current = store.getStructures();
			if (!isCompatible(current)) {
				compatibilityDeclines++;
				return false;
			}
			return store.saveStructures(structures, () => true);
		};
		const options = { maxSharedStructures: 64, getStructures: store.getStructures, saveStructures };
		const writerA = new Packr({ ...options, structures: [baseKeys.slice()] });
		const writerB = new Packr({ ...options, structures: [baseKeys.slice()] });
		const record = makeTick(7, { indicator: 12.5 });
		writerA.pack(record);
		const bufferB = writerB.pack(record);
		assert.equal(compatibilityDeclines, 0);
		assert.deepEqual(decodeTable(store.blob()), [baseKeys, v2Keys]);
		const reader = new Unpackr({ getStructures: () => decodeTable(store.blob()) });
		assert.deepEqual(reader.unpack(bufferB), record);
		const nextRecord = makeTick(8, { indicator: 99 });
		assert.deepEqual(reader.unpack(writerB.pack(nextRecord)), nextRecord);
	});

	test('repacking and repeated structure saves keep the indicator aligned', () => {
		const store = memoryStore([]);
		const writer = new Packr({
			useRecords: true,
			maxSharedStructures: 64,
			maxOwnStructures: 256,
			getStructures: store.getStructures,
			saveStructures: store.saveStructures
		});
		for (let cycle = 0; cycle < 12; cycle++) {
			const record = {
				id: cycle,
				symbol: 'AAPL',
				price: 188.25 + cycle,
				volume: 1000 + cycle,
				indicator: -12.5 + cycle * 0.25,
				attr: `x${cycle % 6}`
			};
			const buffer = writer.pack(record);
			assert.deepEqual(new Unpackr({ getStructures: store.getStructures }).unpack(buffer), record);
			const repacked = writer.pack(record);
			const persistedReader = new Unpackr({ getStructures: () => decodeTable(store.blob()) });
			assert.deepEqual(persistedReader.unpack(repacked), record);
		}
	});

	test('packing ten thousand market ticks stays fast and stable', function () {
		this.timeout(15000);
		const count = 10000;
		const records = Array.from({ length: count }, (_, index) => makeTick(index));
		const packr = new Packr({ structures: [v2Keys.slice()], maxSharedStructures: 64 });
		for (const record of records)
			packr.pack(record);
		const latencies = [];
		const start = performance.now();
		for (const record of records) {
			const oneStart = performance.now();
			packr.pack(record);
			latencies.push(performance.now() - oneStart);
		}
		const elapsedMs = performance.now() - start;
		const throughput = count / (elapsedMs / 1000);
		latencies.sort((first, second) => first - second);
		const p99 = latencies[Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.99) - 1)];
		console.log(`market structure benchmark: ${Math.round(throughput)} records/s, p99 ${p99.toFixed(4)}ms, total ${elapsedMs.toFixed(2)}ms`);
		assert.ok(throughput >= 10000, `throughput ${throughput} is unexpectedly low`);
		assert.ok(p99 <= 50, `p99 latency ${p99}ms is unexpectedly high`);
	});
});
