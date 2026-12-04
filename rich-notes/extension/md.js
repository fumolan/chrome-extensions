// md.js — Markdown 双向转换器（零依赖）。
// 导出方向：富文本 HTML → Markdown（RichNotesExport.toMarkdown），覆盖编辑器可产生的元素。
// 渲染方向：Markdown → HTML（RichNotesMarkdown.mdToHtml），覆盖：标题/段落/加粗/斜体/
// 删除线/行内代码/链接/图片/有序无序列表（含嵌套、任务列表）/引用/围栏代码块/表格/分隔线。
// 另提供 RichNotesMarkdown.looksLikeMarkdown（粘贴内容的 Markdown 特征识别）。
// 安全模型：所有文本先 HTML 转义再套语法，链接/图片地址经 safeUrl 过滤 javascript: 等协议。
(function () {
  'use strict';

  /* ================= 导出方向：HTML → Markdown ================= */

  const ESCAPES = { '\\': '\\\\', '`': '\\`', '*': '\\*', '_': '\\_', '[': '\\[', ']': '\\]' };
  const esc = (s) => s.replace(/[\\`*_\[\]]/g, (c) => ESCAPES[c]);

  function textOf(s) {
    return esc(s.replace(/\u00a0/g, ' '));
  }

  /* ---------- 行内元素 ---------- */

  function convertInline(node) {
    let out = '';
    for (const child of node.childNodes) out += convertInlineNode(child);
    return out;
  }

  function convertInlineNode(n) {
    if (n.nodeType === Node.TEXT_NODE) return textOf(n.nodeValue);
    if (n.nodeType !== Node.ELEMENT_NODE) return '';
    switch (n.tagName) {
      case 'BR': return '  \n'; // Markdown 硬换行
      case 'B': case 'STRONG': {
        const t = convertInline(n).trim();
        return t ? '**' + t + '**' : '';
      }
      case 'I': case 'EM': {
        const t = convertInline(n).trim();
        return t ? '*' + t + '*' : '';
      }
      case 'U': // Markdown 无下划线语法，保留纯文字
        return convertInline(n);
      case 'S': case 'STRIKE': case 'DEL': {
        const t = convertInline(n).trim();
        return t ? '~~' + t + '~~' : '';
      }
      case 'CODE': {
        const t = n.textContent.replace(/\u00a0/g, ' ');
        return t ? '`' + t + '`' : '';
      }
      case 'A': {
        const href = n.getAttribute('href') || '';
        const text = convertInline(n).trim() || href;
        return href ? '[' + text + '](' + href + ')' : text;
      }
      case 'IMG': {
        const src = n.getAttribute('src') || '';
        const alt = (n.getAttribute('alt') || '图片').replace(/[\[\]]/g, '');
        return src ? '![' + alt + '](' + src + ')' : '';
      }
      default: // span / font 等：丢弃样式，保留内容
        return convertInline(n);
    }
  }

  /* ---------- 块级元素 ---------- */

  function convertBlocks(node, indent) {
    let out = '';
    for (const child of node.childNodes) out += convertBlock(child, indent);
    return out;
  }

  function convertBlock(n, indent) {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = textOf(n.nodeValue).trim();
      return t ? t + '\n\n' : '';
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = n.tagName;
    const pad = ' '.repeat(indent);

    switch (tag) {
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
        const text = convertInline(n).trim();
        return text ? '#'.repeat(Number(tag[1])) + ' ' + text + '\n\n' : '';
      }
      case 'P': {
        const text = convertInline(n).trim();
        return text ? text + '\n\n' : '';
      }
      case 'HR':
        return '---\n\n';
      case 'BLOCKQUOTE': {
        const inner = convertBlocks(n, indent).trimEnd();
        if (!inner.trim()) return '';
        return inner.split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
      }
      case 'PRE': {
        const code = n.textContent.replace(/\u00a0/g, ' ').replace(/\n+$/, '');
        return code ? '```\n' + code + '\n```\n\n' : '';
      }
      case 'UL': case 'OL': {
        let out = '';
        let i = 1;
        const childIndent = indent + (tag === 'OL' ? 4 : 2);
        for (const li of n.children) {
          if (li.tagName !== 'LI') continue;
          const marker = tag === 'OL' ? i++ + '. ' : '- ';
          let inlinePart = '';
          let nestedPart = '';
          for (const c of li.childNodes) {
            if (c.nodeType === Node.ELEMENT_NODE && (c.tagName === 'UL' || c.tagName === 'OL')) {
              nestedPart += convertBlock(c, childIndent);
            } else {
              inlinePart += convertInlineNode(c);
            }
          }
          inlinePart = inlinePart.replace(/\s+$/g, '').trim();
          if (!inlinePart && !nestedPart) continue;
          out += pad + marker + inlinePart + '\n' + nestedPart;
        }
        return out ? out + '\n' : '';
      }
      case 'DIV': case 'SECTION': case 'ARTICLE': {
        // 通用容器：有块级子元素则按块展开，否则当段落处理（浏览器常用 div 当段落）
        const hasBlockChild = Array.from(n.children).some((c) =>
          /^(P|DIV|H[1-6]|UL|OL|BLOCKQUOTE|PRE|HR)$/.test(c.tagName));
        if (hasBlockChild) return convertBlocks(n, indent);
        const text = convertInline(n).trim();
        return text ? text + '\n\n' : '';
      }
      default: {
        const text = convertInline(n).trim();
        return text ? text + '\n\n' : '';
      }
    }
  }

  /**
   * 把编辑器内容转换为 Markdown 文本。
   * @param {HTMLElement} editorEl 富文本编辑器（内容不会被修改）
   * @param {string} title 笔记标题（作为一级标题）
   */
  function toMarkdown(editorEl, title) {
    const clone = editorEl.cloneNode(true);
    const body = convertBlocks(clone, 0).replace(/\n{3,}/g, '\n\n').trim();
    const heading = title ? '# ' + title.replace(/^#+\s*/, '') + '\n\n' : '';
    return heading + body + '\n';
  }

  window.RichNotesExport = { toMarkdown };

  /* ================= 渲染方向：Markdown → HTML ================= */

  function htmlEscape(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  // 链接/图片地址安全过滤：拦 javascript:/vbscript:/file: 与非图片 data:
  function safeUrl(u) {
    const t = String(u).trim().replace(/[\u0000-\u001f]/g, '');
    if (/^(?:javascript|vbscript|file)\s*:/i.test(t)) return '#';
    if (/^data:(?!image\/)/i.test(t)) return '#';
    return t;
  }

  // 行内语法：入参是原始文本，内部先转义再套语法（防止 <script> 等注入）
  function inline(raw) {
    const bag = [];
    const stash = (html) => { bag.push(html); return '\u0000' + (bag.length - 1) + '\u0000'; };
    let s = String(raw).replace(/\u0000/g, '');
    // 反斜杠转义的 Markdown 符号（\* \_ 等）先收起来，按字面字符回填
    s = s.replace(/\\([\\`*_{}[\]()#+\-.!~|>])/g, (_, c) => stash(htmlEscape(c)));
    s = htmlEscape(s);
    // 行内代码（先取出，避免内部符号被其他语法解析）
    s = s.replace(/`([^`\n]+)`/g, (_, c) => stash('<code>' + c + '</code>'));
    // 图片（先于链接，否则 ![..](..) 会被链接规则吃掉感叹号）
    // URL 支持一层平衡括号（如维基百科 Java_(software)）；回填时经 safeUrl 过滤协议
    s = s.replace(/!\[([^\]\n]*)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/g,
      (_, alt, url) => '<img src="' + safeUrl(url) + '" alt="' + alt + '">');
    // 链接
    s = s.replace(/\[([^\]\n]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/g,
      (_, text, url) => '<a href="' + safeUrl(url) + '">' + text + '</a>');
    // 加粗（** 先于 *；__ 要求词边界，避免 snake_case 误判）
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w\\])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>');
    // 斜体（词中 * / _ 不解析，如 2*3*4、a_b_c）
    s = s.replace(/(^|[^\w\\])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w\\])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1<em>$2</em>');
    // 删除线
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    // 回填
    return s.replace(/\u0000(\d+)\u0000/g, (_, k) => bag[+k]);
  }

  // 是否块级起始行（段落收集器遇到要断行）：标题/围栏/引用/列表/分隔线
  function isBlockStart(line) {
    return /^ {0,3}(?:#{1,6}\s|`{3,}|~{3,}|>|(?:[-*+]|\d{1,9}[.)])\s|[-*_](?:\s*[-*_]){2,}\s*$)/.test(line);
  }

  // 表格分隔行（| --- | :---: | 这类）
  function isTableSep(l) {
    const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    return cells.length >= 2 && cells.every((c) => /^:?-+:?$/.test(c));
  }

  function isTableStart(lines, i) {
    return lines[i].indexOf('|') !== -1 && i + 1 < lines.length && isTableSep(lines[i + 1]);
  }

  // 拆一行表格：去掉首尾竖线后按 | 切格（单元格内的转义 \| 不支持，按普通竖线处理）
  function splitRow(l) {
    let s = l.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map((c) => c.trim());
  }

  // 列表（含嵌套）：返回 { html, next }；子内容按缩进归到条目，交给 parseBlocks 递归
  function parseList(lines, i) {
    const first = lines[i].match(/^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/);
    const ordered = /^\d/.test(first[2]);
    const indent = first[1].length;
    const start = ordered ? parseInt(first[2], 10) : 0;
    const items = [{ head: first[4], sub: [] }];
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        // 空行：向后看，后续内容仍属于本列表（缩进更深或同级新条目）才继续
        let j = i + 1;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j >= lines.length) { i = j; break; }
        const nInd = lines[j].match(/^\s*/)[0].length;
        const nMarker = lines[j].match(/^(\s*)(?:[-*+]|\d{1,9}[.)])(\s+)/);
        if (nInd > indent || (nMarker && nMarker[1].length === indent)) {
          items[items.length - 1].sub.push('');
          i = j;
          continue;
        }
        break;
      }
      const im = line.match(/^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/);
      if (im) {
        const ind = im[1].length;
        if (ind < indent) break;
        if (ind === indent) {
          if (/^\d/.test(im[2]) !== ordered) break; // ul/ol 混排视为新列表
          items.push({ head: im[4], sub: [] });
          i++;
          continue;
        }
        items[items.length - 1].sub.push(line.slice(Math.min(ind, indent + 2))); // 去一层缩进
        i++;
        continue;
      }
      const ind = line.match(/^\s*/)[0].length;
      if (ind >= indent + 2) {
        items[items.length - 1].sub.push(line.slice(Math.min(ind, indent + 2)));
        i++;
        continue;
      }
      break; // 顶格普通行：列表结束（懒续行不支持）
    }
    let html = ordered ? '<ol' + (start !== 1 ? ' start="' + start + '"' : '') + '>\n' : '<ul>\n';
    for (const it of items) {
      // 任务列表：条目开头的 [ ] / [x] 换成复选框
      let inner = inline(it.head).replace(/^\[([ xX])\]\s*/, (m0, c) =>
        '<input type="checkbox" disabled' + (c !== ' ' ? ' checked' : '') + '> ');
      const subLines = it.sub.filter((l) => l.trim() !== '');
      if (subLines.length) {
        const sub = parseBlocks(subLines);
        // 子内容是单个 <p> 时摘壳并入行内（- 项目渲染更紧凑），多块则原样保留
        const pm = sub.match(/^<p>([\s\S]*?)<\/p>\n$/);
        inner += (pm && pm[1].indexOf('<p>') === -1) ? pm[1] : sub;
      }
      html += '<li>' + inner + '</li>\n';
    }
    html += ordered ? '</ol>\n' : '</ul>\n';
    return { html, next: i };
  }

  function parseBlocks(lines) {
    let out = '';
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const ind = line.match(/^ */)[0].length;
      let m;
      // 围栏代码块
      if (ind < 4 && (m = line.match(/^ {0,3}(`{3,}|~{3,})\s*(\S*)\s*$/))) {
        const closer = new RegExp('^ {0,3}\\' + m[1].charAt(0) + '{' + m[1].length + ',}\\s*$');
        const buf = [];
        i++;
        while (i < lines.length && !closer.test(lines[i])) buf.push(lines[i++]);
        if (i < lines.length) i++; // 跳过闭合围栏
        out += '<pre><code' + (m[2] ? ' class="language-' + htmlEscape(m[2]) + '"' : '') + '>' +
          htmlEscape(buf.join('\n')) + '</code></pre>\n';
        continue;
      }
      // 标题（行尾的闭合 # 可选）
      if (ind < 4 && (m = line.match(/^ {0,3}(#{1,6})\s+(.*?)\s*$/))) {
        const lv = m[1].length;
        const text = m[2].replace(/\s+#+\s*$/, '');
        out += '<h' + lv + '>' + inline(text) + '</h' + lv + '>\n';
        i++;
        continue;
      }
      // 分隔线
      if (ind < 4 && /^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out += '<hr>\n'; i++; continue; }
      // 引用：连续 > 行剥掉标记后递归
      if (ind < 4 && /^ {0,3}>/.test(line)) {
        const buf = [];
        while (i < lines.length && /^ {0,3}>/.test(lines[i])) buf.push(lines[i++].replace(/^ {0,3}> ?/, ''));
        out += '<blockquote>\n' + parseBlocks(buf) + '</blockquote>\n';
        continue;
      }
      // 表格：当前行含 | 且下一行是分隔行
      if (ind < 4 && isTableStart(lines, i)) {
        const header = splitRow(line);
        const aligns = splitRow(lines[i + 1]).map((c) =>
          /^:-+:$/.test(c) ? 'center' : /:$/.test(c) ? 'right' : /^:/.test(c) ? 'left' : '');
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') !== -1 &&
               !isBlockStart(lines[i])) rows.push(splitRow(lines[i++]));
        const cell = (tag, content, k) =>
          '<' + tag + (aligns[k] ? ' style="text-align:' + aligns[k] + '"' : '') + '>' +
          inline(content) + '</' + tag + '>';
        out += '<table>\n<thead>\n<tr>' +
          header.map((c, k) => cell('th', c, k)).join('') + '</tr>\n</thead>\n';
        if (rows.length) {
          out += '<tbody>\n' + rows.map((r) => '<tr>' +
            header.map((c0, k) => cell('td', r[k] || '', k)).join('') + '</tr>').join('\n') + '\n</tbody>\n';
        }
        out += '</table>\n';
        continue;
      }
      // 列表（含嵌套）
      if (ind < 4 && /^ {0,3}(?:[-*+]|\d{1,9}[.)])\s+/.test(line)) {
        const r = parseList(lines, i);
        out += r.html;
        i = r.next;
        continue;
      }
      // 段落：连续非空行，遇空行/块级起始/表格起始结束；行间以 <br> 硬换行（所见即所得）
      const buf = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i]) && !isTableStart(lines, i)) {
        buf.push(lines[i++]);
      }
      out += '<p>' + buf.map(inline).join('<br>\n') + '</p>\n';
    }
    return out;
  }

  /**
   * Markdown 文本 → HTML 片段。
   * @param {string} src Markdown 源码
   */
  function mdToHtml(src) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    return parseBlocks(lines);
  }

  /**
   * 粘贴内容的 Markdown 特征识别（保守打分，避免把普通文本误判成 Markdown）。
   * @param {string} text 待检测文本
   * @returns {boolean}
   */
  function looksLikeMarkdown(text) {
    const s = String(text || '');
    if (s.length < 12) return false;
    let score = 0;
    if (/(^|\n)#{1,6}\s+\S/.test(s)) score += 2;                       // 标题
    if (/(^|\n)```/.test(s)) score += 2;                               // 围栏代码块
    if (/(^|\n)[ \t]*\|.+\|/.test(s) &&
        /(^|\n)[ \t]*\|?[\s:|-]*-[\s:|-]*\|/.test(s)) score += 3;      // 表格（含分隔行，特征明确）
    if (/(^|\n)\s*(?:[-*+]|\d{1,9}[.)])\s+\S/.test(s)) score += 1;     // 列表
    if (/(^|\n)\s*>\s*\S/.test(s)) score += 1;                         // 引用
    if (/\[[^\]\n]+\]\([^()\n]+\)/.test(s)) score += 1;                // 链接
    if (/\*\*[^*\n]+\*\*/.test(s)) score += 1;                         // 加粗
    if (/(^|\n)(?:---+|\*\*\*+|___+)\s*$/.test(s)) score += 1;         // 分隔线
    return score >= 3;
  }

  window.RichNotesMarkdown = { mdToHtml, looksLikeMarkdown };
})();
