/* ============================================================
   讲义（/notes/）公共外壳：页头 / MathJax
   ------------------------------------------------------------
   讲义与题库（/problems/）是两块相互独立的东西，所以这里：
     · 不加载题库的 app.css —— 视觉上刻意区分（纸面阅读的朴素风格）；
     · 页头只有「WASIO 讲义」和本页内的链接，题库只在页脚留一个入口；
     · 数学排版复用 /problems/assets/mathjax/tex-svg-full.js（2.2MB，不重复放）。
   ============================================================ */

(function () {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /** 页头：品牌 + 本块内部的导航（目录 / 回到题库） */
  function renderTopbar() {
    var bar = document.querySelector(".nb-head-inner");
    if (!bar) return;
    var here = location.pathname.replace(/\/+$/, "/");
    var onIndex = /\/notes\/?$/.test(here);

    bar.innerHTML =
      '<a class="nb-brand" href="./">WASIO 讲义</a>' +
      '<nav class="nb-nav">' +
      (onIndex ? "" : '<a href="./">目录</a>') +
      '<a href="/problems/">题库</a>' +
      "</nav>";
  }

  /* ---------------------------------------------- MathJax */

  // 讲义正文用 $…$ / $$…$$（Draft 的原始写法），\( \) 是渲染器还原公式时用的。
  window.MathJax = {
    tex: {
      inlineMath: [["$", "$"], ["\\(", "\\)"]],
      displayMath: [["$$", "$$"], ["\\[", "\\]"]],
      processEscapes: true,
      packages: { "[+]": ["ams", "boldsymbol", "physics", "bm"] },
      macros: {
        dif: "\\,\\mathrm{d}",
      },
    },
    options: {
      skipHtmlTags: ["script", "noscript", "style", "textarea", "pre", "code"],
      ignoreHtmlClass: "no-mathjax",
    },
    svg: { fontCache: "global" },
    startup: { typeset: false },
  };

  function loadMathJax() {
    return new Promise(function (resolve) {
      var s = document.createElement("script");
      s.src = "/problems/assets/mathjax/tex-svg-full.js";
      s.async = false;
      s.onload = function () {
        var mj = window.MathJax;
        if (mj && mj.startup && mj.startup.promise) mj.startup.promise.then(resolve, resolve);
        else resolve();
      };
      s.onerror = function () { resolve(); };
      (document.head || document.documentElement).appendChild(s);
    });
  }

  var _ready = null;

  /** 等 MathJax 就绪后把 el 里的公式排出来；失败静默降级 */
  function typeset(el) {
    if (!_ready) _ready = loadMathJax();
    return _ready.then(function () {
      var mj = window.MathJax;
      if (!mj || !mj.typesetPromise || !el) return;
      return mj.typesetPromise([el]).catch(function (e) {
        console.warn("公式排版失败：", e);
      });
    });
  }

  window.NOTES_BASE = { renderTopbar: renderTopbar, typeset: typeset, esc: esc };
})();
