/* 星梦Staream · 零依赖 Markdown + LaTeX 渲染引擎
 * 浏览器里挂 window.ZBMD；Node 构建脚本用 module.exports / vm 取同一个对象。
 * 设计取舍：不引外部库、不发网络请求、不执行用户写的 HTML。
 * 所有原文先转义，块级结构与行内结构各自用占位符保护代码与公式，
 * 因此 C 代码里的 $$、Markdown 里的 <tag> 都不会被误解析或注入。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ZBMD = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var PH = '\u0001ZB';
  var store = {};
  var seq = 0;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function reset() { store = {}; seq = 0; }
  function stash(html) { var k = PH + (++seq) + '\u0001'; store[k] = html; return k; }
  function restore(s) {
    return String(s).replace(/\u0001ZB\d+\u0001/g, function (k) { return store[k] || ''; });
  }
  function isStash(s) { return /^\u0001ZB\d+\u0001$/.test(String(s).trim()); }
  function safeUrl(u) {
    var s = String(u || '').trim();
    if (/^(https?:\/\/|mailto:|#|\/|\.\/|\.\.\/)/i.test(s)) return esc(s);
    if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
    if (/^assets\//i.test(s)) return esc(s);
    return '#';
  }
  /* Markdown 链接的两条规则（工坊里写的链接在前台、预览、静态阅读版一致）：
     以 / 开头 = 内链接，点击时把这段链接文本接在当前站点网址后面；
     其余 = 外链接，直接加载链接文本对应的网页，没写协议时补 https://。
     站内锚点 / 哈希路由（#…）与 mailto: / tel: 保持原样，不被当成外链。 */
  function linkInfo(raw) {
    var s = String(raw == null ? '' : raw).trim()
      .replace(/&amp;/g, '&').replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    if (s.charAt(0) === '/') return { href: esc(s), kind: 'inner' };
    if (/^(#|mailto:|tel:)/i.test(s)) return { href: esc(s), kind: 'local' };
    var abs = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : 'https://' + s;
    return { href: esc(abs), kind: 'outer' };
  }

  /* ---------------- Obsidian 双链 ----------------
     [[#标题]] 指本文的某个标题、[[标题]] / [[另一篇#标题]] 指别处，
     [[目标|显示文字]] 换显示文字。站内只有文章这一层，所以按这个顺序找：
       ① 带 # 的先在本文标题表里找（与目录 / 标题 id 同一套算法）；
       ② 不带 # 的先当本文标题，再交给页面注册的解析器找文章标题；
       ③ 都找不到就保留文字、压成虚线，不报错也不把双方括号露给读者。
     标题表在 render() 开头按原文扫一遍，所以链接写在标题前面也能对上。 */
  var wikiMap = null;      /* norm(标题文字) → 锚点 id（只属于当前这篇文档） */
  var wikiResolver = null;  /* 由页面注册：name, head → { href, name, outer } | null */
  function wikiNorm(s) {
    return String(s == null ? '' : s)
      .replace(/[\s\u3000]+/g, '')
      .replace(/[，。、：；！？·—–\-_~'"“”‘’（）()【】《》〈〉「」『』.,:;!?|*`^=+]/g, '')
      .toLowerCase();
  }
  /* 标题锚点：小写 → 非字母数字汉字压成 - → 截 40 字符（目录与双链共用这一处） */
  function headSlug(text) {
    return 'h-' + String(text).toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, '-').slice(0, 40);
  }
  /* 扫原文里所有标题行，建一张「归一文字 → 锚点」表。
     判定与 render() 完全同款：##| 是渐变竖线标题，井号后带 | 的当表格行跳过。 */
  function wikiScan(lines) {
    var map = {};
    for (var i = 0; i < lines.length; i++) {
      var hd = String(lines[i]).match(/^ {0,3}(#{1,6})(\|?)\s+(.+?)\s*#*\s*$/);
      if (!hd) continue;
      if (hd[2] && hd[3].indexOf('|') >= 0) continue;
      var k = wikiNorm(hd[3]);
      if (k && !map[k]) map[k] = headSlug(hd[3]);
    }
    return map;
  }
  function wikiLinkHtml(raw) {
    var inner = String(raw == null ? '' : raw).trim();
    var bar = inner.indexOf('|');
    var target = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
    /* 没写 | 时不要拿整串当文字：[[#标题]] 的显示文字是标题本身，不带井号 */
    var label = bar >= 0 ? inner.slice(bar + 1).trim() : '';
    if (!target) return '';
    var hash = target.indexOf('#');
    var doc = hash > 0 ? target.slice(0, hash).trim() : '';
    var head = hash >= 0 ? target.slice(hash + 1).trim() : '';
    var id = '';
    if (head && wikiMap) id = wikiMap[wikiNorm(head)] || '';
    if (!id && wikiMap && !doc) id = wikiMap[wikiNorm(target)] || '';
    var text = label || head || doc || target;
    if (id) return '<a class="zb-wikilink" href="#' + id + '" data-wiki="1">' + text + '</a>';
    var hit = wikiResolver ? wikiResolver(doc || target, head) : null;
    if (hit && hit.href) {
      return '<a class="zb-wikilink" href="' + esc(hit.href) + '"' +
        (hit.outer ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' + text + '</a>';
    }
    return '<span class="zb-wikilink is-missing" title="站内没有「' + target + '」">' + text + '</span>';
  }

  /* ---------------- LaTeX ---------------- */
  var SYM = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ',
    varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ',
    varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    times: '×', div: '÷', pm: '±', mp: '∓', cdot: '·', ast: '∗', star: '⋆',
    circ: '∘', bullet: '∙', le: '≤', leq: '≤', ge: '≥', geq: '≥',
    ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃',
    cong: '≅', propto: '∝', infty: '∞', partial: '∂', nabla: '∇',
    forall: '∀', exists: '∃', in: '∈', notin: '∉', ni: '∋',
    subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
    cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅',
    land: '∧', wedge: '∧', lor: '∨', vee: '∨', neg: '¬', lnot: '¬',
    oplus: '⊕', otimes: '⊗', perp: '⊥', angle: '∠', triangle: '△',
    to: '→', rightarrow: '→', longrightarrow: '⟶', leftarrow: '←',
    Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
    implies: '⇒', iff: '⇔', ldots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱',
    hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ',
    lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', langle: '⟨', rangle: '⟩',
    prime: '′', degree: '°', surd: '√', checkmark: '✓'
  };
  var BIG = {
    sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭',
    oint: '∮', bigcup: '⋃', bigcap: '⋂', bigvee: '⋁', bigwedge: '⋀',
    bigoplus: '⊕', bigotimes: '⊗', bigodot: '⊙', lim: 'lim', limsup: 'lim sup', liminf: 'lim inf'
  };
  var FUNC = {
    sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc',
    arcsin: 'arcsin', arccos: 'arccos', arctan: 'arctan', sinh: 'sinh', cosh: 'cosh',
    tanh: 'tanh', log: 'log', ln: 'ln', lg: 'lg', exp: 'exp', max: 'max', min: 'min',
    arg: 'arg', det: 'det', dim: 'dim', gcd: 'gcd', mod: 'mod', Pr: 'Pr'
  };
  var BB = {
    R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', E: '𝔼', F: '𝔽', H: 'ℍ'
  };
  function charHtml(c) {
    if (/[A-Za-z]/.test(c)) return '<i class="zb-var">' + c + '</i>';
    if (/[0-9]/.test(c)) return '<span class="zb-digit">' + c + '</span>';
    if (c === '+' || c === '-' || c === '=' || c === '<' || c === '>') {
      return '<span class="zb-op">' + esc(c) + '</span>';
    }
    return '<span class="zb-textchar">' + esc(c) + '</span>';
  }
  function plainText(s) {
    return esc(String(s)).replace(/[A-Za-z0-9]/g, function (c) { return c; });
  }
  function textHtml(s, cls) {
    return '<span class="' + (cls || 'zb-text') + '">' + plainText(s) + '</span>';
  }
  function fracHtml(a, b) {
    return '<span class="zb-frac"><span class="zb-num">' + a + '</span>' +
      '<span class="zb-den">' + b + '</span></span>';
  }
  function sqrtHtml(n, x) {
    return '<span class="zb-sqrt">' + (n ? '<span class="zb-root-deg">' + n + '</span>' : '') +
      '<span class="zb-radical">√</span><span class="zb-radicand">' + x + '</span></span>';
  }
  function accentHtml(kind, x) {
    var mark = { hat: '^', bar: '‾', vec: '→', tilde: '~', dot: '˙', ddot: '¨',
      overline: '‾', underline: '_', widehat: '^' }[kind] || '^';
    return '<span class="zb-accent zb-accent-' + kind + '"><span class="zb-accent-mark">' +
      mark + '</span><span class="zb-accent-base">' + x + '</span></span>';
  }
  function bigHtml(op, sub, sup) {
    return '<span class="zb-bigop"><span class="zb-over">' + sup + '</span>' +
      '<span class="zb-op">' + op + '</span><span class="zb-under">' + sub + '</span></span>';
  }
  /* 矩阵环境的括号：与内容同高，由边框式可伸缩括号包住（见 delimHtml） */
  var ENV_FENCE = {
    pmatrix: ['(', ')'], bmatrix: ['[', ']'], Bmatrix: ['{', '}'],
    vmatrix: ['|', '|'], Vmatrix: ['‖', '‖'], cases: ['{', '']
  };
  function envHtml(name, body) {
    var rows = String(body).split(/\\\\/).map(function (r) { return r.trim(); }).filter(function (r) { return r !== ''; });
    var isAligned = /^(aligned|align|split|gathered|gather)$/.test(name);
    var parseRow = function (r) { return r.split('&').map(function (c) { return texToHtml(c.trim()); }); };
    if (isAligned) {
      return '<span class="zb-aligned">' + rows.map(function (r) {
        return '<span class="zb-line">' + parseRow(r).map(function (c) {
          return '<span class="zb-cell">' + c + '</span>';
        }).join('') + '</span>';
      }).join('') + '</span>';
    }
    var cells = rows.map(parseRow);
    var table = '<span class="zb-mtable">' +
      cells.map(function (r) {
        return '<span class="zb-mrow">' + r.map(function (c) {
          return '<span class="zb-mcell">' + c + '</span>';
        }).join('') + '</span>';
      }).join('') + '</span>';
    var fd = ENV_FENCE[name];
    if (fd) {
      return '<span class="zb-matrix zb-matrix-' + esc(name) + ' zb-fence">' +
        delimHtml(fd[0]) + '<span class="zb-fence-body">' + table + '</span>' +
        (fd[1] ? delimHtml(fd[1]) : '') + '</span>';
    }
    return '<span class="zb-matrix zb-matrix-' + esc(name) + '">' + table + '</span>';
  }

  /* ---------------- 可伸缩括号 ----------------
     括号按内容高度自动撑满：在 10×60 的视图里画一条折线，SVG 横向不变、纵向拉长，
     vector-effect="non-scaling-stroke" 让笔画粗细不被拉粗——矩阵、分式、\left…\right
     里的括号都随内容变高，和 LaTeX / 洛谷的括号一样笔锋均匀、上下贴合。 */
  var DELIM_PATH = {
    '(': 'M8.5 1.5 C3.2 15 3.2 45 8.5 58.5',
    ')': 'M1.5 1.5 C6.8 15 6.8 45 1.5 58.5',
    '[': 'M8.5 1.5 H3 V58.5 H8.5',
    ']': 'M1.5 1.5 H7 V58.5 H1.5',
    '{': 'M8.2 1.5 C4.6 1.5 5.2 8.5 5.2 17 C5.2 25.5 2.8 28.4 1.2 30 C2.8 31.6 5.2 34.5 5.2 43 C5.2 51.5 4.6 58.5 8.2 58.5',
    '}': 'M1.8 1.5 C5.4 1.5 4.8 8.5 4.8 17 C4.8 25.5 7.2 28.4 8.8 30 C7.2 31.6 4.8 34.5 4.8 43 C4.8 51.5 5.4 58.5 1.8 58.5',
    '|': 'M5 0 V60',
    '‖': 'M3.4 0 V60 M6.6 0 V60',
    '⟨': 'M8.2 1.5 L2 30 L8.2 58.5',
    '⟩': 'M1.8 1.5 L8 30 L1.8 58.5',
    '⌊': 'M3 1.5 V58.5 H8.5',
    '⌋': 'M7 1.5 V58.5 H1.5',
    '⌈': 'M3 58.5 V1.5 H8.5',
    '⌉': 'M7 58.5 V1.5 H1.5'
  };
  function delimHtml(d) {
    if (!d) return '';
    var p = DELIM_PATH[d];
    if (!p) return '<span class="zb-delim">' + esc(d) + '</span>';
    return '<span class="zb-dv"><svg viewBox="0 0 10 60" preserveAspectRatio="none" aria-hidden="true">' +
      '<path d="' + p + '" fill="none" stroke="currentColor" stroke-width="1.35" ' +
      'vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
  }
  function fenceHtml(open, close, inner) {
    return '<span class="zb-fence">' + delimHtml(open) +
      '<span class="zb-fence-body">' + inner + '</span>' + delimHtml(close) + '</span>';
  }

  function texToHtml(src) {
    var s = String(src == null ? '' : src);
    var i = 0;
    var rightStack = [];   /* 嵌套的 \left…\right：栈顶收集自己的右括号 */
    function skip() { while (i < s.length && /\s/.test(s[i])) i++; }
    function readArg() {
      skip();
      if (i >= s.length) return '';
      if (s[i] === '{') { i++; return parseSeq('}'); }
      var a = parseAtom();
      return a ? a.html : '';
    }
    /* 读一个定界符：普通字符或用反斜杠转义的 \{ \} \langle \rangle \| 等；. 表示空 */
    function readDelim() {
      skip();
      if (i >= s.length) return '';
      var c = s[i];
      if (c === '\\') {
        i++;
        if (i >= s.length) return '';
        var dn = '';
        while (i < s.length && /[A-Za-z]/.test(s[i])) { dn += s[i]; i++; }
        if (!dn) { var ch = s[i]; i++; return ch === '.' ? '' : ch; }
        return ({ lbrace: '{', rbrace: '}', lvert: '|', rvert: '|', langle: '⟨', rangle: '⟩',
          lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', vert: '|', Vert: '‖' }[dn]) ||
          (SYM[dn] || dn);
      }
      i++;
      return c === '.' ? '' : c;
    }
    function readBracket() {
      skip();
      if (i >= s.length || s[i] !== '[') return '';
      i++;
      var buf = '';
      while (i < s.length && s[i] !== ']') { buf += s[i]; i++; }
      if (i < s.length) i++;
      return texToHtml(buf);
    }
    function command() {
      i++; // backslash
      if (i >= s.length) return { html: '\\' };
      var c = s[i];
      if (!/[A-Za-z]/.test(c)) {
        i++;
        if (c === '\\') return { html: '<span class="zb-break"></span>' };
        if (c === '{' || c === '}') return { html: textHtml(c) };
        if (c === ',' || c === ';' || c === '!' || c === ' ' || c === ':') {
          return { html: '<span class="zb-thinspace"></span>' };
        }
        if (c === '|') return { html: '<span class="zb-delim">‖</span>' };
        if (c === '%') { while (i < s.length && s[i] !== '\n') i++; return { html: '' }; }
        return { html: textHtml(c) };
      }
      var name = '';
      while (i < s.length && /[A-Za-z]/.test(s[i])) { name += s[i]; i++; }
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
        var a = readArg(), b = readArg();
        return { html: fracHtml(a, b) };
      }
      if (name === 'binom' || name === 'dbinom') {
        var n = readArg(), k = readArg();
        return { html: '<span class="zb-binom">' + fracHtml(n, k) + '</span>' };
      }
      if (name === 'sqrt') {
        var deg = readBracket(), rad = readArg();
        return { html: sqrtHtml(deg, rad) };
      }
      if (name === 'text' || name === 'textrm' || name === 'operatorname' ||
          name === 'mathrm' || name === 'mathbf' || name === 'mathsf' || name === 'mathtt' ||
          name === 'mathbb' || name === 'mathcal' || name === 'mathfrak' || name === 'boldsymbol') {
        var raw = '';
        skip();
        if (s[i] === '{') {
          i++;
          var depth = 1;
          while (i < s.length && depth) {
            if (s[i] === '{') depth++;
            else if (s[i] === '}') { depth--; if (!depth) { i++; break; } }
            raw += s[i]; i++;
          }
        }
        var cls = name === 'mathbb' ? 'zb-bb' : (name === 'mathcal' ? 'zb-cal' :
          (name === 'mathbf' || name === 'boldsymbol' ? 'zb-bold' : 'zb-text'));
        var body = name === 'mathbb' ? esc(raw).replace(/[A-Z]/g, function (x) { return BB[x] || x; })
          : plainText(raw);
        return { html: '<span class="' + cls + '">' + body + '</span>' };
      }
      if (/^(hat|bar|vec|tilde|dot|ddot|overline|underline|widehat)$/.test(name)) {
        return { html: accentHtml(name, readArg()) };
      }
      if (name === 'left') {
        var open = readDelim();
        var cap = { close: '' };
        rightStack.push(cap);
        var innerBody = parseSeq(null);
        rightStack.pop();
        return { html: fenceHtml(open, cap.close, innerBody) };
      }
      if (name === 'right') {
        if (rightStack.length) {
          rightStack[rightStack.length - 1].close = readDelim();
          return null;   /* 结束 \left 打开的序列，由外层 command 包上括号 */
        }
        readDelim();
        return { html: '' };
      }
      if (name === 'big' || name === 'Big' || name === 'bigg' || name === 'Bigg') {
        var bd = readDelim();
        var bsz = { big: 1.28, Big: 1.55, bigg: 1.95, Bigg: 2.45 }[name];
        return { html: bd ? '<span class="zb-delim" style="font-size:' + bsz + 'em">' +
          esc(bd) + '</span>' : '' };
      }
      if (name === 'displaystyle' || name === 'textstyle' || name === 'scriptstyle' ||
          name === 'limits' || name === 'nolimits') {
        return { html: '' };
      }
      if (name === 'begin' || name === 'end') {
        skip();
        var env = '';
        if (s[i] === '{') {
          i++;
          while (i < s.length && s[i] !== '}') { env += s[i]; i++; }
          if (i < s.length) i++;
        }
        if (name === 'begin') {
          var close = '\\end{' + env + '}';
          var at = s.indexOf(close, i);
          var content = at < 0 ? s.slice(i) : s.slice(i, at);
          if (at >= 0) i = at + close.length; else i = s.length;
          return { html: envHtml(env, content) };
        }
        return { html: '' };
      }
      if (name === 'quad') return { html: '<span class="zb-quad"></span>' };
      if (name === 'qquad') return { html: '<span class="zb-qquad"></span>' };
      if (BIG[name]) return { html: BIG[name], big: true };
      if (FUNC[name]) return { html: '<span class="zb-func">' + FUNC[name] + '</span>' };
      if (SYM[name]) return { html: '<span class="zb-sym">' + SYM[name] + '</span>' };
      if (name === 'color' || name === 'hspace') { readArg(); return { html: '' }; }
      return { html: '<span class="zb-unknown">\\' + esc(name) + '</span>' };
    }
    function parseAtom() {
      skip();
      if (i >= s.length) return null;
      var c = s[i];
      if (c === '{') { i++; return { html: '<span class="zb-group">' + parseSeq('}') + '</span>' }; }
      if (c === '\\') return command();
      if (c === '%') { while (i < s.length && s[i] !== '\n') i++; return { html: '' }; }
      if (c === '~') { i++; return { html: '<span class="zb-nbsp">&nbsp;</span>' }; }
      if (c === '&') { i++; return { html: '<span class="zb-alignmark"></span>' }; }
      if (c === '$') { i++; return { html: '' }; }
      i++;
      return { html: charHtml(c) };
    }
    function parseSeq(stop) {
      var out = '';
      while (i < s.length) {
        if (stop && s[i] === stop) { i++; return out; }
        if (s[i] === '}') { i++; return out; }
        var atom = parseAtom();
        if (!atom) break;
        var sup = '', sub = '';
        while (i < s.length && (s[i] === '^' || s[i] === '_')) {
          var kind = s[i]; i++;
          var arg = readArg();
          if (kind === '^') sup += arg; else sub += arg;
        }
        if (atom.big) out += bigHtml(atom.html, sub, sup);
        else if (sup || sub) {
          out += '<span class="zb-script"><span class="zb-base">' + atom.html + '</span>' +
            '<span class="zb-scripts"><span class="zb-sup">' + sup + '</span>' +
            '<span class="zb-sub">' + sub + '</span></span></span>';
        } else out += atom.html;
      }
      return out;
    }
    return parseSeq(null);
  }
  function mathHtml(tex, block) {
    return '<' + (block ? 'div' : 'span') + ' class="zb-math zb-math-' +
      (block ? 'block' : 'inline') + '">' + texToHtml(tex) + '</' +
      (block ? 'div' : 'span') + '>';
  }

  /* ---------------- 行内 Markdown ---------------- */
  function inline(src) {
    var s = String(src == null ? '' : src);
    /* 先用占位符锁住代码、转义美元与公式，避免后续规则互相吃掉 */
    s = s.replace(/\\\$/g, function () { return stash('$'); });
    s = s.replace(/`([^`\n]+)`/g, function (_m, c) { return stash('<code>' + esc(c) + '</code>'); });
    /* 表格单元格与正文里也常写 $$…$$（飞书导出的 Markdown 全是双美元）。
       独占一行的 $$ 块级公式由 render() 提前消费，这里只处理同一行内的成对双美元，
       同样交给公式引擎排版，字体才会是 Computer Modern 而不是正文默认字体。 */
    s = s.replace(/\$\$([^$\n]+?)\$\$/g, function (_m, tex) {
      return stash(mathHtml(tex, false));
    });
    s = s.replace(/(^|[^$])\$(?!\$)([^$\n]+?)\$(?!\$)/g, function (_m, pre, tex) {
      return pre + stash(mathHtml(tex, false));
    });
    s = esc(s);
    /* 图片：URL 后可用 ` =宽x高` 显式控制尺寸（如 =420x 或 =x300，均可省略一侧，
       只给一侧时另一维自适应）。动图太大盖过正文时，作者可直接缩到合适宽度。 */
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?(?:\s+=\s*(\d*)\s*x\s*(\d*)\s*)?\)/g,
      function (_m, alt, u, title, w, h) {
        var dim = '';
        if (w && +w > 0) dim += 'width:' + Math.floor(+w) + 'px;';
        if (h && +h > 0) dim += 'height:' + Math.floor(+h) + 'px;';
        if (w && h && +w > 0 && +h > 0) dim += 'object-fit:contain;';
        return stash('<img src="' + safeUrl(u) + '" alt="' + alt + '"' +
          (title ? ' title="' + title + '"' : '') +
          (dim ? ' style="' + dim + '"' : '') + ' loading="lazy">');
      });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g,
      function (_m, txt, u, title) {
        var li = linkInfo(u);
        return stash('<a href="' + li.href + '"' +
          (li.kind === 'inner' ? ' data-md-link="inner"' : '') +
          (li.kind === 'outer' ? ' data-md-link="outer" target="_blank" rel="noopener noreferrer"' : '') +
          (title ? ' title="' + title + '"' : '') + '>' + txt + '</a>');
      });
    /* Obsidian 双链：[[#标题]] / [[标题]] / [[目标|显示文字]]。
       ![[…]] 的嵌入写法按同样的规则落链接，只把感叹号去掉，不留残影。 */
    s = s.replace(/!?\[\[([^\[\]\n]{1,240})\]\]/g, function (_m, inner) {
      return stash(wikiLinkHtml(inner));
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');
    return restore(s);
  }

  /* ---------------- 语法高亮 ----------------
     轻量零依赖分词：注释 / 字符串 / 数字 / 控制关键字 / 类型与修饰字 / 字面常量 /
     函数名 / 类名 / 属性。颜色集中在 style.css 的 --syn-*（参考 Woodfish-Theme，
     即 Woodfish Dark / Bearded Theme Arc）；低画质由 CSS 统一回退为正文色，无需重渲染。 */
  var SYN_FAM_RE = {
    js: /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b0[xX][0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|([A-Za-z_$][\w$]*)|(#\w+)/g,
    py: /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b0[xX][0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|([A-Za-z_][\w]*)/g,
    css: /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|vh|vw|vmin|vmax|ms|s|deg|fr|%)?|#[0-9a-fA-F]{3,8})|([@a-zA-Z_][-\w]*)/g,
    html: /(<!--[\s\S]*?-->)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(<\/?[a-zA-Z][\w-]*|\/>|>)|([a-zA-Z_][\w-]*)/g
  };
  SYN_FAM_RE.c = SYN_FAM_RE.js;   /* C 系与 JSON 和 JS 共用同一套分词正则，词表不同 */
  var SYN_KW = {
    js: ' if else for while do return switch case break continue try catch finally throw import export from as default await yield of in is instanceof new delete async ',
    py: ' if elif else for while return switch case match import from as with try except finally raise lambda pass yield await assert in is not and or global nonlocal del ',
    c: ' if else for while do return switch case break continue goto using namespace template ',
    css: ' important and or not from to ',
    html: ' ', json: ' '
  };
  var SYN_TY = {
    js: ' var let const function class extends static get set ',
    py: ' def class ',
    c: ' int char float double long short void unsigned signed struct class enum union const static extern public private protected virtual inline explicit bool boolean string byte var dynamic new delete this abstract interface override final ',
    css: ' ', html: ' ', json: ' '
  };
  var SYN_CS = ' true false null undefined None True False NULL nullptr nil this self super NaN Infinity ';
  function highlightCode(code, lang) {
    /* 静态旧文章的 data-lang 存的是显示名（C++ / C# / Python），统一还原成语言标识，
       多语言标签组里每个代码块才会拿到与首次渲染完全相同的分词词表与上色结果 */
    var l = langIdOf(lang);
    var fam = /^(py|python|sh|bash|shell|zsh|yaml|yml|ruby|rb|toml)$/.test(l) ? 'py'
      : /^(css|scss|less)$/.test(l) ? 'css'
      : /^(html|xml|svg|vue)$/.test(l) ? 'html'
      : /^(c|cpp|c\+\+|h|hpp|java|cs|csharp|go|rust|rs|swift|kt|kotlin|php|dart|scala)$/.test(l) ? 'c'
      : 'js'; /* js / ts / json / 未标注语言通用 */
    var re = SYN_FAM_RE[fam];
    var kw = ' ' + (SYN_KW[fam] || '') + ' ', ty = ' ' + (SYN_TY[fam] || '') + ' ', cs = SYN_CS;
    var out = '', last = 0, m;
    re.lastIndex = 0;
    while ((m = re.exec(code))) {
      if (m.index > last) out += esc(code.slice(last, m.index));
      var cls = null;
      if (m[1]) cls = 'tk-cm';
      else if (m[2]) cls = (fam === 'json' && /^\s*:/.test(code.slice(re.lastIndex))) ? 'tk-pr' : 'tk-st';
      else if (m[3]) cls = (fam === 'html') ? 'tk-fn' : 'tk-nu';
      else if (m[4]) {
        var w = m[4];
        if (kw.indexOf(' ' + w + ' ') >= 0) cls = 'tk-kw';
        else if (ty.indexOf(' ' + w + ' ') >= 0) cls = 'tk-ty';
        else if (cs.indexOf(' ' + w + ' ') >= 0) cls = 'tk-cs';
        else if (/^\s*\(/.test(code.slice(re.lastIndex))) cls = 'tk-fn';
        else if (fam === 'css' && /^\s*:/.test(code.slice(re.lastIndex))) cls = 'tk-pr';
        else if (code.charAt(m.index - 1) === '.') cls = 'tk-pr';
        else if (/^[A-Z]/.test(w)) cls = 'tk-cls';
      } else if (m[5]) cls = 'tk-kw';
      if (cls) out += '<span class="' + cls + '">' + esc(m[0]) + '</span>';
      else out += esc(m[0]);
      last = re.lastIndex;
    }
    if (last < code.length) out += esc(code.slice(last));
    return out;
  }

  /* ---------------- 块内多语言源码上色 ---------------- */
  /* 示例块（无语言的围栏块）里常包含多语言源码与围栏行。按多语言代码组的两种
     写法识别结构，逐段用对应语言的词表上色，围栏行用 zb-fmeta 弱色标记：
     ① 续段式：每个带语言的围栏行开始新段（```python lnum l=1-2 … ```cpp l=5-6 … ```）；
     ② 声明式：首个围栏 meta 含 |（```cpp lnum l=1-2|python l=3-4|java lnum l=5-6），
        裸围栏分段，按声明顺序取语言。
     文本逐字保留（只包裹 span）；识别不出结构时返回 null，由调用方回退通用上色。 */
  function highlightMulti(code) {
    var lines = String(code).split('\n');
    var fenceRe = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/;
    var first = null;
    for (var i = 0; i < lines.length; i++) {
      var m0 = lines[i].match(fenceRe);
      if (m0) { first = m0[2] || ''; break; }
    }
    if (first === null) return null;
    var meta0 = first.trim();
    var langs = null, cur = '';
    if (meta0.indexOf('|') >= 0) {
      langs = meta0.split('|').map(function (s) {
        var t = s.trim().split(/\s+/)[0] || '';
        return /^[a-zA-Z0-9+#]+$/.test(t) ? langIdOf(t) : '';
      });
      if (!langs.some(Boolean)) return null;
    } else {
      var t0 = meta0.split(/\s+/)[0] || '';
      if (!/^[a-zA-Z0-9+#]+$/.test(t0)) return null;
      cur = langIdOf(t0);
    }
    var out = [], buf = [], sec = 0, started = false;
    function flush() {
      if (!buf.length) return;
      var lg = langs ? (langs[sec] || '') : cur;
      out.push(highlightCode(buf.join('\n'), lg || ''));
      buf = [];
    }
    for (var j = 0; j < lines.length; j++) {
      var fm = lines[j].match(fenceRe);
      if (fm) {
        flush();
        out.push('<span class="zb-fmeta">' + esc(lines[j]) + '</span>');
        if (langs) {
          if (!started) { started = true; sec = 0; }
          else sec++;
        } else {
          var mt = (fm[2] || '').trim();
          var t = mt.split(/\s+/)[0] || '';
          cur = (/^[a-zA-Z0-9+#]+$/.test(t) && mt.indexOf('|') < 0) ? langIdOf(t) : '';
        }
        continue;
      }
      if (langs ? started : cur) buf.push(lines[j]);
      else out.push(esc(lines[j]));
    }
    flush();
    return out.join('\n');
  }

  /* ---------------- 代码块 ---------------- */
  /* 围栏标识符 → 语言名称（不是文件类型），首字母大写：cpp → C++、py → Python。
     映射表没收录的标识符按「首字母大写」兜底显示。 */
  var LANG_NAMES = {
    c: 'C', h: 'C', cpp: 'C++', 'c++': 'C++', cc: 'C++', cxx: 'C++', hpp: 'C++',
    cs: 'C#', csharp: 'C#', java: 'Java', go: 'Go', golang: 'Go',
    rs: 'Rust', rust: 'Rust', swift: 'Swift', kt: 'Kotlin', kotlin: 'Kotlin',
    php: 'PHP', dart: 'Dart', scala: 'Scala', lua: 'Lua', rb: 'Ruby', ruby: 'Ruby',
    py: 'Python', python: 'Python', js: 'JavaScript', javascript: 'JavaScript',
    ts: 'TypeScript', typescript: 'TypeScript', json: 'JSON',
    html: 'HTML', xml: 'XML', svg: 'SVG', vue: 'Vue',
    css: 'CSS', scss: 'SCSS', less: 'Less',
    sh: 'Shell', bash: 'Bash', shell: 'Shell', zsh: 'Zsh',
    yaml: 'YAML', yml: 'YAML', toml: 'TOML', sql: 'SQL',
    md: 'Markdown', markdown: 'Markdown', r: 'R', matlab: 'MATLAB', vb: 'VB'
  };
  /* 显示名 → 语言标识：C++ → cpp、C# → cs、Python → python。
     旧文章的 data-lang 是显示名，重刷上色时靠这张表还原成同一套词表。 */
  var LANG_ID_BY_LABEL = (function () {
    var map = {};
    Object.keys(LANG_NAMES).forEach(function (k) {
      var n = LANG_NAMES[k].toLowerCase();
      if (!map[n]) map[n] = k;
    });
    return map;
  })();
  function langIdOf(lang) {
    var l = String(lang || '').trim().toLowerCase();
    return LANG_ID_BY_LABEL[l] || l;
  }
  function langLabel(id) {
    var k = String(id || '').trim().toLowerCase();
    if (!k) return '';
    return LANG_NAMES[k] || (k.charAt(0).toUpperCase() + k.slice(1));
  }
  /* ---------------- 制表符图案（空格与制表符排出的框图） ----------------
     框图靠等宽网格对齐，但普通代码字体在不同设备上会回退到不同中文/符号字体：
     中文与制表符的步进一旦不是拉丁字的整数倍，框线就断成虚线、竖线对不上角。
     这里对有制表符的 text 围栏按「格」输出：
       · 拉丁与空格走随站等宽（0.6em / 格）；
       · 中文、全角字符包 .zb-cw（1.2em 字号，一个宽字正好 2 格）；
       · ─ │ ┌ ┐… 包 .zb-b，用整格背景线画出来，上下左右与邻格严丝合缝；
       · 箭头、三角等符号包 .zb-u1，1 格宽，走随站符号子集 ZB Art。 */
  var ART_LANGS = { text: 1, txt: 1, plain: 1, plaintext: 1, ascii: 1, art: 1, diagram: 1 };
  var ART_BOX = {
    '─': 'h', '│': 'v', '┌': 'rd', '┐': 'ld', '└': 'ru', '┘': 'lu',
    '├': 'vr', '┤': 'vl', '┬': 'hd', '┴': 'hu', '┼': 'hv'
  };
  function artWide(cp) {
    return (cp >= 0x1100 && cp <= 0x115F) || (cp >= 0x2E80 && cp <= 0x303E) ||
      (cp >= 0x3041 && cp <= 0x33FF) || (cp >= 0x3400 && cp <= 0x4DBF) ||
      (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0xA000 && cp <= 0xA4CF) ||
      (cp >= 0xAC00 && cp <= 0xD7A3) || (cp >= 0xF900 && cp <= 0xFAFF) ||
      (cp >= 0xFE30 && cp <= 0xFE4F) || (cp >= 0xFF00 && cp <= 0xFF60) ||
      (cp >= 0xFFE0 && cp <= 0xFFE6) || (cp >= 0x1F300 && cp <= 0x1FAFF) ||
      (cp >= 0x20000 && cp <= 0x3FFFD);
  }
  function artHasBox(code) { return /[\u2500-\u257f]/.test(String(code || '')); }
  function isArtBlock(lang, code) {
    var l = String(lang || '').toLowerCase();
    if (l && !ART_LANGS[l]) return false;
    return artHasBox(code);
  }
  /* 制表符按 4 格的制表位展开成空格（宽字算 2 格），顺便清掉行尾多余空格 */
  function expandArtTabs(text) {
    return String(text).split('\n').map(function (ln) {
      var out = '', col = 0, i = 0;
      while (i < ln.length) {
        var cp = ln.codePointAt(i), step = cp > 0xFFFF ? 2 : 1, ch = ln.substr(i, step);
        if (ch === '\t') {
          var next = (Math.floor(col / 4) + 1) * 4;
          out += new Array(next - col + 1).join(' ');
          col = next;
        } else {
          out += ch;
          col += artWide(cp) ? 2 : 1;
        }
        i += step;
      }
      return out.replace(/[ \u3000]+$/, '');
    }).join('\n');
  }
  function artHtml(code) {
    var src = expandArtTabs(String(code).replace(/\r\n?/g, '\n').replace(/\n$/, ''));
    var out = '', i = 0;
    while (i < src.length) {
      var cp = src.codePointAt(i), step = cp > 0xFFFF ? 2 : 1, ch = src.substr(i, step);
      if (ch === '\n') { out += '\n'; i++; continue; }
      if (ART_BOX[ch]) { out += '<span class="zb-b zb-' + ART_BOX[ch] + '"></span>'; i++; continue; }
      if (artWide(cp)) {
        var run = '';
        while (i < src.length) {
          var c2 = src.codePointAt(i), s2 = c2 > 0xFFFF ? 2 : 1;
          var ch2 = src.substr(i, s2);
          if (ch2 === '\n' || !artWide(c2)) break;
          run += ch2; i += s2;
        }
        out += '<span class="zb-cw">' + esc(run) + '</span>';
        continue;
      }
      if (cp <= 0x7F) { out += esc(ch); i++; continue; }
      out += '<span class="zb-u1">' + esc(ch) + '</span>';
      i += step;
    }
    return out;
  }
  function codeHtml(lang, code, hl, noTag, ln, fold) {
    var text = String(code).replace(/\n$/, '');
    var lines = text.split('\n');
    var tag = (lang && !noTag) ? '<span class="zb-lang">' + esc(langLabel(lang)) + '</span>' : '';
    var art = isArtBlock(lang, text);
    var body;
    /* l=a-b 指定行高亮：此时逐行分词包裹，跨行字符串与块注释的
       上色会有损失（内容仍逐字保留），用来换取任意行精确高亮。 */
    if (art) {
      body = artHtml(text);
    } else if (hl && hl[0] >= 1 && hl[0] <= hl[1]) {
      body = lines.map(function (ln2, n) {
        var cls = (n + 1 >= hl[0] && n + 1 <= hl[1]) ? ' zb-cline-hl' : '';
        return '<span class="zb-cline' + cls + '">' + (highlightCode(ln2, lang) || '&nbsp;') + '</span>';
      }).join('');
    } else {
      body = highlightCode(text, lang);
    }
    /* lnum 关键字：显式声明才显示行号列；只写 l=a-b 时仅高亮不显示行号 */
    var gutter = ln ? '<span class="line-numbers" aria-hidden="true">' +
      lines.map(function (_, n) { return n + 1; }).join('\n') + '</span>' : '';
    var langAttrs = lang ? ' data-lang="' + esc(langLabel(lang)) +
      '" data-code-lang="' + esc(String(lang).toLowerCase()) + '"' : '';
    var pre = '<pre class="zb-code' + (art ? ' zb-art' : '') + '"' + langAttrs + '>' +
      tag + gutter +
      '<code>' + body + '</code>' +
      '<button class="copy-btn" type="button">复制</button></pre>';
    /* 折叠：仅当给出 {fold}/{1} 且内容超过 5 行时才套外壳，默认折起；
       未给标记或 {0} 的块保持原样，与现有代码段完全一致 */
    if (!(fold && lines.length > 5)) return pre;
    var label = '展开全部（' + lines.length + ' 行）';
    return '<div class="zb-codewrap is-collapsed" data-more="' + esc(label) + '" data-less="收起">' +
      pre + '<button class="zb-code-toggle" type="button" aria-expanded="false">' +
      esc(label) + '</button></div>';
  }

  /* 多语言代码标签组：块组上方一排语言标签（C / C++ / Python…），点击切换对应代码。
     第一块默认可见，其余 hidden；切换由 bindCodeTabs 的文档级委托完成，
     构建沙箱里没有 DOM，会自动跳过绑定。 */
  function codeTabsHtml(blocks, fold) {
    var bar = blocks.map(function (b, i) {
      return '<button class="zb-tab' + (i ? '' : ' on') + '" type="button" data-zbtab="' + i + '">' +
        esc(langLabel(b.lang)) + '</button>';
    }).join('');
    var pres = blocks.map(function (b, i) {
      return codeHtml(b.lang, b.code, b.hl, true, b.ln).replace('<pre class="zb-code',
        '<pre data-zbpre="' + i + '"' + (i ? ' hidden' : '') + ' class="zb-code');
    }).join('');
    /* 多语言组只在第一行围栏写 {fold}/{1}：折叠状态作用于整组，
       切换标签页每段都只看前 5 行，展开/收起按钮只在组底部出现一次 */
    var maxLines = 0, anyLong = false;
    blocks.forEach(function (b) {
      var n = String(b.code).replace(/\n$/, '').split('\n').length;
      if (n > maxLines) maxLines = n;
      if (n > 5) anyLong = true;
    });
    var canFold = !!fold && anyLong;
    var label = '展开全部（' + maxLines + ' 行）';
    return '<div class="zb-code-tabs' + (canFold ? ' is-collapsed' : '') + '"' +
      (canFold ? ' data-more="' + esc(label) + '" data-less="收起"' : '') + '>' +
      '<div class="zb-tab-bar">' + bar + '</div>' + pres +
      (canFold ? '<button class="zb-code-toggle" type="button" aria-expanded="false">' +
        esc(label) + '</button>' : '') + '</div>';
  }
  function bindCodeTabs() {
    if (typeof document === 'undefined' || !document.addEventListener ||
        document.__zbTabsBound) return;
    document.__zbTabsBound = true;
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      /* 长代码折叠：点一次展开全部 / 再点收起 */
      var tg = t.closest('.zb-code-toggle');
      if (tg) {
        var wrap = tg.closest('.zb-codewrap, .zb-code-tabs');
        if (!wrap) return;
        var collapsed = wrap.classList.toggle('is-collapsed');
        tg.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        tg.textContent = collapsed ? (wrap.getAttribute('data-more') || '展开全部')
          : (wrap.getAttribute('data-less') || '收起');
        return;
      }
      var tab = t.closest('.zb-tab');
      if (!tab) return;
      var bar = tab.parentNode, box = bar && bar.parentNode;
      if (!box) return;
      var k = tab.getAttribute('data-zbtab');
      Array.prototype.forEach.call(box.children, function (el) {
        if (!el || el.tagName !== 'PRE') return;
        if (el.getAttribute('data-zbpre') === k) el.removeAttribute('hidden');
        else el.setAttribute('hidden', '');
      });
      Array.prototype.forEach.call(bar.children, function (el) {
        if (el.classList) el.classList.toggle('on', el === tab);
      });
    });
  }

  /* ---------------- 块级 Markdown ---------------- */
  function cellsOf(line) {
    var t = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    /* 公式里的 |（\left|、|x| 之类）不是表格分隔符：先把公式 / 行内代码
       整段里的竖线换成私有占位符，切完单元格再还原，避免把 $$|x|$$ 拆成两格 */
    t = t.replace(/\$\$[^$\n]+\$\$|\$[^$\n]+\$|`[^`\n]*`/g, function (m) {
      return m.replace(/\|/g, '\u0002');
    });
    return t.split('|').map(function (c) { return c.trim().replace(/\u0002/g, '|'); });
  }
  function tableAlign(cells) {
    return cells.map(function (c) {
      if (/^:-+:$/.test(c)) return 'center';
      if (/^-+:$/.test(c)) return 'right';
      return 'left';
    });
  }
  /* 嵌套列表：缩进两空格算一层（Tab 按 4 空格），同层类型以首项为准，
     同层换标记类型（如 - 后接 1.）按 GFM 拆成两个列表；
     cur 是共享游标 {i}，每次调用消费一段，主循环调到消费完为止 */
  function listTree(items, cur, level) {
    var ordered = /\d/.test(items[cur.i].marker);
    var tag = ordered ? 'ol' : 'ul';
    var html = '';
    while (cur.i < items.length) {
      var it = items[cur.i];
      if (it.indent < level) break;
      if (it.indent === level && (/\d/.test(it.marker)) !== ordered) break;
      var task = it.text.match(/^\[([ xX])\]\s*(.*)$/);
      var inner = (task ? '<span class="zb-task' + (task[1] === ' ' ? '' : ' done') +
        '">' + (task[1] === ' ' ? '☐' : '☑') + '</span>' : '') +
        inline(task ? task[2] : it.text);
      cur.i++;
      if (cur.i < items.length && items[cur.i].indent > level) {
        inner += listTree(items, cur, items[cur.i].indent);
      }
      html += '<li>' + inner + '</li>';
    }
    return '<' + tag + '>' + html + '</' + tag + '>';
  }
  /* 开栏参数：语言名 + lnum（显示行号列）+ l=a-b（高亮第 a 到 b 行）。
     lnum 与 l=a-b 彼此独立，只写 l=a-b 也能高亮，只是不显示行号列；
     line-numbers / lines=a-b 是旧写法，保留兼容。 */
  /* 代码块折叠：语言标识符后接 {fold} / {1} 默认折叠，接 {0} 或不写默认展开。
     只认这三个取值；花括号在解析语言名与行号参数前摘掉。 */
  function fenceFold(m) {
    var f = String(m || '').match(/\{\s*(fold|0|1)\s*\}/i);
    return !!f && f[1].toLowerCase() !== '0';
  }
  function parseFenceMeta(meta) {
    var raw = String(meta || '').trim();
    var fold = fenceFold(raw);
    var m = raw.replace(/\{\s*(?:fold|0|1)\s*\}/ig, ' ').replace(/\s+/g, ' ').trim();
    var hm = m.match(/\bl=(\d+)-(\d+)\b/) || m.match(/\blines=(\d+)-(\d+)\b/);
    return {
      lang: m.split(/\s+/)[0] || '',
      hl: hm ? [Number(hm[1]), Number(hm[2])] : null,
      ln: /\blnum\b|\bline-numbers\b/.test(m),
      fold: fold
    };
  }
  function fenceInfo(line) {
    var m = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*([^\n]*)$/);
    if (!m) return null;
    var meta = (m[2] || '').trim();
    var info = parseFenceMeta(meta);
    /* 声明式多语言组：cpp lnum l=1-2|python l=3-4|java lnum l=5-6，
       竖线两边各自是一段完整的开栏参数，逐段独立控制行号与高亮 */
    var pipes = meta.indexOf('|') >= 0
      ? meta.split('|').map(parseFenceMeta) : null;
    return { ch: m[1][0], n: m[1].length, meta: meta,
      lang: info.lang, hl: info.hl, ln: info.ln, fold: info.fold,
      pipes: pipes && pipes.length > 1 ? pipes : null };
  }
  function fenceClose(line, ch, n) {
    var m = line.trim().match(/^(`{3,}|~{3,})/);
    return !!(m && m[1][0] === ch && m[1].length >= n);
  }

  /* ---------------- 洛谷扩展：表格（含 ^ 向上合并 / < 向左合并） ----------------
     合并标记必须是单元格内的唯一纯文本；^ 并入上方最近的宿主格（rowspan+1），
     < 并入左侧最近的宿主格（colspan+1），两种标记可在同一张表内混用。 */
  function renderTable(headLine, alignLine, lines, startIdx, tuack) {
    var head = cellsOf(headLine);
    var align = tableAlign(cellsOf(alignLine));
    var rows = [];
    var k = startIdx;
    /* 标题行不算表格数据行：紧跟表格的 ## 标题不能被吞成单元格 */
    while (k < lines.length && lines[k].trim().indexOf('|') >= 0 && lines[k].trim() &&
           !/^ {0,3}#{1,6}\|?\s/.test(lines[k])) {
      rows.push(cellsOf(lines[k])); k++;
    }
    var grid = rows.map(function (r) {
      return head.map(function (_c, ci) { return r[ci] == null ? '' : String(r[ci]).trim(); });
    });
    /* span[r][c]：null 正常格；{rowspan,colspan} 宿主格；'skip' 被并入的格 */
    var span = grid.map(function (r) { return r.map(function () { return null; }); });
    for (var ri = 0; ri < grid.length; ri++) {          /* 先按列吃掉 ^ */
      for (var ci = 0; ci < grid[ri].length; ci++) {
        if (grid[ri][ci] !== '^') continue;
        var r2 = ri - 1;
        while (r2 >= 0 && (span[r2][ci] === 'skip' || grid[r2][ci] === '^')) r2--;
        if (r2 < 0 || !span[r2] || span[r2][ci] === 'skip' || grid[r2][ci] === '^') {
          grid[ri][ci] = '↑'; /* 无宿主可并：显示成箭头提示，不吞内容 */
          continue;
        }
        var host = span[r2][ci] || (span[r2][ci] = { rowspan: 1, colspan: 1 });
        host.rowspan++;
        span[ri][ci] = 'skip';
      }
    }
    for (var ri2 = 0; ri2 < grid.length; ri2++) {       /* 再按行吃掉 < */
      var leftHost = null;
      for (var ci2 = 0; ci2 < grid[ri2].length; ci2++) {
        if (span[ri2][ci2] === 'skip') continue;
        if (grid[ri2][ci2] === '<') {
          if (leftHost) { leftHost.colspan++; span[ri2][ci2] = 'skip'; }
          else grid[ri2][ci2] = '←';
          continue;
        }
        /* 宿主对象必须写回 span 网格，后面的 < 才能把 colspan 累加到正确格子 */
        var h = span[ri2][ci2];
        if (!h) { h = { rowspan: 1, colspan: 1 }; span[ri2][ci2] = h; }
        leftHost = h;
      }
    }
    var th = '<thead><tr>' + head.map(function (c, ci3) {
      return '<th style="text-align:' + (align[ci3] || 'left') + '">' + inline(c) + '</th>';
    }).join('') + '</tr></thead><tbody>';
    var tb = grid.map(function (r, ri3) {
      return '<tr>' + r.map(function (c, ci4) {
        if (span[ri3][ci4] === 'skip') return '';
        var h = span[ri3][ci4];
        var attrs = h ? (h.rowspan > 1 ? ' rowspan="' + h.rowspan + '"' : '') +
          (h.colspan > 1 ? ' colspan="' + h.colspan + '"' : '') : '';
        return '<td' + attrs + ' style="text-align:' + (align[ci4] || 'left') + '">' +
          inline(c) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    return { html: '<table' + (tuack ? ' class="zb-tuack"' : '') + '>' + th + tb +
      '</tbody></table>', next: k };
  }

  /* ---------------- 洛谷扩展：容器指令（折叠框 / 对齐 / 引言 / 渐变竖线） ----------------
     语法 :::名字[标题]{open}，闭合行是同等数量的冒号；嵌套时外层多用一个冒号。
     :::epig[署名] / :::|epig[署名] 是引言与署名：默认无底色，{1} 才带底色。 */
  function directiveInfo(line) {
    var m = line.match(/^ {0,3}(:{3,})(\|epig|\||[a-z][a-z-]*)(?:\[([^\]]*)\])?(?:\{([^}]*)\})?[ \t]*$/);
    return m ? { colons: m[1].length, name: m[2], arg: m[3] || '', hasArg: m[3] !== undefined,
      opt: m[4] || '' } : null;
  }
  /* 四色折叠框：succ / warn / err 是洛谷短名，success / warning / error 为兼容旧文保留 */
  var FOLD_TITLES = { info: '信息', success: '成功', succ: '成功',
                      warning: '注意', warn: '注意', error: '错误', err: '错误' };
  var FOLD_CLASS = { succ: 'success', warn: 'warning', err: 'error' };
  function containerHtml(dir, inner) {
    if (dir.name === 'vl' || dir.name === '|') {
      /* :::| 渐变竖线区块：大括号写 1 时，文字段带一层与竖线同族的浅色底
         （视觉与 :::epig 引言块的底色一致）；写 0 或省略大括号 = 现状无背景 */
      var vbg = /^\s*1\s*$/.test(dir.opt) ? ' zb-vl-bg' : '';
      return '<div class="zb-vl' + vbg + '">' + inner + '</div>';
    }
    if (dir.name === '|epig' || dir.name === 'epigraph' || dir.name === 'epig') {
      /* :::epig[署名] 与 :::|epig[署名] 同一套视觉：默认不带底色
         （与 :::| 渐变竖线一致）；大括号写 {1} 才保留原版引言底色，
         写 {0} 或省略等价 */
      return '<blockquote class="zb-epigraph' +
        (/^\s*1\s*$/.test(dir.opt) ? '' : ' no-bg') + '">' + inner +
        (dir.arg ? '<footer class="zb-epigraph-sign">' + inline(dir.arg) + '</footer>' : '') +
        '</blockquote>';
    }
    if (dir.name === 'align') {
      var how = (dir.opt === 'r' || /right/i.test(dir.opt)) ? 'right' : 'center';
      return '<div class="zb-align zb-align-' + how + '">' + inner + '</div>';
    }
    if (FOLD_TITLES[dir.name]) {
      var fname = FOLD_CLASS[dir.name] || dir.name;
      /* 大括号写 1 与写 open 等效（默认展开）；写 0 与不写等效（默认收起） */
      var open = (/^\s*1\s*$/.test(dir.opt) || /open/i.test(dir.opt)) ? ' open' : '';
      return '<details class="zb-fold zb-fold-' + fname + '"' + open +
        '><summary class="zb-fold-head">' +
        (dir.arg ? inline(dir.arg) : FOLD_TITLES[dir.name]) +
        '</summary><div class="zb-fold-body">' + inner + '</div></details>';
    }
    return '<div class="zb-box">' + inner + '</div>';
  }

  /* :::cont::: 目录：按整篇文章的标题（含 :::| / ##| 渐变竖线标题）生成带链接的目录。
     扫描时跳过围栏代码块；slug 生成规则与标题渲染完全一致，锚点一一对应。
     层级筛选写在中括号（:::cont[2,3]::: 只收二、四级，可填任意多个 1~6 的数字，
     [] 空 = 全部层级）；大括号写排布模式：{0} / 省略 = 流式一行排布，
     {1} = 每个标题独占一行。旧写法 :::cont{2,3}:::（大括号里是层级）保持兼容，
     要全层级 + 独占一行时写 :::cont[]{1}:::。 */
  function contLevels(opt) {
    if (!opt) return null;
    var lv = [];
    String(opt).split(/[,,，\s]+/).forEach(function (s) {
      var n = parseInt(s, 10);
      if (n >= 1 && n <= 6 && lv.indexOf(n) < 0) lv.push(n);
    });
    return lv.length ? lv : null;
  }
  /* :::cont 参数解析：中括号筛层级（新写法）、大括号筛层级（旧写法兼容），
     中括号在场时大括号改为排布模式（{1} = 每个标题独占一行）。
     attr 存进 data-toc-levels，refreshToc 按同一规则重新解析。 */
  function contSpec(hasArg, arg, opt) {
    var lvls = contLevels(hasArg ? arg : opt);
    return { lvls: lvls, lines: hasArg && String(opt).trim() === '1',
      attr: String((hasArg ? arg : opt) || '') };
  }
  function scanToc(lines, lvls) {
    var items = [], fence = null;
    for (var i = 0; i < lines.length; i++) {
      /* 引用块里的标题也会渲染出锚点（render 递归前会剥掉 > 前缀），
         扫描时同步剥掉，静态阅读版烘焙的目录才不会漏掉这类标题。 */
      var ln = String(lines[i]).replace(/^ {0,3}(?:>\s?)+/, '');
      var fm = ln.match(/^ {0,3}(`{3,}|~{3,})/);
      if (fm) {
        if (fence && fm[1][0] === fence.ch && fm[1].length >= fence.n) fence = null;
        else if (!fence) fence = { ch: fm[1][0], n: fm[1].length };
        continue;
      }
      if (fence) continue;
      var hd = ln.match(/^ {0,3}(#{1,6})(\|?)\s+(.+?)\s*#*\s*$/);
      if (hd && hd[2] && hd[3].indexOf('|') >= 0) hd = null;
      if (hd) {
        var lev = hd[1].length;
        if (lev >= 1 && lev <= 6 && (!lvls || lvls.indexOf(lev) >= 0)) {
          var slug = headSlug(hd[3]);
          items.push({ lev: lev, text: hd[3], slug: slug });
        }
      }
    }
    return items;
  }
  /* :::cont::: 输出与前台自动「本页目录」同一张玻璃卡片：标题、星标、
     流式换行排列、蓝色条目全部复用 .toc 样式；条目是锚点链接，静态阅读版
     也能直接跳转，SPA 里由点击委托拦截成平滑滚动，避免改动 hash 路由。
     data-toc-levels 记下层级条件；没有符合的标题时也留一张隐藏的空卡片，
     渲染后 refreshToc 会按真实 DOM 标题实时重建并决定显隐。 */
  function tocHtml(items, spec) {
    spec = spec || {};
    var html = items.length ? items.map(function (it) {
      return '<a class="toc-item" href="#' + esc(it.slug) + '">' + esc(it.text) + '</a>';
    }).join('') : tocEmptyHtml();
    return '<nav class="toc' + (spec.lines ? ' toc-lines' : '') +
      '" data-toc-levels="' + esc(spec.attr || '') + '"' +
      (spec.lines ? ' data-toc-lines="1"' : '') +
      (items.length ? '' : ' hidden') + ' aria-label="本页目录">' +
      '<div class="toc-title">本 页 目 录</div>' +
      '<div class="toc-list">' + html + '</div></nav>';
  }
  function tocEmptyHtml() { return '<span class="toc-empty">还没有符合条件的标题</span>'; }
  function tocItemHtml(it) {
    return '<a class="toc-item" href="#' + esc(it.slug) + '">' + esc(it.text) + '</a>';
  }
  /* 目录实时刷新：正文渲染进 DOM 之后调用，按「真正渲染出来的标题」重建条目。
     这样新增 / 删除标题、写在容器或折叠框里的标题、层级条件变化都会立刻反映，
     且旧文章里烘焙好的 :::cont::: 卡片同样会被刷新。自动目录（button 条目）不碰。 */
  function refreshToc(root) {
    if (!root || !root.querySelectorAll) return 0;
    var navs = root.querySelectorAll('nav.toc');
    if (!navs || !navs.length) return 0;
    var heads = [];
    var hs = root.querySelectorAll('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]');
    for (var i = 0; i < hs.length; i++) {
      var h = hs[i], id = h.getAttribute ? h.getAttribute('id') : null;
      if (!id || id.indexOf('h-') !== 0) continue;
      heads.push({ lev: parseInt(String(h.tagName || 'h2').slice(1), 10) || 2,
        slug: id, text: String(h.textContent || '').trim() });
    }
    var done = 0;
    for (var j = 0; j < navs.length; j++) {
      var nav = navs[j];
      var list = nav.querySelector ? nav.querySelector('.toc-list') : null;
      if (!list) continue;
      var html = String(list.innerHTML || '');
      /* 只重建 :::cont::: 生成的锚点目录（含空卡片），跳过自动目录的按钮条目 */
      if (html.indexOf('href="#h-') < 0 && html.indexOf('toc-empty') < 0) continue;
      var lvls = contLevels(nav.getAttribute ? nav.getAttribute('data-toc-levels') : null);
      var lines = nav.getAttribute && nav.getAttribute('data-toc-lines') === '1';
      if (nav.classList) nav.classList.toggle('toc-lines', lines);
      var picked = heads.filter(function (it) { return !lvls || lvls.indexOf(it.lev) >= 0; });
      list.innerHTML = picked.length ? picked.map(tocItemHtml).join('') : tocEmptyHtml();
      if (picked.length) { if (nav.removeAttribute) nav.removeAttribute('hidden'); }
      else if (nav.setAttribute) nav.setAttribute('hidden', '');
      done++;
    }
    return done;
  }

  /* ---------------- Obsidian Callout ----------------
     首行写成 > [!type] 的引用块渲染成卡片：配色、图标、可选折叠。
     与站内语法并存：:::info 系列仍走冒号容器，裸 > 仍是普通引用；
     只有「引用块首行 = [!类型]」才进这里，因此互不抢占。
     类型名大小写不敏感，未声明的名字按 Obsidian 的行为退回 note。 */
  var CO_TYPES = {
    note: { tone: 'blue', name: '笔记', ico:
      '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>' },
    abstract: { tone: 'cyan', name: '摘要', ico:
      '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 12h6M9 16h4"/>' },
    info: { tone: 'blue', name: '信息', ico:
      '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>' },
    todo: { tone: 'blue', name: '待办', ico:
      '<circle cx="12" cy="12" r="9"/><path d="M8.4 12.4 10.9 15l4.7-5.4"/>' },
    tip: { tone: 'teal', name: '提示', ico:
      '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5Z"/>' },
    success: { tone: 'green', name: '成功', ico:
      '<path d="M20 6 9 17l-5-5"/>' },
    question: { tone: 'orange', name: '问题', ico:
      '<circle cx="12" cy="12" r="9"/><path d="M9.2 9.2a3 3 0 0 1 5.8 1c0 2-2.9 2-2.9 3.6M12 17.5h.01"/>' },
    warning: { tone: 'amber', name: '警告', ico:
      '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>' },
    failure: { tone: 'red', name: '失败', ico:
      '<path d="M18 6 6 18M6 6l12 12"/>' },
    danger: { tone: 'red', name: '危险', ico:
      '<path d="M13 2 3 14h8l-1 8 10-12h-8l1-8Z"/>' },
    bug: { tone: 'red', name: '缺陷', ico:
      '<rect x="7.5" y="5.5" width="9" height="15" rx="4.5"/><path d="M7.5 12H4M20 12h-3.5M7.8 17.5 5 19.5M16.2 17.5 19 19.5M7.8 7.5 5 5.5M16.2 7.5 19 5.5"/><path d="M9.5 5.5V4.8a2.5 2.5 0 0 1 5 0v.7"/>' },
    example: { tone: 'purple', name: '示例', ico:
      '<path d="M8.5 6h12M8.5 12h12M8.5 18h12M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>' },
    quote: { tone: 'gray', name: '引用', ico:
      '<path d="M10 8H6.5A2.5 2.5 0 0 0 4 10.5v2A2.5 2.5 0 0 0 6.5 15H8v1.5A2.5 2.5 0 0 1 5.5 19"/><path d="M20 8h-3.5A2.5 2.5 0 0 0 14 10.5v2A2.5 2.5 0 0 0 16.5 15H18v1.5A2.5 2.5 0 0 1 15.5 19"/>' }
  };
  var CO_ALIAS = { summary: 'abstract', tldr: 'abstract', hint: 'tip', important: 'tip',
    check: 'success', done: 'success', help: 'question', faq: 'question',
    caution: 'warning', attention: 'warning', fail: 'failure', missing: 'failure',
    error: 'danger', cite: 'quote' };
  function coCanon(s) {
    var k = String(s || '').toLowerCase();
    if (CO_TYPES.hasOwnProperty(k)) return k;
    return CO_ALIAS[k] || 'note';
  }
  function calloutHtml(type, title, fold, inner) {
    var m = CO_TYPES[type] || CO_TYPES.note;
    var head = '<span class="zb-co-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"' +
      ' stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
      m.ico + '</svg></span><span class="zb-co-title">' + inline(title || m.name) + '</span>';
    var cls = 'zb-co zb-co-' + m.tone + ' zb-co-t-' + type;
    if (fold) {
      return '<details class="' + cls + '" data-callout="' + type + '"' +
        (fold === '+' ? ' open' : '') + '><summary class="zb-co-head">' + head +
        '</summary><div class="zb-co-body">' + inner + '</div></details>';
    }
    return '<div class="' + cls + '" data-callout="' + type + '"><div class="zb-co-head">' +
      head + '</div>' + (inner ? '<div class="zb-co-body">' + inner + '</div>' : '') + '</div>';
  }

  /* opts.truck：:::truck 块内的所有表格套用 truck 三线表样式（可递归进容器与引用） */
  function render(src, opts) {
    reset();
    var text = String(src == null ? '' : src).replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
    var lines = text.split('\n');
    /* 双链的标题表按整篇原文先扫一遍：链接写在标题之前也认得。
       嵌套渲染（引用 / 容器 / 折叠 / 多语言表格）沿用外层这篇的表，不要各建各的。 */
    var wikiOwned = false;
    if (!wikiMap) { wikiMap = wikiScan(lines); wikiOwned = true; }
    var out = [], para = [], i = 0;
    function flush() {
      if (!para.length) return;
      out.push('<p>' + para.map(inline).join('<br>') + '</p>');
      para = [];
    }
    while (i < lines.length) {
      var ln = lines[i];
      var trim = ln.trim();

      if (isStash(trim)) { flush(); out.push(restore(trim)); i++; continue; }

      /* 洛谷 Tuack 表格：::cute-table{tuack}（或 :::cute-table{tuack}）修饰紧随其后的那张表格。
         必须在容器解析之前判断，否则三个冒号的写法会被当成 :::cute-table 容器。 */
      if (/^ {0,3}:{2,3}cute-table\{tuack\}[ \t]*$/.test(trim)) {
        flush();
        var tj = i + 1;
        while (tj < lines.length && !lines[tj].trim()) tj++;
        if (tj + 1 < lines.length && lines[tj].trim().indexOf('|') >= 0 &&
            /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+/.test(lines[tj + 1])) {
          var tr = renderTable(lines[tj], lines[tj + 1], lines, tj + 2, true);
          out.push(tr.html); i = tr.next;
        } else { i++; }
        continue;
      }

      /* :::cont::: 单行目录标记：按整篇文章标题生成目录。
         层级筛选写中括号 :::cont[2,3]:::（旧写法 :::cont{2,3}::: 兼容）；
         新写法大括号 {1} = 每个标题独占一行，{0} / 省略 = 流式一行排布 */
      var contOne = ln.match(/^ {0,3}:::cont(?:\[([^\]]*)\])?(?:\{([^}]*)\})?:::[ \t]*$/);
      if (contOne) {
        flush();
        var cOne = contSpec(contOne[1] !== undefined, contOne[1], contOne[2] || '');
        out.push(tocHtml(scanToc(lines, cOne.lvls), cOne));
        i++;
        continue;
      }

      /* :::truck … ::: 包裹块：只有块内的表格做成 truck 三线表，块外保持普通表格。
         冒号数量配对决定闭合行，块内可放多张表格、段落与其它容器。 */
      var truckOpen = ln.match(/^ {0,3}(:{3,})truck[ \t]*$/);
      if (truckOpen) {
        flush();
        var truckClose = new RegExp('^ {0,3}\\:{' + truckOpen[1].length + '}[ \\t]*$');
        var tbuf = [];
        i++;
        while (i < lines.length && !truckClose.test(lines[i])) { tbuf.push(lines[i]); i++; }
        if (i < lines.length) i++;
        var tkStore = store, tkSeq = seq;
        var tInner = render(tbuf.join('\n'), { truck: true });
        store = tkStore; seq = tkSeq;
        out.push(tInner);
        continue;
      }

      /* 洛谷扩展容器：:::info[标题]{open} / :::align{c|center} / :::epig[——署名] /
         :::| … :::（渐变竖线）。嵌套 render 前保存占位符表、返回后还原。
         洛谷嵌套规则：最深一层三个冒号，每往外一层多一个；闭合用同等数量的冒号。 */
      var dir = directiveInfo(ln);
      if (dir && dir.name === 'cont') {
        /* 目录容器：不包裹内容，直接按全文标题生成目录（也可写成单行 :::cont:::）。
           层级筛选：中括号 [2,3]（新写法）或大括号 {2,3}（旧写法兼容）；
           新写法大括号 {1} = 每个标题独占一行，{0} / 省略 = 流式一行排布 */
        flush();
        var cSpec = contSpec(dir.hasArg, dir.arg, dir.opt);
        out.push(tocHtml(scanToc(lines, cSpec.lvls), cSpec));
        if (dir.colons >= 3) {
          var closeCont = new RegExp('^ {0,3}\\:{' + dir.colons + '}[ \\t]*$');
          i++;
          while (i < lines.length && !closeCont.test(lines[i])) i++;
          if (i < lines.length) i++;
        }
        continue;
      }
      if (dir) {
        flush();
        var closeRe = new RegExp('^ {0,3}\\:{' + dir.colons + '}[ \\t]*$');
        var dbuf = [];
        i++;
        while (i < lines.length && !closeRe.test(lines[i])) { dbuf.push(lines[i]); i++; }
        var closed = i < lines.length;
        if (closed) i++;
        /* :::|（或 :::vl）忘了闭合时，只包住到第一个标题为止，后面的普通 ## 标题不再整片染色 */
        if (!closed && (dir.name === 'vl' || dir.name === '|')) {
          var vcut = -1;
          for (var vi = 0; vi < dbuf.length; vi++) {
            if (/^ {0,3}#{1,6}\s/.test(dbuf[vi])) { vcut = vi; break; }
          }
          if (vcut > 0) { i = i - (dbuf.length - vcut); dbuf = dbuf.slice(0, vcut); }
        }
        var keepStore = store, keepSeq = seq;
        var dInner = render(dbuf.join('\n'), opts);
        store = keepStore; seq = keepSeq;
        out.push(containerHtml(dir, dInner));
        continue;
      }

      /* 洛谷 Tuack 表格：::cute-table{tuack}（或 :::cute-table{tuack}）修饰紧随其后的那张表格 */
      if (/^ {0,3}:{2,3}cute-table\{tuack\}[ \t]*$/.test(trim)) {
        flush();
        var tj = i + 1;
        while (tj < lines.length && !lines[tj].trim()) tj++;
        if (tj + 1 < lines.length && lines[tj].trim().indexOf('|') >= 0 &&
            /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+/.test(lines[tj + 1])) {
          var tr = renderTable(lines[tj], lines[tj + 1], lines, tj + 2, true);
          out.push(tr.html); i = tr.next;
        } else { i++; }
        continue;
      }

      /* 围栏代码块（支持两种多语言写法，且都支持逐段 lnum / l=a-b）：
         ① 上一段的结束围栏后带语言标识（```cpp l=5-6）即为下一段开始，
            裸 ``` 收组，各语言段合成一组语言标签页；
         ② 开栏写成 ` cpp lnum l=1-2|python l=3-4`，块内用围栏行分隔各语言的代码段。 */
      var f = fenceInfo(ln);
      if (f) {
        flush();
        var pipes = f.pipes;
        var group = [];
        if (pipes) {
          /* 声明式写法：竖线两边各是一段完整开栏参数，围栏行当段分隔符，
             收满 N 段后由末尾围栏收块；每段的行号列与高亮范围各自独立 */
          var secs = [], cur = [];
          i++;
          while (i < lines.length) {
            if (fenceClose(lines[i], f.ch, f.n)) {
              secs.push(cur.join('\n')); cur = [];
              i++;
              if (secs.length >= pipes.length) break;
              continue;
            }
            cur.push(lines[i]); i++;
          }
          if (cur.length || secs.length < pipes.length) secs.push(cur.join('\n'));
          pipes.forEach(function (mg, k) {
            group.push({ lang: mg.lang, code: secs[k] || '', hl: mg.hl, ln: mg.ln });
          });
        } else if (f.lang) {
          /* 多语言标签组：收段时遇到「带语言标识的围栏行」（如 ```cpp l=5-6）
             表示当前语言段结束、下一段开始；只有裸 ``` 才收整组。
             每段的 lnum 与 l=a-b 各自独立；只收出一段时仍是普通代码块。 */
          var secs = [{ meta: f, buf: [] }];
          i++;
          while (i < lines.length) {
            if (fenceClose(lines[i], f.ch, f.n)) {
              var cf = fenceInfo(lines[i]);
              if (cf && cf.lang && !cf.pipes) {
                secs.push({ meta: cf, buf: [] });
                i++;
                continue;
              }
              i++; /* 裸围栏（或非语言参数围栏）：整组结束 */
              break;
            }
            secs[secs.length - 1].buf.push(lines[i]);
            i++;
          }
          group = secs.map(function (s) {
            return { lang: s.meta.lang, code: s.buf.join('\n'), hl: s.meta.hl, ln: s.meta.ln };
          });
        } else {
          /* 无语言纯围栏块：任何同字符围栏行都收块，不做标签组合并 */
          var buf = [];
          i++;
          while (i < lines.length && !fenceClose(lines[i], f.ch, f.n)) { buf.push(lines[i]); i++; }
          if (i < lines.length) i++;
          group.push({ lang: f.lang, code: buf.join('\n'), hl: f.hl, ln: f.ln });
        }
        out.push(group.length > 1 ? codeTabsHtml(group, f.fold)
          : codeHtml(f.lang, group[0].code, group[0].hl, undefined, group[0].ln, f.fold));
        continue;
      }

      /* 块级公式 $$ ... $$（单行或多行） */
      if (/^\s*\$\$/.test(ln)) {
        var one = ln.match(/^\s*\$\$(.+)\$\$\s*$/);
        var tex;
        if (one) { tex = one[1]; i++; }
        else {
          var parts = [ln.replace(/^\s*\$\$/, '')];
          i++;
          while (i < lines.length && lines[i].indexOf('$$') < 0) { parts.push(lines[i]); i++; }
          if (i < lines.length) {
            parts.push(lines[i].replace(/\$\$[\s\S]*$/, ''));
            i++;
          }
          tex = parts.join('\n');
        }
        flush();
        out.push(mathHtml(tex, true));
        continue;
      }

      if (!trim) { flush(); i++; continue; }

      /* 分隔线 */
      if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(ln)) { flush(); out.push('<hr>'); i++; continue; }

      /* 标题；井号后紧跟 | 就给这个标题加一条蓝→粉渐变竖线（.zb-vl） */
      var hd = ln.match(/^ {0,3}(#{1,6})(\|?)\s+(.+?)\s*#*\s*$/);
      /* 井号后带 | 且正文里还有 | 的多半是表格行，不当成渐变竖线标题 */
      if (hd && hd[2] && hd[3].indexOf('|') >= 0) hd = null;
      if (hd) {
        flush();
        var lev = Math.min(6, hd[1].length);
        var txt = inline(hd[3]);
        var slug = headSlug(hd[3]);
        out.push('<h' + lev + (hd[2] ? ' class="zb-vl"' : '') +
          ' id="' + esc(slug) + '">' + txt + '</h' + lev + '>');
        i++; continue;
      }

      /* 表格（支持洛谷 ^ 向上合并 / < 向左合并） */
      if (trim.indexOf('|') >= 0 && i + 1 < lines.length &&
          /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+/.test(lines[i + 1])) {
        flush();
        var t = renderTable(ln, lines[i + 1], lines, i + 2, !!(opts && opts.truck));
        out.push(t.html); i = t.next;
        continue;
      }

      /* Obsidian Callout：引用块首行 > [!type]{+|-} 标题 → 卡片。
         正文继续沿用 > 前缀收集；真正的空行（不带 >）按 Obsidian 的规则结束整块，
         所以块内要留空行必须写成单独一个 >。嵌套靠每层少剥一个 > 自然递归。 */
      var coM = ln.match(/^ {0,3}>[ \t]*\[!([A-Za-z][\w-]*)\]([+-]?)[ \t]*([\s\S]*)$/);
      if (coM) {
        flush();
        var coBody = [];
        i++;
        while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
          coBody.push(lines[i].replace(/^ {0,3}>[ \t]?/, ''));
          i++;
        }
        var coStore = store, coSeq = seq;
        var coInner = render(coBody.join('\n'), opts);
        store = coStore; seq = coSeq;
        out.push(calloutHtml(coCanon(coM[1]), coM[3].trim(), coM[2], coInner));
        continue;
      }

      /* 引用 */
      if (/^ {0,3}>/.test(ln)) {
        flush();
        var q = [];
        while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
          q.push(lines[i].replace(/^ {0,3}>\s?/, '')); i++;
        }
        out.push('<blockquote>' + render(q.join('\n'), opts) + '</blockquote>');
        continue;
      }

      /* 列表：无序 / 有序 / 任务，支持缩进嵌套（Tab 缩进两空格算一层）。
         飞书式写法：整块列表之前可以缩进——基准缩进不再忽略，两个空格
         （一个 Tab）算一层，渲染成左外边距（每层 22px、最多 6 层），
         同时把基准归零，块内嵌套关系完全保持相对。 */
      var li = ln.match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
      if (li) {
        flush();
        var liItems = [];
        while (i < lines.length) {
          var lm = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
          if (!lm) break;
          liItems.push({
            indent: lm[1].replace(/\t/g, '  ').length,
            marker: lm[2],
            text: lm[3]
          });
          i++;
        }
        var liBase = Math.min.apply(null, liItems.map(function (x) { return x.indent; }));
        if (liBase > 0) liItems.forEach(function (x) { x.indent -= liBase; });
        var liCur = { i: 0 };
        var listHtml = [];
        while (liCur.i < liItems.length) {
          listHtml.push(listTree(liItems, liCur, liItems[liCur.i].indent));
        }
        var liOut = listHtml.join('\n');
        if (liBase > 0) {
          var liPad = ' style="margin-left:' + (Math.min(Math.round(liBase / 2), 6) * 22) + 'px"';
          liOut = liOut.replace(/(^|\n)<(ul|ol)>/g, '$1<$2' + liPad + '>');
        }
        out.push(liOut);
        continue;
      }

      para.push(trim);
      i++;
    }
    flush();
    if (wikiOwned) wikiMap = null;   /* 一篇文档用完即弃，别串到下一篇 */
    return restore(out.join('\n'));
  }

  /* ---------------- 格式优化 ----------------
     只删「渲染时本来就被忽略」的空白：行首行尾空格（列表项行首缩进除外，
     它决定整块缩进与嵌套层级）、连续空行、正文里多余的连续半角空格。
     $$ 公式块整段原样保留，反引号行内代码与公式内部的空格不动；
     公式与相邻文字之间的空格按紧凑 / 舒展两种模式整理。
     围栏代码块整段保护：围栏行与块内行都不做正文清洗，
     传 indent 时按层统一成设置的缩进长度。 */
  /* 格式优化专用的围栏识别：允许围栏行本身带缩进（整体粘贴代码时很常见），
     比渲染用的 fenceInfo 宽松。渲染仍按 Markdown 规则只认 0~3 空格前缀，
     所以格式优化顺手把围栏行顶格化，整理后预览依然是代码块。 */
  function tidyFence(line) {
    var m = line.match(/^([ \t\u3000]*)(`{3,}|~{3,})[ \t]*([^\n]*)$/);
    if (!m) return null;
    return { lead: m[1], ch: m[2][0], n: m[2].length, meta: (m[3] || '').trim() };
  }
  function leadWidth(s) {
    var w = 0;
    for (var i = 0; i < s.length; i++) w += s[i] === '\t' ? 4 : 1;
    return w;
  }
  /* 去掉代码块每行开头的「公共基准缩进」——也就是围栏行带着的那一段。
     只剥到基准宽度为止，更深的层级留给 normalizeIndent 归一，不会丢缩进。 */
  function stripBaseIndent(lines, base) {
    if (!base) return lines;
    return lines.map(function (ln) {
      var k = 0, w = 0;
      while (k < ln.length && w < base && (ln[k] === ' ' || ln[k] === '\t')) {
        w += ln[k] === '\t' ? 4 : 1; k++;
      }
      return w ? ln.slice(k) : ln;
    });
  }
  /* 花括号缩进只认这些语言：它们用 {} 表达层级，按括号重排一定能读出正确层级。
     Python 这类靠缩进表达层级的语言不在表里，拍平了也不动，免得越修越乱。 */
  var C_LANGS = { c: 1, h: 1, cc: 1, cxx: 1, cpp: 1, 'c++': 1, hpp: 1, java: 1, js: 1, mjs: 1,
    cjs: 1, jsx: 1, javascript: 1, ts: 1, tsx: 1, typescript: 1, cs: 1, 'c#': 1, go: 1,
    golang: 1, rust: 1, rs: 1, kt: 1, kotlin: 1, swift: 1, php: 1, scala: 1, dart: 1,
    groovy: 1, objc: 1, json: 1, proto: 1, glsl: 1 };
  /* 围栏参数里的语言名：`cpp lnum l=1-2` → cpp */
  function fenceLangName(meta) {
    var m = String(meta || '').match(/^([A-Za-z][\w+#.-]*)/);
    return m ? m[1].toLowerCase() : '';
  }
  /* 整段有没有缩进：只要有一行顶格以外的缩进就算「有」，保持原样不动 */
  function isFlatBlock(lines) {
    for (var i = 0; i < lines.length; i++) {
      if (/^[ \t]/.test(lines[i]) && lines[i].trim()) return false;
    }
    return true;
  }
  /* C 系代码按花括号重排层级：只看行首的闭括号退层、行内净括号决定下一行的层级，
     括号统计跳过字符串 / 字符 / 注释里的花括号，遇到 -> 之类的运算符不会误判。
     只给「已经被拍平成顶格」的代码块用，正常带缩进的块一律走 normalizeIndent。 */
  function autoIndentBraces(src, size) {
    var n = (size === 2 || size === 8) ? size : 4;
    var lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
    var depth = 0, out = [];
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t) { out.push(''); continue; }
      /* 行首闭括号先退层：} / }) / ]; 各自顶到自己那一层 */
      var back = 0;
      while (back < t.length && (t.charAt(back) === '}' || t.charAt(back) === ')' || t.charAt(back) === ']')) back++;
      var lv = Math.max(0, depth - back);
      out.push(new Array(lv * n + 1).join(' ') + t);
      /* 本行净开括号：字符串与行注释里的不算 */
      var open = 0, close = 0, q = '', esc = false;
      for (var k = 0; k < t.length; k++) {
        var c = t.charAt(k), nx = t.charAt(k + 1);
        if (esc) { esc = false; continue; }
        if (q) { if (c === '\\') esc = true; else if (c === q) q = ''; continue; }
        if (c === '"' || c === '\'' || c === '`') { q = c; continue; }
        if (c === '/' && nx === '/') break;
        if (c === '/' && nx === '*') break;
        if (c === '{') open++;
        else if (c === '}') close++;
      }
      depth = Math.max(0, depth + open - close);
    }
    return out.join('\n');
  }
  /* 缩进归一：把一段代码按「层」重排成设置的长度。
     「一层」的推断优先 4 空格（主流 IDE 默认）：所有缩进都是 4 的倍数按 4；
     否则都是 2 的倍数按 2；再退化取最小值。Tab 缩进按「个」计层、
     不参与空格单位推断（Tab 与空格混写的代码层级也保持稳定，
     不会再因为最小的 2 空格把 Tab / 4 空格行翻倍）。 */
  function normalizeIndent(src, size) {
    var n = parseInt(size, 10);
    var text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
    if (!(n === 2 || n === 4 || n === 8)) return text;
    var lines = text.split('\n');
    var leads = lines.map(function (ln) {
      var lead = (ln.match(/^[ \t]*/) || [''])[0];
      var sp = 0, tabs = 0;
      for (var i = 0; i < lead.length; i++) {
        if (lead[i] === '\t') { tabs++; sp += 4; }
        else sp++;
      }
      return { lead: lead, sp: sp, tabs: tabs };
    });
    var unit = 0, sps = [];
    leads.forEach(function (o) { if (o.sp > o.tabs * 4) sps.push(o.sp - o.tabs * 4); });
    if (sps.length) {
      /* 一层的宽度取所有实际缩进的最大公约数：8 空格一层就是 8，
         不会再被「都是 4 的倍数」误判成两层而保留 8 空格；
         公约数为 1（2 与 3 混写之类）才退回最小非零缩进。 */
      function gcd(a, b) { return b ? gcd(b, a % b) : a; }
      var g = 0;
      sps.forEach(function (s) { g = gcd(g, s); });
      unit = g >= 2 ? g : Math.min.apply(null, sps);
    }
    if (!unit && !leads.some(function (o) { return o.tabs > 0; })) return text;
    return lines.map(function (ln, i) {
      var o = leads[i];
      if (!o.lead) return ln;
      var spOnly = o.sp - o.tabs * 4;
      var lv = o.tabs + (unit && spOnly > 0 ? Math.max(1, Math.round(spOnly / unit)) : 0);
      return ' '.repeat(lv * n) + ln.slice(o.lead.length);
    }).join('\n');
  }

  /* 公式片段与相邻文字之间的空白：紧凑模式去掉，舒展模式两侧各留一个空格。
     行内代码、公式内部、标题 / 列表 / 表格所需的结构空格一律不动。 */
  function mathSpacing(line, loose) {
    var re = /(`[^`\n]*`|\$\$[^$\n]+\$\$|\$[^$\n]+\$)/g;
    var parts = [], last = 0, m, hasMath = false;
    while ((m = re.exec(line))) {
      parts.push({ t: line.slice(last, m.index), k: 'txt' });
      var math = m[0].charAt(0) === '$';
      if (math) hasMath = true;
      parts.push({ t: m[0], k: math ? 'math' : 'code' });
      last = re.lastIndex;
    }
    if (!hasMath) return line;
    parts.push({ t: line.slice(last), k: 'txt' });
    return parts.map(function (p, i) {
      if (p.k !== 'txt') return p.t;
      var afterMath = i > 0 && parts[i - 1].k === 'math';
      var beforeMath = i < parts.length - 1 && parts[i + 1].k === 'math';
      if (!afterMath && !beforeMath) return p.t;
      var lead = (p.t.match(/^[ \u3000]*/) || [''])[0];
      var tail = (p.t.match(/[ \u3000]*$/) || [''])[0];
      var core = p.t.slice(lead.length, p.t.length - tail.length);
      var structural = /^(?:#{1,6}|>|[-*+]|\d+[.)]|\||:{3,})$/.test(core) || /^\|/.test(core);
      function sep(hasBody) { return (loose || structural) && hasBody ? ' ' : ''; }
      /* 原本有空格的两个公式之间，紧凑模式也留一个，避免 $a$$b$ 被误读成块级公式 */
      var between = !core && afterMath && beforeMath && (lead || tail);
      var left = afterMath ? (between ? ' ' : sep(!!core || beforeMath)) : lead;
      var right = beforeMath ? (between ? ' ' : sep(!!core || afterMath)) : tail;
      return left + core + right;
    }).join('');
  }

  /* 格式优化：mode 缺省为紧凑（现状：压掉多余空格与连续空行，预览效果不变）；
     mode='loose'（舒展）在此基础上保证不同内容之间恰好留一个空行，便于阅读编辑。
     $$ 公式块内部永远不动；同一段落的连续文本行不会被拆开。
     opts.indent 给定时，围栏代码块内的缩进统一成该长度；opts.mode 同时决定
     $…$ / $$…$$ 与相邻文字之间的空格：紧凑去掉、舒展各留一个。 */
  function loosePass(lines) {
    function kindOf(ln) {
      if (/^ {0,3}#{1,6}(\|?)\s+\S/.test(ln)) return 'head';
      if (/^ {0,3}>/.test(ln)) return 'quote';
      if (/^ {0,3}:{3,}/.test(ln)) return 'dir';
      if (/^ {0,3}(?:-\s*){3,}$/.test(ln) || /^ {0,3}(?:\*\s*){3,}$/.test(ln) ||
          /^ {0,3}(?:_\s*){3,}$/.test(ln)) return 'hr';
      if (/^ {0,3}([-*+]|\d+[.)])\s/.test(ln)) return 'list';
      if (/^\s*\|/.test(ln)) return 'table';
      return 'para';
    }
    var out = [], fence = null, math = false, prev = '';
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      var fm = ln.match(/^ {0,3}(`{3,}|~{3,})/);
      if (fence) {
        out.push(ln);
        if (fm && fm[1][0] === fence.ch && fm[1].length >= fence.n) fence = null;
        continue;
      }
      if (fm) {
        if (prev) out.push('');
        out.push(ln); fence = { ch: fm[1][0], n: fm[1].length }; prev = 'fence';
        continue;
      }
      if (math) {
        out.push(ln);
        if (ln.indexOf('$$') >= 0) { math = false; prev = 'math'; }
        continue;
      }
      if (!ln) { out.push(''); prev = ''; continue; }
      if (/^ {0,3}\$\$/.test(ln)) {
        if (prev) out.push('');
        out.push(ln);
        if (!/^\s*\$\$(.+)\$\$\s*$/.test(ln)) math = true;
        prev = 'math';
        continue;
      }
      var k = kindOf(ln);
      /* 同一段落的续行、同一个列表的连续项不拆开；其余不同内容之间补一个空行 */
      if (k === 'para' && prev === 'para') { out.push(ln); continue; }
      if (k === 'list' && prev === 'list') { out.push(ln); continue; }
      /* 连续引用行（含 Callout 的 > [!type] 与它的每一行正文）属于同一块，不能被空行拆开 */
      if (k === 'quote' && prev === 'quote') { out.push(ln); continue; }
      if (prev) out.push('');
      out.push(ln); prev = k;
    }
    return out;
  }
  function tidy(src, opts) {
    var loose = opts && String(opts.mode || '') === 'loose';
    var indentN = opts && parseInt(opts.indent, 10);
    if (!(indentN === 2 || indentN === 4 || indentN === 8)) indentN = 0;
    var text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
    var lines = text.split('\n');
    var out = [], fence = null, fenceBuf = [], fenceBase = 0, math = false, blank = 0;
    /* 复合代码块的两个状态：多语言组里「带语言的围栏行」既是上一段的收尾、
       又是下一段的开头，不能当成整块结束；声明式组（cpp …|python …）里
       第 N-1 个裸围栏同样只是分段。fenceLeft 记录本组还剩几段没走完。 */
    var fenceLeft = 1, fenceDecl = false, fenceLang = false, fenceCode = '';
    function collapse(s) {
      /* 双美元行内公式也要整段保护：表格行里的 $$O(n^2)$$ 不会被压掉空格 */
      return s.replace(/(`[^`\n]*`|\$\$[^$\n]+\$\$|\$[^$\n]+\$)|( {2,})/g, function (m, keep) {
        return keep || ' ';
      });
    }
    function clean(s) { return mathSpacing(collapse(s), loose); }
    /* 围栏内的行先缓冲，闭合时剥掉公共基准缩进、再按层统一成设置的缩进长度；
       不传 indent 时逐字保留剩余缩进，绝不把代码前的缩进当多余空格删掉。 */
    function flushFence() {
      if (!fenceBuf.length) { fenceBuf = []; return; }
      var buf = stripBaseIndent(fenceBuf, fenceBase);
      /* 制表符图案（text 围栏里的框图）：空格与回车就是坐标，不能按代码缩进重排；
         只展开制表符、清掉行尾空白，其余字符一个不动，图案保持原样 */
      if (isArtBlock(fenceCode, buf.join('\n'))) {
        buf = expandArtTabs(buf.join('\n')).split('\n');
      } else {
        /* 被拍平成顶格的 C 系代码（旧逻辑粘贴第二段语言时就是这么丢的缩进）：
           先按括号把层级装回去，再走统一的缩进归一；本来就有缩进的块不进这一步。 */
        if (indentN && C_LANGS[fenceCode] && isFlatBlock(buf)) {
          buf = autoIndentBraces(buf.join('\n'), indentN).split('\n');
        }
        if (indentN) buf = normalizeIndent(buf.join('\n'), indentN).split('\n');
      }
      for (var j = 0; j < buf.length; j++) out.push(buf[j]);
      fenceBuf = [];
    }
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i], f = tidyFence(ln);
      if (fence) {
        if (fenceClose(ln, fence.ch, fence.n)) {
          var nf = tidyFence(ln);
          /* ① 多语言组：围栏行带语言（```python）＝换段，不是收块；
             ② 声明式组：本组还剩多段时，裸围栏也只是分段。
             不区分这两种情况的话，第一段收尾处整块就被关掉了，
             后面的代码行会掉进正文清洗里被抹掉缩进，而且再往后的围栏
             全部错位一格（正文被当成代码、代码被当成正文）。 */
          var seg = fenceDecl ? fenceLeft > 1
            : (fenceLang && nf && /^[A-Za-z][\w+#.-]*(\s|\{|$)/.test(nf.meta || ''));
          if (seg) {
            flushFence();
            if (nf) fenceBase = leadWidth(nf.lead);
            if (nf) fenceCode = fenceLangName(nf.meta) || fenceCode;
            out.push(ln.replace(/^[ \t\u3000]+/, ''));
            if (fenceDecl) fenceLeft--;
            blank = 0; continue;
          }
          flushFence(); out.push(ln.replace(/^[ \t\u3000]+/, '')); fence = null;
        } else fenceBuf.push(ln);
        blank = 0; continue;
      }
      if (f) {
        fence = f; fenceBase = leadWidth(f.lead);
        /* 竖线是声明式的分段描述：段数＝竖线分出的段数，其余按多语言组处理 */
        var pipeN = f.meta.indexOf('|') >= 0 ? f.meta.split('|').length : 0;
        fenceDecl = pipeN > 1; fenceLeft = fenceDecl ? pipeN : 1;
        fenceLang = !!f.meta; fenceCode = fenceLangName(f.meta);
        out.push(ln.replace(/^[ \t\u3000]+/, ''));
        fenceBuf = []; blank = 0; continue;
      }
      if (math) {
        out.push(ln);
        if (ln.indexOf('$$') >= 0) math = false;
        blank = 0; continue;
      }
      if (/^ {0,3}\$\$/.test(ln)) {
        out.push(ln.replace(/[ \t\u3000]+$/, ''));
        if (!/^\s*\$\$(.+)\$\$\s*$/.test(ln)) math = true;
        blank = 0; continue;
      }
      var t = ln.replace(/\t/g, '  ');
      /* 列表项的行首缩进有渲染含义（整块缩进 / 嵌套层级），原样保留，
         且不能被 collapse 压掉；只清行尾、压缩标记之后的内容 */
      var liM = t.match(/^( +)([-*+]|\d+[.)])\s/);
      if (liM) {
        out.push(liM[1] + clean(t.slice(liM[1].length).replace(/[ \u3000]+$/, '')));
        blank = 0; continue;
      }
      t = clean(t.replace(/^[ \u3000]+/, '')
        .replace(/[ \u3000]+$/, ''));
      if (!t) {
        blank++;
        if (blank <= 1) out.push('');
        continue;
      }
      blank = 0;
      out.push(t);
    }
    flushFence();
    var lines = loose ? loosePass(out) : out;
    return lines.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
  }

  /* 光标是不是落在代码围栏里：工坊粘贴时用它判断要不要自动缩进。
     与渲染器同一套规则——多语言组里「带语言的围栏行」是换段而不是收块，
     所以第二段语言之后光标仍在围栏内（旧逻辑只数围栏行数，逢第二段就数成「外面」）。 */
  function inFence(src, pos) {
    var text = String(src == null ? '' : src);
    var cut = (pos == null) ? text.length : Math.max(0, Math.min(text.length, pos));
    var lines = text.slice(0, cut).split('\n');
    var cur = null;
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(/^ {0,3}(`{3,}|~{3,})[ \t]*([^\n]*)$/);
      if (!m) continue;
      var meta = (m[2] || '').trim();
      if (!cur) { cur = { ch: m[1][0], n: m[1].length, lang: !!meta }; continue; }
      if (m[1][0] !== cur.ch || m[1].length < cur.n) continue;
      if (meta && cur.lang && /^[A-Za-z]/.test(meta)) continue;   /* 换段：仍在围栏内 */
      cur = null;
    }
    return !!cur;
  }

  function plain(src) {
    return String(src == null ? '' : src)
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\$\$[\s\S]*?\$\$/g, ' ')
      .replace(/^:::(?:vl)?[ \t]*$/gm, ' ')
      /* Callout：整块标记只留标题文字（> [!info] 标题 → 标题），摘要里不出现语法碎片 */
      .replace(/^ {0,3}>[ \t]*\[![A-Za-z][\w-]*\][+-]?[ \t]*/gm, ' ')
      .replace(/[#>*_~`|$\[\]()!-]/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  /* 浏览器里给多语言代码标签组挂一次文档级委托（构建沙箱无 document 自动跳过） */
  bindCodeTabs();

  return { render: render, inline: inline, tex: texToHtml, plain: plain,
           tidy: tidy, normalizeIndent: normalizeIndent, linkInfo: linkInfo,
           refreshToc: refreshToc, inFence: inFence, headSlug: headSlug,
           /* 页面注册「双链指向别处」的解析器：名字 → { href, name, outer }；
              传 null 取消注册。构建静态镜像时换成 /posts/<slug>.html 即可。 */
           setWikiResolver: function (fn) { wikiResolver = (typeof fn === 'function') ? fn : null; },
           highlight: highlightCode, highlightMulti: highlightMulti, langLabel: langLabel, version: '2.1.0' };
});
