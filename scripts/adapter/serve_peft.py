#!/usr/bin/env python3
"""Serve a PEFT LoRA adapter through an OpenAI-compatible HTTP API (B9.1).

This is the non-Apple local inference route. The Node client
(`server/adapter/local-provider.ts`) sends OpenAI-shaped requests to
`http://127.0.0.1:<port>/v1/chat/completions` with `model:
"default_model"`, so this server loads a local HF base model plus the
trained adapter directory and answers in the same shape.

It uses stdlib `http.server.ThreadingHTTPServer` only - no FastAPI/Flask.
Bind address is restricted to loopback (`127.0.0.1`, `::1`, `localhost`);
anything else is refused before the socket is created. Generation is
serialized with a lock because there is one GPU/CPU: concurrent requests
wait their turn rather than failing.

stdout gets one JSON object per line: a `ready` line when listening, and
one `request` line per HTTP request with the path, the duration and the
generated token count. Message content is never logged. Startup failures
print `{"type":"error", ...}` on stderr and exit 1.

Endpoints:
    GET  /health              -> {"status": "ok"}
    GET  /v1/models           -> OpenAI model list with id "default_model"
    POST /v1/chat/completions -> OpenAI chat completion, streaming optional

Only text content parts are accepted; image/audio parts are rejected with
a 400 OpenAI-style error.
"""

import argparse
import json
import os
import socket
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
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

MODEL_ID = "default_model"
LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost"}
MAX_BODY_BYTES = 2 * 1024 * 1024

# stdout is shared by the ready line and the per-request log lines; keep
# lines whole when requests run in parallel.
_EMIT_LOCK = threading.Lock()


class RequestError(Exception):
    """A client-visible request problem with its HTTP status."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = int(status)
        self.message = str(message)


def emit(payload, stream=None):
    """Print one JSON object as a line, flushed so the parent can parse it."""
    target = sys.stdout if stream is None else stream
    with _EMIT_LOCK:
        print(json.dumps(payload, ensure_ascii=False), file=target, flush=True)


def error_payload(message):
    """The OpenAI-style error envelope used for every non-2xx response."""
    return {"error": {"message": str(message), "type": "invalid_request_error"}}


# ---------------------------------------------------------------------------
# Device and dtype (inference)
# ---------------------------------------------------------------------------

def resolve_device(torch):
    """auto -> cuda, then mps, then cpu."""
    if torch.cuda.is_available():
        return "cuda"
    mps = getattr(torch.backends, "mps", None)
    if mps is not None and mps.is_available():
        return "mps"
    return "cpu"


def _cuda_bf16_supported(torch):
    """True when the CUDA device can run bf16; old torch lacks the helper."""
    checker = getattr(torch.cuda, "is_bf16_supported", None)
    if not callable(checker):
        return False
    try:
        return bool(checker())
    except Exception:  # noqa: BLE001 - a probe must never abort startup
        return False


def resolve_inference_dtype(torch, device):
    """bf16/fp16 on CUDA when supported, fp16 on MPS, fp32 on CPU."""
    if device.startswith("cuda"):
        if _cuda_bf16_supported(torch):
            return torch.bfloat16
        return torch.float16
    if device == "mps":
        return torch.float16
    return torch.float32


def render_chat_prompt(tokenizer, messages):
    """Renders a prompt without the Qwen3 thinking preamble.

    The adapter is trained without thinking (the training script does the
    same); the keyword is ignored by templates that do not use it.
    """
    kwargs = {
        "tokenize": False,
        "add_generation_prompt": True,
        "enable_thinking": False,
    }
    try:
        return tokenizer.apply_chat_template(messages, **kwargs)
    except TypeError:
        kwargs.pop("enable_thinking", None)
        return tokenizer.apply_chat_template(messages, **kwargs)


def resolve_quant_compute_dtype(torch, device):
    """The dtype the dequantized 4-bit weights are multiplied in.

    CUDA prefers bf16 when the card supports it; CPU uses fp32 because the CPU
    backend of bitsandbytes does not implement every half-precision kernel.
    """
    if device.startswith("cuda"):
        checker = getattr(torch.cuda, "is_bf16_supported", None)
        if callable(checker):
            try:
                if bool(checker()):
                    return torch.bfloat16
            except Exception:  # noqa: BLE001 - a probe must not abort startup
                pass
        return torch.float16
    return torch.float32


# ---------------------------------------------------------------------------
# JSON helpers
# ---------------------------------------------------------------------------

def _chunk(created, delta, finish_reason):
    """One OpenAI chat.completion.chunk object."""
    return {
        "id": "chatcmpl-local",
        "object": "chat.completion.chunk",
        "created": created,
        "model": MODEL_ID,
        "choices": [
            {"index": 0, "delta": delta, "finish_reason": finish_reason}
        ],
    }


def _content_text(message):
    """Returns the text of one message, rejecting non-text content parts."""
    if not isinstance(message, dict):
        raise RequestError(400, "every message must be a JSON object")
    role = message.get("role")
    if role not in ("system", "user", "assistant"):
        raise RequestError(400, "unsupported message role: %r" % (role,))
    content = message.get("content")
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        pieces = []
        for part in content:
            if not isinstance(part, dict):
                raise RequestError(400, "every content part must be a JSON object")
            if part.get("type") != "text":
                raise RequestError(
                    400, "only text content parts are supported by the local adapter"
                )
            value = part.get("text")
            if not isinstance(value, str):
                raise RequestError(400, "text content parts need a string 'text' field")
            pieces.append(value)
        text = "\n".join(pieces)
    else:
        raise RequestError(400, "message content must be a string or a list of parts")
    if not text.strip() and role != "assistant":
        raise RequestError(400, "message content must not be empty")
    return {"role": role, "content": text}


# ---------------------------------------------------------------------------
# HTTP handler
# ---------------------------------------------------------------------------

class AdapterRequestHandler(BaseHTTPRequestHandler):
    """The OpenAI-compatible surface. Model/tokenizer live on the server."""

    protocol_version = "HTTP/1.1"
    server_version = "MirraiPEFT/1.0"
    # Set to True before any response bytes are written so late failures
    # know they cannot send a second status line.
    _response_started = False

    def log_message(self, fmt, *args):
        # The default stderr access log would not be JSON; stay quiet and
        # use the structured request line instead.
        pass

    def do_GET(self):
        self._dispatch()

    def do_POST(self):
        self._dispatch()

    # -- dispatch ----------------------------------------------------------

    def _dispatch(self):
        started = time.time()
        path = ""
        tokens = 0
        try:
            path = urlsplit(self.path).path
            if path == "/health":
                if self.command != "GET":
                    raise RequestError(405, "method not allowed")
                self._send_json(200, {"status": "ok"})
            elif path == "/v1/models":
                if self.command != "GET":
                    raise RequestError(405, "method not allowed")
                self._send_json(
                    200,
                    {
                        "object": "list",
                        "data": [
                            {
                                "id": MODEL_ID,
                                "object": "model",
                                "created": 0,
                                "owned_by": "mirrai",
                            }
                        ],
                    },
                )
            elif path == "/v1/chat/completions":
                if self.command != "POST":
                    raise RequestError(405, "method not allowed")
                tokens = self._handle_chat_completions()
            else:
                raise RequestError(404, "not found: %s" % path)
        except RequestError as exc:
            self._safe_send_json(exc.status, error_payload(exc.message))
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Exception as exc:  # noqa: BLE001 - must become a JSON error
            traceback.print_exc(file=sys.stderr)
            self._safe_send_json(
                500, error_payload("internal error: %s" % exc)
            )
        finally:
            emit(
                {
                    "type": "request",
                    "path": path,
                    "seconds": round(time.time() - started, 3),
                    "tokens": int(tokens),
                }
            )

    # -- responses ---------------------------------------------------------

    def _send_json(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self._response_started = True
        self.close_connection = True
        self.wfile.write(data)
        self.wfile.flush()

    def _safe_send_json(self, status, payload):
        if getattr(self, "_response_started", False):
            # A streaming response already went out; the only honest
            # recovery is to close the connection.
            self.close_connection = True
            return
        try:
            self._send_json(status, payload)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def _write_raw_sse(self, line):
        """Writes one raw SSE line; returns False when the client vanished."""
        try:
            self.wfile.write(line.encode("utf-8"))
            self.wfile.flush()
            return True
        except (BrokenPipeError, ConnectionResetError, OSError):
            self.close_connection = True
            return False

    def _write_sse(self, payload):
        return self._write_raw_sse(
            "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"
        )

    # -- request parsing ---------------------------------------------------

    def _read_json_body(self):
        header = self.headers.get("Content-Length")
        if header is None:
            raise RequestError(400, "missing Content-Length header")
        try:
            length = int(header)
        except (TypeError, ValueError):
            raise RequestError(400, "invalid Content-Length header")
        if length <= 0:
            raise RequestError(400, "request body is empty")
        if length > MAX_BODY_BYTES:
            raise RequestError(413, "request body is too large")
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise RequestError(400, "request body is not valid JSON")
        if not isinstance(body, dict):
            raise RequestError(400, "request body must be a JSON object")
        return body

    def _normalize_messages(self, body):
        messages = body.get("messages")
        if not isinstance(messages, list) or not messages:
            raise RequestError(400, "messages must be a non-empty list")
        return [_content_text(message) for message in messages]

    def _number_field(self, body, key, default, minimum, maximum=None):
        value = body.get(key, default)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise RequestError(400, "%s must be a number" % key)
        result = float(value)
        if result != result or result in (float("inf"), float("-inf")):
            raise RequestError(400, "%s must be finite" % key)
        if result < minimum:
            raise RequestError(400, "%s must be >= %s" % (key, minimum))
        if maximum is not None and result > maximum:
            raise RequestError(400, "%s must be <= %s" % (key, maximum))
        return result

    def _generation_settings(self, body):
        temperature = self._number_field(body, "temperature", 1.0, 0.0)
        top_p = self._number_field(body, "top_p", 1.0, 0.0, 1.0)
        do_sample = temperature > 0.0
        if do_sample and top_p <= 0.0:
            raise RequestError(400, "top_p must be > 0 when sampling")
        raw_max = body.get("max_tokens", None)
        if raw_max is None:
            requested = int(self.server.default_max_new_tokens)
        else:
            if isinstance(raw_max, bool) or not isinstance(raw_max, (int, float)):
                raise RequestError(400, "max_tokens must be a number")
            requested = int(raw_max)
            if requested < 1:
                raise RequestError(400, "max_tokens must be >= 1")
        max_new_tokens = min(requested, int(self.server.default_max_new_tokens))
        stream = body.get("stream", False)
        if not isinstance(stream, bool):
            raise RequestError(400, "stream must be a boolean")
        return {
            "temperature": temperature,
            "top_p": top_p,
            "do_sample": do_sample,
            "max_new_tokens": max_new_tokens,
            "stream": stream,
        }

    # -- chat completions --------------------------------------------------

    def _handle_chat_completions(self):
        body = self._read_json_body()
        messages = self._normalize_messages(body)
        settings = self._generation_settings(body)
        tokenizer = self.server.tokenizer
        try:
            prompt_text = render_chat_prompt(tokenizer, messages)
        except Exception as exc:  # noqa: BLE001 - client-visible 400
            raise RequestError(400, "could not render the chat template: %s" % exc)
        if not isinstance(prompt_text, str) or not prompt_text.strip():
            raise RequestError(400, "the rendered prompt is empty")
        encoded = tokenizer(prompt_text, return_tensors="pt", add_special_tokens=False)
        device = self.server.device
        inputs = {}
        for key, value in encoded.items():
            inputs[key] = value.to(device)
        prompt_tokens = int(inputs["input_ids"].shape[1])
        if prompt_tokens < 1:
            raise RequestError(400, "the rendered prompt is empty")
        gen_kwargs = {
            "max_new_tokens": settings["max_new_tokens"],
            "do_sample": settings["do_sample"],
            "pad_token_id": tokenizer.pad_token_id,
            "eos_token_id": tokenizer.eos_token_id,
        }
        if settings["do_sample"]:
            gen_kwargs["temperature"] = settings["temperature"]
            gen_kwargs["top_p"] = settings["top_p"]
        if settings["stream"]:
            return self._stream_completion(inputs, prompt_tokens, gen_kwargs)
        return self._complete(inputs, prompt_tokens, gen_kwargs)

    def _complete(self, inputs, prompt_tokens, gen_kwargs):
        with self.server.generation_lock:
            with self.server.torch.inference_mode():
                output = self.server.model.generate(**inputs, **gen_kwargs)
        generated = output[0][prompt_tokens:]
        completion_tokens = int(generated.shape[0])
        content = self.server.tokenizer.decode(
            generated, skip_special_tokens=True
        ).strip()
        payload = {
            "id": "chatcmpl-local",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": MODEL_ID,
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": content},
                    "finish_reason": "stop",
                }
            ],
            "usage": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": prompt_tokens + completion_tokens,
            },
        }
        self._send_json(200, payload)
        return completion_tokens

    def _stream_completion(self, inputs, prompt_tokens, gen_kwargs):
        streamer = self.server.streamer_class(
            self.server.tokenizer, skip_prompt=True, skip_special_tokens=True
        )
        outputs = {}
        errors = []

        def worker():
            try:
                with self.server.torch.inference_mode():
                    outputs["result"] = self.server.model.generate(
                        **inputs, **gen_kwargs, streamer=streamer
                    )
            except Exception as exc:  # noqa: BLE001 - surfaced after the loop
                errors.append(exc)
            finally:
                try:
                    streamer.end()
                except Exception:  # noqa: BLE001 - best effort
                    pass

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        self._response_started = True
        self.close_connection = True
        created = int(time.time())

        with self.server.generation_lock:
            thread = threading.Thread(target=worker, daemon=True)
            thread.start()
            try:
                self._write_sse(_chunk(created, {"role": "assistant"}, None))
                for piece in streamer:
                    if not piece:
                        continue
                    if not self._write_sse(
                        _chunk(created, {"content": piece}, None)
                    ):
                        break
                # Wait for the generation thread while still holding the
                # lock: a second request must not share the model with a
                # generation that is still unwinding.
                thread.join()
            finally:
                if thread.is_alive():
                    thread.join()

        if errors:
            # Headers already went out, so there is no status line left to
            # correct; close the stream without a fake [DONE].
            traceback.print_exception(
                type(errors[0]), errors[0], errors[0].__traceback__
            )
            return 0

        result = outputs.get("result")
        completion_tokens = 0
        finish_reason = "stop"
        if result is not None:
            completion_tokens = max(0, int(result.shape[1]) - prompt_tokens)
            if completion_tokens >= int(gen_kwargs["max_new_tokens"]):
                finish_reason = "length"
        self._write_sse(_chunk(created, {}, finish_reason))
        self._write_raw_sse("data: [DONE]\n\n")
        return completion_tokens


# ---------------------------------------------------------------------------
# Server
# ---------------------------------------------------------------------------

class LoopbackThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def _server_class(host):
    if ":" in host:
        # IPv6 loopback (::1) needs an AF_INET6 socket; ThreadingHTTPServer
        # defaults to AF_INET.
        class LoopbackThreadingHTTPServerV6(LoopbackThreadingHTTPServer):
            address_family = socket.AF_INET6

        return LoopbackThreadingHTTPServerV6
    return LoopbackThreadingHTTPServer


def _validate_args(args):
    host = (args.host or "").strip().lower()
    if host not in LOOPBACK_HOSTS:
        raise ValueError(
            "refusing to bind host %r; only %s are allowed"
            % (args.host, ", ".join(sorted(LOOPBACK_HOSTS)))
        )
    if args.port < 1 or args.port > 65535:
        raise ValueError("port must be between 1 and 65535")
    if args.max_new_tokens < 1:
        raise ValueError("max-new-tokens must be >= 1")
    model_dir = os.path.abspath(os.path.expanduser(args.model))
    adapter_dir = os.path.abspath(os.path.expanduser(args.adapter))
    if not os.path.isdir(model_dir):
        raise ValueError("model directory not found: %s" % model_dir)
    if not os.path.isdir(adapter_dir):
        raise ValueError("adapter directory not found: %s" % adapter_dir)
    return host, model_dir, adapter_dir


def run_server(args):
    """Loads the model, binds loopback and serves until interrupted."""
    import torch
    from transformers import (
        AutoModelForCausalLM,
        AutoTokenizer,
        TextIteratorStreamer,
    )
    from peft import PeftModel

    host, model_dir, adapter_dir = _validate_args(args)
    device = resolve_device(torch)
    dtype = resolve_inference_dtype(torch, device)
    tokenizer = AutoTokenizer.from_pretrained(model_dir)
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    if tokenizer.eos_token_id is None:
        raise ValueError("tokenizer has no eos token")
    load_in_4bit = bool(getattr(args, "load_in_4bit", True))
    if load_in_4bit:
        from transformers import BitsAndBytesConfig

        try:
            import bitsandbytes  # noqa: F401 - the capability check
        except Exception as exc:  # noqa: BLE001 - report the real import error
            raise ValueError(
                "4-bit inference needs the bitsandbytes package, which is not "
                "available for this interpreter: %s" % exc
            )
        compute_dtype = resolve_quant_compute_dtype(torch, device)
        bnb_config = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=compute_dtype,
        )
        base_model = AutoModelForCausalLM.from_pretrained(
            model_dir,
            quantization_config=bnb_config,
            device_map={"": device},
            torch_dtype=compute_dtype,
        )
        model = PeftModel.from_pretrained(base_model, adapter_dir)
        model.eval()
        model.config.use_cache = True
    else:
        base_model = AutoModelForCausalLM.from_pretrained(model_dir, torch_dtype=dtype)
        model = PeftModel.from_pretrained(base_model, adapter_dir)
        model.to(device)
        model.eval()
        model.config.use_cache = True

    server_class = _server_class(host)
    server = server_class((host, args.port), AdapterRequestHandler)
    server.model = model
    server.tokenizer = tokenizer
    server.torch = torch
    server.streamer_class = TextIteratorStreamer
    server.device = device
    server.generation_lock = threading.Lock()
    server.default_max_new_tokens = int(args.max_new_tokens)

    emit(
        {
            "type": "ready",
            "model": model_dir,
            "adapter": adapter_dir,
            "device": device,
            "fourBit": load_in_4bit,
            "port": args.port,
        }
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


class JsonArgumentParser(argparse.ArgumentParser):
    """argparse that keeps the JSON-lines contract for CLI mistakes."""

    def error(self, message):
        emit(
            {"type": "error", "message": "argument error: %s" % message},
            sys.stderr,
        )
        raise SystemExit(1)


def build_parser():
    parser = JsonArgumentParser(
        description=(
            "Serve a PEFT LoRA adapter with an OpenAI-compatible HTTP API "
            "on loopback only (B9.1)."
        )
    )
    parser.add_argument(
        "--model", required=True, help="Absolute path to the local HF base model dir."
    )
    parser.add_argument(
        "--adapter", required=True, help="Absolute path to the PEFT adapter dir."
    )
    parser.add_argument("--host", default="127.0.0.1", help="Loopback host to bind.")
    parser.add_argument("--port", type=int, default=8080, help="Port to bind.")
    parser.add_argument(
        "--max-new-tokens",
        type=int,
        default=512,
        help="Hard upper bound for generated tokens per request.",
    )
    parser.add_argument(
        "--no-4bit",
        dest="load_in_4bit",
        action="store_false",
        help=(
            "Load the base model in full precision. The app never uses this: "
            "the settings page and the training presets always ask for 4-bit; "
            "it exists only for debugging on a machine with more memory."
        ),
    )
    parser.set_defaults(load_in_4bit=True)
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        return run_server(args)
    except KeyboardInterrupt:
        emit({"type": "error", "message": "interrupted"}, sys.stderr)
        return 130
    except Exception as exc:  # noqa: BLE001 - startup failures are JSON lines
        emit(
            {"type": "error", "message": "%s: %s" % (type(exc).__name__, exc)},
            sys.stderr,
        )
        traceback.print_exc(file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
