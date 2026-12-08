import type { Ecosystem } from '@knecht-works/bote'

export interface Framework {
  id: string
  label: string
  color?: string
  composer?: string[]
  npm?: string[]
  /** Set where the site's base URL lives in the database, so env variables cannot move it. */
  urlMode?: 'rewrite'
}

// Detection takes the first entry whose package the repo requires, so a CMS sits
// above the framework it is built on. Entries without packages only label a ddev type.
export const FRAMEWORKS: Framework[] = [
  { id: 'craftcms', label: 'Craft CMS', color: 'var(--brand-craft)', composer: ['craftcms/cms'] },
  { id: 'statamic', label: 'Statamic', color: 'var(--brand-statamic)', composer: ['statamic/cms'] },
  { id: 'kirby', label: 'Kirby', color: 'var(--brand-kirby)', composer: ['getkirby/cms'] },
  { id: 'typo3', label: 'TYPO3', color: 'var(--brand-typo3)', composer: ['typo3/cms-core'] },
  { id: 'shopware6', label: 'Shopware', color: 'var(--brand-shopware)', composer: ['shopware/core'], urlMode: 'rewrite' },
  { id: 'magento2', label: 'Magento', color: 'var(--brand-magento)', composer: ['magento/product-community-edition', 'magento/framework'], urlMode: 'rewrite' },
  { id: 'drupal', label: 'Drupal', color: 'var(--brand-drupal)', composer: ['drupal/core', 'drupal/core-recommended'] },
  { id: 'wordpress', label: 'WordPress', color: 'var(--brand-wordpress)', composer: ['roots/wordpress', 'johnpbloch/wordpress-core'], urlMode: 'rewrite' },
  { id: 'silverstripe', label: 'SilverStripe', color: 'var(--brand-silverstripe)', composer: ['silverstripe/framework'] },
  { id: 'laravel', label: 'Laravel', color: 'var(--brand-laravel)', composer: ['laravel/framework'] },
  { id: 'nuxt', label: 'Nuxt', color: 'var(--brand-nuxt)', npm: ['nuxt'] },
  { id: 'next', label: 'Next.js', color: 'var(--brand-nextjs)', npm: ['next'] },
  { id: 'vue', label: 'Vue', color: 'var(--brand-vue)', npm: ['vue'] },
  { id: 'magento', label: 'Magento', color: 'var(--brand-magento)', urlMode: 'rewrite' },
  { id: 'backdrop', label: 'Backdrop', color: 'var(--brand-backdrop)' },
  { id: 'php', label: 'PHP' },
]

export function frameworkUrlMode(id: string | null | undefined): 'env' | 'rewrite' {
  return FRAMEWORKS.find(f => f.id === id)?.urlMode ?? 'env'
}

// The ecosystem that runs in production: an npm vulnerability in a PHP site's build tooling never reaches the live app.
export function frameworkEcosystem(id: string | null | undefined): Ecosystem | null {
  const framework = id ? FRAMEWORKS.find(f => f.id === id) : undefined
  if (!framework) return null
  return framework.npm ? 'npm' : 'Packagist'
}
