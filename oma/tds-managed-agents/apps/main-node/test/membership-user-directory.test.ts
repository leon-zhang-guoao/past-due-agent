import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { createSqliteMembershipUserDirectory } from "../src/lib/membership-user-directory.js";

describe("membership user directory", () => {
  it("finds an enterprise user even when emailVerified is false", async () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE "user" (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        emailVerified INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO "user" (id, name, email, emailVerified)
      VALUES ('user-1', 'Alice Example', 'alice@tdsynnex.com', 0);
    `);

    const directory = createSqliteMembershipUserDirectory(db);
    await expect(directory.findByEmail("alice@tdsynnex.com")).resolves.toEqual({
      id: "user-1",
      name: "Alice Example",
      email: "alice@tdsynnex.com",
    });
  });
});
