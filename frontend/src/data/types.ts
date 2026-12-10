/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

/** 记录行上的跨模块跳转链接：从本模块某字段取值，按目标模块字段过滤打开。 */
export type ModuleLink = {
  /** 链接文字 */
  label: string
  /** 目标模块 key */
  target: string
  /** 本模块取值字段 */
  sourceField: string
  /** 目标模块的过滤字段（作为查询参数带上） */
  targetField: string
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  links?: ModuleLink[]
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
  /** 幂等命中已保存记录时，返回原记录 id，便于页面定位原待办 */
  existingId?: number
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}
