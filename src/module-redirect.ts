import Module = require('module')

const browserToNode: Record<string, string> = {
  'create-hash-1.2.0/browser': 'create-hash-1.2.0/index',
  'create-hmac-1.1.4/browser': 'create-hmac-1.1.4/index',
  'create-hmac-1.1.7/browser': 'create-hmac-1.1.7/index',
  'randombytes-2.1.0/browser': 'randombytes-2.1.0/index',
  'debug-3.1.0/src/browser': 'debug-3.1.0/src/index'
}

const originalResolveFilename = (Module as any)._resolveFilename
;(Module as any)._resolveFilename = function (request: string, parent: any, isMain: boolean, options?: any) {
  for (const [browserPath, nodePath] of Object.entries(browserToNode)) {
    if (request.endsWith(browserPath)) {
      const base = request.slice(0, -browserPath.length)
      const redirected = base + nodePath
      try {
        return originalResolveFilename.call(this, redirected, parent, isMain, options)
      } catch {
        // fall back to original
      }
    }
  }
  return originalResolveFilename.call(this, request, parent, isMain, options)
}
