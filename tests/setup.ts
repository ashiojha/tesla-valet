// Point the store at a throwaway test database BEFORE lib/db.ts loads.
import path from "path";
import fs from "fs";
const p = path.join(__dirname, "..", "test-valet.db");
for (const f of [p, p + "-wal", p + "-shm"]) if (fs.existsSync(f)) fs.unlinkSync(f);
process.env.DATABASE_PATH = p;
