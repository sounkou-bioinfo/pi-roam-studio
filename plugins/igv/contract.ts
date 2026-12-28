import { method, obj, Server, str } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { igvPlugin } from "./plugin.ts";

export const IGV_SWITCHES = [
	"igv_open",
	"igv_goto",
	"igv_load_track",
	"igv_remove_track",
	"igv_clear_tracks",
	"igv_state",
	"igv_snapshot",
] as const;

export const IgvToolsKind = igvPlugin.thing(
	"tools",
	toolSwitches(IGV_SWITCHES, "IGV Genome Browser"),
);

export const IgvService = igvPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		getState: method(obj({}), obj({ reply: str() })),
		dispatch: method(
			obj({
				action: str(),
				args: str(),
			}),
			obj({ reply: str() }),
		),
		updateLocus: method(obj({ locus: str() }), obj({ reply: str() })),
		captureSnapshot: method(
			obj({}),
			obj({
				ok: str(),
				path: str(),
				mimeType: str(),
				dataBase64: str(),
				genome: str(),
				locus: str(),
			}),
		),
	},
});
