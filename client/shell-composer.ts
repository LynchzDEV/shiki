import { pathsFromUriList, shellQuote, uploadChatFile } from './shared'
import { attachmentChip, attachmentKind, type AttachmentChip } from './attachments'

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const composer = $('composer')
const message = $('message') as HTMLTextAreaElement
const tray = $('attach-tray')
const toast = (text: string): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail: text })) }
const hasFiles = (transfer: DataTransfer | null): boolean => !!transfer && (transfer.types.includes('Files') || transfer.types.includes('text/uri-list'))
const fileCount = (count: number): string => `${count} file${count === 1 ? '' : 's'}`

type Attachment = AttachmentChip
const attachments: Attachment[] = []

function paintTray(): void {
  tray.replaceChildren(...attachments.map(entry => entry.chip))
  tray.hidden = attachments.length === 0
  composer.classList.toggle('has-tray', attachments.length > 0)
}

function detach(entry: Attachment, removeFromMessage: boolean): void {
  if (removeFromMessage) message.value = message.value.replace(entry.token, '')
  if (entry.url !== null) URL.revokeObjectURL(entry.url)
  attachments.splice(attachments.indexOf(entry), 1)
  paintTray()
}

function attachChips(paths: string[], files: File[]): void {
  paths.forEach((path, index) => {
    const entry = attachmentChip(path, files[index] ?? null, shellQuote)
    entry.chip.querySelector('.attach-remove')?.addEventListener('click', () => {
      detach(entry, true)
      message.dispatchEvent(new Event('input', { bubbles: true }))
    })
    attachments.push(entry)
  })
  paintTray()
}

function openDraft(): string {
  const ask = { key: '' }
  dispatchEvent(new CustomEvent('quiet:draft-key', { detail: ask }))
  return ask.key
}

function handOver(key: string, paths: string[], files: File[]): void {
  const images = paths.filter((path, index) => attachmentKind(path, files[index] ?? null) === 'image')
  dispatchEvent(new CustomEvent('quiet:draft-append', { detail: { key, draft: { text: `${paths.map(shellQuote).join(' ')} `, images } } }))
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
  message.setRangeText(`${paths.map(shellQuote).join(' ')} `, message.selectionStart, message.selectionEnd, 'end')
  attachChips(paths, uploaded ? files : [])
  message.dispatchEvent(new Event('input', { bubbles: true }))
  toast(`Added ${fileCount(paths.length)}`)
}

message.addEventListener('input', () => {
  const stale = attachments.filter(entry => !message.value.includes(entry.token))
  if (stale.length === 0) return
  for (const entry of stale) detach(entry, false)
})

for (const cleared of ['quiet:message-sent', 'quiet:message-clear']) addEventListener(cleared, () => {
  for (const entry of [...attachments]) detach(entry, false)
})

addEventListener('quiet:collect-images', (event) => {
  const detail = (event as CustomEvent<{ images: string[] }>).detail
  for (const entry of attachments) if (entry.kind === 'image') detail.images.push(entry.path)
})

addEventListener('quiet:message-restore', (event) => {
  const { text, images } = (event as CustomEvent<{ text: string; images: string[] }>).detail
  message.value = text
  attachChips(images, [])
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
