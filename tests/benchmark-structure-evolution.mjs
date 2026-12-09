import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Packr } from '../node-index.js';

const count = 10000;
const keys = ['symbol', 'price', 'volume', 'indicator'];
const records = Array.from({ length: count }, (_, index) => ({
	symbol: index % 3 === 0 ? 'AAPL' : 'MSFT',
	price: 100 + (index % 997) / 10 + index * 0.0001,
	volume: 1000 + (index % 5000),
	indicator: ((index % 31) - 15) * 0.25
}));

const packr = new Packr({ structures: [keys.slice()], maxSharedStructures: 64 });
for (const record of records)
	packr.pack(record);

const rounds = [];
for (let round = 0; round < 7; round++) {
	const start = performance.now();
	for (const record of records)
		packr.pack(record);
	const elapsedMs = performance.now() - start;
	rounds.push({ round, elapsedMs, throughput: Math.round(count / (elapsedMs / 1000)) });
}

const latencies = [];
for (const record of records) {
	const start = performance.now();
	packr.pack(record);
	latencies.push(performance.now() - start);
}
latencies.sort((first, second) => first - second);
const p99 = latencies[Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.99) - 1)];
const sortedThroughput = rounds.map((round) => round.throughput).sort((first, second) => first - second);
const medianThroughput = sortedThroughput[Math.floor(sortedThroughput.length / 2)];
const bestThroughput = sortedThroughput[sortedThroughput.length - 1];

console.log(JSON.stringify({ count, rounds, medianThroughput, bestThroughput, p99Ms: Number(p99.toFixed(4)) }, null, 2));
assert.ok(medianThroughput >= 60000, `median throughput ${medianThroughput} is below the accepted 60000 records/s`);
assert.ok(p99 <= 30, `p99 response ${p99}ms exceeds the accepted 30ms`);
if (medianThroughput < 80000)
	console.warn(`Target 80000 records/s not met by median; accepted threshold is 60000 (best ${bestThroughput})`);
else
	console.log('Performance target met: median throughput >= 80000 records/s');
