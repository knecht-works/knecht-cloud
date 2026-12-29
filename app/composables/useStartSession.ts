import { useState } from '#imports'

// The header of a project owns the dialog, and its overview opens it from the next steps.
export function useStartSession(projectId: number) {
  return useState(`start-session:${projectId}`, () => false)
}
