import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { buildSync } from "esbuild";
import type { Message } from "./types.ts";

const directory = mkdtempSync(join(tmpdir(), "blocktalk-markdown-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const bundle = buildSync({
  stdin: {
    contents: `
      import { createElement } from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { MessageContent } from "./MessageContent";
      export function render(message, busy) {
        return renderToStaticMarkup(createElement(MessageContent, { message, busy }));
      }
    `,
    resolveDir: resolve(import.meta.dirname),
  },
  bundle: true, platform: "node", format: "cjs", write: false,
});
const bundlePath = join(directory, "renderer.cjs");
writeFileSync(bundlePath, bundle.outputFiles[0].text);
const { render } = createRequire(import.meta.url)(bundlePath) as {
  render(message: Pick<Message, "role" | "content">, busy?: boolean): string;
};
const assistant = (content: string) => render({ role: "assistant", content });

test("the transcript message body renders semantic Markdown and GFM", () => {
  const html = assistant([
    "# Build guide", "", "First **bold**, *italic*, and ~~removed~~.", "", "Next paragraph.",
    "", "3. Gather wood", "   - Oak", "     - Sapling", "4. Build",
    "", "> Stay safe", "", "Use `give @s stone`.",
    "", "```sh", 'echo "<script>not executable</script>"', "```",
    "", "| Block | Count |", "| --- | ---: |", "| Stone | 64 |",
    "", "- [x] Finished", "- [ ] Next",
  ].join("\n"));
  assert.match(html, /<h1>Build guide<\/h1>/);
  assert.match(html, /<p>First <strong>bold<\/strong>, <em>italic<\/em>, and <del>removed<\/del>\.<\/p>/);
  assert.match(html, /<p>Next paragraph\.<\/p>/);
  assert.match(html, /<ol start="3">\s*<li>Gather wood\s*<ul>\s*<li>Oak\s*<ul>\s*<li>Sapling<\/li>/);
  assert.match(html, /<blockquote>\s*<p>Stay safe<\/p>/);
  assert.match(html, /<code>give @s stone<\/code>/);
  assert.match(html, /<pre><code class="language-sh">echo &quot;&lt;script&gt;not executable&lt;\/script&gt;&quot;\n<\/code><\/pre>/);
  assert.match(html, /role="region" aria-label="Response table" tabindex="0"><table>/);
  assert.match(html, /<thead>[\s\S]*<th>Block<\/th>[\s\S]*<tbody>[\s\S]*<td>Stone<\/td>/);
  assert.match(html, /<input type="checkbox" disabled="" checked=""/);
  assert.doesNotMatch(html, /<script/);
});

test("only explicit HTTP(S) links can open, with no referrer or opener", () => {
  const html = assistant("[Guide](https://minecraft.net/guide?a=1&b=2) and http://example.test/guide");
  assert.match(html, /href="https:\/\/minecraft.net\/guide\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Guide<\/a>/i);
  assert.match(html, /href="http:\/\/example.test\/guide"/);
  for (const url of [
    "javascript:alert%281%29", "JaVaScRiPt:alert%281%29", "&#x6a;avascript:alert%281%29",
    "data:text/html,test", "file:///etc/passwd", "vbscript:msgbox%281%29",
    "minecraft://connect", "mailto:test@example.test", "//tracker.test/path",
    "/api/conversations", "#settings", "https://user:password@example.test/", "https://",
  ]) {
    const unsafe = assistant(`[Label](${url})`);
    assert.match(unsafe, /Label/);
    assert.doesNotMatch(unsafe, /<a\b|href=/, url);
  }
});

test("model HTML and media cannot inject DOM, execute code, or load resources", () => {
  const html = assistant([
    "![Build image](https://tracker.test/pixel.png)",
    "", "[![Linked image](https://tracker.test/second.png)](https://example.test/)",
    "", '<img src="https://tracker.test/html.png" onerror="alert(1)">',
    "", '<script>alert("unsafe")</script>',
    "", '<iframe src="https://tracker.test/frame"></iframe>',
    "", '<video src="https://tracker.test/video" autoplay></video>',
    "", '<style>body { background: url(https://tracker.test/style); }</style>',
    "", "<div onclick='alert(1)'>HTML label</div>",
    "", "```html", '<img src="https://tracker.test/code.png">', "```",
  ].join("\n"));
  assert.match(html, /Build image/);
  assert.match(html, /Linked image/);
  assert.match(html, /&lt;img src=/);
  assert.doesNotMatch(html, /<(?:img|script|iframe|video|audio|source|object|style|link|div onclick)\b/i);
  assert.doesNotMatch(html, /(?:src|srcset|onerror|onclick|style)=["']/i);
});

test("user content stays literal and empty pending messages keep their typing indicator", () => {
  const content = "# Heading\n\n**bold** `command` [link](https://example.test/) <img src=x>";
  const html = render({ role: "user", content });
  assert.equal(html, `<p># Heading\n\n**bold** \`command\` [link](https://example.test/) &lt;img src=x&gt;</p>`);
  assert.doesNotMatch(html, /message-markdown|<h1>|<strong>|<code>|<a /);
  assert.match(render({ role: "assistant", content: "" }, true), /class="typing-indicator"/);
  assert.equal(render({ role: "assistant", content: "" }), "<p></p>");
});

test("partial replies and JSON-reloaded saved replies use the same safe renderer", () => {
  const content = "## Steps\n\n1. Add `stone`\n\n```js\nalert('<img src=x>')";
  assert.match(assistant(content), /<h2>Steps<\/h2>[\s\S]*<pre><code class="language-js">/);
  const complete = `${content}\n\`\`\`\n\n**Done**`;
  const saved = JSON.parse(JSON.stringify({ role: "assistant", content: complete }));
  assert.equal(render(saved), assistant(complete));
  assert.match(render(saved), /<strong>Done<\/strong>/);
  assert.equal(saved.content, complete);
});
