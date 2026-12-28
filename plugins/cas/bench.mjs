import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeEnvDigest, ENV_DESCRIPTOR_SCHEMA, rootedDigestsOf, sealReceipt } from "./reproducibility.ts";
import { CasBlobStore, sha256Bytes } from "./store.ts";

const dir = await mkdtemp(join(tmpdir(), "cas-readme-"));
try {
	const store = new CasBlobStore(join(dir, "cas"));
	const sizesKB = [16, 64, 256, 1024, 4096];
	const bench = [];

	for (const kb of sizesKB) {
		const f = join(dir, `blob_${kb}.bin`);
		await writeFile(f, randomBytes(kb * 1024));
		const t0 = performance.now();
		const put = await store.putFile(f);
		const t1 = performance.now();
		const dedup = await store.putFile(f);
		const t2 = performance.now();
		const ver = await store.verify(put.digest);
		const t3 = performance.now();
		bench.push({
			size_kb: kb,
			ingest_ms: +(t1 - t0).toFixed(2),
			dedup_ms: +(t2 - t1).toFixed(2),
			verify_ms: +(t3 - t2).toFixed(2),
			digest: `${put.digest.slice(0, 20)}…`,
			verified: ver.ok && put.digest === dedup.digest,
		});
	}

	const sample = await store.putBytes("CHROM\tPOS\tREF\tALT\nchr17\t7674220\tC\tT\n");
	const env = {
		schema: ENV_DESCRIPTOR_SCHEMA,
		kind: "composite",
		layers: [
			{ kind: "platform", os: process.platform, arch: process.arch },
			{ kind: "executable", name: "node", version: process.version },
		],
	};
	const receipt = sealReceipt({
		runId: "demo-run-01",
		plugin: "sounkou-bioinfo.cas",
		kind: "demo",
		label: "literate-readme-check",
		createdAt: Date.now(),
		codeDigest: sha256Bytes("SELECT * FROM read_bcf(input)"),
		inputs: [{ path: "sample.vcf", digest: sample.digest, size: sample.size }],
		env,
		envDigest: computeEnvDigest(env),
		outputDigest: sample.digest,
		outputs: [],
	});

	const beforeCorrupt = (await store.verify(sample.digest)).ok;
	await writeFile(sample.casPath, "TAMPERED_BYTES");
	const afterCorrupt = (await store.verify(sample.digest)).ok;

	console.log(
		JSON.stringify({
			bench,
			receiptDigest: receipt.receiptDigest,
			envDigest: receipt.envDigest,
			rootedCount: rootedDigestsOf(receipt).length,
			beforeCorrupt,
			afterCorrupt,
		}),
	);
} finally {
	await rm(dir, { recursive: true, force: true });
}
