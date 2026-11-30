import test from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown } from "../web/markdown.js";

test("markdown escapes raw HTML", () => {
  const html = renderMarkdown("<script>alert('xss')</script>");
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("markdown only allows http(s) and mailto links", () => {
  const safe = renderMarkdown("[docs](https://example.com)");
  assert.ok(safe.includes('href="https://example.com"'));

  const unsafe = renderMarkdown("[click](javascript:alert(1))");
  assert.ok(!unsafe.includes("javascript:"));
  assert.ok(unsafe.includes("click"));
});

test("markdown renders code without executing it", () => {
  const html = renderMarkdown("```html\n<img src=x onerror=alert(1)>\n```");
  assert.ok(html.includes("code-block"));
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;img"));
});

test("markdown keeps common formatting", () => {
  const html = renderMarkdown("**bold** and *italic* and `code`");
  assert.ok(html.includes("<strong>bold</strong>"));
  assert.ok(html.includes("<em>italic</em>"));
  assert.ok(html.includes("<code>code</code>"));
});
