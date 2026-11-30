import { escapeHtml } from "./safe.js";

const CODE_TOKEN = "\u0000C";

function inline(text) {
  const codes = [];
  let out = text.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000I${codes.length - 1}\u0000`;
  });
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, href) => {
    if (!/^(https?:\/\/|mailto:)/i.test(href)) return label;
    return `<a href="${href}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  out = out.replace(/\u0000I(\d+)\u0000/g, (_, i) => codes[Number(i)]);
  return out;
}

function codeBlock(lang, code) {
  const language = lang ? lang.slice(0, 20) : "text";
  return `<div class="code-block"><div class="code-head"><span>${escapeHtml(language)}</span><button type="button" data-copy-code>Копировать</button></div><pre><code>${escapeHtml(code)}</code></pre></div>`;
}

function splitRow(line) {
  return line
    .replace(/^\s*\|/, "")
    .replace(/\|\s*$/, "")
    .split("|")
    .map((c) => c.trim());
}

export function renderMarkdown(source) {
  let text = String(source ?? "").replace(/\r\n/g, "\n");
  const blocks = [];
  text = text.replace(/```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)(?:```|$)/g, (_, lang, code) => {
    blocks.push(codeBlock(lang, code.replace(/\n$/, "")));
    return `${CODE_TOKEN}${blocks.length - 1}\u0000`;
  });

  const escaped = escapeHtml(text);
  const lines = escaped.split("\n");
  const html = [];
  let i = 0;
  let paragraph = [];
  let list = null;
  let listType = null;

  const closeParagraph = () => {
    if (paragraph.length) {
      html.push(`<p>${inline(paragraph.join("<br>"))}</p>`);
      paragraph = [];
    }
  };
  const closeList = () => {
    if (list) {
      html.push(`<${listType}>${list.join("")}</${listType}>`);
      list = null;
      listType = null;
    }
  };
  const closeAll = () => {
    closeParagraph();
    closeList();
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      closeAll();
      i += 1;
      continue;
    }

    const tokenMatch = trimmed.match(/^\u0000C(\d+)\u0000$/);
    if (tokenMatch) {
      closeAll();
      html.push(blocks[Number(tokenMatch[1])] || "");
      i += 1;
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeAll();
      const level = heading[1].length;
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      closeAll();
      html.push("<hr>");
      i += 1;
      continue;
    }

    if (trimmed.startsWith("&gt;")) {
      closeAll();
      const quote = [];
      while (i < lines.length && lines[i].trim().startsWith("&gt;")) {
        quote.push(lines[i].trim().replace(/^&gt;\s?/, ""));
        i += 1;
      }
      html.push(`<blockquote>${inline(quote.join("<br>"))}</blockquote>`);
      continue;
    }

    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\|?[\s:|-]+\|?$/.test(lines[i + 1].trim()) &&
      lines[i + 1].includes("-")
    ) {
      closeAll();
      const head = splitRow(trimmed);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((row) => `<tr>${row.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      html.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    const listMatch = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (listMatch) {
      closeParagraph();
      const type = /\d/.test(listMatch[2]) ? "ol" : "ul";
      if (listType !== type) {
        closeList();
        list = [];
        listType = type;
      }
      list.push(`<li>${inline(listMatch[3])}</li>`);
      i += 1;
      continue;
    }

    if (list && /^\s{2,}\S/.test(line)) {
      list[list.length - 1] = list[list.length - 1].replace(/<\/li>$/, ` ${inline(trimmed)}</li>`);
      i += 1;
      continue;
    }

    if (list) {
      closeList();
    }

    paragraph.push(trimmed);
    i += 1;
  }
  closeAll();
  return html.join("");
}

export function plainText(markdown, limit = 120) {
  return String(markdown || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`~|]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}
