import type { AgentFamily } from '../../shared/types'

export const RUNTIME_OPTIONS: Array<{ value: AgentFamily; label: string }> = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'gemini', label: 'Gemini CLI' },
  { value: 'kimi', label: 'Kimi (Fireworks)' },
  { value: 'hermes', label: 'Custom CLI' }
]

export const RUNTIME_ENV: Partial<Record<AgentFamily, string>> = {
  codex: 'OPENAI_API_KEY',
  kimi: 'FIREWORKS_API_KEY',
  gemini: 'GEMINI_API_KEY',
  hermes: 'MECHBAY_HERMES_API_KEY'
}
