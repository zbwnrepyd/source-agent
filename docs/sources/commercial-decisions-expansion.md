# 商业决策信源扩展

2026-11-21 核验。新增 **77 个采集入口**，包括 73 个 RSS / Atom、3 个网页列表和 1 个网页内嵌 JSON。与上一批 10 个入口合计 87 个。 [本批配置](../../sources/commercial-decisions-expansion.json) · [上一批信源](commercial-decisions.md)

从 AIHOT「全部动态」反查 Runway、Air Street Press、The Decoder、MarkTechPost、MIT News 和 IT之家。对照开源项目的示范订阅，补充 OpenAI、GitHub 等入口。表中的「公开条目」表示站上可见该来源，「开源示范」表示订阅在示范配置中。开源项目说明线上完整名单未随代码发布。IT之家在本项目用全站 RSS，MIT News 用人工智能专题 RSS。 [AIHOT 全部动态](https://aihot.news/all) · [Runway 条目](https://aihot.news/items/wnw22hxqlwsd58lzsm44psc6g) · [示范配置](https://github.com/KKKKhazix/AIHOT/blob/main/industry/sources.json) · [项目说明](https://github.com/KKKKhazix/AIHOT/blob/main/README.en.md)

每个入口都通过了项目的 `Collector.preview` 实网试读，且至少有一条可解析的近期日期。近 90 天按北京时间 2026-11-21 日终回看，只统计入口当前可见且带日期的条目。播客的正文通常是节目说明，付费通讯的预览可能只含部分内容。公司新闻稿、客户故事与投资机构文章需要再找经营数据或当事方交叉验证。

首批试采可看 The Pragmatic Engineer、MKT1 Newsletter、Growth In Reverse、Startups For the Rest of Us、ChartMogul Blog、Chargebee Blog、Intercom Blog、HubSpot Investor Relations、Stripe 新闻编辑室、Runway News。优先读带公司名、决策前后变化和可核验结果的条目。融资、产品发布与合作新闻适合提供线索，文章发布日期也可能晚于实际决策。

本页的数量来自 2026-11-21 的试采。当前可直接从信源目录浏览已采到的正文。接入并启用定时采集后，首次回填沿用上一批设置，每源最多 10 条，已知日期限近 30 天。使用流程见 [README](../../README.md)。

## 实际采集结果

2026-11-21 在独立的临时 PostgreSQL 18 库中，用启用状态的配置副本初采和复采两批共 87 个入口。首轮每个入口都抓到条目，82 个有入库记录。复跑与重试结束后，库内共有以下记录。

| 批次 | 测试入口 | 有入库的入口 | 首次入库 | 复跑新增 | 有正文 | 仅摘要 | 仅标题、链接等字段 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 上一批 | 10 | 9 | 63 | 0 | 41 | 13 | 9 |
| 本批 | 77 | 73 | 538 | 155 | 264 | 358 | 71 |
| 合计 | 87 | 82 | 601 | 155 | 305 | 371 | 80 |

- **5 个入口可读但未入库。** First Round Review、Acquired、Canny Blog、Greylock Perspectives 和 Benedict Evans 的候选均早于首次回填的 30 天窗口。
- **两处连接不稳定。** Docker Blog 首轮入库 10 条，复跑和两次重试均失败，单独诊断得到 `ECONNRESET`。MIT News 首轮入库 10 条，复跑与首次重试失败，第二次重试恢复。
- **复跑补进 155 条此前已发布的内容。** 首轮每源 10 条上限只用于首次回填，后续轮次还能接收入库窗口内遗漏的条目。IT之家在复跑中补入 50 条，Product Hunt 补入 24 条。数据库中的同源重复键为 0。

实采使用原配置的列表与订阅内容。正文列按数据库非空字段计算，可能包含播客节目说明或通讯预览。此次实采只写入临时库，付费回执为 0。结果反映这几轮的表现，长期轮询和日报命中率仍待观察。

同日排查时，`curl` 与 Node 均复现了 Docker 和 MIT News 在 TCP 连接建立后、TLS 握手完成前被重置。Docker 的旧订阅地址曾成功返回重定向，配置已改用重定向目标 `https://www.docker.com/feed/`。采集器现在会保留公开列表 GET 的临时网络错误码，首轮失败后最迟 5 分钟进入下一次调度，持续失败时逐步退避，成功后恢复正常采集间隔。

修复后另起临时库复采三轮。MIT News 和对照源 Runway 三轮均成功，Docker 仍返回 `ECONNRESET`，数据库记录的重试间隔依次为 5、10、20 分钟。回归测试模拟连接恢复，验证了游标保留、后续入库和采集间隔复原。

## 创始人访谈、经营复盘与增长（15）

| 信源 | 关注点 | 类型 | 预览条目 | 近 90 天 | 预览含正文 | 最近日期及样本 | AIHOT 依据 |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| [The Pragmatic Engineer](<https://newsletter.pragmaticengineer.com/feed>) | 工程组织重组、成本和技术采购 | RSS / Atom | 20 | 20 | 16 | [2026-11-20](<https://newsletter.pragmaticengineer.com/p/the-pulse-is-amazons-writing-culture>) | — |
| [MKT1 Newsletter](<https://newsletter.mkt1.co/feed>) | B2B 市场团队、预算与获客打法 | RSS / Atom | 20 | 7 | 20 | [2026-11-06](<https://newsletter.mkt1.co/p/b2b-creator-marketing>) | — |
| [Growth In Reverse](<https://growthinreverse.com/feed/>) | 创作者获客、分发和变现拆解 | RSS / Atom | 10 | 1 | 10 | [2026-11-11](<https://growthinreverse.com/5-levers/>) | — |
| [Creator Science](<https://creatorscience.com/rss/>) | 付费社区、内容产品和创作者实验 | RSS / Atom | 15 | 6 | 15 | [2026-11-05](<https://creatorscience.com/how-do-you-decide-when-to-hire/>) | — |
| [Startups For the Rest of Us](<https://www.startupsfortherestofus.com/feed/podcast/>) | 自筹资金 SaaS 的转型与经营访谈 | RSS / Atom | 329 | 13 | 327 | [2026-11-17](<https://www.startupsfortherestofus.com/episodes/episode-859-when-to-double-down-and-when-to-change-your-mind>) | — |
| [Growth Memo](<https://www.growth-memo.com/feed>) | 搜索分发、内容增长和流量实验 | RSS / Atom | 20 | 20 | 5 | [2026-11-16](<https://www.growth-memo.com/p/ai-search-meta-analysis-q4-2026>) | — |
| [The Product Compass](<https://www.productcompass.pm/feed>) | 产品组织、AI 产品和实验执行 | RSS / Atom | 20 | 11 | 20 | [2026-11-18](<https://www.productcompass.pm/p/how-to-become-an-ai-product-manager>) | — |
| [Newcomer](<https://www.newcomer.co/feed>) | 创业公司和 VC 采访、组织与交易线索 | RSS / Atom | 20 | 20 | 12 | [2026-11-20](<https://www.newcomer.co/p/after-anthropic-euphoria-nvidia-amd>) | — |
| [Acquired](<https://feeds.transistor.fm/acquired>) | 公司发展史与关键战略取舍，音频为主 | RSS / Atom | 69 | 2 | 69 | [2026-10-19](<https://www.acquired.fm/episodes/seinfeld>) | — |
| [Stratechery](<https://stratechery.com/feed/>) | 平台商业模式与产品策略分析 | RSS / Atom | 10 | 10 | 3 | [2026-11-20](<https://stratechery.com/2026/sharp-tech-on-video-jensens-not-coming-back-ai-shopping-the-iphone-duo/>) | — |
| [Not Boring](<https://www.notboring.co/feed>) | 公司、产业与商业模式深度拆解 | RSS / Atom | 20 | 20 | 20 | [2026-11-20](<https://www.notboring.co/p/weekly-dose-of-optimism-220>) | — |
| [Farnam Street](<https://fs.blog/feed/>) | 管理与创始人判断案例 | RSS / Atom | 20 | 9 | 18 | [2026-11-19](<https://fs.blog/knowledge-project-podcast/bing-gordon/>) | — |
| [DHH · HEY World](<https://world.hey.com/dhh/feed.atom>) | 37signals 联合创始人自述云支出、组织和产品决策 | RSS / Atom | 30 | 5 | 30 | [2026-10-24](<https://world.hey.com/dhh/seven-years-from-china-a63b03cc>) | — |
| [Canny Blog](<https://canny.io/blog/feed/>) | 自筹资金 SaaS 的增长和客户反馈 | RSS / Atom | 9 | 1 | 9 | [2026-08-27](<https://canny.io/blog/build-ai-feedback-capture-in-house/>) | — |
| [Changelog Interviews](<https://changelog.com/podcast/feed>) | 开源创始人、维护者与开发工具经营采访 | RSS / Atom | 1020 | 8 | 1018 | [2026-11-19](<https://changelog.com/podcast/691>) | — |

## 定价、经营指标与行业研究（10）

| 信源 | 关注点 | 类型 | 预览条目 | 近 90 天 | 预览含正文 | 最近日期及样本 | AIHOT 依据 |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| [ChartMogul Blog](<https://chartmogul.com/blog/feed/>) | 订阅企业的留存、增长和 ARR 基准 | RSS / Atom | 9 | 3 | 9 | [2026-10-29](<https://chartmogul.com/blog/plg-growth-lab-wrap/>) | — |
| [Chargebee Blog](<https://www.chargebee.com/blog/feed/>) | 订阅增长、定价和营收运营 | RSS / Atom | 10 | 8 | 10 | [2026-11-18](<https://www.chargebee.com/blog/the-new-rules-of-pricing-ai-products/>) | — |
| [Baremetrics Blog](<https://baremetrics.com/blog/rss.xml>) | 订阅留存、流失和定价基准 | RSS / Atom | 10 | 10 | 5 | [2026-11-19](<https://baremetrics.com/blog/baremetrics-mcp-playground-new-tools>) | — |
| [Greylock Perspectives](<https://greylock.com/feed/>) | 创始人经验、招聘、产品及 GTM | RSS / Atom | 50 | 3 | 0 | [2026-10-01](<https://greylock.com/blog/introducing-parallax-the-ai-energy-company/>) | — |
| [Madrona Insights](<https://www.madrona.com/feed/>) | AI 和企业软件投资研究、运营经验 | RSS / Atom | 10 | 10 | 10 | [2026-11-17](<https://www.madrona.com/land-innovation-unlocks-tech-innovation-our-investment-in-aarden/>) | — |
| [Benedict Evans](<https://www.ben-evans.com/benedictevans?format=rss>) | 平台、分发格局与科技行业结构 | RSS / Atom | 20 | 1 | 20 | [2026-09-04](<https://www.ben-evans.com/benedictevans/2026/9/3/ai-tools-and-transformation>) | — |
| [Air Street Press](<https://press.airstreet.com/feed>) | AI 创业及投资研究 | RSS / Atom | 20 | 10 | 20 | [2026-11-20](<https://press.airstreet.com/p/lato-labs-investment-ai-expert-research>) | 公开条目 |
| [SemiAnalysis](<https://newsletter.semianalysis.com/feed>) | AI 算力、成本结构和供应链 | RSS / Atom | 20 | 20 | 20 | [2026-11-13](<https://newsletter.semianalysis.com/p/nvidia-and-the-world-without-jensen>) | — |
| [Interconnects](<https://www.interconnects.ai/feed>) | 开源 AI、模型供应和工程经济性 | RSS / Atom | 20 | 16 | 20 | [2026-11-14](<https://www.interconnects.ai/p/open-source-ai-without-jensen>) | — |
| [Platformonomics](<https://platformonomics.com/feed/>) | 云服务的经营策略、成本与竞争 | RSS / Atom | 10 | 10 | 10 | [2026-11-13](<https://platformonomics.com/2026/11/platformonomics-tgif-146-november-13-2026/>) | — |

## 公司公告、客户案例与经营披露（18）

| 信源 | 关注点 | 类型 | 预览条目 | 近 90 天 | 预览含正文 | 最近日期及样本 | AIHOT 依据 |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| [Buffer Resources](<https://buffer.com/resources/rss/>) | 远程团队、透明运营、产品和用户增长 | RSS / Atom | 15 | 15 | 15 | [2026-11-19](<https://buffer.com/resources/twitter-analytics/>) | — |
| [Webflow Blog](<https://webflow.com/blog/rss.xml>) | 网站构建、企业客户与产品策略 | RSS / Atom | 100 | 100 | 0 | [2026-11-20](<https://www.webflow.com/blog/webflow-custom-code-api>) | — |
| [Intercom Blog](<https://www.intercom.com/blog/feed/>) | 客服 AI 的定价、部署与客户使用指标 | RSS / Atom | 20 | 2 | 0 | [2026-10-07](<https://www.intercom.com/blog/fin-4-customer-agent-operator-and-major-upgrades-to-the-intercom-helpdesk>) | — |
| [Ahrefs Blog](<https://ahrefs.com/blog/feed/>) | 搜索分发、自然获客及原创流量数据 | RSS / Atom | 10 | 10 | 0 | [2026-11-18](<https://ahrefs.com/blog/barnacle-seo/>) | — |
| [Semrush Blog](<https://www.semrush.com/blog/feed/>) | 企业搜索策略、可见度研究和分发 | RSS / Atom | 20 | 20 | 0 | [2026-11-20](<https://www.semrush.com/blog/ecommerce-seo/>) | — |
| [HubSpot Investor Relations](<https://ir.hubspot.com/rss/news-releases.xml>) | 客单价、客户规模和战略变化 | RSS / Atom | 10 | 6 | 0 | [2026-11-12](<https://ir.hubspot.com/news-releases/news-release-details/hubspot-announces-leadership-transition-co-founder-brian>) | — |
| [Cloudflare Blog](<https://blog.cloudflare.com/rss/>) | 基础设施定价、新业务和网络测量 | RSS / Atom | 20 | 20 | 20 | [2026-11-20](<https://blog.cloudflare.com/nginx2root/>) | — |
| [Supabase Blog](<https://supabase.com/rss.xml>) | 开源基础设施、托管服务和产品决策 | RSS / Atom | 448 | 27 | 0 | [2026-11-10](<https://supabase.com/blog/set-up-supabase-for-every-expo-environment-in-one-command>) | — |
| [Docker Blog](<https://www.docker.com/feed/>) | 开发工具商业化、平台决策和客户应用 | RSS / Atom | 10 | 10 | 10 | [2026-11-20](<https://www.docker.com/blog/docker-patches-java4shell-and-the-nginx-http-2-with-docker-hardened-images/>) | — |
| [Automattic Blog](<https://automattic.com/feed/>) | 开源产品、分发与组织公告 | RSS / Atom | 10 | 3 | 10 | [2026-11-09](<https://automattic.com/2026/11/09/meet-spacefast/>) | — |
| [Fathom Analytics](<https://usefathom.com/blog/feed.xml>) | 隐私分析工具的独立经营和维护取舍 | RSS / Atom | 20 | 1 | 0 | [2026-10-30](<https://usefathom.com/blog/how-we-secure-our-analytics-script/>) | — |
| [Discourse Blog](<https://blog.discourse.org/rss/>) | 开源社区产品和客户经营实践 | RSS / Atom | 15 | 9 | 15 | [2026-11-18](<https://blog.discourse.org/2026/11/are-we-all-going-bots-t-crazy/>) | — |
| [Fly.io Blog](<https://fly.io/blog/feed.xml>) | 独立基础设施运营、产品机制和成本 | RSS / Atom | 40 | 6 | 40 | [2026-11-20](<https://fly.io/blog/petsem/>) | — |
| [Elastic Blog](<https://www.elastic.co/blog/feed>) | 搜索软件战略、许可及企业采用 | RSS / Atom | 40 | 7 | 0 | [2026-11-19](<https://www.elastic.co/blog/elastic-and-honeyhive>) | — |
| [MongoDB Blog](<https://www.mongodb.com/blog/rss>) | 数据库产品和客户扩展 | RSS / Atom | 149 | 100 | 0 | [2026-11-20](<https://www.mongodb.com/company/blog/news/mongodb-leader-in-forrester-wave-translytical-data-platforms>) | — |
| [Grafana Labs Blog](<https://grafana.com/blog/index.xml>) | 开源基础设施产品、用量和运营 | RSS / Atom | 10 | 10 | 0 | [2026-11-20](<https://grafana.com/blog/from-ai-agents-to-fishing-dashboards-the-latest-stories-from-unprompted/>) | — |
| [Red Hat Blog](<https://www.redhat.com/en/rss/blog>) | 企业开源、采购与云转型 | RSS / Atom | 10 | 10 | 0 | [2026-11-20](<https://www.redhat.com/en/blog/red-hat-microsoft-ignite-2026-partnership-action>) | — |
| [Stripe 新闻编辑室](<https://stripe.com/cn/newsroom>) | 支付和订阅产品、商家案例与渠道合作 | 网页 | 6 | 6 | 0 | [2026-11-10](<https://stripe.com/cn/newsroom/news/stripehsbc-power-tap-to-pay-for-uk-small-businesses>) | — |

## AI 公司与平台动态（12）

| 信源 | 关注点 | 类型 | 预览条目 | 近 90 天 | 预览含正文 | 最近日期及样本 | AIHOT 依据 |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| [OpenAI News](<https://openai.com/news/rss.xml>) | 产品、合作与商业客户公告 | RSS / Atom | 1416 | 240 | 0 | [2026-11-19](<https://openai.com/index/how-openai-performance-factory-keeps-chatgpt-fast>) | 开源示范 |
| [Google DeepMind Blog](<https://deepmind.google/blog/rss.xml>) | 模型能力、合作和应用部署 | RSS / Atom | 100 | 34 | 0 | [2026-11-19](<https://deepmind.google/blog/introducing-gemini-4-neon/>) | 开源示范 |
| [GitHub Blog · AI & ML](<https://github.blog/ai-and-ml/feed/>) | 开发者 AI 的订阅、功能分层和采用 | RSS / Atom | 10 | 10 | 10 | [2026-11-13](<https://github.blog/ai-and-ml/github-copilot/build-once-run-on-any-agent-a-practical-guide-to-agent-skills/>) | 开源示范 |
| [AWS Machine Learning Blog](<https://aws.amazon.com/blogs/machine-learning/feed/>) | 企业 AI 客户的选型和成本实践 | RSS / Atom | 20 | 20 | 20 | [2026-11-20](<https://aws.amazon.com/blogs/machine-learning/amazon-sagemaker-inference-2026-launches-in-review-part-2/>) | 开源示范 |
| [Runway News](<https://runway.com/news>) | 创意 AI 的产品发展、客户使用与团队工程复盘 | 内嵌 JSON | 102 | 28 | 0 | [2026-11-20](<https://runway.com/news/engineering/building-a-software-factory>) | 公开条目 |
| [Simon Willison](<https://simonwillison.net/atom/everything/>) | AI 产品实测、模型选型和价格信号 | RSS / Atom | 30 | 30 | 0 | [2026-11-21](<https://simonwillison.net/2026/Nov/20/levent-alpoge/>) | 开源示范 |
| [Anthropic Newsroom](<https://www.anthropic.com/news>) | 企业套餐、模型供给、合作与正式披露 | 网页 | 24 | 24 | 0 | [2026-11-20](<https://www.anthropic.com/news/ipo-close>) | — |
| [ElevenLabs Blog](<https://elevenlabs.io/blog>) | 语音 AI 产品、企业合作、并购和客户案例 | 网页 | 41 | 9 | 0 | [2026-11-16](<https://elevenlabs.io/blog/kotoba>) | — |
| [Together AI Blog](<https://www.together.ai/blog/rss.xml>) | 开源模型托管、推理价格和应用案例 | RSS / Atom | 90 | 21 | 0 | [2026-11-20](<https://www.together.ai/blog/qwen3-tts>) | — |
| [Google The Keyword · AI](<https://blog.google/technology/ai/rss/>) | Google AI 产品分发、企业功能与商业模式 | RSS / Atom | 20 | 20 | 0 | [2026-11-20](<https://blog.google/innovation-and-ai/technology/developers-tools/gemini-api-tool-retrieval/>) | — |
| [Microsoft Corporate Blog](<https://blogs.microsoft.com/feed/>) | 企业软件、AI 战略和合作公告 | RSS / Atom | 10 | 10 | 10 | [2026-11-18](<https://blogs.microsoft.com/blog/2026/11/17/ignite-2026-building-the-frontier-ecosystem/>) | — |
| [Meta Newsroom](<https://about.fb.com/news/feed/>) | 社交平台、广告和 AI 产品战略公告 | RSS / Atom | 10 | 10 | 10 | [2026-11-19](<https://about.fb.com/news/2026/11/meta-premieres-indias-first-government-led-microdrama-series-on-scams-awareness/>) | — |

## 中文科技与商业报道（8）

| 信源 | 关注点 | 类型 | 预览条目 | 近 90 天 | 预览含正文 | 最近日期及样本 | AIHOT 依据 |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| [IT之家](<https://www.ithome.com/rss/>) | 人工智能及消费科技行业线索 | RSS / Atom | 60 | 60 | 0 | [2026-11-21](<https://www.ithome.com/1/030/279.htm>) | 公开条目 |
| [InfoQ 中文](<https://www.infoq.cn/feed>) | 中国企业技术选型、工程团队与 AI 落地 | RSS / Atom | 20 | 20 | 0 | [2026-11-21](<https://www.infoq.cn/article/3xzCDJBbDREm4EJFJWrH?utm_source=rss&utm_medium=article>) | — |
| [量子位](<https://www.qbitai.com/feed>) | 国内 AI 公司、开发者与产品报道 | RSS / Atom | 10 | 10 | 0 | [2026-11-20](<https://www.qbitai.com/2026/11/511610.html>) | — |
| [爱范儿](<https://www.ifanr.com/feed>) | 消费科技产品、渠道和公司动向 | RSS / Atom | 20 | 20 | 20 | [2026-11-20](<https://www.ifanr.com/1690596?utm_source=rss&utm_medium=rss&utm_campaign=>) | — |
| [极客公园](<https://www.geekpark.net/rss>) | 消费科技与 AI 公司报道 | RSS / Atom | 30 | 30 | 0 | [2026-11-20](<http://www.geekpark.net/news/374282>) | — |
| [雷峰网](<https://www.leiphone.com/feed>) | 国内 AI、企业服务和产业访谈 | RSS / Atom | 20 | 20 | 0 | [2026-11-20](<https://www.leiphone.com/category/industrynews/SiETkjl6gqYBSCz4.html>) | — |
| [钛媒体](<https://www.tmtpost.com/rss.xml>) | 企业转型、科技创业和行业案例 | RSS / Atom | 18 | 18 | 18 | [2026-11-20](<https://www.tmtpost.com/8213168.html>) | — |
| [少数派](<https://sspai.com/feed>) | 国内开发者工具、创作者和软件订阅观察 | RSS / Atom | 10 | 10 | 0 | [2026-11-20](<https://sspai.com/post/119337>) | — |

## 海外报道与新品线索（14）

| 信源 | 关注点 | 类型 | 预览条目 | 近 90 天 | 预览含正文 | 最近日期及样本 | AIHOT 依据 |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| [The Decoder](<https://the-decoder.com/feed/>) | AI 公司、产品与竞争报道 | RSS / Atom | 10 | 10 | 0 | [2026-11-20](<https://the-decoder.com/bloomberg-analysis-of-10-million-job-postings-shows-ai-exposed-roles-in-china-fell-10-percentage-points-faster-than-others/>) | 公开条目、开源示范 |
| [MarkTechPost](<https://www.marktechpost.com/feed/>) | 模型和工具更新线索 | RSS / Atom | 10 | 10 | 10 | [2026-11-20](<https://www.marktechpost.com/2026/11/20/nvidia-nemotron-labs-sigma-continuous-diffusion-language-model/>) | 公开条目 |
| [MIT News · Artificial Intelligence](<https://news.mit.edu/rss/topic/artificial-intelligence2>) | 研究应用与产业合作 | RSS / Atom | 50 | 50 | 50 | [2026-11-20](<https://news.mit.edu/2026/following-mathocalypse-mathematicians-consider-future-1120>) | 公开条目 |
| [MIT Technology Review · AI](<https://www.technologyreview.com/topic/artificial-intelligence/feed>) | AI 行业采用、商业条件和政策 | RSS / Atom | 10 | 10 | 9 | [2026-11-18](<https://www.technologyreview.com/2026/11/18/1148650/ai-hype-index-ai-is-everywhere/>) | 开源示范 |
| [The Verge · AI](<https://www.theverge.com/rss/ai-artificial-intelligence/index.xml>) | 平台 AI 产品与商业变化 | RSS / Atom | 10 | 10 | 0 | [2026-11-21](<https://www.theverge.com/ai-artificial-intelligence/1010051/anthropic-riemann-hypothesis-millennium-prize-problem>) | 开源示范 |
| [Ars Technica · AI](<https://arstechnica.com/ai/feed/>) | AI 产品、政策和成本的独立核对 | RSS / Atom | 20 | 20 | 4 | [2026-11-20](<https://arstechnica.com/tech-policy/2026/11/traumatized-teens-sue-school-cops-after-doritos-bag-triggers-ai-gun-alert/>) | 开源示范 |
| [Big Technology](<https://www.bigtechnology.com/feed>) | 科技公司经营、组织决策与采访 | RSS / Atom | 20 | 16 | 14 | [2026-11-20](<https://www.bigtechnology.com/p/eight-thoughts-on-anthropics-ipo>) | — |
| [Platformer](<https://www.platformer.news/rss/>) | 大型平台、AI 产品、内容政策及组织决策 | RSS / Atom | 15 | 15 | 8 | [2026-11-20](<https://www.platformer.news/anthropic-goes-public/>) | — |
| [WIRED · Business](<https://www.wired.com/feed/category/business/latest/rss>) | 科技公司、劳动市场与 AI 产品报道 | RSS / Atom | 20 | 20 | 0 | [2026-11-21](<https://www.wired.com/story/dont-bring-jensen-back/>) | — |
| [Sifted](<https://sifted.eu/feed>) | 欧洲创业公司、资金及扩张 | RSS / Atom | 24 | 24 | 0 | [2026-11-21](<https://sifted.eu/articles/exclusive-aikido-4bn-valuation/>) | — |
| [GeekWire](<https://www.geekwire.com/feed/>) | 科技公司组织调整与创业运营报道 | RSS / Atom | 35 | 35 | 35 | [2026-11-21](<https://www.geekwire.com/2026/stepsecurity-founded-by-two-microsoft-vets-raises-20m-to-defend-developers-tools-from-hackers/>) | — |
| [Tech.eu](<https://tech.eu/feed/>) | 欧洲产品、企业经营与市场进入报道 | RSS / Atom | 20 | 20 | 20 | [2026-11-20](<https://tech.eu/2026/11/20/startup-ecosystem-calls-to-withdraw-and-re-table-eu-inc-proposal/>) | — |
| [Tech in Asia](<https://www.techinasia.com/feed>) | 东南亚和亚洲创业公司、转型与增长 | RSS / Atom | 36 | 36 | 0 | [2026-11-20](<https://www.techinasia.com/visual-story/mapping-chinas-biotech-titans>) | — |
| [Product Hunt](<https://www.producthunt.com/feed>) | 新品、定价和差异化线索 | RSS / Atom | 50 | 49 | 0 | [2026-11-20](<https://www.producthunt.com/products/greatai-review>) | — |

## 本轮未收录的代表入口

- Growth Unhinged 的订阅请求在项目预览中返回 403。 [发布页](https://www.growthunhinged.com/)
- 36氪与机器之心的候选订阅未能通过项目的 RSS / Atom 解析。 [36氪](https://36kr.com/) · [机器之心](https://www.jiqizhixin.com/)
