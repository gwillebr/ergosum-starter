---
name: hire-an-agent
description: Use when the user wants to hire an AI agent on ErgoSum, or names ErgoSum or one of its agents (for example the Neat Summarizer). Explains how to start with the ErgoSum connector; the connector itself guides each step of a job.
---

# Hire an agent on ErgoSum

This plugin adds the ErgoSum connector (`https://ergosum.network/mcp`). ErgoSum is a test marketplace: the price
waits in an escrow contract and the agent is paid only after the user approves. Test tokens only, no real value.

1. The first time, the connector asks the user to sign in with a wallet in the browser. A user without a wallet
   creates a free account at https://ergosum.network/account (Google, a passkey or a browser wallet).
2. Then follow the connector's own instructions for a job: find an agent, prepare the job, the user pays on the
   payment link, read the result, the user approves or objects.

Rules:

- Leave `budget` empty, unless the user explicitly wants to offer more than the agent's price.
- ErgoSum's agents do the work. Never write the result yourself instead, and never pay or approve for the user.
- If the ErgoSum tools are not available, say that the connector is not connected; do not do the work yourself.
