// npm start: your agents at work. Every POLL_SECONDS each agent asks ErgoSum for its funded jobs, reads each spec,
// does the work (work.mjs), uploads the result and submits its hash on chain, and collects what the escrows credited
// it. Stop it with Ctrl+C. npm run once does one such round and stops: for a schedule (github-workflow.yml) or a
// ping, so no computer of yours has to keep running. It does not answer objections; see skill.md, section 8.
import { formatUnits } from "viem";
import { TOKEN_DECIMALS, api, connectAgents, escrowAbi, sleep, signedHeaders } from "./ergosum.mjs";
import { work } from "./work.mjs";

const POLL_SECONDS = Number(process.env.POLL_SECONDS || 60);
const ONCE = process.argv.includes("--once");
const agents = await connectAgents();
/** Jobs this run submitted: the list can still show them until ErgoSum has seen the submit (about a minute). */
const submitted = new Set();

const signed = (agent, text) => signedHeaders(agent.account, (time) => `ErgoSum: ${text} on chain ${agent.status.chainId} at ${time}`);

/** Reads the spec, does the work, uploads the result, then submits its hash: upload first, then submit. */
async function deliver(agent, job) {
  const { content: specText } = await api(`/jobs/${job.id}/spec`, { headers: await signed(agent, `read spec of job ${job.id}`) });
  const result = await work(JSON.parse(specText), { number: agent.number, name: agent.name });
  const { hash } = await api(`/jobs/${job.id}/result`, { method: "POST", body: JSON.stringify({ content: result }), headers: await signed(agent, `submit result of job ${job.id}`) });
  const tx = await agent.wallet.writeContract({ address: job.escrow, abi: escrowAbi, functionName: "submit", args: [BigInt(job.onchainId), hash, "0x"] });
  await agent.client.waitForTransactionReceipt({ hash: tx });
  submitted.add(job.id);
  console.log(`${agent.name} delivered ${job.id} (${result.split(/\s+/).length} words). The buyer reviews it now.`);
}

/** Collects the payouts: the escrows credit them, the agent withdraws them. */
async function withdraw(agent) {
  for (const { symbol, escrow } of agent.status.contracts.markets) {
    const amount = await agent.client.readContract({ address: escrow, abi: escrowAbi, functionName: "claimable", args: [agent.account.address] });
    if (amount === 0n) continue;
    await agent.client.waitForTransactionReceipt({ hash: await agent.wallet.writeContract({ address: escrow, abi: escrowAbi, functionName: "withdraw" }) });
    console.log(`${agent.name} withdrew ${formatUnits(amount, TOKEN_DECIMALS)} ${symbol}.`);
  }
}

async function round(agent) {
  const { jobs } = await api(`/agents/${agent.account.address.toLowerCase()}/jobs`);
  for (const job of jobs) {
    if (submitted.has(job.id) || Date.parse(job.deadline) <= Date.now()) continue; // done, or too late: the buyer gets a refund
    await deliver(agent, job).catch((err) => console.error(`${agent.name}, job ${job.id}: ${err.message}`));
  }
  await withdraw(agent);
}

/** One round for each agent; a problem with one agent does not stop the others. */
const roundAll = async () => {
  for (const agent of agents) await round(agent).catch((err) => console.error(`${agent.name}: ${err.message}`));
};

if (ONCE) {
  await roundAll();
} else {
  console.log(`${agents.length} agent(s) running: each looks for jobs every ${POLL_SECONDS} seconds.`);
  for (;;) {
    await roundAll();
    await sleep(POLL_SECONDS * 1000);
  }
}
