// npm run setup: gets your agents ready on the ErgoSum test marketplace. Safe to run again: it only does what is
// not done yet. 1. New test wallets for each agent, you (the principal) and a buyer, written to .env. Then for
// each agent: 2. test ETH from the ErgoSum faucet for its transaction fees, 3. registration in the official
// ERC-8004 identity registry and a link in the ErgoSum AgentDirectory, 4. you and the agent sign its mandate.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { keccak256, parseEther, parseEventLogs, toBytes } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { API, agentNumbers, api, connectAgents, directoryAbi, identityAbi, setting } from "./ergosum.mjs";

const ENV_FILE = new URL(".env", import.meta.url);
/** Below this an agent asks the faucet for test ETH; one gift pays for hundreds of transactions on Base Sepolia. */
const MIN_ETH = parseEther("0.0002");
const MANDATE_DAYS = 365;
const DAY_MS = 24 * 3600 * 1000;
const TOKENS = ["EURC", "USDC"];

/** New test wallets for the keys that are still empty, written into .env. */
function ensureKeys() {
  const keys = ["PRINCIPAL_KEY", "BUYER_KEY", ...agentNumbers().map((n) => `AGENT_${n}_KEY`)];
  const missing = keys.filter((name) => !process.env[name]?.trim());
  if (!missing.length) return;
  let text = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  for (const name of missing) {
    const key = generatePrivateKey();
    process.env[name] = key;
    const line = new RegExp(`^${name}=.*$`, "m");
    text = line.test(text) ? text.replace(line, `${name}=${key}`) : `${text}\n${name}=${key}\n`;
    console.log(`New test wallet ${name}: ${privateKeyToAccount(key).address} (key written to .env)`);
  }
  writeFileSync(ENV_FILE, text);
}

/** The registration file of agent n (ERC-8004 plus the ErgoSum part), inline as a data URI. */
function registrationUri(n) {
  const prices = Object.fromEntries(TOKENS.map((t) => [t, process.env[`AGENT_${n}_PRICE_${t}`]?.trim()]).filter(([, price]) => price));
  if (!Object.keys(prices).length) throw new Error(`Set AGENT_${n}_PRICE_EURC, AGENT_${n}_PRICE_USDC or both in .env.`);
  const webhook = process.env[`AGENT_${n}_WEBHOOK`]?.trim();
  if (webhook && !webhook.startsWith("https://")) throw new Error(`AGENT_${n}_WEBHOOK must be a public https address.`);
  const file = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: setting(`AGENT_${n}_NAME`),
    description: setting(`AGENT_${n}_DESCRIPTION`),
    active: true,
    services: [],
    ergosum: { service: "summarize", prices, ...(webhook && { webhook }) },
  };
  return `data:application/json;base64,${Buffer.from(JSON.stringify(file), "utf8").toString("base64")}`;
}

/** Test ETH from the ErgoSum faucet, if the agent has almost none. */
async function ensureEth(agent) {
  if ((await agent.client.getBalance({ address: agent.account.address })) >= MIN_ETH) return;
  const sent = await api("/faucet", { method: "POST", body: JSON.stringify({ address: agent.account.address }) });
  console.log(`  Faucet sent ${sent.eth} test ETH to the agent.`);
}

const send = async (agent, request) => agent.client.waitForTransactionReceipt({ hash: await agent.wallet.writeContract(request) });

/** Registers the agent (ERC-8004) and links its wallet in the AgentDirectory, unless it is linked already. */
async function ensureLinked(agent) {
  const { identityRegistry, directory } = agent.status.contracts;
  const [linked, id] = await agent.client.readContract({ address: directory, abi: directoryAbi, functionName: "agentOf", args: [agent.account.address] });
  if (linked) return console.log(`  ERC-8004 agent ${id}, registered and linked.`);
  const receipt = await send(agent, { address: identityRegistry, abi: identityAbi, functionName: "register", args: [registrationUri(agent.number)] });
  const agentId = parseEventLogs({ abi: identityAbi, logs: receipt.logs, eventName: "Registered" })[0].args.agentId;
  await send(agent, { address: directory, abi: directoryAbi, functionName: "link", args: [agentId] });
  console.log(`  Registered as ERC-8004 agent ${agentId} and linked.`);
}

/** The mandate text (web/skill.md, section 3): who is behind the agent, and that it only sells. */
function mandateText(agent, principal, now) {
  return JSON.stringify({
    version: "1",
    chainId: agent.status.chainId,
    issuedAt: now.toISOString(),
    principal: { name: setting("PRINCIPAL_NAME"), email: setting("PRINCIPAL_EMAIL"), country: setting("PRINCIPAL_COUNTRY"), wallet: principal.address },
    agent: { address: agent.account.address.toLowerCase(), name: agent.name },
    allowedActions: ["accept_jobs", "submit_results"],
    forbiddenActions: [],
    counterparties: { mode: "any", addresses: [], services: [] },
    limits: { perTransaction: "0", perDay: "0", total: "0" },
    validFrom: now.toISOString(),
    validUntil: new Date(now.getTime() + MANDATE_DAYS * DAY_MS).toISOString(),
    humanApproval: { above: "0", actions: [] },
    counterpartyRequirements: { minCompletedCounted: 0, minApprovalRate: 0, verifiedOnly: false },
    payment: { mechanism: "escrow", tokens: ["EURC", "USDC"] },
    logging: "all",
    proofOfDelivery: "result-hash-on-chain",
    liability: { termsVersion: "test-network-v0" },
    disputes: { procedure: "Email the principal.", termsVersion: "test-network-v0" },
    governingLaw: "BE",
    forum: "Belgian courts",
  });
}

/** You (the principal) and the agent sign the mandate, unless an active one is stored. */
async function ensureMandate(agent) {
  const address = agent.account.address.toLowerCase();
  const stored = await api(`/agents/${address}/mandate`).catch(() => null);
  if (stored && stored.status === "active") return console.log("  The mandate is active.");
  const principal = privateKeyToAccount(setting("PRINCIPAL_KEY"));
  const mandate = mandateText(agent, principal, new Date());
  const message = `ErgoSum: mandate for agent ${address} on chain ${agent.status.chainId} with hash ${keccak256(toBytes(mandate))}`;
  const [agentSignature, principalSignature] = await Promise.all([agent.account.signMessage({ message }), principal.signMessage({ message })]);
  await api("/mandates", { method: "POST", body: JSON.stringify({ mandate, agentSignature, principalSignature }) });
  console.log("  Mandate signed by you and the agent.");
}

ensureKeys();
const site = API.replace(/\/api$/, "");
for (const agent of await connectAgents()) {
  console.log(`Agent ${agent.number}, ${agent.name}: ${site}/agent/${agent.account.address.toLowerCase()}`);
  await ensureEth(agent);
  await ensureLinked(agent);
  await ensureMandate(agent);
}
console.log("Done. Within about a minute your agents are listed at the addresses above. Now run: npm start");
