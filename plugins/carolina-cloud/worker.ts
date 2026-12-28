import {
	agentTool,
	contribute,
	defineFacet,
	type JsonValue,
	obj,
	oneOf,
	opt,
	SessionRequestReceipt,
	str,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { chord, raiseAsAgents } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	type CodeModeTool,
	defineTool,
	switchedTools,
	switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { CONSOLE_URL } from "./api.ts";
import {
	BILLABLE_ACTIONS,
	CAROLINA_SWITCHES,
	CarolinaApproveRequest,
	CarolinaCloud,
	CarolinaSetupRequest,
	CarolinaToolsKind,
	DESTRUCTIVE_ACTIONS,
	GUARDED_ACTIONS,
	type GuardedAction,
} from "./contract.ts";
import { carolinaPlugin } from "./plugin.ts";

function callRead(action: string, args: Record<string, unknown>, context: any) {
	return chord(async (ctx) => {
		const remote = await ctx.get(CarolinaCloud, {});
		return remote.readCall({ action, args: JSON.stringify(args) }, ctx);
	}, context);
}

function severityOf(action: GuardedAction): "destructive" | "billable" | "mutation" {
	if (DESTRUCTIVE_ACTIONS.has(action)) return "destructive";
	if (BILLABLE_ACTIONS.has(action)) return "billable";
	return "mutation";
}

function carolinaTools(): CodeModeTool[] {
	return [
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_whoami"),
			description: "Inspect Carolina Cloud account identity, organization, quotas, and rate limits.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callRead("carolina_whoami", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_list_instances"),
			description: "List all Carolina Cloud compute instances (QEMU/KVM Ubuntu VMs and RStudio/Marimo/Genomics containers).",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callRead("carolina_list_instances", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_get_instance"),
			description: "Get full details for a Carolina Cloud compute instance by UUID.",
			parameters: obj({ uuid: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRead("carolina_get_instance", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_instance_stats"),
			description: "Get live CPU/RAM/disk resource stats for a running Carolina Cloud container.",
			parameters: obj({ uuid: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRead("carolina_instance_stats", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_list_pipelines"),
			description: "List Carolina Cloud Nextflow pipeline runs.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callRead("carolina_list_pipelines", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_get_pipeline"),
			description:
				"Inspect a Nextflow pipeline run: view='summary' | 'console' | 'tasks' | 'debug-log' | 'resource-report'.",
			parameters: obj({
				id: str(),
				view: opt(oneOf(["summary", "console", "tasks", "debug-log", "resource-report"] as const)),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRead("carolina_get_pipeline", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_list_buckets"),
			description: "List personal scratch and organization/project S3 buckets on Carolina Cloud.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callRead("carolina_list_buckets", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_list_projects"),
			description: "List Carolina Cloud billing projects.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callRead("carolina_list_projects", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_project_spend"),
			description: "Get cumulative spend for a Carolina Cloud billing project.",
			parameters: obj({ id: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRead("carolina_project_spend", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_request_setup"),
			description:
				"Open an interactive Pi Roam setup dialogue in chat and Waiting for me so the human can paste and verify their Carolina Cloud API key securely.",
			parameters: obj({
				reason: opt(str()),
			}),
			structuredOutputSchema: SessionRequestReceipt,
			execute: async ({ reason }, _api, context) => {
				const why = reason?.trim() || "Connect your Carolina Cloud account";
				return answered(
					await raiseAsAgents(
						CarolinaSetupRequest,
						{ input: { reason: why, consoleUrl: CONSOLE_URL }, why },
						context,
					),
				);
			},
		}),
		defineTool({
			name: agentTool(CarolinaToolsKind.name, "carolina_request_action"),
			description:
				"Request human approval via an interactive Pi Roam confirmation card before executing any destructive, billable, or mutating Carolina Cloud API operation (create/stop/restart/delete/clone/restore VM, launch/cancel/share pipeline, create/delete bucket, fetch bucket keys, create/archive project).",
			parameters: obj({
				action: oneOf(GUARDED_ACTIONS),
				summary: str(),
				target: opt(str()),
				payload: opt(str()),
			}),
			structuredOutputSchema: SessionRequestReceipt,
			execute: async ({ action, summary, target, payload }, _api, context) => {
				const severity = severityOf(action);
				const jsonPayload = payload?.trim() || "{}";
				return answered(
					await raiseAsAgents(
						CarolinaApproveRequest,
						{
							input: {
								action,
								severity,
								summary,
								target,
								payload: jsonPayload,
							},
							why: `${severity.toUpperCase()}: ${summary}`,
						},
						context,
					),
				);
			},
		}),
	];
}

export default defineFacet((host, self) => {
	switchesTools(self, CarolinaToolsKind, {
		description:
			"Carolina Cloud life-sciences compute, Nextflow pipelines, and S3 storage with interactive setup and human approval dialogues.",
		instructions:
			"Use read tools (`carolina_whoami`, `carolina_list_instances`, `carolina_list_pipelines`, `carolina_list_buckets`, `carolina_list_projects`) freely. If no API key is configured, call `carolina_request_setup` to show the interactive setup card. For ANY mutating, billable, or destructive operation, call `carolina_request_action` — the human approves and executes it directly from the confirmation card.",
		names: CAROLINA_SWITCHES,
		seed: "Carolina Cloud",
	});
	contribute(host, carolinaPlugin.id("agent"), (part) => {
		switchedTools(part, CarolinaToolsKind, carolinaTools());
	});
});
