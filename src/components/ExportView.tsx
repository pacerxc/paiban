import { useMemo, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { AppData } from '../types'
import { copyText, weekText } from '../lib/export'
import { buildMonthWorkbook, buildWeekWorkbook, downloadWorkbook } from '../lib/excel'
import { HOLIDAY_RANGE, holidayList, workDateList } from '../lib/holidays'
import { addDays, currentMonth, shiftMonth } from '../lib/date'

interface Props {
  data: AppData
  setData: Dispatch<SetStateAction<AppData>>
  month: string
  onMonthChange: (month: string) => void
  weekStart: string
  archived: boolean
  onArchive: () => void
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="M7 10l5 5 5-5" />
      <path d="M12 15V3" />
    </svg>
  )
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  )
}

function CalendarIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  )
}

export default function ExportView({ data, month, onMonthChange, weekStart, archived, onArchive }: Omit<Props, 'setData'>) {
  const [copied, setCopied] = useState(false)

  const text = useMemo(() => weekText(data, weekStart), [data, weekStart])
  const holidays = useMemo(() => holidayList(), [])
  const workDates = useMemo(() => workDateList(), [])
  const weekEnd = addDays(weekStart, 6)

  async function handleCopy() {
    const ok = await copyText(text)
    if (ok) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    }
  }

  return (
    <div>
      <div className="panel" style={{ marginBottom: 14 }}>
        <h2>
          <DownloadIcon />
          导出中心
          <span className="rt">{data.settings.orgName}</span>
        </h2>
        <div className="panel-body">
          <div className="row" style={{ marginBottom: 14 }}>
            <button
              type="button"
              className="btn acc"
              onClick={() => downloadWorkbook(buildWeekWorkbook(data, weekStart), `${weekStart}周 排班.xlsx`)}
              title="主表格原样：101…107、填表、拍照、512、休息"
            >
              <DownloadIcon />
              周表 Excel（本周）
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => downloadWorkbook(buildMonthWorkbook(data, month), `排班_${month}.xlsx`)}
            >
              <DownloadIcon />
              人员月表 Excel（{month}）
            </button>
            <button type="button" className="btn" onClick={onArchive}>
              {archived ? '重新归档本周' : '归档本周（存到归档文件夹）'}
            </button>
          </div>

          <div className="row" style={{ marginBottom: 14 }}>
            <button type="button" className="btn sm" onClick={() => onMonthChange(shiftMonth(month, -1))}>
              上一月
            </button>
            <span className="mono" style={{ fontWeight: 600 }}>
              {month}
            </span>
            <button type="button" className="btn sm" onClick={() => onMonthChange(shiftMonth(month, 1))}>
              下一月
            </button>
            <button type="button" className="btn sm ghost" onClick={() => onMonthChange(currentMonth())}>
              回到本月
            </button>
          </div>

          <div className="grp-hd">
            <i />
            周文本
            <span className="cnt">
              {weekStart} ~ {weekEnd}
            </span>
          </div>
          <textarea
            className="input"
            rows={10}
            readOnly
            value={text}
            style={{ width: '100%', marginTop: 6, fontFamily: 'inherit', fontSize: 12.5 }}
          />
          <div className="row" style={{ marginTop: 10 }}>
            <button type="button" className="btn" onClick={handleCopy}>
              <CopyIcon />
              {copied ? '已复制' : '复制周文本'}
            </button>
          </div>
        </div>
      </div>

      <div className="panel">
        <h2>
          <CalendarIcon />
          内置节假日
          <span className="rt">
            覆盖 {HOLIDAY_RANGE.from} ~ {HOLIDAY_RANGE.to}
          </span>
        </h2>
        <div className="panel-body">
          <div className="grid2">
            <div>
              <div className="grp-hd">
                <i />
                放假日
                <span className="cnt">{holidays.length} 段</span>
              </div>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th style={{ width: 116 }}>开始</th>
                    <th style={{ width: 116 }}>结束</th>
                  </tr>
                </thead>
                <tbody>
                  {holidays.map((item) => (
                    <tr key={`${item.from}-${item.to}`}>
                      <td>{item.name}</td>
                      <td className="mono">{item.from}</td>
                      <td className="mono">{item.to}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <div className="grp-hd">
                <i />
                调休上班日
                <span className="cnt">{workDates.length} 天</span>
              </div>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th style={{ width: 116 }}>日期</th>
                  </tr>
                </thead>
                <tbody>
                  {workDates.map((item) => (
                    <tr key={item.date}>
                      <td>{item.name}</td>
                      <td className="mono">{item.date}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
