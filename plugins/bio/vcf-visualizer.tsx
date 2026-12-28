import { useMemo, useState } from "react";
import { inferTrioMode, type VcfDataset, type VcfRecord } from "./vcf.ts";

export { buildVcfDataset, decodeVcfDataset, VCF_MIME, type VcfDataset, type VcfRecord } from "./vcf.ts";

const PALETTE = ["#3b82f6", "#ef4444", "#f59e0b", "#10b981", "#a855f7", "#06b6d4", "#ec4899", "#94a3b8"];

function semanticColor(val: string, colorIndex: Map<string, string>): string {
	const u = val.toUpperCase();
	if (u === "HIGH" || u === "PATHOGENIC" || u === "DE_NOVO") return "#ef4444";
	if (u === "MODERATE" || u === "LIKELY_PATHOGENIC") return "#f59e0b";
	if (u === "LOW" || u === "PASS") return "#38bdf8";
	if (u === "BENIGN" || u === "LIKELY_BENIGN" || u === "MODIFIER") return "#94a3b8";
	const existing = colorIndex.get(val);
	if (existing) return existing;
	const picked = PALETTE[colorIndex.size % PALETTE.length];
	colorIndex.set(val, picked);
	return picked;
}

function fmtBp(pos: number): string {
	if (pos >= 1_000_000) return `${(pos / 1_000_000).toFixed(2)} Mb`;
	if (pos >= 1_000) return `${(pos / 1_000).toFixed(1)} kb`;
	return `${pos} bp`;
}

export function VcfVisualizer({
	dataset,
	onQueryGene,
	onQueryGeneBe,
}: {
	dataset: VcfDataset;
	onQueryGene?: (gene: string) => void;
	onQueryGeneBe?: (v: VcfRecord) => void;
}) {
	const contigs = dataset.contigs;
	// Strictly single-contig coordinate view: never mix distinct chromosomes on one linear x-axis!
	const [activeContig, setActiveContig] = useState<string>(contigs[0]?.name ?? "");
	const [colorBy, setColorBy] = useState<string>(
		dataset.categoricalInfoKeys.find((k) => /impact|acmg|clinsig/i.test(k)) ??
			dataset.categoricalInfoKeys[0] ??
			"FILTER",
	);
	const [yMetric, setYMetric] = useState<string>(
		dataset.numericInfoKeys.find((k) => /^af$|gnomad|vaf/i.test(k)) ? `neglog10:${dataset.numericInfoKeys.find((k) => /^af$|gnomad|vaf/i.test(k))}` : "QUAL",
	);
	const [filterText, setFilterText] = useState("");
	const [selectedIdx, setSelectedIdx] = useState<number>(0);

	// Optional user-mapped Trio roles (strictly from discovered sampleNames, zero hardcoded names!)
	const [proband, setProband] = useState<string>(dataset.sampleNames[0] ?? "");
	const [mother, setMother] = useState<string>(dataset.sampleNames[1] ?? "");
	const [father, setFather] = useState<string>(dataset.sampleNames[2] ?? "");
	const hasTrio = dataset.sampleNames.length >= 3 && proband && mother && father;

	const contigRecords = useMemo(() => {
		const q = filterText.trim().toLowerCase();
		return dataset.records.filter((r) => {
			if (activeContig && r.chrom !== activeContig) return false;
			if (!q) return true;
			if (`${r.chrom}:${r.pos}`.toLowerCase().includes(q)) return true;
			if (r.id?.toLowerCase().includes(q)) return true;
			if (r.annotation?.gene?.toLowerCase().includes(q)) return true;
			for (const [k, v] of Object.entries(r.info)) {
				if (k.toLowerCase().includes(q) || v.toLowerCase().includes(q)) return true;
			}
			return false;
		});
	}, [dataset.records, activeContig, filterText]);

	const colorIndex = useMemo(() => new Map<string, string>(), [colorBy, activeContig]);

	const categoryOf = (r: VcfRecord): string => {
		if (colorBy === "FILTER") return r.filter || "—";
		if (colorBy === "TRIO" && hasTrio) return inferTrioMode(r, proband, mother, father) || "—";
		return r.info[colorBy] || r.annotation?.impact || "—";
	};

	const metricOf = (r: VcfRecord): number => {
		if (yMetric === "QUAL") return r.qual ?? 0;
		if (yMetric.startsWith("neglog10:")) {
			const k = yMetric.slice("neglog10:".length);
			const n = Number(r.info[k]);
			return Number.isFinite(n) && n > 0 ? Math.min(8, Math.max(0.2, -Math.log10(n))) : 0;
		}
		const n = Number(r.info[yMetric]);
		return Number.isFinite(n) ? n : 0;
	};

	const selected = contigRecords[Math.min(selectedIdx, Math.max(0, contigRecords.length - 1))] ?? null;

	// Single-contig SVG coordinate geometry
	const W = 740;
	const H = 160;
	const PAD_X = 42;
	const BASE_Y = 126;
	const TOP_Y = 24;

	const posMin = contigRecords.length > 0 ? Math.min(...contigRecords.map((r) => r.pos)) : 0;
	const posMax = contigRecords.length > 0 ? Math.max(...contigRecords.map((r) => r.pos)) : 1;
	const span = Math.max(1, posMax - posMin);
	const maxY = Math.max(1, ...contigRecords.map(metricOf));

	return (
		<div
			style={{
				border: "1px solid #262b36",
				borderRadius: 10,
				background: "#0f1117",
				color: "#e5e7eb",
				padding: 12,
				fontFamily: "system-ui, -apple-system, sans-serif",
				fontSize: 12,
			}}
		>
			{/* Header + Provenance badge */}
			<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
				<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
					<strong style={{ fontSize: 13 }}>{dataset.title || "VCF / BCF Schema Inspector"}</strong>
					<span style={{ opacity: 0.65 }}>
						{dataset.records.length} records · {contigs.length} contig{contigs.length === 1 ? "" : "s"}
						{dataset.sampleNames.length > 0 ? ` · ${dataset.sampleNames.length} samples` : ""}
					</span>
				</div>
				{dataset.provenance && (
					<code
						style={{ fontSize: 10, background: "#161922", border: "1px solid #334155", borderRadius: 6, padding: "2px 6px", color: "#93c5fd" }}
						title={`Receipt: ${dataset.provenance.receiptDigest}\nEnv: ${dataset.provenance.envDigest}\nCode: ${dataset.provenance.codeDigest}`}
					>
						CAS {dataset.provenance.receiptDigest.slice(0, 19)}…
					</code>
				)}
			</div>

			{/* Contig selector strip (genomically isolated per contig) */}
			<div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 8 }}>
				{contigs.map((c) => {
					const active = c.name === activeContig;
					return (
						<button
							key={c.name}
							type="button"
							onClick={() => {
								setActiveContig(c.name);
								setSelectedIdx(0);
							}}
							style={{
								border: `1px solid ${active ? "#3b82f6" : "#2d3545"}`,
								borderRadius: 6,
								padding: "3px 8px",
								fontSize: 11,
								cursor: "pointer",
								background: active ? "#1d4ed8" : "#161922",
								color: "#f8fafc",
							}}
						>
							<strong>{c.name}</strong> <span style={{ opacity: 0.75 }}>({c.count})</span>
						</button>
					);
				})}
			</div>

			{/* Dynamic controls: Color-by, Y-axis metric, search filter, optional sample role mapping */}
			<div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
				<label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, opacity: 0.85 }}>
					Color:
					<select
						value={colorBy}
						onChange={(e) => setColorBy(e.target.value)}
						style={{ background: "#161922", color: "#f8fafc", border: "1px solid #334155", borderRadius: 5, padding: "2px 6px", fontSize: 11 }}
					>
						<option value="FILTER">FILTER</option>
						{hasTrio && <option value="TRIO">Trio Mode</option>}
						{dataset.categoricalInfoKeys.map((k) => (
							<option key={k} value={k}>
								INFO.{k}
							</option>
						))}
					</select>
				</label>

				<label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, opacity: 0.85 }}>
					Y-axis:
					<select
						value={yMetric}
						onChange={(e) => setYMetric(e.target.value)}
						style={{ background: "#161922", color: "#f8fafc", border: "1px solid #334155", borderRadius: 5, padding: "2px 6px", fontSize: 11 }}
					>
						<option value="QUAL">QUAL</option>
						{dataset.numericInfoKeys.map((k) => (
							<option key={k} value={/^af$|gnomad|vaf/i.test(k) ? `neglog10:${k}` : k}>
								{/^af$|gnomad|vaf/i.test(k) ? `-log10(INFO.${k})` : `INFO.${k}`}
							</option>
						))}
					</select>
				</label>

				<input
					value={filterText}
					onChange={(e) => {
						setFilterText(e.target.value);
						setSelectedIdx(0);
					}}
					placeholder="Filter INFO / locus / rsID…"
					style={{ background: "#161922", color: "#f8fafc", border: "1px solid #334155", borderRadius: 5, padding: "2px 8px", fontSize: 11, minWidth: 160 }}
				/>

				{dataset.sampleNames.length >= 3 && (
					<div style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 11, opacity: 0.85 }}>
						<span>Trio:</span>
						{[
							["P", proband, setProband],
							["M", mother, setMother],
							["F", father, setFather],
						].map(([lbl, val, setter]) => (
							<select
								key={lbl as string}
								value={val as string}
								onChange={(e) => (setter as (v: string) => void)(e.target.value)}
								title={`Map ${lbl} sample`}
								style={{ background: "#161922", color: "#cbd5e1", border: "1px solid #334155", borderRadius: 5, padding: "2px 4px", fontSize: 10 }}
							>
								{dataset.sampleNames.map((s) => (
									<option key={s} value={s}>
										{lbl as string}:{s}
									</option>
								))}
							</select>
						))}
					</div>
				)}
			</div>

			{/* Single-contig coordinate track */}
			<svg
				viewBox={`0 0 ${W} ${H}`}
				style={{ width: "100%", height: "auto", display: "block", background: "#141821", borderRadius: 8, marginBottom: 10 }}
			>
				<line x1={PAD_X} y1={BASE_Y} x2={W - PAD_X} y2={BASE_Y} stroke="#334155" strokeWidth={2} />
				<text x={PAD_X} y={H - 10} fill="#94a3b8" fontSize={10}>
					{activeContig}: {fmtBp(posMin)} ({posMin.toLocaleString()})
				</text>
				<text x={W - PAD_X} y={H - 10} fill="#94a3b8" fontSize={10} textAnchor="end">
					{fmtBp(posMax)} ({posMax.toLocaleString()})
				</text>
				<text x={8} y={TOP_Y + 4} fill="#64748b" fontSize={9}>
					{yMetric}
				</text>
				{contigRecords.map((r, i) => {
					const x = contigRecords.length === 1 ? W / 2 : PAD_X + ((r.pos - posMin) / span) * (W - 2 * PAD_X);
					const y = BASE_Y - (metricOf(r) / maxY) * (BASE_Y - TOP_Y);
					const col = semanticColor(categoryOf(r), colorIndex);
					const isSel = selected === r;
					const label = r.annotation?.gene || r.id || `${r.ref}>${r.alt}`;
					return (
						<g
							key={`${r.chrom}:${r.pos}:${r.ref}>${r.alt}:${i}`}
							style={{ cursor: "pointer" }}
							onClick={() => setSelectedIdx(i)}
						>
							<line x1={x} y1={BASE_Y} x2={x} y2={y} stroke={col} strokeWidth={isSel ? 2.6 : 1.5} opacity={0.85} />
							<circle
								cx={x}
								cy={y}
								r={isSel ? 7.2 : 5}
								fill={col}
								stroke={isSel ? "#ffffff" : "#0f1117"}
								strokeWidth={isSel ? 2 : 1.2}
							/>
							{isSel && (
								<text x={x} y={y - 10} fill="#f8fafc" fontSize={10} fontWeight={700} textAnchor="middle">
									{label}
								</text>
							)}
						</g>
					);
				})}
			</svg>

			{/* Schema-driven Selected Record Inspector (all INFO_* + all FORMAT_*_<sample>) */}
			{selected && (
				<div
					style={{
						background: "#161922",
						border: "1px solid #334155",
						borderRadius: 8,
						padding: "8px 10px",
						marginBottom: 8,
					}}
				>
					<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
						<div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
							<strong>
								{selected.chrom}:{selected.pos.toLocaleString()} {selected.ref}→{selected.alt}
							</strong>
							{selected.id && <code style={{ opacity: 0.75 }}>{selected.id}</code>}
							{selected.qual !== undefined && <code style={{ opacity: 0.8 }}>QUAL={selected.qual}</code>}
							{selected.filter && <code style={{ opacity: 0.8 }}>FILTER={selected.filter}</code>}
							{hasTrio && (
								<span style={{ background: "#312e81", color: "#c7d2fe", borderRadius: 5, padding: "1px 6px", fontSize: 10, fontWeight: 700 }}>
									{inferTrioMode(selected, proband, mother, father)}
								</span>
							)}
						</div>
						<div style={{ display: "flex", gap: 6 }}>
							{onQueryGeneBe && (
								<button
									type="button"
									onClick={() => onQueryGeneBe(selected)}
									style={{ border: "1px solid #10b981", background: "#047857", color: "#fff", borderRadius: 5, padding: "2px 8px", fontSize: 11, cursor: "pointer" }}
								>
									GeneBe ACMG
								</button>
							)}
							{selected.annotation?.gene && onQueryGene && (
								<button
									type="button"
									onClick={() => onQueryGene(selected.annotation!.gene!)}
									style={{ border: "1px solid #3b82f6", background: "#1d4ed8", color: "#fff", borderRadius: 5, padding: "2px 8px", fontSize: 11, cursor: "pointer" }}
								>
									Open Targets: {selected.annotation.gene}
								</button>
							)}
						</div>
					</div>

					{/* Dynamic INFO fields */}
					<div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: Object.keys(selected.samples).length > 0 ? 6 : 0 }}>
						{Object.entries(selected.info).map(([k, v]) => (
							<code key={k} style={{ fontSize: 10, background: "#0f1117", border: "1px solid #262b36", borderRadius: 4, padding: "1px 5px" }}>
								<span style={{ color: "#94a3b8" }}>{k}=</span>
								{v.length > 42 ? `${v.slice(0, 42)}…` : v}
							</code>
						))}
					</div>

					{/* Dynamic Sample FORMAT fields */}
					{Object.keys(selected.samples).length > 0 && (
						<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
							{Object.entries(selected.samples).map(([sample, fields]) => (
								<code key={sample} style={{ fontSize: 10, background: "#111827", border: "1px solid #374151", borderRadius: 4, padding: "2px 6px" }}>
									<strong>{sample}</strong>:{" "}
									{Object.entries(fields)
										.map(([fk, fv]) => `${fk}=${fv}`)
										.join(" ")}
								</code>
							))}
						</div>
					)}
				</div>
			)}

			{/* Dynamic Table for active contig */}
			<div style={{ maxHeight: 165, overflow: "auto", border: "1px solid #1f2937", borderRadius: 6 }}>
				<table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
					<thead>
						<tr style={{ background: "#161922", textAlign: "left", color: "#94a3b8" }}>
							<th style={{ padding: "5px 8px" }}>POS</th>
							<th style={{ padding: "5px 8px" }}>Alleles</th>
							<th style={{ padding: "5px 8px" }}>QUAL</th>
							<th style={{ padding: "5px 8px" }}>{colorBy}</th>
							{dataset.sampleNames.slice(0, 4).map((s) => (
								<th key={s} style={{ padding: "5px 8px" }}>
									{s}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{contigRecords.map((r, i) => {
							const isSel = selected === r;
							const cat = categoryOf(r);
							return (
								<tr
									key={`${r.chrom}:${r.pos}:${i}`}
									onClick={() => setSelectedIdx(i)}
									style={{
										cursor: "pointer",
										background: isSel ? "rgba(37, 99, 235, 0.22)" : "transparent",
										borderTop: "1px solid #1e2430",
									}}
								>
									<td style={{ padding: "4px 8px", fontFamily: "monospace" }}>{r.pos.toLocaleString()}</td>
									<td style={{ padding: "4px 8px", fontFamily: "monospace" }}>
										{r.ref}→{r.alt}
									</td>
									<td style={{ padding: "4px 8px", fontFamily: "monospace" }}>{r.qual ?? "—"}</td>
									<td style={{ padding: "4px 8px", color: semanticColor(cat, colorIndex), fontWeight: 600 }}>{cat}</td>
									{dataset.sampleNames.slice(0, 4).map((s) => (
										<td key={s} style={{ padding: "4px 8px", fontFamily: "monospace" }}>
											{r.samples[s]?.GT || "—"}
										</td>
									))}
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</div>
	);
}
