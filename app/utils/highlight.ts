import type { ComarkElement } from '@comark/vue'
import type { HighlightOptions } from '@comark/vue/plugins/highlight'
import { highlightCodeBlocks } from '@comark/vue/plugins/highlight'
import githubDark from '@shikijs/themes/github-dark-default'
import githubLight from '@shikijs/themes/github-light-default'
import bash from '@shikijs/langs/bash'
import css from '@shikijs/langs/css'
import diff from '@shikijs/langs/diff'
import html from '@shikijs/langs/html'
import javascript from '@shikijs/langs/javascript'
import json from '@shikijs/langs/json'
import markdown from '@shikijs/langs/markdown'
import php from '@shikijs/langs/php'
import scss from '@shikijs/langs/scss'
import sql from '@shikijs/langs/sql'
import tsx from '@shikijs/langs/tsx'
import twig from '@shikijs/langs/twig'
import typescript from '@shikijs/langs/typescript'
import vue from '@shikijs/langs/vue'
import yaml from '@shikijs/langs/yaml'

// The full Twig grammar sets up 20 more languages, among them C++ and Ruby.
const slimTwig = { ...twig.at(-1)!, embeddedLangs: ['html', 'css', 'javascript', 'php'] }

// Built per call: Comark adds an entry to the language list it is given.
const options = (): HighlightOptions => ({
  registerDefaultThemes: false,
  registerDefaultLanguages: false,
  themes: { light: githubLight, dark: githubDark },
  languages: [php, [slimTwig], bash, diff, json, yaml, typescript, tsx, javascript, vue, html, css, scss, sql, markdown],
})

// Code in any other language keeps its plain text.
export async function highlightCode(node: ComarkElement): Promise<ComarkElement> {
  // A turn of the event loop per block, or a chat full of code freezes a slow device.
  await new Promise(resolve => setTimeout(resolve))
  return (await highlightCodeBlocks({ nodes: [node], frontmatter: {}, meta: {} }, options())).nodes[0] as ComarkElement
}
