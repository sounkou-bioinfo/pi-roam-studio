import { type KeyboardEvent, type ReactNode, useMemo } from "react";
import styles from "./workbench.module.css";

const R_KEYWORDS = new Set([
	"if",
	"else",
	"repeat",
	"while",
	"function",
	"for",
	"in",
	"next",
	"break",
	"TRUE",
	"FALSE",
	"NULL",
	"Inf",
	"NaN",
	"NA",
	"NA_integer_",
	"NA_real_",
	"NA_complex_",
	"NA_character_",
	"library",
	"require",
	"return",
]);

const PY_KEYWORDS = new Set([
	"False",
	"None",
	"True",
	"and",
	"as",
	"assert",
	"async",
	"await",
	"break",
	"class",
	"continue",
	"def",
	"del",
	"elif",
	"else",
	"except",
	"finally",
	"for",
	"from",
	"global",
	"if",
	"import",
	"in",
	"is",
	"lambda",
	"nonlocal",
	"not",
	"or",
	"pass",
	"raise",
	"return",
	"try",
	"while",
	"with",
	"yield",
]);

const SQL_KEYWORDS = new Set([
	"SELECT",
	"FROM",
	"WHERE",
	"GROUP",
	"BY",
	"ORDER",
	"HAVING",
	"LIMIT",
	"OFFSET",
	"JOIN",
	"LEFT",
	"RIGHT",
	"INNER",
	"OUTER",
	"CROSS",
	"ON",
	"AS",
	"WITH",
	"CREATE",
	"OR",
	"REPLACE",
	"TABLE",
	"VIEW",
	"INSERT",
	"INTO",
	"VALUES",
	"UPDATE",
	"SET",
	"DELETE",
	"DROP",
	"ALTER",
	"AND",
	"NOT",
	"IN",
	"IS",
	"NULL",
	"CASE",
	"WHEN",
	"THEN",
	"ELSE",
	"END",
	"DISTINCT",
	"UNION",
	"ALL",
	"ASC",
	"DESC",
	"SUMMARIZE",
	"DESCRIBE",
	"COPY",
	"TO",
	"USING",
	"OVER",
	"PARTITION",
	"WINDOW",
	"QUALIFY",
	"PIVOT",
	"UNPIVOT",
	"VISUALISE",
	"VISUALIZE",
	"DRAW",
	"LABEL",
	"FACET",
	"SCALE",
	"COORD",
	"THEME",
	"SETTING",
	"MAPPING",
	"STAT",
	"PROJECT",
	"PLACE",
]);

const TOKEN_RE =
	/(#[^\n]*|--[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?L?)\b|(<-|->|=>|\|>|%>%|::|==|!=|<=|>=|\*\*)|([A-Za-z_.][A-Za-z0-9_.]*)\s*(?=\()|\b([A-Za-z_.][A-Za-z0-9_.]*)\b/g;

function highlightCode(code: string, lang: "r" | "python" | "sql" | "ggsql"): ReactNode[] {
	const isSql = lang === "sql" || lang === "ggsql";
	const keywords = lang === "r" ? R_KEYWORDS : isSql ? SQL_KEYWORDS : PY_KEYWORDS;
	const isKw = (word: string) => (isSql ? keywords.has(word.toUpperCase()) : keywords.has(word));
	const out: ReactNode[] = [];
	let last = 0;
	let key = 0;

	for (const match of code.matchAll(TOKEN_RE)) {
		const idx = match.index ?? 0;
		if (idx > last) {
			out.push(code.slice(last, idx));
		}
		const [full, comment, strLit, numLit, op, fnName, ident] = match;
		if (comment) {
			out.push(
				<span key={key++} className={styles.tokComment}>
					{comment}
				</span>,
			);
		} else if (strLit) {
			out.push(
				<span key={key++} className={styles.tokString}>
					{strLit}
				</span>,
			);
		} else if (numLit) {
			out.push(
				<span key={key++} className={styles.tokNumber}>
					{numLit}
				</span>,
			);
		} else if (op) {
			out.push(
				<span key={key++} className={styles.tokOp}>
					{op}
				</span>,
			);
		} else if (fnName) {
			const cls = isKw(fnName) ? styles.tokKeyword : styles.tokFn;
			out.push(
				<span key={key++} className={cls}>
					{fnName}
				</span>,
			);
			const trailing = full.slice(fnName.length);
			if (trailing) out.push(trailing);
		} else if (ident) {
			if (isKw(ident)) {
				out.push(
					<span key={key++} className={styles.tokKeyword}>
						{ident}
					</span>,
				);
			} else {
				out.push(ident);
			}
		}
		last = idx + full.length;
	}
	if (last < code.length) out.push(code.slice(last));
	// Ensure trailing newline renders so textarea & pre heights match pixel-for-pixel
	if (code.endsWith("\n") || code.length === 0) out.push("\n");
	return out;
}

export function HighlightedEditor({
	value,
	lang,
	placeholder,
	onChange,
	onRun,
}: {
	value: string;
	lang: "r" | "python" | "sql" | "ggsql";
	placeholder: string;
	onChange: (next: string) => void;
	onRun: () => void;
}) {
	const lines = Math.max(2, value.split("\n").length);
	const highlighted = useMemo(() => (value ? highlightCode(value, lang) : null), [value, lang]);

	const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if ((e.shiftKey || e.ctrlKey || e.metaKey) && e.key === "Enter") {
			e.preventDefault();
			onRun();
			return;
		}
		if (e.key === "Tab") {
			e.preventDefault();
			const el = e.currentTarget;
			const start = el.selectionStart;
			const end = el.selectionEnd;
			const next = `${value.slice(0, start)}  ${value.slice(end)}`;
			onChange(next);
			requestAnimationFrame(() => {
				el.selectionStart = el.selectionEnd = start + 2;
			});
		}
	};

	return (
		<div className={styles.editorWrap}>
			<div className={styles.lineNums} aria-hidden="true">
				{Array.from({ length: lines }, (_, i) => (
					<span key={i}>{i + 1}</span>
				))}
			</div>
			<div className={styles.editorStack}>
				<pre className={styles.highlightLayer} aria-hidden="true">
					<code>{highlighted ?? <span className={styles.placeholder}>{placeholder}</span>}</code>
				</pre>
				<textarea
					className={styles.codeInputLayer}
					rows={lines}
					value={value}
					spellCheck={false}
					autoCapitalize="off"
					autoComplete="off"
					autoCorrect="off"
					onChange={(e) => onChange(e.target.value)}
					onKeyDown={handleKeyDown}
				/>
			</div>
		</div>
	);
}
