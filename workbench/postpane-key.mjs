// 对照驿窗 handoff/book.rs 的 key 和 gate/book_io.rs 的归档文件名。
// Rust DefaultHasher 当前使用零密钥 SipHash-1-3，str 末尾追加 0xff。
// 这只能发现文件错配，不能证明作者身份。格式变化时停在待核对。
export function postpaneKey(text) {
  const bytes = Buffer.concat([Buffer.from(text.trim()), Buffer.from([255])]);
  const u64 = n => BigInt.asUintN(64, n);
  const rotate = (x, n) => u64(x << n) | (x >> (64n - n));
  let a = 0x736f6d6570736575n, b = 0x646f72616e646f6dn, c = 0x6c7967656e657261n, d = 0x7465646279746573n;
  function round() {
    a = u64(a + b); b = rotate(b, 13n) ^ a; a = rotate(a, 32n);
    c = u64(c + d); d = rotate(d, 16n) ^ c;
    a = u64(a + d); d = rotate(d, 21n) ^ a;
    c = u64(c + b); b = rotate(b, 17n) ^ c; c = rotate(c, 32n);
  }
  function mix(word) { d ^= word; round(); a ^= word; }
  let i = 0;
  for (; i + 8 <= bytes.length; i += 8) mix(bytes.readBigUInt64LE(i));
  let tail = BigInt(bytes.length & 255) << 56n;
  for (; i < bytes.length; i++) tail |= BigInt(bytes[i]) << BigInt((i % 8) * 8);
  mix(tail);
  c ^= 255n;
  round(); round(); round();
  return (a ^ b ^ c ^ d).toString(16).padStart(16, '0');
}
