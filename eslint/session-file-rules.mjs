// Knecht opens the files that a session can write through confined-fs and runs programs on them in a container.
const FOLDERS = ['sessionCheckoutDir', 'projectSharedDir']
const FS = /^(node:)?fs(\/promises)?$/
const MESSAGE = 'A session can write here: use #server/utils/confined-fs for its files and runOnCheckout for programs.'

function variableOf(context, node) {
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(node.name)
    if (variable) return variable
  }
}

function isSessionPath(context, node) {
  const is = child => isSessionPath(context, child)
  switch (node?.type) {
    case 'Identifier': return node.name === 'checkoutDir' || !!variableOf(context, node)?.defs.some(def => def.node.type === 'VariableDeclarator' && def.node.id.type === 'Identifier' && is(def.node.init))
    case 'MemberExpression': return node.property.name === 'checkoutDir'
    case 'CallExpression': return FOLDERS.includes(node.callee.name) || (['join', 'resolve'].includes(node.callee.name) && node.arguments.some(is))
    case 'TemplateLiteral': return node.expressions.some(is)
    case 'BinaryExpression': return is(node.left) || is(node.right)
    case 'ArrayExpression': return node.elements.some(is)
    case 'ObjectExpression': return node.properties.some(property => is(property.value))
    case 'SpreadElement': return is(node.argument)
    default: return false
  }
}

export const sessionFiles = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || !node.arguments.some(argument => isSessionPath(context, argument))) return
        const imported = variableOf(context, node.callee)?.defs.find(def => def.type === 'ImportBinding')
        const isFs = FS.test(imported?.parent.source.value ?? '') && node.callee.name !== 'existsSync'
        // Docker takes the folder as a mount.
        const isProgram = ['execa', 'spawn', 'execFile'].includes(node.callee.name) && node.arguments[0].value !== 'docker'
        if (isFs || isProgram) context.report({ node, message: MESSAGE })
      },
    }
  },
}
