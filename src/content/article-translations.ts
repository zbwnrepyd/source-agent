import { z } from "zod";
import type { ArticleTranslation } from "../contracts/item.ts";
import { cjkRatio } from "../lib/text.ts";

const batchSize = 2400;

export interface TranslationRequest {
  title?: string;
  paragraphs: string[];
}

export type GenerateTranslation = (request: TranslationRequest) => Promise<unknown>;
export type ArticleTranslationMode = "chunks" | "whole" | "whole-with-chunk-retry";

export class IncompleteArticleTranslationError extends Error {
  constructor(detail: string) {
    super(`Incomplete article translation: ${detail}`);
  }
}

const responseSchema = z.discriminatedUnion("language", [
  z.object({ language: z.literal("other") }),
  z.object({
    language: z.literal("en"),
    title: z.string().trim().min(1).optional(),
    paragraphs: z.array(z.string().trim().min(1)),
  }),
]);

export async function translateArticle(
  article: { title: string; body: string },
  generate: GenerateTranslation,
  mode: ArticleTranslationMode = "chunks",
): Promise<ArticleTranslation | null> {
  if (mode === "whole-with-chunk-retry") {
    try { return await translateArticle(article, generate, "whole"); }
    catch (error) {
      if (!(error instanceof IncompleteArticleTranslationError)) throw error;
      return translateArticle(article, generate, "chunks");
    }
  }
  const { title, body } = article;
  const wholeArticle = mode === "whole";
  const sample = body.slice(0, batchSize);
  if (!/[a-z]{2}/i.test(sample) || cjkRatio(sample) > 0.5) return null;

  const lines = body.trim().split(/\r?\n/);
  const segments = lines.flatMap((line, index) => {
    const text = line.trim();
    if (!text) return [];
    const parts = wholeArticle ? [text] : text.match(/.{1,2400}(?:\s+|$)|.{1,2400}/gu) ?? [];
    return parts.map((part) => ({ text: part, index }));
  });
  const translatedLines = lines.map(() => "");
  let translatedTitle: string | undefined;
  for (let start = 0; start < segments.length;) {
    let end = start + 1;
    let size = segments[start]!.text.length;
    while (end < segments.length && (wholeArticle || size + segments[end]!.text.length <= batchSize)) {
      size += segments[end]!.text.length;
      end += 1;
    }
    const batch = segments.slice(start, end);
    const response = responseSchema.safeParse(await generate({
      ...(start === 0 ? { title } : {}),
      paragraphs: batch.map(({ text }) => text),
    }));
    if (start === 0 && response.success && response.data.language === "other") return null;
    if (!response.success || response.data.language !== "en") {
      throw new IncompleteArticleTranslationError("missing or invalid response fields");
    }
    if (response.data.paragraphs.length !== batch.length) {
      throw new IncompleteArticleTranslationError(`expected ${batch.length} paragraphs, got ${response.data.paragraphs.length}`);
    }
    if (start === 0 && !response.data.title) {
      throw new IncompleteArticleTranslationError("missing title");
    }
    if (start === 0) translatedTitle = response.data.title;
    for (const [index, segment] of batch.entries()) {
      translatedLines[segment.index] += response.data.paragraphs[index]!;
    }
    start = end;
  }
  return translatedTitle ? { title: translatedTitle, body: translatedLines.join("\n") } : null;
}
