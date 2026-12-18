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

  var timer = null;
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(markToday, 60);
  }

  if (window.MutationObserver) {
    var mo = new MutationObserver(schedule);
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule);
  else schedule();
  window.addEventListener('load', schedule);
})();
