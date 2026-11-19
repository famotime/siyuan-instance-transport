import {
  describe,
  expect,
  it,
} from 'vitest'

import { escapeSqlLiteral } from '@/utils/sql'

describe('escapeSqlLiteral（SQL 字面量转义）', () => {
  it('单引号转义为成对单引号', () => {
    expect(escapeSqlLiteral("O'Brien")).toBe("O''Brien")
    expect(escapeSqlLiteral("it's a 'test'")).toBe("it''s a ''test''")
  })

  it('无单引号的原样返回', () => {
    expect(escapeSqlLiteral('T1')).toBe('T1')
    expect(escapeSqlLiteral('/接收目录')).toBe('/接收目录')
    expect(escapeSqlLiteral('')).toBe('')
  })

  it('空值与 undefined 归一化为空串', () => {
    expect(escapeSqlLiteral(null)).toBe('')
    expect(escapeSqlLiteral(undefined)).toBe('')
  })
})
