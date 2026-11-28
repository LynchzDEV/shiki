import { createProjectStore, type Project } from '../../server/projects'

export function seedProject(base: string, fields: { name: string; repos: string[]; description?: string; id?: string }): Promise<Project> {
  return createProjectStore(base).save({ id: fields.id ?? `proj-${crypto.randomUUID().slice(0, 8)}`, name: fields.name, description: fields.description ?? '', repos: fields.repos })
}
