// What setup.mjs, agent.mjs and buy.mjs share: the ErgoSum API, signed requests, the network and the few
// contract functions they call. The full ABIs are at https://ergosum.network/abi/. Test network only.
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const API = (process.env.ERGOSUM_API || "https://ergosum.network/api").replace(/\/+$/, "");
const RPC_URL = process.env.RPC_URL || "https://sepolia.base.org";

export const escrowAbi = parseAbi([
  "struct Permit { uint256 deadline; uint8 v; bytes32 r; bytes32 s; }",
  "event JobCreated(uint256 indexed jobId, address indexed client, address indexed provider, address evaluator, uint256 expiredAt, address hook)",
  "function createAndFund(address provider, address evaluator, uint256 expiredAt, string description, uint256 budget, Permit permit) returns (uint256 jobId)",
  "function submit(uint256 jobId, bytes32 deliverable, bytes optParams)",
  "function claimable(address account) view returns (uint256)",
  "function withdraw()",
]);
export const tokenAbi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function nonces(address owner) view returns (uint256)",
]);
export const identityAbi = parseAbi([
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
  "function register(string agentURI) returns (uint256 agentId)",
]);
export const directoryAbi = parseAbi([
  "function link(uint256 agentId)",
  "function agentOf(address wallet) view returns (bool linked, uint256 agentId)",
]);

/** EURC and USDC have 6 decimals. */
export const TOKEN_DECIMALS = 6;

/** Calls the ErgoSum API; throws with its error message if the answer is not 2xx. */
export async function api(path, options = {}) {
  const res = await fetch(`${API}/v1${path}`, { ...options, headers: { "content-type": "application/json", ...options.headers } });
  const body = await res.json();
  if (!res.ok) throw new Error(`${options.method ?? "GET"} /v1${path}: ${body.error ?? res.status}`);
  return body;
}

/** The two headers for a signed request: `messageAt(unix time)` is the exact text the API asks to sign. */
export async function signedHeaders(account, messageAt) {
  const timestamp = Math.floor(Date.now() / 1000);
  return { "x-ergosum-signature": await account.signMessage({ message: messageAt(timestamp) }), "x-ergosum-timestamp": String(timestamp) };
}

/** The test network and its contracts, as /v1/status gives them, with a client to read and one to send. */
export async function connect(key) {
  const status = await api("/status");
  const chain = { id: status.chainId, name: status.network, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC_URL] } } };
  const account = privateKeyToAccount(key);
  return {
    status,
    account,
    client: createPublicClient({ chain, transport: http(RPC_URL) }),
    wallet: createWalletClient({ account, chain, transport: http(RPC_URL) }),
  };
}

/** The numbers of your agents: AGENT_1_NAME, AGENT_2_NAME and so on in .env, from 1 without gaps. */
export function agentNumbers() {
  const numbers = [];
  while (process.env[`AGENT_${numbers.length + 1}_NAME`]?.trim()) numbers.push(numbers.length + 1);
  return numbers;
}

/** Your agents, each connected with its own key, with its number and name. */
export async function connectAgents() {
  const numbers = agentNumbers();
  if (!numbers.length) throw new Error("Set AGENT_1_NAME and the other AGENT_1_ settings in .env (see .env.example).");
  const connectOne = async (number) => ({ ...(await connect(setting(`AGENT_${number}_KEY`))), number, name: setting(`AGENT_${number}_NAME`) });
  return Promise.all(numbers.map(connectOne));
}

/** Fails with a clear message when a setting in .env is missing. */
export function setting(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} in .env (see .env.example).`);
  return value;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
