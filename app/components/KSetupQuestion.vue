<script setup lang="ts" generic="T extends DumpProject">
import { computed, ref, useTemplateRef } from 'vue'
import { $fetch } from '#imports'
import type { SetupQuestion } from '#shared/utils/setup'
import type { DumpProject } from '~/composables/useProjectDump'
import { errMsg } from '~/utils/dashboard'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KDumpFlow from '~/components/KDumpFlow.vue'
import KIconButton from '~/components/KIconButton.vue'
import KInset from '~/components/KInset.vue'
import KInsetFooter from '~/components/KInsetFooter.vue'
import KSetupDatabase from '~/components/KSetupDatabase.vue'
import { UButton, UFormField, UInput } from '#components'

const project = defineModel<T | null>('project', { required: true })
const props = defineProps<{
  question: SetupQuestion
  // The dialog starts a boot.
  busy: boolean
  // Something else is still open, and a boot without it would fail again.
  blocked: boolean
}>()
const emit = defineEmits<{ changed: [], boot: [] }>()

const flow = useTemplateRef<{ hasDump: boolean, importing: boolean, canEmpty: boolean, run: () => Promise<boolean> }>('flow')
const uploaded = computed(() => props.question.dump && !!project.value?.dbDumpPath)
const importable = computed(() => flow.value?.importing || flow.value?.canEmpty || !!project.value?.dbBase)
async function boot() {
  if (await flow.value?.run()) emit('boot')
}

// A copy of the session goes on after the request, and the question stays open until it is done.
const saving = ref(false)
const copy = computed(() => props.question.database?.from === 'session' && project.value?.dbBuild?.from === 'session' ? project.value.dbBuild : null)
const databaseError = ref('')
const databaseFailure = computed(() => databaseError.value || (!props.question.dump && !saving.value && copy.value?.state === 'failed' ? `Could not save the database: ${copy.value.error}` : ''))
async function saveDatabase() {
  saving.value = true
  databaseError.value = ''
  try {
    await $fetch(`/api/projects/${project.value!.id}/setup/database`, { method: 'POST', body: { id: props.question.id } })
    if (props.question.database?.from === 'session') saving.value = false
  }
  catch (e) {
    databaseError.value = errMsg(e, 'Could not save the database. Try again.')
    saving.value = false
  }
  emit('changed')
}
const savingDatabase = computed(() => saving.value || copy.value?.state === 'running')

// Choosing a database needs no text, unless a dump is the only choice and there may be none.
const ownAnswer = computed(() => !props.question.database && !(props.question.dump && (props.question.options.length || flow.value?.hasDump)))
const own = ref('')
const sending = ref<string | null>(null)
const error = ref('')
const failure = computed(() => databaseFailure.value || (ownAnswer.value ? '' : error.value))
// An answered question is gone with the next load, so it stays busy until then.
async function answer(text: string) {
  if (!text || sending.value !== null) return
  sending.value = text
  error.value = ''
  try {
    await $fetch(`/api/projects/${project.value!.id}/setup/answer`, { method: 'POST', body: { id: props.question.id, answer: text } })
  }
  catch (e) {
    error.value = errMsg(e, 'Could not send the answer. Try again.')
    sending.value = null
  }
  emit('changed')
}
</script>

<template>
  <KInset
    flush
    class="text-sm"
  >
    <div class="flex flex-col gap-3 px-3.5 py-3">
      <p class="whitespace-pre-line text-default wrap-anywhere">
        {{ question.text }}
      </p>
      <KAlertBanner
        v-if="failure"
        role="alert"
        icon="i-lucide-triangle-alert"
      >
        {{ failure }}
      </KAlertBanner>
      <div
        v-if="question.dump || question.database || question.options.length"
        class="flex flex-wrap items-end gap-2"
      >
        <div
          v-if="question.dump"
          :class="flow?.hasDump || question.database ? 'w-full' : 'max-w-full'"
        >
          <KDumpFlow
            ref="flow"
            v-model:project="project"
            active
          >
            <template #empty="{ choose }">
              <KSetupDatabase
                v-if="question.database"
                :database="question.database"
                :saving="savingDatabase"
                replaceable
                @save="saveDatabase"
                @replace="choose"
              />
              <UButton
                v-else
                label="Choose dump"
                color="neutral"
                variant="subtle"
                size="sm"
                @click="choose"
              />
            </template>
          </KDumpFlow>
        </div>
        <KSetupDatabase
          v-else-if="question.database"
          class="w-full"
          :database="question.database"
          :saving="savingDatabase"
          @save="saveDatabase"
        />
        <template v-if="!flow?.hasDump">
          <UButton
            v-for="option in question.options"
            :key="option"
            :label="option"
            color="neutral"
            variant="subtle"
            size="sm"
            :loading="sending === option"
            :disabled="sending !== null && sending !== option"
            @click="answer(option)"
          />
        </template>
      </div>
      <div
        v-if="uploaded"
        class="flex flex-col items-start gap-2"
      >
        <UButton
          label="Boot with this dump"
          color="primary"
          :loading="busy"
          :disabled="blocked || !importable"
          @click="boot"
        />
        <p
          v-if="blocked"
          class="text-muted"
        >
          Answer the rest first.
        </p>
      </div>
      <form
        v-if="ownAnswer"
        @submit.prevent="answer(own.trim())"
      >
        <UFormField :error="error || undefined">
          <div class="flex gap-2">
            <UInput
              v-model="own"
              class="flex-1"
              :aria-label="question.text"
              :placeholder="question.options.length ? 'Other answer' : 'Your answer'"
              :disabled="sending !== null"
            />
            <KIconButton
              type="submit"
              :color="own.trim() ? 'primary' : 'neutral'"
              icon="i-lucide-send"
              label="Send answer"
              :disabled="!own.trim() || (sending !== null && sending !== own.trim())"
              :loading="sending !== null && sending === own.trim()"
              size="md"
              variant="solid"
            />
          </div>
        </UFormField>
      </form>
    </div>
    <KInsetFooter
      v-if="question.database && !flow?.hasDump"
      icon="i-lucide-database"
    >
      Every new session starts with a copy.
    </KInsetFooter>
  </KInset>
</template>
