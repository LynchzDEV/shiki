import type { Draft } from './chat-drafts'
import { pathsFromUriList, uploadChatFile } from './shared'
import { attachmentChip, attachmentKind, type AttachmentChip, type AttachmentKind } from './attachments'

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const composer = $('composer')
const message = $('message') as HTMLTextAreaElement
const tray = $('attach-tray')
const toast = (text: string): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail: text })) }
const hasFiles = (transfer: DataTransfer | null): boolean => !!transfer && (transfer.types.includes('Files') || transfer.types.includes('text/uri-list'))
const fileCount = (count: number): string => `${count} file${count === 1 ? '' : 's'}`

const attachments: AttachmentChip[] = []

function paintTray(): void {
  tray.replaceChildren(...attachments.map(entry => entry.chip))
  const hasAttachments = attachments.length > 0
  tray.hidden = !hasAttachments
  message.required = !hasAttachments
  composer.classList.toggle('has-tray', hasAttachments)
}

function detach(entry: AttachmentChip): void {
  if (entry.url !== null) URL.revokeObjectURL(entry.url)
  attachments.splice(attachments.indexOf(entry), 1)
  paintTray()
}

function addChip(path: string, file: File | null, kind?: AttachmentKind): void {
  const entry = attachmentChip(path, file, kind)
  entry.chip.querySelector('.attach-remove')?.addEventListener('click', () => detach(entry))
  attachments.push(entry)
}

function openDraft(): string {
  const ask = { key: '' }
  dispatchEvent(new CustomEvent('quiet:draft-key', { detail: ask }))
  return ask.key
}

function handOver(key: string, paths: string[], uploaded: File[]): void {
  const draft: Draft = {
    text: '',
    attachments: paths.map((path, index) => ({ path, kind: attachmentKind(path, uploaded[index] ?? null) })),
  }
  dispatchEvent(new CustomEvent('quiet:draft-append', { detail: { key, draft } }))
  toast(`Added ${fileCount(paths.length)} to the chat you left`)
}

async function attach(files: File[], dropped: string[]): Promise<void> {
  if (files.length === 0 && dropped.length === 0) { toast('Nothing to add'); return }
  const key = openDraft()
  let paths = dropped
  let uploaded = false
  if (paths.length === 0) {
    toast(`Adding ${fileCount(files.length)}…`)
    try { paths = await Promise.all(files.map(uploadChatFile)); uploaded = true }
    catch (error) { toast(error instanceof Error ? error.message : 'Upload failed'); return }
  }
  if (openDraft() !== key) { handOver(key, paths, uploaded ? files : []); return }
  message.focus()
  paths.forEach((path, index) => addChip(path, uploaded ? files[index] ?? null : null))
  paintTray()
  toast(`Added ${fileCount(paths.length)}`)
}

for (const cleared of ['quiet:message-sent', 'quiet:message-clear']) addEventListener(cleared, () => {
  for (const entry of [...attachments]) detach(entry)
})

addEventListener('quiet:collect-attachments', (event) => {
  const draft = (event as CustomEvent<Draft>).detail
  draft.attachments.push(...attachments.map(({ path, kind }) => ({ path, kind })))
})

addEventListener('quiet:message-restore', (event) => {
  const draft = (event as CustomEvent<Draft>).detail
  message.value = draft.text
  for (const { path, kind } of draft.attachments) addChip(path, null, kind)
  paintTray()
  message.dispatchEvent(new Event('input', { bubbles: true }))
})

const GROUP_NO_FILES = 'Group chats can’t take images yet.'
const inGroup = (): boolean => document.body.dataset.chatGroup !== undefined

message.addEventListener('paste', (event) => {
  const files = Array.from(event.clipboardData?.files ?? [])
  if (files.length === 0) return
  event.preventDefault()
  if (inGroup()) { toast(GROUP_NO_FILES); return }
  void attach(files, [])
})
const attachInput = $('attach-input') as HTMLInputElement
$('attach-files').addEventListener('click', () => attachInput.click())
attachInput.addEventListener('change', () => {
  const files = Array.from(attachInput.files ?? [])
  attachInput.value = ''
  if (inGroup()) { toast(GROUP_NO_FILES); return }
  void attach(files, [])
})
composer.addEventListener('dragover', (event) => {
  if (!hasFiles(event.dataTransfer) || inGroup()) return
  event.preventDefault()
  composer.dataset.drop = 'true'
})
composer.addEventListener('dragleave', (event) => { if (!composer.contains(event.relatedTarget as Node | null)) delete composer.dataset.drop })
composer.addEventListener('drop', (event) => {
  if (!hasFiles(event.dataTransfer)) return
  event.preventDefault()
  if (inGroup()) { toast(GROUP_NO_FILES); return }
  delete composer.dataset.drop
  void attach(Array.from(event.dataTransfer?.files ?? []), pathsFromUriList(event.dataTransfer?.getData('text/uri-list') ?? ''))
})
