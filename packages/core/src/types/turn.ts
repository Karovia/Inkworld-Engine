export const TURN_ROLES = ['player', 'narrator'] as const
export type TurnRole = (typeof TURN_ROLES)[number]

export interface Turn {
  id: number
  /** 会话内递增序号，是一切记忆的溯源锚点 */
  seq: number
  role: TurnRole
  /** narrator 轮次里实际说话的角色名；player 轮次为 null */
  speaker: string | null
  content: string
  tokenCount: number
}
