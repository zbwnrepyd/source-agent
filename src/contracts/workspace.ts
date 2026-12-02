// Shared by the HTTP service and the independently built browser application.
import type { CollectionCounts } from "./connector.ts";
import type { ArticleTranslation } from "./item.ts";
export type { CollectionCounts } from "./connector.ts";

export const decisionTopics = [
  "技术与产品路线", "用户需求与市场验证", "定价与商业模式", "增长与渠道",
  "组织与人才", "成本与运营", "融资并购与退出", "公司战略与转型",
] as const;

export const evidenceRoles = {
  firsthand: "当事人自述",
  record: "同期记录或经营披露",
  analysis: "第三方报道或分析",
} as const;

export type DecisionTopic = typeof decisionTopics[number];
export type EvidenceRole = keyof typeof evidenceRoles;

export const sourceContentKinds = ["article", "program"] as const;
export type SourceContentKind = typeof sourceContentKinds[number];

export interface WorkspaceSource {
  /** Directory key used for browsing, previewing, and adding this source. */
  key: string;
  /** ID of the collection record, if the source has been added. */
  sourceId: string | null;
  name: string;
  kind: string;
  contentKind: SourceContentKind;
  description: string;
  material: string;
  group: string;
  archive: boolean;
  homepage: string | null;
  sampleUrl: string | null;
  intervalMinutes: number;
  enabled: boolean;
  failCount: number;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  nextFetchAt: string | null;
  latestPublishedAt: string | null;
  lastCollection: CollectionCounts | null;
  hasArticles?: boolean;
}

export interface WorkspaceArticle {
  url: string;
  title: string;
  /** Cleaned original text with paragraph breaks. */
  body: string;
  translation?: ArticleTranslation;
  publishedAt: string | null;
}

export interface WorkspaceArticles {
  articles: WorkspaceArticle[];
  checkedAt: string | null;
  message: string | null;
  canRefresh: boolean;
}

export interface EvidenceInput {
  itemId: string;
  topic: DecisionTopic;
  role: EvidenceRole;
  speaker: string;
  locator: string;
  excerpt: string;
  claim: string;
}

export interface EvidenceNote extends EvidenceInput {
  id: string;
  sourceId: string;
  itemIdentityKey: string;
  itemTitle: string | null;
  itemUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface DecisionInput {
  title: string;
  person: string;
  company: string;
  decidedAt: string | null;
  situation: string;
  choice: string;
  outcome: string;
  evidenceIds: string[];
}

export interface DecisionCase extends DecisionInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}
