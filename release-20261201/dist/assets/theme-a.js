/* 排班台 · 风格 A · 纸感编辑风：只做动态「今天」标记，不改变业务逻辑 */
(function () {
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function markToday() {
    var table = document.querySelector('table.grid');
    if (!table || !table.tHead || !table.tBodies || !table.tBodies[0]) return;
    var firstRow = table.tBodies[0].rows[0];
    if (!firstRow) return;

    var today = todayStr();
    var idx = -1;
    var cells = firstRow.querySelectorAll('td[data-date]');
    for (var i = 0; i < cells.length; i++) {
      if (cells[i].getAttribute('data-date') === today) {
        idx = cells[i].cellIndex;
        break;
      }
    }

    var headCells = table.tHead.rows[0].cells;
    var j;
    for (j = 0; j < headCells.length; j++) {
      if (!headCells[j].classList) continue;
      if (j === idx) headCells[j].classList.add('today-col');
      else headCells[j].classList.remove('today-col');
    }

    var all = table.querySelectorAll('td[data-date]');
    for (j = 0; j < all.length; j++) {
      if (!all[j].classList) continue;
      if (all[j].getAttribute('data-date') === today) all[j].classList.add('today-col');
      else all[j].classList.remove('today-col');
    }
  }

  /* 初始一屏适配：周表页在窗口里放不下时整体等比缩小，保证打开就能看到完整表格。
     只在 CSS 像素不足时向下缩放（最多 1），绝不放大；切到月表/统计/设置时还原为 1。 */
  function fitWeek() {
    var body = document.body;
    if (!body) return;
    var table = document.querySelector('table.grid');
    if (!table) {
      if (body.style.zoom) body.style.zoom = '';
      return;
    }
    body.style.zoom = '1';
    var root = document.getElementById('root');
    var el = root && root.firstElementChild ? root.firstElementChild : null;
    var vw = window.innerWidth || document.documentElement.clientWidth || 0;
    var vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!el || !vw || !vh) {
      body.style.zoom = '';
      return;
    }
    var rect = el.getBoundingClientRect();
    var cs = window.getComputedStyle ? window.getComputedStyle(body) : null;
    var pt = cs ? parseFloat(cs.paddingTop) || 0 : 0;
    var pb = cs ? parseFloat(cs.paddingBottom) || 0 : 0;
    var pl = cs ? parseFloat(cs.paddingLeft) || 0 : 0;
    var pr = cs ? parseFloat(cs.paddingRight) || 0 : 0;
    var h = rect.height + pt + pb;
    var w = rect.width + pl + pr;
    var z = 1;
    if (h > vh) z = Math.min(z, (vh - 6) / h);
    if (w > vw) z = Math.min(z, (vw - 6) / w);
    if (z < 0.5) z = 0.5;
    if (z > 0.999) {
      body.style.zoom = '';
      return;
    }
    body.style.zoom = String(Math.floor(z * 1000) / 1000);
  }

  var timer = null;
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      markToday();
      fitWeek();
    }, 80);
  }

  if (window.MutationObserver) {
    var mo = new MutationObserver(schedule);
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule);
  else schedule();
  window.addEventListener('load', schedule);
  window.addEventListener('resize', schedule);
})();
