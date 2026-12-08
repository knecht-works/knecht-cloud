export interface Section {
  label: string
  icon?: string
  to: string
}

// A section whose path prefixes another section's matches only itself.
export function isSectionActive(sections: Section[], to: string, path: string) {
  const hasChildSection = sections.some(s => s.to !== to && s.to.startsWith(`${to}/`))
  return hasChildSection ? path === to : path.startsWith(to)
}
