/* ============================================================
   讲义（/notes/）公共外壳：页头 / MathJax 按需加载
   ------------------------------------------------------------
   讲义与题库（/problems/）是两块相互独立的东西，所以这里：
     · 不加载题库的 app.css —— 视觉上刻意区分（纸面阅读的朴素风格）；
     · 页头只有「WASIO 讲义」和本页内的链接，题库只在页脚留一个入口；
     · 公式优先用「发布时预渲染好的 HTML」（notes/data/<id>.html），
       那样一个字节的 MathJax 都不用下；只有预渲染文件缺失时，
       才临时按需去加载 /problems/assets/mathjax/tex-svg-full.js。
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

  /* ---------------------------------------------- MathJax（按需） */

  var _mj = null;

  function ensureMathJax() {
    if (_mj) return _mj;
    _mj = new Promise(function (resolve) {
      var t0 = Date.now();
      (function poll() {
        var mj = window.MathJax;
        if (mj && mj.startup && mj.startup.promise) {
          mj.startup.promise.then(resolve, resolve);
          return;
        }
        // note.html 里已经用 <script defer> 引了这个脚本：等它加载完，别再插第二份
        if (document.querySelector('script[src$="tex-svg-full.js"]')) {
          if (Date.now() - t0 > 25000) { resolve(); return; }
          setTimeout(poll, 50);
          return;
        }
        var s = document.createElement("script");
        s.src = "/problems/assets/mathjax/tex-svg-full.js";
        s.onload = function () { poll(); };
        s.onerror = function () { resolve(); };
        (document.head || document.documentElement).appendChild(s);
      })();
    });
    return _mj;
  }

  /** 排版：el 可以是元素，也可以是元素数组（配合分段懒加载） */
  function typeset(el) {
    if (!el || (Array.isArray(el) && !el.length)) return Promise.resolve();
    return ensureMathJax().then(function () {
      var mj = window.MathJax;
      if (!mj || !mj.typesetPromise) return;
      return mj.typesetPromise(Array.isArray(el) ? el : [el]).catch(function (e) {
        console.warn("公式排版失败：", e);
      });
    });
  }

  window.NOTES_BASE = {
    renderTopbar: renderTopbar,
    typeset: typeset,
    ensureMathJax: ensureMathJax,
    esc: esc,
  };
})();
