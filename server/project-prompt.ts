import { basename } from 'node:path'
import type { ResolvedBot, Role } from './bots'
import { effectiveProjects, effectiveTools, type Policy } from './tool-policy'

export type TurnProject = { name: string; description: string; repos: string[] }

const PROJECTS_LEAD = "These are your projects. Work out which project and repo a message is about before you open or change files, and ask when it isn't clear. When you search, give the repo's folder as the path. When you talk to the person, name the project and repo, never the folder."
export const PROJECTS_FIRST = 'These projects come before the Project section above: work in these repos, even when they sit outside Chat home.'

export function turnProjects(bot: ResolvedBot, role: Role, policy: Policy): TurnProject[] {
  if (effectiveTools(bot, role, policy).read === 'off') return []
  const ids = effectiveProjects(bot, role, policy)
  return bot.projectDetails
    .filter(project => ids.includes(project.id) && project.repos.length > 0)
    .map(({ name, description, repos }) => ({ name, description, repos }))
}

export function projectsBlock(projects: TurnProject[]): string {
  if (projects.length === 0) return ''
  const lines = projects.flatMap(project => [
    project.description === '' ? `- ${project.name}` : `- ${project.name}: ${project.description}`,
    ...project.repos.map(repo => `  - ${basename(repo)}: ${repo}`),
  ])
  return ['## Projects', PROJECTS_LEAD, ...lines].join('\n')
}

export const projectsSection = (projects: TurnProject[]): string => projects.length === 0 ? '' : `${projectsBlock(projects)}\n\n${PROJECTS_FIRST}`
