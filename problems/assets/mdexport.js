/* ============================================================
   组卷导出：Markdown + LaTeX + 图片 打成一个 zip 包
   ------------------------------------------------------------
   为什么在这里做（而不是让后端生成）：
     站点是纯静态的 GitHub Pages，没有后端。组卷的题目本来就都在浏览器里
     （paperset 的选题 + papers/<slug>.json 的正文），所以「导出源码包」
     完全可以前端完成：拼 md、转 tex、把图片一并抓下来，再用一个
     **store-only 的 ZIP 写器**打包（不压缩，省掉 20KB 依赖）。

   包结构（解压后）：
     <卷名>.md            题目正文 + 解答，Markdown（公式是 $…$ / $$…$$）
     <卷名>.tex           XeLaTeX 源码（ctexart，图片走 images/<slug>/）
     README.md            怎么编译、图片在哪、已知限制
     images/<slug>/...    正文引用的插图（原图，不缩放）

   已知限制（写在 README 里，别让人踩）：
     · tex 里的复杂表格只做「行列 + \\hline」的朴素还原，合并单元格会丢；
     · 题目里若有 raw HTML 的罕见写法，tex 里可能退化成纯文本；
     · 公式原样搬运，不重写，所以需要 amsmath / amssymb。
   ============================================================ */

(function (global) {
  "use strict";

  /* ============================================================
     一、极简 ZIP（store，不压缩）
     ============================================================ */

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function utf8(s) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(s);
    // 兜底（极老浏览器）：手工 UTF-8 编码
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0xd800 || c >= 0xe000) {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      } else {
        var c2 = s.charCodeAt(++i);
        var cp = 0x10000 + ((c & 0x3ff) << 10) + (c2 & 0x3ff);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63),
                 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      }
    }
    return new Uint8Array(out);
  }

  function u16(n) { return new Uint8Array([n & 0xff, (n >>> 8) & 0xff]); }
  function u32(n) {
    return new Uint8Array([n & 0xff, (n >>> 8) & 0xff,
                           (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
  }
  function concat(chunks) {
    var len = 0, i;
    for (i = 0; i < chunks.length; i++) len += chunks[i].length;
    var out = new Uint8Array(len), off = 0;
    for (i = 0; i < chunks.length; i++) {
      out.set(chunks[i], off);
      off += chunks[i].length;
    }
    return out;
  }

  /** DOS 时间/日期：固定成打包当天，避免依赖本地时区 */
  function dosDateTime(d) {
    d = d || new Date(2026, 10, 30, 0, 0, 0);
    var time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    var date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return { time: time, date: date };
  }

  /**
   * 把 [{name, data:Uint8Array}] 打成 zip（store 方法，不压缩）。
   * 压缩率为 0 换来实现简单、零依赖；试卷包本来也就几 MB。
   */
  function makeZip(files) {
    var dt = dosDateTime();
    var locals = [], centrals = [];
    var offset = 0;

    files.forEach(function (f) {
      var nameBytes = utf8(f.name);
      var data = f.data instanceof Uint8Array ? f.data : utf8(String(f.data || ""));
      var crc = crc32(data);

      var local = concat([
        u32(0x04034b50), u16(20), u16(0x0800), u16(0), // flags: UTF-8 文件名
        u16(dt.time), u16(dt.date),
        u32(crc), u32(data.length), u32(data.length),
        u16(nameBytes.length), u16(0),
        nameBytes
      ]);
      locals.push(local, data);

      var central = concat([
        u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0),
        u16(dt.time), u16(dt.date),
        u32(crc), u32(data.length), u32(data.length),
        u16(nameBytes.length), u16(0), u16(0),
        u16(0), u16(0), u32(0),
        u32(offset),
        nameBytes
      ]);
      centrals.push(central);
      offset += local.length + data.length;
    });

    var centralBytes = concat(centrals);
    var eocd = concat([
      u32(0x06054b50), u16(0), u16(0),
      u16(files.length), u16(files.length),
      u32(centralBytes.length), u32(offset), u16(0)
    ]);
    return concat(locals.concat([centralBytes, eocd]));
  }

  /* ============================================================
     二、Markdown 组包
     ============================================================ */

  var IMG_RE = /!\[([^\]]*)\]\(([^)]*)\)/g;

  function safeName(s, fallback) {
    var t = String(s == null ? "" : s).replace(/[\\/:*?"<>|\r\n\t]+/g, "_").trim();
    t = t.replace(/^\.+/, "").slice(0, 80);
    return t || fallback || "试卷";
  }

  /** 数据里的图片路径有两种写法（见 pdfbuild 的 pbImageURL），统一成 data/images/… */
  function resolveImage(raw, slug) {
    var s = String(raw || "").trim().split(/\s+/)[0];
    if (!s) return "";
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(s)) return s;
    if (/^data:/i.test(s) || /^blob:/i.test(s)) return s;
    if (s.indexOf("data/images/") === 0) return s;
    if (s.indexOf("./data/images/") === 0) return s.slice(2);
    if (s.indexOf("/data/images/") === 0) return s.slice(1);
    if (/^(?:\.\/)?images\//.test(s)) {
      return "data/images/" + slug + "/" + s.replace(/^(?:\.\/)?images\//, "");
    }
    return s;
  }

  /** 包内图片相对路径：images/<slug>/<文件名>（不带 data/ 前缀） */
  function bundleImagePath(resolved) {
    var s = String(resolved || "");
    var i = s.indexOf("data/images/");
    if (i >= 0) return s.slice(i + "data/".length);
    // 外链/data: 之类不打包，原样保留
    return s;
  }

  /** 把一个字段里的图片引用改写成包内相对路径，返回 [新文本, 收集到的图片] */
  function rewriteImages(md, slug, collected) {
    return String(md || "").replace(IMG_RE, function (m, alt, raw) {
      var resolved = resolveImage(raw, slug);
      if (!resolved) return m;
      var bpath = bundleImagePath(resolved);
      if (bpath.indexOf("images/") === 0) {
        collected.push({ file: bpath, src: resolved });
        return "![" + alt + "](" + bpath + ")";
      }
      return m;
    });
  }

  /**
   * 只在公式区间里修「二次转义」（见 unDoubleCommands）。
   * md 也一并修：不修的话 pandoc / KaTeX 读到 `\\begin{array}` 同样会出错，
   * 导出的两份源码应当口径一致。
   */
  function fixDoubledMathInMd(md) {
    var s = String(md || "");
    if (s.indexOf("\\\\") < 0) return s;
    s = s.replace(/\$\$([\s\S]+?)\$\$/g, function (m, body) {
      return "$$" + unDoubleCommands(body) + "$$";
    });
    return s.replace(/\$([^$\n]+?)\$/g, function (m, body) {
      return "$" + unDoubleCommands(body) + "$";
    });
  }

  /** 正文 → md 段落；顺带记下图片引用 */
  function mdBody(md, slug, collected) {
    var text = String(md || "").replace(/\r\n?/g, "\n").trim();
    return fixDoubledMathInMd(rewriteImages(text, slug, collected));
  }

  /**
   * 组 Markdown。
   * items: [{slug, name, qid, q, score}]
   * 返回 { text, images: [{file, src}] }
   */
  function buildMarkdown(items, meta, opts) {
    meta = meta || {};
    var withSolution = !(opts && opts.includeSolution === false);
    var title = safeName(meta.title || "物理竞赛组卷", "物理竞赛组卷");
    var today = meta.date || new Date().toISOString().slice(0, 10);
    var images = [];
    var out = [];

    out.push("# " + title);
    out.push("");
    out.push("> 物理竞赛题库 · 导出日期 " + today + " · 共 " + items.length + " 题");
    out.push("> 图片在 `images/` 目录下；公式用的是 `$…$` / `$$…$$`，可直接被 MathJax / KaTeX / pandoc 识别。");
    out.push("");

    items.forEach(function (it, i) {
      var q = it.q || {};
      var no = String(i + 1).padStart(2, "0");
      var chips = [];
      if (q.difficulty) chips.push(q.difficulty);
      var d = (typeof difficultyDOf === "function") ? difficultyDOf(q) : "";
      if (d !== "" && d !== null && d !== undefined) chips.push("D " + d);
      out.push("## 第 " + no + " 题" + (chips.length ? "（" + chips.join(" · ") + "）" : ""));
      out.push("");
      out.push("*出自：" + String(it.name || it.slug || "") + "*");
      out.push("");
      out.push(mdBody(q.content, it.slug, images) || "（本题没有题面内容）");
      out.push("");

      var sol = withSolution ? mdBody(q.analysis || "", it.slug, images) : "";
      if (withSolution && !sol) sol = mdBody(q.answer || "", it.slug, images);
      if (sol) {
        out.push("### 解答");
        out.push("");
        out.push(sol);
        out.push("");
      }
    });

    // 去重（同一张图可能在一卷里被引多次）
    var seen = {}, uniq = [];
    images.forEach(function (im) {
      if (seen[im.file]) return;
      seen[im.file] = 1;
      uniq.push(im);
    });

    return { text: out.join("\n").replace(/\n{4,}/g, "\n\n\n").trim() + "\n", images: uniq, title: title };
  }

  /* ============================================================
     三、Markdown → LaTeX
     ============================================================ */

  /** 把公式先摘出来换占位符，避免转义把公式改坏（与 app.js 的 stashMath 同思路） */
  var MATH_TOKEN = "\u0001M";

  function stashMath(md) {
    var store = [];
    var text = String(md || "").replace(/\$\$([\s\S]+?)\$\$/g, function (m, body) {
      store.push({ display: true, body: body });
      return MATH_TOKEN + (store.length - 1) + "\u0001";
    });
    text = text.replace(/\$([^$\n]+?)\$/g, function (m, body) {
      store.push({ display: false, body: body });
      return MATH_TOKEN + (store.length - 1) + "\u0001";
    });
    return { text: text, store: store };
  }

  /** \tag{1} 只在 equation 环境里合法，\[ \] 里会报错，这里降级成右对齐编号 */
  function fixMath(body) {
    var s = String(body || "").replace(/\\tag\s*\{([^}]*)\}/g, "\\qquad (\\text{$1})");
    return unDoubleCommands(s);
  }

  /**
   * 修「反斜杠被转义两次」的公式：`\\begin{array}` / `\\frac`。
   *
   * 题库里有少量题是从 LaTeX 源二次转义来的，公式体内的 `\` 变成了 `\\`，
   * 浏览器里 MathJax 会当成换行 + 文本、悄悄变形；搬到 xelatex 里则直接报
   * `Misplaced alignment tab character &` 编译失败（实测 3cd596ab 第 19 题）。
   *
   * 只改「`\\` 后面紧跟字母」这一种：真正的换行 `\\` 后面跟的是空白、`&`、
   * `[` 或者行尾，不会被误伤；标点转义（`\,` `\!` `\ `）也不受影响。
   */
  function unDoubleCommands(body) {
    if (!/\\\\[A-Za-z]/.test(body)) return body;
    return body.replace(/\\\\(?=[A-Za-z])/g, "\\");
  }

  function restoreMath(tex, store) {
    return tex.replace(/\u0001M(\d+)\u0001/g, function (m, i) {
      var item = store[Number(i)];
      if (!item) return "";
      var body = fixMath(item.body).trim();
      return item.display ? "\n\\[\n" + body + "\n\\]\n" : "$" + body + "$";
    });
  }

  function escTex(s) {
    return String(s == null ? "" : s)
      .replace(/\\/g, "\\textbackslash{}")
      .replace(/([{}%#&_])/g, "\\$1")
      .replace(/\^/g, "\\textasciicircum{}")
      .replace(/~/g, "\\textasciitilde{}")
      .replace(/</g, "\\textless{}")
      .replace(/>/g, "\\textgreater{}");
  }

  /** <sub>/<sup> → 数学上下标；<br> → 换行；其余标签直接剥掉 */
  function inlineHtml(html) {
    return String(html || "")
      .replace(/<br\s*\/?>/gi, "\\\\ ")
      .replace(/<sub>([\s\S]*?)<\/sub>/gi, function (m, x) { return "$_{" + x + "}$"; })
      .replace(/<sup>([\s\S]*?)<\/sup>/gi, function (m, x) { return "$^{" + x + "}$"; })
      .replace(/<\/(?:p|div|li|tr)>/gi, " ")
      .replace(/<[^>]+>/g, "");
  }

  /** 朴素表格：<table> → tabularx（合并单元格会丢失） */
  function tableToTex(html) {
    var rows = [];
    var rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    var m;
    while ((m = rowRe.exec(html))) {
      var cells = [];
      var cellRe = /<(t[hd])[^>]*>([\s\S]*?)<\/t[hd]>/gi;
      var c;
      while ((c = cellRe.exec(m[1]))) {
        // 单元格必须和正文一样走「转义 + 行内格式」，
        // 否则里面的 & % # 会把 tabularx 的列分隔符搞坏（实测报 Misplaced alignment tab）。
        cells.push(formatLine(inlineHtml(c[2])).replace(/\s+/g, " ").trim());
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return "";
    var cols = rows.reduce(function (a, r) { return Math.max(a, r.length); }, 0);
    var spec = "";
    for (var i = 0; i < cols; i++) spec += "X";
    var body = rows.map(function (r) {
      var cells = r.slice();
      while (cells.length < cols) cells.push("");
      return cells.join(" & ") + " \\\\";
    }).join("\n\\hline\n");
    return "\n\\begin{tabularx}{\\linewidth}{" + spec + "}\n\\hline\n" +
           body + "\n\\hline\n\\end{tabularx}\n";
  }

  /** 图片：![alt](images/slug/x.png) → \includegraphics
      路径不做 LaTeX 转义：`\_` 之类会把文件名改坏，graphicx 自己认得好这类路径。
      available 给了集合时，不在集合里的图（源站就缺）换成 fbox 占位，
      否则 xelatex 会直接报 "not a recognized image format" 中止编译。 */
  function imageToTex(alt, path, available) {
    var p = String(path || "").trim().split(/\s+/)[0];
    if (!p) return "";
    p = decodeURIComponentSafe(p).replace(/[{}]/g, "");
    var caption = String(alt || "").trim();

    if (available && !available.has(p.replace(/^\.\//, ""))) {
      var base = p.split("/").pop();
      return "\n\\begin{center}\\fbox{（缺图：" + escTex(base) + "）}\\end{center}\n";
    }

    var fig = "\\begin{center}\n\\includegraphics[width=0.82\\linewidth,keepaspectratio]{" +
              p + "}\n";
    if (caption) fig += "\n{\\small " + escTex(caption) + "}\n";
    return fig + "\\end{center}\n";
  }

  function decodeURIComponentSafe(s) {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  }

  function inlineFormat(s) {
    return String(s)
      .replace(/`([^`]+)`/g, function (m, c) { return "\\texttt{" + escTex(c) + "}"; })
      .replace(/\*\*([^*]+)\*\*/g, function (m, b) { return "\\textbf{" + escTex(b) + "}"; })
      .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, function (m, pre, b) {
        return pre + "\\emph{" + escTex(b) + "}";
      })
      .replace(/~~([^~]+)~~/g, function (m, b) { return "\\sout{" + escTex(b) + "}"; });
  }

  /**
   * 一段「没有公式」的 Markdown 文本 → LaTeX。
   * 处理：标题、列表、引用、图片、表格、粗斜体、行内代码、转义。
   */
  function textToTex(text, available) {
    var s = String(text || "").replace(/\r\n?/g, "\n");

    // 表格先整体替换（表里通常不含公式占位符以外的结构）
    s = s.replace(/<table[\s\S]*?<\/table>/gi, function (html) { return "\n" + tableToTex(html) + "\n"; });

    var lines = s.split("\n");
    var out = [];
    var listType = null;

    function closeList() {
      if (listType) { out.push("\\end{" + listType + "}"); listType = null; }
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();

      if (!trimmed) { closeList(); out.push(""); continue; }

      // 代码围栏（残留的 ``` 单行也算）
      if (/^```/.test(trimmed)) { closeList(); continue; }

      // 标题
      var h = trimmed.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        closeList();
        var lvl = h[1].length;
        var cmd = lvl === 1 ? "section" : lvl === 2 ? "subsection" : "subsubsection";
        out.push("\\" + cmd + "*{" + inlineFormat(h[2]) + "}");
        out.push("");
        continue;
      }

      // 引用
      var q = trimmed.match(/^>\s?(.*)$/);
      if (q) { closeList(); out.push("\\begin{quote}" + inlineFormat(q[1]) + "\\end{quote}"); continue; }

      // 图片（独占一行）
      var img = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
      if (img) { closeList(); out.push(imageToTex(img[1], img[2], available)); continue; }

      // 列表
      var ul = trimmed.match(/^[-*+]\s+(.*)$/);
      var ol = trimmed.match(/^\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        var want = ul ? "itemize" : "enumerate";
        if (listType !== want) {
          closeList();
          out.push("\\begin{" + want + "}");
          listType = want;
        }
        out.push("\\item " + inlineFormat((ul || ol)[1]));
        continue;
      }
      closeList();

      // 普通段落：行内图片 + 行内格式 + 转义
      var para = line.replace(IMG_RE, function (m, alt, path) {
        // 段落中间的图也单独成块，避免挤在文字里
        return imageToTex(alt, path, available);
      });
      // 先转义再还原加粗这些标记：inlineFormat 内部对内容 escTex，
      // 所以先把整行按标记切出来处理，剩下的纯文本再转义。
      out.push(formatLine(para));
    }
    closeList();
    return out.join("\n");
  }

  /** 行内：先切出 `code` / **bold** / *em*，其余文本段各自转义 */
  function formatLine(line) {
    var pattern = /(`[^`]+`|\*\*[^*]+\*\*|(^|[^*\w])\*[^*\n]+\*(?!\*))/;
    var out = "";
    var rest = line;
    var guard = 0;
    while (rest && guard++ < 500) {
      var m = rest.match(pattern);
      if (!m) break;
      var idx = m.index + (m[2] ? m[2].length : 0);
      out += escTex(rest.slice(0, idx));
      out += inlineFormat(m[0]);
      rest = rest.slice(idx + m[0].length);
    }
    out += escTex(rest);
    return out;
  }

  /** Markdown（含公式）→ LaTeX 正文；available 是「包里真的有的图片」集合 */
  function mdToTex(md, available) {
    var stashed = stashMath(md);
    var tex = textToTex(stashed.text, available);
    tex = restoreMath(tex, stashed.store);
    return tex.trim();
  }

  function texDocument(items, meta, mdTitle, opts) {
    meta = meta || {};
    var available = (opts && opts.available) || null;
    var withSolution = !(opts && opts.includeSolution === false);
    var title = escTex(meta.title || mdTitle || "物理竞赛组卷");
    var today = meta.date || new Date().toISOString().slice(0, 10);
    var body = [];

    items.forEach(function (it, i) {
      var q = it.q || {};
      var no = String(i + 1).padStart(2, "0");
      var chips = [];
      if (q.difficulty) chips.push(q.difficulty);
      var d = (typeof difficultyDOf === "function") ? difficultyDOf(q) : "";
      if (d !== "" && d !== null && d !== undefined) chips.push("D " + d);
      var head = "第 " + no + " 题" + (chips.length ? "（" + chips.join(" · ") + "）" : "");

      body.push("\\section*{" + escTex(head) + "}");
      body.push("{\\small\\itshape 出自：" + escTex(String(it.name || it.slug || "")) + "}\\par\\smallskip");
      // 图片路径要换成包内相对路径（images/<slug>/…），否则 \includegraphics 找不到
      body.push(mdToTex(rewriteImages(q.content || "", it.slug, []), available) || "（本题没有题面内容）");
      body.push("");

      var sol = withSolution ? (q.analysis || q.answer || "") : "";
      if (sol) {
        body.push("\\subsection*{解答}");
        body.push(mdToTex(rewriteImages(sol, it.slug, []), available));
        body.push("");
      }
    });

    var preamble = [
      "% 由「Wasio的物理竞赛题库」导出 —— 公式原样搬运，正文做了 LaTeX 转义。",
      "% 编译：xelatex " + safeName(title, "paper") + ".tex（需要 ctex 宏包，建议 TeX Live 2023+）",
      "\\documentclass[11pt]{ctexart}",
      "\\usepackage[a4paper,margin=2.2cm]{geometry}",
      "\\usepackage{amsmath,amssymb,graphicx,tabularx,array,enumitem,ulem}",
      "\\usepackage[colorlinks=true,linkcolor=blue,urlcolor=blue]{hyperref}",
      "\\graphicspath{{./}{images/}}",
      "\\setlength{\\parindent}{0pt}",
      "\\setlength{\\parskip}{0.55em}",
      "\\title{" + title + "}",
      "\\author{Wasio的物理竞赛题库}",
      "\\date{导出日期 " + escTex(today) + "}",
      "",
      "\\begin{document}",
      "\\maketitle",
      ""
    ];

    return preamble.concat(body).concat(["\\end{document}", ""]).join("\n");
  }

  /* ============================================================
     四、浏览器侧：收集题目 → 抓图 → 打包下载
     ============================================================ */

  var README_TEXT = [
    "# 组卷导出包说明",
    "",
    "这个包是把页面上「已选题目」导成源码：`<卷名>.md` 是 Markdown，`<卷名>.tex` 是 LaTeX，",
    "`images/` 里是正文引用的原图。两者内容一一对应，改哪一份都行。",
    "",
    "## 编译 LaTeX",
    "",
    "```bash",
    "xelatex <卷名>.tex   # 跑两遍，第二次目录/交叉引用才稳",
    "```",
    "",
    "需要 ctex（中文）、amsmath/amssymb（公式）、graphicx（图片）、tabularx（表格）。",
    "TeX Live 2023 及以上默认都带；Overleaf 选 XeLaTeX 编译器即可。",
    "图片路径写的是 `images/<卷号>/<文件名>`，保持目录结构就能直接编译。",
    "",
    "## Markdown",
    "",
    "公式用 `$…$` / `$$…$$`，图片用相对路径 `images/…`。",
    "VSCode（Markdown Preview Enhanced）、Typora、Obsidian、pandoc 都能直接渲染；",
    "pandoc 也能再从 md 生成别的格式：`pandoc <卷名>.md -o 试卷.docx`。",
    "",
    "## 已知限制",
    "",
    "- 表格做了朴素还原（行列 + 横线），合并单元格会退化成普通格子；",
    "- 极端罕见的 raw HTML 写法在 tex 里可能变成纯文本；",
    "- 公式不重写，题目原文怎么写就怎么搬，所以需要 amsmath / amssymb；",
    "- 图片保持原图，没有压缩（Markdown 渲染慢的话是图太大，不是包坏了）。",
    ""
  ].join("\n");

  /** 拉一张图，返回 Uint8Array；失败返回 null（不中断导出） */
  async function fetchImage(src) {
    try {
      var res = await fetch(src, { cache: "force-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      var buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    } catch (err) {
      console.warn("[mdexport] 图片取不到，已跳过：", src, err && err.message);
      return null;
    }
  }

  async function buildZipBlob() {
    // 数据通道复用 pdfbuild 的三个函数：读选题 → 取卷 → 预处理正文
    var local = pbReadLocal();
    var fetched = await pbFetchItems(local.items);
    var items = fetched.items || [];
    if (!items.length) throw new Error("没有可导出的题目");

    // 正文预处理（还原 \_ 转义、把图片补成 data/images/… 全路径）
    items.forEach(function (it) {
      var q = it.q || {};
      if (typeof pbPrepareMd === "function") {
        q.content = pbPrepareMd(q.content || "", it.slug);
        q.analysis = pbPrepareMd(q.analysis || "", it.slug);
        q.answer = pbPrepareMd(q.answer || "", it.slug);
      }
    });

    var meta = {
      title: (typeof pbTitle === "function" ? pbTitle() : ""),
      date: (typeof pbToday === "function" ? pbToday() : new Date().toISOString().slice(0, 10))
    };

    // 与「含解析与答案」勾选保持一致：不勾就只导题面（题卷），勾了就带解答
    var withSolution = true;
    if (typeof document !== "undefined") {
      var cb = document.getElementById("pg-analysis");
      if (cb) withSolution = !!cb.checked;
    }
    var opts = { includeSolution: withSolution };

    var md = buildMarkdown(items, meta, opts);

    // 先把图抓下来（抓不到的记进 missing），再生成 tex ——
    // tex 里对缺失的图换成占位框，否则 xelatex 会在缺图处直接中止编译。
    var files = [];
    var missing = [];
    var available = new Set();
    for (var i = 0; i < md.images.length; i++) {
      var im = md.images[i];
      var data = await fetchImage(im.src);
      if (!data) { missing.push(im.file); continue; }
      files.push({ name: im.file, data: data });
      available.add(im.file);
    }

    var tex = texDocument(items, meta, md.title, { available: available, includeSolution: withSolution });

    var readme = README_TEXT;
    if (missing.length) {
      readme += "\n## 注意\n\n以下图片在导出时没取到（源文件可能缺失），包里没有：\n\n" +
                missing.map(function (m) { return "- " + m; }).join("\n") + "\n";
    }

    var base = safeName(meta.title, "物理竞赛组卷");
    files.unshift({ name: base + ".md", data: md.text });
    files.unshift({ name: base + ".tex", data: tex });
    files.unshift({ name: "README.md", data: readme });

    return { bytes: makeZip(files), name: base + "-md-tex.zip", count: items.length,
             images: files.length - 3, missing: missing };
  }

  function download(bytes, filename) {
    var blob = new Blob([bytes], { type: "application/zip" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* ============================================================
     五、按钮接线（只在 pdfgen 页生效）
     ============================================================ */

  function setMsg(text, kind) {
    var el = document.getElementById("pg-msg");
    if (!el) return;
    el.textContent = text;
    el.className = "pg-msg" + (kind ? " " + kind : "");
    el.hidden = false;
  }

  async function onExport() {
    var btn = document.getElementById("pg-dl-mdtex");
    var old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "正在打包…"; }
    try {
      var r = await buildZipBlob();
      download(r.bytes, r.name);
      var msg = "已导出 " + r.count + " 题（" + r.images + " 张图）" +
                (r.missing.length ? "，有 " + r.missing.length + " 张图没取到" : "");
      setMsg(msg, "ok");
    } catch (err) {
      console.error("[mdexport]", err);
      setMsg("导出失败：" + (err && err.message ? err.message : err), "err");
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || "导出 MD/LaTeX 组包"; }
    }
  }

  function install() {
    var btn = document.getElementById("pg-dl-mdtex");
    if (!btn || btn.dataset.mdBound) return;
    btn.dataset.mdBound = "1";
    btn.addEventListener("click", onExport);
    // 与 PDF 按钮保持一致：没选题时禁用（pdfbuild 的 PB_BTN_IDS 里已包含本 id）
    if (typeof pbState !== "undefined") btn.disabled = !pbState.items.length;
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", install, { once: true });
    } else {
      install();
    }
  }

  global.MDEXPORT = {
    makeZip: makeZip,
    buildMarkdown: buildMarkdown,
    mdToTex: mdToTex,
    texDocument: texDocument,
    buildZipBlob: buildZipBlob,
    README_TEXT: README_TEXT
  };

  if (typeof module !== "undefined" && module.exports) module.exports = global.MDEXPORT;
})(typeof window !== "undefined" ? window : globalThis);
