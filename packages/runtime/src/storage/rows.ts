export function toSqlBoolean(value: boolean): number {
  return value ? 1 : 0
}

export function fromSqlBoolean(value: unknown): boolean {
  return value === 1
}

export function toSqlJson(value: unknown): string {
  return JSON.stringify(value)
}

export function fromSqlJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || value === '') return fallback
  return JSON.parse(value) as T
}
