import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";

const documentationUrl = "https://api.hackerone.com/hacker-resources/";
const snapshotUrl = new URL("../schemas/hacker-api-contract.json", import.meta.url);
const referenceUrl = "https://api.hackerone.com/hacker-reference/";
const referenceSnapshotUrl = new URL("../schemas/hacker-api-reference.json", import.meta.url);

// The methods and paths exposed by src/h1client.ts. Keep this list in sync
// when adding or removing a public Hacker API operation.
const implementedEndpoints = [
  "GET /hackers/hacktivity",
  "GET /hackers/me/reports",
  "POST /hackers/reports",
  "GET /hackers/reports/{id}",
  "GET /hackers/payments/balance",
  "GET /hackers/payments/earnings",
  "GET /hackers/payments/payouts",
  "GET /hackers/programs",
  "GET /hackers/programs/{handle}",
  "GET /hackers/programs/{handle}/scope_exclusions",
  "GET /hackers/programs/{handle}/structured_scopes",
  "GET /hackers/programs/{handle}/weaknesses",
  "GET /hackers/report_intents",
  "POST /hackers/report_intents",
  "GET /hackers/report_intents/{id}",
  "PATCH /hackers/report_intents/{id}",
  "DELETE /hackers/report_intents/{id}",
  "POST /hackers/report_intents/{id}/submit",
  "GET /hackers/report_intents/{report_intent_id}/attachments",
  "POST /hackers/report_intents/{report_intent_id}/attachments",
  "DELETE /hackers/report_intents/{report_intent_id}/attachments/{id}",
].sort();

function plainText(html) {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function tableRows(section, label) {
  const labelAt = section.indexOf(`<p><strong>${label}</strong></p>`);
  if (labelAt < 0) return [];
  const table = section.slice(labelAt).match(/<table>[\s\S]*?<\/table>/)?.[0];
  if (!table) throw new Error(`Missing ${label} table`);
  const body = table.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? "";
  return [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((match) =>
    [...match[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map((cell) =>
      plainText(cell[1])
    )
  );
}

export function parseHackerApiDocumentation(html) {
  const markers = [...html.matchAll(/<p><code>((?:GET|POST|PATCH|DELETE) \/hackers\/[^<]+)<\/code><\/p>/g)];
  assert.ok(markers.length > 0, "No Hacker API endpoints found in documentation");
  const contracts = markers.map((marker) => {
    const nextHeading = html.slice(marker.index + marker[0].length).search(/<h[23](?:\s|>)/);
    const end = nextHeading < 0 ? html.length : marker.index + marker[0].length + nextHeading;
    const section = html.slice(marker.index + marker[0].length, end);
    return {
      endpoint: plainText(marker[1]),
      parameters: tableRows(section, "Parameters").map(([name, location, type, required]) => ({
        name,
        in: location,
        type,
        required: required === "true",
      })),
      enumValues: tableRows(section, "Enumerated Values").map(([name, value]) => ({
        name,
        value,
      })),
    };
  });
  contracts.sort((a, b) => a.endpoint.localeCompare(b.endpoint));
  assert.equal(new Set(contracts.map((contract) => contract.endpoint)).size, contracts.length,
    "Duplicate endpoint in Hacker API documentation");
  return contracts;
}

export function parseHackerApiReference(html) {
  const markers = [...html.matchAll(/<h2 id='([^']+)'/g)];
  assert.ok(markers.length > 0, "No Hacker API response types found in documentation");
  return markers.map((marker, index) => {
    const end = markers[index + 1]?.index ?? html.length;
    const section = html.slice(marker.index, end);
    return {
      type: marker[1],
      attributes: tableRows(section, "Attributes").map(([name, type, required]) => ({
        name,
        type,
        required: required === "true",
      })),
      enumValues: tableRows(section, "Enumerated Values").map(([name, value]) => ({
        name,
        value,
      })),
    };
  }).sort((a, b) => a.type.localeCompare(b.type));
}

async function fetchDocumentation(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`HackerOne documentation returned HTTP ${response.status}: ${url}`);
  return response.text();
}

async function main() {
  const [resourceHtml, referenceHtml] = await Promise.all([
    fetchDocumentation(documentationUrl),
    fetchDocumentation(referenceUrl),
  ]);
  const current = parseHackerApiDocumentation(resourceHtml);
  const currentReference = parseHackerApiReference(referenceHtml);
  const documentedEndpoints = current.map((contract) => contract.endpoint).sort();
  const missing = documentedEndpoints.filter((endpoint) => !implementedEndpoints.includes(endpoint));
  const undocumented = implementedEndpoints.filter((endpoint) => !documentedEndpoints.includes(endpoint));
  if (missing.length || undocumented.length) {
    throw new Error([
      `Hacker API endpoint coverage changed.`,
      `New, unimplemented: ${missing.join(", ") || "none"}`,
      `No longer documented: ${undocumented.join(", ") || "none"}`,
    ].join("\n"));
  }

  if (process.argv.includes("--update")) {
    await writeFile(snapshotUrl, `${JSON.stringify(current, null, 2)}\n`);
    await writeFile(referenceSnapshotUrl, `${JSON.stringify(currentReference, null, 2)}\n`);
    console.log(`Updated ${current.length} endpoint contracts and ${currentReference.length} response types from official Hacker API documentation.`);
    return;
  }

  const expected = JSON.parse(await readFile(snapshotUrl, "utf8"));
  const expectedReference = JSON.parse(await readFile(referenceSnapshotUrl, "utf8"));
  const changed = current.filter((contract, index) =>
    JSON.stringify(contract) !== JSON.stringify(expected[index])
  );
  if (changed.length || current.length !== expected.length) {
    throw new Error(
      `Hacker API parameter or enum schema changed for: ${changed.map((contract) => contract.endpoint).join(", ") || "endpoint count"}. ` +
      "Review https://api.hackerone.com/hacker-resources/ and refresh the snapshot with npm run check:api -- --update after updating the MCP."
    );
  }
  const changedTypes = currentReference.filter((resource, index) =>
    JSON.stringify(resource) !== JSON.stringify(expectedReference[index])
  );
  if (changedTypes.length || currentReference.length !== expectedReference.length) {
    throw new Error(
      `Hacker API response schema changed for: ${changedTypes.map((resource) => resource.type).join(", ") || "type count"}. ` +
      "Review https://api.hackerone.com/hacker-reference/ and refresh the snapshot after updating the MCP."
    );
  }
  console.log(`Checked ${current.length} endpoints and ${currentReference.length} response types against official Hacker API documentation.`);
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], "file:").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
