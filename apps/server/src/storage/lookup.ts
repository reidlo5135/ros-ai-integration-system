import { ApiException } from "../common/errors.js";
import type { Database, Row } from "./database.js";

export function requireSession(db: Database, sessionId: string): Row {
    const row = db.get("SELECT * FROM sessions WHERE id = ?", sessionId);
    if (!row) throw new ApiException("NOT_FOUND", `No session ${sessionId}`);
    return row;
}
