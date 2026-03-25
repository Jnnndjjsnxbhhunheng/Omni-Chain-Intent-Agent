import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { ExecutionSession } from "../types/domain.js";
import { NotFoundError } from "../utils/errors.js";
import type { SessionRepository } from "./session-repository.js";

export class SQLiteSessionRepository implements SessionRepository {
  private readonly db: DatabaseSync;

  public constructor(databasePath: string) {
    mkdirSync(dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS execution_sessions (
        session_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  public save(session: ExecutionSession): void {
    const statement = this.db.prepare(`
      INSERT INTO execution_sessions (session_id, payload, created_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        payload = excluded.payload,
        updated_at = excluded.updated_at
    `);
    statement.run(
      session.sessionId,
      JSON.stringify(session),
      session.createdAt,
      session.updatedAt,
    );
  }

  public get(sessionId: string): ExecutionSession | undefined {
    const row = this.db
      .prepare("SELECT payload FROM execution_sessions WHERE session_id = ?")
      .get(sessionId) as { payload?: string } | undefined;
    if (!row?.payload) {
      return undefined;
    }
    return JSON.parse(row.payload) as ExecutionSession;
  }

  public update(session: ExecutionSession): void {
    if (!this.get(session.sessionId)) {
      throw new NotFoundError(`Session ${session.sessionId} was not found.`);
    }
    this.save(session);
  }
}
