const CONTROLS = new Set(['UInput', 'UInputNumber', 'USelect', 'USelectMenu', 'UTextarea', 'KSecretField', 'KCodeInput', 'KPasswordInput', 'KUnitInput'])
const ROW_CONTROLS = new Set(['UInput', 'UInputNumber', 'USelect', 'USelectMenu', 'KSecretField', 'KCodeInput', 'KPasswordInput', 'KUnitInput'])
const THEMED = new Set(['UFormField', 'UInput', 'UInputNumber', 'USelect', 'USelectMenu', 'UTextarea', 'UButton'])
const SPACED = new Set(['UFormField', 'UInput', 'UInputNumber', 'USelect', 'USelectMenu', 'UTextarea', 'KSecretField', 'KCodeInput', 'KPasswordInput', 'KUnitInput'])

const name = el => el.rawName
const attr = (el, key) => el.startTag.attributes.find(a => !a.directive && a.key.name === key)
const bound = (el, key) => el.startTag.attributes.find(a => a.directive && a.key.name.name === 'bind' && a.key.argument?.name === key)
const hasAttr = (el, key) => !!(attr(el, key) || bound(el, key))
const visitor = (context, handlers) => context.sourceCode.parserServices.defineTemplateBodyVisitor(handlers)

function staticSize(el) {
  if (bound(el, 'size')) return null
  return attr(el, 'size')?.value?.value ?? (name(el) === 'KIconButton' ? 'sm' : 'md')
}

function classes(el) {
  return (attr(el, 'class')?.value?.value ?? '').split(/\s+/)
}

// A control and a button side by side are only the same height at the same size
// (app.config.ts aligns the size scales of both).
export const controlRowSize = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitor(context, {
      VElement(el) {
        const cls = classes(el)
        const row = cls.includes('flex') && !cls.includes('flex-col')
        if (!row) return
        const kids = el.children.filter(c => c.type === 'VElement')
        const controls = kids.filter(c => ROW_CONTROLS.has(name(c)))
        const buttons = kids.filter(c => name(c) === 'UButton' || name(c) === 'KIconButton')
        if (!controls.length || !buttons.length) return
        const sizes = controls.map(staticSize).filter(Boolean)
        if (!sizes.length) return
        for (const b of buttons) {
          const size = staticSize(b)
          if (size && !sizes.includes(size)) {
            context.report({ node: b.startTag, message: `This button sits next to a ${sizes[0]} control, give it size="${sizes[0]}".` })
          }
        }
      },
    })
  },
}

// Field labels come from UFormField (or KSettingRow on settings pages), so they look the same everywhere.
export const labeledControl = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitor(context, {
      VElement(el) {
        if (!CONTROLS.has(name(el))) return
        if (hasAttr(el, 'aria-label') || hasAttr(el, 'aria-labelledby')) return
        for (let p = el.parent; p && p.type === 'VElement'; p = p.parent) {
          if (name(p) === 'UFormField' || name(p) === 'KSettingRow') return
        }
        context.report({ node: el.startTag, message: 'Label this control with a UFormField, or give it an aria-label when it has no visible label.' })
      },
    })
  },
}

// Form components look the same everywhere: their theme lives in app.config.ts
// (or in one K field component), never in a per-use `ui` or margin.
export const themedOnly = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitor(context, {
      VElement(el) {
        if (THEMED.has(name(el)) && hasAttr(el, 'ui')) {
          context.report({ node: el.startTag, message: `Style ${name(el)} in app.config.ts or a K field component, not with ui.` })
        }
        if (SPACED.has(name(el)) && classes(el).some(c => /^(?:[a-z0-9]+:)*-?m[trblxyse]?-/.test(c))) {
          context.report({ node: el.startTag, message: `Space ${name(el)} from its container (gap, UFormField), not with a margin.` })
        }
      },
    })
  },
}

// Fields use the default size and toolbars sm; only the compact editors (turned
// off for them in eslint.config.mjs) pick another one.
export const defaultControlSize = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitor(context, {
      VElement(el) {
        if (CONTROLS.has(name(el)) && hasAttr(el, 'size') && staticSize(el) !== 'sm') {
          context.report({ node: el.startTag, message: `Leave ${name(el)} at the default size (sm in a toolbar); only the compact editors set another.` })
        }
      },
    })
  },
}

// A button's size, spacing and shape come from its size prop (app.config.ts), so a
// class must not override them. Layout around the button (margins, w-full, self-*) stays allowed.
const BUTTON_OVERRIDE = /^-?(?:size|h|min-h|max-h|min-w|max-w|p[xytrblse]?|gap|rounded(?:-[a-z]+)?|leading|font|text-(?:xs|sm|base|lg|[2-9]?xl|\d|\[))(?:-|$)|^w-(?!full$)/

export const buttonClasses = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitor(context, {
      VElement(el) {
        if (name(el) !== 'UButton') return
        const overrides = classes(el).filter(c => BUTTON_OVERRIDE.test(c.replace(/^(?:[a-z0-9/[\]-]+:)*/, '').replace(/!$/, '')))
        if (overrides.length) {
          context.report({ node: el.startTag, message: `Size the button with its size prop, not with ${overrides.join(' ')}.` })
        }
      },
    })
  },
}

// A button says what it does with an icon or a label, not both. A trailing icon
// (the arrow of the GitHub sign-in) may go with them.
export const iconOrLabel = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitor(context, {
      VElement(el) {
        if (name(el) !== 'UButton') return
        const icon = hasAttr(el, 'icon') || hasAttr(el, 'leading-icon')
        const text = hasAttr(el, 'label') || el.children.some(c => (c.type === 'VText' && c.value.trim()) || c.type === 'VExpressionContainer'
          || (c.type === 'VElement' && !(c.rawName === 'template' && c.startTag.attributes.some(a => a.directive && a.key.name.name === 'slot' && ['leading', 'trailing'].includes(a.key.argument?.name)))))
        const trailing = hasAttr(el, 'trailing-icon') || hasAttr(el, 'trailing') || el.children.some(c => c.type === 'VElement' && c.rawName === 'template' && c.startTag.attributes.some(a => a.directive && a.key.name.name === 'slot' && a.key.argument?.name === 'trailing'))
        if (icon && text && !trailing) {
          context.report({ node: el.startTag, message: 'Give this button an icon or a label, not both.' })
        }
      },
    })
  },
}

export const iconButton = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitor(context, {
      VElement(el) {
        if (name(el) !== 'UButton' || !hasAttr(el, 'icon') || hasAttr(el, 'trailing-icon') || hasButtonText(el)) return
        context.report({ node: el.startTag, message: 'Use KIconButton for a button that shows only an icon, its label becomes the tooltip and the aria-label.' })
      },
    })
  },
}

export const helpBelow = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitor(context, {
      VElement(el) {
        if (name(el) !== 'UFormField') return
        for (const key of ['hint', 'description']) {
          const found = attr(el, key) || bound(el, key)
          if (found) context.report({ node: found, message: `Put the field's description below it with "help", not "${key}".` })
        }
      },
    })
  },
}

const ALLOWED_BUTTON_COLORS = new Set(['primary', 'neutral', 'error'])
const ALLOWED_BUTTON_VARIANTS = new Set(['solid', 'subtle', 'ghost'])

function stringLiterals(expr) {
  if (!expr) return []
  if (expr.type === 'Literal' && typeof expr.value === 'string') return [expr.value]
  if (expr.type === 'ConditionalExpression') return [...stringLiterals(expr.consequent), ...stringLiterals(expr.alternate)]
  if (expr.type === 'LogicalExpression') return [...stringLiterals(expr.left), ...stringLiterals(expr.right)]
  return []
}

function hasButtonText(el) {
  return hasAttr(el, 'label') || el.children.some(c =>
    (c.type === 'VText' && c.value.trim())
    || c.type === 'VExpressionContainer'
    || (c.type === 'VElement' && !(c.rawName === 'template' && c.startTag.attributes.some(a => a.directive && a.key.name.name === 'slot' && ['leading', 'trailing'].includes(a.key.argument?.name)))),
  )
}

// Only three button styles exist: solid (primary/neutral/error), subtle (neutral), and icon-only ghost (neutral).
export const buttonVariant = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return visitor(context, {
      VElement(el) {
        if (name(el) !== 'UButton' && name(el) !== 'KUploadButton') return
        const staticColor = attr(el, 'color')?.value?.value
        const boundColor = bound(el, 'color')
        const staticVariant = attr(el, 'variant')?.value?.value
        const boundVariant = bound(el, 'variant')

        const colors = boundColor ? stringLiterals(boundColor.value?.expression) : [staticColor ?? 'primary']
        const variants = boundVariant ? stringLiterals(boundVariant.value?.expression) : [staticVariant ?? 'solid']

        for (const c of colors) {
          if (!ALLOWED_BUTTON_COLORS.has(c)) {
            context.report({ node: el.startTag, message: `Button color "${c}" is not allowed; use primary, neutral, or error.` })
          }
        }

        for (const v of variants) {
          if (!ALLOWED_BUTTON_VARIANTS.has(v)) {
            context.report({ node: el.startTag, message: `Button variant "${v}" is not allowed; use solid, subtle (neutral), or ghost (neutral icon-only).` })
          }
        }

        const staticColorOnly = !boundColor ? (staticColor ?? 'primary') : null
        const staticVariantOnly = !boundVariant ? (staticVariant ?? 'solid') : null

        if (staticVariantOnly === 'ghost' && hasButtonText(el)) {
          context.report({ node: el.startTag, message: 'Ghost buttons are for icons only; use variant="subtle" for text actions.' })
        }

        if ((staticVariantOnly === 'subtle' || staticVariantOnly === 'ghost') && staticColorOnly && staticColorOnly !== 'neutral') {
          context.report({ node: el.startTag, message: `Variant "${staticVariantOnly}" is only allowed with color="neutral".` })
        }
        else if (staticVariantOnly && (staticVariantOnly === 'subtle' || staticVariantOnly === 'ghost') && boundColor) {
          for (const c of colors) {
            if (c !== 'neutral') {
              context.report({ node: el.startTag, message: `Variant "${staticVariantOnly}" is only allowed with color="neutral".` })
            }
          }
        }
        else if (staticColorOnly && staticColorOnly !== 'neutral' && boundVariant) {
          for (const v of variants) {
            if (v === 'subtle' || v === 'ghost') {
              context.report({ node: el.startTag, message: `Variant "${v}" is only allowed with color="neutral".` })
            }
          }
        }
      },
    })
  },
}
