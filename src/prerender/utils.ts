import { colors } from "consola/utils";
import type { PrerenderRoute } from "nitro/types";
import { routeToRegExp } from "rou3";
import { parseURL, withoutBase } from "ufo";

const allowedExtensions = new Set(["", ".json"]);

const linkParents = new Map<string, Set<string>>();

const HTML_ENTITIES = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&apos;": "'",
  "&quot;": '"',
} as Record<string, string>;

function escapeHtml(text: string) {
  return text.includes("&")
    ? text.replace(/&(lt|gt|amp|apos|quot);/g, (ch) => HTML_ENTITIES[ch] || ch)
    : text;
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isAttrNameEnd(code: number): boolean {
  return isWhitespace(code) || code === 61 /* = */ || code === 62 /* > */ || code === 47; /* / */
}

function skipRawText(html: string, start: number, tagName: "script" | "style"): number {
  const len = html.length;
  const tagLen = tagName.length;
  let i = start;
  while (i < len) {
    const closeIdx = html.indexOf("</", i);
    if (closeIdx === -1) {
      return len;
    }
    const nameStart = closeIdx + 2;
    const nameEnd = nameStart + tagLen;
    if (nameEnd <= len) {
      let match = true;
      for (let j = 0; j < tagLen; j++) {
        if ((html.charCodeAt(nameStart + j) | 32) !== tagName.charCodeAt(j)) {
          match = false;
          break;
        }
      }
      if (match) {
        if (nameEnd === len) {
          return len;
        }
        const next = html.charCodeAt(nameEnd);
        if (isWhitespace(next) || next === 62 /* > */ || next === 47 /* / */) {
          const gt = html.indexOf(">", nameEnd);
          return gt === -1 ? len : gt + 1;
        }
      }
    }
    i = closeIdx + 2;
  }
  return len;
}

function scanHrefs(html: string): string[] {
  const hrefs: string[] = [];
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      break;
    }
    i = lt + 1;
    if (i >= len) {
      break;
    }

    const ch = html.charCodeAt(i);
    if (ch === 33 /* ! */) {
      if (html.startsWith("!--", i)) {
        const end = html.indexOf("-->", i + 3);
        if (end === -1) {
          break;
        }
        i = end + 3;
      } else if (html.startsWith("![CDATA[", i)) {
        const end = html.indexOf("]]>", i + 8);
        if (end === -1) {
          break;
        }
        i = end + 3;
      } else {
        const end = html.indexOf(">", i + 1);
        if (end === -1) {
          break;
        }
        i = end + 1;
      }
      continue;
    }

    if (ch === 47 /* / */ || ch === 63 /* ? */) {
      const end = html.indexOf(">", i + 1);
      if (end === -1) {
        break;
      }
      i = end + 1;
      continue;
    }

    if (!isAsciiAlpha(ch)) {
      continue;
    }

    const tagStart = i;
    i++;
    while (i < len) {
      const c = html.charCodeAt(i);
      if (isWhitespace(c) || c === 62 /* > */ || c === 47 /* / */) {
        break;
      }
      i++;
    }

    const tagLen = i - tagStart;
    let rawTag: "script" | "style" | "" = "";
    if (tagLen === 6 && html.slice(tagStart, i).toLowerCase() === "script") {
      rawTag = "script";
    } else if (tagLen === 5 && html.slice(tagStart, i).toLowerCase() === "style") {
      rawTag = "style";
    }

    let selfClosing = false;
    while (i < len) {
      while (i < len && isWhitespace(html.charCodeAt(i))) {
        i++;
      }
      if (i >= len) {
        break;
      }
      const c = html.charCodeAt(i);
      if (c === 62 /* > */) {
        i++;
        break;
      }
      if (c === 47 /* / */) {
        i++;
        if (i < len && html.charCodeAt(i) === 62 /* > */) {
          selfClosing = true;
          i++;
          break;
        }
        continue;
      }

      const nameStart = i;
      while (i < len && !isAttrNameEnd(html.charCodeAt(i))) {
        i++;
      }
      const isHref =
        i - nameStart === 4 &&
        (html.charCodeAt(nameStart) | 32) === 104 /* h */ &&
        (html.charCodeAt(nameStart + 1) | 32) === 114 /* r */ &&
        (html.charCodeAt(nameStart + 2) | 32) === 101 /* e */ &&
        (html.charCodeAt(nameStart + 3) | 32) === 102; /* f */

      while (i < len && isWhitespace(html.charCodeAt(i))) {
        i++;
      }
      if (i >= len || html.charCodeAt(i) !== 61 /* = */) {
        continue;
      }
      i++; // skip '='
      while (i < len && isWhitespace(html.charCodeAt(i))) {
        i++;
      }
      if (i >= len) {
        break;
      }

      const quote = html.charCodeAt(i);
      if (quote === 34 /* " */ || quote === 39 /* ' */) {
        const valStart = i + 1;
        const valEnd = html.indexOf(quote === 34 ? '"' : "'", valStart);
        if (valEnd === -1) {
          i = len;
          break;
        }
        if (isHref && valEnd > valStart) {
          hrefs.push(html.slice(valStart, valEnd));
        }
        i = valEnd + 1;
      } else {
        const valStart = i;
        while (i < len) {
          const vc = html.charCodeAt(i);
          if (isWhitespace(vc) || vc === 62 /* > */) {
            break;
          }
          i++;
        }
        if (isHref && i > valStart) {
          hrefs.push(html.slice(valStart, i));
        }
      }
    }

    if (rawTag && !selfClosing) {
      i = skipRawText(html, i, rawTag);
    }
  }

  return hrefs;
}

function isHashLink(link: string): boolean {
  if (link.startsWith("#")) {
    return true;
  }
  if (!link.includes("%")) {
    return false;
  }
  try {
    return decodeURIComponent(link).startsWith("#");
  } catch {
    return false;
  }
}

export function extractLinks(
  html: string,
  from: string,
  res: Response,
  crawlLinks: boolean,
  baseURL = "/"
): string[] {
  const links: string[] = [];
  const _links: string[] = [];

  // Extract from any <TAG href=""> to crawl
  if (crawlLinks && html) {
    for (const rawHref of scanHrefs(html)) {
      const link = escapeHtml(rawHref);
      if (!isHashLink(link) && allowedExtensions.has(getExtension(link))) {
        _links.push(link);
      }
    }
  }

  // Extract from x-nitro-prerender headers
  const header = res.headers.get("x-nitro-prerender");
  if (header) {
    for (const item of header.split(",")) {
      const trimmed = item.trim();
      if (trimmed) {
        _links.push(decodeURIComponent(trimmed));
      }
    }
  }

  for (const link of _links) {
    if (!link) {
      continue;
    }
    const _link = parseURL(link);
    if (_link.protocol || _link.host || (!_link.pathname && !_link.search)) {
      continue;
    }
    if (!_link.pathname.startsWith("/")) {
      const fromURL = new URL(from, "http://localhost");
      _link.pathname = new URL(_link.pathname, fromURL).pathname;
    }
    links.push(_link.pathname + _link.search);
  }
  for (const _link of links) {
    // Keyed by the decoded route relative to `baseURL`
    let link: string;
    try {
      link = decodeURI(withoutBase(_link, baseURL));
    } catch {
      continue;
    }
    const _parents = linkParents.get(link);
    if (_parents) {
      _parents.add(from);
    } else {
      linkParents.set(link, new Set([from]));
    }
  }
  return links;
}

const EXT_REGEX = /\.[\da-z]+$/;

function getExtension(link: string): string {
  const pathname = parseURL(link).pathname;
  return (pathname.match(EXT_REGEX) || [])[0] || "";
}

export function getLinkParents(route: string): string[] {
  return [...(linkParents.get(route) ?? [])];
}

export function clearLinkParents() {
  linkParents.clear();
}

export function formatPrerenderRoute(route: PrerenderRoute) {
  let str = `  ├─ ${route.route} (${route.generateTimeMS}ms)`;

  if (route.error) {
    const parents = route.linkedFrom;
    const errorColor = colors[route.error.status === 404 ? "yellow" : "red"];
    const errorLead = parents?.length ? "├──" : "└──";
    str += `\n  │ ${errorLead} ${errorColor(route.error.message || "unknown error")}`;

    if (parents?.length) {
      str += `\n${parents.map((link) => `  │ └── Linked from ${link}`).join("\n")}`;
    }
  }

  if (route.skip) {
    str += colors.gray(" (skipped)");
  }

  return colors.gray(str);
}

// prettier-ignore
type IgnorePattern =
  | string
  | RegExp
  | ((path: string) => undefined | null | boolean);
export function matchesIgnorePattern(path: string, pattern: IgnorePattern) {
  if (typeof pattern === "string") {
    if (!PATTERN_MARKER_RE.test(pattern)) {
      return path.startsWith(pattern);
    }
    let regexp = ignorePatternCache.get(pattern);
    if (!regexp) {
      regexp = routeToRegExp(pattern);
      ignorePatternCache.set(pattern, regexp);
    }
    return regexp.test(path.split("?", 1)[0]!);
  }

  if (typeof pattern === "function") {
    return pattern(path) === true;
  }

  if (pattern instanceof RegExp) {
    return pattern.test(path);
  }

  return false;
}

const PATTERN_MARKER_RE = /[*:]/;

const ignorePatternCache = new Map<string, RegExp>();
