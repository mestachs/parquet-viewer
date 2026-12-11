import React, { useState, useRef, useEffect } from "react";

interface ResultsTableProps {
  results: any[];
  columnTypes?: Record<string, string>;
}

const PAGE_SIZES = [15, 50, 100, 500];

const jsonReplacer = (_: string, v: any) =>
  typeof v === "bigint" ? v.toString() : v;

function formatValue(v: any, type = ""): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number" || typeof v === "bigint") {
    if (type.startsWith("Date")) return new Date(Number(v)).toISOString().slice(0, 10);
    if (type.startsWith("Timestamp"))
      return new Date(Number(v)).toISOString().replace("T", " ").replace(/(\.000)?Z$/, "");
  }
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return `<blob ${v.length} bytes>`;
  if (typeof v === "object") {
    const plain = typeof v.toJSON === "function" ? v.toJSON() : v;
    try {
      return JSON.stringify(plain, jsonReplacer);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

const isNumeric = (v: any, type = "") =>
  (typeof v === "number" || typeof v === "bigint") && !/^(Date|Timestamp)/.test(type);

// "Timestamp<MICROSECOND>" -> "timestamp", "Dictionary<Int32, Utf8>" -> "utf8"
function shortType(type?: string): string {
  if (!type) return "";
  const dict = type.match(/^Dictionary<[^,]+,\s*(.+)>$/);
  return (dict ? dict[1] : type).replace(/<.*$/, "").toLowerCase();
}

export const ResultsTable: React.FC<ResultsTableProps> = ({ results, columnTypes = {} }) => {
  const [page, setPage] = useState(0);
  const [sliderPage, setSliderPage] = useState(0);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]);

  const tableContainerRef = useRef<HTMLDivElement>(null);

  const cols = Object.keys((results && results[0]) || {});
  const pageCount = Math.max(1, Math.ceil(results.length / pageSize));

  useEffect(() => {
    setSliderPage(page);
  }, [page]);

  const handlePageChange = (newPage: number) => {
    setPage(newPage);
    tableContainerRef.current?.scrollTo({ top: 0 });
  };

  // debounce the slider so dragging doesn't re-render every page
  useEffect(() => {
    const handler = setTimeout(() => {
      if (sliderPage !== page) handlePageChange(sliderPage);
    }, 200);
    return () => clearTimeout(handler);
  }, [sliderPage, page]);

  if (!results || results.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center py-16 text-base-content/50">
        <div className="text-4xl mb-2">∅</div>
        <div>No rows to show yet: load a file and run a query.</div>
      </div>
    );
  }

  const firstRow = page * pageSize;
  const pageRows = results.slice(firstRow, firstRow + pageSize);

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-base-content/70">
          Rows <b>{(firstRow + 1).toLocaleString()}</b>–
          <b>{Math.min(firstRow + pageSize, results.length).toLocaleString()}</b>{" "}
          of <b>{results.length.toLocaleString()}</b>
        </div>
        <div className="flex items-center gap-2">
          <div className="join">
            <button
              className="btn btn-sm join-item"
              onClick={() => handlePageChange(0)}
              disabled={page === 0}
              title="First page"
            >
              «
            </button>
            <button
              className="btn btn-sm join-item"
              onClick={() => handlePageChange(Math.max(0, page - 1))}
              disabled={page === 0}
              title="Previous page"
            >
              ‹
            </button>
            <span className="btn btn-sm join-item pointer-events-none tabular-nums">
              {page + 1} / {pageCount}
            </span>
            <button
              className="btn btn-sm join-item"
              onClick={() => handlePageChange(Math.min(pageCount - 1, page + 1))}
              disabled={page >= pageCount - 1}
              title="Next page"
            >
              ›
            </button>
            <button
              className="btn btn-sm join-item"
              onClick={() => handlePageChange(pageCount - 1)}
              disabled={page >= pageCount - 1}
              title="Last page"
            >
              »
            </button>
          </div>
          {pageCount > 2 && (
            <input
              type="range"
              min={0}
              max={pageCount - 1}
              value={sliderPage}
              onChange={(e) => setSliderPage(Number(e.target.value))}
              className="range range-xs range-primary w-40"
              aria-label="Page"
            />
          )}
          <select
            className="select select-sm w-28"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              handlePageChange(0);
            }}
            aria-label="Rows per page"
          >
            {PAGE_SIZES.map((s) => (
              <option key={s} value={s}>
                {s} / page
              </option>
            ))}
          </select>
        </div>
      </div>

      <div
        ref={tableContainerRef}
        className="flex-1 min-h-0 overflow-auto rounded-box border border-base-300"
      >
        <table className="table table-sm table-zebra table-pin-rows table-pin-cols">
          <thead>
            <tr className="bg-base-200">
              <th className="w-px text-right text-base-content/40 bg-base-200">#</th>
              {cols.map((c) => (
                <td
                  key={c}
                  className={`text-base-content align-bottom ${
                    /^(Int|Uint|Float|Decimal)/.test(columnTypes[c] ?? "") ? "text-right" : ""
                  }`}
                >
                  <div className="font-semibold">{c}</div>
                  <div className="text-xs font-normal font-mono text-base-content/40">
                    {shortType(columnTypes[c])}
                  </div>
                </td>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((r, i) => (
              <tr key={i} className="hover:bg-base-200">
                <th className="text-right font-normal text-base-content/40 tabular-nums">
                  {firstRow + i + 1}
                </th>
                {cols.map((c) => {
                  const v = r[c];
                  if (v === null || v === undefined) {
                    return (
                      <td key={c} className="italic text-base-content/30">
                        NULL
                      </td>
                    );
                  }
                  const type = columnTypes[c];
                  const text = formatValue(v, type);
                  return (
                    <td
                      key={c}
                      title={text.length > 80 ? text : undefined}
                      className={`whitespace-nowrap max-w-md truncate ${
                        isNumeric(v, type) ? "text-right tabular-nums font-mono" : ""
                      }`}
                    >
                      {text.slice(0, 300)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
