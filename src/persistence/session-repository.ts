import type { ExecutionSession } from "../types/domain.js";

export interface SessionRepository {
  save(session: ExecutionSession): void;
  get(sessionId: string): ExecutionSession | undefined;
  update(session: ExecutionSession): void;
}
