// lib/db.ts
// Real database: SQLite via better-sqlite3.
//
// Why better-sqlite3 (synchronous) instead of an async driver:
//   - Route handlers stay simple — no connection pools, no awaits
//   - SQLite serializes writes at the database level, and our claim
//     operations are single atomic UPDATE statements (see store.ts),
//     so concurrency is enforced by the DB itself, not by JS timing.
//
// The connection is cached on globalThis so Next.js dev-mode hot reloads
// don't open a new handle on every save.

import Database from "better-sqlite3";
import path from "path";

const DB_PATH =
  process.env.DATABASE_PATH ?? path.join(process.cwd(), "valet.db");

function connect(): Database.Database {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL"); // better concurrent read behavior
  db.pragma("foreign_keys = ON");
  migrate(db);
  seedIfEmpty(db);
  return db;
}

function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS employees (
      id   TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cars (
      id          TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      plate       TEXT NOT NULL,
      model       TEXT NOT NULL,
      color       TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id                  TEXT PRIMARY KEY,
      car_id              TEXT NOT NULL REFERENCES cars(id),
      employee_id         TEXT NOT NULL REFERENCES employees(id),
      status              TEXT NOT NULL CHECK (status IN (
                            'pending','claimed','parked','return_requested',
                            'return_claimed','completed','cancelled')),
      attendant_id        TEXT,
      return_attendant_id TEXT,
      lat                 REAL,
      lng                 REAL,
      accuracy            REAL,
      created_at          TEXT NOT NULL,
      updated_at          TEXT NOT NULL
    );

    -- Append-only audit trail of every transition
    CREATE TABLE IF NOT EXISTS event_history (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL REFERENCES events(id),
      status   TEXT NOT NULL,
      at       TEXT NOT NULL,
      by       TEXT
    );

    -- THE database-level invariant: a car may not have two live events.
    -- This partial unique index makes the START RACE physically impossible
    -- to lose data on — even if application code had a bug, the second
    -- concurrent INSERT for the same car would violate this index.
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_event_per_car
      ON events (car_id)
      WHERE status NOT IN ('completed','cancelled');
  `);
}

function seedIfEmpty(db: Database.Database): void {
  const count = db.prepare("SELECT COUNT(*) AS n FROM employees").get() as { n: number };
  if (count.n > 0) return;

  const seedTx = db.transaction(() => {
    const emp = db.prepare("INSERT INTO employees (id, name) VALUES (?, ?)");
    emp.run("emp_001", "Alex Rivera");
    emp.run("emp_002", "Priya Shah");

    const car = db.prepare(
      "INSERT INTO cars (id, employee_id, plate, model, color) VALUES (?, ?, ?, ?, ?)",
    );
    car.run("car_001", "emp_001", "TSLA-001", "Model 3", "Midnight Silver");
    car.run("car_002", "emp_001", "TSLA-002", "Model Y", "Deep Blue");
    car.run("car_003", "emp_002", "TSLA-003", "Model S", "Pearl White");
  });
  seedTx();
}

const g = globalThis as unknown as { __valetSqlite?: Database.Database };
if (!g.__valetSqlite) g.__valetSqlite = connect();
export const sqlite: Database.Database = g.__valetSqlite;
