<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { useUserSession, useRoute, useCookie, navigateTo } from '#imports'
import { useMembers } from '~/composables/useMembers'
import { useKnechte } from '~/composables/useKnechte'
import { useProjects } from '~/composables/useProjects'
import { computed, ref, watch } from 'vue'
import { useDbImportToasts } from '~/composables/useDbImportToasts'
import { useSystemInfo } from '~/composables/useSystemInfo'
import KBgField from '~/components/KBgField.vue'
import KKnechtAvatar from '~/components/KKnechtAvatar.vue'
import KLogo from '~/components/KLogo.vue'
import KNavHighlight from '~/components/KNavHighlight.vue'
import KAppSearch from '~/components/KAppSearch.vue'
import KStatusDot from '~/components/KStatusDot.vue'
import KIconButton from '~/components/KIconButton.vue'
import KHostPressureNotices from '~/components/KHostPressureNotices.vue'
import KSidebarNotice from '~/components/KSidebarNotice.vue'
import { NuxtLink, UIcon, UTooltip, UAvatar, UDropdownMenu } from '#components'

const { user, clear } = useUserSession()
const { data: members } = useMembers()
const isOwner = computed(() => !!members.value.find(m => m.id === user.value?.id)?.isOwner)
const route = useRoute()

useDbImportToasts()

const collapsed = useCookie<boolean>('knecht-sidebar-collapsed', { default: () => false })
const mobileNavOpen = ref(false)
const searchOpen = ref(false)
watch(() => route.fullPath, () => {
  mobileNavOpen.value = false
})

const NAV = [
  { label: 'Projects', icon: 'i-lucide-box', to: '/projects', match: ['/', '/projects'] },
  { label: 'Workflows', icon: 'i-lucide-workflow', to: '/workflows', match: ['/workflows'] },
  { label: 'Knechte', icon: 'i-lucide-bot', to: '/knechte', match: ['/knechte'] },
  { label: 'Sessions', icon: 'i-lucide-play', to: '/sessions', match: ['/sessions'] },
]

function isActive(item: typeof NAV[number]) {
  return item.match.some(m => m === '/' ? route.path === '/' : route.path.startsWith(m))
}

interface SubNav {
  parent: string
  base: string
  name: string
  favicon?: string | null
  knecht?: { avatar: string | null }
  pages: { label: string, icon: string, path: string }[]
}

const { data: projects } = useProjects()
const { data: knechte } = useKnechte()
const subNav = computed<SubNav | null>(() => {
  const id = Number(route.params.id)
  if (route.path.startsWith('/projects/')) {
    const project = projects.value.find(p => p.id === id)
    return project
      ? {
          parent: '/projects',
          base: `/projects/${id}`,
          name: project.name,
          favicon: project.favicon,
          pages: [
            { label: 'Sessions', icon: 'i-lucide-messages-square', path: 'sessions' },
            { label: 'Health', icon: 'i-lucide-heart-pulse', path: 'health' },
            { label: 'Settings', icon: 'i-lucide-settings', path: 'settings' },
          ],
        }
      : null
  }
  if (route.path.startsWith('/knechte/')) {
    const knecht = knechte.value.find(k => k.id === id)
    return knecht
      ? {
          parent: '/knechte',
          base: `/knechte/${id}`,
          name: `@${knecht.name}`,
          knecht,
          pages: [{ label: 'Settings', icon: 'i-lucide-settings', path: 'settings' }],
        }
      : null
  }
  return null
})
const subItems = computed(() => {
  const nav = subNav.value
  if (!nav) return []
  return [
    { label: nav.name, icon: null, to: nav.base, active: route.path === nav.base },
    ...nav.pages.map((p) => {
      const to = `${nav.base}/${p.path}`
      return { label: p.label, icon: p.icon, to, active: route.path.startsWith(to) }
    }),
  ]
})

const initials = computed(() => {
  const base = user.value?.name || user.value?.login || '?'
  return base.split(/[\s-]+/).map(s => s[0]).slice(0, 2).join('').toUpperCase()
})

async function logout() {
  await clear()
  await navigateTo('/login')
}

const { data: system, status: systemStatus } = useSystemInfo()
const systemLine = computed(() => {
  if (systemStatus.value === 'pending' || systemStatus.value === 'idle') return { color: 'neutral' as const, text: 'Checking host…' }
  if (systemStatus.value === 'error') return { color: 'error' as const, text: 'Host unreachable' }
  if (!system.value?.ddevVersion) return { color: 'error' as const, text: 'ddev missing' }
  const n = system.value.hostContainers.length
  return { color: 'primary' as const, text: `${n} container${n === 1 ? '' : 's'} up` }
})

const userMenu: DropdownMenuItem[][] = [
  [{ type: 'label', slot: 'account' }],
  [
    { label: 'Settings', icon: 'i-lucide-settings-2', to: '/settings' },
    { label: 'System', icon: 'i-lucide-server', to: '/system', slot: 'system' },
  ],
  [{ label: 'Logout', icon: 'i-lucide-log-out', color: 'error', onSelect: logout }],
]

const updateTarget = computed(() =>
  system.value?.version.updateAvailable ? system.value.version.latest : null,
)
</script>

<template>
  <div class="relative flex h-screen flex-col overflow-hidden bg-base text-default lg:flex-row">
    <KBgField />

    <header class="relative z-20 flex h-13 flex-none items-center justify-between gap-3 border-b border-default bg-base px-4 lg:hidden">
      <div class="flex items-center gap-2">
        <KIconButton
          icon="i-lucide-menu"
          label="Open navigation"
          @click="mobileNavOpen = true"
        />
        <NuxtLink
          to="/projects"
          class="flex"
        >
          <KLogo :height="22" />
        </NuxtLink>
      </div>
      <KIconButton
        icon="i-lucide-search"
        label="Search"
        @click="searchOpen = true"
      />
    </header>

    <div
      v-if="mobileNavOpen"
      class="fixed inset-0 z-30 bg-black/60 lg:hidden"
      aria-hidden="true"
      @click="mobileNavOpen = false"
    />

    <aside
      class="fixed inset-y-0 left-0 z-40 flex h-full w-64 flex-none flex-col border-r border-default bg-base transition-[transform,width] duration-200 lg:static lg:z-20 lg:ml-[max(0px,calc((100vw-140rem)/2))] lg:translate-x-0 min-[2241px]:border-l"
      :class="[
        mobileNavOpen ? 'translate-x-0' : '-translate-x-full',
        collapsed ? 'lg:w-16' : 'lg:w-56',
      ]"
    >
      <div
        class="flex items-center border-b border-muted py-3"
        :class="collapsed ? 'justify-between px-4 lg:justify-center lg:px-2' : 'justify-between px-4'"
      >
        <NuxtLink
          to="/projects"
          class="flex"
          :class="collapsed ? 'lg:hidden' : ''"
        >
          <KLogo :height="24" />
        </NuxtLink>
        <KIconButton
          icon="i-lucide-x"
          class="lg:hidden"
          label="Close navigation"
          @click="mobileNavOpen = false"
        />
        <KIconButton
          :icon="collapsed ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'"
          class="hidden lg:inline-flex"
          :label="collapsed ? 'Expand sidebar' : 'Collapse sidebar'"
          @click="() => { collapsed = !collapsed }"
        />
      </div>

      <div class="px-3 pt-3">
        <KAppSearch
          v-model:open="searchOpen"
          :collapsed="collapsed"
        />
      </div>

      <KNavHighlight
        as="nav"
        class="flex flex-col gap-1 overflow-y-auto p-3"
      >
        <template
          v-for="item in NAV"
          :key="item.to"
        >
          <UTooltip
            :text="item.label"
            :disabled="!collapsed"
            :content="{ side: 'right' }"
          >
            <NuxtLink
              :to="item.to"
              data-nav-item
              :data-nav-active="isActive(item) && item.to !== subNav?.parent"
              class="group relative flex items-center gap-3 rounded-md border border-transparent py-2 text-sm font-medium transition-colors"
              :class="[
                isActive(item) ? 'text-highlighted' : 'text-muted hover:text-default',
                collapsed ? 'px-3 lg:justify-center lg:px-0' : 'px-3',
              ]"
            >
              <span
                v-if="isActive(item) && item.to !== subNav?.parent"
                class="absolute inset-y-2 -left-px w-0.5 rounded-sm bg-primary"
              />
              <UIcon
                :name="item.icon"
                class="size-4 flex-none"
                :class="isActive(item) && 'text-primary'"
              />
              <span :class="collapsed ? 'lg:hidden' : ''">{{ item.label }}</span>
            </NuxtLink>
          </UTooltip>

          <div
            v-if="item.to === subNav?.parent"
            class="flex flex-col gap-0.5"
            :class="collapsed ? 'ml-5 border-l border-default pl-2 lg:ml-0 lg:border-l-0 lg:pl-0' : 'ml-5 border-l border-default pl-2'"
          >
            <UTooltip
              v-for="sub in subItems"
              :key="sub.to"
              :text="sub.label"
              :disabled="!collapsed"
              :content="{ side: 'right' }"
            >
              <NuxtLink
                :to="sub.to"
                data-nav-item
                :data-nav-active="sub.active"
                class="relative flex items-center rounded-md border border-transparent py-1.5 text-sm font-medium transition-colors"
                :class="[
                  sub.active ? 'text-highlighted' : 'text-muted hover:text-default',
                  collapsed ? 'gap-2.5 px-2.5 lg:justify-center lg:gap-0 lg:px-0' : 'gap-2.5 px-2.5',
                ]"
                :aria-current="sub.active ? 'page' : undefined"
              >
                <span
                  v-if="sub.active"
                  class="absolute inset-y-1.5 w-0.5 rounded-sm bg-primary"
                  :class="collapsed ? '-left-2.5 lg:-left-px' : '-left-2.5'"
                />
                <UIcon
                  v-if="sub.icon"
                  :name="sub.icon"
                  class="size-4 flex-none"
                  :class="sub.active && 'text-primary'"
                />
                <KKnechtAvatar
                  v-else-if="subNav?.knecht"
                  :avatar="subNav.knecht.avatar"
                  class="-mx-0.5 size-5"
                />
                <img
                  v-else-if="subNav?.favicon"
                  :src="subNav.favicon"
                  alt=""
                  class="size-4 flex-none rounded-sm object-contain"
                >
                <UIcon
                  v-else
                  name="i-lucide-box"
                  class="size-4 flex-none"
                  :class="sub.active && 'text-primary'"
                />
                <span
                  class="truncate"
                  :class="collapsed ? 'lg:hidden' : ''"
                >{{ sub.label }}</span>
              </NuxtLink>
            </UTooltip>
          </div>
        </template>
      </KNavHighlight>

      <div class="mt-auto flex flex-col gap-2 p-3">
        <KHostPressureNotices :collapsed="collapsed" />
        <KSidebarNotice
          v-if="updateTarget"
          icon="i-lucide-arrow-up-circle"
          label="Update available"
          :hint="`Update ${updateTarget} available`"
          to="/system"
          :collapsed="collapsed"
        />

        <UDropdownMenu
          :items="userMenu"
          :content="collapsed ? { side: 'right', align: 'end' } : { side: 'top', align: 'start' }"
          :ui="{ content: collapsed ? 'w-52' : 'w-(--reka-dropdown-menu-trigger-width)' }"
        >
          <button
            class="group flex w-full items-center gap-2 rounded-md py-1.5 text-left transition-colors hover:bg-hover data-[state=open]:bg-hover"
            :class="collapsed ? 'px-2 lg:justify-center lg:px-0' : 'px-2'"
            aria-label="Account menu"
          >
            <span
              v-if="!user?.avatarUrl"
              class="grid size-6 flex-none place-items-center rounded-full bg-(--primary-bg) text-xs font-semibold text-primary"
            >{{ initials }}</span>
            <UAvatar
              v-else
              :src="user.avatarUrl"
              :alt="user?.login"
              size="xs"
              class="flex-none"
            />
            <span
              class="min-w-0 flex-1 truncate text-sm text-default group-hover:text-highlighted"
              :class="collapsed ? 'lg:hidden' : ''"
            >
              {{ user?.name || user?.login }}
            </span>
            <KStatusDot
              v-if="systemLine.color === 'error'"
              color="error"
              :size="6"
              :class="collapsed ? 'lg:hidden' : ''"
            />
            <UIcon
              name="i-lucide-chevrons-up-down"
              class="size-3.5 flex-none text-dimmed"
              :class="collapsed ? 'lg:hidden' : ''"
            />
          </button>

          <template #account>
            <div class="min-w-0">
              <div class="truncate text-sm font-medium text-highlighted">
                {{ user?.name || user?.login }}
              </div>
              <div class="truncate text-xs font-normal text-dimmed">
                {{ isOwner ? 'Owner' : 'Member' }}
              </div>
            </div>
          </template>
          <template #system-trailing>
            <span
              class="ml-auto text-xs/5"
              :class="systemLine.color === 'error' ? 'text-error' : systemLine.color === 'primary' ? 'text-primary' : 'text-dimmed'"
            >
              {{ systemLine.text }}
            </span>
          </template>
        </UDropdownMenu>
      </div>
    </aside>

    <main class="relative z-10 min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges] lg:[scrollbar-gutter:stable]">
      <div
        class="px-4 pt-4 pb-6 sm:px-6 lg:px-8 lg:pt-5 lg:pb-7"
        :class="collapsed ? 'lg:max-w-[calc(140rem-4rem)]' : 'lg:max-w-[calc(140rem-14rem)]'"
      >
        <slot />
      </div>
    </main>
  </div>
</template>
