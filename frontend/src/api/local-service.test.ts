// @ts-nocheck
/**
 * 登记确认与交接流转的关键链路断言：
 * - 写盘失败不留暂存记录，查询与刷新后结果一致
 * - 另一标签页的写入对本页可见，本页保存不覆盖对方数据
 * - 同一笔登记重复提交按原记录办理，不重复新增
 * - 重复办理同一动作返回已保存的回执，交接确认可核对登记编号
 * - 流转后补确认原节点，样品当前去向仍是最新节点
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntry, listEntries, runAction } from '@/api/local-service'
import { listRows, saveRows, storageKey } from '@/data/local-store'

function persisted() {
  return JSON.parse(window.localStorage.getItem(storageKey()) ?? '{}')
}

function mockQuotaExceeded() {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('quota exceeded', 'QuotaExceededError')
  })
}

beforeEach(() => {
  window.localStorage.clear()
  // 触发一次读取，让空存储重新播种示例数据
  listRows('trace')
})

describe('写盘失败（如存储空间不足）', () => {
  it('登记失败时不留下未保存的暂存记录', () => {
    const before = listEntries('trace').total
    mockQuotaExceeded()
    const result = createEntry('trace', {
      样品编号: 'S-2',
      流转节点: '制样台',
      当前状态: '在制',
      登记编号: 'TRAC-S2-01',
    })
    vi.restoreAllMocks()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('未保存')
    // 查询入口看不到暂存行，和刷新后的持久结果一致
    expect(listEntries('trace').total).toBe(before)
    expect(listEntries('trace', { 样品编号: 'S-2' }).total).toBe(0)
    expect((persisted().trace ?? []).length).toBe(before)
  })

  it('交接确认写盘失败时保持原状态，不算已接收', () => {
    const target = listRows('handover')[0]
    expect(target.status).toBe('草稿')
    mockQuotaExceeded()
    const result = runAction('handover', Number(target.id), '确认交接')
    vi.restoreAllMocks()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('未保存')
    const after = listRows('handover')[0]
    expect(after.status).toBe('草稿')
    expect(after.pending).toBe(true)
  })

  it('saveRows 写盘失败直接抛错且不更新可读状态', () => {
    const rows = listRows('waste')
    mockQuotaExceeded()
    expect(() =>
      saveRows('waste', [...rows, { id: 999, status: '草稿', pending: true, abnormal: false }]),
    ).toThrow('未保存')
    vi.restoreAllMocks()
    expect(listRows('waste')).toHaveLength(rows.length)
  })
})

describe('多标签页一致性', () => {
  it('另一标签页写入后，本页重新查询立即可见', () => {
    const data = persisted()
    data.handover.push({
      id: 900,
      status: '待确认',
      pending: true,
      abnormal: false,
      交班人员: '甲',
      接班人员: '乙',
      待检样品: 'S-2',
      登记编号: 'HAND-0900',
    })
    window.localStorage.setItem(storageKey(), JSON.stringify(data))
    expect(listRows('handover').some((row) => row['登记编号'] === 'HAND-0900')).toBe(true)
  })

  it('本页保存其它模块时不覆盖另一标签页刚写入的数据', () => {
    const data = persisted()
    data.handover.push({
      id: 901,
      status: '待确认',
      pending: true,
      abnormal: false,
      交班人员: '甲',
      接班人员: '乙',
      待检样品: 'S-2',
      登记编号: 'HAND-0901',
    })
    window.localStorage.setItem(storageKey(), JSON.stringify(data))
    saveRows('trace', listRows('trace'))
    expect(listRows('handover').some((row) => row['登记编号'] === 'HAND-0901')).toBe(true)
  })

  it('另一标签页已办到下一节点的流转，本页重开能看到回执', () => {
    createEntry('trace', { 样品编号: 'S-2', 流转节点: '制样台', 当前状态: '在制', 登记编号: 'TRAC-S2-01' })
    // 另一标签页直接把这笔登记办到已确认
    const data = persisted()
    const row = data.trace.find((item) => item['登记编号'] === 'TRAC-S2-01')
    row.status = '已确认'
    row.pending = false
    window.localStorage.setItem(storageKey(), JSON.stringify(data))
    // 本页重开查询：看到已完成的流转回执
    const found = listEntries('trace', { 登记编号: 'TRAC-S2-01' })
    expect(found.total).toBe(1)
    expect(found.items[0].status).toBe('已确认')
    // 重复办理返回原回执，不重复落盘
    const again = runAction('trace', Number(row.id), '记录追溯')
    expect(again.ok).toBe(true)
    expect(again.message).toContain('未重复办理')
    expect(again.message).toContain('TRAC-S2-01')
  })
})

describe('登记幂等', () => {
  it('同一笔登记重复提交按原记录办理，不重复新增', () => {
    const values = { 样品编号: 'S-2', 流转节点: '制样台', 当前状态: '在制', 登记编号: 'TRAC-S2-01' }
    expect(createEntry('trace', values).ok).toBe(true)
    const count = listEntries('trace').total
    const retry = createEntry('trace', values)
    expect(retry.ok).toBe(true)
    expect(retry.message).toContain('未重复新增')
    expect(retry.message).toContain('TRAC-S2-01')
    expect(listEntries('trace').total).toBe(count)
    // 必填业务字段相同、未填登记编号，也认作同一笔
    const noReg = createEntry('trace', { 样品编号: 'S-2', 流转节点: '制样台', 当前状态: '在制' })
    expect(noReg.ok).toBe(true)
    expect(noReg.message).toContain('未重复新增')
    expect(listEntries('trace').total).toBe(count)
  })

  it('合法的新节点可以正常登记', () => {
    createEntry('trace', { 样品编号: 'S-2', 流转节点: '制样台', 当前状态: '在制', 登记编号: 'TRAC-S2-01' })
    const count = listEntries('trace').total
    const next = createEntry('trace', { 样品编号: 'S-2', 流转节点: '检测台', 当前状态: '待检', 登记编号: 'TRAC-S2-02' })
    expect(next.ok).toBe(true)
    expect(next.message).not.toContain('未重复新增')
    expect(listEntries('trace').total).toBe(count + 1)
  })

  it('已撤回的原记录不占身份，可以重新登记同一节点', () => {
    createEntry('trace', { 样品编号: 'S-2', 流转节点: '制样台', 当前状态: '在制', 登记编号: 'TRAC-S2-01' })
    const row = listRows('trace').find((item) => item['登记编号'] === 'TRAC-S2-01')
    runAction('trace', Number(row.id), '撤回记录')
    const count = listEntries('trace').total
    const again = createEntry('trace', { 样品编号: 'S-2', 流转节点: '制样台', 当前状态: '在制', 登记编号: 'TRAC-S2-01' })
    expect(again.ok).toBe(true)
    expect(again.message).not.toContain('未重复新增')
    expect(listEntries('trace').total).toBe(count + 1)
  })
})

describe('交接确认回执', () => {
  it('确认交接的回执能核对实际保存的登记编号，重复确认返回原回执', () => {
    createEntry('handover', { 交班人员: '甲', 接班人员: '乙', 待检样品: 'S-2', 登记编号: 'HAND-S2-01' })
    const row = listRows('handover').find((item) => item['登记编号'] === 'HAND-S2-01')
    const first = runAction('handover', Number(row.id), '确认交接')
    expect(first.ok).toBe(true)
    expect(first.message).toContain('已确认')
    expect(first.message).toContain('HAND-S2-01')
    const again = runAction('handover', Number(row.id), '确认交接')
    expect(again.ok).toBe(true)
    expect(again.message).toContain('HAND-S2-01')
    expect(again.message).toContain('未重复办理')
    expect(listRows('handover').filter((item) => item['登记编号'] === 'HAND-S2-01')).toHaveLength(1)
    expect(listRows('handover').find((item) => item['登记编号'] === 'HAND-S2-01').status).toBe('已确认')
  })
})

describe('流转后的补确认', () => {
  it('补确认原交接号后，样品当前去向仍是最新节点', () => {
    // S-2 到制样台的登记已保存，送到检测台的下一节点也已保存
    createEntry('trace', { 样品编号: 'S-2', 流转节点: '制样台', 当前状态: '在制', 登记编号: 'TRAC-S2-01' })
    createEntry('trace', { 样品编号: 'S-2', 流转节点: '检测台', 当前状态: '待检', 登记编号: 'TRAC-S2-02' })
    createEntry('handover', { 交班人员: '甲', 接班人员: '乙', 待检样品: 'S-2', 登记编号: 'HAND-S2-01' })
    for (const row of listRows('trace').filter((item) => item['样品编号'] === 'S-2')) {
      expect(runAction('trace', Number(row.id), '记录追溯').ok).toBe(true)
    }
    // 原当班人回到制样台的交接号补确认：允许依据原登记补记
    const handover = listRows('handover').find((item) => item['登记编号'] === 'HAND-S2-01')
    const late = runAction('handover', Number(handover.id), '确认交接')
    expect(late.ok).toBe(true)
    expect(late.message).toContain('HAND-S2-01')
    // 原当班人能查出自己签收过的交接
    expect(listEntries('handover', { 接班人员: '乙' }).total).toBeGreaterThan(0)
    // 样品的当前去向仍是最新节点：检测台
    const confirmed = listRows('trace').filter((item) => item['样品编号'] === 'S-2' && item.status === '已确认')
    expect(confirmed[confirmed.length - 1]['流转节点']).toBe('检测台')
  })
})
