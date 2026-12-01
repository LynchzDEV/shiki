import { dirname } from 'node:path'

import { createBotStore, type Bot } from './bots'
import { createProjectStore, type Project } from './projects'
import type { SettingsApproval } from './settings-approvals'
import { repoSkillsDir } from './skill-install'

export const LIVE_ROWS_MAX = 40

export type LiveContextInput = {
  base: string
  home: string
  chatId: string
  since: number | null
  approvals: readonly SettingsApproval[]
  personName: (id: string) => Promise<string | null>
}

const HOW_TO_CHANGE = 'To change a bot’s powers, role sharing, Can ask list, time limits or AI, a project’s repos, or groups, call the same API or shiki command a person would. The server answers 202 and posts an Approve card in this chat; nothing changes until the owner clicks Approve. Never try to work around a card, and never give yourself or another bot more power any other way.'

const engineLabel = (engine: string): string => engine === 'glm' ? 'GLM' : `${engine.charAt(0).toUpperCase()}${engine.slice(1)}`

function capped(rows: string[]): string[] {
  return rows.length <= LIVE_ROWS_MAX ? rows : [...rows.slice(0, LIVE_ROWS_MAX), `- and ${rows.length - LIVE_ROWS_MAX} more`]
}

const projectRow = (project: Project): string => `- ${project.name} (${project.id}): ${project.repos.join(', ')}`
const botRow = (bot: Bot): string => `- ${bot.name} (${bot.id}): ${bot.kind}, ${engineLabel(bot.engine)} ${bot.model ?? 'default model'}`

async function answeredRows(input: LiveContextInput): Promise<string[]> {
  const recent = input.approvals.filter(approval => approval.chatId === input.chatId && (input.since === null || (approval.decidedAt ?? approval.createdAt) >= input.since))
  return Promise.all(recent.map(async approval => {
    if (approval.state === 'pending') return `- ${approval.title} (${approval.id}): waiting for the owner`
    const who = approval.decidedBy === undefined || approval.decidedBy === null ? null : await input.personName(approval.decidedBy)
    return `- ${approval.title} (${approval.id}): ${approval.state}${who === null ? '' : ` by ${who}`}${approval.error === undefined ? '' : ` (${approval.error})`}`
  }))
}

export async function liveContext(input: LiveContextInput): Promise<string> {
  const [projects, bots, answered] = await Promise.all([createProjectStore(input.base).list(), createBotStore(input.base).list(), answeredRows(input)])
  return [
    '## What you know about this Shikidan',
    `Shikidan clone: ${dirname(repoSkillsDir())}. Chat home: ${input.home}.`,
    `Projects (${projects.length}):`, ...capped(projects.map(projectRow)),
    `Bots (${bots.length}):`, ...capped(bots.map(botRow)),
    HOW_TO_CHANGE,
    ...(answered.length === 0 ? [] : ['Approvals since your last turn:', ...answered.slice(-10)]),
  ].join('\n')
}
