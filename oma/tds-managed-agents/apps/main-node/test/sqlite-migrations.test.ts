import { afterEach, describe, expect, it } from "vitest";
import BetterSqlite3 from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const migrationsFolder = fileURLToPath(new URL("../migrations-sqlite", import.meta.url));
const journal = JSON.parse(
  readFileSync(join(migrationsFolder, "meta/_journal.json"), "utf8"),
) as { entries: { tag: string }[] };

describe("SQLite deployment migrations", () => {
  const databases: BetterSqlite3.Database[] = [];
  const directories: string[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) database.close();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  });

  function openDatabase() {
    const raw = new BetterSqlite3(":memory:");
    raw.pragma("foreign_keys = OFF");
    databases.push(raw);
    return { raw, db: drizzle(raw) };
  }

  function copyMigrations() {
    const directory = mkdtempSync(join(tmpdir(), "oma-migrations-"));
    directories.push(directory);
    const folder = join(directory, "migrations");
    cpSync(migrationsFolder, folder, { recursive: true });
    return folder;
  }

  it("initializes an empty database and preserves data when migration runs again", () => {
    const { raw, db } = openDatabase();
    migrate(db, { migrationsFolder });
    raw.prepare("INSERT INTO vaults (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)")
      .run("vault-test", "tenant-test", "Retained vault", 1);

    migrate(db, { migrationsFolder });

    expect(raw.prepare("SELECT name, session_attachable FROM vaults WHERE id = ?").get("vault-test"))
      .toEqual({ name: "Retained vault", session_attachable: 1 });
    expect(raw.prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations").get())
      .toEqual({ count: journal.entries.length });
  });

  it("upgrades a database from before the session_attachable migration without losing vaults", () => {
    const previousFolder = copyMigrations();
    const boundary = journal.entries.findIndex((entry) => entry.tag === "0016_vault_session_attachable");
    expect(boundary).toBeGreaterThan(0);
    writeFileSync(join(previousFolder, "meta/_journal.json"), JSON.stringify({
      ...journal,
      entries: journal.entries.slice(0, boundary),
    }));
    const { raw, db } = openDatabase();
    migrate(db, { migrationsFolder: previousFolder });
    raw.prepare("INSERT INTO vaults (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)")
      .run("vault-existing", "tenant-test", "Existing vault", 1);

    migrate(db, { migrationsFolder });

    expect(raw.prepare("SELECT name, session_attachable FROM vaults WHERE id = ?").get("vault-existing"))
      .toEqual({ name: "Existing vault", session_attachable: 1 });
    expect(raw.prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations").get())
      .toEqual({ count: journal.entries.length });
  });

  it("can retry a failed first bootstrap with corrected migrations without replacing the database", () => {
    const brokenFolder = copyMigrations();
    const baselinePath = join(brokenFolder, "0000_consolidated.sql");
    writeFileSync(baselinePath, readFileSync(baselinePath, "utf8").replace(
      "CREATE TABLE `vaults` (",
      "CREATE TABLE `vaults` (\n\t`session_attachable` integer DEFAULT true NOT NULL,",
    ));
    const { raw, db } = openDatabase();
    expect(() => migrate(db, { migrationsFolder: brokenFolder })).toThrow("ALTER TABLE `vaults`");
    expect(raw.prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations").get())
      .toEqual({ count: 0 });

    migrate(db, { migrationsFolder });

    expect(raw.prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations").get())
      .toEqual({ count: journal.entries.length });
    expect(raw.prepare("PRAGMA table_info(vaults)").all())
      .toEqual(expect.arrayContaining([expect.objectContaining({ name: "session_attachable" })]));
  });
});
