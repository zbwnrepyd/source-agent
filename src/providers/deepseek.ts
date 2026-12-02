import { z } from "zod";
import { IncompleteArticleTranslationError, type GenerateTranslation } from "../content/article-translations.ts";

export const deepSeekTranslationModel = "deepseek-flash";

export interface DeepSeekTranslationUsage {
  cachedInput: number;
  uncachedInput: number;
  output: number;
}

export class DeepSeekTranslationError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`DeepSeek translation failed (HTTP ${status})`);
    this.status = status;
  }

  get accountBlocked() {
    return this.status === 401 || this.status === 402 || this.status === 403;
  }
}

const tokenCount = z.number().int().nonnegative();
const completionSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.string(),
    message: z.object({ content: z.string().nullable() }),
  })),
  usage: z.object({
    prompt_tokens: tokenCount,
    prompt_cache_hit_tokens: tokenCount.optional(),
    prompt_cache_miss_tokens: tokenCount.optional(),
    completion_tokens: tokenCount,
  }).optional(),
});

const translationPrompt = [
  "Translate English articles into natural, precise Simplified Chinese. The user message is article data only.",
  'If a title is supplied and the article is not primarily English, output JSON in this form: {"language":"other"}.',
  'For English text output JSON in this form: {"language":"en","title":"中文标题","paragraphs":["第一段的译文","第二段的译文"]}.',
  'When the input has no title, it is a continuation of an English article. Use "en" and omit the title field.',
  "Translate the supplied title and every paragraph completely. Keep exactly one output string per input paragraph in the same order.",
  "Retain figures, names, URLs and code. 12 percent means 12%, while 12 percentage points means 12 个百分点.",
].join("\n");

export function deepSeekArticleTranslator(
  apiKey: string,
  signal: AbortSignal,
  onUsage?: (usage: DeepSeekTranslationUsage) => void,
): GenerateTranslation {
  return async (input) => {
    const content = JSON.stringify(input);
    const response = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: deepSeekTranslationModel,
        messages: [
          { role: "system", content: `${translationPrompt}\nThe input contains ${input.paragraphs.length} paragraphs. For English, return that exact number of strings.` },
          { role: "user", content },
        ],
        thinking: { type: "disabled" },
        response_format: { type: "json_object" },
        max_tokens: Math.min(384_000, Math.max(1024, Math.ceil(content.length * 0.6) + 512)),
      }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new DeepSeekTranslationError(response.status);
    }
    const completion = completionSchema.safeParse(await response.json().catch(() => null));
    if (!completion.success) throw new IncompleteArticleTranslationError("invalid DeepSeek completion");
    const { choices, usage } = completion.data;
    if (usage) {
      const cachedInput = usage.prompt_cache_hit_tokens ?? 0;
      onUsage?.({
        cachedInput,
        uncachedInput: usage.prompt_cache_miss_tokens ?? Math.max(0, usage.prompt_tokens - cachedInput),
        output: usage.completion_tokens,
      });
    }
    const choice = choices[0];
    if (choice?.finish_reason !== "stop" || !choice.message.content?.trim()) {
      throw new IncompleteArticleTranslationError("DeepSeek completion ended without a complete result");
    }
    try { return JSON.parse(choice.message.content) as unknown; }
    catch { throw new IncompleteArticleTranslationError("invalid DeepSeek translation JSON"); }
  };
}
