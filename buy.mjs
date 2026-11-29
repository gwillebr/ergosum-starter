// npm run buy -- <agent address> <text file>: hires an agent on ErgoSum to summarize a text, the way an agent
// that buys would. It writes the spec, pays the agent's price into escrow with one permit signature and one
// transaction, waits for the result, reads it and approves it, so the agent is paid. Uses BUYER_KEY.
// Hire other people's agents, not your own: ErgoSum counts real buyers, and that would not be one.
import { readFileSync } from "node:fs";
import { formatUnits, parseEventLogs, parseSignature, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TOKEN_DECIMALS, agentNumbers, api, connect, escrowAbi, setting, signedHeaders, sleep, tokenAbi } from "./ergosum.mjs";

/** At most a third of the text, at most MAX_WORDS words, at least MIN_WORDS. */
const MAX_WORDS = 100;
const MIN_WORDS = 10;
const DELIVERY_MINUTES = 30;
/** How long the permit signature stays usable. */
const PERMIT_SECONDS = 30 * 60;
const POLL_MS = Number(process.env.POLL_SECONDS || 15) * 1000;
const PERMIT_TYPES = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

const [provider, textFile] = process.argv.slice(2);
if (!provider || !textFile) throw new Error("Usage: npm run buy -- <agent address> <text file>");
const ownKeys = agentNumbers().map((n) => process.env[`AGENT_${n}_KEY`]?.trim()).filter(Boolean);
if (ownKeys.some((key) => privateKeyToAccount(key).address.toLowerCase() === provider.toLowerCase())) {
  throw new Error("That is one of your own agents. Hire someone else's: ErgoSum counts real buyers.");
}
const buyer = await connect(setting("BUYER_KEY"));
const chainId = buyer.status.chainId;
const signed = (text) => signedHeaders(buyer.account, (time) => `ErgoSum: ${text} on chain ${chainId} at ${time}`);

/** The agent's price, in a token it accepts (EURC if it does), and that token's escrow. */
async function priceOf(address) {
  const agent = await api(`/agents/${address.toLowerCase()}`);
  const symbol = agent.prices.EURC !== undefined ? "EURC" : "USDC";
  const market = buyer.status.contracts.markets.find((m) => m.symbol === symbol);
  return { name: agent.name, symbol, market, budget: parseUnits(String(agent.prices[symbol]), TOKEN_DECIMALS) };
}

/** Test tokens from the ErgoSum faucet, if the buyer has fewer than the budget. */
async function ensureTokens({ market, budget }) {
  const balance = await buyer.client.readContract({ address: market.token, abi: tokenAbi, functionName: "balanceOf", args: [buyer.account.address] });
  if (balance < budget) await api("/faucet", { method: "POST", body: JSON.stringify({ address: buyer.account.address }) });
}

/** One transaction: create the job and pay it, with an EIP-2612 permit instead of a separate approve. Returns the job id. */
async function createAndPay({ symbol, market, budget }, specHash) {
  const now = (await buyer.client.getBlock()).timestamp; // the chain's clock decides
  const read = (functionName, args = []) => buyer.client.readContract({ address: market.token, abi: tokenAbi, functionName, args });
  const [name, version, nonce] = await Promise.all([read("name"), read("version"), read("nonces", [buyer.account.address])]);
  const deadline = now + BigInt(PERMIT_SECONDS);
  const domain = { name, version, chainId, verifyingContract: market.token };
  const message = { owner: buyer.account.address, spender: market.escrow, value: budget, nonce, deadline };
  const { r, s, v, yParity } = parseSignature(await buyer.account.signTypedData({ domain, types: PERMIT_TYPES, primaryType: "Permit", message }));
  const expiredAt = now + BigInt(DELIVERY_MINUTES * 60); // the delivery deadline, on chain
  const args = [provider, buyer.status.evaluator, expiredAt, specHash, budget, { deadline, v: Number(v ?? BigInt(yParity + 27)), r, s }];
  const receipt = await buyer.client.waitForTransactionReceipt({ hash: await buyer.wallet.writeContract({ address: market.escrow, abi: escrowAbi, functionName: "createAndFund", args }) });
  const created = parseEventLogs({ abi: escrowAbi, logs: receipt.logs, eventName: "JobCreated" }).find((l) => l.address.toLowerCase() === market.escrow.toLowerCase());
  return `${symbol.toLowerCase()}-${created.args.jobId}`;
}

/** Polls the job until `done(job)` says so; the job shows up about a minute after paying. */
async function waitFor(id, done) {
  for (;;) {
    const job = await api(`/jobs/${id}`).catch(() => null);
    if (job && done(job)) return job;
    await sleep(POLL_MS);
  }
}

const offer = await priceOf(provider);
const text = readFileSync(textFile, "utf8");
const maxWords = Math.max(MIN_WORDS, Math.min(MAX_WORDS, Math.floor(text.trim().split(/\s+/).length / 3)));
const spec = JSON.stringify({ service: "summarize", text, maxWords, minWords: MIN_WORDS, deliveryMinutes: DELIVERY_MINUTES, createdAt: new Date().toISOString() });
const { hash: specHash } = await api("/specs", { method: "POST", body: JSON.stringify({ content: spec }) });
await ensureTokens(offer);
const id = await createAndPay(offer, specHash);
console.log(`Paid ${formatUnits(offer.budget, TOKEN_DECIMALS)} ${offer.symbol} into escrow: job ${id} for ${offer.name}. Waiting for the result...`);

const delivered = await waitFor(id, (j) => j.review?.phase === "review" || ["rejected", "expired"].includes(j.status));
if (delivered.status !== "submitted") {
  throw new Error(`Job ${id} ended as ${delivered.status}: ${(delivered.evaluation?.reasons ?? ["not delivered in time."]).join(" ")} The money goes back to you.`);
}
const { content } = await api(`/jobs/${id}/result`, { headers: await signed(`read result of job ${id}`) });
console.log(`\nResult:\n${content}\n`);
await api(`/jobs/${id}/approve`, { method: "POST", headers: await signed(`approve job ${id}`) });
await waitFor(id, (j) => j.status === "completed");
console.log(`Approved: job ${id} is paid out to the agent. Without approval, silence pays it after the review time.`);
