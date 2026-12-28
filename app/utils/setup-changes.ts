import { formatDatabase, type EnvOverrides } from '#shared/utils/env-spec'
import { lineDiff, type DiffLine } from '#shared/utils/line-diff'
import { URL_MODES } from '~/utils/dashboard'

type Settings = Partial<EnvOverrides>

const ROWS: { label: string, key: keyof EnvOverrides, text: (settings: Settings) => string | null | undefined }[] = [
  { label: 'Boot commands', key: 'bootCommands', text: s => s.bootCommands?.trim() },
  { label: 'Dev server', key: 'devServer', text: s => s.devServer && `${s.devServer} on port ${s.previewPort}` },
  { label: 'PHP version', key: 'phpVersion', text: s => s.phpVersion },
  { label: 'Node version', key: 'nodeVersion', text: s => s.nodeVersion },
  { label: 'Package manager', key: 'packageManager', text: s => s.packageManager },
  { label: 'Database', key: 'database', text: s => s.database && formatDatabase(s.database) },
  { label: 'Persistent folders', key: 'sharedFolders', text: s => s.sharedFolders?.join('\n') },
  { label: 'Base URLs', key: 'urlMode', text: s => URL_MODES.find(mode => mode.value === s.urlMode)?.label },
]

// What the agent had to change in the settings the user tested.
export function setupChanges(tested: Settings, found: Settings): { label: string, lines: DiffLine[] }[] {
  return ROWS.filter(({ key }) => found[key] !== undefined)
    .map(({ label, text }) => ({ label, lines: lineDiff(text(tested) ?? '', text(found) ?? '').filter(line => line.type !== 'same') }))
    .filter(({ lines }) => lines.length)
}
