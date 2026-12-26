import { describe, expect, it } from "vitest";
import { renderMarkdown, sanitizeHtml } from "./markdown";
import { isSafeUrl, safeNavUrl } from "./safe-url";

describe("renderMarkdown sanitising", () => {
  it("keeps ordinary markdown output", async () => {
    const html = await renderMarkdown(
      [
        "# Title",
        "",
        'Some **bold**, *em* and `code` with a [link](https://example.com/a?b=1&c=2 "t").',
        "",
        "- one",
        "- two",
        "",
        "> quote",
        "",
        "![alt text](/api/media/abc)",
        "",
        "| a | b |",
        "|:-|-:|",
        "| 1 | 2 |",
        "",
        "```",
        "x < y",
        "```",
        "",
        "---",
      ].join("\n"),
    );
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>em</em>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain(
      '<a href="https://example.com/a?b=1&amp;c=2" title="t">link</a>',
    );
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("<blockquote>");
    expect(html).toContain('<img src="/api/media/abc" alt="alt text">');
    expect(html).toContain('<th align="left">a</th>');
    expect(html).toContain('<td align="right">2</td>');
    expect(html).toContain("<pre><code>x &lt; y");
    expect(html).toContain("<hr>");
  });

  it("strips meta refresh", async () => {
    const html = await renderMarkdown(
      'Hi\n\n<meta http-equiv="refresh" content="0;url=https://evil.example">',
    );
    expect(html).not.toMatch(/<meta/i);
    expect(html).not.toContain("refresh");
  });

  it("strips forms and inputs but keeps their text", async () => {
    const html = await renderMarkdown(
      '<form action="https://evil.example/steal" method="post"><input name="password" type="password"><button>Log in</button></form>',
    );
    expect(html).not.toMatch(/<form|<input|<button|action=/i);
  });

  it("strips event handlers", async () => {
    const html = await renderMarkdown(
      '<img src="x" onerror="alert(1)"> <p onclick="alert(2)" style="color:red">t</p> <a href="/" ONMOUSEOVER=alert(3)>a</a>',
    );
    expect(html).not.toMatch(/on(error|click|mouseover)/i);
    expect(html).not.toContain("style=");
    expect(html).toContain('<img src="x">');
    expect(html).toContain("<p>t</p>");
  });

  it("drops javascript: and data: URLs, including obfuscated ones", async () => {
    const html = await renderMarkdown(
      [
        "[a](javascript:alert(1))",
        '<a href="JaVaScRiPt:alert(1)">b</a>',
        '<a href="java&#x09;script:alert(1)">c</a>',
        '<a href="&#106;avascript:alert(1)">d</a>',
        '<a href="javascript&colon;alert(1)">e</a>',
        '<a href=" javascript:alert(1)">f</a>',
        '<a href="data:text/html,<script>alert(1)</script>">g</a>',
        '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
        '<a href="vbscript:x">h</a>',
      ].join("\n\n"),
    );
    expect(html).not.toMatch(/javascript|data:|vbscript|&#106;|&colon;/i);
    for (const t of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
      expect(html).toContain(`<a>${t}</a>`);
    }
  });

  it("keeps mailto and relative links", async () => {
    const html = await renderMarkdown(
      "[m](mailto:hi@example.com) [t](tel:+6621234567) [r](/en/about) [h](#x) [p](page)",
    );
    expect(html).toContain('href="mailto:hi@example.com"');
    expect(html).toContain('href="tel:+6621234567"');
    expect(html).toContain('href="/en/about"');
    expect(html).toContain('href="#x"');
    expect(html).toContain('href="page"');
  });

  it("removes script, style and iframe together with their content", async () => {
    const html = await renderMarkdown(
      '<script>alert(1)</script>\n\n<style>body{display:none}</style>\n\n<iframe src="https://evil.example">x</iframe>\n\nok',
    );
    expect(html).not.toMatch(/script|alert|style|display|iframe|evil/i);
    expect(html).toContain("ok");
  });

  it("keeps the shop's product-embed card markup", () => {
    const card =
      '<a href="/en/products/x" class="not-prose block rounded-lg"><div class="font-semibold">X &amp; Y</div><span class="text-sm">From ฿10.00</span></a>';
    expect(sanitizeHtml(card)).toBe(card);
  });

  it("turns markup it cannot parse into text", () => {
    expect(sanitizeHtml("<img/src=x/onerror=alert(1)>")).toBe(
      "&lt;img/src=x/onerror=alert(1)>",
    );
    expect(sanitizeHtml("<!-- c --><!doctype html>x")).toBe(
      "&lt;!doctype html>x",
    );
    expect(sanitizeHtml("a < b")).toBe("a &lt; b");
    expect(sanitizeHtml("<svg><script>alert(1)</script></svg>t")).toBe("t");
  });

  it("escapes attribute values it writes", () => {
    expect(sanitizeHtml(`<img alt='a"><script>x' src="/i">`)).toBe(
      '<img alt="a&quot;&gt;&lt;script&gt;x" src="/i">',
    );
  });

  it("handles empty input", async () => {
    expect(await renderMarkdown(null)).toBe("");
    expect(await renderMarkdown("")).toBe("");
  });
});

it("keeps GFM task-list checkboxes, display-only", () => {
  const html = renderMarkdown("- [x] done\n- [ ] todo");
  expect(html).toContain('<input checked disabled type="checkbox">');
  expect(html).toContain('<input disabled type="checkbox">');
  expect(sanitizeHtml('<input type="checkbox" checked>')).toBe(
    '<input type="checkbox" checked disabled>',
  );
  expect(sanitizeHtml('<input type="text" value="x">')).toBe("");
});

it("keeps video and audio with http(s) or relative sources only", () => {
  expect(
    sanitizeHtml(
      '<video src="/api/media/v" poster="javascript:x" controls autoplay onplay="x()"></video>',
    ),
  ).toBe('<video src="/api/media/v" controls></video>');
  expect(
    sanitizeHtml(
      '<audio controls><source src="https://cdn.example/a.mp3" type="audio/mpeg"></audio>',
    ),
  ).toBe(
    '<audio controls><source src="https://cdn.example/a.mp3" type="audio/mpeg"></audio>',
  );
});

it("drops a <base>, <link> and <object> injection", () => {
  const html = sanitizeHtml(
    '<base href="https://evil.example/"><link rel="stylesheet" href="https://evil.example/x.css"><object data="x"></object>t',
  );
  expect(html).toBe("t");
});

describe("isSafeUrl", () => {
  it("allows http(s), mailto and relative; refuses other schemes", () => {
    expect(isSafeUrl("https://a.example")).toBe(true);
    expect(isSafeUrl("HTTP://a.example")).toBe(true);
    expect(isSafeUrl("//a.example/x")).toBe(true);
    expect(isSafeUrl("/x")).toBe(true);
    expect(isSafeUrl("mailto:a@b.c")).toBe(true);
    expect(isSafeUrl("mailto:a@b.c", ["http", "https"])).toBe(false);
    expect(isSafeUrl("javascript:x")).toBe(false);
    expect(isSafeUrl("\u0001javascript:x")).toBe(false);
    expect(isSafeUrl("java\tscript:x")).toBe(false);
    expect(isSafeUrl("")).toBe(false);
  });
});

describe("safeNavUrl", () => {
  it("accepts site paths, fragments, queries and http(s)/mailto/tel", () => {
    for (const ok of [
      "/about",
      "/en/blog?tag=x",
      "#team",
      "?q=1",
      "https://example.com/x",
      "http://example.com",
      "mailto:hi@example.com",
      "tel:+6621234567",
    ]) {
      expect(safeNavUrl(ok), ok).toBe(ok);
    }
    expect(safeNavUrl("  /about  ")).toBe("/about");
  });

  it("refuses script schemes, protocol-relative and bare values", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      " javascript:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:x",
      "//evil.example",
      "/\\evil.example",
      "example.com",
      "about",
      "ftp://example.com",
      "",
      null,
      undefined,
    ]) {
      expect(safeNavUrl(bad), String(bad)).toBeNull();
    }
  });
});
