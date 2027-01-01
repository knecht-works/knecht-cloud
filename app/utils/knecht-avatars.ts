const DEFAULT_AVATAR = '/mascot/knecht-avatar.svg'

// Dropping an image into app/assets/knechte adds an avatar, its file name is the stored id.
// The picker has rows of 4 or 8: with the default, keep the total a multiple of 8 so the last row is full.
const files = import.meta.glob<string>('~/assets/knechte/*.{svg,png,webp,avif,jpg}', { eager: true, query: '?url&no-inline', import: 'default' })

const AVATARS = new Map(Object.entries(files).map(([path, url]) => [/([^/]+)\.\w+$/.exec(path)![1]!, url]))

// Shown first in the picker, the others follow by name.
const FAVORITES = [
  'breitkopf', 'bullauge', 'equalizer', 'gentleman', 'eimer', 'ofen', 'kuppel', 'kugel',
  'helm', 'keil', 'dose', 'blechmann', 'automat', 'flimmerkiste', 'tresor', 'uboot',
]

export const KNECHT_AVATARS: (string | null)[] = [null, ...new Set([...FAVORITES.filter(name => AVATARS.has(name)), ...AVATARS.keys()])]

export function knechtAvatarUrl(avatar: string | null): string {
  return (avatar && AVATARS.get(avatar)) || DEFAULT_AVATAR
}
