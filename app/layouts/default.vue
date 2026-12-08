<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { useUserSession, useRoute, useCookie, navigateTo } from '#imports'
import { useMembers } from '~/composables/useMembers'
import { useProjects } from '~/composables/useProjects'
import { computed, ref, watch } from 'vue'
import { useDbImportToasts } from '~/composables/useDbImportToasts'
import { useSystemInfo } from '~/composables/useSystemInfo'
import KBgField from '~/components/KBgField.vue'
import KLogo from '~/components/KLogo.vue'
import KAppSearch from '~/components/KAppSearch.vue'
import KStatusDot from '~/components/KStatusDot.vue'
import { NuxtLink, UButton, UIcon, UTooltip, UAvatar, UDropdownMenu } from '#components'

const { user, clear } = useUserSession()
const { data: members } = useMembers()
const isOwner = computed(() => !!members.value.find(m => m.id === user.value?.id)?.isOwner)
const route = useRoute()

useDbImportToasts()

const collapsed = useCookie<boolean>('knecht-sidebar-collapsed', { default: () => false })
const mobileNavOpen = ref(false)
watch(() => route.fullPath, () => {
  mobileNavOpen.value = false
})

const NAV = [
  { label: 'Projects', icon: 'i-lucide-box', to: '/projects', match: ['/', '/projects'] },
  { label: 'Workflows', icon: 'i-lucide-workflow', to: '/workflows', match: ['/workflows'] },
  { label: 'Sessions', icon: 'i-lucide-play', to: '/sessions', match: ['/sessions'] },
]

function isActive(item: typeof NAV[number]) {
  return item.match.some(m => m === '/' ? route.path === '/' : route.path.startsWith(m))
}

const { data: projects } = useProjects()
const currentProject = computed(() => {
  const id = Number(route.params.id)
  return route.path.startsWith('/projects/') ? projects.value.find(p => p.id === id) ?? null : null
})
const projectNav = computed(() => {
  const p = currentProject.value
  if (!p) return []
  const base = `/projects/${p.id}`
  return [
    { label: 'Sessions', icon: 'i-lucide-messages-square', to: `${base}/sessions`, active: route.path.startsWith(`${base}/sessions`) },
    { label: 'Health', icon: 'i-lucide-heart-pulse', to: `${base}/health`, active: route.path.startsWith(`${base}/health`) },
    { label: 'Settings', icon: 'i-lucide-settings', to: `${base}/settings`, active: route.path.startsWith(`${base}/settings`) },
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
  if (systemStatus.value === 'pending') return { color: 'neutral' as const, text: 'Checking host…' }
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
        <UButton
          icon="i-lucide-menu"
          color="neutral"
          variant="ghost"
          size="sm"
          aria-label="Open navigation"
          @click="mobileNavOpen = true"
        />
        <NuxtLink
          to="/projects"
          class="flex"
        >
          <KLogo :height="22" />
        </NuxtLink>
      </div>
      <div class="w-9">
        <KAppSearch collapsed />
      </div>
    </header>

    <div
      v-if="mobileNavOpen"
      class="fixed inset-0 z-30 bg-black/60 lg:hidden"
      aria-hidden="true"
      @click="mobileNavOpen = false"
    />

    <aside
      class="fixed inset-y-0 left-0 z-40 flex h-full w-64 flex-none flex-col border-r border-default bg-base transition-[transform,width] duration-200 lg:static lg:z-20 lg:translate-x-0"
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
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="sm"
          class="lg:hidden"
          aria-label="Close navigation"
          @click="mobileNavOpen = false"
        />
        <UButton
          :icon="collapsed ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'"
          color="neutral"
          variant="ghost"
          size="sm"
          class="hidden lg:inline-flex"
          :aria-label="collapsed ? 'Expand sidebar' : 'Collapse sidebar'"
          @click="() => { collapsed = !collapsed }"
        />
      </div>

      <div class="px-3 pt-3">
        <KAppSearch :collapsed="collapsed" />
      </div>

      <nav class="flex flex-col gap-1 overflow-y-auto p-3">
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
              class="group relative flex items-center gap-3 rounded-md border py-2 text-sm font-medium transition-colors"
              :class="[
                isActive(item) && !(item.to === '/projects' && currentProject)
                  ? 'border-default bg-default text-highlighted'
                  : isActive(item) ? 'border-transparent text-highlighted' : 'border-transparent text-muted hover:text-default',
                collapsed ? 'px-3 lg:justify-center lg:px-0' : 'px-3',
              ]"
            >
              <span
                v-if="isActive(item) && !(item.to === '/projects' && currentProject)"
                class="absolute inset-y-2 -left-px w-0.5 rounded-sm bg-primary"
                style="box-shadow: 0 0 8px var(--primary)"
              />
              <UIcon
                :name="item.icon"
                class="size-4 flex-none"
                :class="isActive(item) ? 'text-primary' : 'text-dimmed'"
              />
              <span :class="collapsed ? 'lg:hidden' : ''">{{ item.label }}</span>
            </NuxtLink>
          </UTooltip>

          <div
            v-if="item.to === '/projects' && currentProject"
            class="flex flex-col gap-0.5"
            :class="collapsed ? 'ml-5 border-l border-default pl-2 lg:ml-0 lg:border-l-0 lg:pl-0' : 'ml-5 border-l border-default pl-2'"
          >
            <UTooltip
              v-for="sub in [{ label: currentProject.name, icon: '', to: `/projects/${currentProject.id}`, active: route.path === `/projects/${currentProject.id}` }, ...projectNav]"
              :key="sub.to"
              :text="sub.label"
              :disabled="!collapsed"
              :content="{ side: 'right' }"
            >
              <NuxtLink
                :to="sub.to"
                class="relative flex items-center rounded-md border py-1.5 text-sm font-medium transition-colors"
                :class="[
                  sub.active
                    ? 'border-default bg-default text-highlighted'
                    : 'border-transparent text-muted hover:text-default',
                  collapsed ? 'gap-2.5 px-2.5 lg:justify-center lg:gap-0 lg:px-0' : 'gap-2.5 px-2.5',
                ]"
                :aria-current="sub.active ? 'page' : undefined"
              >
                <span
                  v-if="sub.active"
                  class="absolute inset-y-1.5 w-0.5 rounded-sm bg-primary"
                  :class="collapsed ? '-left-2.5 lg:-left-px' : '-left-2.5'"
                  style="box-shadow: 0 0 8px var(--primary)"
                />
                <UIcon
                  v-if="sub.icon"
                  :name="sub.icon"
                  class="size-4 flex-none"
                  :class="sub.active ? 'text-primary' : 'text-dimmed'"
                />
                <img
                  v-else-if="currentProject.favicon"
                  :src="currentProject.favicon"
                  alt=""
                  class="size-4 flex-none rounded-sm object-contain"
                >
                <UIcon
                  v-else
                  name="i-lucide-box"
                  class="size-4 flex-none"
                  :class="sub.active ? 'text-primary' : 'text-dimmed'"
                />
                <span
                  class="truncate"
                  :class="collapsed ? 'lg:hidden' : ''"
                >{{ sub.label }}</span>
              </NuxtLink>
            </UTooltip>
          </div>
        </template>
      </nav>

      <div class="mt-auto flex flex-col gap-2 p-3">
        <template v-if="updateTarget">
          <NuxtLink
            v-if="!collapsed"
            to="/system"
            class="flex items-center gap-2.5 rounded-lg bg-(--primary-bg) px-3 py-2 text-primary transition-opacity hover:opacity-90"
          >
            <UIcon
              name="i-lucide-arrow-up-circle"
              class="size-4 flex-none"
            />
            <span class="truncate text-sm font-medium leading-snug">
              Update available
            </span>
          </NuxtLink>
          <UTooltip
            v-else
            :text="`Update ${updateTarget} available`"
            :content="{ side: 'right' }"
          >
            <NuxtLink
              to="/system"
              :aria-label="`Update ${updateTarget} available`"
              class="flex items-center justify-center rounded-md bg-(--primary-bg) py-2.5 text-primary transition-opacity hover:opacity-90"
            >
              <UIcon
                name="i-lucide-arrow-up-circle"
                class="size-4.5"
              />
            </NuxtLink>
          </UTooltip>
        </template>

        <UDropdownMenu
          :items="userMenu"
          :content="collapsed ? { side: 'right', align: 'end' } : { side: 'top', align: 'start' }"
          :ui="{ content: collapsed ? 'w-52' : 'w-(--reka-dropdown-menu-trigger-width)' }"
        >
          <button
            class="group flex w-full items-center gap-2.5 rounded-md py-1.5 text-left transition-colors hover:bg-elevated data-[state=open]:bg-elevated"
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
              class="ml-auto text-xs"
              :class="systemLine.color === 'error' ? 'text-error' : systemLine.color === 'primary' ? 'text-primary' : 'text-dimmed'"
            >
              {{ systemLine.text }}
            </span>
          </template>
        </UDropdownMenu>
      </div>
    </aside>

    <main class="relative z-10 min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
      <div class="mx-auto max-w-480 px-4 pt-4 pb-6 sm:px-6 lg:px-8 lg:pt-5 lg:pb-7">
        <slot />
      </div>
    </main>
  </div>
</template>
