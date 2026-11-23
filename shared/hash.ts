// Small, dependency-free string hash (FNV-1a, 32 bit) for "has this changed since I drew it?".
// Not for security: the server always compares the exact text.
export function fnv(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(36)
}
