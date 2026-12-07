import { describe, expect, it } from "vitest";

import { escapeHtml, markdownToHtml, sanitizeUrl } from "../src/tools/atif-to-html/html/markdown.js";

describe("html markdown renderer", () => {
  it("escapes raw HTML and neutralizes dangerous URL schemes", () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'ok'`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;ok&#39;",
    );
    expect(sanitizeUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(sanitizeUrl("cursor://anysphere.cursor-deeplink/agent?id=1")).toBe(
      "cursor://anysphere.cursor-deeplink/agent?id=1",
    );
    expect(sanitizeUrl("./img/a.png")).toBe("./img/a.png");
    expect(sanitizeUrl("#section-1")).toBe("#section-1");
    expect(sanitizeUrl("JaVaScRiPt:alert(1)")).toBeUndefined();
    expect(sanitizeUrl("  data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(sanitizeUrl("vbscript:msgbox(1)")).toBeUndefined();

    const unsafe = markdownToHtml(
      `Hello <script>alert(1)</script> [click](JaVaScRiPt:alert(1)) and ![x](data:image/svg+xml,bad)`,
    );
    expect(unsafe).not.toContain("<script>");
    expect(unsafe).not.toContain("href=");
    expect(unsafe).not.toContain("<img");
    expect(unsafe).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("renders headings, paragraphs, emphasis, inline code, links, images, and hr", () => {
    const html = markdownToHtml(
      [
        "# Title",
        "",
        "A **bold**, *italic*, ~~old~~, snake_case_var, and `` code with `tick` `` line with [link](https://example.com) and ![pic](a.png).",
        "",
        "---",
      ].join("\n"),
    );
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<del>old</del>");
    expect(html).toContain("snake_case_var");
    expect(html).toContain("<code>code with `tick`</code>");
    expect(html).toContain('<a href="https://example.com" rel="noopener noreferrer">link</a>');
    expect(html).toContain('<img src="a.png" alt="pic">');
    expect(html).toContain("<hr>");
  });

  it("renders fenced code blocks with backticks and tildes while escaping HTML inside", () => {
    const html = markdownToHtml(
      ["```ts", "const tag = '</script>';", "```", "", "~~~", "plain ~ block", "~~~"].join("\n"),
    );
    expect(html).toContain('<pre><code class="language-ts">const tag = &#39;&lt;/script&gt;&#39;;</code></pre>');
    expect(html).toContain("<pre><code>plain ~ block</code></pre>");
  });

  it("renders blockquotes, lists, and pipe tables", () => {
    const html = markdownToHtml(
      [
        "> Quoted **text**",
        "",
        "- First",
        "- Second",
        "",
        "1. One",
        "2. Two",
        "",
        "| Name | Count |",
        "| --- | --- |",
        "| Alpha | 2 |",
      ].join("\n"),
    );
    expect(html).toContain("<blockquote><p>Quoted <strong>text</strong></p></blockquote>");
    expect(html).toContain("<ul><li>First</li><li>Second</li></ul>");
    expect(html).toContain("<ol><li>One</li><li>Two</li></ol>");
    expect(html).toContain(
      "<table><thead><tr><th>Name</th><th>Count</th></tr></thead><tbody><tr><td>Alpha</td><td>2</td></tr></tbody></table>",
    );
  });

  it("converts cursor visualization tags into clean links when src is safe and plain text when unsafe", () => {
    const safe = markdownToHtml(
      'See chart: <cursor-content kind="visualization" src="/tmp/chart.html"></cursor-content>',
    );
    expect(safe).toContain('<a class="viz-link" href="/tmp/chart.html">Visualization: chart.html</a>');

    const bad = markdownToHtml('<cursor-content kind="visualization" src="javascript:alert(1)"></cursor-content>');
    expect(bad).not.toContain("<a ");
    expect(bad).toContain("Visualization:");
  });

  it("never expands HTML tokens inside quoted attributes or allows forged placeholders", () => {
    const imgWithCode = markdownToHtml('![alt with `" onclick="alert(1)` text](pic.png)');
    expect(imgWithCode).toBe(
      '<p><img src="pic.png" alt="alt with `&#34; onclick=&#34;alert(1)` text"></p>'.replace(/&#34;/g, "&quot;"),
    );
    expect(imgWithCode).not.toContain("<code>");

    const forged = markdownToHtml("`a` \u0000TOK0\u0000 ![foo \u0000TOK0\u0000](x.png)");
    expect(forged).not.toContain('alt="foo <code>');
  });

  it("rejects backslash and protocol-relative authority changes in URLs", () => {
    expect(sanitizeUrl("\\\\evil.com/x.png")).toBeUndefined();
    expect(sanitizeUrl("/\\evil.com/x.png")).toBeUndefined();
    expect(sanitizeUrl("\\/evil.com/x.png")).toBeUndefined();
    expect(sanitizeUrl("//evil.com/x.png")).toBeUndefined();
    expect(sanitizeUrl("images/shot.png")).toBe("images/shot.png");
    expect(sanitizeUrl("../run/images/shot.png")).toBe("../run/images/shot.png");
  });

  it("preserves balanced parentheses in Markdown link and image destinations", () => {
    const html = markdownToHtml("See [Diagram](https://en.wikipedia.org/wiki/Diagram_(sample)) now.");
    expect(html).toBe(
      '<p>See <a href="https://en.wikipedia.org/wiki/Diagram_(sample)" rel="noopener noreferrer">Diagram</a> now.</p>',
    );
    const img = markdownToHtml("![pic](assets/plot_(v1).png)");
    expect(img).toBe('<p><img src="assets/plot_(v1).png" alt="pic"></p>');
  });

  it("preserves trailing hashes in headings like C# and preserves non-1 ordered list start", () => {
    const html = markdownToHtml(["## C#", "", "## Title ##", "", "3. Third", "4. Fourth"].join("\n"));
    expect(html).toContain("<h2>C#</h2>");
    expect(html).toContain("<h2>Title</h2>");
    expect(html).toContain('<ol start="3"><li>Third</li><li>Fourth</li></ol>');
  });

  it("renders emphasis spans that contain inline code, links, and trailing punctuation", () => {
    const html = markdownToHtml(
      [
        "- **The three master fields are linked only through `crr.master_field_context_map`.** Details follow.",
        "- **`foo` and `bar`** plus **See [API](https://example.com) now.**",
        "- *italic `code` span*, ~~old `code`~~, and ***bold italic***.",
        "- **foo `bar**baz` qux** stays bold across backticks.",
        "- a * b * c and snake_case_var and **unclosed `code` stay literal.",
      ].join("\n"),
    );
    expect(html).toContain(
      "<li><strong>The three master fields are linked only through <code>crr.master_field_context_map</code>.</strong> Details follow.</li>",
    );
    expect(html).toContain(
      '<li><strong><code>foo</code> and <code>bar</code></strong> plus <strong>See <a href="https://example.com" rel="noopener noreferrer">API</a> now.</strong></li>',
    );
    expect(html).toContain(
      "<li><em>italic <code>code</code> span</em>, <del>old <code>code</code></del>, and <strong><em>bold italic</em></strong>.</li>",
    );
    expect(html).toContain("<li><strong>foo <code>bar**baz</code> qux</strong> stays bold across backticks.</li>");
    expect(html).toContain("<li>a * b * c and snake_case_var and **unclosed <code>code</code> stay literal.</li>");
  });
});
