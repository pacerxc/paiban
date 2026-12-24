/**
 * 初始一屏适配。
 *
 * 周表内容高度随窗口变化，窗口不够高时整体等比缩小，保证打开就能看到完整表格。
 * 只缩不放：算出来大于 100% 就保持 100%。切到月表 / 统计 / 设置时不缩放。
 */

let timer = 0

function apply(): void {
  const body = document.body
  if (!body) return
  const table = document.querySelector('table.grid')
  if (!table) {
    if (body.style.zoom) body.style.zoom = ''
    return
  }

  body.style.zoom = '1'

  const root = document.getElementById('root')
  const el = root && root.firstElementChild ? (root.firstElementChild as HTMLElement) : null
  const vw = window.innerWidth || document.documentElement.clientWidth || 0
  const vh = window.innerHeight || document.documentElement.clientHeight || 0
  if (!el || !vw || !vh) {
    body.style.zoom = ''
    return
  }

  const rect = el.getBoundingClientRect()
  const cs = window.getComputedStyle(body)
  const pt = parseFloat(cs.paddingTop) || 0
  const pb = parseFloat(cs.paddingBottom) || 0
  const pl = parseFloat(cs.paddingLeft) || 0
  const pr = parseFloat(cs.paddingRight) || 0
  const h = rect.height + pt + pb
  const w = rect.width + pl + pr

  let z = 1
  if (h > vh) z = Math.min(z, (vh - 6) / h)
  if (w > vw) z = Math.min(z, (vw - 6) / w)
  if (z < 0.5) z = 0.5
  if (z > 0.999) {
    body.style.zoom = ''
    return
  }
  body.style.zoom = String(Math.floor(z * 1000) / 1000)
}

/** 内容变化或窗口变化后调用，内部节流 */
export function scheduleFit(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(apply, 80) as unknown as number
}

export function installFit(): void {
  window.addEventListener('resize', scheduleFit)
  window.addEventListener('load', scheduleFit)
  if (window.MutationObserver) {
    const mo = new MutationObserver(scheduleFit)
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true })
  }
  scheduleFit()
}
