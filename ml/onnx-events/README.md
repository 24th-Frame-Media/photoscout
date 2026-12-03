# PhotoScout ONNX Events Toolkit

Isolated Python `uv` workspace for exporting PhotoScout event datasets, training a multi-head ONNX decision classifier (`is_event`, `not_event_reason`, `category`, `photo_appeal`), and benchmarking zero-shot GLiNER extraction.

## Setup

```bash
cd ml/onnx-events
uv sync
```

`pyproject.toml` configures the CPU-only PyTorch wheel index so `uv sync` avoids multi-gigabyte CUDA wheels.

## Usage

### 1. Export dataset from SQLite

```bash
uv run export_dataset.py --bootstrap-negatives
```

Reads `../../data/events/event-scout.db` (and `../../data/crawler/crawler.db` if present), applies label precedence (`gold` > `llm` teacher > scraped), and writes `train.jsonl`, `val.jsonl`, and `summary.json` to `../../data/models/datasets`.

### 2. Train & export quantized ONNX decision model

```bash
uv run train_decision.py
```

Trains `MultiHeadEventClassifier` on `sentence-transformers/all-MiniLM-L6-v2` (backbone frozen by default when `trainRows < 400`; override with `--no-freeze-backbone`), exports `opset 17` ONNX, dynamically quantizes to `model.int8.onnx`, verifies ONNX Runtime parity, and writes `manifest.json` + tokenizer files to `../../data/models/onnx/events-decision-v1`.

### 3. Benchmark GLiNER zero-shot extraction (optional)

```bash
uv run --extra gliner bench_gliner.py
```

Measures CPU `p50`/`p95` ms/event latency and compares extracted `venue`, `address`, and `price` fields against `event-scout.db`.
