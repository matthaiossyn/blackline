// Lets plain Node run the mod's TypeScript for the preview: the hooks import
// each other without extensions (as the engine resolves them), which Node's
// ESM loader refuses. A relative specifier that names no file is tried again
// as `.ts`.
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context)
  } catch (error) {
    if (!specifier.startsWith('.') || error?.code !== 'ERR_MODULE_NOT_FOUND') {
      throw error
    }

    return next(`${specifier}.ts`, context)
  }
}
