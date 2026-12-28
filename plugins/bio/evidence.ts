// Pure TypeScript biomedical evidence lookups (zero CLI shelling)

export async function queryBiomedicalEvidence(source: string, query: string): Promise<Record<string, unknown>> {
	const q = query.trim();
	if (!q) throw new Error("query is required");
	const src = source.trim().toLowerCase();

	if (src === "mygene") {
		const res = await fetch(
			`https://mygene.info/v3/query?q=${encodeURIComponent(q)}&species=human&size=8&fields=symbol,name,entrezgene,ensembl.gene,type_of_gene,summary`,
		);
		if (!res.ok) throw new Error(`MyGene.info ${res.status}`);
		const data = (await res.json()) as { hits?: Array<Record<string, unknown>> };
		return {
			source: "mygene",
			query: q,
			hits: (data.hits ?? []).map((h) => ({
				symbol: h.symbol,
				name: h.name,
				entrez: h.entrezgene,
				ensembl: (h.ensembl as { gene?: string } | undefined)?.gene ?? null,
				type: h.type_of_gene,
				summary: typeof h.summary === "string" ? h.summary.slice(0, 280) : "",
			})),
		};
	}

	if (src === "europepmc") {
		const res = await fetch(
			`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(q)}&format=json&pageSize=8&sort=CITED%20desc`,
		);
		if (!res.ok) throw new Error(`Europe PMC ${res.status}`);
		const data = (await res.json()) as { resultList?: { result?: Array<Record<string, unknown>> } };
		return {
			source: "europepmc",
			query: q,
			papers: (data.resultList?.result ?? []).map((p) => ({
				pmid: p.pmid ?? null,
				doi: p.doi ?? null,
				title: p.title,
				year: p.pubYear,
				journal: p.journalTitle,
				citedByCount: p.citedByCount,
			})),
		};
	}

	if (src === "gwas") {
		const res = await fetch(
			`https://www.ebi.ac.uk/gwas/rest/api/v2/associations?mapped_gene=${encodeURIComponent(q)}&size=10`,
			{ headers: { Accept: "application/json" } },
		);
		if (!res.ok) throw new Error(`GWAS Catalog ${res.status}`);
		const data = (await res.json()) as { _embedded?: { associations?: Array<Record<string, unknown>> } };
		return {
			source: "gwas",
			query: q,
			associations: (data._embedded?.associations ?? []).map((a) => ({
				pvalue: a.pvalue,
				trait: (a.efo_traits as Array<{ efo_trait?: string }> | undefined)?.[0]?.efo_trait ?? "",
				snp: (a.snp_allele as Array<{ rsid?: string }> | undefined)?.[0]?.rsid ?? "",
				pubmedId: a.pubmed_id ?? null,
			})),
		};
	}

	if (src === "genebe") {
		// Accepts "chr17:43091983:C:T" or "17-43091983-C-T" (optional "@hg19" / "@hg38" suffix, default hg38)
		const [coordPart, genomePart] = q.split("@");
		const genome = (genomePart || "hg38").trim();
		const parts = coordPart.replace(/^chr/i, "").split(/[:\-/\s]+/).filter(Boolean);
		if (parts.length < 4) {
			throw new Error("GeneBe query must be 'chr:pos:ref:alt' (e.g. 'chr17:7674220:C:T' or '17-43091983-C-T')");
		}
		const [chr, pos, ref, alt] = parts;
		const url = `https://api.genebe.net/cloud/api-public/v1/variant?chr=${encodeURIComponent(chr)}&pos=${encodeURIComponent(pos)}&ref=${encodeURIComponent(ref)}&alt=${encodeURIComponent(alt)}&genome=${encodeURIComponent(genome)}`;
		const res = await fetch(url, { headers: { Accept: "application/json" } });
		if (!res.ok) throw new Error(`GeneBe ${res.status}`);
		const data = (await res.json()) as { variants?: Array<Record<string, unknown>> };
		const v = data.variants?.[0] ?? {};
		return {
			source: "genebe",
			query: q,
			genome,
			variant: {
				chr: v.chr ?? chr,
				pos: v.pos ?? Number(pos),
				ref: v.ref ?? ref,
				alt: v.alt ?? alt,
				gene: v.gene_symbol ?? null,
				hgvs_c: v.hgvs_c ?? null,
				hgvs_p: v.hgvs_p ?? null,
				acmg_classification: v.acmg_classification ?? null,
				acmg_criteria: v.acmg_criteria ?? "",
				acmg_score: v.acmg_score ?? null,
				clinvar: v.clinvar_classification ?? null,
				alphamissense: v.alphamissense_prediction ?? null,
				gnomad_af: v.gnomad_genomes_af ?? v.gnomad_exomes_af ?? null,
			},
		};
	}

	if (src === "opentargets") {
		const gql = `query Search($q: String!) {
			search(queryString: $q, entityNames: ["target", "disease"], page: { index: 0, size: 8 }) {
				hits { id entity name description }
			}
		}`;
		const res = await fetch("https://api.platform.opentargets.org/api/v4/graphql", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ query: gql, variables: { q } }),
		});
		if (!res.ok) throw new Error(`Open Targets ${res.status}`);
		const data = (await res.json()) as { data?: { search?: { hits?: unknown[] } } };
		return {
			source: "opentargets",
			query: q,
			hits: data.data?.search?.hits ?? [],
		};
	}

	throw new Error(`Unsupported evidence source '${source}'. Use: genebe, opentargets, gwas, europepmc, or mygene.`);
}
