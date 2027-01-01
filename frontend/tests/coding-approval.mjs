import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";

const base = new URL(process.env.SMOKE_ORIGIN ?? "http://127.0.0.1:4320");
assert.equal(base.protocol, "http:");
assert.ok(["127.0.0.1", "localhost"].includes(base.hostname));
const id = "mock-ticket";
const baseCommit = "a".repeat(40);
const candidateCommit = "b".repeat(40);
const repository = "fixture/private-repo";
const proposal = {
  id: "draft", runId: "candidate", revision: 2, repository, branch: "feature/test", baseBranch: "main", baseCommit, candidateCommit,
  title: "Approval fixture", body: "Fixture PR description", approvalDigest: "c".repeat(64),
  status: "awaiting-publication-approval",
};
const plan = {
  id: "plan", runId: "candidate", candidateCommit, profileId: "fixture",
  executable: "/bin/example", args: ["--verify"], timeoutMs: 5000, revision: 2, status: "awaiting-approval",
};
let startedPublication = false;
const ticket = { id, title: "Approval fixture", project: "Mock workspace", description: "Add a label", comments: "", revision: 2, approvedRevision: 2, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), scope: null };
const patch = "diff --git a/ui.txt b/ui.txt\n--- a/ui.txt\n+++ b/ui.txt\n@@ -1 +1 @@\n-Old\n+New\n";
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 870 } });
  const events = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const payload = request.postDataJSON();
    const respond = (json) => route.fulfill({ json });
    if (path === "/api/auth/refresh") return respond({ accessToken: "fixture", expiresIn: 900, user: { id: "test", email: "test@example.invalid" } });
    if (path === "/api/tickets") return respond({ items: [ticket], total: 1, page: 1, pageSize: 10 });
    if (path === `/api/tickets/${id}`) return respond(ticket);
    if (path === "/api/delivery") return respond({
      mappings: [{ id: "mapped", kind: "github", ref: "main", baseCommit, location: `https://github.com/${repository}`, checkout: "/fixtures/repository" }],
      estimates: [{ id: "accepted", revision: 2, evidence: "Synthetic approval" }],
      runs: [{ id: "candidate", status: "candidate-ready", mappingId: "mapped", revision: 2, candidateCommit, baseCommit, branch: "feature/test" }],
      publishing: { available: true, allowedRepositories: [repository] },
    });
    if (path === "/api/coding/status") return respond({ enabled: true, model: "fixture-local-model" });
    if (path === "/api/coding/proposals") {
      assert.deepEqual(payload, { ticketId: id, revision: 2, mappingId: "mapped", estimateId: "accepted", paths: ["ui.txt"] });
      events.push("proposal");
      return respond({ id: "proposal", revision: 2, baseCommit, model: "fixture-local-model", paths: ["ui.txt"], status: "awaiting-approval" });
    }
    if (path === "/api/coding/proposals/proposal/generate") {
      assert.deepEqual(payload, { revision: 2, baseCommit });
      events.push("generate");
      return respond({ status: "generated", patch });
    }
    if (path === "/api/verification/profiles") return respond({ available: true, profiles: [{ id: "fixture", executable: plan.executable, args: plan.args, timeoutMs: plan.timeoutMs }] });
    if (path === "/api/verification/plan") {
      assert.deepEqual(payload, { runId: "candidate", candidateCommit, profileId: "fixture" });
      events.push("verification-plan"); return respond(plan);
    }
    if (path === "/api/verification/plans/plan/run") {
      assert.deepEqual(payload, { confirm: true });
      events.push("verification-run"); return respond({ ...plan, status: "passed", exitCode: 0, output: "Synthetic check passed" });
    }
    if (path === "/api/delivery/runs/candidate/publications") {
      if (request.method() === "GET") return respond(startedPublication ? [proposal] : []);
      assert.deepEqual(payload, {
        revision: 2, candidateCommit, repository, branch: "feature/test", baseBranch: "main", title: "Approval fixture", body: "Fixture PR description",
      });
      startedPublication = true;
      events.push("publication-preview"); return respond(proposal);
    }
    if (path === "/api/delivery/runs/candidate/publications/draft/publish") {
      assert.deepEqual(payload, { approvalDigest: proposal.approvalDigest });
      events.push("publication-approve"); return respond({ ...proposal, status: "published", branchSha: candidateCommit, pullNumber: 7, pullUrl: `https://github.com/${repository}/pull/7` });
    }
    events.push(`unexpected ${path}`);
    return route.fulfill({ status: 404, json: { message: "Unmocked fixture route" } });
  });
  await page.goto(base.href);
  await page.getByRole("button", { name: "Dismiss tour" }).click();
  await page.getByRole("button", { name: /approval fixture/i }).click();
  await page.getByText("Delivery workbench", { exact: true }).click();
  await page.getByText("Draft a patch with local AI").click();
  await page.getByLabel("Exact repository-relative files").fill("ui.txt");
  await page.getByRole("button", { name: "Review AI patch request" }).click();
  let dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("fixture-local-model");
  await expect(dialog).toContainText("ui.txt");
  assert.deepEqual(events, ["proposal"]);
  await dialog.getByRole("button", { name: "Approve local generation" }).click();
  await expect(dialog).toContainText("Review the suggested patch");
  await expect(dialog).toContainText("+New");
  assert.deepEqual(events, ["proposal", "generate"]);
  await dialog.getByRole("button", { name: "Use patch in editor" }).click();
  await expect(page.getByLabel("Unified patch")).toHaveValue(patch);
  await page.getByLabel("Unified patch").fill(patch.replace("+New", "+Reviewed"));
  await expect(page.getByLabel("Unified patch")).toHaveValue(patch.replace("+New", "+Reviewed"));
  assert.deepEqual(events, ["proposal", "generate"]);
  await page.getByText("Run approved verification", { exact: true }).click();
  await page.getByRole("button", { name: "Review verification plan" }).click();
  await expect(dialog).toContainText(plan.executable);
  await expect(dialog).toContainText("--verify");
  assert.deepEqual(events, ["proposal", "generate", "verification-plan"]);
  await dialog.getByRole("button", { name: "Approve verification run" }).click();
  await expect(page.getByText("Runner result: passed")).toBeVisible();

  await page.getByText("Draft pull request review", { exact: true }).click();
  await page.getByLabel("Draft PR description").fill(proposal.body);
  await page.getByRole("button", { name: "Preview draft PR" }).click();
  await expect(dialog).toContainText(repository);
  await expect(dialog).toContainText(proposal.body);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(events, ["proposal", "generate", "verification-plan", "verification-run", "publication-preview"]);
  await page.getByRole("button", { name: "Review publication approval" }).click();
  await dialog.getByRole("button", { name: "Approve push and draft PR" }).click();
  await expect(page.getByRole("link", { name: /open draft pr #7/i })).toHaveAttribute("href", `https://github.com/${repository}/pull/7`);
  assert.deepEqual(events, ["proposal", "generate", "verification-plan", "verification-run", "publication-preview", "publication-approve"]);
  assert.deepEqual(errors, []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "Workflow has no whole-page horizontal overflow");
  console.log("PASS: mocked exact AI, verification, and GitHub approval flows; no real model, commands, or remote writes.");
} finally {
  await browser.close();
}
