import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { pluginFile } from "@earendil-works/chord/plugins";

interface EngineResponse {
	id: string;
	ok: boolean;
	output?: string;
	media?: Array<{ mimeType: string; data: string }>;
	error?: string;
}

class IsolatedEngineWorker {
	private child: ChildProcessWithoutNullStreams | null = null;
	private pending = new Map<
		string,
		{ resolve: (r: EngineResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
	>();
	private queue: Promise<unknown> = Promise.resolve();

	private ensureStarted(): ChildProcessWithoutNullStreams {
		if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
		const workerPath = pluginFile("engine-worker.mjs");
		const child = spawn(process.execPath, [workerPath], {
			stdio: ["pipe", "pipe", "pipe"],
			env: { ...process.env },
		});
		const rl = createInterface({ input: child.stdout });
		rl.on("line", (line) => {
			const trimmed = line.trim();
			if (!trimmed) return;
			try {
				const msg = JSON.parse(trimmed) as EngineResponse;
				const p = this.pending.get(msg.id);
				if (p) {
					clearTimeout(p.timer);
					this.pending.delete(msg.id);
					p.resolve(msg);
				}
			} catch {
				// ignore non-JSON stdout
			}
		});
		child.on("close", (code, signal) => {
			for (const [, p] of this.pending) {
				clearTimeout(p.timer);
				p.reject(
					new Error(
						`Workbench engine worker exited (code=${code ?? "null"}, signal=${signal ?? "none"}) — it will auto-restart on next run`,
					),
				);
			}
			this.pending.clear();
			this.child = null;
		});
		this.child = child;
		return child;
	}

	request(op: "duckdb" | "ggsql", notebook: string, query: string, timeoutMs = 180_000): Promise<EngineResponse> {
		const next = this.queue.then(
			() =>
				new Promise<EngineResponse>((resolvePromise, rejectPromise) => {
					const child = this.ensureStarted();
					const id = randomUUID();
					const timer = setTimeout(() => {
						this.pending.delete(id);
						child.kill("SIGKILL");
						rejectPromise(new Error(`Workbench ${op} execution timed out after ${Math.round(timeoutMs / 1000)}s`));
					}, timeoutMs);
					this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
					child.stdin.write(`${JSON.stringify({ id, op, notebook, query })}\n`);
				}),
		);
		this.queue = next.catch(() => {});
		return next;
	}

	stop(): void {
		if (this.child && this.child.exitCode === null) {
			try {
				this.child.stdin.end();
			} catch {
				// ignore
			}
			this.child.kill("SIGTERM");
		}
		this.child = null;
	}
}

const GLOBAL_ENGINE_KEY = "__piRoamWorkbenchEngineWorker";
const prevWorker = (globalThis as Record<string, unknown>)[GLOBAL_ENGINE_KEY] as
	| { stop: () => void }
	| undefined;
if (prevWorker) {
	try {
		prevWorker.stop();
	} catch {
		// ignore
	}
}

const engineWorker = new IsolatedEngineWorker();
(globalThis as Record<string, unknown>)[GLOBAL_ENGINE_KEY] = engineWorker;

export async function runDuckDBSql(notebook: string, sql: string): Promise<{ output: string }> {
	const res = await engineWorker.request("duckdb", notebook, sql);
	if (!res.ok) throw new Error(res.error || "DuckDB query failed");
	return { output: res.output ?? "" };
}

export async function runGgsqlWasm(
	notebook: string,
	query: string,
): Promise<{ output: string; media: Array<{ mimeType: string; data: string }> }> {
	const res = await engineWorker.request("ggsql", notebook, query);
	if (!res.ok) throw new Error(res.error || "ggsql query failed");
	return { output: res.output ?? "", media: res.media ?? [] };
}
