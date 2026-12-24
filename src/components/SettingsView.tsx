import { useRef } from 'react'
import type { ChangeEvent, Dispatch, SetStateAction } from 'react'
import type { AppData } from '../types'
import type { Theme } from '../App'
import { exportJson } from '../lib/export'
import { migrate } from '../lib/store'
import PeopleView from './PeopleView'

interface Props {
  data: AppData
  setData: Dispatch<SetStateAction<AppData>>
  theme: Theme
  onThemeChange: (theme: Theme) => void
  notify: (kind: 'ok' | 'err' | 'info', title: string, detail?: string) => void
}

const THEMES: Array<{ id: Theme; label: string }> = [
  { id: 'warm', label: '暖纸' },
  { id: 'ocean', label: '碧海' },
  { id: 'dark', label: '暗夜' },
]

function toInt(value: string, fallback: number): number {
  const n = Number.parseInt(value, 10)
  return Number.isFinite(n) ? n : fallback
}

export default function SettingsView({ data, setData, theme, onThemeChange, notify }: Props) {
  const fileRef = useRef<HTMLInputElement | null>(null)

  function setSetting<K extends keyof AppData['settings']>(key: K, value: AppData['settings'][K]) {
    setData((prev) => ({ ...prev, settings: { ...prev.settings, [key]: value } }))
  }

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const content = await file.text()
      const migrated = migrate(JSON.parse(content) as Record<string, unknown>)
      if (!window.confirm(`读取到 ${migrated.people.length} 人、休假 ${migrated.leaves.length} 条。导入会覆盖当前数据，确认继续？`)) {
        return
      }
      setData(migrated)
      notify('ok', '已导入数据')
    } catch {
      notify('err', '导入失败', '文件不是合法的 JSON')
    }
  }

  return (
    <div>
      <div className="panel" style={{ marginBottom: 14 }}>
        <h2>设置</h2>
        <div className="panel-body">
          <div className="grid2">
            <div className="field">
              <label>班组名称</label>
              <input
                className="input"
                type="text"
                value={data.settings.orgName}
                onChange={(e) => setSetting('orgName', e.target.value)}
              />
            </div>
            <div className="field">
              <label>轮转起始周（周一）</label>
              <input
                className="input"
                type="date"
                value={data.settings.startDate}
                onChange={(e) => setSetting('startDate', e.target.value)}
              />
            </div>
            <div className="field">
              <label>每人每月休息目标（天）</label>
              <input
                className="input"
                type="number"
                min={0}
                value={data.settings.restQuotaDays}
                onChange={(e) => setSetting('restQuotaDays', Math.max(0, toInt(e.target.value, data.settings.restQuotaDays)))}
              />
            </div>
            <div className="field">
              <label>每日最少在岗人数</label>
              <input
                className="input"
                type="number"
                min={0}
                value={data.settings.minDailyHeadcount}
                onChange={(e) => setSetting('minDailyHeadcount', Math.max(0, toInt(e.target.value, data.settings.minDailyHeadcount)))}
              />
            </div>
            <div className="field">
              <label>首个周六值班组</label>
              <select
                className="input"
                value={data.settings.firstTeam}
                onChange={(e) => setSetting('firstTeam', e.target.value as AppData['settings']['firstTeam'])}
              >
                <option value="A">A 组</option>
                <option value="B">B 组</option>
              </select>
            </div>
            <div className="field">
              <label>归档文件夹（本地便携版生效，留空 = 程序目录\排班归档）</label>
              <input
                className="input"
                type="text"
                placeholder="D:\排班归档"
                value={data.settings.archiveDir ?? ''}
                onChange={(e) => setSetting('archiveDir', e.target.value || undefined)}
              />
            </div>
          </div>

          <div className="row" style={{ marginTop: 12 }}>
            <span style={{ fontSize: 12.5, color: 'var(--ink-3)' }}>页面颜色</span>
            {THEMES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`btn sm${theme === item.id ? ' on' : ''}`}
                onClick={() => onThemeChange(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="row" style={{ marginTop: 12 }}>
            <button type="button" className="btn sm" onClick={() => exportJson(data)}>
              导出 JSON 备份（换电脑迁移用）
            </button>
            <button type="button" className="btn sm" onClick={() => fileRef.current?.click()}>
              导入 JSON
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={handleFile}
            />
          </div>
        </div>
      </div>

      <PeopleView data={data} setData={setData} />
    </div>
  )
}
