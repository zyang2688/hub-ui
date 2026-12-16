// 由 launcher.mjs 注入（defer）。鼠标停在图标上时的说明，代替浏览器自带的 title 气泡（要等一秒多，样式也不统一）。
// 文字取自 title；只有图标、没写 title 的按钮用 aria-label。手机上没有悬停，不起作用。
(function () {
  'use strict';

  var BUTTON = 'button, a, [role="button"], [role="tab"], [role="menuitem"], summary, label';
  var tip = document.createElement('div');
  tip.id = 'local-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  var target = null; // 鼠标下面的那个
  var text = '';
  var taken = null; // 从 target 上暂时拿走的 title，离开时放回去；不拿走浏览器自己的也会冒出来
  var timer = null;
  var watch = null;
  var hiddenAt = 0;
  var pointerX = 0;

  var observer = new MutationObserver(function () { // 停着的时候说明变了（比如“3 个任务有变化”）
    if (!target || !target.hasAttribute('title')) { return; }
    takeTitle();
    text = tipOf(target) || text;
    if (!tip.hidden) { show(); }
  });

  function takeTitle() {
    var value = target.getAttribute('title');
    if (!value) { return; }
    taken = value;
    target.removeAttribute('title');
  }

  function tipOf(node) {
    var title = (node === target && taken) || node.getAttribute('title');
    var seen = (node.innerText || '').replace(/\s+/g, ' ').trim();
    if (title && title.trim()) {
      // 和看得见的字一样、又没被截断的，不用再说一遍
      return title.trim() === seen && node.scrollWidth <= node.clientWidth + 1 ? '' : title.trim();
    }
    return node.matches(BUTTON) && !seen ? (node.getAttribute('aria-label') || '').trim() : '';
  }

  function find(node) {
    for (; node && node !== document.body && node.nodeType === 1; node = node.parentElement) {
      if ((node.hasAttribute('title') || node.hasAttribute('aria-label') || node === target) && tipOf(node)) { return node; }
    }
    return null;
  }

  function leave() {
    clearTimeout(timer);
    clearInterval(watch);
    observer.disconnect();
    if (target && taken !== null && !target.hasAttribute('title')) { target.setAttribute('title', taken); }
    if (!tip.hidden) { hiddenAt = Date.now(); }
    tip.hidden = true;
    target = null;
    taken = null;
  }

  function show() {
    if (!target || !target.isConnected) { leave(); return; }
    var rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) { leave(); return; }
    if (!tip.isConnected) { document.body.appendChild(tip); }
    tip.textContent = text;
    tip.hidden = false;
    var width = tip.offsetWidth;
    var height = tip.offsetHeight;
    var center = rect.width > 160 ? pointerX : rect.left + rect.width / 2; // 很宽的一行：跟着鼠标
    // 上半屏的放下面，下半屏的放上面；放不下再换边
    var below = rect.top + rect.height / 2 < window.innerHeight / 2 ? rect.bottom + 7 + height < window.innerHeight : rect.top - 7 - height < 0;
    tip.style.left = Math.round(Math.max(6, Math.min(window.innerWidth - width - 6, center - width / 2))) + 'px';
    tip.style.top = Math.round(below ? rect.bottom + 7 : rect.top - 7 - height) + 'px';
    clearInterval(watch);
    watch = setInterval(function () { if (!target || !target.isConnected || !target.getClientRects().length) { leave(); } }, 300);
  }

  document.addEventListener('pointerover', function (event) {
    if (event.pointerType !== 'mouse' || event.buttons) { return; }
    pointerX = event.clientX;
    var next = find(event.target);
    if (next === target) { return; }
    leave();
    if (!next) { return; }
    text = tipOf(next);
    target = next;
    takeTitle();
    observer.observe(target, { attributes: true, attributeFilter: ['title'] });
    // 图标快一点出来；刚看过一个，挪到旁边的马上出来；普通文字上的（完整路径之类）慢一点，免得挡着
    timer = setTimeout(show, Date.now() - hiddenAt < 400 ? 40 : next.matches(BUTTON) && !(next.innerText || '').trim() ? 250 : 650);
  }, true);
  document.addEventListener('pointermove', function (event) { pointerX = event.clientX; }, { capture: true, passive: true });
  document.documentElement.addEventListener('pointerleave', leave);
  window.addEventListener('blur', leave);
  // 点下去、滚动、打字：收起来，等鼠标移到别处再说。title 先不放回去，不然浏览器自己的会冒出来
  function hide() { clearTimeout(timer); clearInterval(watch); tip.hidden = true; }
  ['pointerdown', 'wheel', 'keydown'].forEach(function (type) { document.addEventListener(type, hide, { capture: true, passive: true }); });

  var style = document.createElement('style');
  style.textContent = [
    '#local-tip { position: fixed; z-index: 2147483000; box-sizing: border-box; max-width: min(340px, calc(100vw - 12px)); padding: 5px 9px; border-radius: 7px; pointer-events: none;',
    '  background: #141413; color: #faf9f5; font: 12.5px/1.5 system-ui, -apple-system, sans-serif; white-space: pre-line; overflow-wrap: anywhere; box-shadow: 0 4px 16px rgb(0 0 0 / .25); }',
    '.dark #local-tip { background: #f5f4ee; color: #141413; }',
    '#local-tip[hidden] { display: none; }',
  ].join('\n');
  document.head.appendChild(style);
})();
