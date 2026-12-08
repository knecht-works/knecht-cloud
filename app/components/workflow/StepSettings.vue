<script setup lang="ts">
import { defaultStepTimeout, deriveStepId, isComposite, isDerivedStepId, renameStepReferences, STEP_ID_RE, stepIds } from '#shared/utils/workflow'
import type { WorkflowStep } from '~/utils/dashboard'
import type { VarGroup, StepField } from '~/utils/workflow-steps'
import { computed, inject, ref, watch } from 'vue'
import { stepDef, workflowStepMeta, FORCE_STEP_ISSUES, stepPristine, varPathParts } from '~/utils/workflow-steps'
import WorkflowVarField from '~/components/workflow/VarField.vue'
import WorkflowConditionEditor from '~/components/workflow/ConditionEditor.vue'
import KCodeInput from '~/components/KCodeInput.vue'
import { UInput, UFormField, USwitch, UIcon, UTooltip } from '#components'

const props = defineProps<{
  step: WorkflowStep
  groups: VarGroup[]
  editable: boolean
  root: WorkflowStep[]
}>()

const def = computed(() => stepDef(props.step.type))
const inputFields = computed(() => def.value.fields.filter(f => f.input !== 'model' && f.input !== 'switch'))
const settingFields = computed(() => def.value.fields.filter(f => f.input === 'model' || f.input === 'switch'))

const TABS = [{ key: 'inputs', label: 'Inputs' }, { key: 'settings', label: 'Settings' }] as const
const tab = ref<typeof TABS[number]['key']>(inputFields.value.length || props.step.type === 'if' ? 'inputs' : 'settings')
const meta = computed(() => workflowStepMeta(props.step))

const WIDTH = { 25: 'k-field-25', 50: 'k-field-50', 75: 'k-field-75' } as const

const record = computed(() => props.step as unknown as Record<string, string | boolean>)

const policy = computed(() => props.step as { continueOnError?: boolean, timeoutSeconds?: number, freshContext?: boolean, startPreview?: boolean })

const forced = inject(FORCE_STEP_ISSUES, () => ref(false), true)
const pristine = computed(() => stepPristine(props.step))
function fieldInvalid(f: StepField): boolean {
  if (pristine.value && !forced.value) return false
  return !!f.required && !String((props.step as unknown as Record<string, unknown>)[f.key] ?? '').trim()
}

// The key is removed so the stored step does not pin the current default.
function onTimeoutInput(value: string) {
  const seconds = Number.parseInt(value, 10)
  if (Number.isFinite(seconds) && seconds > 0) policy.value.timeoutSeconds = seconds
  else delete policy.value.timeoutSeconds
}

const idDraft = ref(props.step.id ?? '')
watch(() => props.step.id, id => idDraft.value = id ?? '')

function takenIds(): Set<string> {
  const taken = stepIds(props.root)
  if (props.step.id) taken.delete(props.step.id)
  return taken
}

const idError = computed(() => {
  const id = idDraft.value.trim()
  if (id === props.step.id) return ''
  if (!STEP_ID_RE.test(id)) return 'Lowercase letters, digits and underscores, starting with a letter'
  if (takenIds().has(id)) return 'Already used by another step'
  return ''
})

function renameId(newId: string) {
  const oldId = props.step.id
  if (!oldId || newId === oldId) return
  renameStepReferences(props.root, oldId, newId)
  record.value.id = newId
}

function onIdInput(value: string) {
  idDraft.value = value
  const id = value.trim()
  if (STEP_ID_RE.test(id) && !takenIds().has(id)) renameId(id)
}

function onLabelInput(value: string) {
  const prev = props.step.label?.trim() || def.value.label
  const auto = !!props.step.id
    && (isDerivedStepId(props.step.id, prev) || isDerivedStepId(props.step.id, props.step.type))
  record.value.label = value
  if (auto) renameId(deriveStepId(value.trim() || def.value.label, takenIds()))
}

interface VarFieldApi {
  insertVar: (path: string) => void
  acceptsVars: () => boolean
}
const fieldRefs = ref<(VarFieldApi | null)[]>([])
const focused = ref<number | null>(null)
const conditionEditor = ref<{ insertVar: (path: string) => void } | null>(null)

function insert(path: string) {
  const target = (focused.value !== null && fieldRefs.value[focused.value]?.acceptsVars())
    ? fieldRefs.value[focused.value]
    : fieldRefs.value.find(f => f?.acceptsVars())
  if (target) target.insertVar(path)
  else conditionEditor.value?.insertVar(path)
}

const hasVarFields = computed(() => inputFields.value.some(f => f.vars) || props.step.type === 'if')

const varsOpen = ref(false)
const varCount = computed(() => props.groups.reduce((n, g) => n + g.vars.length, 0))
</script>

<template>
  <div class="border-t border-muted">
    <div
      role="tablist"
      class="flex gap-6 border-b border-muted px-4 pt-3"
    >
      <button
        v-for="t in TABS"
        :key="t.key"
        type="button"
        role="tab"
        :aria-selected="tab === t.key"
        class="-mb-px flex flex-none cursor-pointer items-center border-b pb-2 text-sm font-medium transition-colors"
        :class="tab === t.key ? 'border-primary text-highlighted' : 'border-transparent text-muted hover:text-default'"
        @click="tab = t.key"
      >
        {{ t.label }}
      </button>
    </div>

    <div
      v-if="tab === 'inputs'"
      class="flex flex-col gap-4 px-4 py-4"
    >
      <div
        v-if="inputFields.length"
        class="k-fields"
      >
        <WorkflowVarField
          v-for="(f, i) in inputFields"
          :key="f.key"
          :ref="(el: unknown) => { fieldRefs[i] = el as VarFieldApi | null }"
          v-model="record[f.key]"
          :field="f"
          :groups="groups"
          :disabled="!editable"
          :invalid="fieldInvalid(f)"
          :class="f.width && WIDTH[f.width]"
          @focus="focused = i"
        />
      </div>
      <p
        v-else-if="!isComposite(step)"
        class="text-xs text-muted"
      >
        {{ meta.detail }}. This step has no inputs.
      </p>

      <WorkflowConditionEditor
        v-if="step.type === 'if'"
        ref="conditionEditor"
        :step="step"
        :groups="groups"
        :editable="editable"
      />

      <div
        v-if="hasVarFields"
        class="border-t border-muted pt-4"
      >
        <button
          type="button"
          :aria-expanded="varsOpen"
          class="group flex w-full cursor-pointer items-center gap-2"
          @click="varsOpen = !varsOpen"
        >
          <UIcon
            name="i-lucide-braces"
            class="size-3.5 flex-none text-dimmed"
          />
          <span class="k-label transition-colors group-hover:text-default">Variables</span>
          <span class="flex-none text-xs tabular-nums text-dimmed">{{ varCount }}</span>
          <span class="min-w-0 flex-1" />
          <span class="truncate text-xs text-dimmed">click to insert, or type <span class="k-code">{{ '\{\{' }}</span> in a field</span>
          <UIcon
            name="i-lucide-chevron-down"
            class="size-3.5 flex-none text-dimmed transition-transform duration-300"
            :class="{ 'rotate-180': varsOpen }"
          />
        </button>
        <div
          class="grid transition-[grid-template-rows] duration-300 ease-out"
          :style="{ gridTemplateRows: varsOpen ? '1fr' : '0fr' }"
        >
          <div class="overflow-hidden">
            <div class="grid grid-cols-[minmax(90px,130px)_1fr] items-baseline gap-x-3 gap-y-2 pt-3">
              <template
                v-for="g in groups"
                :key="g.label"
              >
                <span
                  class="flex min-w-0 items-center gap-1.5 pt-1"
                  :title="g.label"
                >
                  <span
                    class="size-1.5 flex-none rounded-full"
                    :style="{ background: g.color }"
                  />
                  <span class="truncate text-xs text-dimmed">{{ g.label }}</span>
                </span>
                <div class="flex flex-wrap gap-1.5">
                  <UTooltip
                    v-for="v in g.vars"
                    :key="v.path"
                    :text="v.hint"
                  >
                    <button
                      type="button"
                      :disabled="!editable"
                      :style="{ '--chip-accent': g.color }"
                      class="k-mono rounded-md border border-default bg-base px-2 py-1 text-xs transition-colors enabled:cursor-pointer enabled:hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
                      @click="insert(v.path)"
                    >
                      <span class="text-dimmed">{{ varPathParts(v.path)[0] }}</span><span class="text-(--chip-accent)">{{ varPathParts(v.path)[1] }}</span>
                    </button>
                  </UTooltip>
                </div>
              </template>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div
      v-else
      class="k-fields px-4 py-4"
    >
      <UFormField
        label="Name"
        class="k-field-50"
      >
        <UInput
          :model-value="step.label ?? ''"
          :placeholder="def.label"
          :disabled="!editable"
          spellcheck="false"
          class="w-full"
          @update:model-value="onLabelInput(String($event))"
        />
      </UFormField>
      <UFormField
        label="Note"
        class="k-field-50"
      >
        <UInput
          :model-value="step.description ?? ''"
          placeholder="Optional"
          :disabled="!editable"
          spellcheck="false"
          class="w-full"
          @update:model-value="record.description = String($event)"
        />
      </UFormField>
      <UFormField
        label="Step ID"
        class="k-field-50"
        :help="`Templates reference this step as steps.${step.id}`"
        :error="idError || undefined"
      >
        <KCodeInput
          :model-value="idDraft"
          :disabled="!editable"
          class="w-full"
          @update:model-value="onIdInput(String($event))"
          @blur="idDraft = step.id ?? ''"
        />
      </UFormField>
      <hr
        v-if="settingFields.length || !isComposite(step)"
        class="border-muted"
      >
      <WorkflowVarField
        v-for="f in settingFields"
        :key="f.key"
        v-model="record[f.key]"
        :field="f"
        :groups="groups"
        :disabled="!editable"
        :class="f.width && WIDTH[f.width]"
      />
      <div
        v-if="step.type === 'ai'"
        class="k-field-50 flex items-end"
      >
        <UTooltip text="Starts without the session's chat history. Its final message is passed on to the session's next turn.">
          <USwitch
            :model-value="step.freshContext ?? false"
            :disabled="!editable"
            label="Fresh context"
            class="h-9 items-center"
            @update:model-value="policy.freshContext = $event"
          />
        </UTooltip>
      </div>
      <UTooltip
        v-if="step.type === 'bash'"
        text="Boots the preview first if needed. Off: runs without a database unless the preview is already running."
      >
        <USwitch
          :model-value="policy.startPreview ?? false"
          :disabled="!editable"
          label="Start preview"
          @update:model-value="policy.startPreview = $event"
        />
      </UTooltip>
      <template v-if="!isComposite(step)">
        <UFormField
          label="Timeout in seconds"
          class="k-field-50"
        >
          <UInput
            :model-value="step.timeoutSeconds != null ? String(step.timeoutSeconds) : ''"
            type="number"
            :min="1"
            :max="21600"
            :disabled="!editable"
            :placeholder="String(defaultStepTimeout(step.type))"
            class="w-full"
            @update:model-value="onTimeoutInput(String($event))"
          />
        </UFormField>
        <div class="k-field-50 flex items-end">
          <USwitch
            :model-value="step.continueOnError ?? false"
            :disabled="!editable"
            label="Continue on error"
            class="h-9 items-center"
            @update:model-value="policy.continueOnError = $event"
          />
        </div>
      </template>
    </div>
  </div>
</template>
