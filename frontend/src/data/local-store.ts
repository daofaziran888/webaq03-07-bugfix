import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'lab-analysis-desk:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function storageAvailable(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.localStorage
  } catch {
    return false
  }
}

// 没有 localStorage 的环境（如 SSR）退回内存态，只保证单次运行内一致。
let memoryFallback: Record<string, EntryRow[]> | null = null

// 每次读取都以 localStorage 里的落盘数据为准：
// - 其它标签页刚写入的记录，本页重新查询就能看到；
// - 写盘失败的登记不会留在内存里冒充已保存，刷新前后查询结果一致。
function readPersisted(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (!storageAvailable()) {
    if (memoryFallback === null) {
      memoryFallback = fallback
    }
    return memoryFallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    } catch {
      // 播种写不进去（如空间不足）也先返回示例数据，不影响只读查询
    }
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    } catch {
      // 同上，恢复播种失败不阻断读取
    }
    return fallback
  }
}

export function allRows(): Record<string, EntryRow[]> {
  return readPersisted()
}

export function listRows(key: string): EntryRow[] {
  return readPersisted()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  // 先读出其它标签页已经落盘的最新数据再合并本模块的改动，
  // 避免拿着旧的内存快照把别人刚保存的记录整体覆盖掉。
  const next = { ...readPersisted(), [key]: rows }
  if (storageAvailable()) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      // 写盘失败（如存储空间不足）：直接抛错，内存里不留未保存的暂存记录
      throw new Error('本地存储写入失败，本次修改未保存，请释放存储空间后重试')
    }
    return
  }
  memoryFallback = next
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}
