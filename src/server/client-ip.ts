/**
 * The client address for rate limiting, taken from X-Forwarded-For.
 *
 * Proxies APPEND the address they saw to this header, so entries to the left can be forged by the client.
 * We count from the right: with `trustedHops` = 1 (default) the last entry is the address the single trusted
 * proxy (Vercel, Caddy, nginx) saw. Set TRUSTED_PROXY_HOPS to the number of trusted proxies in front of the app
 * (for example 2 for a CDN plus a reverse proxy). Falls back to x-real-ip. Returns undefined when unknown.
 */
export function clientIpFrom(forwardedFor: string | null, realIp: string | null, trustedHops = 1): string | undefined {
  const hops = Number.isInteger(trustedHops) && trustedHops >= 1 ? trustedHops : 1;
  const parts = (forwardedFor ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  // Fewer entries than trusted hops means the request did not pass through every proxy we expect, so the left-hand
  // entries cannot be trusted: use the rightmost (the address our nearest proxy saw), never the first.
  if (parts.length > 0) return parts.length >= hops ? parts[parts.length - hops] : parts[parts.length - 1];
  return realIp?.trim() || undefined;
}

/**
 * The client address for a request. When CLIENT_IP_HEADER names a header that the hosting edge always overwrites
 * (Netlify: x-nf-client-connection-ip), that header wins, because an edge that passes X-Forwarded-For through
 * unchanged lets a client choose its own rate-limit bucket. Otherwise the X-Forwarded-For rules above apply.
 */
export function clientIpFromRequest(
  headers: { get(name: string): string | null },
  source: Record<string, string | undefined> = process.env,
): string | undefined {
  const edgeHeader = source.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (edgeHeader && /^[a-z0-9-]+$/.test(edgeHeader)) {
    const edgeValue = headers.get(edgeHeader)?.split(",")[0]?.trim();
    if (edgeValue) return edgeValue;
  }
  return clientIpFrom(headers.get("x-forwarded-for"), headers.get("x-real-ip"), trustedProxyHops(source));
}

export function trustedProxyHops(source: Record<string, string | undefined> = process.env): number {
  const value = Number(source.TRUSTED_PROXY_HOPS);
  return Number.isInteger(value) && value >= 1 && value <= 5 ? value : 1;
}
