<script setup lang="ts">
import { computed } from 'vue'
import { DDEV_DATABASE_GROUPS, DDEV_PHP_VERSIONS, GENERATED_ENV_DEFAULTS, NODE_LTS_MAJORS, PACKAGE_MANAGERS, formatDatabase, formatPackageManager, fromRepoConfig, type DdevDatabase, type DetectedEnv, type EnvSpec, type PackageManager, type PackageManagerName, type ResolvedEnv, type StackOverrides } from '#shared/utils/env-spec'
import { USelectMenu } from '#components'

const model = defineModel<StackOverrides>({ required: true })
const props = defineProps<{ detected: DetectedEnv, resolved: ResolvedEnv }>()

type VersionKey = 'phpVersion' | 'nodeVersion' | 'packageManager'
interface Item { label: string, value: string | null }

function items<K extends VersionKey>(key: K, choices: readonly string[], format: (value: EnvSpec[K]) => string): Item[] {
  const found = props.detected.fields[key] as { value: EnvSpec[K] } | undefined
  return [
    { label: found ? `Detected: ${format(found.value)}` : `Default: ${format(GENERATED_ENV_DEFAULTS[key])}`, value: null },
    ...choices.map(value => ({ label: value, value })),
  ]
}

const databaseItems = [
  [{ label: 'None', value: null as DdevDatabase | null }],
  ...DDEV_DATABASE_GROUPS.map(group => group.map(value => ({ label: formatDatabase(value), value }))),
]

const versions = computed(() => ([
  { key: 'phpVersion', label: 'PHP', items: items('phpVersion', [...DDEV_PHP_VERSIONS].reverse(), String) },
  { key: 'nodeVersion', label: 'Node', items: items('nodeVersion', NODE_LTS_MAJORS, String) },
  { key: 'packageManager', label: 'Package manager', items: items('packageManager', PACKAGE_MANAGERS, formatPackageManager) },
] satisfies { key: VersionKey, label: string, items: Item[] }[]).map((field) => {
  const { value } = props.resolved[field.key]
  const locked = fromRepoConfig(props.resolved[field.key])
  return {
    ...field,
    locked,
    selected: locked
      ? { label: typeof value === 'string' ? value : formatPackageManager(value as PackageManager), value: null }
      : field.items.find(i => i.value === model.value[field.key]),
  }
}))
const databaseLocked = computed(() => fromRepoConfig(props.resolved.database))

function set(key: VersionKey, value: string | null) {
  model.value = { ...model.value, [key]: value as PackageManagerName | null }
}
</script>

<template>
  <div class="grid grid-cols-2 gap-x-2 gap-y-2.5">
    <label
      v-for="field in versions"
      :key="field.key"
      class="flex min-w-0 flex-col gap-1 text-sm text-muted"
    >
      {{ field.label }}
      <USelectMenu
        :aria-label="field.label"
        :model-value="field.selected"
        :disabled="field.locked"
        :items="field.items"
        :search-input="false"
        class="w-full"
        @update:model-value="(item: Item | undefined) => set(field.key, item?.value ?? null)"
      />
    </label>
    <label class="flex min-w-0 flex-col gap-1 text-sm text-muted">
      Database
      <USelectMenu
        aria-label="Database"
        :model-value="databaseItems.flat().find(i => i.value === resolved.database.value)"
        :disabled="databaseLocked"
        :items="databaseItems"
        class="w-full"
        @update:model-value="(item: { value: DdevDatabase | null } | undefined) => model = { ...model, database: item?.value ?? null }"
      />
    </label>
  </div>
</template>
