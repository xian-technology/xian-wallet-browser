const BRACKETED_IPV6_HOSTNAME_RE = /^\[(.*)\]$/;

export function normalizeUrlHostname(hostname: string): string {
  const trimmed = hostname.trim();
  const bracketedIpv6 = BRACKETED_IPV6_HOSTNAME_RE.exec(trimmed);
  return (bracketedIpv6?.[1] ?? trimmed).toLowerCase();
}

export function isLoopbackHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const hostname = normalizeUrlHostname(url.hostname);
    return (
      url.protocol === "http:" &&
      (hostname === "localhost" ||
        hostname === "::1" ||
        /^127(?:\.\d{1,3}){3}$/.test(hostname))
    );
  } catch {
    return false;
  }
}

export function assertRpcTransportAllowed(
  rpcUrl: string,
  allowInsecureHttp: boolean | undefined
): void {
  let parsed: URL;
  try {
    parsed = new URL(rpcUrl);
  } catch {
    throw new TypeError("Enter the full address of a node, like http://127.0.0.1:26657.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new TypeError("The node address must start with http:// or https://.");
  }
  if (
    parsed.protocol === "http:" &&
    !allowInsecureHttp &&
    !isLoopbackHttpUrl(rpcUrl)
  ) {
    throw new Error(
      "This address starts with http://, so the connection is not encrypted. If you trust this node, turn on “Allow HTTP data transfers” in the settings of the network."
    );
  }
}
