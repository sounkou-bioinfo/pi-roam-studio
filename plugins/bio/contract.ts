import { method, obj, opt, Server, str } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { bioPlugin } from "./plugin.ts";

export const BioApp = bioPlugin.app("app");

export const BIO_SWITCHES = [
	"bio_sql",
	"bio_tables",
	"bio_r_eval",
	"bio_r_reset",
	"bio_evidence",
	"bio_receipts",
	"bio_verify",
] as const;

export const BioToolsKind = bioPlugin.thing(
	"tools",
	toolSwitches(BIO_SWITCHES, "Bio"),
);

export const BioAgent = bioPlugin.remote("bio", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { rev: str() },
	methods: {
		listTables: method(obj({}), obj({ reply: str() })),
		runSql: method(obj({ sql: str(), label: opt(str()) }), obj({ reply: str() })),
		runR: method(obj({ code: str(), session: opt(str()) }), obj({ reply: str() })),
		resetR: method(obj({ session: opt(str()) }), obj({ reply: str() })),
		queryEvidence: method(
			obj({
				source: str(), // "opentargets" | "gwas" | "europepmc" | "mygene"
				query: str(),
			}),
			obj({ reply: str() }),
		),
		recentRuns: method(obj({}), obj({ reply: str() })),
		verifyReceipt: method(obj({ runId: str() }), obj({ reply: str() })),
		toolCall: method(obj({ action: str(), args: str() }), obj({ reply: str() })),
	},
});
