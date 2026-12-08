import { defineComarkComponent } from '@comark/vue'
import highlight from '@comark/vue/plugins/highlight'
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
import sql from '@shikijs/langs/sql'
import twig from '@shikijs/langs/twig'
import typescript from '@shikijs/langs/typescript'
import vue from '@shikijs/langs/vue'
import yaml from '@shikijs/langs/yaml'
import ChatImage from '~/components/chat/Image.vue'

export default defineComarkComponent({
  name: 'ChatComark',
  class: '*:first:mt-0 *:last:mb-0',
  // Agent replies can be steered by ticket text: raw HTML would run script on the dashboard.
  html: false,
  plugins: [
    highlight({
      registerDefaultThemes: false,
      registerDefaultLanguages: false,
      themes: { light: githubLight, dark: githubDark },
      languages: [php, twig, bash, diff, json, yaml, typescript, javascript, vue, html, css, sql, markdown],
    }),
  ],
  components: { img: ChatImage },
})
