#!/usr/bin/env tsx
/**
 * `pnpm adapter` — the local adapter's command line (B9.1 / B9.2).
 *
 * What it can do here, without a training stack:
 *
 *   status  which dependencies this machine has, whether the approval is set,
 *           and whether a persona already has a trained adapter
 *   plan    cut the dataset from the records (read-only) and print what a
 *           training run would take: examples, steps, tokens, blockers and the
 *           exact dependency list the user has to approve
 *   export  write the JSONL the training command reads, plus the plan file,
 *           the mlx-lm config and the command file
 *   train   run the training command — the one export wrote, or one given
 *           with --command — only when the plan is ready, the dependencies
 *           are present and the approval is set
 *
 * It never installs anything, never downloads a model, and never sends a
 * record anywhere. The output is Chinese because it is read by the person who
 * runs it; `--json` gives one machine-readable line instead.
 *
 * Usage:
 *   pnpm adapter status [--persona <id>] [--json]
 *   pnpm adapter plan --persona <id> --user <id> [--engine mlx|peft|llama.cpp]
 *                     [--base-model <name>] [--json]
 *   pnpm adapter export --persona <id> --user <id> --out <dir>
 *                       [--engine mlx|peft|llama.cpp] [--base-model <name>]
 *   pnpm adapter train --persona <id> --user <id> --out <dir>
 *                      [--command <command.json>] [--json]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseAdapterArgs, type ParsedAdapterArgs } from "../server/adapter/cli";
import { loadAdapterDataset } from "../server/adapter/data";
import {
  ADAPTER_APPROVAL_ENV,
  ADAPTER_APPROVAL_VALUE,
  dependenciesForEngine,
  detectTrainingEnvironment,
  engineReady,
  isTrainingApproved,
  resolvePythonInterpreter,
} from "../server/adapter/dependencies";
import { planAdapterTraining, MIN_TA_TEXT_LINES } from "../server/adapter/plan";
import { datasetToJsonl, preferencesToJsonl, planToFile } from "../server/adapter/export";
import {
  MLX_TRAINING_CONFIG_FILE,
  PEFT_TRAINING_CONFIG_FILE,
  TRAINING_COMMAND_FILE,
  buildMlxLoraConfig,
  buildPeftTrainingConfig,
  buildTrainingCommand,
  commandPath,
  describePeftTrainingConfig,
  describeTrainingConfig,
  mlxLoraConfigYaml,
  peftConfigPath,
  yamlPath,
} from "../server/adapter/training-config";
import { adapterStatus, fileSha256, sha256 } from "../server/adapter/manifest";
import { fusionSupportNote } from "../server/adapter/fusion";
import {
  adapterInferenceSwitch,
  adapterServerCommand,
  describeAdapterInference,
  resolveAdapterInference,
} from "../server/adapter/inference";
import { adapterFusionEnabled } from "../server/adapter/routing";
import { runAdapterTraining, type TrainingCommand } from "../server/adapter/train";
import { adapterPlatform } from "../server/adapter/platform";
import { resolveAdapterRuntime } from "../server/adapter/runtime";
import type { AdapterDatasetStats, AdapterEngine, AdapterTrainingPlan } from "../server/adapter/types";

const USAGE = `用法：
  pnpm adapter status [--persona <id>] [--json]
  pnpm adapter plan --persona <id> --user <id> [--engine mlx|peft|llama.cpp] [--base-model <名字>] [--json]
  pnpm adapter export --persona <id> --user <id> --out <目录> [--engine mlx|peft|llama.cpp] [--base-model <名字>]
  pnpm adapter train --persona <id> --user <id> --out <目录> [--command <命令.json>] [--json]

说明：
  status  看这台机器有哪些训练依赖、是否已批准、某个分身是否已有适配器；
  plan    只读地切一份训练集并给出示例数、步数、token 估算与依赖清单；
  export  把训练集写成 JSONL（train.jsonl / preferences.jsonl / plan.json），并写出
          mlx-lm 的配置文件与训练命令文件（给了 --base-model 时）；
  train   只在依赖齐全、已批准、训练集够大时运行你给的本机训练命令。

它不会安装任何东西，不会下载模型，也不会把记录发到任何地方。
`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function printBlockers(plan: AdapterTrainingPlan): void {
  const names: Record<string, string> = {
    "dependencies-missing": "训练依赖没装齐（见 docs/local-adapter.md 的清单）",
    "training-not-approved": `还没批准训练依赖（批准后设置 ${ADAPTER_APPROVAL_ENV}=${ADAPTER_APPROVAL_VALUE}）`,
    "base-model-missing": "还没选本机 instruct 模型（--base-model）",
    "data-too-small": `真实的 TA 文本行不够（至少要 ${MIN_TA_TEXT_LINES} 行）`,
    "no-examples": "记录里切不出训练对（先导入记录并跑一次 style.measure）",
  };
  for (const blocker of plan.blockers) console.log(`  - ${names[blocker] ?? blocker}`);
}

function printDependencies(engine: AdapterEngine): void {
  console.log(`训练依赖（${engine} 路线，都不在依赖白名单内，需要你批准）：`);
  for (const dependency of dependenciesForEngine(engine)) {
    const size = dependency.approxDownloadMb ? `，约 ${dependency.approxDownloadMb} MB` : "";
    console.log(`  - ${dependency.name}（${dependency.kind}，${dependency.license.zh}${size}）：${dependency.purpose.zh}`);
    if (dependency.note) console.log(`      ${dependency.note.zh}`);
  }
}

function statsLines(stats: AdapterDatasetStats): string[] {
  return [
    `记录 ${stats.records} 条，TA 的文本行 ${stats.assistantTextRows} 条`,
    `切出 ${stats.examples} 组训练对（整段连发），${stats.preferences} 组偏好对`,
    `因留出句跳过 ${stats.skippedHeldOut} 段、因没有上文跳过 ${stats.skippedNoContext} 段、因太短跳过 ${stats.skippedTooShort} 段`,
    `留出句 ${stats.heldOutLines} 条不进训练`,
    `平均上文 ${stats.averageContextChars} 字、平均连发 ${stats.averageCompletionChars} 字`,
  ];
}

async function commandStatus(args: ParsedAdapterArgs): Promise<void> {
  const environment = detectTrainingEnvironment();
  const approved = isTrainingApproved();
  const inferenceSwitch = adapterInferenceSwitch();
  const fusion = adapterFusionEnabled();
  const report = {
    interpreter: resolvePythonInterpreter(),
    platform: adapterPlatform(),
    runtime: resolveAdapterRuntime()?.root ?? null,
    dependencies: {
      pythonVersion: environment.pythonVersion,
      missing: environment.missing,
      mlxReady: engineReady(environment, "mlx"),
      peftReady: engineReady(environment, "peft"),
      llamaCppReady: engineReady(environment, "llama.cpp"),
    },
    approved,
    fusionBackends: {
      "llama.cpp": fusionSupportNote("llama.cpp"),
      ollama: fusionSupportNote("ollama"),
    },
    inference: {
      switch: inferenceSwitch,
      fusion,
      persona: null as null | {
        available: boolean;
        reason?: string;
        serverUrl?: string;
        adapterPath?: string;
        serverCommand?: string[];
      },
    },
    persona: null as null | { id: number; state: string; baseModel?: string; trainedAt?: string },
  };
  if (args.personaId !== null) {
    const status = adapterStatus(args.personaId);
    report.persona = status.state === "trained"
      ? {
          id: args.personaId,
          state: status.state,
          baseModel: status.manifest.baseModel,
          trainedAt: status.manifest.trainedAt,
        }
      : { id: args.personaId, state: status.state };
    const inference = resolveAdapterInference(args.personaId);
    report.inference.persona = inference.available
      ? {
          available: true,
          serverUrl: inference.serverUrl,
          adapterPath: inference.adapterPath,
          serverCommand: adapterServerCommand(inference, { python: resolvePythonInterpreter() }),
        }
      : { available: false, reason: inference.reason };
  }
  if (args.json) {
    console.log(JSON.stringify(report));
    return;
  }
  const mlxModules = ["mlx-lm", "mlx", "transformers"];
  const peftModules = ["transformers", "peft", "torch"];
  const llamaModules = ["transformers", "peft", "torch"];
  const mlxMissing = mlxModules.filter((name) => environment.modules[name] !== true);
  const peftMissing = peftModules.filter((name) => environment.modules[name] !== true);
  const llamaMissing = [
    ...llamaModules.filter((name) => environment.modules[name] !== true),
    ...(environment.binaries["llama-finetune"] ? [] : ["llama-finetune"]),
  ];
  console.log("本机训练环境：");
  console.log(`  平台：${report.platform}；随包运行时：${report.runtime ?? "没有（用系统 Python 或 ~/.mirrai-adapter）"}`);
  console.log(`  Python：${environment.pythonVersion ?? "没有找到解释器"}（${report.interpreter}）`);
  console.log(`  MLX 路线（Apple Silicon）：${report.dependencies.mlxReady ? "可以" : `还不行（缺 ${mlxMissing.join("、") || "未知"}）`}`);
  console.log(`  PEFT 路线（Windows/Linux，随包运行时）：${report.dependencies.peftReady ? "可以" : `还不行（缺 ${peftMissing.join("、") || "未知"}）`}`);
  console.log(`  llama.cpp 旧路线：${report.dependencies.llamaCppReady ? "可以" : `还不行（缺 ${llamaMissing.join("、") || "未知"}，上游已移除 finetune）`}`);
  console.log(`  训练依赖批准（${ADAPTER_APPROVAL_ENV}）：${approved ? "已批准" : "未批准"}`);
  console.log(`推理开关（${"MIRRAI_ADAPTER_INFERENCE"}）：${inferenceSwitch.enabled ? `已打开${inferenceSwitch.serverUrl ? `，服务 ${inferenceSwitch.serverUrl}` : "，但地址不可用"}` : "关着（默认）"}`);
  console.log(`浅融合开关（MIRRAI_ADAPTER_FUSION）：${fusion ? "已打开" : "关着（默认）"}`);
  console.log("浅融合（B9.2）支持的本地后端：llama.cpp 与 MLX（需要能导出 logits）；Ollama 的接口只回文本，不支持。");
  if (report.persona) {
    console.log(`分身 #${report.persona.id}：${report.persona.state === "trained" ? `已有适配器（${report.persona.baseModel}，${report.persona.trainedAt}）` : report.persona.state === "invalid" ? "适配器文件校验失败" : "还没有训练过"}`);
    const inference = resolveAdapterInference(args.personaId!);
    console.log(`  ${describeAdapterInference(inference).zh}`);
    if (inference.available) {
      console.log(`  启动本地服务：${adapterServerCommand(inference, { python: resolvePythonInterpreter() }).join(" ")}`);
    }
  }
}

async function commandPlan(args: ParsedAdapterArgs): Promise<void> {
  if (!process.env.DATABASE_URL) fail("plan 需要 DATABASE_URL（读你本机的记录库）。");
  const { source, dataset } = await loadAdapterDataset(args.personaId!, args.userId!);
  const plan = planAdapterTraining({
    stats: dataset.stats,
    engine: args.engine,
    baseModel: args.baseModel,
    approved: isTrainingApproved(),
  });
  if (args.json) {
    console.log(JSON.stringify({
      ready: plan.ready,
      blockers: plan.blockers,
      engine: plan.engine,
      baseModel: plan.baseModel,
      stats: dataset.stats,
      estimate: plan.estimate,
      dependencies: plan.dependencies.map((dependency) => dependency.name),
      interpreter: resolvePythonInterpreter(),
      suggestedCommand: plan.baseModel ? buildTrainingCommand({
        engine: plan.engine,
        baseModel: plan.baseModel,
        datasetDir: "<out>",
        adapterDir: "<out>/adapter",
        steps: plan.estimate.steps,
        python: resolvePythonInterpreter(),
      }) : null,
    }));
    return;
  }
  for (const line of statsLines(dataset.stats)) console.log(line);
  console.log(`TA 文本行：${source.assistantTextRows} 条（v5 的数据条件是 ≥ ${MIN_TA_TEXT_LINES} 条）`);
  printDependencies(plan.engine);
  console.log(`解释器：${resolvePythonInterpreter()}`);
  console.log(`估算：${plan.estimate.examples} 组训练对 × ${plan.estimate.epochs} 轮，约 ${plan.estimate.steps} 步，约 ${plan.estimate.approximateTokens} token（按字符估算，不是承诺）。`);
  if (plan.ready) {
    console.log("计划就绪：可以 pnpm adapter export，然后 pnpm adapter train。");
    if (plan.baseModel) {
      console.log(`建议命令（export 会把配置文件与命令文件写出来）：${buildTrainingCommand({
        engine: plan.engine,
        baseModel: plan.baseModel,
        datasetDir: "<out>",
        adapterDir: "<out>/adapter",
        steps: plan.estimate.steps,
        python: resolvePythonInterpreter(),
      }).command} ${buildTrainingCommand({
        engine: plan.engine,
        baseModel: plan.baseModel,
        datasetDir: "<out>",
        adapterDir: "<out>/adapter",
        steps: plan.estimate.steps,
        python: resolvePythonInterpreter(),
      }).args.join(" ")}`);
    }
  } else {
    console.log("还没就绪，原因：");
    printBlockers(plan);
  }
}

async function commandExport(args: ParsedAdapterArgs): Promise<void> {
  if (!process.env.DATABASE_URL) fail("export 需要 DATABASE_URL（读你本机的记录库）。");
  const { dataset } = await loadAdapterDataset(args.personaId!, args.userId!);
  const plan = planAdapterTraining({
    stats: dataset.stats,
    engine: args.engine,
    baseModel: args.baseModel,
    approved: isTrainingApproved(),
  });
  const outDir = path.resolve(args.outDir!);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const trainJsonl = datasetToJsonl(dataset);
  const preferencesJsonl = preferencesToJsonl(dataset);
  const trainPath = path.join(outDir, "train.jsonl");
  const preferencesPath = path.join(outDir, "preferences.jsonl");
  const planPath = path.join(outDir, "plan.json");
  writeFileSync(trainPath, trainJsonl, { mode: 0o600 });
  writeFileSync(preferencesPath, preferencesJsonl, { mode: 0o600 });
  writeFileSync(planPath, `${JSON.stringify(planToFile(args.personaId!, plan), null, 2)}\n`, { mode: 0o600 });
  console.log(`已写出 ${outDir}`);
  console.log(`  train.jsonl        ${dataset.examples.length} 组训练对，sha256 ${sha256(trainJsonl)}`);
  console.log(`  preferences.jsonl  ${dataset.preferences.length} 组偏好对`);
  console.log(`  plan.json          ${plan.ready ? "计划就绪" : `未就绪：${plan.blockers.join("、")}`}`);
  if (plan.baseModel) {
    const trainingCommand = buildTrainingCommand({
      engine: args.engine,
      baseModel: plan.baseModel,
      datasetDir: outDir,
      adapterDir: path.join(outDir, "adapter"),
      steps: plan.estimate.steps,
      python: resolvePythonInterpreter(),
    });
    writeFileSync(commandPath(outDir), `${JSON.stringify(trainingCommand, null, 2)}\n`, { mode: 0o600 });
    console.log(`  ${TRAINING_COMMAND_FILE}  ${trainingCommand.command} ${trainingCommand.args.join(" ")}`);
    if (args.engine === "mlx") {
      const config = buildMlxLoraConfig({
        engine: args.engine,
        baseModel: plan.baseModel,
        datasetDir: outDir,
        adapterDir: path.join(outDir, "adapter"),
        estimate: plan.estimate,
        python: resolvePythonInterpreter(),
      });
      writeFileSync(yamlPath(outDir), mlxLoraConfigYaml(config), { mode: 0o600 });
      console.log(`  ${MLX_TRAINING_CONFIG_FILE}  ${describeTrainingConfig(args.engine, config)}`);
    } else if (args.engine === "peft") {
      const config = buildPeftTrainingConfig({
        engine: args.engine,
        baseModel: plan.baseModel,
        datasetDir: outDir,
        adapterDir: path.join(outDir, "adapter"),
        estimate: plan.estimate,
        python: resolvePythonInterpreter(),
      });
      writeFileSync(peftConfigPath(outDir), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
      console.log(`  ${PEFT_TRAINING_CONFIG_FILE}  ${describePeftTrainingConfig(config)}`);
    }
  } else {
    console.log("没有给 --base-model，所以没有写训练配置与命令文件；加 --base-model <本机模型路径> 再导出一次。");
  }
  console.log("数据只写到这个目录；训练命令也在本机跑，不会上传。");
}

function readTrainingCommand(file: string): TrainingCommand {
  if (!existsSync(file)) fail(`找不到训练命令文件：${file}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    fail(`训练命令文件不是 JSON：${file}`);
  }
  const row = parsed as Record<string, unknown>;
  const command = typeof row.command === "string" ? row.command : "";
  const args = Array.isArray(row.args) ? row.args.filter((value): value is string => typeof value === "string") : [];
  const artifacts = Array.isArray(row.artifacts)
    ? row.artifacts.filter((value): value is string => typeof value === "string")
    : [];
  if (!command || !artifacts.length) fail("训练命令文件要包含 command（字符串）与 artifacts（产物文件名数组）。");
  return { command, args, artifacts };
}

async function commandTrain(args: ParsedAdapterArgs): Promise<void> {
  if (!process.env.DATABASE_URL) fail("train 需要 DATABASE_URL（重新核对训练集）。");
  const outDir = path.resolve(args.outDir ?? path.join(process.cwd(), "adapter-out"));
  const commandFile = args.commandFile ?? commandPath(outDir);
  if (!existsSync(commandFile)) {
    fail(`找不到训练命令 ${commandFile}；先运行 pnpm adapter export --base-model <本机模型路径>（会写出 ${TRAINING_COMMAND_FILE}），或用 --command 指定。`);
  }
  const trainPath = path.join(outDir, "train.jsonl");
  if (!existsSync(trainPath)) fail(`找不到训练集 ${trainPath}；先运行 pnpm adapter export。`);
  // Recompute the dataset from the records: the exported file is only
  // trusted if it is still exactly what the database cuts today. A changed
  // record set, a changed held-out case or a manually edited JSONL must not
  // slip into a training run.
  const { dataset } = await loadAdapterDataset(args.personaId!, args.userId!);
  const freshJsonl = datasetToJsonl(dataset);
  const datasetSha256 = sha256(freshJsonl);
  if (sha256(readFileSync(trainPath, "utf8")) !== datasetSha256) {
    fail("导出的训练集和现在的记录对不上（记录变了，或文件被改过）；重新运行 pnpm adapter export。");
  }
  const plan = planAdapterTraining({
    stats: dataset.stats,
    engine: args.engine,
    baseModel: args.baseModel,
    approved: isTrainingApproved(),
  });
  const command = readTrainingCommand(commandFile);
  const outcome = await runAdapterTraining({
    plan,
    personaId: args.personaId!,
    datasetPath: trainPath,
    outputDir: path.join(outDir, "adapter"),
    command,
    datasetSha256,
    now: () => new Date(),
  });
  if (args.json) {
    console.log(JSON.stringify(outcome));
  } else if (!outcome.started) {
    console.log(`没有开始训练：${outcome.refusal}${outcome.blockers ? `（${outcome.blockers.join("、")}）` : ""}`);
    if (outcome.refusal === "plan-not-ready") printBlockers(plan);
  } else if (outcome.ok) {
    console.log(`训练完成，适配器清单：${outcome.output}`);
    console.log(`  ${outcome.manifest.artifacts.length} 个权重文件，数据集 sha256 ${outcome.manifest.datasetSha256}`);
  } else {
    console.log(`训练失败（退出码 ${outcome.code}），没有写适配器清单。`);
    console.log(outcome.output.split("\n").slice(-10).join("\n"));
  }
  if (!outcome.started || (outcome.started && !outcome.ok)) process.exitCode = 1;
}

async function main(): Promise<void> {
  const parsed = parseAdapterArgs(process.argv.slice(2));
  if (!parsed.ok) {
    if (parsed.error === "missing-command" || parsed.error === "unknown-command") {
      console.log(USAGE);
    }
    fail(`参数不对：${parsed.error}${parsed.detail ? `（${parsed.detail}）` : ""}`);
  }
  const args = parsed.args;
  if (args.help) {
    console.log(USAGE);
    return;
  }
  switch (args.command) {
    case "status":
      await commandStatus(args);
      return;
    case "plan":
      await commandPlan(args);
      return;
    case "export":
      await commandExport(args);
      return;
    case "train":
      await commandTrain(args);
      return;
  }
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
