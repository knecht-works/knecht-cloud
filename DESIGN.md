# Design

How the Knecht dashboard looks and behaves.

## Principles

- **Calm and dense.** The UI is neutral by default. Color is reserved for status, the primary action, charts and third-party brands.
- **UI that cannot drift.** A pattern that shows up twice is a component. Look for the component before writing markup.
- **Simple components by default.** Components take few props and use fixed values. A new prop needs a real second use, not a guess.

## Which token for what

### Surfaces 

Surfaces are four steps. Each one sits on the step below it:

| Step | Used for |
|---|---|
| `base` | The ground: the page itself, and anything that should recede behind a container |
| `default` | A container that groups content |
| `elevated` | A box inside a container that holds content of its own or takes input |
| `accented` | A small mark on top of the others: a tag, an icon box, the selected option |

### Text

There are a few neutral colors that can be used for:

| Token | Used for |
|---|---|
| `highlighted` | headings and active labels |
| `default` | body text |
| `muted` | descriptions and metadata |
| `dimmed` | placeholders and disabled text |

Use one of the following font sizes for:

| Size | Used for |
|---|---|
| `text-xs` | Metadata beside something else: counts, sizes, dates, states, chips |
| `text-sm` | The default: everything that is read or clicked, descriptions, help text and errors included |
| `text-base` | A heading inside running text |
| `text-lg` | A heading that names a section of a page |
| `text-xl` | The title of a page |
| `text-2xl` | The one thing on a screen that should be read first |

### Borders

A border is picked by what it does, never by the surface it sits on: the same three steps work on all four surfaces.

| Step | Used for |
|---|---|
| `muted` | A line that separates content inside one surface |
| `default` | The edge of a surface that sits on another one |
| `accented` | An edge that should stand out: something clickable while it is hovered, or a small mark that invites a click |

A new surface is a fill step plus a `default` edge. Inside a surface, reach for a `muted` line before nesting another surface. Status surfaces have no edge at all.

## Hover and active

- Large cards hover with a brighter border only, and their icon box stays as it is.
- Bare icons get no fill, only brighter text.
- Active is the hover state that stays.
- Text brightens one step on hover and one more when active.

## Type

Numbers and dates use tabular figures.

## Buttons

Solid is the main action, subtle is every secondary one.

## Forms

- A form with more than one field sits on the field grid. Fields in a row add up to the full width, so rows end on the same edge.
- Groups are separated by a divider and named by a small headline.

## Adding something new

1. Look in `app/components/` first. It probably exists.
2. Try to build it first with components we already have. If we need somtehing new say it.
2. If the same markup is needed in a second place, build a component and migrate every existing use.
3. Add a lint rule that keeps the hand-built version from coming back, unless it would flag legitimate look-alikes. Once a rule covers something, it leaves this file.
