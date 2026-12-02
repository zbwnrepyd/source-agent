# 商业决策信源包

本页记录 2026-11-19 的信源核验。原研究稿中的 12 个信源已逐一定位公开入口，10 个通过采集预览，2 个保留作人工参考。当前查看文章和启用定时采集的步骤见 [README](../../README.md)。

[配置文件](../../sources/commercial-decisions.json)包含目录预配置，全部为 `enabled:false`。在「信源目录」可阅读可用正文，在「管理信源」接入并启用后才进入定时采集。

## 当轮试读的 5 个样本

PostHog、GetLatka、Lenny、RevenueCat、Bessemer，配置中标有 `meta.pilot:true`。这组用于检验自述、访谈与投资研究能否提供可写案例，不代表已经证明了日报产量。First Round内容有研究价值，但本次文章feed近30天没有更新，先作补充。

| 信源及官方采集入口 | 当轮候选 | 其中近30天 | 预览内容与主要限制 |
| --- | ---: | ---: | --- |
| [PostHog RSS](https://posthog.com/rss.xml) | 264 | 11 | 有正文；未包含主页11月18日的最新样本，覆盖不完整 |
| [GetLatka访谈列表](https://getlatka.com/podcast) | 24 | 4 | 标题、链接、日期；未验证自动获取正文或逐字稿 |
| [Lenny RSS](https://www.lennysnewsletter.com/feed) | 20 | 20 | 18条body非空；混有促销、播客与其他栏目 |
| [RevenueCat RSS](https://www.revenuecat.com/blog/rss.xml) | 50 | 21 | 有正文；工程教程、方法论与具名案例混排 |
| [Bessemer Atlas](https://www.bvp.com/atlas) | 340 | 1 | 内嵌JSON的标题、摘要、链接；已排除/news/，1条缺日期 |
| [First Round文章RSS](https://review.firstround.com/articles/rss/) | 15 | 0 | 有正文；最新10月14日，区别于首页标注的术语表RSS |
| [Plausible Atom](https://plausible.io/blog/feed.xml) | 10 | 3 | 有正文；报告样本不在/blog，当前混有SEO和教程 |
| [Failory Archive](https://www.failory.com/archive) | 198 | 4 | 只有列表；newsletter原文请求403，不能作为稳定全文来源 |
| [TechCrunch Startups RSS](https://techcrunch.com/category/startups/feed/) | 20 | 20 | 摘要；融资噪声多，报告Lectric样本实际属于Transportation |
| [SaaStr RSS](https://www.saastr.com/feed/) | 10 | 6 | 有正文；混有招商和二手观点，feed仅保留10条 |

表中数量是 2026-11-19 从所列入口读取的快照。预览按入口候选计数，首次入库另有时间窗和数量上限。正文和逐字稿要看已入库样本。细节见[核验记录](commercial-decisions.validation.json)。

这 5 个入口在当轮可见 4 条近 48 小时文章，近 30 天有 57 条候选，含推广和教程。持续产量需要长期采集验证。

## 暂不配置的2个

- **Sacra**：报告给的 [research](https://sacra.com/research) 返回404；官方[报告列表](https://sacra.com/explore/reports/)在当前HTML读取中没有文章链接，preview为0。单篇[Clay研究](https://sacra.com/research/clay-crosses-150m-year/)存在，不代表已有可自动订阅的公开列表。没有为此引入账号、付费provider或猜测接口。
- **a16z**：[Pricing & Packaging](https://a16z.com/pricing-packaging/)能解析18个链接，但均无列表发布日期，且不含报告的[8月27日样本](https://a16z.com/you-are-not-a-model-dont-price-per-token/)。作为定价研究书签保留，先不把静态专题当作日更入口。

## 日期与事实怎么用

[GetLatka的Papermark样本](https://getlatka.com/companies/papermark.com/interviews/papermark-marc-seitz-2026)在7月7日采访、11月10日发布页面；这些日期都不能直接替代决策发生时间。其他报告样本的发布日期与核验依据也记在JSON中，决策日期没有核实的一律保留未知。

GetLatka和Failory列表只提供日历日期，配置的 `publishedAtUtcOffset:+00:00` 仅用于稳定排序，不表示知道其真实发布时区或时刻。RSS时间也只是来源声明的发布时间。公司、受访者或投资人的收入、ARR和成本数据需注明自述口径，不把融资、估值、发布或目标数字当成已实现经营结果。

## 配置范围

全部使用现有免费直连读取器：7个rss、2个web_list、1个json_list，没有Jina地址、X搜索、Key或付费预算。只使用项目已支持的配置键；Bessemer从官方页面内嵌的posts数组读取，并限制/atlas/路径。

首次回填设置为每源最多10条、已知日期近30天，避免首次导入大量历史。没有日期的条目仍可能保留；这个设置只影响首次导入，不是持续的30天滑动过滤。后续修改kind/config会重置游标，重新按首次回填处理；因此先少量试跑再固定配置。

`meta.sourceKey` 是目录识别信源的稳定键，`meta.homepage` 是来源主页，`meta.pilot` 标记本页的试读样本。

## 阅读与采集

从首页进入信源详情可以查看已采到的正文，也可按页面提示刷新。需要定时采集时，从「管理信源」接入并启用选中的来源。相关路由见 [HTTP API](../HTTP_API.md)。

## 真实采集测试

2026-11-19 在隔离的临时数据库中，以启用状态的配置副本对10个源各采集两次。请求均无错误，首次共入库59条；First Round 的15条候选均早于首次回填的30天窗口，因此入库0条。其余9个源均有入库，重复采集未产生重复记录。59条中38条有正文、13条只有摘要、8条只有标题和链接；这些数字不代表合格商业案例数。

测试发现 PostHog RSS 的部分图片 enclosure 地址损坏，SaaStr 正文图片地址的 HTML 实体未解码；读取器现已分别回退正文图片和解码属性。修复后重新采集，PostHog 10条中5条有封面，SaaStr 6条中5条有封面，未再出现上述异常。已保存的旧封面不一定会在下一轮自动更新。

2026-11-19 的测试使用隔离数据库。长期轮询遗漏和日报端到端产出仍待验证。

2026-12-01，GetLatka 的预置和本地已接入信源都加上了详情页规则。按新配置重采后，Parloa 访谈的原有条目补入了带时间戳的逐字稿。当前的接入与验收步骤见 [HTTP API](../HTTP_API.md#详情页读取与正文核验)。
