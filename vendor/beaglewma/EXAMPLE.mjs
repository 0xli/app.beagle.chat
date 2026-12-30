// node test/wasm.mjs <in.wma> <out.wav>: decode with the browser build, print code, seconds, rate, channels.
import fs from 'node:fs';
import create from '../build/wasm/beaglewma.mjs';
const m = await create();
const src = fs.readFileSync(process.argv[2]);
const p = m._malloc(src.length), o = m._malloc(8), info = m._malloc(56);
m.HEAPU8.set(src, p); m.HEAPU8.fill(0, o, o + 8);
const t = Date.now();
// int64 max_out_bytes goes in as two halves (low, high); the BigInt form is for builds with WASM_BIGINT.
let r; const max = 2n ** 31n - 4096n;
try { r = m._beagle_wma_memory(p, src.length, o, o + 4, max, 0, info); }
catch { r = m._beagle_wma_memory(p, src.length, o, o + 4, Number(max), 0, 0, info); }
const out = m.getValue(o, '*'), n = m.getValue(o + 4, 'i32') >>> 0;
console.log('code', r, 'bytes', n, 'sec', m.getValue(info, 'double').toFixed(2), 'rate', m.getValue(info + 8, 'i32'), 'ch', m.getValue(info + 12, 'i32'), 'codec', m.UTF8ToString(info + 16), 'ms', Date.now() - t);
if (r === 0) { fs.writeFileSync(process.argv[3], m.HEAPU8.subarray(out, out + n)); m._beagle_wma_free(out); }
