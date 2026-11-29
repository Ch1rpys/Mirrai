#!/usr/bin/env python3
"""Train a PEFT LoRA adapter for the non-Apple local-adapter route (B9.1).

The Node side (`server/adapter/`) prepares `train.jsonl` plus a version 1
JSON config and spawns this file as `python train_peft.py --config <path>`.
Everything this script prints on stdout is one JSON object per line, so the
parent can follow progress and detect success without parsing prose. stderr
is reserved for the machine-readable error line and the normal traceback.

Why PEFT instead of llama.cpp: upstream `llama.cpp` removed its finetune
example and Windows/Linux machines cannot use MLX, so the device-agnostic
route is torch + transformers + peft. This script is only dispatched after
the user approves that direction; it never downloads anything itself, the
base model path must already point at a local HF model directory.

Dataset contract
----------------
`<datasetDir>/train.jsonl`, one JSON object per line:

    {"messages": [
        {"role": "system", "content": "..."},
        {"role": "user", "content": "..."},
        {"role": "assistant", "content": "..."}
    ]}

The last message is always the persona's assistant completion. The prompt
is rendered from every message before it with the tokenizer's chat template
and generation prompt; prompt tokens are masked with -100 and only the
completion tokens are trained on. Malformed or empty lines are counted and
skipped. Sequences longer than `maxSeqLength` are truncated, keeping the
completion when possible.

Output
------
At the end the LoRA adapter (weights + adapter config), the tokenizer and
`training_summary.json` are written under `outputDir`. The summary holds
counts, the config echo, versions and timestamps, never record text; no
record text is written anywhere else by this script.

This file is Python 3.10+ compatible and uses stdlib plus
torch/transformers/peft only (accelerate is imported by transformers when
available; we do not require it ourselves).
"""

import argparse
import json
import math
import os
import random
import sys

# A packaged runtime keeps its packages outside the interpreter's own
# site-packages (so a GPU layer can shadow the CPU one); when the launcher
# only passes MIRRAI_ADAPTER_RUNTIME, make those layers importable here too.
_runtime_root = os.environ.get("MIRRAI_ADAPTER_RUNTIME")
if _runtime_root:
    for _layer in ("site-gpu", "site"):
        _layer_path = os.path.join(_runtime_root, _layer)
        if os.path.isdir(_layer_path) and _layer_path not in sys.path:
            sys.path.insert(0, _layer_path)
import time
import traceback
from datetime import datetime, timezone

CONFIG_VERSION = 1
EXIT_OK = 0
EXIT_ERROR = 1
EXIT_INTERRUPTED = 130

# The same modules for every causal LM PEFT recipe; the Node side does not
# pass a target-module list, this is the documented contract.
TARGET_MODULES = [
    "q_proj",
    "k_proj",
    "v_proj",
    "o_proj",
    "gate_proj",
    "up_proj",
    "down_proj",
]


class ConfigError(ValueError):
    """A config or dataset problem that the caller can fix."""


# ---------------------------------------------------------------------------
# JSON-line output helpers
# ---------------------------------------------------------------------------

def emit(payload, stream=None):
    """Print one JSON object as a line, flushed (the parent tails this)."""
    target = sys.stdout if stream is None else stream
    print(json.dumps(payload, ensure_ascii=False), file=target, flush=True)


def emit_log(message):
    emit({"type": "log", "message": str(message)})


def emit_error(message):
    emit({"type": "error", "message": str(message)}, sys.stderr)


# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

def _now_iso():
    return datetime.now(timezone.utc).isoformat()


def _dtype_name(dtype):
    return str(dtype).replace("torch.", "")


def load_train_config(path):
    """Reads and validates the version 1 training config.

    Paths are resolved to absolute paths here so later code does not depend
    on the parent's working directory. Numbers are clamped to safe floors;
    the Node side is the source of truth for the values, this is a guard.
    """
    if not isinstance(path, str) or not path.strip():
        raise ConfigError("missing --config path")
    config_path = os.path.abspath(os.path.expanduser(path.strip()))
    if not os.path.isfile(config_path):
        raise ConfigError("config file not found: %s" % config_path)
    try:
        with open(config_path, "r", encoding="utf-8") as handle:
            raw = json.load(handle)
    except OSError as exc:
        raise ConfigError("could not read config file: %s" % exc)
    except ValueError as exc:
        raise ConfigError("config file is not valid JSON: %s" % exc)

    if not isinstance(raw, dict):
        raise ConfigError("config must be a JSON object")
    try:
        version = int(raw.get("version", 0))
    except (TypeError, ValueError):
        raise ConfigError("config version must be an integer")
    if version != CONFIG_VERSION:
        raise ConfigError(
            "unsupported config version %r (this trainer expects %d)"
            % (raw.get("version"), CONFIG_VERSION)
        )

    def absolute_path(key):
        value = raw.get(key)
        if not isinstance(value, str) or not value.strip():
            raise ConfigError("config value %r must be a non-empty path" % key)
        return os.path.abspath(os.path.expanduser(value.strip()))

    def integer(key, default, minimum):
        value = raw.get(key, default)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ConfigError("config value %r must be a number" % key)
        result = int(value)
        if result < minimum:
            raise ConfigError(
                "config value %r must be >= %d (got %r)" % (key, minimum, value)
            )
        return result

    def number(key, default, minimum):
        value = raw.get(key, default)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ConfigError("config value %r must be a number" % key)
        result = float(value)
        if not math.isfinite(result) or result < minimum:
            raise ConfigError(
                "config value %r must be a finite number >= %s (got %r)"
                % (key, minimum, value)
            )
        return result

    base_model = absolute_path("baseModel")
    dataset_dir = absolute_path("datasetDir")
    output_dir = absolute_path("outputDir")
    train_file = os.path.join(dataset_dir, "train.jsonl")
    if not os.path.isdir(base_model):
        raise ConfigError("baseModel is not a directory: %s" % base_model)
    if not os.path.isfile(train_file):
        raise ConfigError("dataset file not found: %s" % train_file)

    epochs = integer("epochs", 3, 1)
    batch_size = integer("batchSize", 2, 1)
    max_steps = integer("maxSteps", 400, 1)
    max_seq_length = integer("maxSeqLength", 2048, 1)
    seed = integer("seed", 7, 0)
    learning_rate = number("learningRate", 0.0001, 0.0)
    if not learning_rate:
        raise ConfigError("config value 'learningRate' must be > 0")

    device = raw.get("device", "auto")
    if not isinstance(device, str) or not device.strip():
        raise ConfigError("config value 'device' must be a string")
    dtype = raw.get("dtype", "auto")
    if not isinstance(dtype, str) or not dtype.strip():
        raise ConfigError("config value 'dtype' must be a string")

    # QLoRA: the base model is loaded in 4-bit and stays frozen; only the LoRA
    # parameters train. The default is on — the app asks for it explicitly,
    # and the CPU backend of bitsandbytes supports 4-bit training too. A
    # config may set loadIn4bit=false only for a deliberate full-precision
    # debugging run.
    quantization_raw = raw.get("quantization", {})
    if quantization_raw is None:
        quantization_raw = {}
    if not isinstance(quantization_raw, dict):
        raise ConfigError("config value 'quantization' must be an object")

    def quant_bool(key, default):
        value = quantization_raw.get(key, default)
        if not isinstance(value, bool):
            raise ConfigError("config value 'quantization.%s' must be a boolean" % key)
        return value

    load_in_4bit = quant_bool("loadIn4bit", True)
    quant_type = quantization_raw.get("quantType", "nf4")
    if quant_type not in ("nf4", "fp4"):
        raise ConfigError("config value 'quantization.quantType' must be nf4 or fp4")
    double_quant = quant_bool("doubleQuant", True)
    compute_dtype = quantization_raw.get("computeDtype", "auto")
    if compute_dtype not in ("auto", "bfloat16", "float16", "float32"):
        raise ConfigError(
            "config value 'quantization.computeDtype' must be auto, bfloat16, float16 or float32"
        )

    lora_raw = raw.get("lora", {})
    if lora_raw is None:
        lora_raw = {}
    if not isinstance(lora_raw, dict):
        raise ConfigError("config value 'lora' must be an object")
    lora = {
        # Defaults are the documented LoRA shape; a present key must be a
        # number within its floor. Keep these reads on lora_raw, not on the
        # top-level config.
        "r": _int_value(lora_raw, "r", 1) if "r" in lora_raw else 16,
        "alpha": _number_value(lora_raw, "alpha", 1.0) if "alpha" in lora_raw else 32.0,
        "dropout": (
            _number_value(lora_raw, "dropout", 0.0)
            if "dropout" in lora_raw
            else 0.05
        ),
    }
    if lora["dropout"] > 1.0:
        raise ConfigError("lora.dropout must be <= 1.0")

    gradient_checkpointing = raw.get("gradientCheckpointing", None)
    if gradient_checkpointing is not None and not isinstance(
        gradient_checkpointing, bool
    ):
        raise ConfigError("config value 'gradientCheckpointing' must be a boolean")

    return {
        "configPath": config_path,
        "baseModel": base_model,
        "datasetDir": dataset_dir,
        "trainFile": train_file,
        "outputDir": output_dir,
        "epochs": epochs,
        "batchSize": batch_size,
        "maxSteps": max_steps,
        "maxSeqLength": max_seq_length,
        "learningRate": learning_rate,
        "seed": seed,
        "device": device,
        "dtype": dtype,
        "lora": lora,
        "gradientCheckpointing": gradient_checkpointing,
        "quantization": {
            "loadIn4bit": load_in_4bit,
            "quantType": quant_type,
            "doubleQuant": double_quant,
            "computeDtype": compute_dtype,
        },
    }


def _int_value(obj, key, minimum):
    value = obj.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ConfigError("config value 'lora.%s' must be a number" % key)
    result = int(value)
    if result < minimum:
        raise ConfigError("config value 'lora.%s' must be >= %d" % (key, minimum))
    return result


def _number_value(obj, key, minimum):
    value = obj.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ConfigError("config value 'lora.%s' must be a number" % key)
    result = float(value)
    if not math.isfinite(result) or result < minimum:
        raise ConfigError(
            "config value 'lora.%s' must be a finite number >= %s" % (key, minimum)
        )
    return result


# ---------------------------------------------------------------------------
# Device and dtype
# ---------------------------------------------------------------------------

def resolve_device(torch, requested):
    """Resolves `auto` to cuda, then mps, then cpu; validates explicit values."""
    value = (requested or "auto").strip().lower()
    if value == "auto":
        if torch.cuda.is_available():
            return "cuda"
        mps = getattr(torch.backends, "mps", None)
        if mps is not None and mps.is_available():
            return "mps"
        return "cpu"
    if value == "cuda" or value.startswith("cuda:"):
        if not torch.cuda.is_available():
            raise ConfigError("device %r requested but CUDA is not available" % value)
        return value
    if value == "mps":
        mps = getattr(torch.backends, "mps", None)
        if mps is None or not mps.is_available():
            raise ConfigError("device %r requested but MPS is not available" % value)
        return "mps"
    if value == "cpu":
        return "cpu"
    raise ConfigError("unsupported device %r (use auto/cpu/mps/cuda[:N])" % requested)


def _cuda_bf16_supported(torch):
    """True when the CUDA device can run bf16; old torch lacks the helper."""
    checker = getattr(torch.cuda, "is_bf16_supported", None)
    if not callable(checker):
        return False
    try:
        return bool(checker())
    except Exception:  # noqa: BLE001 - a probe must never abort training
        return False


def resolve_dtype(torch, requested, device):
    """Resolves the training dtype; auto keeps CPU/MPS in float32."""
    value = (requested or "auto").strip().lower()
    if value == "auto":
        if device.startswith("cuda"):
            if _cuda_bf16_supported(torch):
                return torch.bfloat16
            return torch.float16
        return torch.float32
    table = {
        "bf16": torch.bfloat16,
        "bfloat16": torch.bfloat16,
        "fp16": torch.float16,
        "float16": torch.float16,
        "fp32": torch.float32,
        "float32": torch.float32,
    }
    if value not in table:
        raise ConfigError(
            "unsupported dtype %r (use auto/bf16/float16/float32)" % requested
        )
    dtype = table[value]
    if (
        dtype is torch.bfloat16
        and device.startswith("cuda")
        and not _cuda_bf16_supported(torch)
    ):
        raise ConfigError("bf16 was requested but this CUDA device does not support it")
    return dtype




def resolve_quant_compute_dtype(torch, device, requested):
    """The dtype the dequantized 4-bit weights are multiplied in.

    CUDA prefers bf16 when the card supports it; CPU uses fp32 because the
    CPU backend of bitsandbytes does not implement every half-precision
    kernel. A config can pin one of them explicitly.
    """
    if requested == "bfloat16":
        return torch.bfloat16
    if requested == "float16":
        return torch.float16
    if requested == "float32":
        return torch.float32
    if device.startswith("cuda"):
        if _cuda_bf16_supported(torch):
            return torch.bfloat16
        return torch.float16
    return torch.float32
# ---------------------------------------------------------------------------
# Dataset
# ---------------------------------------------------------------------------

def _truncate_example(prompt_ids, completion_ids, max_seq_length):
    """Cuts an example to max_seq_length, keeping the completion first.

    Returns (input_ids, labels, truncated). Prompt tokens are dropped from
    the left (the nearest conversation turns survive), which keeps the
    context that matters for a reply. When the completion alone is too long
    the prompt is dropped and the completion keeps its first max tokens.
    """
    max_length = max(1, int(max_seq_length))
    completion = list(completion_ids)
    prompt = list(prompt_ids)
    if len(prompt) + len(completion) <= max_length:
        return prompt, [-100] * len(prompt) + completion, False
    if len(completion) >= max_length:
        completion = completion[:max_length]
        prompt = []
    else:
        keep_prompt = max_length - len(completion)
        prompt = prompt[-keep_prompt:] if keep_prompt > 0 else []
    return prompt, [-100] * len(prompt) + completion, True


def _parse_dataset_line(line):
    """Returns the parsed object or None for malformed/empty lines."""
    stripped = line.strip()
    if not stripped:
        return None
    try:
        value = json.loads(stripped)
    except ValueError:
        return None
    if not isinstance(value, dict):
        return None
    return value


def _chat_template(tokenizer, messages, add_generation_prompt):
    """Renders a chat prompt without the Qwen3 thinking preamble.

    Qwen3's template defaults to a thinking block, which would train the
    adapter to reproduce reasoning tokens we never want at inference. The
    keyword is unknown to older templates, so a TypeError falls back.
    """
    kwargs = {
        "tokenize": False,
        "add_generation_prompt": add_generation_prompt,
        "enable_thinking": False,
    }
    try:
        return tokenizer.apply_chat_template(messages, **kwargs)
    except TypeError:
        kwargs.pop("enable_thinking", None)
        return tokenizer.apply_chat_template(messages, **kwargs)


def build_examples(tokenizer, train_file, max_seq_length):
    """Reads train.jsonl into example dicts (token ids + masked labels)."""
    eos_token_id = tokenizer.eos_token_id
    if eos_token_id is None:
        raise ConfigError("tokenizer has no eos token; cannot train a completion")
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    if tokenizer.pad_token_id is None:
        raise ConfigError("tokenizer has neither a pad nor an eos token")

    examples = []
    total_lines = 0
    skipped_malformed = 0
    skipped_empty = 0
    truncated = 0

    with open(train_file, "r", encoding="utf-8", errors="replace") as handle:
        for line_number, line in enumerate(handle, start=1):
            total_lines += 1
            record = _parse_dataset_line(line)
            if record is None:
                skipped_malformed += 1
                continue
            messages = record.get("messages")
            if not isinstance(messages, list) or len(messages) < 2:
                skipped_malformed += 1
                continue
            valid = True
            for message in messages:
                if not isinstance(message, dict):
                    valid = False
                    break
                if message.get("role") not in ("system", "user", "assistant"):
                    valid = False
                    break
                if not isinstance(message.get("content"), str):
                    valid = False
                    break
            if not valid:
                skipped_malformed += 1
                continue
            if messages[-1].get("role") != "assistant":
                skipped_malformed += 1
                continue
            completion = messages[-1]["content"]
            if not completion.strip():
                skipped_empty += 1
                continue
            prompt_messages = messages[:-1]
            if not prompt_messages:
                skipped_malformed += 1
                continue
            try:
                prompt_text = _chat_template(tokenizer, prompt_messages, True)
            except Exception as exc:  # noqa: BLE001 - reported as a config error
                raise ConfigError(
                    "chat template failed on line %d: %s" % (line_number, exc)
                )
            if not isinstance(prompt_text, str) or not prompt_text:
                skipped_malformed += 1
                continue
            prompt_ids = list(tokenizer(prompt_text, add_special_tokens=False)["input_ids"])
            completion_ids = list(
                tokenizer(completion, add_special_tokens=False)["input_ids"]
            )
            if not completion_ids:
                skipped_empty += 1
                continue
            completion_ids.append(eos_token_id)
            input_ids, labels, was_truncated = _truncate_example(
                prompt_ids, completion_ids, max_seq_length
            )
            if was_truncated:
                truncated += 1
            if not input_ids:
                skipped_empty += 1
                continue
            examples.append({"input_ids": input_ids, "labels": labels})

    if not examples:
        raise ConfigError("no usable training examples in %s" % train_file)
    return examples, {
        "totalLines": total_lines,
        "skippedMalformed": skipped_malformed,
        "skippedEmpty": skipped_empty,
        "truncated": truncated,
        "examples": len(examples),
    }


def _pad_batch(chunk, pad_token_id):
    """Right-pads a batch and builds the attention mask and masked labels."""
    max_length = max(len(item["input_ids"]) for item in chunk)
    input_ids = []
    labels = []
    attention_mask = []
    for item in chunk:
        prompt_and_completion = list(item["input_ids"])
        item_labels = list(item["labels"])
        padding = max_length - len(prompt_and_completion)
        input_ids.append(prompt_and_completion + [pad_token_id] * padding)
        labels.append(item_labels + [-100] * padding)
        attention_mask.append([1] * len(prompt_and_completion) + [0] * padding)
    return {
        "input_ids": input_ids,
        "labels": labels,
        "attention_mask": attention_mask,
    }


def iter_train_batches(examples, batch_size, total_steps, seed, pad_token_id):
    """Yields exactly total_steps batches, shuffling deterministically."""
    size = max(1, int(batch_size))
    epoch = 0
    step = 0
    while step < total_steps:
        order = list(range(len(examples)))
        random.Random(seed + epoch).shuffle(order)
        for start in range(0, len(order), size):
            if step >= total_steps:
                return
            chunk = [examples[index] for index in order[start:start + size]]
            yield _pad_batch(chunk, pad_token_id)
            step += 1
        epoch += 1


def _learning_rate(base_lr, step, total_steps):
    """Linear warmup over the first 5%, then cosine decay to 0 at the end.

    The warmup is at least one step: a one-step run must still take a real
    learning-rate step instead of decaying straight to zero.
    """
    warmup = max(1, int(round(total_steps * 0.05)))
    if warmup and step <= warmup:
        return base_lr * float(step) / float(warmup)
    remaining = max(1, total_steps - warmup)
    progress = min(max(float(step - warmup) / float(remaining), 0.0), 1.0)
    return base_lr * 0.5 * (1.0 + math.cos(math.pi * progress))


# ---------------------------------------------------------------------------
# Training entry point
# ---------------------------------------------------------------------------

def run(config_path):
    """Does the whole job; heavy imports live here so errors are JSON lines."""
    import torch
    import transformers
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    import peft
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training

    started = time.time()
    started_at = _now_iso()
    cfg = load_train_config(config_path)
    device = resolve_device(torch, cfg["device"])
    dtype = resolve_dtype(torch, cfg["dtype"], device)
    emit_log(
        "starting training: device=%s dtype=%s"
        % (device, _dtype_name(dtype))
    )

    seed = cfg["seed"]
    random.seed(seed)
    torch.manual_seed(seed)
    if device.startswith("cuda"):
        torch.cuda.manual_seed_all(seed)

    emit_log("loading tokenizer from %s" % cfg["baseModel"])
    tokenizer = AutoTokenizer.from_pretrained(cfg["baseModel"])
    examples, stats = build_examples(tokenizer, cfg["trainFile"], cfg["maxSeqLength"])
    batch_size = max(1, cfg["batchSize"])
    steps_per_epoch = (len(examples) + batch_size - 1) // batch_size
    total_steps = min(cfg["maxSteps"], steps_per_epoch * max(1, cfg["epochs"]))
    total_steps = max(1, total_steps)
    emit_log(
        "dataset ready: examples=%d malformed=%d empty=%d truncated=%d "
        "batchSize=%d steps=%d"
        % (
            stats["examples"],
            stats["skippedMalformed"],
            stats["skippedEmpty"],
            stats["truncated"],
            batch_size,
            total_steps,
        )
    )

    quantization = cfg["quantization"]
    gradient_checkpointing = cfg["gradientCheckpointing"]
    if gradient_checkpointing is None:
        # QLoRA without checkpointing does not fit a small GPU; ordinary LoRA
        # only needs it on CUDA (where the activation cost is highest).
        gradient_checkpointing = quantization["loadIn4bit"] or device.startswith("cuda")

    emit_log("loading base model from %s" % cfg["baseModel"])
    if quantization["loadIn4bit"]:
        if device == "mps":
            raise ConfigError(
                "4-bit QLoRA on this machine runs through MLX; the PyTorch "
                "bitsandbytes backend does not support MPS."
            )
        try:
            import bitsandbytes  # noqa: F401 - the import is the capability check
        except Exception as exc:  # noqa: BLE001 - report the real import error
            raise ConfigError(
                "4-bit QLoRA needs the bitsandbytes package, which is not "
                "available for this interpreter: %s" % exc
            )
        compute_dtype = resolve_quant_compute_dtype(
            torch, device, quantization["computeDtype"]
        )
        emit_log(
            "4-bit QLoRA: quantType=%s doubleQuant=%s computeDtype=%s device=%s"
            % (
                quantization["quantType"],
                quantization["doubleQuant"],
                _dtype_name(compute_dtype),
                device,
            )
        )
        bnb_config = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type=quantization["quantType"],
            bnb_4bit_use_double_quant=quantization["doubleQuant"],
            bnb_4bit_compute_dtype=compute_dtype,
        )
        # device_map is how bitsandbytes places the quantized modules; a
        # plain .to(device) is not valid for a 4-bit model.
        model = AutoModelForCausalLM.from_pretrained(
            cfg["baseModel"],
            quantization_config=bnb_config,
            device_map={"": device},
            torch_dtype=compute_dtype,
        )
        model.config.use_cache = False
        model = prepare_model_for_kbit_training(
            model, use_gradient_checkpointing=bool(gradient_checkpointing)
        )
    else:
        model = AutoModelForCausalLM.from_pretrained(
            cfg["baseModel"], torch_dtype=dtype
        )
        model.to(device)
        model.config.use_cache = False
        if gradient_checkpointing:
            if hasattr(model, "gradient_checkpointing_enable"):
                model.gradient_checkpointing_enable()
            if hasattr(model, "enable_input_require_grads"):
                model.enable_input_require_grads()

    lora = cfg["lora"]
    lora_config = LoraConfig(
        task_type="CAUSAL_LM",
        r=int(lora["r"]),
        lora_alpha=lora["alpha"],
        lora_dropout=lora["dropout"],
        target_modules=list(TARGET_MODULES),
    )
    model = get_peft_model(model, lora_config)
    trainable = [parameter for parameter in model.parameters() if parameter.requires_grad]
    if not trainable:
        raise ConfigError("the LoRA wrapper produced no trainable parameters")
    trainable_count = sum(int(parameter.numel()) for parameter in trainable)
    emit_log(
        "LoRA ready: r=%d alpha=%s dropout=%s trainableParameters=%d"
        % (
            int(lora["r"]),
            lora["alpha"],
            lora["dropout"],
            trainable_count,
        )
    )

    optimizer = torch.optim.AdamW(trainable, lr=cfg["learningRate"])
    model.train()
    final_loss = None
    step = 0
    pad_token_id = tokenizer.pad_token_id

    for batch in iter_train_batches(
        examples, batch_size, total_steps, seed, pad_token_id
    ):
        step += 1
        input_ids = torch.tensor(batch["input_ids"], dtype=torch.long, device=device)
        attention_mask = torch.tensor(
            batch["attention_mask"], dtype=torch.long, device=device
        )
        labels = torch.tensor(batch["labels"], dtype=torch.long, device=device)
        current_lr = _learning_rate(cfg["learningRate"], step, total_steps)
        for group in optimizer.param_groups:
            group["lr"] = current_lr
        optimizer.zero_grad(set_to_none=True)
        outputs = model(
            input_ids=input_ids, attention_mask=attention_mask, labels=labels
        )
        loss = getattr(outputs, "loss", None)
        if loss is None:
            raise RuntimeError("the model returned no loss at step %d" % step)
        loss_value = float(loss.detach().to("cpu").item())
        if not math.isfinite(loss_value):
            raise RuntimeError("non-finite loss at step %d" % step)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(trainable, 1.0)
        optimizer.step()
        final_loss = loss_value
        emit(
            {
                "type": "progress",
                "stage": "train",
                "step": step,
                "total": total_steps,
                "loss": loss_value,
                "lr": current_lr,
                "seconds": round(time.time() - started, 3),
            }
        )

    # Nothing is written before this point: an interrupted run leaves no
    # half-written adapter directory behind.
    emit_log("training finished after %d steps; saving the adapter" % step)
    output_dir = cfg["outputDir"]
    os.makedirs(output_dir, exist_ok=True)
    model.eval()
    model.save_pretrained(output_dir)
    tokenizer.save_pretrained(output_dir)

    finished_at = _now_iso()
    summary = {
        "version": CONFIG_VERSION,
        "config": {
            "baseModel": cfg["baseModel"],
            "datasetDir": cfg["datasetDir"],
            "trainFile": cfg["trainFile"],
            "outputDir": cfg["outputDir"],
            "epochs": cfg["epochs"],
            "batchSize": cfg["batchSize"],
            "maxSteps": cfg["maxSteps"],
            "maxSeqLength": cfg["maxSeqLength"],
            "learningRate": cfg["learningRate"],
            "seed": cfg["seed"],
            "device": cfg["device"],
            "dtype": cfg["dtype"],
            "lora": cfg["lora"],
            "gradientCheckpointing": cfg["gradientCheckpointing"],
            "quantization": cfg["quantization"],
        },
        "quantization": cfg["quantization"],
        "steps": step,
        "finalLoss": final_loss,
        "device": device,
        "dtype": _dtype_name(dtype),
        "computeDtype": _dtype_name(resolve_quant_compute_dtype(torch, device, quantization["computeDtype"])) if quantization["loadIn4bit"] else _dtype_name(dtype),
        "examples": stats["examples"],
        "totalLines": stats["totalLines"],
        "skippedMalformed": stats["skippedMalformed"],
        "skippedEmpty": stats["skippedEmpty"],
        "truncated": stats["truncated"],
        "trainableParameters": trainable_count,
        "torchVersion": getattr(torch, "__version__", "unknown"),
        "transformersVersion": getattr(transformers, "__version__", "unknown"),
        "peftVersion": getattr(peft, "__version__", "unknown"),
        "startedAt": started_at,
        "finishedAt": finished_at,
    }
    with open(
        os.path.join(output_dir, "training_summary.json"), "w", encoding="utf-8"
    ) as handle:
        json.dump(summary, handle, ensure_ascii=False, indent=2)
        handle.write("\n")

    emit({"type": "done", "adapterDir": output_dir, "steps": step})
    return EXIT_OK


class JsonArgumentParser(argparse.ArgumentParser):
    """argparse that keeps the JSON-lines contract for CLI mistakes."""

    def error(self, message):
        emit_error("argument error: %s" % message)
        raise SystemExit(EXIT_ERROR)


def build_parser():
    parser = JsonArgumentParser(
        description=(
            "Train a PEFT LoRA adapter for the local adapter route (B9.1). "
            "Reads a version 1 JSON config and prints JSON lines."
        )
    )
    parser.add_argument(
        "--config",
        required=True,
        help="Path to the version 1 peft training config JSON.",
    )
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        return run(args.config)
    except KeyboardInterrupt:
        # No adapter files have been written at this point; report the
        # interruption in the same machine-readable shape as other failures.
        emit_error("interrupted")
        return EXIT_INTERRUPTED
    except Exception as exc:  # noqa: BLE001 - every failure must be a JSON line
        emit_error("%s: %s" % (type(exc).__name__, exc))
        traceback.print_exc(file=sys.stderr)
        return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
