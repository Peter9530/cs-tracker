// Decoder for CS match share codes ("CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx").
// The code is an 18-byte little-endian payload (matchId u64, outcomeId u64, token u16)
// written in base 57, least-significant digit first.
const DICTIONARY = 'ABCDEFGHJKLMNOPQRSTUVWXYZabcdefhijkmnopqrstuvwxyz23456789';
const SHARE_CODE_RE = /^CSGO(-[ABCDEFGHJKLMNOPQRSTUVWXYZabcdefhijkmnopqrstuvwxyz23456789]{5}){5}$/;

export const isShareCode = (code) => typeof code === 'string' && SHARE_CODE_RE.test(code.trim());

/** @returns {{matchId: string, outcomeId: string, token: number}} */
export function decodeShareCode(code) {
  if (!isShareCode(code)) throw new Error(`Not a valid match share code: ${code}`);
  const chars = code.trim().slice(5).replaceAll('-', '');

  let big = 0n;
  for (let i = chars.length - 1; i >= 0; i--) big = big * 57n + BigInt(DICTIONARY.indexOf(chars[i]));

  const bytes = Buffer.alloc(18);
  for (let i = 17; i >= 0; i--) {
    bytes[i] = Number(big & 0xffn);
    big >>= 8n;
  }
  return {
    matchId: bytes.readBigUInt64LE(0).toString(),
    outcomeId: bytes.readBigUInt64LE(8).toString(),
    token: bytes.readUInt16LE(16),
  };
}
