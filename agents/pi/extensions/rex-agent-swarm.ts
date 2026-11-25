/**
 * Rex agent swarm
 *
 * `delegate_task` starts a delegate: a pi subagent in its own Rex tab (a window in the current Rex
 * session) without taking focus. The child is an ordinary interactive pi, so the user
 * can watch it and type into it. When it calls `finish_task`, it writes its result and
 * exits, which closes the tab. The parent then gets the result as a message that
 * starts a turn, so it never polls.
 *
 * The child is told it is a child through PI_DELEGATE_RESULT, the file its result goes
 * to. A child registers `finish_task` and not `delegate_task`, so delegates do not nest.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const RESULT_ENV = "PI_DELEGATE_RESULT";
const PARENT_ENV = "PI_DELEGATE_PARENT";

export default function (pi: ExtensionAPI) {
  const resultFile = process.env[RESULT_ENV];
  if (resultFile) {
    const parent = process.env[PARENT_ENV] ?? "";
    // Programs the child runs, pi included, must not inherit the child role.
    delete process.env[RESULT_ENV];
    delete process.env[PARENT_ENV];
    registerChild(pi, resultFile, parent);
  } else {
    registerParent(pi);
  }
}

function registerChild(pi: ExtensionAPI, resultFile: string, parent: string) {
  pi.on("before_agent_start", async (event) => ({
    systemPrompt: `${event.systemPrompt}

## You are a delegate
Another pi session started you in a Rex tab to do one task, given in the first user message. Work on it on your own.
- When the task is done, or you cannot finish it, call \`finish_task\` once with everything the parent needs: what you did, what you found, files you changed, checks you ran and their results, and anything left open. The parent sees only that text. Calling it closes your tab.
- If you need a decision you cannot make yourself, ask the parent with \`intercom({action: "ask", to: "${parent}", message: ...})\` and wait for the reply. Do not ask the user in this tab.
- Do not commit, push or delete work unless the task says to.`,
  }));

  pi.registerTool({
    name: "finish_task",
    label: "Finish task",
    description:
      "Report your final result to the parent session and close this tab. Call once, as your last action, when the task is done or you cannot finish it.",
    parameters: Type.Object({
      result: Type.String({ description: "The full report the parent needs. It sees nothing else." }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      writeFileSync(resultFile, params.result);
      ctx.shutdown(); // Interactive pi defers this until the run settles.
      return { content: [{ type: "text", text: "Result sent to the parent. This tab closes now; end your turn." }], details: {} };
    },
  });
}

type Running = { name: string; waiter: ChildProcess };

function registerParent(pi: ExtensionAPI) {
  const running = new Map<string, Running>();

  pi.on("session_shutdown", async () => {
    // Tabs keep running for the user; only the watchers that would report to this session stop.
    for (const agent of running.values()) agent.waiter.kill();
    running.clear();
  });

  pi.registerTool({
    name: "delegate_task",
    label: "Delegate task",
    description: `Start a delegate: a pi subagent in its own Rex tab, in the background. Returns at once. The tab closes itself when the delegate finishes, and its result arrives later as a message that starts a new turn, so end your turn or keep working; do not sleep or poll.
Start several in one response to run them in parallel. Each child sees only the task text, so put every file path, constraint and acceptance check it needs in the task. A child can ask you a question over intercom; answer with intercom reply. To stop one, run \`rex window close <windowId>\`.
Give writers that run at the same time separate git worktrees.`,
    parameters: Type.Object({
      name: Type.String({
        pattern: "^[a-z][a-z0-9-]{0,31}$",
        description: "Short lowercase name, such as 'review-auth'. It labels the tab and is the child's intercom address.",
      }),
      task: Type.String({ description: "The complete, self-contained task for the child." }),
      model: Type.Optional(Type.String({ description: "provider/id. Defaults to this session's model." })),
      thinking: Type.Optional(
        Type.Union(["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((l) => Type.Literal(l)), {
          description: "Defaults to this session's thinking level.",
        }),
      ),
      cwd: Type.Optional(Type.String({ description: "Working directory. Defaults to this session's." })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const rexSession = process.env.REX_SESSION;
      if (!rexSession) throw new Error("delegate_task needs a Rex terminal: REX_SESSION is not set.");
      if ([...running.values()].some((a) => a.name === params.name)) {
        throw new Error(`A delegate named ${params.name} is still running. Pick another name.`);
      }

      const parentId = ctx.sessionManager.getSessionId();
      const dir = join(tmpdir(), "pi-rex-agent-swarm", parentId);
      mkdirSync(dir, { recursive: true });
      const childSession = randomUUID();
      const resultFile = join(dir, `${params.name}-${childSession}.md`);
      const model = params.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);
      const thinking = params.thinking ?? ctx.thinkingLevel;
      const cwd = params.cwd ?? ctx.cwd;

      const command = [
        "env",
        `${RESULT_ENV}=${resultFile}`,
        `${PARENT_ENV}=${parentId}`,
        "pi",
        "--name", params.name,
        "--session-id", childSession,
        ...(model ? ["--model", model] : []),
        ...(thinking ? ["--thinking", thinking] : []),
        params.task,
      ];
      const created = await rex(["window", "new", "-s", rexSession, `delegate:${params.name}`, "--focus=false", "--json", "-c", cwd, "--", ...command]);
      const { window_id: windowId, block_ids: [blockId] } = JSON.parse(created) as { window_id: string; block_ids: string[] };

      const waiter = spawn("rex", ["wait", blockId], { stdio: "ignore" });
      running.set(blockId, { name: params.name, waiter });
      waiter.on("exit", (code, signal) => {
        if (!running.delete(blockId) || signal) return; // Killed at session shutdown.
        pi.sendMessage(
          { customType: "delegate", content: report(params.name, resultFile, code, cwd, childSession), display: true, details: { name: params.name, windowId } },
          { triggerTurn: true, deliverAs: "followUp" },
        );
      });

      return {
        content: [{
          type: "text",
          text: `Started ${params.name} in Rex tab delegate:${params.name} (window ${windowId}). Its result arrives as a message when it finishes.`,
        }],
        details: { windowId, blockId, resultFile },
      };
    },
  });
}

function report(name: string, resultFile: string, code: number | null, cwd: string, session: string): string {
  try {
    return `Delegate ${name} finished.\n\n${readFileSync(resultFile, "utf8")}`;
  } catch {
    return `Delegate ${name} exited (status ${code}) without calling finish_task: it crashed, or someone closed its tab. Its transcript: run \`pi --session ${session}\` in ${cwd}.`;
  }
}

function rex(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("rex", args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve(out) : reject(new Error(`rex ${args[0]} ${args[1]} failed: ${err.trim() || `status ${code}`}`))));
  });
}
