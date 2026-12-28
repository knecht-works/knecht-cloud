<script setup lang="ts">
import { computed } from 'vue'
import type { AgentRequest, RequestOf } from '#shared/utils/agent-requests'
import KDatabaseRequest from '~/components/KDatabaseRequest.vue'
import KEnvRequest from '~/components/KEnvRequest.vue'
import KQuestionRequest from '~/components/KQuestionRequest.vue'

const props = defineProps<{ sessionId: number, projectId: number, requests: AgentRequest[] }>()
defineEmits<{ changed: [] }>()

const env = computed(() => props.requests.filter((r): r is RequestOf<'env'> => r.kind === 'env'))
</script>

<template>
  <div class="flex flex-col gap-4">
    <KEnvRequest
      v-if="env.length"
      :session-id="sessionId"
      :requests="env"
      @changed="$emit('changed')"
    />
    <template
      v-for="request in requests"
      :key="request.id"
    >
      <KQuestionRequest
        v-if="request.kind === 'question'"
        :session-id="sessionId"
        :request="request"
        @changed="$emit('changed')"
      />
      <KDatabaseRequest
        v-else-if="request.kind !== 'env'"
        :session-id="sessionId"
        :project-id="projectId"
        :request="request"
        @changed="$emit('changed')"
      />
    </template>
  </div>
</template>
