const VARIANT_PREFIX = /^(?:(?:\[[^\]]+\]|[a-z0-9@/_-]+):)*/

const DISALLOWED_SIZES = /^text-(?:3xs|2xs|2sm|[3-9]xl)(?:\/\S+)?$/
const ARBITRARY_FONT_SIZE = /^text-\[\d+(?:\.\d+)?(?:px|rem|em)\](?:\/\S+)?$/
const UPPERCASE_TRACKING = /^(?:uppercase|tracking-(?:wider|widest))$/
const MONO_CLASS = /^(?:k-mono|font-mono)$/
const COLORED_STATUS_BG = /^bg-\(--(?:primary|status-[a-z]+)-bg\)$/
const VISIBLE_BORDER = /^(?:border(?:-(?:[trblxyse]|muted|default|accented|primary|error|warning|success|\(--\S+\)|\d+))?|ring(?:-(?:1|2|4|8|muted|default|accented|primary|error|\(--\S+\)))?)$/
const GRAY_TEXT = /^text-(?:muted|dimmed|default)$/
const DASH_CHARS = /[\u2014\u2013]/g
const TALL_PADDING = /^py-(?:[89]|\d{2,})$/
const ROW_ALIGN = /^(?:justify-(?:start|end)|ml-auto|ms-auto|self-(?:start|end)|items-end|text-(?:left|right))$/
const SIDE_COLUMN = /^grid-cols-\[minmax\(0,1fr\)_clamp\(/
const HOVER_FILL = /(?:^|[:-])(?:hover|data-highlighted):(?:[a-z-]+:)*bg-(base|default|elevated|muted)$/

const STATUS_WORDS = /\b(?:ok|failed|running|waiting|receiving|connected|disconnected|offline|online|idle|error|pending|paused|stopped|archived|active|live|cancelled|queued|no authentication|not connected)\b/i
const STATUS_EXPR = /\b(?:statusMeta|RUN_STATUS_META|runStatusMeta|projectStatusMeta|rowStatus|systemLine|statusText|statusLabel)\b|\bstate\.text\b/

function stripVariants(token) {
  return token.replace(VARIANT_PREFIX, '').replace(/!$/, '')
}

function splitClasses(str) {
  return typeof str === 'string' ? str.trim().split(/\s+/).filter(Boolean) : []
}

function getAttr(el, key) {
  return el.startTag.attributes.find(a => !a.directive && a.key.name === key)
}

function getBound(el, key) {
  return el.startTag.attributes.find(a => a.directive && a.key.name.name === 'bind' && a.key.argument?.name === key)
}

function exprStrings(expr) {
  if (!expr) return []
  if (expr.type === 'Literal' && typeof expr.value === 'string') return [expr.value]
  if (expr.type === 'TemplateLiteral') return expr.quasis.map(q => q.value.raw)
  if (expr.type === 'ConditionalExpression') return [...exprStrings(expr.consequent), ...exprStrings(expr.alternate)]
  if (expr.type === 'LogicalExpression') return [...exprStrings(expr.left), ...exprStrings(expr.right)]
  if (expr.type === 'ArrayExpression') return expr.elements.flatMap(e => exprStrings(e))
  if (expr.type === 'ObjectExpression') return expr.properties.flatMap(p => (p.type === 'Property' && p.key.type === 'Literal' ? [String(p.key.value)] : []))
  return []
}

function hasColoredBg(tokens) {
  return tokens.some(t => COLORED_STATUS_BG.test(stripVariants(t)))
}

function hasVisibleBorder(tokens) {
  const stripped = tokens.map(stripVariants)
  if (stripped.includes('border-transparent') || stripped.includes('border-0')) {
    return stripped.some(t => /^ring(?:-(?:1|2|4|8|muted|default|accented|primary|error|\(--\S+\)))?$/.test(t))
  }
  return stripped.some(t => VISIBLE_BORDER.test(t) && t !== 'border-transparent' && t !== 'border-0' && t !== 'ring-0')
}

function hasGrayText(tokens) {
  return tokens.some(t => GRAY_TEXT.test(stripVariants(t)))
}

function visitStringTokens(context, check) {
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
      if (node.key.name === 'class') check(node, node.value?.value)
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
}

// Use KStatusBadge or KLastUsedBadge instead of Nuxt UI's UBadge.
function forbidComponent(name, message) {
  return {
    meta: { type: 'problem', schema: [] },
    create(context) {
      const scriptVisitor = {
        ImportSpecifier(node) {
          if (node.imported.name === name) context.report({ node, message })
        },
      }
      const templateVisitor = {
        VElement(el) {
          if (el.rawName === name) context.report({ node: el.startTag, message })
        },
      }
      if (context.sourceCode.parserServices?.defineTemplateBodyVisitor) {
        return context.sourceCode.parserServices.defineTemplateBodyVisitor(templateVisitor, scriptVisitor)
      }
      return scriptVisitor
    },
  }
}

export const noUBadge = forbidComponent('UBadge', 'Use KStatusBadge or KLastUsedBadge instead of UBadge.')

export const noUModal = forbidComponent('UModal', 'Use KModal instead of UModal, it sets the width and the footer.')

export const noUAlert = forbidComponent('UAlert', 'Use KAlertBanner instead of UAlert.')

// Geist Sans labels stay sentence case without uppercase or wide tracking.
function forbidClass(name, message) {
  return {
    meta: { type: 'problem', schema: [] },
    create(context) {
      return visitStringTokens(context, (node, value) => {
        if (splitClasses(value).some(t => stripVariants(t) === name)) context.report({ node, message })
      })
    },
  }
}

export const inlineLink = forbidClass('underline', 'Use KLink for a link inside text instead of a hand-built underline.')

export const spinner = forbidClass('animate-spin', 'Use KSpinner instead of a hand-built spinning icon.')

export const noShadow = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitStringTokens(context, (node, value) => {
      const hit = splitClasses(value).find(t => /^(?:drop-)?shadow(?:-(?!none$).+)?$/.test(stripVariants(t)))
      if (hit) context.report({ node, message: `Knecht is flat; remove ${hit} and separate surfaces with a border or a surface step.` })
    })
  },
}

export const inset = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    if (!context.sourceCode.parserServices?.defineTemplateBodyVisitor) return {}
    return context.sourceCode.parserServices.defineTemplateBodyVisitor({
      VElement(el) {
        const tokens = splitClasses(getAttr(el, 'class')?.value?.value ?? '')
        if (el.rawName === 'button' || tokens.some(t => t.includes('hover:'))) return
        if (tokens.includes('bg-elevated') && tokens.includes('border-default') && tokens.some(t => /^rounded-(?:md|lg)$/.test(t)) && tokens.some(t => /^p[xy]?-/.test(t))) {
          context.report({ node: el.startTag, message: 'Use KInset for an elevated box inside a card or modal instead of hand-built markup.' })
        }
      },
    })
  },
}

export const badgeTone = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    if (!context.sourceCode.parserServices?.defineTemplateBodyVisitor) return {}
    return context.sourceCode.parserServices.defineTemplateBodyVisitor({
      VElement(el) {
        if (el.rawName !== 'KStatusBadge') return
        const meta = getBound(el, 'meta')
        if (meta?.value?.expression?.type === 'ObjectExpression') {
          context.report({ node: meta, message: 'Use tone and label on KStatusBadge instead of an inline meta object.' })
        }
      },
    })
  },
}

export const noUppercaseLabel = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitStringTokens(context, (node, value) => {
      for (const raw of splitClasses(value)) {
        if (UPPERCASE_TRACKING.test(stripVariants(raw))) {
          context.report({ node, message: `Avoid ${raw}; keep Geist Sans labels in sentence case with default tracking.` })
        }
      }
    })
  },
}

export const typeScale = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitStringTokens(context, (node, value) => {
      for (const raw of splitClasses(value)) {
        const token = stripVariants(raw)
        if (DISALLOWED_SIZES.test(token) || ARBITRARY_FONT_SIZE.test(token)) {
          context.report({ node, message: `Font size ${raw} is outside the design scale; use text-xs to text-2xl.` })
        }
      }
    })
  },
}

// Full-width rows hover with bg-elevated; the files that hold them opt in with allowElevated.
export const hoverFill = {
  meta: {
    type: 'problem',
    schema: [{
      type: 'object',
      properties: { allowElevated: { type: 'boolean' } },
      additionalProperties: false,
    }],
  },
  create(context) {
    const allowElevated = context.options[0]?.allowElevated === true
    return visitStringTokens(context, (node, value) => {
      for (const raw of splitClasses(value)) {
        const surface = HOVER_FILL.exec(raw.replace(/!$/, ''))?.[1]
        if (!surface || (surface === 'elevated' && allowElevated)) continue
        context.report({ node, message: surface === 'elevated'
          ? `Hover fill ${raw} is reserved for full-width rows; use bg-hover on bg-base or bg-default and bg-accented on bg-elevated, or allow this file in eslint.config.mjs.`
          : `Hover fill ${raw} is not visible; use bg-hover on bg-base or bg-default and bg-accented on bg-elevated.` })
      }
    })
  },
}

// Centered placeholder blocks (empty list, not found, all clear) go through KEmptyState.
export const emptyState = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    if (!context.sourceCode.parserServices?.defineTemplateBodyVisitor) return {}
    return context.sourceCode.parserServices.defineTemplateBodyVisitor({
      VElement(el) {
        const tokens = splitClasses(getAttr(el, 'class')?.value?.value ?? '').map(stripVariants)
        if (tokens.includes('flex-col') && tokens.includes('items-center') && tokens.some(t => TALL_PADDING.test(t))) {
          context.report({ node: el.startTag, message: 'Use KEmptyState for a centered placeholder block instead of hand-built markup.' })
        }
      },
    })
  },
}

export const settingRowAlign = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    if (!context.sourceCode.parserServices?.defineTemplateBodyVisitor) return {}
    return context.sourceCode.parserServices.defineTemplateBodyVisitor({
      VElement(el) {
        if (el.parent.type !== 'VElement' || el.parent.rawName !== 'KSettingRow') return
        const aligned = splitClasses(getAttr(el, 'class')?.value?.value ?? '').find(t => ROW_ALIGN.test(stripVariants(t)))
        if (aligned) context.report({ node: el.startTag, message: `KSettingRow aligns its control on its own, remove ${aligned}.` })
      },
    })
  },
}

export const sideColumn = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitStringTokens(context, (node, value) => {
      if (splitClasses(value).some(t => SIDE_COLUMN.test(stripVariants(t)))) {
        context.report({ node, message: 'Use KSideColumn for a page with a column beside its content.' })
      }
    })
  },
}

// Reserve k-mono / font-mono strictly for real code, logs, terminal output, diffs, URLs, slash commands, and variable paths.
export const rareMono = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitStringTokens(context, (node, value) => {
      for (const raw of splitClasses(value)) {
        if (MONO_CLASS.test(stripVariants(raw))) {
          context.report({ node, message: `Avoid ${raw} in general UI; reserve monospace strictly for code, logs, URLs, commands, and variable paths.` })
        }
      }
    })
  },
}

// Colored status surfaces (--primary-bg, --status-*-bg) are always borderless and never use neutral gray text inside.
export const statusSurface = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    if (!context.sourceCode.parserServices?.defineTemplateBodyVisitor) return {}
    return context.sourceCode.parserServices.defineTemplateBodyVisitor({
      VElement(el) {
        const staticTokens = splitClasses(getAttr(el, 'class')?.value?.value ?? '')
        const boundClass = getBound(el, 'class')
        const branches = boundClass?.value?.expression ? exprStrings(boundClass.value.expression) : []

        const staticColored = hasColoredBg(staticTokens)
        const coloredBranches = branches.filter(b => hasColoredBg(splitClasses(b)))
        if (!staticColored && !coloredBranches.length) return

        const checkSets = staticColored
          ? [staticTokens]
          : coloredBranches.map(b => [...staticTokens, ...splitClasses(b)])

        for (const tokens of checkSets) {
          if (hasVisibleBorder(tokens)) {
            context.report({ node: el.startTag, message: 'Colored status surfaces must be borderless; remove border/ring classes or add border-transparent.' })
            break
          }
        }
        for (const tokens of checkSets) {
          if (hasGrayText(tokens)) {
            context.report({ node: el.startTag, message: 'Do not use neutral gray text (text-muted/dimmed/default) on a colored status surface; use the matching status text color or text-highlighted.' })
            break
          }
        }

        // Only inspect static text classes on direct children when the element itself is statically colored.
        if (staticColored) {
          for (const child of el.children) {
            if (child.type !== 'VElement') continue
            const childStatic = splitClasses(getAttr(child, 'class')?.value?.value ?? '')
            if (hasGrayText(childStatic)) {
              context.report({ node: child.startTag, message: 'Do not use neutral gray text (text-muted/dimmed/default) inside a colored status surface.' })
            }
          }
        }
      },
    })
  },
}

// Never place KStatusDot before status text; status text or KStatusBadge suffices.
export const noStatusDotWithText = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    if (!context.sourceCode.parserServices?.defineTemplateBodyVisitor) return {}
    const filename = context.filename ?? ''
    const sourceCode = context.sourceCode

    function inspectNode(node) {
      if (node.type === 'VText') {
        if (STATUS_WORDS.test(node.value)) return `status text "${node.value.trim()}"`
      }
      else if (node.type === 'VExpressionContainer' && node.expression) {
        const text = sourceCode.getText(node.expression)
        if (STATUS_EXPR.test(text)) return `status expression "${text}"`
      }
      else if (node.type === 'VElement') {
        for (const child of node.children) {
          const hit = inspectNode(child)
          if (hit) return hit
        }
      }
      return null
    }

    return context.sourceCode.parserServices.defineTemplateBodyVisitor({
      VElement(el) {
        if (el.rawName !== 'KStatusDot') return
        if (/(?:StatusBadge|TopBar)\.vue$/.test(filename)) {
          context.report({ node: el.startTag, message: 'Do not place KStatusDot inside a status badge or top bar eyebrow.' })
          return
        }
        const parent = el.parent
        if (!parent || parent.type !== 'VElement') return
        for (const sibling of parent.children) {
          if (sibling === el) continue
          const hit = inspectNode(sibling)
          if (hit) {
            context.report({ node: el.startTag, message: `Never place KStatusDot next to ${hit}; use KStatusBadge or plain status text instead.` })
            return
          }
        }
      },
    })
  },
}

// Never use em-dashes or en-dashes in UI code, copy, or comments (AGENTS.md rule 5).
export const noDashes = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return {
      Program() {
        const { sourceCode } = context
        for (const match of sourceCode.text.matchAll(DASH_CHARS)) {
          const start = sourceCode.getLocFromIndex(match.index)
          context.report({ loc: { start, end: sourceCode.getLocFromIndex(match.index + 1) }, message: 'Do not use em-dashes or en-dashes; use a plain hyphen, colon, comma, or separate sentences.' })
        }
      },
    }
  },
}
