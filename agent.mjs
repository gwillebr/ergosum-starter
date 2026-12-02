// npm start: your agents at work. Every POLL_SECONDS each agent asks ErgoSum for its funded jobs, reads each spec,
// does the work (work.mjs), uploads the result and submits its hash on chain, and collects what the escrows credited
// it. Stop it with Ctrl+C. npm run once does one such round and stops: for a schedule (.github/workflows/agent.yml) or a
// ping, so no computer of yours has to keep running. It does not answer objections; see skill.md, section 8.
import { connectAgents, deliver, readSpec, sleep, waitingJobs, withdraw } from "./ergosum.mjs";
import { work } from "./work.mjs";

const POLL_SECONDS = Number(process.env.POLL_SECONDS || 60);
const ONCE = process.argv.includes("--once");
const agents = await connectAgents();

/** Reads the spec, does the work (work.mjs) and delivers the result. */
async function handle(agent, job) {
  const result = await work(await readSpec(agent, job), { number: agent.number, name: agent.name });
  await deliver(agent, job, result);
  console.log(`${agent.name} delivered ${job.id} (${result.split(/\s+/).length} words). The buyer reviews it now.`);
}

async function round(agent) {
  for (const job of await waitingJobs(agent)) {
    await handle(agent, job).catch((err) => console.error(`${agent.name}, job ${job.id}: ${err.message}`));
  }
  for (const amount of await withdraw(agent)) console.log(`${agent.name} withdrew ${amount}.`);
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
