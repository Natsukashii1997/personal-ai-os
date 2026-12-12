// 读 Chrome 截出来的 PNG（8 位、RGB 或 RGBA、不隔行），比两张图哪里不一样。只用 Node 自带的解压，不装图像库。
import zlib from 'node:zlib';

export function readPng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG');
  let width, height, type, idat = [];
  for (let at = 8; at < buf.length;) {
    const len = buf.readUInt32BE(at), kind = buf.toString('latin1', at + 4, at + 8), body = buf.subarray(at + 8, at + 8 + len);
    if (kind === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); type = body[9];
      if (body[8] !== 8 || ![2, 6].includes(type) || body[12] !== 0) throw new Error(`只读 8 位、RGB 或 RGBA、不隔行的 PNG（位深 ${body[8]}、类型 ${type}、隔行 ${body[12]}）`);
    } else if (kind === 'IDAT') idat.push(body);
    at += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), bpp = type === 6 ? 4 : 3, stride = width * bpp;
  const px = Buffer.alloc(width * height * 4), prev = Buffer.alloc(stride), cur = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i += 1) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const add = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      if (add === undefined) throw new Error(`第 ${y} 行的过滤类型 ${f} 不认识`);
      cur[i] = (line[i] + add) & 255;
    }
    for (let x = 0; x < width; x += 1) {
      cur.copy(px, (y * width + x) * 4, x * bpp, x * bpp + 3);
      px[(y * width + x) * 4 + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    cur.copy(prev);
  }
  return { width, height, px };
}

// 两张图差几个像素、差在哪一块（左、上、右、下，含边）；尺寸不同直接报。
// tolerance：每个颜色通道差这么多以内算一样（默认 0，逐位相同）
export function diffPng(a, b, { tolerance = 0 } = {}) {
  const A = readPng(a), B = readPng(b);
  if (A.width !== B.width || A.height !== B.height) return { size: `${A.width}×${A.height} 对 ${B.width}×${B.height}`, count: Infinity };
  let count = 0, l = Infinity, t = Infinity, r = -1, d = -1;
  for (let i = 0; i < A.px.length; i += 4) {
    if (A.px.readUInt32BE(i) === B.px.readUInt32BE(i)) continue;
    if (tolerance && Math.max(Math.abs(A.px[i] - B.px[i]), Math.abs(A.px[i + 1] - B.px[i + 1]), Math.abs(A.px[i + 2] - B.px[i + 2]), Math.abs(A.px[i + 3] - B.px[i + 3])) <= tolerance) continue;
    const x = (i / 4) % A.width, y = Math.floor(i / 4 / A.width);
    count += 1; l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x); d = Math.max(d, y);
  }
  return { count, box: count ? [l, t, r, d] : null };
}
