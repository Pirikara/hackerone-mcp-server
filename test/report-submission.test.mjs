import assert from "node:assert/strict";
import test from "node:test";

process.env.H1_USERNAME = "test-user";
process.env.H1_API_TOKEN = "test-token";

let request;
globalThis.fetch = async (url, init) => {
  request = { url: String(url), init };
  return new Response(JSON.stringify({
    data: { id: "12345", type: "report", attributes: { title: "Finding", state: "new" } },
  }), { status: 201, headers: { "Content-Type": "application/json" } });
};

const { submitReport } = await import("../dist/h1client.js");

test("submitReport sends the required impact attribute", async () => {
  const result = await submitReport({
    program_handle: "security",
    title: "Finding",
    vulnerability_information: "Reproduction steps",
    impact: "An attacker can access another user's data",
  });

  assert.equal(request.url, "https://api.hackerone.com/v1/hackers/reports");
  assert.deepEqual(JSON.parse(request.init.body), {
    data: {
      type: "report",
      attributes: {
        team_handle: "security",
        title: "Finding",
        vulnerability_information: "Reproduction steps",
        impact: "An attacker can access another user's data",
      },
    },
  });
  assert.equal(result.url, "https://hackerone.com/reports/12345");
});
