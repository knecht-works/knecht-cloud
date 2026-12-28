import { describe, expect, it } from 'vitest'
import { setupChanges } from '~/utils/setup-changes'

describe('what the setup changed', () => {
  const tested = { bootCommands: 'composer install\nnpm run build', devServer: 'npm run dev', previewPort: 5173, urlMode: 'env' as const }

  it('is nothing when the agent wrote down what the user had, or left it out', () => {
    expect(setupChanges(tested, { bootCommands: 'composer install\nnpm run build\n', devServer: 'npm run dev', previewPort: 5173 })).toEqual([])
    expect(setupChanges(tested, {})).toEqual([])
  })

  it('names only the commands that came or went', () => {
    expect(setupChanges(tested, { bootCommands: 'composer install\nnpm install\nnpm run build', urlMode: 'rewrite' })).toEqual([
      { label: 'Boot commands', lines: [{ type: 'added', text: 'npm install' }] },
      { label: 'Base URLs', lines: [{ type: 'removed', text: 'From env' }, { type: 'added', text: 'In database' }] },
    ])
  })

  it('shows a dev server that was turned off, and one on another port', () => {
    const before = { type: 'removed', text: 'npm run dev on port 5173' }
    expect(setupChanges(tested, { devServer: null, previewPort: null })).toEqual([{ label: 'Dev server', lines: [before] }])
    expect(setupChanges(tested, { devServer: 'npm run dev', previewPort: 3000 })).toEqual([{ label: 'Dev server', lines: [before, { type: 'added', text: 'npm run dev on port 3000' }] }])
  })
})
