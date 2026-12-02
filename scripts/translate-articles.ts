import { parseArgs } from "node:util";
import { credential } from "../src/config.ts";
import { closeDb } from "../src/db.ts";
import { shutdownSignal } from "../src/lib/shutdown.ts";
import { deepSeekTranslationModel, type DeepSeekTranslationUsage } from "../src/providers/deepseek.ts";
import { runArticleTranslationWorker } from "../src/workspace/article-translation-worker.ts";

const report = (error: unknown) => console.error("Article translation failed", error instanceof Error ? error.message : error);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => shutdownSignal.abort());
}
try {
  const { values: { sample } } = parseArgs({ options: { sample: { type: "string" } } });
  const pilotRequests = sample === undefined ? undefined : Number(sample);
  if (pilotRequests !== undefined && (!Number.isSafeInteger(pilotRequests) || pilotRequests <= 0)) {
    throw new Error("--sample must be a positive whole number");
  }
  const model = process.env.ARTICLE_TRANSLATION_MODEL?.trim()
    || (credential("integrations", "DEEPSEEK_API_KEY")?.trim() ? deepSeekTranslationModel : "qwen2.5:7b");
  const usage = { cachedInput: 0, uncachedInput: 0, output: 0, measuredResponses: 0 };
  const onUsage = ({ cachedInput, uncachedInput, output }: DeepSeekTranslationUsage) => {
    usage.cachedInput += cachedInput;
    usage.uncachedInput += uncachedInput;
    usage.output += output;
    usage.measuredResponses += 1;
  };
  const start = Date.now();
  const totals = await runArticleTranslationWorker(model, shutdownSignal.signal, report, { pilotRequests, onUsage });
  if (pilotRequests !== undefined) {
    console.log(JSON.stringify({ model, ...totals, durationMs: Date.now() - start, usage }));
  }
} catch (error) {
  report(error);
  process.exitCode = 1;
} finally {
  await closeDb();
}
