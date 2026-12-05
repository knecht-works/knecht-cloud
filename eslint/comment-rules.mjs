export const noSectionDividers = {
  meta: { type: 'suggestion', schema: [] },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (/[─━═]{2,}|([=~#-])\1{2,}/.test(comment.value))
            context.report({ loc: comment.loc, message: 'No section-divider comments: split the file or name the function instead.' })
        }
      },
    }
  },
}
