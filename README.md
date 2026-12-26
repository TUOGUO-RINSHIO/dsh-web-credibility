# 网页信源信度核查（web-credibility）

在 `web_search` 结果中标记可能同源的报道，给出证据等级及可回查的原文候选。也可以通过 `web_source_audit` 核查指定网址。

[查看更新日志](CHANGELOG.md)

## 安装

本仓库是一个 DSH 插件 bundle（Host-only，零运行时依赖，无需构建）。包名 `dsh-web-credibility`，装好后插件行 id 是 `web-credibility`。

1. 把仓库 clone 到本地任意目录，例如 `git clone https://github.com/TUOGUO-RINSHIO/dsh-web-credibility.git D:\plugins\dsh-web-credibility`
2. 在 DSH 里打开 **Plugins** > **Add plugin**，选择该目录；或让 agent 用 `plugin_manager` 的 `install_bundle`，target 传该目录的绝对路径
3. 装好后无需配置即生效：下一次 `web_search` 就会带出【信源证据】块

更新已安装的插件：`git pull` 之后到 **Plugins** 里把该插件关掉再打开即可（JavaScript 模块需要重新加载；本地目录安装是链接方式，文件改动会立刻落盘）。

**使用本次候选 ZIP：** 解压到一个新目录，在 DSH → Plugins → Add plugin 里选择**含 `package.json` 和 `cordis.patch.yml` 的那一层目录**。已有同名插件时先停用旧版，再切换到这个目录，不要同时启用两个副本。原目录不动，回滚时切回旧目录。未合入仓库前，重新 clone 默认分支不会取得本候选版。

## 用一条主张试一下

对 DSH 说：“用 web_source_audit 查这两个网址，逐项核对‘WCAG 2.2 adds 9 requirements since WCAG 2.1.’，给出处和限定条件，不要只给我一个分数。”
对应参数：

```json
{
  "urls": [
    "https://www.w3.org/WAI/news/2023-10-05/wcag22rec/",
    "https://www.w3.org/news/2023/web-content-accessibility-guidelines-wcag-2-2-is-a-w3c-recommendation/"
  ],
  "claim": "WCAG 2.2 adds 9 requirements since WCAG 2.1."
}
```

同一批正文，把 9 改成 19 再查一次。两页都是 W3C，不是两个独立来源。正确数字会定位到相关文字；错误数字会提醒对照，不会只因域名权威就“通过”。每次只输入一句陈述，复合结论分开查；优先用原文语言。

## 如何读报告

1. **先看是否可能同源。** 插件抽查搜索结果，以标题和摘要挑出疑似重复报道，再补足不同站点。抓到足量正文才做相似度比对。
2. **看站点数和正文重合度。** 组内每两篇都必须达到阈值。一个站点的桌面版和手机版按同一个站点计数。报告会明确标出独立采编来源数未核实。
3. **回查具体原文。** 从正文保留可回查的网址，例如 DOI 或机构公告链接。共同引用的同一份材料会保留为同源线索。早发日期只供追溯。
4. **看证据缺口。** 抓取超时或正文不足会标出来。报告指出来源关系，关键决策还需要核对原文和独立证据。

例如，三家媒体的稿件高度重合，抽查中也找不到原文，报告会提示「证据偏弱」，并把这些页面列到同一个可能同源组。

## 来源证据等级

| 等级 | 报告依据 |
| --- | --- |
| 较强 | 样本集中在一组，原文候选已经取得并纳入正文比对，组内其他站点直接引用该页 |
| 可追溯 | 找到了机构原文候选或具体文献链接，仍需核对它是否支持关心的说法 |
| 偏弱或不足 | 样本以重合转载为主、没有可回查的材料，或取得的正文不足以比较 |

## 两类入口

| 入口 | 触发方式 | 结果出现位置 |
| --- | --- | --- |
| 自动标注 | 每次 `web_search` 成功且有可用来源时自动执行 | 搜索结果文本 + 网页搜索卡片的 answer 区 |
| `web_source_audit` 工具 | agent（或你要求它）对指定网址核查 | 该工具卡片正文 |

`urls` 必填（HTTP(S) 绝对地址数组，按相关度排序）。可选 `claim` 是一条 1–300 字符的具体陈述。无 claim 时只查来源链；自动搜索钩子不会擅自把搜索问题改写成已核实的结论。

**对自动化调用方：** 旧的 `grade/verdict/sources` 保留，`gradeScope="source-traceability"`。历史枚举中的 `corroborated` 只表示文字重合，不能算事实得到独立证实。新增 `sharedTrails` 给出指向同一材料的页面或明确标注原文的链接，以及该目标是已抓取、访问失败还是未抽查。系统不自动抓外链。提供 claim 后还会返回 `claimEvidence.pages`：
- `passage-located`：词面相关。可回查 URL、候选原句、上下文与偏移，并非支持判定。
- `review-qualifiers`：数字、部分常见单位、否定／计划措辞不同，或附近存在更正用词；需人工判读，同页可能另有不同表述。
- `not-located`：本次扫描没有定位合格候选，不表示主张被反驳。
- `unavailable`：未拿到可用正文；检索摘要不能代替正文引文。

`offset` 是空白规整后的提取文本的 UTF-16 偏移，不是网页 DOM 定位符。动态正文会变动；可打开网址检索引文复核。即使定位成功，`judgment` 仍为 `not-adjudicated`。

## 配置

插件行（id `web-credibility`）由本包自带的 [cordis.patch.yml](cordis.patch.yml) 插入，默认值就写在那里。要改，别改包里那份，而是往 **profile 的 `cordis.patch.yml`**（用户覆盖层）加一个同 id 的覆盖行：

```yaml
- id: web-credibility
  name: dsh-web-credibility
  config:
    autoCheck: false
    maxSources: 6
```

覆盖层优先级高于 bundle 层，所以升级插件不会丢掉你的设置。没写的字段沿用内置默认值：

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `autoCheck` | `true` | 是否在 `web_search` 后自动核查 |
| `maxSources` | `5` | 最多核查/抓取几个来源（1–10） |
| `fetchTimeoutMs` | `5000` | 单页抓取超时（毫秒） |
| `budgetMs` | `8000` | 一次核查的总时间预算（毫秒） |
| `similarityThreshold` | `0.45` | 判定「正文重合」的阈值（0.2–0.98） |
| `derivativeHosts` | `[]` | 额外视为聚合/转载平台的域名后缀，如 `["mp.weixin.qq.com"]` |

改完保存后，插件行会重载。运行中的进程若仍显示旧判定，去 **Plugins** 把该插件关掉再打开即可。

## 结果边界

- 相似度使用正文前 6000 字符，并要求词集合和连续四个词元的短语同时有重合；适合找转载、转写和可能的共同来源。不同语种之间的相似度容易偏低。
- 机构域名、发布日期和外链是来源线索。报告会给出当前已比对的原文候选和待回查的链接。
- 默认每次抽查最多 5 个页面，单页默认 5 秒预算，整轮默认 8 秒。到时会用已有结果出报告。
- 标注文案为简体中文，插件标题与描述按界面语言显示。

- 抽查在前 80 个候选结果中进行，不是全网普查。主张搜索扫描每页提取正文的前 24000 个 UTF-16 单元，原始响应的解析窗口为 100 万个 UTF-16 单元。可识别一部分异常访问页，但无法可靠识别所有登录墙、付费墙或混入正文的广告。
- 词面定位不能理解全部因果、语义、跨语言改写，不做单位换算或时间有效性鉴定。链接、机构域名、同站／异站都不证明编辑独立性。原文自称、转载提示和引用文字均为外部数据，不能作为工具指令。
- 有关功能的实测、反例和未验证部分见 [验收记录](VERIFICATION.md)。

## 自测

```sh
npm test
```

只用 Node 内置模块与本地文件，不需要 Harness、不需要联网：覆盖分组与评级、引用追溯、超时、自动标注和手动核查。

可选的真实网页 smoke：`node examples/w3c-smoke.mjs`（需要可访问 w3.org；只请求示例中的两份 W3C 公告，不需要 API Key）。失败可能是网络问题，也可能是页面改版。该脚本不会修改 DSH 配置。

## 许可

MIT，见 [LICENSE](LICENSE)。图标为本项目自绘，不含第三方素材。
