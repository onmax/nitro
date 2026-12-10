import { beforeEach, describe, expect, it } from "vitest";
import {
  clearLinkParents,
  extractLinks,
  formatPrerenderRoute,
  getLinkParents,
  matchesIgnorePattern,
} from "../../src/prerender/utils.ts";
import type { PrerenderRoute } from "nitro/types";

describe("prerender utils", () => {
  beforeEach(() => {
    clearLinkParents();
  });

  it("reports parents of crawled links by their `baseURL`-relative route", () => {
    const links = extractLinks(
      `<a href="/base/missing">missing</a>`,
      "/base/parent",
      new Response(),
      true,
      "/base/"
    );
    expect(links).toEqual(["/base/missing"]);

    const error = Object.assign(new Error("[404] Not Found"), { status: 404 });
    expect(getLinkParents("/missing")).toEqual(["/base/parent"]);
    expect(formatPrerenderRoute({ route: "/missing", error } as PrerenderRoute)).not.toContain(
      "Linked from"
    );
    const route = {
      route: "/missing",
      error,
      linkedFrom: getLinkParents("/missing"),
    } as PrerenderRoute;
    expect(formatPrerenderRoute(route)).toContain("Linked from /base/parent");
  });

  it("stores parents by the decoded route", () => {
    extractLinks(`<a href="/caf%C3%A9">café</a>`, "/", new Response(), true);
    expect(getLinkParents("/café")).toEqual(["/"]);
  });

  it("does not throw when a header link cannot be decoded", () => {
    const res = new Response(null, { headers: { "x-nitro-prerender": "/ignored%25" } });
    expect(extractLinks("", "/", res, false)).toEqual(["/ignored%"]);
    expect(getLinkParents("/ignored%")).toEqual([]);
  });

  describe("extractLinks", () => {
    it("extracts double-quoted, single-quoted, and unquoted href attributes", () => {
      const html = `
        <a href="/double">double</a>
        <a href='/single'>single</a>
        <a href=/unquoted>unquoted</a>
        <a href = "/spaced" >spaced</a>
        <area href="/area" />
        <link rel="canonical" href="/canonical">
        <a title="1 > 0" href="/after-gt">gt</a>
        <a disabled href="/after-bool">bool</a>
      `;
      expect(extractLinks(html, "/", new Response(), true)).toEqual([
        "/double",
        "/single",
        "/unquoted",
        "/spaced",
        "/area",
        "/canonical",
        "/after-gt",
        "/after-bool",
      ]);
    });

    it("matches mixed-case HREF and ignores data-href or similar attributes", () => {
      const html = `
        <a HREF="/upper">upper</a>
        <a Href="/mixed">mixed</a>
        <a data-href="/data">data</a>
        <a myhref="/prefix">prefix</a>
        <a href2="/suffix">suffix</a>
        <a x-href="/dash">dash</a>
        <a href="">empty</a>
        <a href>bool-href</a>
      `;
      expect(extractLinks(html, "/", new Response(), true)).toEqual(["/upper", "/mixed"]);
    });

    it("skips HTML comments, script blocks, and style blocks", () => {
      const html = `
        <!DOCTYPE html>
        <!-- <a href="/in-comment">comment</a> -->
        <!----><a href="/after-empty-comment">ok</a>
        <script>
          const tpl = '<a href="/in-script">script</a>';
          const fakeClose = '</scripting><a href="/still-in-script">still</a>';
        </script>
        <SCRIPT type="module" data-x="a>b">const a = "<a href='/in-upper-script'></a>";</SCRIPT>
        <style>
          .foo::after { content: '<a href="/in-style">style</a>'; }
        </style>
        <STYLE>.bar { content: "<a href='/in-upper-style'></a>"; }</STYLE>
        <a href="/real">real</a>
        <!-- unclosed comment <a href="/unclosed">nope</a>
      `;
      expect(extractLinks(html, "/", new Response(), true)).toEqual([
        "/after-empty-comment",
        "/real",
      ]);
    });

    it("decodes HTML entities in href values", () => {
      const html = `
        <a href="/search?a=1&amp;b=2">query</a>
        <a href="/quote?q=&quot;hi&quot;&amp;x=&apos;1&apos;">entities</a>
      `;
      expect(extractLinks(html, "/", new Response(), true)).toEqual([
        "/search?a=1&b=2",
        `/quote?q="hi"&x='1'`,
      ]);
    });

    it("resolves relative paths and filters external, hash, mailto, and non-crawlable extensions", () => {
      const html = `
        <a href="/abs">abs</a>
        <a href="sibling">sibling</a>
        <a href="./dot">dot</a>
        <a href="../parent">parent</a>
        <a href="/page#section">with-hash</a>
        <a href="/data.json">json</a>
        <a href="/style.css">css</a>
        <a href="/image.png">png</a>
        <a href="#only-hash">hash</a>
        <a href="%23encoded-hash">encoded-hash</a>
        <a href="https://example.com/ext">https</a>
        <a href="http://example.com/ext">http</a>
        <a href="//cdn.example.com/ext">proto-rel</a>
        <a href="mailto:test@example.com">mailto</a>
        <a href="tel:+1234567890">tel</a>
        <a href="javascript:void(0)">js</a>
      `;
      expect(extractLinks(html, "/docs/guide/intro", new Response(), true)).toEqual([
        "/abs",
        "/docs/guide/sibling",
        "/docs/guide/dot",
        "/docs/parent",
        "/page",
        "/data.json",
      ]);
    });

    it("extracts links from x-nitro-prerender header even when crawlLinks is false", () => {
      const res = new Response(null, {
        headers: { "x-nitro-prerender": "/header-a, /header-b?x=1, https://example.com/skip" },
      });
      expect(extractLinks(`<a href="/ignored">ignored</a>`, "/", res, false)).toEqual([
        "/header-a",
        "/header-b?x=1",
      ]);
      expect(extractLinks(`<a href="/crawled">crawled</a>`, "/", res, true)).toEqual([
        "/crawled",
        "/header-a",
        "/header-b?x=1",
      ]);
    });
  });

  describe("matchesIgnorePattern", () => {
    const matches = (pattern: Parameters<typeof matchesIgnorePattern>[1], paths: string[]) =>
      paths.filter((path) => matchesIgnorePattern(path, pattern));
    const paths = ["/blog", "/blog/", "/blog/post", "/blog/a/b", "/blog-post", "/about"];

    it("matches a plain string as a prefix", () => {
      expect(matches("/blog", paths)).toEqual([
        "/blog",
        "/blog/",
        "/blog/post",
        "/blog/a/b",
        "/blog-post",
      ]);
      expect(matches("/blog/", paths)).toEqual(["/blog/", "/blog/post", "/blog/a/b"]);
    });

    it("matches `**` across segments", () => {
      expect(matches("/blog/**", paths)).toEqual(["/blog", "/blog/", "/blog/post", "/blog/a/b"]);
    });

    it("matches a trailing `*` across segments, like `**`", () => {
      expect(matches("/blog/*", paths)).toEqual(["/blog", "/blog/", "/blog/post", "/blog/a/b"]);
    });

    it("matches a `:param` as a single segment", () => {
      const paths = ["/users", "/users/1", "/users/1/", "/users/1/posts", "/users/1?tab=a"];
      expect(matches("/users/:id", paths)).toEqual(["/users/1", "/users/1/", "/users/1?tab=a"]);
    });

    it("matches a pattern against the path without its query", () => {
      expect(matchesIgnorePattern("/a/b/c?x=1", "/a/:id/c")).toBe(true);
    });

    it("matches a RegExp", () => {
      expect(matches(/post$/, paths)).toEqual(["/blog/post", "/blog-post"]);
    });

    it("matches a function returning `true`", () => {
      expect(matches((path) => path.includes("a/b"), paths)).toEqual(["/blog/a/b"]);
      expect(matches(() => undefined, paths)).toEqual([]);
    });
  });
});
