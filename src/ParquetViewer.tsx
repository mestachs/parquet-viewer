import { useState, useEffect, useCallback, useRef } from "react";
import * as duckdb from "@duckdb/duckdb-wasm";
import { useDuckDb } from "duckdb-wasm-kit";
import { ResultsTable } from "./ResultsTable";
import { SqlEditor, getEditorSelection, type Column, type SqlSchema } from "./SqlEditor";
import { useNavigate } from "react-router-dom";
import {
  exportCsv,
  exportParquet,
  exportXlsx,
} from "./dashboards/export";

const disableSqlite = true;

const ACCEPTED = [".parquet", ".csv", ".xlsx"];

type StatusKind = "busy" | "info" | "success" | "error";
interface Status {
  kind: StatusKind;
  message: string;
  rows?: number;
  cols?: number;
  ms?: number;
}

function sourceFor(fileName: string): string | null {
  const name = fileName.toLowerCase();
  const f = fileName.replace(/'/g, "''");
  if (name.endsWith(".parquet")) return `read_parquet('${f}')`;
  if (name.endsWith(".csv")) return `read_csv_auto('${f}')`;
  if (name.endsWith(".xlsx")) return `read_xlsx('${f}')`;
  return null;
}

/** "My data-2024.parquet" -> "my_data_2024" (a valid unquoted SQL identifier) */
function viewNameFor(fileName: string): string {
  let name = fileName
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!name || /^[0-9]/.test(name)) name = `t_${name}`;
  return name;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return "";
  const units = ["B", "KB", "MB", "GB"];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v.toFixed(u === 0 ? 0 : 1)} ${units[u]}`;
}

function fileBadge(fileName: string) {
  const ext = fileName.split(".").pop()?.toLowerCase();
  const color =
    ext === "parquet" ? "badge-primary" : ext === "csv" ? "badge-secondary" : ext === "xlsx" ? "badge-accent" : "badge-ghost";
  return <span className={`badge badge-sm ${color} uppercase font-mono`}>{ext}</span>;
}

async function exportSqliteFile(db: duckdb.AsyncDuckDB, sql: string) {
  const tableName = "results";
  const fullFileName = "query_export.db";
  const conn = await db.connect();
  try {
    await db.dropFile(fullFileName);
  } catch (_) {}
  await conn.query(`ATTACH '${fullFileName}' AS sqlite_db (TYPE SQLITE);`);
  await conn.query(`CREATE TABLE sqlite_db.${tableName} AS ${sql};`);
  await db.flushFiles();
  await conn.query(`DETACH sqlite_db;`);
  await db.flushFiles();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const buffer = await db.copyFileToBuffer(fullFileName);
  const blob = new Blob([buffer], { type: "application/x-sqlite3" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fullFileName;
  a.click();
  URL.revokeObjectURL(url);
}

export function ParquetViewer() {
  const { db, error: dbError } = useDuckDb();
  const navigate = useNavigate();
  const editorRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [status, setStatus] = useState<Status>({ kind: "busy", message: "Loading DuckDB…" });
  const [ready, setReady] = useState(false);
  const [sql, setSql] = useState("");
  const [lastSql, setLastSql] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [columnTypes, setColumnTypes] = useState<Record<string, string>>({});
  const [dbFiles, setDbFiles] = useState<duckdb.WebFile[]>([]);
  const [fileSizes, setFileSizes] = useState<Record<string, number>>({});
  const [exporting, setExporting] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [dragging, setDragging] = useState(false);
  // file name -> view created for it
  const [views, setViews] = useState<Record<string, string>>({});
  const [schema, setSchema] = useState<SqlSchema>({ tables: {}, files: [], functions: [] });

  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.has("dashboard")) {
      navigate("/dashboard/orgunits");
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [navigate]);

  useEffect(() => {
    if (!db) return;
    const installExtensions = async () => {
      setStatus({ kind: "busy", message: "Installing extensions (spatial, excel)…" });
      try {
        const conn = await db.connect();
        await conn.query("INSTALL spatial;");
        await conn.query("LOAD spatial;");
        await conn.query("INSTALL excel;");
        await conn.query("LOAD excel;");
        const fns = await conn.query(
          "SELECT DISTINCT function_name FROM duckdb_functions() WHERE regexp_matches(function_name, '^[a-z][a-z0-9_]*$') ORDER BY 1"
        );
        const functions = fns.toArray().map((r: any) => r.function_name as string);
        setSchema((prev) => ({ ...prev, functions }));
        await conn.close();
        setStatus({ kind: "info", message: "Ready. Drop a file to get started." });
      } catch (err: any) {
        setStatus({ kind: "error", message: "Error installing extensions: " + err.message });
      } finally {
        setReady(true);
      }
    };
    installExtensions();
  }, [db]);

  useEffect(() => {
    if (dbError) setStatus({ kind: "error", message: dbError.message });
  }, [dbError]);

  const refreshFiles = useCallback(async () => {
    if (!db) return;
    const files = await db.globFiles("*");
    setDbFiles(files);
    setSchema((prev) => ({ ...prev, files: files.map((f) => f.fileName) }));
  }, [db]);

  useEffect(() => {
    refreshFiles();
  }, [refreshFiles]);

  const runSQL = useCallback(
    async (query: string) => {
      if (!db || !query.trim()) return;
      setRunning(true);
      setStatus({ kind: "busy", message: "Running query…" });
      const conn = await db.connect();
      try {
        const start = performance.now();
        const res = await conn.query(query);
        const arr = res.toArray().map((row: any) => row.toJSON());
        const ms = performance.now() - start;
        setColumnTypes(
          Object.fromEntries(res.schema.fields.map((f: any) => [f.name, String(f.type)]))
        );
        setResults(arr);
        setLastSql(query);
        setStatus({
          kind: "success",
          message: "Query finished",
          rows: arr.length,
          cols: res.schema.fields.length,
          ms,
        });
      } catch (err: any) {
        setStatus({ kind: "error", message: err.message });
        setResults([]);
      } finally {
        await conn.close();
        setRunning(false);
      }
    },
    [db]
  );

  const currentQuery = () => getEditorSelection(editorRef.current) ?? sql;

  /** Create a view over the file and describe it for autocomplete; null if that fails. */
  const createView = async (fileName: string): Promise<string | null> => {
    if (!db) return null;
    const source = sourceFor(fileName)!;
    const taken = new Set(Object.entries(views).filter(([f]) => f !== fileName).map(([, v]) => v));
    let view = viewNameFor(fileName);
    for (let i = 2; taken.has(view); i++) view = `${viewNameFor(fileName)}_${i}`;
    const conn = await db.connect();
    try {
      await conn.query(`CREATE OR REPLACE VIEW ${view} AS SELECT * FROM ${source}`);
      const desc = await conn.query(`DESCRIBE ${view}`);
      const columns: Column[] = desc
        .toArray()
        .map((r: any) => ({ name: r.column_name as string, type: (r.column_type as string).toLowerCase() }));
      setViews((prev) => ({ ...prev, [fileName]: view }));
      setSchema((prev) => ({ ...prev, tables: { ...prev.tables, [view]: columns } }));
      return view;
    } catch (err) {
      console.warn(`Could not create a view for ${fileName}`, err);
      return null;
    } finally {
      await conn.close();
    }
  };

  const handleFiles = async (files: File[]) => {
    if (!db) return;
    const accepted = files.filter((f) => sourceFor(f.name));
    if (accepted.length === 0) {
      setStatus({ kind: "error", message: `Unsupported file type. Accepted: ${ACCEPTED.join(", ")}` });
      return;
    }
    for (const file of accepted) {
      setStatus({ kind: "busy", message: `Loading ${file.name}…` });
      const buf = new Uint8Array(await file.arrayBuffer());
      await db.registerFileBuffer(file.name, buf);
    }
    setFileSizes((prev) => ({
      ...prev,
      ...Object.fromEntries(accepted.map((f) => [f.name, f.size])),
    }));
    await refreshFiles();
    const statements: string[] = [];
    for (const file of accepted) {
      setStatus({ kind: "busy", message: `Reading schema of ${file.name}…` });
      const view = await createView(file.name);
      statements.push(`SELECT * FROM ${view ?? sourceFor(file.name)}`);
    }
    setSql(statements.join(";\n"));
    setStatus({
      kind: "info",
      message: `Loaded ${accepted.map((f) => f.name).join(", ")}. Press Run (Ctrl+Enter).`,
    });
    if (accepted.length === 1) runSQL(statements[0]);
  };

  const insertFileQuery = (fileName: string) => {
    const q = `SELECT * FROM ${views[fileName] ?? sourceFor(fileName) ?? `'${fileName}'`}`;
    setSql(q);
    runSQL(q);
  };

  const doExport = async (kind: string, fn: () => Promise<void>) => {
    setExporting(kind);
    try {
      await fn();
    } catch (err: any) {
      setStatus({ kind: "error", message: `Export ${kind} failed: ${err.message}` });
    } finally {
      setExporting(null);
    }
  };

  const exports: { label: string; run: () => Promise<void> }[] = db
    ? [
        { label: "CSV", run: () => exportCsv(db, sql, []) },
        { label: "Excel", run: () => exportXlsx(db, sql, []) },
        { label: "Parquet", run: () => exportParquet(db, sql, []) },
        ...(disableSqlite ? [] : [{ label: "SQLite", run: () => exportSqliteFile(db, sql) }]),
      ]
    : [];

  const canExport = !!db && dbFiles.length > 0 && !!sql.trim() && !exporting;

  return (
    <div
      className="h-screen flex flex-col bg-base-200"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        handleFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <header className="navbar flex-none bg-base-100 border-b border-base-300 px-6 gap-4">
        <div className="flex-1 flex items-baseline gap-3 flex-wrap">
          <h1 className="text-xl font-bold">
            Parquet viewer <span className="font-normal text-base-content/50">· DuckDB</span>
          </h1>
          <span className="text-sm text-base-content/60">
            Runs fully in your browser. Nothing is uploaded to a server.
          </span>
        </div>
        <div className="flex-none">
          {!ready ? (
            <span className="badge badge-ghost gap-2">
              <span className="loading loading-spinner loading-xs" /> starting DuckDB
            </span>
          ) : (
            <span className="badge badge-success badge-soft gap-1">● DuckDB ready</span>
          )}
        </div>
      </header>

      <main className="flex-1 min-h-0 overflow-auto p-4 flex flex-col gap-4 w-full">
        <div className="flex-none grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4">
          {/* Files panel */}
          <section className="card bg-base-100 border border-base-300">
            <div className="card-body p-4 gap-3">
              <h2 className="font-semibold">Files</h2>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={!db}
                className={`flex flex-col items-center justify-center gap-1 rounded-box border-2 border-dashed p-5 text-center transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
                  dragging
                    ? "border-primary bg-primary/20 text-primary"
                    : dbFiles.length > 0
                      ? "border-success bg-success/10 text-success hover:bg-success/20"
                      : "border-primary bg-primary/5 text-primary hover:bg-primary/15"
                }`}
              >
                {dragging ? (
                  <>
                    <span className="text-2xl">⇩</span>
                    <span className="text-sm font-semibold">Release to load</span>
                  </>
                ) : dbFiles.length > 0 ? (
                  <>
                    <span className="text-2xl">✓</span>
                    <span className="text-sm font-semibold">
                      {dbFiles.length} {dbFiles.length === 1 ? "file" : "files"} loaded
                    </span>
                    <span className="text-xs text-base-content/60">Drop or click to add more</span>
                  </>
                ) : (
                  <>
                    <span className="text-2xl">⇪</span>
                    <span className="text-sm font-semibold">Drop files here</span>
                    <span className="btn btn-primary btn-sm my-1 pointer-events-none">Browse files</span>
                    <span className="text-xs text-base-content/60">parquet, csv, xlsx · several at once</span>
                  </>
                )}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED.join(",")}
                multiple
                className="hidden"
                onChange={(e) => {
                  handleFiles(e.target.files ? Array.from(e.target.files) : []);
                  e.target.value = "";
                }}
              />
              {dbFiles.length === 0 ? (
                <p className="text-sm text-base-content/50">No files loaded yet.</p>
              ) : (
                <ul className="flex flex-col gap-1 max-h-64 overflow-auto">
                  {dbFiles.map((file) => (
                    <li key={file.fileName}>
                      <button
                        type="button"
                        className="w-full flex items-center gap-2 rounded-field px-2 py-1.5 text-left hover:bg-base-200"
                        onClick={() => insertFileQuery(file.fileName)}
                        title={`Query ${file.fileName}`}
                      >
                        {fileBadge(file.fileName)}
                        <span className="flex-1 min-w-0">
                          <span className="block truncate text-sm font-mono">{file.fileName}</span>
                          {views[file.fileName] && (
                            <span className="block truncate text-xs text-base-content/50">
                              view <span className="font-mono">{views[file.fileName]}</span> ·{" "}
                              {schema.tables[views[file.fileName]]?.length ?? 0} columns
                            </span>
                          )}
                        </span>
                        <span className="text-xs text-base-content/50 whitespace-nowrap">
                          {formatBytes(fileSizes[file.fileName])}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {/* SQL editor */}
          <section className="card bg-base-100 border border-base-300">
            <div className="card-body p-4 gap-3">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold">SQL</h2>
                <span className="text-xs text-base-content/50">
                  <kbd className="kbd kbd-xs">Ctrl</kbd> + <kbd className="kbd kbd-xs">Enter</kbd> to run
                  · select text to run only that part · <kbd className="kbd kbd-xs">Ctrl</kbd> + <kbd className="kbd kbd-xs">Space</kbd> for suggestions
                </span>
              </div>
              <div ref={editorRef}>
                <SqlEditor
                  value={sql}
                  onChange={setSql}
                  onRun={runSQL}
                  schema={schema}
                  placeholder="SELECT * FROM my_file LIMIT 100"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => runSQL(currentQuery())}
                  disabled={!db || running || !sql.trim()}
                  className="btn btn-primary"
                >
                  {running ? <span className="loading loading-spinner loading-sm" /> : "▶"} Run
                </button>
                <div className="flex items-center gap-2 ml-auto">
                  <span className="text-sm text-base-content/60">Export</span>
                  <div className="join">
                    {exports.map((x) => (
                      <button
                        key={x.label}
                        onClick={() => doExport(x.label, x.run)}
                        disabled={!canExport}
                        className="btn btn-sm btn-outline join-item"
                      >
                        {exporting === x.label && <span className="loading loading-spinner loading-xs" />}
                        {x.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <StatusLine status={status} />
            </div>
          </section>
        </div>

        {/* Results */}
        <section className="card flex-1 min-h-96 bg-base-100 border border-base-300">
          <div className="card-body p-4 gap-3 min-h-0">
            <h2 className="font-semibold">Results</h2>
            <ResultsTable key={lastSql} results={results} columnTypes={columnTypes} />
          </div>
        </section>
      </main>
    </div>
  );
}

function StatusLine({ status }: { status: Status }) {
  if (status.kind === "error") {
    return (
      <div role="alert" className="alert alert-error alert-soft text-sm py-2">
        <span className="font-mono whitespace-pre-wrap break-all">{status.message}</span>
      </div>
    );
  }
  if (status.kind === "success") {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="badge badge-success badge-soft">✓ {status.message}</span>
        <span className="badge badge-ghost">{status.rows!.toLocaleString()} {status.rows === 1 ? "row" : "rows"}</span>
        <span className="badge badge-ghost">{status.cols} {status.cols === 1 ? "column" : "columns"}</span>
        <span className="badge badge-ghost">{status.ms!.toFixed(1)} ms</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 text-sm text-base-content/60">
      {status.kind === "busy" && <span className="loading loading-spinner loading-xs" />}
      {status.message}
    </div>
  );
}
