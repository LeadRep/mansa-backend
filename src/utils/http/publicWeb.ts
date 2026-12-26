import axios, { AxiosResponse } from "axios";
import dns from "dns";
import http from "http";
import https from "https";
import net from "net";

/**
 * Reads public web pages whose address came from a user. Every connection,
 * including each redirect, is checked where the address is resolved, so a
 * domain cannot point the server at internal services.
 */

const blockedV4 = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as [string, number][]) blockedV4.addSubnet(address, prefix, "ipv4");

const publicV6 = new net.BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
// Ranges that can carry an IPv4 address inside, and documentation addresses.
const blockedV6 = new net.BlockList();
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as [string, number][]) {
  blockedV6.addSubnet(address, prefix, "ipv6");
}

export const isPublicAddress = (address: string): boolean => {
  const family = net.isIP(address);
  if (family === 4) return !blockedV4.check(address, "ipv4");
  if (family === 6) return publicV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6");
  return false;
};

const lookup = (hostname: string, options: any, callback: any): void => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const list = addresses as unknown as dns.LookupAddress[];
    if (!list.length || !list.every((entry) => isPublicAddress(entry.address))) {
      return callback(new Error("Address is not public"));
    }
    return options.all ? callback(null, list) : callback(null, list[0].address, list[0].family);
  });
};

const httpAgent = new http.Agent({ lookup } as http.AgentOptions);
const httpsAgent = new https.Agent({ lookup } as https.AgentOptions);

const assertAllowed = (protocol: string, hostname: string, port: string | number | null | undefined): void => {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (protocol !== "http:" && protocol !== "https:") throw new Error("Only web addresses are allowed");
  if (port && ![80, 443].includes(Number(port))) throw new Error("Port is not allowed");
  // The lookup above is skipped for literal addresses, so they are refused here.
  if (net.isIP(host) || !host.includes(".")) throw new Error("Address is not public");
};

/** Honest about being a robot, but names nobody unless FUND_NEWS_USER_AGENT is set. */
export const USER_AGENT = () => process.env.FUND_NEWS_USER_AGENT?.trim() || "FirmNewsBot/1.0";

export type PublicResponse = { url: string; status: number; headers: AxiosResponse["headers"]; body: Buffer };

export const fetchPublic = async (
  address: string,
  { accept = "text/html,application/xhtml+xml", headers = {}, timeoutMs = 15000, maxBytes = 3_000_000 } = {} as {
    accept?: string; headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number;
  }
): Promise<PublicResponse> => {
  const url = new URL(address);
  assertAllowed(url.protocol, url.hostname, url.port);
  const response = await axios.get<Buffer>(url.toString(), {
    httpAgent,
    httpsAgent,
    proxy: false,
    responseType: "arraybuffer",
    timeout: timeoutMs,
    signal: AbortSignal.timeout(timeoutMs * 2),
    maxContentLength: maxBytes,
    maxRedirects: 5,
    validateStatus: () => true,
    beforeRedirect: (options: any) => assertAllowed(options.protocol, options.hostname, options.port),
    headers: { "Accept-Language": "en,fr;q=0.8,de;q=0.6", ...headers, Accept: accept, "User-Agent": USER_AGENT() },
  });
  return {
    url: response.request?.res?.responseUrl || url.toString(),
    status: response.status,
    headers: response.headers,
    body: Buffer.from(response.data),
  };
};
