import { fetchPublic, USER_AGENT } from "./publicWeb";

type Rule = { allow: boolean; path: string };

const matches = (rule: string, path: string): boolean => {
  const anchored = rule.endsWith("$");
  const parts = (anchored ? rule.slice(0, -1) : rule).split("*");
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (const [i, part] of parts.slice(1).entries()) {
    const last = i === parts.length - 2;
    if (last && anchored) return path.length - part.length >= at && path.endsWith(part);
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return !anchored || at === path.length;
};

/** Rules for our robot by name if there are any, otherwise the rules for everyone. */
export const parseRobots = (text: string, agent: string): ((path: string) => boolean) => {
  const groups = new Map<string, Rule[]>();
  let current: string[] = [];
  let readingAgents = false;
  for (const line of text.split(/\r?\n/)) {
    const [, key, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) ?? [];
    if (!key) continue;
    const name = key.toLowerCase();
    if (name === "user-agent") {
      if (!readingAgents) current = [];
      readingAgents = true;
      const group = value.trim().toLowerCase();
      current.push(group);
      if (!groups.has(group)) groups.set(group, []);
    } else {
      readingAgents = false;
      if ((name === "allow" || name === "disallow") && value.trim()) {
        for (const group of current) groups.get(group)!.push({ allow: name === "allow", path: value.trim() });
      }
    }
  }
  const rules = groups.get(agent.split("/")[0].trim().toLowerCase()) ?? groups.get("*") ?? [];
  return (path) => {
    // The longest matching rule wins, and allow wins a tie.
    const best = rules
      .filter((rule) => matches(rule.path, path))
      .sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow))[0];
    return best?.allow ?? true;
  };
};

/** Checks one site's robots.txt once, then answers for each address on it. */
export const createRobotsCheck = () => {
  const sites = new Map<string, Promise<(path: string) => boolean>>();
  return async (address: string): Promise<boolean> => {
    const url = new URL(address);
    if (!sites.has(url.origin)) {
      sites.set(url.origin, fetchPublic(`${url.origin}/robots.txt`, { accept: "text/plain,*/*" }).then(({ status, body }) => {
        // A missing file allows everything; a refused or broken one does not.
        if (status === 401 || status === 403 || status === 429 || status >= 500) return () => false;
        return status >= 400 ? () => true : parseRobots(body.toString("utf8"), USER_AGENT());
      }));
    }
    return (await sites.get(url.origin)!)(url.pathname + url.search);
  };
};
