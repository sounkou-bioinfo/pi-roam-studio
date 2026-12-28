import {
	bool,
	editor,
	method,
	obj,
	oneOf,
	opt,
	Server,
	str,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { carolinaPlugin } from "./plugin.ts";

export const CAROLINA_SWITCHES = [
	"carolina_whoami",
	"carolina_list_instances",
	"carolina_get_instance",
	"carolina_instance_stats",
	"carolina_list_pipelines",
	"carolina_get_pipeline",
	"carolina_list_buckets",
	"carolina_list_projects",
	"carolina_project_spend",
	"carolina_request_setup",
	"carolina_request_action",
] as const;

export const GUARDED_ACTIONS = [
	"create_instance",
	"update_instance",
	"stop_instance",
	"restart_instance",
	"delete_instance",
	"clone_instance",
	"restore_instance",
	"add_port",
	"remove_port",
	"launch_pipeline",
	"cancel_pipeline",
	"share_pipeline",
	"unshare_pipeline",
	"create_bucket",
	"delete_bucket",
	"get_bucket_keys",
	"create_project",
	"archive_project",
] as const;

export type GuardedAction = (typeof GUARDED_ACTIONS)[number];

export const DESTRUCTIVE_ACTIONS = new Set<GuardedAction>([
	"delete_instance",
	"stop_instance",
	"restore_instance",
	"remove_port",
	"cancel_pipeline",
	"delete_bucket",
	"archive_project",
]);

export const BILLABLE_ACTIONS = new Set<GuardedAction>([
	"create_instance",
	"clone_instance",
	"launch_pipeline",
	"create_bucket",
]);

export const CarolinaToolsKind = carolinaPlugin.thing(
	"tools",
	toolSwitches(CAROLINA_SWITCHES, "Carolina Cloud"),
);

export const CarolinaCloud = carolinaPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { configured: bool() },
	methods: {
		status: method(
			obj({}),
			obj({
				configured: bool(),
				source: str(),
				baseUrl: str(),
				account: opt(str()),
				org: opt(str()),
			}),
		),
		saveApiKey: method(
			obj({
				apiKey: str(),
				baseUrl: opt(str()),
			}),
			obj({
				ok: bool(),
				account: opt(str()),
				org: opt(str()),
				error: opt(str()),
			}),
		),
		clearApiKey: method(obj({}), obj({ ok: bool() })),
		readCall: method(
			obj({
				action: str(),
				args: str(),
			}),
			obj({
				ok: bool(),
				reply: str(),
				needsSetup: opt(bool()),
			}),
		),
		executeApproved: method(
			obj({
				action: oneOf(GUARDED_ACTIONS),
				target: opt(str()),
				payload: str(),
			}),
			obj({
				ok: bool(),
				reply: str(),
			}),
		),
	},
});

export const CarolinaSetupRequest = carolinaPlugin.request("setup", {
	version: 1,
	input: obj({
		reason: str(),
		consoleUrl: str(),
	}),
	answer: obj({
		configured: bool(),
		account: opt(str()),
	}),
	raisedBy: "agents",
	workerRaise: true,
	answeredBy: { atLeast: editor },
	describe: ({ reason }) => `Connect Carolina Cloud API key (${reason})`,
	waiting: "Waiting for a person to enter and verify the Carolina Cloud API key",
});

export const CarolinaApproveRequest = carolinaPlugin.request("approve", {
	version: 1,
	input: obj({
		action: oneOf(GUARDED_ACTIONS),
		severity: oneOf(["destructive", "billable", "mutation"] as const),
		summary: str(),
		target: opt(str()),
		payload: str(),
	}),
	answer: obj({
		approved: bool(),
		ok: opt(bool()),
		reply: opt(str()),
	}),
	raisedBy: "agents",
	workerRaise: true,
	answeredBy: { atLeast: editor },
	describe: ({ action, summary }) => `Approve Carolina Cloud ${action}: ${summary}`,
	waiting: "Waiting for human approval before calling Carolina Cloud",
});
