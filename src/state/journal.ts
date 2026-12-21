import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

function validateRun(run: string): void {
  if (!/^[A-Za-z][A-Za-z0-9-]{0,47}$/.test(run)) {
    throw new Error('Invalid run identifier');
  }
}

export class Journal {
  private readonly db: DatabaseSync;
  private readonly lockDb: DatabaseSync;
  private readonly upsertCheckpointStmt: StatementSync;
  private closed = false;

  constructor(directory: string, private readonly run: string, hash: string) {
    validateRun(run);
    const dir = join(directory, '.nightcrew');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.lockDb = new DatabaseSync(join(dir, 'lock.sqlite'));
    let opened: DatabaseSync | undefined;
    try {
      this.lockDb.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE;');
      opened = new DatabaseSync(join(dir, 'journal.sqlite'));
      this.db = opened;
      this.db.exec('PRAGMA synchronous=FULL;');

      // Schema
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS runs (
          run TEXT PRIMARY KEY,
          hash TEXT NOT NULL,
          state TEXT
        );
        CREATE TABLE IF NOT EXISTS checkpoints (
          run TEXT NOT NULL,
          item TEXT NOT NULL,
          base TEXT NOT NULL,
          stage TEXT NOT NULL,
          data TEXT,
          PRIMARY KEY (run, item, base, stage),
          FOREIGN KEY (run) REFERENCES runs(run) ON DELETE CASCADE
        );
      `);

      // Ensure run entry exists and hash matches policy
      const insertRunStmt = this.db.prepare(`
        INSERT OR IGNORE INTO runs (run, hash) VALUES (?, ?);
      `);
      insertRunStmt.run(run, hash);

      const selectHashStmt = this.db.prepare(`
        SELECT hash FROM runs WHERE run = ?;
      `);
      const row = selectHashStmt.get(run) as { hash: string } | undefined;
      if (row?.hash !== hash) {
        throw new Error('Policy changed');
      }

      // Upsert for checkpoints
      this.upsertCheckpointStmt = this.db.prepare(`
        INSERT INTO checkpoints (run, item, base, stage, data)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(run, item, base, stage) DO UPDATE SET data=excluded.data;
      `);
    } catch (error) {
      try { opened?.close(); } finally { this.lockDb.close(); }
      throw error;
    }
  }

  load<T>(): T | undefined {
    const stmt = this.db.prepare(`
      SELECT state FROM runs WHERE run = ?;
    `);
    const row = stmt.get(this.run) as { state: string } | undefined;
    if (!row || row.state === null) {
      return undefined;
    }
    try {
      return JSON.parse(row.state) as T;
    } catch {
      throw new Error('Corrupt run journal');
    }
  }

  save<T>(state: T): void {
    const stmt = this.db.prepare(`
      UPDATE runs SET state = ? WHERE run = ?;
    `);
    const json = JSON.stringify(state);
    stmt.run(json, this.run);
  }

  snapshot(item: string, base: string, stage: string, checkpoint: unknown): void {
    const data = JSON.stringify(checkpoint);
    this.upsertCheckpointStmt.run(this.run, item, base, stage, data);
  }

  close(): void {
    if (this.closed) return;
    try {
      this.db.close();
    } finally {
      this.lockDb.close();
      this.closed = true;
    }
  }
}
