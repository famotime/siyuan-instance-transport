/**
 * SQL 字面量转义工具
 *
 * 思源内核 `/api/query/sql` 不支持参数化查询，所有拼入语句的字符串值必须
 * 对单引号做成对转义（`'` → `''`），否则含特殊字符的用户输入（如目标保存路径、
 * 文档标题）会产生错误查询乃至注入到目标实例。
 */
export function escapeSqlLiteral(value: string | undefined | null): string {
  return (value ?? '').replace(/'/g, "''")
}
