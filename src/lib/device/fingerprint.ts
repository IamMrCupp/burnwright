// A quick fingerprint of a buffer's bytes, to tell whether a remembered
// file is still the one burnwright had open. Not a security check: it only
// has to notice a file that was rewritten since, and the size is compared
// alongside it.

/** Two FNV-1a lanes over `bytes`, as 16 hex digits. */
export function fingerprint(bytes: Uint8Array): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    a = Math.imul(a ^ bytes[i], 0x01000193);
    b = Math.imul(b ^ bytes[i] ^ (i & 0xff), 0x01000193) + 0x9e3779b9;
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return hex(a) + hex(b);
}
