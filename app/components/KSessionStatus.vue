<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { sessionStatusLine } from '~/utils/dashboard'
import { UIcon, UButton } from '#components'
import KAlertBanner from '~/components/KAlertBanner.vue'

type StatusRun = NonNullable<Parameters<typeof sessionStatusLine>[0]> & { workflowId: number | null }

const props = defineProps<{ run: StatusRun | null }>()

const failed = computed(() => props.run?.status === 'failed')
const diagnosis = computed(() => failed.value ? props.run!.failureDiagnosis : null)

// The mascot is as tall as the text. CSS cannot do it: an image's width cannot follow a height its own row stretches it to.
const text = useTemplateRef<HTMLElement>('text')
const textHeight = ref(0)
let observer: ResizeObserver | undefined
// The text only exists outside the failed state, so the observer follows the element.
watch(text, (el) => {
  observer?.disconnect()
  if (!el) return
  observer ??= new ResizeObserver(([entry]) => {
    textHeight.value = entry!.contentRect.height
  })
  observer.observe(el)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <KAlertBanner
    v-if="failed"
    icon="i-lucide-triangle-alert"
    title="Run failed"
  >
    <UIcon
      v-if="diagnosis?.state === 'pending'"
      name="i-lucide-loader-circle"
      class="mr-1 inline-block size-3 animate-spin motion-reduce:animate-none align-[-1px]"
    />{{ sessionStatusLine(run) }}
    <template
      v-if="diagnosis?.state === 'done' && diagnosis.steps.length && run?.workflowId"
      #actions
    >
      <UButton
        v-for="s in diagnosis.steps"
        :key="s.id"
        :to="{ path: `/workflows/${run.workflowId}`, query: { step: s.stepId } }"
        :label="`Open step ${s.label}`"
        color="neutral"
        variant="outline"
      />
    </template>
  </KAlertBanner>
  <div
    v-else
    class="k-card overflow-hidden"
  >
    <div class="flex items-center gap-6 px-5 py-4.5">
      <img
        src="/mascot/mascotRight.png"
        alt="Knecht"
        class="min-h-13 w-auto flex-none drop-shadow-mascot"
        :style="{ height: `${textHeight}px` }"
      >
      <div
        ref="text"
        class="min-w-0"
      >
        <p class="max-w-[80ch] text-sm leading-relaxed text-toned">
          {{ sessionStatusLine(run) }}
        </p>
      </div>
    </div>
  </div>
</template>
