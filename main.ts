import { App, FileView, Notice, Plugin, PluginSettingTab, Setting, TFile } from 'obsidian'
import type { SettingDefinitionControl } from 'obsidian'

type Format = 'svg' | 'png'
type Background = 'transparent' | 'light' | 'dark'
type Preferences = Record<Format, boolean> & { background: Background }

const formats = ['svg', 'png'] as const
const backgroundOptions = { transparent: 'Transparent', light: 'Light', dark: 'Dark' }
const settingsDescription = 'Requires the tldraw plugin. Exports the current page when an open drawing saves.'

// The installed tldraw plugin owns the editor. Keep the unofficial interface small.
interface DrawingEditor {
  isDisposed?: boolean
  getContainer(): HTMLElement
  getCurrentPageId(): string
  getCurrentPageShapeIds(): ReadonlySet<string>
  toImage(ids: string[], options: { format: Format; background: boolean; darkMode?: boolean }): Promise<{ blob: Blob }>
}

type LoadedPluginRegistry = {
  plugins?: { getPlugin?(id: string): { currTldrawEditor?: unknown } | undefined }
}

function getFocusedEditor(app: App): DrawingEditor | undefined {
  const editor = (app as App & LoadedPluginRegistry).plugins?.getPlugin?.('tldraw')?.currTldrawEditor
  if (typeof editor !== 'object' || !editor) return
  const candidate = editor as Partial<DrawingEditor>
  if (
    candidate.isDisposed ||
    typeof candidate.getContainer !== 'function' ||
    typeof candidate.getCurrentPageId !== 'function' ||
    typeof candidate.getCurrentPageShapeIds !== 'function' ||
    typeof candidate.toImage !== 'function'
  ) return

  return candidate as DrawingEditor
}

type OpenDrawing = {
  editor: DrawingEditor
  view: FileView
}

type RememberedDrawing = {
  editor: WeakRef<DrawingEditor>
  view: WeakRef<FileView>
}

function isOpenDrawing(file: TFile, { editor, view }: OpenDrawing): boolean {
  if (view.file !== file || editor.isDisposed) return false
  const container = editor.getContainer()
  return container.isConnected && view.contentEl.contains(container)
}

type Job = OpenDrawing & {
  sourcePath: string
  page: string
}

export default class DrawingImageExport extends Plugin {
  settings: Preferences = { svg: false, png: false, background: 'transparent' }
  private readonly openDrawings = new WeakMap<TFile, RememberedDrawing>()
  private readonly pending = new Map<TFile, Job>()
  private readonly exporting = new Set<TFile>()
  private unloaded = false

  async onload() {
    const saved = (await this.loadData()) as Partial<Preferences> | null
    this.settings = {
      svg: saved?.svg === true,
      png: saved?.png === true,
      background: isBackground(saved?.background) ? saved.background : 'transparent',
    }
    this.addSettingTab(new ExportSettings(this.app, this))
    this.watchEditorFocus()
    this.registerEvent(this.app.vault.on('modify', (entry) => {
      if (
        (this.settings.svg || this.settings.png) &&
        entry instanceof TFile && (entry.extension === 'md' || entry.extension === 'tldr')
      ) {
        const drawing = this.findOpenDrawing(entry)
        if (drawing) this.queue(entry, drawing)
      }
    }))
  }

  onunload() {
    this.unloaded = true
    this.pending.clear()
  }

  private watchEditorFocus() {
    const { workspace } = this.app
    const remember = () => this.rememberFocusedDrawing()
    const documents = new Set<Document>()
    const attach = (doc: Document) => {
      if (documents.has(doc)) return
      documents.add(doc)
      // Capture the editor before tldraw clears its reference on a click away.
      doc.addEventListener('pointerdown', remember, true)
      doc.addEventListener('keydown', remember, true)
      doc.addEventListener('focusin', remember)
    }
    const detach = (doc: Document) => {
      documents.delete(doc)
      doc.removeEventListener('pointerdown', remember, true)
      doc.removeEventListener('keydown', remember, true)
      doc.removeEventListener('focusin', remember)
    }
    attach(workspace.containerEl.ownerDocument)
    workspace.iterateAllLeaves((leaf) => attach(leaf.view.containerEl.ownerDocument))
    this.registerEvent(workspace.on('window-open', (_, win) => attach(win.document)))
    this.registerEvent(workspace.on('window-close', (_, win) => detach(win.document)))
    this.registerEvent(workspace.on('active-leaf-change', remember))
    this.register(() => {
      for (const doc of documents) detach(doc)
    })
    remember()
  }

  private rememberFocusedDrawing() {
    const editor = getFocusedEditor(this.app)
    if (!editor) return
    const container = editor.getContainer()
    if (!container.isConnected) return
    this.app.workspace.iterateAllLeaves(({ view }) => {
      if (view instanceof FileView && view.file && view.getViewType() === 'tldraw-view' &&
          view.contentEl.contains(container)) {
        const previous = this.openDrawings.get(view.file)
        if (previous?.editor.deref() !== editor || previous.view.deref() !== view) {
          this.openDrawings.set(view.file, { editor: new WeakRef(editor), view: new WeakRef(view) })
        }
      }
    })
  }

  private findOpenDrawing(file: TFile): OpenDrawing | undefined {
    this.rememberFocusedDrawing()
    const remembered = this.openDrawings.get(file)
    const editor = remembered?.editor.deref()
    const view = remembered?.view.deref()
    if (editor && view && isOpenDrawing(file, { editor, view })) return { editor, view }
    this.openDrawings.delete(file)
  }

  private queue(file: TFile, drawing: OpenDrawing) {
    this.pending.set(file, {
      ...drawing,
      sourcePath: file.path,
      page: drawing.editor.getCurrentPageId(),
    })
    if (!this.exporting.has(file)) void this.drain(file)
  }

  private async drain(file: TFile) {
    this.exporting.add(file)
    try {
      let job: Job | undefined
      while ((job = this.pending.get(file))) {
        this.pending.delete(file)
        await this.exportPage(file, job)
      }
    } finally {
      this.exporting.delete(file)
    }
  }

  private async exportPage(file: TFile, job: Job) {
    const { editor, sourcePath, page } = job
    const isCurrent = () =>
      !this.unloaded &&
      !this.pending.has(file) &&
      this.app.vault.getFileByPath(sourcePath) === file &&
      isOpenDrawing(file, job) &&
      editor.getCurrentPageId() === page

    for (const format of formats) {
      if (!this.settings[format]) continue
      if (!isCurrent()) return
      const path = `${sourcePath}.${format}`
      try {
        const ids = [...editor.getCurrentPageShapeIds()]
        const background = this.settings.background
        const blob = ids.length
          ? (await editor.toImage(ids, {
            format,
            background: background !== 'transparent',
            ...(background === 'transparent' ? {} : { darkMode: background === 'dark' }),
          })).blob
          : await blankImage(format, background)
        const contents = await blob.arrayBuffer()
        // Keep existing export checksums available after the plugin ID rename.
        const key = `drawing-image-export:export:${path}`
        const nextHash = await hash(contents)
        const { vault } = this.app
        const existing = vault.getAbstractFileByPath(path)
        if (existing) {
          const previousHash: unknown = this.app.loadLocalStorage(key)
          if (typeof previousHash !== 'string' || !(existing instanceof TFile) ||
              await hash(await vault.readBinary(existing)) !== previousHash) {
            new Notice(`${this.manifest.name} skipped "${path}" because that file already exists.`)
            continue
          }
          if (previousHash === nextHash || !isCurrent()) continue
          await vault.modifyBinary(existing, contents)
        } else {
          if (!isCurrent()) continue
          await vault.createBinary(path, contents)
        }
        this.app.saveLocalStorage(key, nextHash)
      } catch (error) {
        if (!this.unloaded) {
          console.error(`${this.manifest.name} failed`, path, error)
          new Notice(`Could not export "${path}".`)
        }
      }
    }
  }
}

class ExportSettings extends PluginSettingTab {
  constructor(app: App, private readonly companion: DrawingImageExport) {
    super(app, companion)
  }

  private readonly exportControls: SettingDefinitionControl<Format>[] = formats.map((format) => ({
    name: `Auto-export ${format.toUpperCase()}`,
    desc: `Save a ${format.toUpperCase()} beside the editable drawing.`,
    control: { type: 'toggle', key: format },
  }))

  private readonly backgroundControl: SettingDefinitionControl<'background'> = {
    name: 'Export background',
    desc: 'Choose the background included in exported images.',
    control: {
      type: 'dropdown',
      key: 'background',
      options: backgroundOptions,
      defaultValue: 'transparent',
    },
  }

  override getSettingDefinitions() {
    return [
      { name: 'Drawing export', desc: settingsDescription, searchable: false },
      ...this.exportControls,
      this.backgroundControl,
    ]
  }

  // Obsidian versions before 1.13 use this instead of the definitions above.
  override display() {
    this.containerEl.empty()
    this.containerEl.createEl('p', { text: settingsDescription })
    for (const { name, desc, control: { key } } of this.exportControls) {
      new Setting(this.containerEl)
        .setName(name)
        .setDesc(desc ?? '')
        .addToggle((toggle) => toggle
          .setValue(this.companion.settings[key])
          .onChange(async (enabled) => {
            this.companion.settings[key] = enabled
            await this.companion.saveData(this.companion.settings)
          }))
    }
    new Setting(this.containerEl)
      .setName(this.backgroundControl.name)
      .setDesc(this.backgroundControl.desc ?? '')
      .addDropdown((dropdown) => dropdown
        .addOptions(backgroundOptions)
        .setValue(this.companion.settings.background)
        .onChange(async (background) => {
          if (!isBackground(background)) return
          this.companion.settings.background = background
          await this.companion.saveData(this.companion.settings)
        }))
  }
}

function isBackground(value: unknown): value is Background {
  return value === 'transparent' || value === 'light' || value === 'dark'
}

async function hash(contents: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', contents))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function blankImage(format: Format, background: Background): Promise<Blob> {
  const color = background === 'light' ? '#f9fafb' : background === 'dark' ? 'hsl(240, 5%, 6.5%)' : undefined
  if (format === 'svg') {
    const rect = color ? `<rect width="1" height="1" fill="${color}"/>` : ''
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1">${rect}</svg>`
    return Promise.resolve(new Blob([svg], { type: 'image/svg+xml' }))
  }
  const canvas = createEl('canvas')
  canvas.width = canvas.height = 1
  if (color) {
    const context = canvas.getContext('2d')
    if (context) {
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
    }
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Could not create a blank PNG.'))
    }, 'image/png')
  })
}
