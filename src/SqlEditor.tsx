import { useEffect, useRef } from "react";
import { EditorView, keymap, placeholder as cmPlaceholder } from "@codemirror/view";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { basicSetup } from "codemirror";
import { sql, PostgreSQL, type SQLNamespace } from "@codemirror/lang-sql";
import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";

export interface Column {
  name: string;
  type: string;
}

export interface SqlSchema {
  /** view/table name -> its columns */
  tables: Record<string, Column[]>;
  /** file names registered in DuckDB, suggested inside quotes */
  files: string[];
  /** DuckDB function names (incl. extensions) */
  functions: string[];
}

interface SqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** called with the selected text, or the whole document when nothing is selected */
  onRun: (query: string) => void;
  schema: SqlSchema;
  placeholder?: string;
}

const quote = (name: string) => (/^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`);

function buildLanguage(schema: SqlSchema) {
  const namespace: SQLNamespace = {};
  for (const [table, cols] of Object.entries(schema.tables)) {
    namespace[table] = cols.map((c) => ({
      label: quote(c.name),
      type: "property",
      detail: c.type,
    }));
  }

  const columnOptions: Completion[] = Object.entries(schema.tables).flatMap(([table, cols]) =>
    cols.map((c) => ({
      label: quote(c.name),
      type: "property",
      detail: `${c.type} · ${table}`,
      boost: 1,
    }))
  );
  const functionOptions: Completion[] = schema.functions.map((f) => ({
    label: f,
    type: "function",
    apply: (view, _completion, from, to) => {
      view.dispatch({
        changes: { from, to, insert: `${f}()` },
        selection: { anchor: from + f.length + 1 },
      });
    },
    boost: -1,
  }));
  const fileOptions: Completion[] = schema.files.map((f) => ({ label: f, type: "text", detail: "file" }));

  // columns (unqualified) + DuckDB functions, and file names inside '...'
  const extraSource = (context: CompletionContext): CompletionResult | null => {
    const inString = context.matchBefore(/'[^'\s]*/);
    if (inString) {
      return { from: inString.from + 1, options: fileOptions, validFor: /^[^'\s]*$/ };
    }
    const word = context.matchBefore(/[\w$]+/);
    if (!word && !context.explicit) return null;
    // after "alias." lang-sql's own source handles columns of that table
    const before = context.state.sliceDoc(Math.max(0, (word?.from ?? context.pos) - 1), word?.from ?? context.pos);
    if (before === ".") return null;
    return {
      from: word?.from ?? context.pos,
      options: [...columnOptions, ...functionOptions],
      validFor: /^[\w$]*$/,
    };
  };

  const lang = sql({ dialect: PostgreSQL, schema: namespace, upperCaseKeywords: true });
  return [lang, lang.language.data.of({ autocomplete: extraSource })];
}

const theme = EditorView.theme({
  "&": {
    fontSize: "0.875rem",
    height: "100%",
    backgroundColor: "var(--color-base-100)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    lineHeight: "1.6",
  },
  ".cm-gutters": {
    backgroundColor: "var(--color-base-200)",
    borderRight: "1px solid var(--color-base-300)",
    color: "color-mix(in oklab, var(--color-base-content) 40%, transparent)",
  },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "var(--color-primary)",
    color: "var(--color-primary-content)",
  },
  ".cm-completionDetail": { opacity: 0.6, fontStyle: "normal", marginLeft: "1em" },
});

export function SqlEditor({ value, onChange, onRun, schema, placeholder }: SqlEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageConf = useRef(new Compartment());
  // keep latest callbacks without recreating the editor
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;

  useEffect(() => {
    const runKeymap = Prec.highest(
      keymap.of([
        {
          key: "Mod-Enter",
          run: (view) => {
            const { from, to } = view.state.selection.main;
            onRunRef.current(from === to ? view.state.doc.toString() : view.state.sliceDoc(from, to));
            return true;
          },
        },
      ])
    );
    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          runKeymap,
          basicSetup,
          languageConf.current.of(buildLanguage(schema)),
          theme,
          EditorView.lineWrapping,
          cmPlaceholder(placeholder ?? ""),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // external value changes (file loaded, file clicked)
  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: languageConf.current.reconfigure(buildLanguage(schema)),
    });
  }, [schema]);

  return (
    <div
      ref={hostRef}
      className="rounded-field border border-base-300 overflow-hidden resize-y h-48 min-h-28 focus-within:border-primary"
    />
  );
}

/** Text currently selected in the editor inside `container`, or null. */
export function getEditorSelection(container: HTMLElement | null): string | null {
  const dom = container?.querySelector(".cm-editor");
  const view = dom ? EditorView.findFromDOM(dom as HTMLElement) : null;
  if (!view) return null;
  const { from, to } = view.state.selection.main;
  return from === to ? null : view.state.sliceDoc(from, to);
}
