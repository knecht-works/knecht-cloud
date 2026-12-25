declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent
  export default component
}

declare module '#components' {
  import type { DefineComponent } from 'vue'

  export const ProsePre: DefineComponent
}
