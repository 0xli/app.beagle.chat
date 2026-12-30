// Kept separate so users can replace the LGPL decoder module.
export const WAV_LIMIT = 512 * 1024 * 1024;
export async function decodeWma(bytes, max = WAV_LIMIT) {
  const { default: create } = await import('./beaglewma.mjs');
  const m = await create({ printErr() {} });
  const p = m._malloc(bytes.byteLength), o = m._malloc(8), info = m._malloc(56);
  if (!p || !o || !info) throw new Error('memory');
  let out = 0;
  try {
    m.HEAPU8.set(new Uint8Array(bytes), p);
    m.HEAPU8.fill(0, o, o + 8);
    const code = m._beagle_wma_memory(p, bytes.byteLength, o, o + 4, max, 0, 0, info);
    out = m.getValue(o, '*');
    if (code !== 0) return { code };
    const n = m.getValue(o + 4, 'i32') >>> 0;
    return { code, wav: m.HEAPU8.slice(out, out + n).buffer };
  } finally {
    if (out) m._beagle_wma_free(out);
    m._free(p); m._free(o); m._free(info);
  }
}
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof document === 'undefined') {
  self.onmessage = async ({ data }) => {
    try {
      const result = await decodeWma(data.bytes);
      self.postMessage(result, result.wav ? [result.wav] : []);
    } catch { self.postMessage({ code: -4 }); }
  };
}
