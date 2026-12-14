/* ============================================================
   讲义渲染：目录页（index.html）+ 阅读页（note.html）
   ------------------------------------------------------------
   目录结构（都在仓库根的 notes/ 下，与 problems/ 平级）：
     notes/index.html        分册目录
     notes/note.html         阅读器
     notes/data/index.json   已上线的分册清单（手写）
     notes/data/<id>.md      正文，Draft 里的原样 Markdown

   在普通 Markdown 之外多认三种语法（Draft 里的写法）：
     1. callout：`> [!note] 标题` 后接连续 `>` 行
     2. 引用跳转：`[[Mech_2#§ 2.1.1 牛顿第一定律]]`、`[[Mech_1]]`
     3. 节锚点：标题自动生成 id，`#§-1.2.1-直线运动` 直接跳到该节

   公式：$…$ / $$…$$；每篇开头「只含 \def 的公式块」挪进隐藏容器先让 MathJax
   注册宏（MathJax 3 的 \def 会延续到后面的公式），所以 \dif 之类不用手抄宏表。
   ============================================================ */

(function () {
  "use strict";

  var NOTES_DIR = "data/";
  var INDEX_URL = NOTES_DIR + "index.json";

  var state = {
    manifest: null,
    ids: null,
    toc: [],
  };

  var escHtml = (window.NOTES_BASE && window.NOTES_BASE.esc) || function (s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  };

  /* ---------------------------------------------- 小工具 */

  /** 标题 / 节名 → id：空白变连字符，去掉会和 URL 打架的字符 */
  function slug(text) {
    return String(text || "")
      .trim()
      .replace(/\s+/g, "-")
      .replace(/[#?&%/\\]+/g, "")
      .replace(/-+$/g, "");
  }

  function loadIndex() {
    if (state.manifest) return Promise.resolve(state.manifest);
    return fetch(INDEX_URL, { cache: "no-cache" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status + " — " + INDEX_URL);
        return r.json();
      })
      .then(function (data) {
        var list = Array.isArray(data) ? data : (data && data.notes) || [];
        list = list.slice().sort(function (a, b) {
          return (a.order || 0) - (b.order || 0) || String(a.id).localeCompare(String(b.id));
        });
        state.manifest = list;
        state.ids = new Set(list.map(function (n) { return n.id; }));
        return list;
      });
  }

  /* ---------------------------------------------- 行内渲染 */

  function renderInline(text) {
    var stash = [];
    var s = String(text == null ? "" : text);

    // 行内公式先摘出来（原样放回，不能转义）
    s = s.replace(/\$([^$\n]+?)\$/g, function (m, body) {
      stash.push(body);
      return "\u0001M" + (stash.length - 1) + "\u0001";
    });

    s = escHtml(s);

    // [[目标#节]]
    s = s.replace(/\[\[([^\[\]]+)\]\]/g, function (m, inner) { return wikiLink(inner); });

    // 普通链接
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (m, label, href) {
      var safe = /^https?:\/\//i.test(href) || /^[\w./#?-]+$/.test(href);
      if (!safe) return m;
      return '<a href="' + href + '"' +
        (/^https?:/i.test(href) ? ' target="_blank" rel="noopener"' : "") +
        ">" + label + "</a>";
    });

    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, function (m, pre, body) {
      return pre + "<em>" + body + "</em>";
    });

    return s.replace(/\u0001M(\d+)\u0001/g, function (m, i) {
      return "\\(" + texEscape(stash[Number(i)]) + "\\)";
    });
  }

  /**
   * 公式文本要塞进 innerHTML，必须先把 < > & 转义 —— 否则 `r<R`、`r>R`、
   * `& r` 会被浏览器当成标签/实体的开头，标签后面的内容整段被吞掉
   * （2026-12-13 实测：`\begin{cases} … & r<R \\ … & r>R` 直接少了一截）。
   * MathJax 读的是 DOM 文本，实体会被还原，所以转义不影响排版。
   */
  function texEscape(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  /** [[目标#节]]：站内跳转；未上线的分册显示成灰链接（带说明） */
  function wikiLink(inner) {
    var raw = String(inner);
    var cut = raw.indexOf("#");
    var target = (cut >= 0 ? raw.slice(0, cut) : raw).trim();
    var section = cut >= 0 ? raw.slice(cut + 1).trim() : "";
    var label = section || target;

    if (!state.ids || !state.ids.has(target)) {
      return '<span class="wikilink missing" title="《' + escHtml(target) +
             '》尚未上线">' + escHtml(label) + "</span>";
    }
    var href = "note.html?art=" + encodeURIComponent(target) +
               (section ? "#" + encodeURIComponent(slug(section)) : "");
    return '<a class="wikilink" href="' + href + '">' + escHtml(label) + "</a>";
  }

  /* ---------------------------------------------- 块级渲染 */

  var CALLOUT_LABEL = {
    note: "注", info: "说明", tip: "提示", important: "要点",
    warning: "注意", danger: "警告", example: "例", quote: "引",
    abstract: "摘要", summary: "小结",
  };

  function renderBlocks(lines, headings) {
    var out = [];
    var para = [];
    var i = 0;

    function flushPara() {
      if (!para.length) return;
      out.push("<p>" + renderInline(para.join(" ")) + "</p>");
      para = [];
    }

    while (i < lines.length) {
      var line = lines[i];
      var trimmed = line.trim();

      if (!trimmed) { flushPara(); i++; continue; }

      // 行间公式
      if (/^\$\$/.test(trimmed)) {
        flushPara();
        var oneLine = trimmed.match(/^\$\$([\s\S]+)\$\$$/);
        if (oneLine) {
          out.push('<div class="math-display">\\[' + texEscape(oneLine[1]) + "\\]</div>");
          i++; continue;
        }
        var buf = [];
        i++;
        while (i < lines.length && !/^\$\$/.test(lines[i].trim())) { buf.push(lines[i]); i++; }
        i++;
        out.push('<div class="math-display">\\[' + texEscape(buf.join("\n")) + "\\]</div>");
        continue;
      }

      // 标题（正文标题整体降一级，页面自己有一级标题）
      var h = trimmed.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        flushPara();
        var text = h[2].trim();
        var lvl = Math.min(h[1].length + 1, 6);
        var id = slug(text);
        if (headings && h[1].length <= 4) headings.push({ level: h[1].length, id: id, text: text });
        out.push(
          "<h" + lvl + ' id="' + escHtml(id) + '" class="note-h">' + renderInline(text) +
          '<a class="anchor" href="#' + encodeURIComponent(id) + '" aria-label="本节链接">#</a>' +
          "</h" + lvl + ">"
        );
        i++; continue;
      }

      // callout
      var co = trimmed.match(/^>\s*\[!([A-Za-z-]+)\][+-]?\s*(.*)$/);
      if (co) {
        var kind = co[1].toLowerCase();
        var title = co[2].trim();
        var inner = [];
        i++;
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          inner.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        flushPara();
        out.push(
          '<div class="callout callout-' + escHtml(kind) + '">' +
          '<div class="callout-head">' + escHtml(title || CALLOUT_LABEL[kind] || kind) + "</div>" +
          '<div class="callout-body">' + renderBlocks(inner, null) + "</div></div>"
        );
        continue;
      }

      // 普通引用
      if (/^\s*>/.test(line)) {
        var qbuf = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          qbuf.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        flushPara();
        out.push("<blockquote>" + renderBlocks(qbuf, null) + "</blockquote>");
        continue;
      }

      // 列表
      var li = trimmed.match(/^([-*+]|\d+[.)])\s+(.*)$/);
      if (li) {
        flushPara();
        var ordered = /\d/.test(li[1]);
        var items = [];
        while (i < lines.length) {
          var m2 = lines[i].trim().match(/^([-*+]|\d+[.)])\s+(.*)$/);
          if (!m2) break;
          items.push(m2[2]);
          i++;
        }
        var tag = ordered ? "ol" : "ul";
        out.push("<" + tag + ">" + items.map(function (t) {
          return "<li>" + renderInline(t) + "</li>";
        }).join("") + "</" + tag + ">");
        continue;
      }

      // 表格：表头行 + 分隔行（| --- | :---: |）才算，避免把正文里的竖线当表格
      if (/^\s*\|/.test(trimmed) && i + 1 < lines.length &&
          /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(lines[i + 1].trim()) &&
          lines[i + 1].indexOf("|") >= 0) {
        flushPara();
        var tlines = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) {
          tlines.push(lines[i].trim());
          i++;
        }
        out.push(renderTable(tlines));
        continue;
      }

      // 分隔线
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { flushPara(); out.push("<hr>"); i++; continue; }

      // 图片（独占一行）：![[file]] 或 ![alt](file)
      var img = trimmed.match(/^!\[\[([^\]]+)\]\]$/) || trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      if (img) {
        flushPara();
        var src = img.length === 2 ? img[1] : img[2];
        var alt = img.length === 2 ? "" : img[1];
        out.push('<figure><img src="' + escHtml(NOTES_DIR + src) + '" alt="' +
                 escHtml(alt) + '" loading="lazy"></figure>');
        i++; continue;
      }

      para.push(trimmed);
      i++;
    }
    flushPara();
    return out.join("\n");
  }

  /**
   * Markdown 表格（GFM）：| 表头 | … |  +  | --- | :--: |  +  若干行。
   * 拆分单元格时先把 $…$ 公式和 `\|` 保护起来，否则公式里的 \|（范数）会把行切碎。
   */
  function splitRow(line) {
    var stash = [];
    var s = String(line).trim()
      .replace(/\$[^$\n]*\$/g, function (m) { stash.push(m); return "\u0002T" + (stash.length - 1) + "\u0002"; })
      .replace(/\\\|/g, "\u0003PIPE\u0003");
    if (s.charAt(0) === "|") s = s.slice(1);
    if (s.charAt(s.length - 1) === "|") s = s.slice(0, -1);

    var cells = s.split("|").map(function (c) {
      return c.replace(/\u0003PIPE\u0003/g, "|").trim();
    });
    return cells.map(function (c) {
      return c.replace(/\u0002T(\d+)\u0002/g, function (m, k) { return stash[Number(k)]; });
    });
  }

  function renderTable(lines) {
    if (!lines.length) return "";
    var head = splitRow(lines[0]);
    var aligns = splitRow(lines[1] || "").map(function (c) {
      var left = c.charAt(0) === ":";
      var right = c.charAt(c.length - 1) === ":";
      if (left && right) return "center";
      if (right) return "right";
      if (left) return "left";
      return "";
    });

    function cell(tag, text, idx) {
      var al = aligns[idx];
      var style = al ? ' style="text-align:' + al + '"' : "";
      return "<" + tag + style + ">" + renderInline(text) + "</" + tag + ">";
    }

    var bodyRows = lines.slice(2).map(function (row) {
      var cells = splitRow(row);
      return "<tr>" + cells.map(function (c, k) { return cell("td", c, k); }).join("") + "</tr>";
    });

    return '<div class="table-wrap"><table class="nb-table"><thead><tr>' +
      head.map(function (c, k) { return cell("th", c, k); }).join("") +
      "</tr></thead><tbody>" + bodyRows.join("") + "</tbody></table></div>";
  }

  /** 抽出「只含 \def 的公式块」：挪到隐藏容器，保住宏定义又不多出空行 */
  function splitDefBlocks(md) {
    var lines = String(md).replace(/\r\n?/g, "\n").split("\n");
    var defs = [];
    var body = [];
    var i = 0;
    while (i < lines.length) {
      if (/^\s*\$\$\s*$/.test(lines[i])) {
        var j = i + 1;
        var chunk = [];
        while (j < lines.length && !/^\s*\$\$\s*$/.test(lines[j])) { chunk.push(lines[j]); j++; }
        var nonEmpty = chunk.filter(function (l) { return l.trim(); });
        if (j < lines.length && nonEmpty.length && nonEmpty.every(function (l) {
          return /^\s*\\def/.test(l);
        })) {
          defs.push(chunk.join("\n"));
          i = j + 1;
          continue;
        }
      }
      body.push(lines[i]);
      i++;
    }
    return { defs: defs, body: body.join("\n") };
  }

  function renderArticle(md) {
    var split = splitDefBlocks(md);
    var headings = [];
    var html = renderBlocks(split.body.split("\n"), headings);
    var hidden = split.defs.length
      ? '<div class="tex-defs" aria-hidden="true">' +
        split.defs.map(function (d) { return "\\[" + texEscape(d) + "\\]"; }).join("") + "</div>"
      : "";
    return { html: hidden + html, toc: headings };
  }

  /* ---------------------------------------------- 目录页 */

  function renderIndexPage() {
    var host = document.getElementById("notes-list");
    if (!host) return;

    loadIndex().then(function (list) {
      if (!list.length) {
        host.innerHTML = '<div class="empty"><strong>还没有上线讲义</strong>' +
          "整理好一册就会出现在这里。</div>";
        return;
      }
      host.innerHTML = list.map(function (n) {
        var meta = [];
        if (n.module) meta.push(escHtml(n.module));
        if (n.date) meta.push(escHtml(n.date));
        return '<a class="note-row" href="note.html?art=' + encodeURIComponent(n.id) + '">' +
          '<div class="note-row-title">' + escHtml(n.title) + "</div>" +
          (n.subtitle ? '<div class="note-row-sub">' + escHtml(n.subtitle) + "</div>" : "") +
          '<div class="note-row-meta" data-art="' + escHtml(n.id) + '">' +
          meta.join('<span class="dot">·</span>') + "</div>" +
          "</a>";
      }).join("");

      list.forEach(function (n) {
        fetch(NOTES_DIR + n.id + ".md", { cache: "force-cache" })
          .then(function (r) { return r.ok ? r.text() : ""; })
          .then(function (md) {
            var el = host.querySelector('.note-row-meta[data-art="' + n.id + '"]');
            if (!el || !md) return;
            var heads = (md.match(/^#{2,4}\s/gm) || []).length;
            var chars = md.replace(/\s+/g, "").length;
            el.insertAdjacentHTML("beforeend",
              '<span class="dot">·</span>' + heads + " 节" +
              '<span class="dot">·</span>约 ' + (Math.round(chars / 500) / 2) + " 千字");
          })
          .catch(function () { /* 读不到就留着 */ });
      });
    }).catch(function (err) {
      host.innerHTML = '<div class="empty"><strong>讲义目录读取失败</strong>' +
        escHtml(err.message) + "</div>";
    });
  }

  /* ---------------------------------------------- 阅读页 */

  function renderToc(toc) {
    var host = document.getElementById("note-toc");
    if (!host) return;
    if (!toc.length) { host.hidden = true; return; }
    host.hidden = false;
    host.innerHTML =
      '<div class="nb-toc-title" role="button" tabindex="0">目录' +
      '<span class="nb-toc-count">' + toc.length + " 节</span></div>" +
      '<ol class="toc-list">' +
      toc.map(function (h) {
        return '<li class="toc-l' + Math.min(h.level, 4) + '"><a href="#' +
               encodeURIComponent(h.id) + '">' + escHtml(h.text) + "</a></li>";
      }).join("") + "</ol>";

    // 手机上目录默认收起（十几节竖着排会占掉大半屏），点一下展开
    var head = host.querySelector(".nb-toc-title");
    function toggle() {
      if (window.matchMedia("(max-width: 600px)").matches) host.classList.toggle("is-open");
    }
    if (head) {
      head.addEventListener("click", toggle);
      head.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
      });
    }
  }

  function watchHeadings() {
    var links = Array.prototype.slice.call(document.querySelectorAll(".toc-list a"));
    if (!links.length || !("IntersectionObserver" in window)) return;
    var byId = {};
    links.forEach(function (a) {
      byId[decodeURIComponent(a.getAttribute("href").slice(1))] = a;
    });
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var a = byId[en.target.id];
        if (!a) return;
        links.forEach(function (x) { x.classList.remove("active"); });
        a.classList.add("active");
      });
    }, { rootMargin: "-70px 0px -70% 0px", threshold: 0 });
    Array.prototype.forEach.call(document.querySelectorAll(".note-h[id]"), function (h) {
      io.observe(h);
    });
  }

  /**
   * PDF 按钮：notes/data/<id>.pdf 存在就给下载，否则显示「PDF 版整理中」。
   * PDF 是作者自己排版后放进去的，站点不生成。
   */
  function setupPdfLink(art) {
    var el = document.getElementById("note-pdf");
    if (!el) return;
    var href = NOTES_DIR + art + ".pdf";
    fetch(href, { method: "HEAD", cache: "no-cache" })
      .then(function (r) {
        if (r.ok) {
          el.href = href;
          el.textContent = "下载 PDF";
          el.classList.remove("pending");
        } else {
          el.textContent = "PDF 版整理中";
          el.classList.add("pending");
          el.removeAttribute("href");
        }
        el.hidden = false;
      })
      .catch(function () { el.hidden = true; });
  }

  /** 跳地址栏 #节：渲染是异步的，必须在内容进 DOM 之后调用 */
  function jumpToHash() {
    var raw = location.hash.slice(1);
    if (!raw) return;
    var id = raw;
    try { id = decodeURIComponent(raw); } catch (e) { /* 原样用 */ }
    var el = document.getElementById(id);
    if (!el) return;
    var y = el.getBoundingClientRect().top + window.pageYOffset - 78;   // 顶部栏是 sticky 的
    window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
  }

  /**
   * 分段排版：先排 \def 定义块（宏要先注册），再按「每 8 个块」分批排公式。
   * 第一批（首屏）立即排，其余的在空闲时间接着排完。
   * 不能只排眼前那一屏 —— 没排到的公式在页面上是裸的 TeX 源码，一滚动就露出来；
   * 也不能一次全塞给 MathJax，那会把手机卡住好几秒。所以首屏优先 + 后台续排。
   */
  function typesetProgressive(container) {
    var typeset = window.NOTES_BASE.typeset;
    var kids = Array.prototype.slice.call(container.children);
    var defs = kids.filter(function (el) { return el.classList.contains("tex-defs"); });
    var body = kids.filter(function (el) { return !el.classList.contains("tex-defs"); });

    var chain = defs.length ? typeset(defs) : Promise.resolve();

    var CHUNK = 8;
    var chunks = [];
    for (var i = 0; i < body.length; i += CHUNK) chunks.push(body.slice(i, i + CHUNK));

    var started = {};
    function run(idx) {
      if (started[idx]) return;
      started[idx] = 1;
      chain = chain.then(function () { return typeset(chunks[idx]); });
    }

    run(0);   // 首屏先出

    var queue = 1;
    var idle = window.requestIdleCallback ||
      function (fn) { return setTimeout(function () { fn({}); }, 24); };

    (function pump() {
      if (queue >= chunks.length) return;
      idle(function () {
        run(queue++);
        pump();
      }, { timeout: 400 });
    })();

    return chain;
  }

  function renderNotePage() {
    var body = document.getElementById("note-body");
    if (!body) return;

    var art = new URLSearchParams(location.search).get("art") || "";
    var topbar = window.NOTES_BASE.renderTopbar;

    loadIndex().then(function (list) {
      var meta = list.filter(function (n) { return n.id === art; })[0] || null;
      if (!meta) {
        topbar([{ label: "讲义", href: "./" }]);
        body.innerHTML = '<div class="empty"><strong>这一册还没有上线</strong>' +
          '<p><a href="index.html">返回讲义目录</a></p></div>';
        return;
      }

      document.title = meta.title + " — WASIO 讲义";
      document.getElementById("note-title").textContent = meta.title;
      var sub = document.getElementById("note-sub");
      if (meta.subtitle) { sub.textContent = meta.subtitle; sub.hidden = false; }
      var metaLine = document.getElementById("note-meta");
      if (metaLine) metaLine.textContent = [meta.module, meta.date].filter(Boolean).join(" · ");

      setupPdfLink(art);

      topbar([{ label: "讲义", href: "./" }, { label: meta.title }]);

      // 正文一律读 md、由 MathJax 现场排版。
      // （2026-12-13 试过「发布时预渲染成静态 HTML」，但那套 SVG 拿进页面后公式会
      //  重复显示，且排版结果和 MathJax 自身的字体缓存耦合；退回现场排版更稳。）
      return fetch(NOTES_DIR + art + ".md", { cache: "no-cache" })
        .then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status + " — " + art);
          return r.text();
        })
        .then(function (md) {
          var res = renderArticle(md);
          body.innerHTML = res.html;
          state.toc = renderToc(res.toc);
          watchHeadings();
          return typesetProgressive(body).then(jumpToHash);
        });
    }).catch(function (err) {
      body.innerHTML = '<div class="empty"><strong>讲义读取失败</strong>' +
        escHtml(err.message) + "</div>";
    });

    window.addEventListener("hashchange", jumpToHash);
  }

  /* ---------------------------------------------- 启动 */

  function boot() {
    if (window.NOTES_BASE) window.NOTES_BASE.renderTopbar([]);
    if (document.getElementById("notes-list")) renderIndexPage();
    else if (document.getElementById("note-body")) renderNotePage();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }

  window.NOTES = { renderInline: renderInline, renderArticle: renderArticle, slug: slug };
})();
