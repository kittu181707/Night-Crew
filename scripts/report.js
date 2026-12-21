import { generate } from '../dist/src/report/generate.js';

import process from 'node:process';
const id = process.argv[2];
if (!id) throw new Error('Usage: npm run report -- <run-id>');
process.stdout.write(generate('runs', id) + '\n');
