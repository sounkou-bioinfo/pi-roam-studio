import { bool, method, num, obj, opt, Server, str } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { casPlugin } from "./plugin.ts";

export const CAS_SWITCHES = [
	"cas_put_file",
	"cas_verify",
	"cas_receipts",
	"cas_gc",
] as const;

export const CasToolsKind = casPlugin.thing(
	"tools",
	toolSwitches(CAS_SWITCHES, "CAS"),
);

/**
 * Shared Chord remote service for content-addressed bytes + provenance receipts.
 * Bytes live on disk (~/.pi/cas/sha256/<ab>/<hex>); receipts, GC roots, and scoped
 * ETag remote-cache entries live in Chord tables (backed up by pi.backup).
 */
export const Cas = casPlugin.remote("cas", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { rev: str() },
	methods: {
		putFile: method(obj({ path: str() }), obj({ digest: str(), size: num(), casPath: str() })),
		putBytes: method(obj({ dataBase64: str() }), obj({ digest: str(), size: num(), casPath: str() })),
		stat: method(obj({ digest: str() }), obj({ exists: bool(), size: opt(num()), casPath: opt(str()) })),
		verify: method(obj({ digest: str() }), obj({ ok: bool(), expected: str(), actual: opt(str()), size: opt(num()) })),
		recordReceipt: method(obj({ receiptJson: str() }), obj({ receiptDigest: str() })),
		listReceipts: method(obj({ limit: opt(num()), plugin: opt(str()) }), obj({ reply: str() })),
		verifyReceipt: method(obj({ runId: str() }), obj({ reply: str() })),
		getRemote: method(obj({ scope: str(), url: str() }), obj({ reply: str() })),
		putRemote: method(obj({ scope: str(), url: str(), etag: str(), digest: str() }), obj({ ok: bool() })),
		gc: method(obj({ dryRun: opt(bool()) }), obj({ reply: str() })),
		toolCall: method(obj({ action: str(), args: str() }), obj({ reply: str() })),
	},
});
