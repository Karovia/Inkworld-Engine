export class InkWorldError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'InkWorldError'
    this.code = code
  }
}

/**
 * 生成枚举参数的错误。全局约束要求报错必须列出全部合法取值，
 * 否则调用方（通常是 AI agent）只会原样重试同一个错误值。
 */
export function enumError(
  field: string,
  allowed: readonly string[],
  received: unknown,
  hint: string,
): InkWorldError {
  const shown = typeof received === 'string' ? JSON.stringify(received) : String(received)
  return new InkWorldError(
    `\`${field}\` 只接受 ${allowed.join(' / ')}，你传的是 ${shown}。${hint}`,
    'INVALID_ENUM',
  )
}
