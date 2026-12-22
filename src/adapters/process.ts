import { execFile } from 'node:child_process';

export interface Command {
  file: string;
  args: string[];
  input?: string;
  diagnostics?: boolean;
  cwd?: string;
  timeout: number;
  groq?: { home: string; key: string };
}
export type Run = (command: Command) => Promise<{ code: number; stdout: string; stderr?: string }>;

export const run: Run = ({ file, args, input, cwd, timeout, groq, diagnostics }) => new Promise((resolve, reject) => {
  const allowed = /^(SystemRoot|PATH|PATHEXT|TMP|TEMP|TMPDIR|HOME|LOCALAPPDATA|APPDATA|USERPROFILE|COMSPEC|PROGRAMDATA|USERNAME|HOMEDRIVE|HOMEPATH|WINDIR|ProgramFiles|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|XDG_RUNTIME_DIR)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
  // A background trace uploader can keep the disposable profile locked on Windows.
  env.TIRION_DISABLE_TRACE_UPLOADS = 'true';
  env.TIRION_DISABLE_TELEMETRY = 'true';
  if (file === 'git') {
    env.GIT_TERMINAL_PROMPT = '0';
    env.GIT_CONFIG_NOSYSTEM = '1';
    env.GIT_CONFIG_GLOBAL = '/dev/null';
  }
  if (groq) {
    env.TIRION_HOME = groq.home;
    env.TIRION_BUILD_PROVIDER_PROFILE = 'groq';
    env.GROQ_API_KEY = groq.key;
  }
  const child = execFile(file, args, { cwd, env, timeout, windowsHide: true, maxBuffer: 8 * 1024 ** 2,
    shell: false, encoding: 'utf8' }, (error, stdout, stderr) => {
    // Test diagnostics are parsed into safe evidence by Sandbox, never logged here.
    const output = diagnostics ? { stdout, stderr } : { stdout };
    if (!error) resolve({ code: 0, ...output });
    else if (typeof error.code === 'number' && !error.killed) resolve({ code: error.code, ...output });
    else reject(new Error(error.killed ? 'Worker timed out' : 'Worker failed'));
  });
  child.stdin?.on('error', () => reject(new Error('Worker input failed'))).end(input);
});
