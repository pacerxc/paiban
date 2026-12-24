import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppData } from './types'
import { loadData, saveData } from './lib/store'
import { EARLIEST_WEEK, addDays, currentMonth, shiftWeek, startOfWeek, toISO } from './lib/date'
import { buildWeekWorkbook, saveArchive } from './lib/excel'
import { guardSetData, paintLocked } from './lib/pastEdit'
import { pull, schedulePush } from './lib/serverSync'
import { installFit, scheduleFit } from './lib/fitWeek'
import Console from './components/Console'
import MonthBoard from './components/MonthBoard'
import YearStats from './components/YearStats'
import LedgerView from './components/LedgerView'
import SettingsView from './components/SettingsView'

export type Theme = 'warm' | 'ocean' | 'dark'
type TabId = 'board' | 'month' | 'stats' | 'settings'

const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'board', label: '周表' },
  { id: 'month', label: '月表' },
  { id: 'stats', label: '统计' },
  { id: 'settings', label: '设置' },
]

interface Toast {
  kind: 'ok' | 'err' | 'info'
  title: string
  detail?: string
}

const ICON = {
  chart: 'M3 3v18h18M19 9l-5 5-4-4-3 3',
}

export default function App() {
  const [data, setData] = useState<AppData>(loadData)
  const [tab, setTab] = useState<TabId>('board')
  const [weekStart, setWeekStart] = useState(() => startOfWeek(toISO(new Date())))
  const [month, setMonth] = useState(currentMonth)
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem('paiban.theme') as Theme) || 'warm',
  )
  const [toast, setToast] = useState<Toast | null>(null)
  const [storageError, setStorageError] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  /** 切周时若本周未归档，先给出温和提示（不拦截） */
  const [pendingWeek, setPendingWeek] = useState<string | null>(null)
  const [archiving, setArchiving] = useState(false)
  const pulled = useRef(false)

  useEffect(() => {
    try {
      saveData(data)
      setStorageError(false)
    } catch {
      setStorageError(true)
    }
    schedulePush(data)
  }, [data])

  // 便携版：启动时从本地服务读一次（服务端更新才覆盖），并给过去的日期打上锁标记
  useEffect(() => {
    if (pulled.current) return
    pulled.current = true
    pull((remote) => setData(remote), data)
    paintLocked()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    paintLocked()
    scheduleFit()
  })

  useEffect(() => {
    installFit()
  }, [])

  useEffect(() => {
    document.body.dataset.theme = theme
    localStorage.setItem('paiban.theme', theme)
  }, [theme])

  const notify = useCallback((kind: Toast['kind'], title: string, detail?: string) => {
    setToast({ kind, title, detail })
    window.setTimeout(() => setToast((prev) => (prev?.title === title ? null : prev)), 3200)
  }, [])

  const weekEnd = addDays(weekStart, 6)
  const archived = data.archivedWeeks.includes(weekStart)

  function gotoWeek(next: string) {
    setPendingWeek(null)
    // 往下周走时，本周还没归档 → 提示确认；提示不拦截
    if (next > weekStart && !data.archivedWeeks.includes(weekStart)) {
      setPendingWeek(next)
      return
    }
    setWeekStart(next)
  }

  /** 归档 = 本周最终版另存 xlsx（按月建子文件夹），不锁系统内数据 */
  async function archiveWeek(target: string): Promise<boolean> {
    if (archiving) return false
    setArchiving(true)
    try {
      const wb = buildWeekWorkbook(data, target)
      const result = await saveArchive(wb, target, data.settings.archiveDir)
      if (result.mode === 'error') {
        notify('err', '归档失败', result.message)
        return false
      }
      setData((prev) => ({
        ...prev,
        archivedWeeks: [...new Set([...prev.archivedWeeks, target])],
      }))
      notify(
        'ok',
        `${target} 周已归档`,
        result.mode === 'server'
          ? `已保存到 ${result.path}`
          : '已下载 xlsx（在线版请手动放入归档文件夹）',
      )
      return true
    } catch (err) {
      notify('err', '归档失败', err instanceof Error ? err.message : '')
      return false
    } finally {
      setArchiving(false)
    }
  }

  return (
    <div>
      <header className="bar">
        <div className="brand">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d={ICON.chart} />
          </svg>
          排班台
        </div>
        <div className="spacer" />

        <div className="stepper">
          <button
            type="button"
            disabled={weekStart <= EARLIEST_WEEK}
            onClick={() => gotoWeek(shiftWeek(weekStart, -1))}
            aria-label="上一周"
          >
            ‹
          </button>
          <span>
            {weekStart.slice(0, 7)} · {weekStart.slice(8, 10)}—{weekEnd.slice(8, 10)}
          </span>
          <button type="button" onClick={() => gotoWeek(shiftWeek(weekStart, 1))} aria-label="下一周">
            ›
          </button>
        </div>

        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`btn${tab === item.id ? ' on' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}

        <button
          type="button"
          className="btn sm"
          onClick={() => setShowHelp((v) => !v)}
          title="操作说明"
          aria-label="操作说明"
        >
          ?
        </button>
      </header>

      {showHelp && (
        <p className="hint">
          点日期下的<b>状态按钮</b>可以直接改文字（如「元旦」「元旦休息」「元旦值班」）：含「休」「假」按放假算，含「班」按上班算，只写「元旦」这类则只改显示、当天状态不变；
          <b>点一下在岗姓名</b>＝当天调休，点休息行的<b>标签</b>在「调休 → 调休半天 → 休假」之间切换；<b>拖动姓名</b>换岗，
          从休息行<b>拖回岗位</b>＝上班。表格下方的规则校验<b>只提示不拦截</b>。
          周四「复制周文本」发群；本周最终版点「归档本周」存成 Excel。人员、分组、岗位、颜色在「设置」页。
          修改<b>已经过去</b>的日期需要输入密码。
        </p>
      )}

      {storageError && (
        <p className="hint" style={{ color: 'var(--err)', marginBottom: 12 }}>
          浏览器本地存储不可用，本次修改<b>无法保存</b>，请到「设置」页导出 JSON 备份。
        </p>
      )}

      {pendingWeek && (
        <p className="hint" style={{ marginBottom: 12 }}>
          本周（{weekStart} 起）还没归档，班表是否已最终确认？
          <button
            type="button"
            className="btn sm acc"
            style={{ marginLeft: 8 }}
            disabled={archiving}
            onClick={async () => {
              const next = pendingWeek
              if (await archiveWeek(weekStart)) {
                setWeekStart(next)
                setPendingWeek(null)
              }
            }}
          >
            确认归档并继续
          </button>
          <button
            type="button"
            className="btn sm"
            style={{ marginLeft: 6 }}
            onClick={() => {
              setWeekStart(pendingWeek)
              setPendingWeek(null)
            }}
          >
            不归档，直接切换
          </button>
          <button type="button" className="btn sm ghost" style={{ marginLeft: 6 }} onClick={() => setPendingWeek(null)}>
            留在本周调整
          </button>
        </p>
      )}

      {tab === 'board' && (
        <Console
          data={data}
          weekStart={weekStart}
          setData={guardSetData(data, setData)}
          notify={notify}
          archived={archived}
          onArchive={() => void archiveWeek(weekStart)}
        />
      )}
      {tab === 'month' && (
        <MonthBoard data={data} month={month} onMonthChange={setMonth} setData={setData} />
      )}
      {tab === 'stats' && (
        <>
          <YearStats data={data} />
          <div style={{ height: 14 }} />
          <LedgerView data={data} setData={setData} month={month} onMonthChange={setMonth} />
        </>
      )}
      {tab === 'settings' && (
        <SettingsView data={data} setData={setData} theme={theme} onThemeChange={setTheme} notify={notify} />
      )}

      {toast && (
        <div className={`toast ${toast.kind}`}>
          <span className="mark">{toast.kind === 'ok' ? '✓' : toast.kind === 'err' ? '!' : 'i'}</span>
          <span>
            <b>{toast.title}</b>
            {toast.detail && <span>{toast.detail}</span>}
          </span>
        </div>
      )}
    </div>
  )
}