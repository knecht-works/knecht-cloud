<script setup lang="ts">
import { useProjects } from '~/composables/useProjects'
import { useWorkflows } from '~/composables/useWorkflows'
import { useKnechte } from '~/composables/useKnechte'
import { knechtAvatarUrl } from '~/utils/knecht-avatars'
import { useIntegrations } from '~/composables/useIntegrations'
import { computed } from 'vue'
import { defineShortcuts } from '#imports'
import { frameworkMeta } from '~/utils/dashboard'
import KModal from '~/components/KModal.vue'
import { UIcon, UKbd, UTooltip, UCommandPalette } from '#components'

defineProps<{ collapsed?: boolean }>()

const { data: projects } = useProjects()
const { data: workflows } = useWorkflows()
const { data: knechte } = useKnechte()
const { data: integrations } = useIntegrations()

const SETTINGS = [
  { label: 'Profile', suffix: 'Picture, name, password, GitHub, sign out', icon: 'i-lucide-user-round', to: '/settings' },
  { label: 'Members', suffix: 'Invite, owner, remove', icon: 'i-lucide-users', to: '/settings' },
  { label: 'Agent', suffix: 'Provider, API key, default model, subtask model', icon: 'i-lucide-sparkles', to: '/settings/agent' },
  { label: 'Global opencode config', suffix: 'AGENTS.md, skills, commands, agents', icon: 'i-lucide-folder-cog', to: '/settings/agent' },
  { label: 'Environments', suffix: 'Live, stopped, archived, deleted, parallel runs', icon: 'i-lucide-box', to: '/settings/advanced' },
  { label: 'Automatic updates', suffix: 'Update schedule, release candidates', icon: 'i-lucide-arrow-up-circle', to: '/settings/advanced' },
  { label: 'Remote access', suffix: 'SSH target', icon: 'i-lucide-terminal', to: '/settings/advanced' },
]

const open = defineModel<boolean>('open', { default: false })
defineShortcuts({
  meta_k: () => { open.value = true },
})

function close() {
  open.value = false
}

const groups = computed(() => [
  {
    id: 'projects',
    label: 'Projects',
    items: (projects.value ?? []).map(p => ({
      label: p.fullName,
      suffix: frameworkMeta(p.framework).label,
      icon: 'i-lucide-folder-git-2',
      to: `/projects/${p.id}`,
      onSelect: close,
    })),
  },
  {
    id: 'workflows',
    label: 'Workflows',
    items: (workflows.value ?? []).map(w => ({
      label: w.name,
      suffix: w.description ?? undefined,
      icon: 'i-lucide-workflow',
      to: `/workflows/${w.id}`,
      onSelect: close,
    })),
  },
  {
    id: 'knechte',
    label: 'Knechte',
    items: knechte.value.map(k => ({
      label: `@${k.name}`,
      suffix: k.description,
      avatar: { src: knechtAvatarUrl(k.avatar), class: 'bg-white' },
      to: `/knechte/${k.id}`,
      onSelect: close,
    })),
  },
  {
    id: 'settings',
    label: 'Settings',
    items: [
      ...SETTINGS,
      ...(integrations.value ?? []).filter(i => i.connectionForm).map(i => ({
        label: i.name,
        suffix: 'Integration',
        icon: 'i-lucide-plug',
        to: '/settings/integrations',
      })),
    ].map(item => ({ ...item, onSelect: close })),
  },
])
</script>

<template>
  <UTooltip
    text="Search"
    :kbds="['meta', 'k']"
    :disabled="!collapsed"
    :content="{ side: 'right' }"
  >
    <button
      type="button"
      aria-label="Search"
      class="flex w-full cursor-pointer items-center gap-3 rounded-md border border-default bg-default py-2 text-sm text-dimmed transition-colors hover:border-accented hover:text-muted"
      :class="collapsed ? 'justify-center px-0' : 'px-3'"
      @click="() => { open = true }"
    >
      <UIcon
        name="i-lucide-search"
        class="size-4 flex-none text-dimmed"
      />
      <template v-if="!collapsed">
        Search
        <span class="ml-auto flex items-center gap-1">
          <UKbd
            value="meta"
            size="sm"
          />
          <UKbd
            value="k"
            size="sm"
          />
        </span>
      </template>
    </button>
  </UTooltip>

  <KModal v-model:open="open">
    <template #content>
      <UCommandPalette
        :groups="groups"
        placeholder="Search projects, workflows, Knechte and settings…"
        class="h-80"
        @update:open="open = $event"
      />
    </template>
  </KModal>
</template>
