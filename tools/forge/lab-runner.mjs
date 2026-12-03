import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, isAbsolute } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { makeForgeBridge } from "./bridge.mjs";

const env = process.env;
const repo = env.FORGE_LAB_CHECKOUT;
if (!repo || !isAbsolute(repo) || !env.BOR_FORGE_PILOT_USER_ID) throw new Error("Forge Lab checkout and pilot account required");
const moduleAt = name => import(pathToFileURL(join(repo, "forge", name)).href);
const [{ makeCodingWorkspace }, { makeCodingGitHub, makeOperatorToken }, { makeCodingSandbox }, { makeSolCodingProvider }, { makeCodingDeploy }] = await Promise.all([
  moduleAt("coding-workspace.mjs"), moduleAt("coding-github.mjs"), moduleAt("coding-sandbox.mjs"), moduleAt("sol-coding.mjs"), moduleAt("coding-deploy.mjs"),
]);
const workspace = makeCodingWorkspace({ repo });
const prepare = env.FORGE_ENABLE_CODING === "1" && env.OPENAI_API_KEY && env.FORGE_NODE_IMAGE
  ? (task, files) => makeCodingWorkspace({ repo, generate: makeSolCodingProvider({ apiKey: env.OPENAI_API_KEY }),
    testCandidate: makeCodingSandbox(env.FORGE_NODE_IMAGE) }).prepare(task, files) : null;
const github = () => makeCodingGitHub({ workspace, getToken: makeOperatorToken(repo) });
const deploy = () => makeCodingDeploy({ workspace, github: github(), account: env.FORGE_STAGING_ACCOUNT, token: env.FORGE_STAGING_TOKEN,
  artifact: JSON.parse(readFileSync(env.FORGE_STAGING_ARTIFACT, "utf8")) });
const commitPlan = id => {
  const run = workspace.show(id);
  return { digest: run.approvalDigest, details: { repo: "muhriskiawan23/bor-ai-coding-lab", branch: "forge/task-" + id, base: run.base } };
};
const runners = { commit: { plan: ({ id }) => commitPlan(id), execute: ({ id }, digest) => workspace.commit(id, digest) } };
if (env.FORGE_GITHUB_APP_PRIVATE_KEY) {
  runners.draft = {
    plan: ({ id }) => {
      const local = workspace.receipt(id, "commit");
      const plan = commitPlan(id);
      return { ...plan, details: { ...plan.details, localCommit: local.commit, target: "main" } };
    },
    execute: ({ id }, digest) => github().draft(id, digest),
  };
  runners.merge = {
    plan: async ({ id }) => {
      const plan = await github().mergePlan(id);
      if (!plan.ready) throw new Error("PR is still a draft");
      return { digest: plan.approvalDigest, details: { repo: plan.repository, pull: plan.number, head: plan.head, target: plan.base, method: plan.method } };
    },
    execute: ({ id }, digest) => github().merge(id, digest),
  };
  if (env.FORGE_STAGING_ACCOUNT && env.FORGE_STAGING_TOKEN && env.FORGE_STAGING_ARTIFACT) {
    runners.deploy = {
      plan: async ({ id, version }) => {
        const plan = await deploy().plan(id, version);
        return { digest: plan.approvalDigest, details: { worker: plan.worker, version, commit: plan.commit,
          current: plan.current, traffic: `${plan.percentage}%` } };
      },
      execute: ({ id, version }, digest) => deploy().deploy(id, version, digest),
    };
  }
}

const handle = await makeForgeBridge({ secret: env.BOR_FORGE_BRIDGE_SECRET, pilotUserId: env.BOR_FORGE_PILOT_USER_ID, workspace, prepare, runners });
createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/rpc") { response.writeHead(404).end(); return; }
  try {
    const result = await handle(new Request("http://127.0.0.1:4182/v1/rpc", {
      method: "POST", headers: request.headers, body: Readable.toWeb(request), duplex: "half",
    }));
    response.writeHead(result.status, Object.fromEntries(result.headers)).end(await result.text());
  } catch { response.writeHead(503).end(); }
}).listen(4182, "127.0.0.1");
