<script setup lang="ts">
import { liveTopics } from '#shared/utils/live-topics'
import { useUserSession, useToast, $fetch } from '#imports'
import { useToastError } from '~/composables/useToastError'
import { useMembers } from '~/composables/useMembers'
import { computed, ref } from 'vue'
import { useInvites } from '~/composables/useInvites'
import { invalidate } from '~/composables/useLiveTopics'
import { copyText } from '~/utils/clipboard'
import KProfilePanel from '~/components/KProfilePanel.vue'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KPanel from '~/components/KPanel.vue'
import KIconButton from '~/components/KIconButton.vue'
import KSpinner from '~/components/KSpinner.vue'
import KInset from '~/components/KInset.vue'
import { UAvatar, UDropdownMenu, UIcon } from '#components'
import KStatusBadge from '~/components/KStatusBadge.vue'

const { user } = useUserSession()
const toast = useToast()
const toastError = useToastError()

const { data: members } = await useMembers()

const me = computed(() => members.value?.find(m => m.id === user.value?.id))
const others = computed(() => members.value?.filter(m => m.id !== user.value?.id) ?? [])

const isOwner = computed(() => !!me.value?.isOwner)
const { data: invites } = await useInvites(isOwner.value)
// The server keeps only a hash, so a link can be copied only in the tab that created it.
const inviteUrls = ref<Record<number, string>>({})
const inviting = ref(false)
async function invite() {
  inviting.value = true
  try {
    const { invite, token } = await $fetch('/api/invites', { method: 'POST' })
    inviteUrls.value[invite.id] = `${window.location.origin}/join/${token}`
    await invalidate(liveTopics.invites)
    await copyInvite(invite.id)
  }
  catch (e) {
    toastError('Could not create the invite link', e)
  }
  finally {
    inviting.value = false
  }
}

async function copyInvite(id: number) {
  try {
    await copyText(inviteUrls.value[id]!)
    toast.add({ title: 'Invite link copied', description: 'It works for one person and expires in 7 days.', color: 'success' })
  }
  catch {
    toast.add({ title: 'Could not copy the invite link', description: inviteUrls.value[id], color: 'warning' })
  }
}

function initials(person?: { name?: string | null, login?: string | null } | null) {
  const base = person?.name || person?.login || ''
  return base.split(/[\s.-]+/).filter(Boolean).map(s => s[0]).slice(0, 2).join('').toUpperCase()
}

function expiresIn(at: string): string {
  const days = Math.ceil((new Date(at).getTime() - Date.now()) / 86_400_000)
  return days > 1 ? `in ${days} days` : 'within a day'
}

const revoking = ref<number | null>(null)
async function revoke(id: number) {
  revoking.value = id
  try {
    await $fetch(`/api/invites/${id}`, { method: 'DELETE' })
    await invalidate(liveTopics.invites)
  }
  catch (e) {
    toastError('Could not revoke the invite link', e)
  }
  finally {
    revoking.value = null
  }
}

async function createResetLink(login: string) {
  try {
    const { token } = await $fetch(`/api/members/${login}/password-reset`, { method: 'POST' })
    const url = `${window.location.origin}/reset/${token}`
    try {
      await copyText(url)
      toast.add({ title: `Reset link for @${login} copied`, description: 'It works once and expires in 24 hours.', color: 'success' })
    }
    catch {
      toast.add({ title: `Reset link for @${login}`, description: url, color: 'warning' })
    }
  }
  catch (e) {
    toastError('Could not create the reset link', e)
  }
}

async function setOwner(login: string, isOwner: boolean) {
  try {
    await $fetch(`/api/members/${login}`, { method: 'PATCH', body: { isOwner } })
    await invalidate(liveTopics.members)
    toast.add({ title: isOwner ? `@${login} is now an owner` : `@${login} is no longer an owner`, color: 'success' })
  }
  catch (e) {
    toastError('Could not change the owner role', e)
  }
}

function memberActions(m: { login: string, isOwner: boolean }) {
  return [
    [
      m.isOwner
        ? { label: 'Remove owner role', icon: 'i-lucide-shield-off', onSelect: () => setOwner(m.login, false) }
        : { label: 'Make owner', icon: 'i-lucide-shield', onSelect: () => setOwner(m.login, true) },
      { label: 'Create password reset link', icon: 'i-lucide-key-round', onSelect: () => createResetLink(m.login) },
      ...(m.isOwner ? [] : [{ label: 'Remove', icon: 'i-lucide-user-x', color: 'error' as const, onSelect: () => { removeTarget.value = m.login } }]),
    ],
  ]
}

const removeTarget = ref<string | null>(null)
const confirmingRemove = computed({
  get: () => removeTarget.value !== null,
  set: (open) => { if (!open) removeTarget.value = null },
})
const removing = ref(false)
async function remove() {
  const login = removeTarget.value
  if (!login) return
  removing.value = true
  try {
    await $fetch(`/api/members/${login}`, { method: 'DELETE' })
    await invalidate(liveTopics.members)
    toast.add({ title: `Removed @${login}`, color: 'success' })
    removeTarget.value = null
  }
  catch (e) {
    toastError('Could not remove', e)
  }
  finally {
    removing.value = false
  }
}
</script>

<template>
  <div class="flex flex-col gap-5">
    <KProfilePanel />

    <KPanel
      title="Members"
      icon="i-lucide-users"
      accent="var(--primary)"
    >
      <template #action>
        <span class="text-xs text-dimmed">
          {{ members?.length ?? 0 }} {{ (members?.length ?? 0) === 1 ? 'member' : 'members' }}
        </span>
      </template>

      <div class="grid grid-cols-1 gap-2.5 @xl:grid-cols-2 @4xl:grid-cols-3">
        <KInset class="flex items-center gap-3">
          <UAvatar
            :src="user?.avatarUrl ?? undefined"
            :alt="user?.name || user?.login"
            :text="initials(user)"
            size="sm"
            class="flex-none"
          />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span class="truncate text-sm font-medium text-highlighted">{{ user?.name || user?.login }}</span>
              <KStatusBadge
                :tone="me?.isOwner ? 'primary' : 'neutral'"
                :label="me?.isOwner ? 'Owner' : 'You'"
              />
            </div>
            <div class="text-sm text-muted">
              @{{ user?.login }}
            </div>
          </div>
        </KInset>

        <KInset
          v-for="m in others"
          :key="m.login"
          class="flex items-center gap-3"
        >
          <UAvatar
            :src="m.avatarUrl ?? undefined"
            :alt="m.name || m.login"
            :text="initials(m)"
            size="sm"
            class="flex-none"
          />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span class="truncate text-sm font-medium text-highlighted">{{ m.name || m.login }}</span>
              <KStatusBadge
                v-if="m.isOwner"
                tone="primary"
                label="Owner"
              />
            </div>
            <div class="text-sm text-muted">
              @{{ m.login }}
            </div>
          </div>
          <UDropdownMenu
            v-if="isOwner"
            :items="memberActions(m)"
            :content="{ align: 'end' }"
          >
            <KIconButton
              icon="i-lucide-ellipsis-vertical"
              :label="`Actions for ${m.login}`"
            />
          </UDropdownMenu>
        </KInset>

        <template v-if="isOwner">
          <KInset
            v-for="i in invites"
            :key="`invite-${i.id}`"
            class="flex items-center gap-3 border-dashed"
          >
            <span class="grid size-7 flex-none place-items-center rounded-md bg-accented text-muted">
              <UIcon
                name="i-lucide-link"
                class="size-3.5"
              />
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <span class="truncate text-sm font-medium text-highlighted">Invite link</span>
                <KStatusBadge
                  tone="neutral"
                  label="Pending"
                />
              </div>
              <div class="truncate text-sm text-muted">
                expires {{ expiresIn(i.expiresAt) }}<template v-if="i.createdBy">
                  · @{{ i.createdBy }}
                </template>
              </div>
            </div>
            <KIconButton
              v-if="inviteUrls[i.id]"
              icon="i-lucide-copy"
              label="Copy invite link"
              @click="copyInvite(i.id)"
            />
            <KIconButton
              icon="i-lucide-x"
              :loading="revoking === i.id"
              label="Revoke invite link"
              @click="revoke(i.id)"
            />
          </KInset>

          <button
            type="button"
            class="k-dashed flex cursor-pointer items-center gap-3 rounded-md bg-elevated px-3.5 py-3 text-left text-sm font-medium text-default disabled:opacity-60"
            :disabled="inviting"
            @click="invite"
          >
            <span class="grid size-7 flex-none place-items-center rounded-md border border-accented text-primary">
              <KSpinner
                v-if="inviting"
                class="size-3.5"
              />
              <UIcon
                v-else
                name="i-lucide-plus"
                class="size-3.5"
              />
            </span>
            Create invite link
          </button>
        </template>
      </div>

      <KConfirmModal
        v-model:open="confirmingRemove"
        :title="`Remove @${removeTarget}?`"
        description="This cannot be undone."
        detail="They lose access right away and can only come back with a new invite link."
        confirm-label="Remove"
        :loading="removing"
        @confirm="remove"
      />
    </KPanel>
  </div>
</template>
