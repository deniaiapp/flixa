import { describe, expect, it } from "vitest";
import { parseCreatedPullRequest, parsePullRequest, parsePullRequestList } from "./github";

describe("parseCreatedPullRequest", () => {
  it("reads the address `gh pr create` ends with", () => {
    expect(
      parseCreatedPullRequest(
        "Creating pull request for flixa/x into main in deniaiapp/flixa\n\nhttps://github.com/deniaiapp/flixa/pull/351\n",
      ),
    ).toEqual({ number: 351, url: "https://github.com/deniaiapp/flixa/pull/351" });
  });

  it("says so when there is none", () => {
    expect(() => parseCreatedPullRequest("")).toThrow(/did not say where/);
  });
});

describe("parsePullRequestList", () => {
  it("reads what `gh pr list --json` prints", () => {
    const output = JSON.stringify([
      {
        number: 12,
        title: "Add a PR viewer",
        state: "OPEN",
        isDraft: true,
        headRefName: "pr-viewer",
        author: { login: "rai" },
        updatedAt: "2026-11-28T10:00:00Z",
      },
      { number: 2, title: "Old", state: "MERGED", author: { login: "app/renovate", is_bot: true } },
    ]);
    expect(parsePullRequestList(output)).toEqual([
      {
        number: 12,
        title: "Add a PR viewer",
        state: "open",
        draft: true,
        branch: "pr-viewer",
        author: "rai",
        updatedAt: "2026-11-28T10:00:00Z",
      },
      {
        number: 2,
        title: "Old",
        state: "merged",
        draft: false,
        branch: "",
        author: "renovate",
        updatedAt: "",
      },
    ]);
  });

  it("refuses output that is not JSON", () => {
    expect(() => parsePullRequestList("not json")).toThrow("not JSON");
  });
});

describe("parsePullRequest", () => {
  const output = JSON.stringify({
    number: 12,
    title: "Add a PR viewer",
    state: "OPEN",
    isDraft: false,
    headRefName: "pr-viewer",
    baseRefName: "main",
    author: { login: "rai" },
    updatedAt: "2026-11-28T10:00:00Z",
    body: "Shows pull requests.",
    url: "https://github.com/deniaiapp/flixa/pull/12",
    additions: 40,
    deletions: 3,
    changedFiles: 5,
    mergeable: "CONFLICTING",
    reviewDecision: "CHANGES_REQUESTED",
    statusCheckRollup: [
      {
        __typename: "CheckRun",
        name: "test",
        workflowName: "CI",
        status: "COMPLETED",
        conclusion: "SUCCESS",
        detailsUrl: "https://github.com/deniaiapp/flixa/actions/runs/1",
      },
      { __typename: "CheckRun", name: "build", status: "IN_PROGRESS", conclusion: "" },
      { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
      { __typename: "CheckRun", name: "docs", status: "COMPLETED", conclusion: "SKIPPED" },
      {
        __typename: "StatusContext",
        context: "deploy/preview",
        state: "PENDING",
        targetUrl: "javascript:alert(1)",
      },
    ],
    comments: [
      { id: "c2", author: { login: "rai" }, body: "Done.", createdAt: "2026-11-28T09:00:00Z" },
      {
        id: "c3",
        author: { login: "bot" },
        body: "spam",
        createdAt: "2026-11-28T09:30:00Z",
        isMinimized: true,
      },
    ],
    reviews: [
      {
        id: "r1",
        author: { login: "mio" },
        body: "Please rename this.",
        state: "CHANGES_REQUESTED",
        submittedAt: "2026-11-28T08:00:00Z",
      },
      // Only carries comments on lines.
      {
        id: "r2",
        author: { login: "mio" },
        body: "",
        state: "COMMENTED",
        submittedAt: "2026-11-28T08:30:00Z",
      },
      {
        id: "r3",
        author: { login: "mio" },
        body: "",
        state: "APPROVED",
        submittedAt: "2026-11-28T09:40:00Z",
      },
    ],
  });

  it("reads the pull request, its checks, and its conversation in order", () => {
    const pullRequest = parsePullRequest(output);
    expect(pullRequest).toMatchObject({
      number: 12,
      state: "open",
      baseBranch: "main",
      additions: 40,
      deletions: 3,
      changedFiles: 5,
      conflicts: true,
      reviewDecision: "changes_requested",
      url: "https://github.com/deniaiapp/flixa/pull/12",
    });
    expect(pullRequest.checks).toEqual([
      {
        name: "CI / test",
        state: "passed",
        url: "https://github.com/deniaiapp/flixa/actions/runs/1",
      },
      { name: "build", state: "pending" },
      { name: "lint", state: "failed" },
      { name: "docs", state: "skipped" },
      // A link that is not https is left out.
      { name: "deploy/preview", state: "pending" },
    ]);
    expect(pullRequest.comments.map((comment) => [comment.id, comment.review])).toEqual([
      ["r1", "changes_requested"],
      ["c2", undefined],
      ["r3", "approved"],
    ]);
  });
});
