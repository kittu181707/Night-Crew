import { once } from 'node:events';
import { URL } from 'node:url';
import process from 'node:process';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { randomBytes } from 'node:crypto';
import { publicGit } from '../dist/src/adapters/public-git.js';
import { review } from '../dist/src/cli/review.js';

const env = { ...(existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {}), ...process.env };
const example = parseEnv(readFileSync(new URL('../.env.example', import.meta.url), 'utf8'));
const job = process.send ? (await once(process, 'message'))[0] : undefined;
const [repo = env.DEMO_REPO || example.DEMO_REPO, runId = 'review-' + randomBytes(8).toString('hex'), extra] = job ? [job.repo, job.runId] : process.argv.slice(2);
if (!repo || extra) throw new Error('Usage: npm run dry-run -- [owner/repo] [run-id]');
const sonar = env.SONAR_TOKEN && env.SONAR_PROJECT_KEY && env.SONAR_REPO === repo
  ? { token: env.SONAR_TOKEN, key: env.SONAR_PROJECT_KEY } : undefined;

process.stdout.write('Level 0 · local policy review · ' + repo + '\n');
const git = await publicGit(repo);
try {
  const results = await review({
    directory: 'runs', repo, runId, sonar,
    ...(job?.interrupt && { onVerifier: async itemId => {
      await git.close();
      process.send({ stage: 'verify', itemId });
      await new Promise(resolve => process.once('message', resolve));
    } }),
  }, { git, branch: git.branch });
  process.stdout.write(results.length + ' items reviewed · runs/' + runId + '/index.html\n');
  const warnings = JSON.parse(readFileSync('runs/' + runId + '/measurements.json', 'utf8')).notes.filter(note => note.startsWith('Warning'));
  for (const warning of warnings) process.stderr.write(warning + '\n');
  if (warnings.length || results.some(r => r.verdict === 'failed')) process.exitCode = 1;
} finally { await git.close(); }
