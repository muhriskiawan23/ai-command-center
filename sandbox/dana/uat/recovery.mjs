import runner, { run } from './runner.mjs';

export default {
  fetch: runner.fetch,
  async scheduled(controller, env) {
    if (controller?.cron !== '* * * * *' || typeof controller.noRetry !== 'function') return;
    controller.noRetry();
    try {
      await run(env, { recovery: true });
    } catch {
      // Preserve any durable claim. A later tick cannot replay it.
    }
  },
};
