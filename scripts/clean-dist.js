import { rmSync } from 'node:fs';
import { URL } from 'node:url';

// Fixed relative to this file, never to a caller-supplied working directory.
rmSync(new URL('../dist/', import.meta.url), { recursive: true, force: true });
