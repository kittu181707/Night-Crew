/** Canonical, portable repository-relative paths; never normalize hostile input. */
function portablePath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) return false;
  if (!/^[a-zA-Z0-9_./@+*-]+$/.test(path)) return false;
  return path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'
    && !part.endsWith('.') && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}

export function safePath(path: string): boolean {
  return portablePath(path) && !path.includes('*');
}

export function safeGlob(pattern: string): boolean {
  return portablePath(pattern) && !pattern.includes('***');
}

export function productionJavaScript(path: string): boolean {
  return safePath(path) && path.endsWith('.js')
    && !/(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures?|vendor|generated|node_modules|dist|build|coverage|docs?|examples?|benchmarks?|mocks?)(?:\/|$)/i.test(path)
    && !/(?:^|[./_-])(?:test|spec|fixture|generated|config|min)(?:[./_-]|$)/i.test(path)
    && !/\.d\.js$/i.test(path);
}
