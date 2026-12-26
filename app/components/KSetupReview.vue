<script setup lang="ts">
import { computed, h, toRef, type FunctionalComponent } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import { parseEnvText } from '#shared/utils/env'
import { fromRepoConfig, type ResolvedEnv } from '#shared/utils/env-spec'
import { useProjectDump, type DumpProject } from '~/composables/useProjectDump'
import { devServerError } from '~/utils/dev-server'
import { ownEnvVars, type RepoSetup, type SetupForm } from '~/utils/setup-form'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import KDevServerFields from '~/components/KDevServerFields.vue'
import KDumpProgress from '~/components/KDumpProgress.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import { UIcon } from '#components'

const props = defineProps<{
  project: DumpProject & { fullName: string, defaultBranch: string }
  resolved: ResolvedEnv
  repoSetup: RepoSetup
}>()
const form = defineModel<SetupForm>('form', { required: true })
const guess = computed(() => props.repoSetup.guess)

const { dumpName, progress, failure, cancel, upload } = useProjectDump(toRef(props, 'project'))
const dumpDetail = computed(() => {
  const { dbDumpSize: size, dbEmptyTables: tables } = props.project
  return [size ? formatBytes(size) : null, tables?.length ? `${tables.length} ${tables.length === 1 ? 'table' : 'tables'} emptied` : null].filter(Boolean).join(', ')
})

const CHIPS = 3
const env = computed(() => {
  const vars = parseEnvText(form.value.envText)
  const own = ownEnvVars(form.value, props.repoSetup)
  const set = vars.filter(v => v.value)
  const keys = [...own, ...set.filter(v => !own.some(o => o.key === v.key))].map(v => v.key)
  const file = guess.value?.envExample?.file
  const count = `${own.length} ${own.length === 1 ? 'value' : 'values'}`
  const empty = vars.length - set.length
  const origin = !set.length
    ? 'None are set.'
    : !own.length
        ? `From ${file}.`
        : own.length === set.length ? `Your ${count}.` : `Your ${count}, the rest from ${file}.`
  return {
    keys: keys.slice(0, CHIPS),
    more: Math.max(0, keys.length - CHIPS),
    generated: !own.length,
    hint: empty ? `${origin} ${empty} ${empty === 1 ? 'is' : 'are'} still empty.` : origin,
  }
})

function list(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? ''
}
const commands = computed(() => {
  const { value = '', sources = [] } = guess.value?.bootCommands ?? {}
  const fromGuess = !!value && form.value.bootCommands === value && !fromRepoConfig(props.resolved.bootCommands)
  return { generated: fromGuess, hint: fromGuess ? `From ${list(sources)}.` : 'Prepare every new environment. One command per line.' }
})
const server = computed(() => {
  const found = guess.value?.devServer
  const fromGuess = !!found && form.value.devServer === found.command && form.value.previewPort === String(found.port) && !fromRepoConfig(props.resolved.devServer)
  return {
    generated: fromGuess,
    hint: !fromGuess
      ? 'Command and port. Leave it empty if the project needs none.'
      : found.commandSource === found.portSource
        ? `From ${found.commandSource}.`
        : `Command from ${found.commandSource}, port ${found.port} from ${found.portSource}.`,
  }
})
const serverError = computed(() => fromRepoConfig(props.resolved.devServer) ? undefined : devServerError(form.value.devServer, form.value.previewPort))

const Mark: FunctionalComponent<{ generated?: boolean }> = ({ generated }) => h(UIcon, {
  'name': generated ? 'i-lucide-wand-sparkles' : 'i-lucide-check',
  'class': ['size-3.5 flex-none', generated ? 'text-(--chart-purple)' : 'text-primary'],
  'role': 'img',
  'aria-label': generated ? 'Generated from the repo' : 'From you',
})
Mark.props = { generated: Boolean }
</script>

<template>
  <div>
    <KSettingRow
      label="Repository"
      :hint="resolved.source === 'ddev' ? 'Boots from its .ddev/config.yaml.' : 'No ddev config. Knecht generates one.'"
    >
      <template #mark>
        <Mark />
      </template>
      <p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
        <span class="flex min-w-0 items-center gap-1.5">
          <UIcon
            name="i-simple-icons-github"
            class="size-3.5 flex-none"
          />
          <span class="wrap-anywhere">{{ project.fullName }}</span>
        </span>
        <span class="flex min-w-0 items-center gap-1.5">
          <UIcon
            name="i-lucide-git-branch"
            class="size-3.5 flex-none"
          />
          <span class="wrap-anywhere">{{ project.defaultBranch }}</span>
        </span>
      </p>
    </KSettingRow>
    <KSettingRow
      v-if="dumpName || progress"
      label="Database dump"
      hint="Imported into every new environment."
    >
      <template #mark>
        <Mark />
      </template>
      <KDumpProgress
        v-if="progress"
        :progress="progress"
        :uploading="!!upload"
        @cancel="cancel"
      />
      <template v-else>
        <p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <span class="flex min-w-0 items-center gap-1.5">
            <UIcon
              name="i-lucide-database"
              class="size-3.5 flex-none"
            />
            <span class="wrap-anywhere">{{ dumpName }}</span>
          </span>
          <span class="tabular-nums">{{ dumpDetail }}</span>
        </p>
        <p
          v-if="failure"
          class="mt-1 text-sm wrap-anywhere text-(--status-error)"
        >
          {{ failure }}
        </p>
      </template>
    </KSettingRow>
    <KSettingRow
      label="Env variables"
      :hint="env.hint"
    >
      <template
        v-if="env.keys.length"
        #mark
      >
        <Mark :generated="env.generated" />
      </template>
      <div class="flex flex-wrap gap-1.5">
        <span
          v-for="key in env.keys"
          :key="key"
          class="k-mono rounded-md bg-accented px-2 py-0.5 text-xs wrap-anywhere text-default"
        >{{ key }}</span>
        <span
          v-if="env.more"
          class="k-mono rounded-md bg-accented px-2 py-0.5 text-xs text-default"
        >+{{ env.more }} more</span>
      </div>
    </KSettingRow>
    <KSettingRow
      label="Boot commands"
      :hint="commands.hint"
      :from-repo="fromRepoConfig(resolved.bootCommands)"
    >
      <template
        v-if="commands.generated"
        #mark
      >
        <Mark generated />
      </template>
      <div class="k-code-box">
        <WorkflowCodeEditor
          :model-value="fromRepoConfig(resolved.bootCommands) ? resolved.bootCommands.value : form.bootCommands"
          :disabled="fromRepoConfig(resolved.bootCommands)"
          lang="bash"
          :rows="3"
          :max-height="200"
          placeholder="ddev composer install"
          @update:model-value="form.bootCommands = $event ?? ''"
        />
      </div>
    </KSettingRow>
    <KSettingRow
      label="Dev server"
      :hint="server.hint"
      :from-repo="fromRepoConfig(resolved.devServer)"
    >
      <template
        v-if="server.generated"
        #mark
      >
        <Mark generated />
      </template>
      <KDevServerFields
        v-model:command="form.devServer"
        v-model:port="form.previewPort"
        :resolved="resolved"
      />
      <p
        v-if="serverError"
        class="mt-2 text-sm text-(--status-error)"
      >
        {{ serverError }}
      </p>
    </KSettingRow>
  </div>
</template>
