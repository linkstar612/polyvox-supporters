// What wrangler deploys: the doorman, and a bell for our own payment server
// (polyvox-vrc worker/usage-gateway), which reaches it through a service binding.
// A named entrypoint has no address on the internet, so the bell needs no secret.
//
// A file of its own because the tests load kofi-doorman.js outside Cloudflare,
// where "cloudflare:workers" does not exist.

import { WorkerEntrypoint } from "cloudflare:workers";

import doorman, { ringAggregator } from "./kofi-doorman.js";
import { rebuildSoon } from "./rebuild-now.js";

export default doorman;

/** `ring()`: somebody paid for a Founder pack or left a tip on HGM LLC's
 *  Stripe account, so the wall is rebuilt here in a few seconds and by the
 *  Action after that, instead of at the next cron run. Answers whether GitHub
 *  took the second one. */
export class SupportersBell extends WorkerEntrypoint {
  async ring() {
    rebuildSoon(this.ctx, this.env);
    return (await ringAggregator(this.env)).ok;
  }
}
