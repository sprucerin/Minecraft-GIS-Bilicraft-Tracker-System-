import { accessSync, constants, lstatSync, readdirSync } from "node:fs";
import { isAbsolute, join, parse, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../store.ts";
import { settings } from "../validation.ts";
import { validateArchive } from "../learning/storage.ts";

export function dataDirectory(raw: string | undefined) {
  if (!raw || !isAbsolute(raw) || resolve(raw) === parse(raw).root) throw Error("BILICRAFT_DATA 必须是独立的绝对目录");
  const dir = resolve(raw);
  if (!lstatSync(dir).isDirectory()) throw Error("数据目录不可用");
  accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK);
  return dir;
}

// Only the explicit, offline init command may create the primary file.
// Never infer a new installation from a missing file on normal startup.
export function initialize(dir: string) {
  if (readdirSync(dir).length !== 0) throw Error("只能在空目录初始化");
  const store = new Store(join(dir, "tracker.sqlite"));
  store.db.close();
}

function inspect(file: string, read: (db: DatabaseSync) => void) {
  const stat = lstatSync(file);
  if (!stat.isFile() || !stat.size) throw Error("数据库为空或类型错误");
  accessSync(file, constants.R_OK | constants.W_OK);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") throw Error("数据库校验失败");
    read(db);
  } finally {
    db.close();
  }
}

export function checkData(dir: string) {
  for (const folder of [join(dir, "backups"), join(dir, "backups", "auto")]) {
    const stat = lstatSync(folder, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isDirectory()) throw Error("备份目录类型错误");
    accessSync(folder, constants.R_OK | constants.W_OK | constants.X_OK);
  }
  for (const name of ["tracker.sqlite", "learning.sqlite"]) {
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const file = join(dir, name + suffix);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || !lstatSync(join(dir, name)).isFile()) throw Error("数据库辅助文件异常");
      accessSync(file, constants.R_OK | constants.W_OK);
    }
  }
  inspect(join(dir, "tracker.sqlite"), db => {
    if (db.prepare("PRAGMA user_version").get()?.user_version !== 1) throw Error("不支持的主库版本");
    for (const table of ["metadata", "players", "points", "sessions", "events", "removed", "alert_points"]) {
      db.prepare("SELECT 1 FROM " + table + " LIMIT 1").get();
    }
    const meta = db.prepare("SELECT value FROM metadata WHERE key=?");
    if (!meta.get("snapshotId")) throw Error("缺少 MGIS 库标识");
    const cfg = meta.get("settings");
    if (cfg) settings(JSON.parse(String(cfg.value)));
  });
  const learning = join(dir, "learning.sqlite");
  if (lstatSync(learning, { throwIfNoEntry: false })) {
    inspect(learning, db => {
      const rows = (table: string) => db.prepare("SELECT json FROM " + table).all().map(row => JSON.parse(String(row.json)));
      validateArchive({ version: 1, marks: rows("labels"), runs: rows("models"), active: rows("choice")[0] });
    });
  }
}
