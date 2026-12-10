import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

const WITHDRAWN_STATUS = '已撤回'

/** 回执里指认一笔已保存记录：优先用登记编号，没填就用行号。 */
function rowLabel(row: EntryRow): string {
  const reg = String(row['登记编号'] ?? '').trim()
  return reg !== '' ? `登记编号 ${reg}` : `记录 #${row.id}`
}

/**
 * 同一笔登记的身份判定：
 * - 登记编号非空且一致，是同一笔；
 * - 登记编号不同（都非空）则一定是两笔；
 * - 其余情况（至少一方没填登记编号）看必填业务字段是否完全一致。
 * 已撤回的记录不占身份，可以重新登记。
 */
function findPersistedDuplicate(
  rows: EntryRow[],
  cleaned: Record<string, string>,
  requiredFields: string[],
): EntryRow | undefined {
  const newReg = (cleaned['登记编号'] ?? '').trim()
  return rows.find((row) => {
    if (row.status === WITHDRAWN_STATUS) return false
    const oldReg = String(row['登记编号'] ?? '').trim()
    if (newReg !== '' && oldReg !== '' && newReg !== oldReg) return false
    if (newReg !== '' && newReg === oldReg) return true
    return requiredFields.every((field) => String(row[field] ?? '') === cleaned[field])
  })
}

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const domain = domainFor(key)
  const missing = domain.validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const cleaned = Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? '']))
  // 读的是最新落盘数据：另一标签页刚保存的同笔登记，这里能直接认出来
  const rows = listRows(key)
  const existing = findPersistedDuplicate(rows, cleaned, domain.REQUIRED_FIELDS)
  if (existing) {
    // 同一笔登记重复提交（写入失败后重试、另一标签页已补登）：按已保存的原记录办理，不重复新增
    return {
      ok: true,
      existingId: Number(existing.id),
      message: `${meta.entity}已保存过同笔登记（${rowLabel(existing)}，当前状态「${existing.status}」），按原记录办理，未重复新增`,
    }
  }
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...cleaned,
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  try {
    saveRows(key, [...rows, entry])
  } catch (error) {
    // 写盘失败：不落任何暂存记录，页面查询与刷新后的结果保持一致
    return { ok: false, message: error instanceof Error ? error.message : `${meta.entity}登记保存失败` }
  }
  const reg = (cleaned['登记编号'] ?? '').trim()
  return { ok: true, message: reg === '' ? `${meta.entity}已登记` : `${meta.entity}已登记（登记编号 ${reg}）` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  // 读最新落盘数据：另一标签页已办理的流转，这里能直接看到结果
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const current = rows[index]
  if (current.status === target) {
    // 同一动作已被办理过（本页重试或另一标签页已完成）：返回已保存的回执，不重复落盘
    return {
      ok: true,
      existingId: Number(current.id),
      message: `${meta.entity}已${action}过，当前状态「${target}」（${rowLabel(current)}），未重复办理`,
    }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = current[hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...current,
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  try {
    saveRows(key, next)
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : `${meta.entity}${action}保存失败` }
  }
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」（${rowLabel(updated)}）` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
