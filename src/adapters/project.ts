import { safePath } from '../policy/paths.js';

export interface ProjectOptions {
  manager?: 'npm' | 'pnpm' | 'yarn';
  buildScript?: string;
  testScript?: string;
  testDirectories?: readonly string[];
  nodeImage?: string;
}

function managerFor(files: readonly string[], declared?: string, requested?: ProjectOptions['manager']) {
  const locks = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' };
  const found = Object.entries(locks).filter(([, path]) => files.includes(path));
  const manager = found[0]?.[0];
  if (found.length !== 1 || !manager || (requested && requested !== manager)) throw new Error('Ambiguous package manager');
  if (declared && !declared.startsWith(manager + '@')) throw new Error('Manager mismatch');
  if (manager !== 'npm' && !/^(pnpm@\d+|yarn@1)\.\d+\.\d+(?:\+sha\d+\.[a-f0-9]+)?$/.test(declared ?? '')) {
    throw new Error('Pin pnpm or Yarn Classic in packageManager');
  }
  return manager;
}

export function project(manifest: string, files: readonly string[], options: ProjectOptions = {}) {
  const pkg = JSON.parse(manifest);
  const scripts = pkg.scripts ?? {};
  const manager = managerFor(files, pkg.packageManager, options.manager);
  const prefix = manager === 'npm' ? [manager] : ['corepack', manager];
  const install = manager === 'npm'
    ? ['npm', 'ci', '--ignore-scripts', '--no-fund', '--no-audit']
    : [...prefix, 'install', '--frozen-lockfile', '--ignore-scripts'];
  const script = (name: string) => {
    if (!/^[a-zA-Z][\w:.-]*$/.test(name) || !Object.hasOwn(scripts, name)
      || typeof scripts[name] !== 'string' || !scripts[name].trim()) throw new Error('Missing or invalid project script');
    return [...prefix, 'run', name];
  };
  const buildName = options.buildScript ?? (Object.hasOwn(scripts, 'build') ? 'build' : undefined);
  const build = buildName === undefined ? null : script(buildName);
  const test = script(options.testScript ?? 'test');
  const dirs = options.testDirectories ?? [];
  if (dirs.some((d) => !safePath(d))) throw new Error('Invalid test directory');
  const tests = files.filter((file) => {
    if (/(?:^|\/)(?:node_modules|dist|fixtures?|vendor)\//i.test(file) || !/\.[cm]?[jt]sx?$/i.test(file)) return false;
    return /(?:^|\/)(?:tests?|__tests__)\//i.test(file) || /\.(?:test|spec)\./i.test(file)
      || dirs.some((d) => file.startsWith(d + '/'));
  });
  if (!tests.length) throw new Error('No tracked test files');
  return { install, build, test, assertionInput: JSON.stringify(tests) };
}
