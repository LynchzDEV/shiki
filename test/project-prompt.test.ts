import { describe, expect, test } from 'bun:test'
import { SHIKIDAN_BOT, type ResolvedBot } from '../server/bots'
import { PROJECTS_FIRST, projectsBlock, projectsSection, turnProjects } from '../server/project-prompt'
import { DEFAULT_POLICY, type Policy } from '../server/tool-policy'

const KLANGTECH = { name: 'KlangTech', description: 'Call-center platform: API, Army admin, portal and back office.', repos: ['/home/u/kt/api', '/home/u/kt/klangtech-army'] }
const MONI = { name: 'MoNi', description: '', repos: ['/home/u/kt/klangtech-moni-human'] }

const BLOCK = `## Projects
These are your projects. Work out which project and repo a message is about before you open or change files, and ask when it isn't clear. When you search, give the repo's folder as the path. When you talk to the person, name the project and repo, never the folder.
- KlangTech: Call-center platform: API, Army admin, portal and back office.
  - api: /home/u/kt/api
  - klangtech-army: /home/u/kt/klangtech-army
- MoNi
  - klangtech-moni-human: /home/u/kt/klangtech-moni-human`

const bot = (tools: ResolvedBot['tools'], details: Array<{ id: string; repos: string[] }>): ResolvedBot => ({
  ...SHIKIDAN_BOT, id: 'reader', name: 'Reader', tools, preset: null,
  projects: details.map(detail => detail.id),
  projectDetails: details.map(detail => ({ id: detail.id, name: detail.id.toUpperCase(), description: '', repos: detail.repos })),
})

describe('projectsBlock', () => {
  test('projectsBlock lists each project with its repos', () => {
    expect(projectsBlock([KLANGTECH, MONI])).toBe(BLOCK)
  })

  test('projectsBlock is empty with no projects', () => {
    expect(projectsBlock([])).toBe('')
  })

  test('projectsSection ends with the line that the projects come first, after a blank line', () => {
    expect(projectsSection([KLANGTECH])).toBe(`${projectsBlock([KLANGTECH])}\n\n${PROJECTS_FIRST}`)
    expect(projectsSection([KLANGTECH])).toEndWith('\n\nThese projects come before the Project section above: work in these repos, even when they sit outside Chat home.')
    expect(projectsSection([])).toBe('')
  })
})

describe('turnProjects', () => {
  test('turnProjects gives nothing to a Talk only bot', () => {
    expect(turnProjects(bot({ read: false, edit: false, web: true }, [{ id: 'p1', repos: ['/home/u/a'] }]), 'admin', DEFAULT_POLICY)).toEqual([])
  })

  test('turnProjects leaves out a project whose repos are all gone', () => {
    const reader = bot({ read: true, edit: false, web: false }, [{ id: 'p1', repos: [] }, { id: 'p2', repos: ['/home/u/b'] }])
    expect(turnProjects(reader, 'admin', DEFAULT_POLICY)).toEqual([{ name: 'P2', description: '', repos: ['/home/u/b'] }])
  })

  test('a member role only sees the projects it may read', () => {
    const reader = bot({ read: true, edit: false, web: false }, [{ id: 'p1', repos: ['/home/u/a'] }, { id: 'p2', repos: ['/home/u/b'] }])
    const granted: Policy = { ...DEFAULT_POLICY, biz: { ...DEFAULT_POLICY.biz, readProjects: ['p1'] } }
    expect(turnProjects(reader, 'biz', granted).map(project => project.name)).toEqual(['P1'])
  })
})
