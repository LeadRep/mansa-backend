import puppeteer from "puppeteer";
import { fetchPublic, USER_AGENT } from "../../http/publicWeb";
import { createRobotsCheck } from "../../http/robots";

export type NewsPage = { url: string; text: string; links: string[] };
export type NewsPageResult = { status: "ok"; page: NewsPage } | { status: "not_found" | "blocked" | "failed"; error?: string };

const MAX_TEXT = 14000;
const MAX_CANDIDATES = 3;
const MONTHS =
  "jan|feb|fév|mar|mär|apr|avr|may|mai|jun|juin|jul|juil|aug|aoû|sep|oct|okt|nov|dec|déc|dez";
const DATE = new RegExp(
  `\\b(?:\\d{1,2}(?:st|nd|rd|th|er|\\.)?\\s+(?:${MONTHS})[\\p{L}]*\\.?,?\\s+20\\d\\d|(?:${MONTHS})[\\p{L}]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+20\\d\\d|\\d{1,2}[./]\\d{1,2}[./]20\\d\\d|20\\d\\d-\\d\\d-\\d\\d)`,
  "giu"
);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", euro: "€", pound: "£", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä" };
const decode = (value: string): string =>
  value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, code: string) => {
    if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? all;
    const point = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
  });

const resolve = (href: string, base: string): string | null => {
  try {
    const url = new URL(decode(href.trim()), base);
    url.hash = "";
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
};

/** Turns a page into text where each link is followed by a number, such as "Title [L3]". */
export const toNewsPage = (html: string, url: string): NewsPage => {
  const links: string[] = [];
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<time\b[^>]*\bdatetime=["'](\d{4}-\d\d-\d\d)[^>]*>/gi, " $1 ")
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_all, attributes: string, inner: string) => {
      const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
      const target = href && resolve(href[1] ?? href[2] ?? "", url);
      if (!target) return ` ${inner} `;
      links.push(target);
      return ` ${inner} [L${links.length}] `;
    })
    .replace(/<\/?(?:p|div|li|ul|ol|br|h[1-6]|tr|td|th|section|article|header|footer|nav|main|time)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ");
  const text = decode(body).split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  return { url, text, links };
};

/** How many dates on the page fall in the last months. A news list has some. */
export const countRecentDates = (text: string, now = new Date()): number => {
  const years = new Set([now.getUTCFullYear(), new Date(now.getTime() - 90 * 86400000).getUTCFullYear()].map(String));
  return (text.match(DATE) ?? []).filter((date) => [...years].some((year) => date.includes(year))).length;
};

/** The part of a long page that holds the news: from just before the first recent date. */
export const newsSection = (text: string, now = new Date()): string => {
  if (text.length <= MAX_TEXT) return text;
  const year = now.getUTCFullYear();
  const first = [...text.matchAll(DATE)].find((match) => match[0].includes(String(year)) || match[0].includes(String(year - 1)));
  const start = Math.max(0, (first?.index ?? 0) - 1500);
  return text.slice(start, start + MAX_TEXT);
};

const WORDS: [RegExp, number][] = [
  [/press|presse/, 5], [/news(?!letter)|actualit|aktuell|neuigkeit/, 4], [/announce|communiqu|mitteilung/, 3], [/\bmedia\b|medien/, 2],
];
const SKIP = /linkedin|twitter|facebook|youtube|instagram|\.pdf(?:$|\?)|login|contact|subscribe|newsletter|cookie|privacy/;

/** Links that look like the firm's news list, best first. */
export const findNewsLinks = (page: NewsPage, domain: string): string[] => {
  const brand = domain.split(".").slice(-2)[0];
  const scores = new Map<string, number>();
  page.links.forEach((link, index) => {
    const url = new URL(link);
    if (url.hostname !== domain && !url.hostname.endsWith(`.${domain}`) && !url.hostname.split(".").includes(brand)) return;
    const marker = page.text.indexOf(`[L${index + 1}]`);
    const label = marker < 0 ? "" : page.text.slice(Math.max(0, page.text.lastIndexOf("\n", marker)), marker);
    const path = decodeURIComponent(url.pathname.replace(/%(?![\da-f]{2})/gi, "")).toLowerCase();
    if (SKIP.test(`${url.hostname}${path}`)) return;
    const words = `${path} ${label.length < 60 ? label.toLowerCase() : ""} ${url.hostname}`;
    const score = WORDS.reduce((sum, [word, points]) => sum + (word.test(words) ? points : 0), 0);
    // A long last part, such as /news/firm-closes-new-fund, is a single article.
    if ((path.split("/").filter(Boolean).pop() ?? "").split("-").length > 4) return;
    // Deep addresses are usually less general.
    if (score) scores.set(link, Math.max(scores.get(link) ?? -99, score - path.split("/").filter(Boolean).length * 0.6 - path.length / 60));
  });
  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, MAX_CANDIDATES).map(([link]) => link);
};

const readPlain = async (url: string): Promise<NewsPage> => {
  const response = await fetchPublic(url);
  if (response.status >= 400) throw new Error(`HTTP ${response.status}`);
  if (!/html/i.test(String(response.headers["content-type"] ?? "html"))) throw new Error("Not a web page");
  return toNewsPage(response.body.toString("utf8"), response.url);
};

/**
 * Reads a page that builds its content with scripts. The browser has no network
 * of its own: it uses a dead proxy, and every file goes through fetchPublic.
 */
const readWithBrowser = async (url: string): Promise<NewsPage> => {
  const browser = await puppeteer.launch({
    headless: true,
    args: [
      "--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage",
      "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
  });
  try {
    const page = await browser.newPage();
    await page.setUserAgent(USER_AGENT());
    await page.setRequestInterception(true);
    let requests = 0;
    let finalUrl = url;
    page.on("request", async (request) => {
      try {
        const wanted = ["document", "script", "xhr", "fetch"].includes(request.resourceType());
        if (!wanted || request.method() !== "GET" || ++requests > 80) return await request.abort();
        const { accept, origin, referer } = request.headers();
        const response = await fetchPublic(request.url(), {
          accept: accept || "*/*",
          headers: { ...(origin ? { Origin: origin } : {}), ...(referer ? { Referer: referer } : {}) },
          timeoutMs: 10000,
        });
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) finalUrl = response.url;
        const headers: Record<string, string> = {};
        for (const name of ["content-type", "access-control-allow-origin", "access-control-allow-credentials"]) {
          if (response.headers[name]) headers[name] = String(response.headers[name]);
        }
        await request.respond({ status: response.status, headers, body: response.body });
      } catch {
        await request.abort().catch(() => undefined);
      }
    });
    await page.goto(url, { waitUntil: "networkidle2", timeout: 25000 }).catch((error) => {
      // A page that never goes quiet may still have loaded its news.
      if (error?.name !== "TimeoutError") throw error;
    });
    return toNewsPage(await page.content(), finalUrl);
  } finally {
    await browser.close().catch(() => undefined);
  }
};

/** Finds and reads a firm's news list. Tries the address that worked last time first. */
export const readNewsPage = async (domain: string, knownUrl?: string | null): Promise<NewsPageResult> => {
  const allowed = createRobotsCheck();
  let refused = false;
  let lastError: string | undefined;
  const attempt = async (url: string, read: (url: string) => Promise<NewsPage>): Promise<NewsPage | null> => {
    try {
      if (!(await allowed(url))) {
        refused = true;
        return null;
      }
      return await read(url);
    } catch (error: any) {
      lastError = String(error?.message ?? error).slice(0, 200);
      if (/HTTP (401|403|429)/.test(lastError)) refused = true;
      return null;
    }
  };

  if (knownUrl) {
    for (const read of [readPlain, readWithBrowser]) {
      const page = await attempt(knownUrl, read);
      if (page && countRecentDates(page.text)) return { status: "ok", page };
    }
  }
  let home: NewsPage | null = null;
  let candidates: string[] = [];
  for (const read of [readPlain, readWithBrowser]) {
    for (const url of [`https://www.${domain}/`, `https://${domain}/`]) {
      home = (await attempt(url, read)) ?? home;
      candidates = home ? findNewsLinks(home, domain) : [];
      if (home) break;
    }
    if (candidates.length) break;
  }
  if (!home) return { status: refused ? "blocked" : "failed", error: lastError };
  for (const read of [readPlain, readWithBrowser]) {
    let best: { page: NewsPage; dates: number } | null = null;
    for (const url of candidates) {
      const page = await attempt(url, read);
      const dates = page ? countRecentDates(page.text) : 0;
      if (page && dates > (best?.dates ?? 0)) best = { page, dates };
      // The best-looking link wins as soon as it clearly is a list.
      if (dates >= 3) break;
    }
    if (best) return { status: "ok", page: best.page };
  }
  return { status: refused ? "blocked" : "not_found", error: lastError };
};
