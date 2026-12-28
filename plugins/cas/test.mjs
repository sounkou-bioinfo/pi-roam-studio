import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computeEnvDigest, ENV_DESCRIPTOR_SCHEMA, rootedDigestsOf, sealReceipt } from "./reproducibility.ts";
import { CasBlobStore, isContentAddress, sha256Bytes } from "./store.ts";

test("CasBlobStore: streaming putFile, putBytes idempotency, readRange, and corruption detection", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-roam-cas-test-"));
	try {
		const store = new CasBlobStore(join(dir, "cas"));
		const srcFile = join(dir, "sample.vcf");
		const content = "##fileformat=VCFv4.2\nchr1\t100\t.\tA\tG\t99\tPASS\t.\n";
		await writeFile(srcFile, content, "utf8");

		const a = await store.putFile(srcFile);
		const b = await store.putBytes(content);
		assert.equal(a.digest, b.digest);
		assert.equal(a.size, Buffer.byteLength(content));
		assert.equal(isContentAddress(a.digest), true);

		// Byte-range read (simulating HTTP 206 Range for IGV.js / indexed BAM/VCF)
		const slice = await store.readRange(a.digest, 2, 10);
		assert.equal(Buffer.from(slice).toString("utf8"), "fileformat");

		// Clean verification
		const ok = await store.verify(a.digest);
		assert.equal(ok.ok, true);
		assert.equal(ok.actual, a.digest);

		// Simulate bit-rot on disk -> verify() must catch it
		await writeFile(a.casPath, "corrupted bytes", "utf8");
		const bad = await store.verify(a.digest);
		assert.equal(bad.ok, false);
		assert.notEqual(bad.actual, a.digest);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("EnvDescriptor canonicalization is order-independent and excludes notes", () => {
	const env1 = {
		schema: ENV_DESCRIPTOR_SCHEMA,
		kind: "composite",
		layers: [
			{ kind: "platform", os: "linux", arch: "x64" },
			{
				kind: "duckdb",
				version: "v1.5.2",
				extensions: [
					{ name: "duckhts", version: "0.1" },
					{ name: "duckvep", version: "0.2" },
				],
			},
		],
		notes: ["note A"],
	};
	const env2 = {
		schema: ENV_DESCRIPTOR_SCHEMA,
		kind: "composite",
		layers: [
			{
				kind: "duckdb",
				version: "v1.5.2",
				extensions: [
					{ name: "duckvep", version: "0.2" },
					{ name: "duckhts", version: "0.1" },
				],
			},
			{ kind: "platform", os: "linux", arch: "x64" },
		],
		notes: ["different human annotation"],
	};
	assert.equal(computeEnvDigest(env1), computeEnvDigest(env2));
});

test("sealReceipt and rootedDigestsOf collect all reachable CAS digests", () => {
	const env = { schema: ENV_DESCRIPTOR_SCHEMA, kind: "unknown", layers: [] };
	const inDigest = sha256Bytes("input");
	const outDigest = sha256Bytes("output");
	const plotDigest = sha256Bytes("png-bytes");
	const receipt = sealReceipt({
		runId: "run-1",
		plugin: "sounkou-bioinfo.bio",
		kind: "sql",
		label: "test",
		createdAt: 1700000000000,
		codeDigest: sha256Bytes("SELECT 1"),
		inputs: [{ path: "/tmp/in.vcf", digest: inDigest, size: 5 }],
		env,
		envDigest: computeEnvDigest(env),
		outputDigest: outDigest,
		outputs: [{ label: "plot", mimeType: "image/png", digest: plotDigest, size: 9 }],
	});
	assert.equal(isContentAddress(receipt.receiptDigest), true);
	const rooted = new Set(rootedDigestsOf(receipt));
	assert.equal(rooted.has(inDigest), true);
	assert.equal(rooted.has(outDigest), true);
	assert.equal(rooted.has(plotDigest), true);
});
