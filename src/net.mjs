// IPv4 allowlist. Docker keeps the client's source address on published ports, so this check
// still sees the real LAN client. IPv6 clients are refused (the LAN here is IPv4 only).

function toInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

/** "a.b.c.d/n,..." to [{ base, mask }]. Throws on a bad entry so a typo cannot open the server. */
export function parseCidrs(list) {
  return list.split(',').map((s) => s.trim()).filter(Boolean).map((entry) => {
    const [ip, bits = '32'] = entry.split('/');
    const base = toInt(ip);
    const n = Number(bits);
    if (base === null || !Number.isInteger(n) || n < 0 || n > 32) throw new Error(`bad CIDR "${entry}"`);
    const mask = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
    return { base: (base & mask) >>> 0, mask };
  });
}

export function ipAllowed(remote, cidrs) {
  const ip = toInt(remote.replace(/^::ffff:/, ''));
  if (ip === null) return false;
  return cidrs.some(({ base, mask }) => ((ip & mask) >>> 0) === base);
}
