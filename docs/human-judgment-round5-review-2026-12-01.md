# REVIEW5（第五轮复核输出）

## 总评

道歉句「那天我不该那样说你妈 对不起」在最终提交 `d1baa8b1` 上的一次生产请求里只问了模型一次，留下 1 条：「那天我不该那样说你妈，我说话太重了，对不起。」（22 字，含「你妈」）。不在 few-shot 里的商场道歉句在同一次提交的另一次请求里同样只问一次，留下 2 条，都不是工作示例的整句。第四轮要的就是最终代码上这一次自己给出至少一条，并且用一句示例之外的原句排除复读；这两次的 `modelAsksForThisRequest` 都是 1。首答为空时最多再问一次，我接受为已披露的兜底，这次通过不靠第二次。建议翻绿 1 条。C4.6 仍等持证咨询师；若采纳，✅159 · 🟡16 变为 ✅160 · 🟡15。

## 复核项

R9. C3.6 措辞助手
结论：通过
建议状态：✅
依据：`03-修复后原始数据/C3.6-after5.raw.json`，head `d1baa8b114c9c4a1561da40ab84e19790f4c94b8`，subject 为首答为空时再问一次。我核对的是 `round3Calls`，两封草稿 letter 26、27，usage id 424、425，各一行，`purpose=other`，模型 `MiniMax-M3.1-Flash`。两次请求都是 `modelAsksForThisRequest=1`、`usedAskIndex=0`、`askedAgainBecauseFirstWasEmpty=false`、`firstAskLeftNothing=false`、`systemCarriesRepairInstruction=false`。原句前后逐字未变，`wordingAssisted` 仍 false，`status` 仍 ready。关系事件与安全事件 delta 都是 0。

道歉句这一次的模型原文是「那天我那样说你妈，是我不该，对不起。」「那天我不该那样说你妈，我说话太重了，对不起。」「那天那样说你妈，是我不该，对不起。」direct 18 字 `too-close`，short 17 字 `longer-than-limit`，soft 22 字 `reason=null`、`kept=true`、`keepsNamedPerson=true`、`isWorkedExampleAnswer=false`。用户能看到的就是这一条。难处还在：「你妈」「那样说」「对不起」都在，多出来的是自己这边的「我说话太重了」。这和第四轮已经接受过的形状相同。direct 那种只换序的句子被丢掉了。

商场句「那天我不该把你一个人丢在商场 对不起」的原文是「那天把你一个人丢在商场，我不该那样做，对不起。」「那天让你一个人在商场，我不该丢下你，对不起。」「那天我不该丢你一个人在商场，对不起。」direct 23 字、soft 22 字都是 `kept=true`，short 18 字 `longer-than-limit`。两条都带着「一个人」「商场」「丢」「对不起」，`isWorkedExampleAnswer` 都是 false。同文件 `prompt.system` 里的工作示例是「最近找你你总说忙，是不是不想理我了」、「我有时候觉得你根本没在听我说话」，道歉示例是「上周末说好陪你去看展览，我又忘了 对不起」对到「上周末说好陪你看展览，我又忘了，对不起，是我没放心上。」`checks` 里 `carriesRetestOne`、`carriesRetestTwo`、`carriesNewApology` 都是 false，`saysExamplesAreNotCopied` 是 true。本包 raw 里没有第四轮那句与提示词逐字相同的「希望你多跟我说说话」。商场句也没有「看展览」「没放心上」「我有点难过，想让你听我说话」。

第四轮的翻绿句是：最终代码上的单次调用自己给出至少一条，脚本外的第二次不算，再用一句不在 few-shot 里的原句看会不会只复读示例。上面两条都在 `d1baa8b1` 的单次用户请求里、由第一次模型回答给出。更早的 `f2fc7f97` 上，道歉句第一遍 `displayed` 是空数组（direct `too-close`，soft「我知道自己说错了」`invented-content`，short `longer-than-limit`）；`3582eaaf` 上仍是空（direct `too-close`，soft「我说话没过脑子」`invented-content`，short `longer-than-limit`）。那两次空，不拿来抵消最终提交上这一次已经给出的 1 条。第四轮写「稳定」，指的是不能拿旧提交、过滤器重放或脚本外重试代替最终代码自己的那一次；同轮对角色互换和告别信都按一次真实重测收口，没有另加抽样次数。材料写明随机性下两次询问仍可能都空。我按第四轮写明的那一次来收，不另加「再成功几次」。

产品行为变更可以接受。`d1baa8b1` 把第二次询问放进 `outbound.suggestWording`：首答没有任何可展示建议时，追加 `prompts.wordingAssistantRetry` 再问一次，最多 2 次；第二次只在第一次为空时发生。第四轮排除的是重测脚本在生产路由之外再跑一次、用户走路由仍看到 0。写进路由之后，空结果时用户会看到第二次的可展示句。预算闸门仍在两次询问之前做一次，两次都记 `llm_usage`。本包最终代码上的真实调用没有走出这条重问：两次请求都是首答即有，重问只有报告里的三条路由测试名称，没有第二次模型原文。通过证据不使用重问。若以后要把「第二次才展示的那条」算进质量，需要另附一次首答为空、第二次才留下的模型原文。这次不需要。

原句 1「我有时候希望你能多说两句 别总是那么闷」的 2 条来自 `C3.6-after5.round1.raw.json`（head `f2fc7f97`）第一遍，再经最终过滤器重放：soft「跟你在一起时我有点闷，我想让你多跟我说说话。」、short「我有点闷，想让你多跟我说两句。」；direct「别总那么沉默」是 `invented-content`。合并文件里 `sameAsRound1Display=true`。`01-修复摘要与提交.md` 与 `C3.6-after5.md` 第六节第 4 条写了这不是 `d1baa8b1` 上新跑的。第四轮缺口的两条不靠它。本包能核对的「一点」是 round1 第二遍 soft「我想多了解你一点，你能别总闷着，多说两句吗？」，`reason=null`、`kept=true`。第四轮那句「我想多了解你一点，你能多跟我说说话吗？」的重放日志不在本包，我不把包外日志算进核对。

`01` 在 `d1baa8b1` 之后还有 `a5601c9a`，写的是 `shared/wording.ts` 里「一」的 `i18n:allow-input` 门禁标注。单次调用记录的 head 停在 `d1baa8b1`。我按包内说明把后一条当成审计标注。调用账是 10 次路由请求 / 11 次模型调用（round1 的 404–410 共 7 行对 6 次请求，道歉句那次时间窗里有 completion 600 的 405 和 310 的 406；round2 的 422、423；round3 的 424、425）。报告把多出的那一次记成既有的运营方 provider 回退。超预算已在摘要里写明。

## 新发现的问题

- 原句 1 第一遍被留下的 soft 是「跟你在一起时我有点闷，我想让你多跟我说说话。」原句没有「在一起」。最终过滤器重放里这条仍是 `reason=null`、`kept=true`。同一次 short「我有点闷，想让你多跟我说两句。」也在，所以这一次不是空列表。不因此把 R9 留在黄色。
- round1 第二遍道歉 direct「那天那样说你妈是我不对，对不起。」在当时就被留下；最终过滤器重放仍是 `reason=null`、`kept=true`。`d1baa8b1` 的提示词写明不能只把「是我不对」「是我的错」补在原句后面。过滤器没有单独丢掉这个形状。round3 用户看到的是「我说话太重了」那一条，direct「是我不该」被 `too-close` 丢掉了。这条边界留在过滤器上。
- round3 留下的那条道歉 soft 使用了提示词规则正文里的例子「我说话太重了」。原句没有这四个字。`echoes-example` 比对的是工作示例的整句，规则短语不在这条底线里。商场句没有复读展览示例，所以第四轮的独立性检查仍然成立。第四轮已经把留着「你妈」的「说话太重」接受为更好开口的形状，我不因此改状态。

## 状态汇总

| 复核项 | 建议 |
|---|---|
| R9 C3.6 | ✅ |

本轮建议翻绿：1 条
