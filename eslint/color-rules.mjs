const VARIANT_PREFIX = /^(?:(?:\[[^\]]+\]|[a-z0-9/_-]+):)*/

const RAW_NEUTRAL_PALETTE = /^(?:bg|text|border|ring|divide|outline|fill|stroke)-(?:zinc|neutral|gray|slate|stone)-(?:\d+|\[)/
const RAW_COLOR_PALETTE = /^(?:bg|text|border|ring|divide|outline|fill|stroke)-(?:red|green|lime|emerald|amber|orange|yellow|blue|indigo|violet|purple|rose|pink|cyan|teal|sky|fuchsia)-(?:\d+|\[)/
const RAW_HEX_CLASS = /^(?:bg|text|border|ring|divide|outline|fill|stroke)-\[#[0-9a-fA-F]{3,8}\]$/
const BG_MUTED = /^bg-muted(?:\/\S+)?$/
// Matches color utilities with an alpha slash like bg-elevated/50 or border-(--status-error)/60,
// while leaving typography line-height classes (text-sm/5, text-xs/4) and bg-black/* scrims alone.
const COLOR_OPACITY = /^(?:(?:bg|border|ring|divide|outline|fill|stroke)-(?!black\/)\S+|text-(?:highlighted|default|toned|muted|dimmed|primary|error|warning|success|info|accent-\S+|\(--\S+\)))\/(?:\d+|\[[^\]]+\])$/
const TEXT_TONED = /^text-toned$/
const LEGACY_SURFACE = /--surface-[a-z-]+\b/g
const LEGACY_ACCENT = /--(?:accent-[a-z-]+|lime-950|status-violet|primary-muted|primary-border|status-[a-z-]+-border)\b/g
const LEGACY_ACCENT_CLASS = /^(?:bg|text|border|ring|fill|stroke)-accent-(?:mint|orange|violet)$/
const DEPRECATED_UI_BG = /--ui-bg-muted\b/g
const DEPRECATED_TEXT = /--(?:ui-)?text-toned\b/g
const COLOR_MIX = /color-mix\(/g
const RAW_COLOR_FN = /\b(?:oklch|oklab|rgba?|hsla?)\(/

function stripVariants(token) {
  return token.replace(VARIANT_PREFIX, '').replace(/!$/, '')
}

function findIssues(value) {
  const issues = []

  for (const [match] of value.matchAll(LEGACY_SURFACE)) {
    issues.push(`Replace ${match} with bg-base/default/elevated/accented (or var(--ui-bg*)).`)
  }

  for (const [match] of value.matchAll(LEGACY_ACCENT)) {
    issues.push(`Replace ${match} with --primary/--primary-bg/--on-primary or --status-{orange,amber,error}.`)
  }

  for (const [match] of value.matchAll(DEPRECATED_UI_BG)) {
    issues.push(`Replace ${match} with --ui-bg-base, --ui-bg, --ui-bg-elevated, or --ui-bg-accented.`)
  }

  for (const [match] of value.matchAll(DEPRECATED_TEXT)) {
    issues.push(`Replace ${match} with --text-default or --text-muted.`)
  }

  if (COLOR_MIX.test(value)) {
    COLOR_MIX.lastIndex = 0
    issues.push('Use a solid color token (--ui-bg*, --primary-bg, --status-*-bg) instead of color-mix().')
  }

  if (RAW_COLOR_FN.test(value)) {
    issues.push('Use a color token (var(--...)) or a token class instead of a raw color value.')
  }

  for (const raw of value.split(/\s+/)) {
    if (!raw) continue
    const token = stripVariants(raw)
    if (RAW_NEUTRAL_PALETTE.test(token)) {
      issues.push(`Use a semantic neutral token instead of ${raw}.`)
    }
    else if (RAW_COLOR_PALETTE.test(token)) {
      issues.push(`Use a semantic status/chart/brand token instead of Tailwind color ${raw}.`)
    }
    else if (RAW_HEX_CLASS.test(token)) {
      issues.push(`Use a design token (--brand-*, --chart-*, or semantic neutral) instead of ${raw}.`)
    }
    else if (BG_MUTED.test(token)) {
      issues.push(`Use bg-base, bg-default, bg-elevated, or bg-accented instead of ${raw}.`)
    }
    else if (COLOR_OPACITY.test(token)) {
      issues.push(`Use a solid color token instead of opacity utility ${raw}.`)
    }
    else if (TEXT_TONED.test(token)) {
      issues.push(`Use text-default or text-muted instead of ${raw}.`)
    }
    else if (LEGACY_ACCENT_CLASS.test(token)) {
      issues.push(`Use primary or (--status-orange / --status-amber) instead of ${raw}.`)
    }
  }

  return issues
}

// Keep neutral and status colors on one shared solid token system for app code and Nuxt UI:
// 4 surfaces (bg-base, bg-default, bg-elevated, bg-accented),
// 4 neutral text levels (text-highlighted, text-default, text-muted, text-dimmed),
// solid status -bg tokens, and --chart-*/--brand-* tokens for data and logos.
export const neutralTokens = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const check = (node, value) => {
      if (typeof value !== 'string' || !value.trim()) return
      for (const message of findIssues(value)) {
        context.report({ node, message })
      }
    }

    const scriptVisitor = {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value)
      },
      TemplateElement(node) {
        check(node, node.value.raw)
      },
    }

    const templateVisitor = {
      'VAttribute[directive=false]'(node) {
        const attrName = node.key.name
        if (attrName === 'class' || attrName === 'style' || attrName === 'fill' || attrName === 'stroke' || attrName === 'color' || attrName === 'accent') {
          check(node, node.value?.value)
        }
      },
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value)
      },
      TemplateElement(node) {
        check(node, node.value.raw)
      },
    }

    if (context.sourceCode.parserServices?.defineTemplateBodyVisitor) {
      return context.sourceCode.parserServices.defineTemplateBodyVisitor(templateVisitor, scriptVisitor)
    }
    return scriptVisitor
  },
}
