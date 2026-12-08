const VARIANT_PREFIX = /^(?:(?:\[[^\]]+\]|[a-z0-9/_-]+):)*/

const DISALLOWED_SIZES = /^text-(?:3xs|2xs|2sm|base|lg|[3-9]xl)(?:\/\S+)?$/
const RARE_DISPLAY_SIZE = /^text-2xl(?:\/\S+)?$/
const ARBITRARY_FONT_SIZE = /^text-\[\d+(?:\.\d+)?(?:px|rem|em)\](?:\/\S+)?$/
const UPPERCASE_TRACKING = /^(?:uppercase|tracking-(?:wider|widest))$/
const MONO_CLASS = /^(?:k-mono|font-mono)$/
const COLORED_STATUS_BG = /^bg-\(--(?:primary|status-[a-z]+)-bg\)$/
const VISIBLE_BORDER = /^(?:border(?:-(?:[trblxyse]|muted|default|accented|primary|error|warning|success|\(--\S+\)|\d+))?|ring(?:-(?:1|2|4|8|muted|default|accented|primary|error|\(--\S+\)))?)$/
const GRAY_TEXT = /^text-(?:muted|dimmed|default)$/
const DASH_CHAR = /[—–]/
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
export const noUBadge = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const scriptVisitor = {
      ImportSpecifier(node) {
        if (node.imported.name === 'UBadge') {
          context.report({ node, message: 'Use KStatusBadge or KLastUsedBadge instead of UBadge.' })
        }
      },
    }
    const templateVisitor = {
      VElement(el) {
        if (el.rawName === 'UBadge') {
          context.report({ node: el.startTag, message: 'Use KStatusBadge or KLastUsedBadge instead of UBadge.' })
        }
      },
    }
    if (context.sourceCode.parserServices?.defineTemplateBodyVisitor) {
      return context.sourceCode.parserServices.defineTemplateBodyVisitor(templateVisitor, scriptVisitor)
    }
    return scriptVisitor
  },
}

// Geist Sans labels stay sentence case without uppercase or wide tracking.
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

// Keep the dashboard on a tight 3+1 font-size scale: text-xs, text-sm, text-xl (and rare text-2xl).
export const typeScale = {
  meta: {
    type: 'problem',
    schema: [{
      type: 'object',
      properties: { allow2xl: { type: 'boolean' }, allow: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    }],
  },
  create(context) {
    const allow2xl = context.options[0]?.allow2xl === true
    const allow = new Set(context.options[0]?.allow)
    return visitStringTokens(context, (node, value) => {
      for (const raw of splitClasses(value)) {
        const token = stripVariants(raw)
        if (allow.has(token)) continue
        if (DISALLOWED_SIZES.test(token) || ARBITRARY_FONT_SIZE.test(token)) {
          context.report({ node, message: `Font size ${raw} is outside the design scale; use text-xs, text-sm, or text-xl.` })
        }
        else if (!allow2xl && RARE_DISPLAY_SIZE.test(token)) {
          context.report({ node, message: `text-2xl is reserved for rare page/brand display titles (KTopBar, KLogo, KMetric); use text-xl instead.` })
        }
      }
    })
  },
}

// Hover and active fills are bg-hover on bg-base / bg-default and bg-accented on bg-elevated.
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

// Never use em-dashes or en-dashes in UI code, copy, or comments (CLAUDE.md rule 5).
export const noDashes = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const check = (node, value) => {
      if (typeof value === 'string' && DASH_CHAR.test(value)) {
        context.report({ node, message: 'Do not use em-dashes or en-dashes; use a plain hyphen, colon, comma, or separate sentences.' })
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
      VText(node) {
        check(node, node.value)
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
