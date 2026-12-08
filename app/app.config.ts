import { defineAppConfig } from '#imports'

// sm, md and lg match the button sizes below, so a control and a button of the
// same size are the same height (enforced by knecht-forms/control-row-size).
const controlSizes = {
  sm: { base: 'px-3 py-1.5 text-sm/5 gap-1.5', leadingIcon: 'size-4', trailingIcon: 'size-4', itemLeadingIcon: 'size-4' },
  md: { base: 'px-3 py-2 text-base/5 gap-2', leadingIcon: 'size-4', trailingIcon: 'size-4', itemLeadingIcon: 'size-4', itemTrailingIcon: 'size-4' },
  lg: { base: 'px-3 py-2.5 text-base/5 gap-2' },
}

// Nuxt UI drops sm fields to text-xs from md up, which shrinks the line height
// and makes them shorter than an sm button.
const smFieldText = [{ fixed: false, size: 'sm' as const, class: 'md:text-sm/5' }]

// Active fields sit on bg-elevated; disabled fields drop back to bg-default with a muted ring.
const fieldOutline = {
  base: 'disabled:opacity-100',
  outline: 'bg-elevated disabled:bg-default disabled:ring-muted disabled:text-muted',
}

const pointer = {
  slots: {
    // Pointer cursor on the trigger and on each option; disabled states still
    // get cursor-not-allowed from the base theme's data-disabled variants.
    base: `cursor-pointer ${fieldOutline.base}`,
    content: 'bg-elevated',
    item: 'cursor-pointer data-highlighted:not-data-disabled:before:bg-accented',
    itemTrailing: 'self-center',
  },
  variants: {
    size: {
      ...controlSizes,
      // A select trigger is a button, so it needs no 16px text against the iOS focus zoom.
      md: { ...controlSizes.md, base: 'px-3 py-2 text-sm/5 gap-2' },
      lg: { base: 'px-3 py-2.5 text-sm/5 gap-2' },
    },
    variant: { outline: `hover:bg-accented ${fieldOutline.outline}` },
  },
  compoundVariants: smFieldText,
}

export default defineAppConfig({
  ui: {
    // Lime "knecht" green is the brand accent; neutral chrome is zinc.
    colors: {
      primary: 'knecht',
      success: 'knecht',
      neutral: 'zinc',
    },
    button: {
      slots: {
        // `cursor-pointer` for every button; the disabled: variants in the base
        // theme still win for disabled/aria-disabled buttons (cursor-not-allowed).
        base: 'rounded-lg cursor-pointer',
      },
      variants: {
        size: {
          xs: {
            leadingIcon: 'size-3.5',
          },
          sm: {
            base: 'px-3 py-1.5 text-sm/5 font-medium',
            leadingIcon: 'size-4',
            trailingIcon: 'size-4',
          },
          md: {
            base: 'px-4 py-2 text-sm/5 font-medium',
          },
          lg: {
            base: 'px-5 py-2.5 text-sm/5 font-medium',
          },
        },

      },
      compoundVariants: [
        {
          variant: 'solid',
          class: 'disabled:opacity-40 aria-disabled:opacity-40',
        },
        { color: 'error', variant: 'solid', class: 'text-black' },
        { color: 'neutral', variant: 'ghost', class: 'hover:bg-accented active:bg-accented disabled:text-dimmed aria-disabled:text-dimmed disabled:opacity-100 aria-disabled:opacity-100' },
        { color: 'neutral', variant: 'subtle', class: 'hover:bg-accented active:bg-accented disabled:bg-default disabled:ring-muted disabled:text-dimmed aria-disabled:bg-default aria-disabled:ring-muted aria-disabled:text-dimmed disabled:opacity-100 aria-disabled:opacity-100' },
        { square: true, size: 'xs', class: 'p-1.25' },
        { square: true, size: 'sm', class: 'p-2' },
        { square: true, size: 'md', class: 'p-2' },
        { square: true, size: 'lg', class: 'p-2.5' },
      ],
    },
    input: { slots: { base: fieldOutline.base }, variants: { size: controlSizes, variant: { outline: fieldOutline.outline } }, compoundVariants: smFieldText },
    textarea: { slots: { base: fieldOutline.base }, variants: { size: controlSizes, variant: { outline: fieldOutline.outline } } },
    inputNumber: { slots: { base: fieldOutline.base }, variants: { size: { sm: controlSizes.sm.base, md: controlSizes.md.base, lg: controlSizes.lg.base }, variant: { outline: fieldOutline.outline } } },
    select: pointer,
    selectMenu: {
      ...pointer,
      // Selected items wrap onto more lines instead of being cut off.
      compoundVariants: [
        ...pointer.compoundVariants,
        { multiple: true, class: { base: 'h-auto', leading: 'items-start pt-2.5', trailing: 'items-start pt-2.5' } },
      ],
    },
    modal: {
      slots: { header: 'p-5 sm:pt-6 pe-16 sm:pe-16', title: 'text-sm', body: 'pt-3 sm:pt-5' },
      variants: { overlay: { true: { overlay: 'backdrop-blur-sm' } } },
    },
    formField: {
      variants: {
        orientation: { vertical: { container: 'mt-2' } },
      },
    },
    dropdownMenu: {
      slots: {
        item: 'cursor-pointer',
        itemLeadingIcon: 'self-center',
      },
      variants: {
        active: {
          true: { item: 'before:bg-hover' },
          false: { item: 'data-highlighted:before:bg-hover data-[state=open]:before:bg-hover' },
        },
        size: {
          md: { itemLeadingIcon: 'size-4' },
        },
      },
    },
    commandPalette: {
      variants: {
        active: {
          true: { item: 'before:bg-hover' },
          false: { item: 'data-highlighted:not-data-disabled:before:bg-hover' },
        },
      },
    },
    alert: {
      compoundVariants: [
        { color: 'primary', variant: 'soft', class: { root: 'bg-(--primary-bg) text-primary ring-0' } },
        { color: 'primary', variant: 'subtle', class: { root: 'bg-(--primary-bg) text-primary ring-0' } },
        { color: 'warning', variant: 'soft', class: { root: 'bg-(--status-amber-bg) text-(--status-amber) ring-0' } },
        { color: 'warning', variant: 'subtle', class: { root: 'bg-(--status-amber-bg) text-(--status-amber) ring-0' } },
        { color: 'error', variant: 'soft', class: { root: 'bg-(--status-error-bg) text-(--status-error) ring-0' } },
        { color: 'error', variant: 'subtle', class: { root: 'bg-(--status-error-bg) text-(--status-error) ring-0' } },
        { color: 'neutral', variant: 'soft', class: { root: 'bg-elevated text-default ring-0' } },
        { color: 'neutral', variant: 'subtle', class: { root: 'bg-elevated text-default ring-0' } },
      ],
    },
    chatMessage: {
      compoundVariants: [
        { color: 'neutral', variant: 'soft', class: { content: 'bg-elevated' } },
        { color: 'neutral', variant: 'subtle', class: { content: 'bg-elevated ring ring-default' } },
      ],
    },
    chatPrompt: {
      slots: { root: 'backdrop-blur-none' },
      variants: {
        variant: {
          outline: { root: 'bg-elevated ring ring-accented has-[textarea:disabled]:bg-default has-[textarea:disabled]:ring-muted has-[textarea:disabled]:cursor-not-allowed' },
          soft: { root: 'bg-elevated' },
          subtle: { root: 'bg-elevated ring ring-default' },
        },
      },
    },
    prose: {
      code: { variants: { color: { neutral: 'border-default bg-elevated' } } },
      pre: { slots: { header: 'border-default bg-elevated', base: 'border-default bg-elevated' } },
      table: { slots: { base: 'bg-elevated' } },
      thead: { base: 'bg-accented' },
      th: { base: 'border-default' },
      td: { base: 'border-default' },
    },
    checkbox: {
      variants: {
        disabled: {
          true: {
            root: 'opacity-100',
            base: 'cursor-not-allowed bg-default ring-muted',
            label: 'cursor-not-allowed text-dimmed',
            description: 'cursor-not-allowed text-dimmed',
          },
        },
      },
      compoundVariants: [
        { disabled: true, class: { indicator: 'bg-accented text-muted' } },
      ],
    },
    switch: {
      variants: {
        disabled: {
          true: {
            root: 'opacity-100',
            base: 'cursor-not-allowed ring-1 ring-inset ring-muted',
            thumb: 'bg-(--text-dimmed)',
            label: 'cursor-not-allowed text-dimmed',
            description: 'cursor-not-allowed text-dimmed',
          },
        },
      },
      compoundVariants: [
        { disabled: true, class: { base: 'data-[state=checked]:bg-accented data-[state=unchecked]:bg-default' } },
      ],
    },
    breadcrumb: {
      slots: {
        link: 'text-xs',
      },
      variants: {
        active: {
          true: { link: 'font-normal' },
          false: { link: 'font-normal text-dimmed' },
        },
      },
      compoundVariants: [
        { color: 'neutral', active: true, class: { link: 'text-muted' } },
        { active: false, to: true, class: { link: 'hover:text-muted' } },
      ],
      defaultVariants: {
        color: 'neutral',
      },
    },
  },
})
