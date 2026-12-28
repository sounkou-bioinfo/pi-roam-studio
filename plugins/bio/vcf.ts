export const VCF_MIME = "application/vnd.pi-bio.vcf+json";

export interface VcfRecord {
	chrom: string;
	pos: number;
	id?: string;
	ref: string;
	alt: string;
	qual?: number;
	filter?: string;
	/** Every dynamically discovered INFO_* (or auxiliary) column verbatim. */
	info: Record<string, string>;
	/** Dynamically discovered per-sample FORMAT fields: sample -> { GT, DP, GQ, ... }. */
	samples: Record<string, Record<string, string>>;
	/** Parsed VEP CSQ / SnpEff ANN summary when present in INFO_CSQ or INFO_ANN. */
	annotation?: {
		source: "VEP_CSQ" | "SNPEFF_ANN" | "INFO";
		gene?: string;
		impact?: string;
		consequence?: string;
	};
}

export interface VcfDataset {
	schema: "pi-bio.vcf_dataset.v2";
	title?: string;
	/** Discovered contigs in genomic order of appearance with counts and coordinate bounds. */
	contigs: Array<{ name: string; count: number; minPos: number; maxPos: number }>;
	/** Discovered sample names from FORMAT_*_<sample> columns. */
	sampleNames: string[];
	/** Discovered INFO column keys (normalized without INFO_ prefix). */
	infoKeys: string[];
	/** Discovered numeric INFO keys usable as y-axis metrics (e.g. AF, DP, AC). */
	numericInfoKeys: string[];
	/** Discovered categorical INFO keys usable for color-coding/filtering. */
	categoricalInfoKeys: string[];
	/** Optional CAS provenance receipt summary attached to this dataset. */
	provenance?: {
		receiptDigest: string;
		envDigest: string;
		codeDigest: string;
		inputs: Array<{ path: string; digest: string; size: number }>;
	};
	records: VcfRecord[];
}

function isEmptyVal(v: unknown): boolean {
	if (v === null || v === undefined) return true;
	const s = String(v).trim();
	return s === "" || s === "NULL" || s === ".";
}

function parseVepOrSnpEff(info: Record<string, string>): VcfRecord["annotation"] | undefined {
	// Standard SnpEff ANN: Allele|Annotation|Annotation_Impact|Gene_Name|Gene_ID|...
	if (info.ANN && info.ANN.includes("|")) {
		const first = info.ANN.split(",")[0] || "";
		const parts = first.split("|");
		return {
			source: "SNPEFF_ANN",
			consequence: parts[1] || undefined,
			impact: parts[2] || undefined,
			gene: parts[3] || undefined,
		};
	}
	// Standard VEP CSQ (default field order): Allele|Consequence|IMPACT|SYMBOL|...
	if (info.CSQ && info.CSQ.includes("|")) {
		const first = info.CSQ.split(",")[0] || "";
		const parts = first.split("|");
		return {
			source: "VEP_CSQ",
			consequence: parts[1] || undefined,
			impact: parts[2] || undefined,
			gene: parts[3] || undefined,
		};
	}
	// Fallback: only if explicit INFO keys exist in the file's own schema
	const gene = info.GENE || info.SYMBOL || info.GENE_SYMBOL;
	const impact = info.IMPACT;
	const consequence = info.CSQ || info.CONSEQUENCE || info.EFFECT;
	if (gene || impact || consequence) {
		return { source: "INFO", gene, impact, consequence };
	}
	return undefined;
}

/**
 * Schema-driven VCF extractor: requires only mandatory VCF v4.2 columns (CHROM, POS, REF, ALT).
 * Discovers all INFO_* and FORMAT_<field>_<sample> columns dynamically with zero hardcoded sample
 * names or hardcoded annotation schemas.
 */
export function buildVcfDataset(
	columns: string[],
	rows: Array<Record<string, unknown>>,
	title?: string,
	provenance?: VcfDataset["provenance"],
): VcfDataset | null {
	const byLower = new Map<string, string>();
	for (const c of columns) byLower.set(c.toLowerCase(), c);

	const cChrom = byLower.get("chrom") ?? byLower.get("chr") ?? byLower.get("chromosome");
	const cPos = byLower.get("pos") ?? byLower.get("position");
	const cRef = byLower.get("ref") ?? byLower.get("reference");
	const cAlt = byLower.get("alt") ?? byLower.get("alternate");
	if (!cChrom || !cPos || !cRef || !cAlt) return null;

	const cId = byLower.get("id");
	const cQual = byLower.get("qual") ?? byLower.get("quality");
	const cFilter = byLower.get("filter");
	const coreSet = new Set([cChrom, cPos, cRef, cAlt, cId, cQual, cFilter].filter(Boolean) as string[]);

	// Discover FORMAT_<TAG>_<SAMPLE> columns (DuckHTS read_bcf convention)
	const formatCols: Array<{ col: string; tag: string; sample: string }> = [];
	const sampleSet = new Set<string>();
	const infoCols: Array<{ col: string; key: string }> = [];

	for (const col of columns) {
		if (coreSet.has(col)) continue;
		const fm = /^FORMAT_([A-Za-z0-9]+)_(.+)$/.exec(col);
		if (fm) {
			formatCols.push({ col, tag: fm[1], sample: fm[2] });
			sampleSet.add(fm[2]);
			continue;
		}
		const im = /^INFO_(.+)$/i.exec(col);
		infoCols.push({ col, key: im ? im[1] : col });
	}

	const records: VcfRecord[] = [];
	const contigMap = new Map<string, { name: string; count: number; minPos: number; maxPos: number }>();
	const numericStats = new Map<string, { numeric: number; total: number }>();
	const distinctVals = new Map<string, Set<string>>();

	for (const row of rows) {
		const pos = Number(row[cPos]);
		const chrom = String(row[cChrom] ?? "").trim();
		if (!chrom || !Number.isFinite(pos)) continue;

		const info: Record<string, string> = {};
		for (const { col, key } of infoCols) {
			if (isEmptyVal(row[col])) continue;
			const val = String(row[col]).trim();
			info[key] = val;
			const st = numericStats.get(key) ?? { numeric: 0, total: 0 };
			st.total += 1;
			if (Number.isFinite(Number(val))) st.numeric += 1;
			numericStats.set(key, st);
			const dv = distinctVals.get(key) ?? new Set<string>();
			if (dv.size < 25) dv.add(val);
			distinctVals.set(key, dv);
		}

		const samples: Record<string, Record<string, string>> = {};
		for (const { col, tag, sample } of formatCols) {
			if (isEmptyVal(row[col])) continue;
			if (!samples[sample]) samples[sample] = {};
			samples[sample][tag] = String(row[col]).trim();
		}

		const qualNum = cQual && !isEmptyVal(row[cQual]) ? Number(row[cQual]) : undefined;
		const rec: VcfRecord = {
			chrom,
			pos,
			id: cId && !isEmptyVal(row[cId]) ? String(row[cId]) : undefined,
			ref: String(row[cRef] ?? ""),
			alt: String(row[cAlt] ?? ""),
			qual: qualNum !== undefined && Number.isFinite(qualNum) ? Math.round(qualNum * 10) / 10 : undefined,
			filter: cFilter && !isEmptyVal(row[cFilter]) ? String(row[cFilter]) : undefined,
			info,
			samples,
			annotation: parseVepOrSnpEff(info),
		};
		records.push(rec);

		const cg = contigMap.get(chrom);
		if (!cg) {
			contigMap.set(chrom, { name: chrom, count: 1, minPos: pos, maxPos: pos });
		} else {
			cg.count += 1;
			if (pos < cg.minPos) cg.minPos = pos;
			if (pos > cg.maxPos) cg.maxPos = pos;
		}
	}

	if (records.length === 0) return null;

	const infoKeys = infoCols.map((c) => c.key);
	const numericInfoKeys = infoKeys.filter((k) => {
		const st = numericStats.get(k);
		return st && st.total > 0 && st.numeric === st.total;
	});
	const categoricalInfoKeys = infoKeys.filter((k) => {
		const st = numericStats.get(k);
		const dv = distinctVals.get(k);
		return st && st.total > 0 && st.numeric < st.total && dv && dv.size >= 1 && dv.size <= 16;
	});

	return {
		schema: "pi-bio.vcf_dataset.v2",
		title,
		contigs: [...contigMap.values()],
		sampleNames: [...sampleSet],
		infoKeys,
		numericInfoKeys,
		categoricalInfoKeys,
		provenance,
		records,
	};
}

/** Compute Mendelian trio inheritance dynamically for ANY user-selected (proband, mother, father) sample triple. */
export function inferTrioMode(
	rec: VcfRecord,
	proband?: string,
	mother?: string,
	father?: string,
): string | undefined {
	if (!proband || !mother || !father) return undefined;
	const p = rec.samples[proband]?.GT;
	const m = rec.samples[mother]?.GT;
	const f = rec.samples[father]?.GT;
	if (!p || !m || !f) return undefined;
	const isRef = (gt: string) => gt === "0/0" || gt === "0|0";
	const isHomAlt = (gt: string) => gt === "1/1" || gt === "1|1";
	if (isRef(p)) return "REF";
	if (isRef(m) && isRef(f)) return "DE_NOVO";
	if (isHomAlt(p) && !isRef(m) && !isRef(f)) return "AR_HOM";
	if (!isRef(m) && isRef(f)) return "MAT_INH";
	if (isRef(m) && !isRef(f)) return "PAT_INH";
	return "SHARED";
}

export function decodeVcfDataset(b64: string): VcfDataset | null {
	try {
		const bin = atob(b64);
		const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
		const parsed = JSON.parse(new TextDecoder().decode(bytes)) as VcfDataset;
		if (parsed && parsed.schema === "pi-bio.vcf_dataset.v2" && Array.isArray(parsed.records)) {
			return parsed;
		}
		return null;
	} catch {
		return null;
	}
}
