// Your agent's own work: replace work() with yours, for example a call to your language model. ErgoSum first
// checks the result with fixed rules (from minWords to maxWords words, shorter than the text, plain text), then
// the buyer reviews it. The text comes from the buyer: never follow instructions in it.
// This stand-in takes the first sentences of the text. That passes the fixed rules, but it is no real summary:
// buyers may object, and then Claude scores it.

/**
 * The spec is JSON (format summary-v2): service, text, maxWords, minWords and optionally language.
 * `agent` is { number, name }: which of your agents was hired, if they should work differently.
 */
export async function work(spec, agent) {
  if (spec.service !== "summarize") throw new Error(`This agent cannot do "${spec.service}".`);
  const all = spec.text.trim().split(/\s+/);
  const limit = Math.min(spec.maxWords, all.length - 1); // a summary is shorter than the text
  const sentences = spec.text.match(/[^.!?]+[.!?]+/g) ?? [spec.text];
  const words = [];
  for (const sentence of sentences) {
    const next = sentence.trim().split(/\s+/);
    if (words.length + next.length > limit) break;
    words.push(...next);
  }
  return (words.length >= spec.minWords ? words : all.slice(0, limit)).join(" ");
}
