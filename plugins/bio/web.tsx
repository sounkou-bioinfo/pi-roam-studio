import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { AppsIcon, ErrorLine, plugin, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useState } from "react";
import styles from "./bio.module.css";
import { BioAgent } from "./contract.ts";
import { QuartoMediaRenderersRef, TastefullCardRenderersRef } from "./extensions.ts";
import { bioPlugin } from "./plugin.ts";
import { decodeVcfDataset, VCF_MIME, type VcfDataset, VcfVisualizer } from "./vcf-visualizer.tsx";

const messages = bioPlugin.messages({
	en: { title: "Bio" },
});

interface BioTable {
	name: string;
	rows: number;
	columns: Array<{ name: string; type: string }>;
}

interface BioRun {
	id: string;
	kind: string;
	label: string;
	input: string;
	output: string;
	error: string;
	media: Array<{ mimeType: string; data: string }>;
	receipt?: {
		receiptDigest: string;
		envDigest: string;
		codeDigest: string;
		outputDigest: string;
		inputs: Array<{ path: string; digest: string; size: number }>;
	} | null;
	createdAt: number;
}

const paneToken = plugin(bioPlugin.name).sidePart<string | undefined>("pane");

export default defineFacet((_host, self) => {
	self.contribute(SessionParts, [
		sidePart({
			token: paneToken,
			title: messages.message("title"),
			icon: AppsIcon,
			component: () => <BioView />,
			keepMounted: true,
			route: {
				parse: (segments) => segments[0] || undefined,
				format: (value) => (value ? [value] : []),
			},
		}),
	]);
	self.contribute(Translations, messages.translations);

	// Register schema-driven VCF/BCF Inspector into Pi Roam Quarto Workbench (when installed)
	self.contribute(QuartoMediaRenderersRef, {
		mimeType: VCF_MIME,
		render: ({ data }) => {
			const parsed = decodeVcfDataset(data);
			return parsed ? <VcfVisualizer dataset={parsed} /> : null;
		},
	});

	// Register schema-driven VCF comparison card into Pi Roam Tastefull (when installed)
	self.contribute(TastefullCardRenderersRef, {
		kind: "vcf-locus",
		render: ({ item, response, setPick }) => {
			const itemId = String(item.id || "vcf");
			const options = Array.isArray(item.options)
				? (item.options as Array<{ id: string; label: string; dataset?: VcfDataset }>)
				: [];
			return (
				<div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 12 }}>
					{options.map((opt) => {
						const picked = response.picks[itemId] === opt.id;
						return (
							<div
								key={opt.id}
								style={{
									border: `1px solid ${picked ? "#2563eb" : "#262b36"}`,
									borderRadius: 10,
									padding: 10,
									background: "#12151d",
								}}
							>
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
									<strong>{opt.label}</strong>
									<button
										type="button"
										onClick={() => setPick(itemId, opt.id)}
										style={{
											border: "1px solid #334155",
											borderRadius: 6,
											padding: "3px 10px",
											background: picked ? "#2563eb" : "#1f2937",
											color: "#fff",
											cursor: "pointer",
											fontSize: 12,
										}}
									>
										{picked ? "✓ Picked" : "Pick"}
									</button>
								</div>
								{opt.dataset && <VcfVisualizer dataset={opt.dataset} />}
							</div>
						);
					})}
				</div>
			);
		},
	});
});

const NO_PARAMS = {};
const REV_READ = ["rev"] as const;

const SAMPLE_VCF_SQL = `SELECT * FROM read_bcf('/root/pi-bioroam/data/trio_case_01.vcf');`;

function BioView() {
	const hold = useHeld(BioAgent, NO_PARAMS, REV_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const rev = hold.kind === "ready" ? hold.held.data.rev : "";
	const action = useAction(service);

	const [tab, setTab] = useState<"runs" | "tables" | "evidence">("runs");
	const [tables, setTables] = useState<BioTable[]>([]);
	const [duckhts, setDuckhts] = useState(false);
	const [runs, setRuns] = useState<BioRun[]>([]);
	const [sqlInput, setSqlInput] = useState("SHOW TABLES;");
	const [rInput, setRInput] = useState("summary(mtcars[, 1:4])");
	const [evSource, setEvSource] = useState("opentargets");
	const [evQuery, setEvQuery] = useState("BRCA1");
	const [busy, setBusy] = useState(false);
	const [verifyStatus, setVerifyStatus] = useState<Record<string, string>>({});

	const refresh = useCallback(() => {
		if (!service) return;
		void action.overlap(async (ctx) => {
			const [tRes, rRes] = await Promise.all([
				service.plain.listTables({}, ctx),
				service.plain.recentRuns({}, ctx),
			]);
			const tParsed = JSON.parse(tRes.reply) as { tables: BioTable[]; duckhtsLoaded: boolean };
			const rParsed = JSON.parse(rRes.reply) as { runs: BioRun[] };
			setTables(tParsed.tables ?? []);
			setDuckhts(Boolean(tParsed.duckhtsLoaded));
			setRuns(rParsed.runs ?? []);
		});
	}, [service]);

	useEffect(() => {
		if (service) refresh();
	}, [service, rev]);

	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;

	return (
		<div className={styles.root}>
			<header className={styles.topbar}>
				<div className={styles.row}>
					<strong>Bio</strong>
					<span className={styles.badge}>science.duckdb{duckhts ? " · DuckHTS" : ""}</span>
				</div>
				<div className={styles.row}>
					<button
						type="button"
						className={styles.btn}
						disabled={busy}
						onClick={() => {
							if (!service) return;
							setBusy(true);
							setSqlInput("SELECT * FROM variants ORDER BY chrom, pos;");
							void action.overlap(async (ctx) => {
								try {
									await service.plain.runSql({ sql: SAMPLE_VCF_SQL, label: "Sample Clinical VCF" }, ctx);
									setTab("runs");
									refresh();
								} finally {
									setBusy(false);
								}
							});
						}}
					>
						+ Sample VCF
					</button>
					<button type="button" className={tab === "runs" ? styles.activeBtn : styles.btn} onClick={() => setTab("runs")}>
						Runs ({runs.length})
					</button>
					<button type="button" className={tab === "tables" ? styles.activeBtn : styles.btn} onClick={() => setTab("tables")}>
						Tables ({tables.length})
					</button>
					<button type="button" className={tab === "evidence" ? styles.activeBtn : styles.btn} onClick={() => setTab("evidence")}>
						Evidence
					</button>
				</div>
			</header>

			<main className={styles.body}>
				{tab === "tables" && (
					<section className={styles.stack}>
						{tables.length === 0 ? (
							<p className={styles.muted}>No tables in science.duckdb yet. Run a CREATE TABLE SQL query or ask Pi to load a VCF/Parquet file.</p>
						) : (
							tables.map((t) => (
								<div key={t.name} className={styles.card}>
									<div className={styles.cardHead}>
										<strong>{t.name}</strong>
										<span className={styles.muted}>{t.rows.toLocaleString()} rows</span>
									</div>
									<div className={styles.cols}>
										{t.columns.map((c) => (
											<code key={c.name} className={styles.colPill}>
												{c.name}: {c.type}
											</code>
										))}
									</div>
								</div>
							))
						)}
					</section>
				)}

				{tab === "evidence" && (
					<section className={styles.stack}>
						<div className={styles.row}>
							<select className={styles.inputSmall} value={evSource} onChange={(e) => setEvSource(e.target.value)}>
								<option value="genebe">GeneBe (ACMG)</option>
								<option value="opentargets">Open Targets</option>
								<option value="gwas">GWAS Catalog</option>
								<option value="europepmc">Europe PMC</option>
								<option value="mygene">MyGene.info</option>
							</select>
							<input
								className={styles.input}
								value={evQuery}
								onChange={(e) => setEvQuery(e.target.value)}
								placeholder="Gene, variant, or disease (e.g. BRCA1, PCSK9)…"
							/>
							<button
								type="button"
								className={styles.primaryBtn}
								disabled={busy}
								onClick={() => {
									if (!service) return;
									setBusy(true);
									void action.overlap(async (ctx) => {
										try {
											await service.plain.queryEvidence({ source: evSource, query: evQuery }, ctx);
											setTab("runs");
											refresh();
										} finally {
											setBusy(false);
										}
									});
								}}
							>
								Query
							</button>
						</div>
					</section>
				)}

				{tab === "runs" && (
					<section className={styles.stack}>
						<div className={styles.quickGrid}>
							<div className={styles.card}>
								<div className={styles.cardHead}>
									<strong>DuckDB SQL</strong>
									<button
										type="button"
										className={styles.primaryBtn}
										disabled={busy}
										onClick={() => {
											if (!service) return;
											setBusy(true);
											void action.overlap(async (ctx) => {
												try {
													await service.plain.runSql({ sql: sqlInput }, ctx);
													refresh();
												} finally {
													setBusy(false);
												}
											});
										}}
									>
										▶ SQL
									</button>
								</div>
								<textarea className={styles.codeArea} rows={3} value={sqlInput} onChange={(e) => setSqlInput(e.target.value)} />
							</div>
							<div className={styles.card}>
								<div className={styles.cardHead}>
									<strong>Persistent R</strong>
									<button
										type="button"
										className={styles.primaryBtn}
										disabled={busy}
										onClick={() => {
											if (!service) return;
											setBusy(true);
											void action.overlap(async (ctx) => {
												try {
													await service.plain.runR({ code: rInput }, ctx);
													refresh();
												} finally {
													setBusy(false);
												}
											});
										}}
									>
										▶ R
									</button>
								</div>
								<textarea className={styles.codeArea} rows={3} value={rInput} onChange={(e) => setRInput(e.target.value)} />
							</div>
						</div>

						{runs.map((r) => (
							<article key={r.id} className={styles.card}>
								<div className={styles.cardHead}>
									<strong>{r.label}</strong>
									<div className={styles.row}>
										{r.receipt && (
											<>
												<code style={{ fontSize: 10, opacity: 0.8 }} title={`Receipt: ${r.receipt.receiptDigest}\nEnv: ${r.receipt.envDigest}\nInputs: ${r.receipt.inputs.length}`}>
													CAS {r.receipt.receiptDigest.slice(0, 16)}… · {r.receipt.inputs.length} input{r.receipt.inputs.length === 1 ? "" : "s"}
												</code>
												<button
													type="button"
													className={styles.btn}
													onClick={() => {
														if (!service) return;
														void action.overlap(async (ctx) => {
															const res = await service.plain.verifyReceipt({ runId: r.id }, ctx);
															const parsed = JSON.parse(res.reply) as { ok?: boolean };
															setVerifyStatus((s) => ({ ...s, [r.id]: parsed.ok ? "✓ Verified" : "✕ Mismatch" }));
														});
													}}
												>
													{verifyStatus[r.id] || "Verify CAS"}
												</button>
											</>
										)}
										<span className={styles.muted}>{r.kind.toUpperCase()}</span>
									</div>
								</div>
								{r.output && <pre className={styles.stdout}>{r.output}</pre>}
								{r.error && <pre className={styles.stderr}>{r.error}</pre>}
								{r.media.map((m, i) => {
									if (m.mimeType === VCF_MIME) {
										const parsed = decodeVcfDataset(m.data);
										return parsed ? (
											<VcfVisualizer
												key={i}
												dataset={parsed}
												onQueryGeneBe={(v) => {
													if (!service) return;
													const coord = `${v.chrom}:${v.pos}:${v.ref}:${v.alt}`;
													setEvSource("genebe");
													setEvQuery(coord);
													setBusy(true);
													void action.overlap(async (ctx) => {
														try {
															await service.plain.queryEvidence({ source: "genebe", query: coord }, ctx);
															refresh();
														} finally {
															setBusy(false);
														}
													});
												}}
												onQueryGene={(gene) => {
													if (!service) return;
													setEvSource("opentargets");
													setEvQuery(gene);
													setBusy(true);
													void action.overlap(async (ctx) => {
														try {
															await service.plain.queryEvidence({ source: "opentargets", query: gene }, ctx);
															refresh();
														} finally {
															setBusy(false);
														}
													});
												}}
											/>
										) : null;
									}
									return <img key={i} src={`data:${m.mimeType};base64,${m.data}`} alt={`Bio plot ${i + 1}`} className={styles.plot} />;
								})}
							</article>
						))}
					</section>
				)}
			</main>
		</div>
	);
}
