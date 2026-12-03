"""Train a multi-head ONNX decision model for PhotoScout event vetting, category, and photo appeal."""

from __future__ import annotations

import argparse
import inspect
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
import torch
import torch.nn as nn
from onnxruntime.quantization import QuantType, quantize_dynamic
from sklearn.metrics import f1_score
from torch.utils.data import DataLoader, Dataset
from tqdm import tqdm
from transformers import AutoModel, AutoTokenizer

from common import ALL_CATEGORIES, NOT_EVENT_REASON_KEYS, PHOTO_APPEAL_LEVELS


class EventDataset(Dataset):
    """Dataset of JSONL records produced by export_dataset.py."""

    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows = rows

    def __len__(self) -> int:
        return len(self.rows)

    def __getitem__(self, idx: int) -> dict[str, Any]:
        return self.rows[idx]


class MultiHeadEventClassifier(nn.Module):
    """Mean-pooled transformer encoder with 4 linear decision heads."""

    def __init__(self, backbone_name: str, num_categories: int, num_reasons: int = 7, num_appeal: int = 5) -> None:
        super().__init__()
        self.encoder = AutoModel.from_pretrained(backbone_name)
        hidden_size = int(self.encoder.config.hidden_size)
        self.dropout = nn.Dropout(0.1)
        self.is_event_head = nn.Linear(hidden_size, 1)
        self.not_event_reason_head = nn.Linear(hidden_size, num_reasons)
        self.category_head = nn.Linear(hidden_size, num_categories)
        self.photo_appeal_head = nn.Linear(hidden_size, num_appeal)

    def forward(
        self, input_ids: torch.Tensor, attention_mask: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        outputs = self.encoder(input_ids=input_ids, attention_mask=attention_mask)
        token_embeddings = outputs.last_hidden_state
        mask = attention_mask.unsqueeze(-1).to(token_embeddings.dtype)
        summed = (token_embeddings * mask).sum(dim=1)
        counts = mask.sum(dim=1).clamp(min=1e-9)
        pooled = self.dropout(summed / counts)
        return (
            self.is_event_head(pooled),
            self.not_event_reason_head(pooled),
            self.category_head(pooled),
            self.photo_appeal_head(pooled),
        )


def _load_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def _make_collate_fn(tokenizer: Any, max_length: int):
    def collate(batch: list[dict[str, Any]]) -> dict[str, torch.Tensor]:
        texts = [item["text"] for item in batch]
        enc = tokenizer(
            texts,
            padding=True,
            truncation=True,
            max_length=max_length,
            return_tensors="pt",
        )
        return {
            "input_ids": enc["input_ids"],
            "attention_mask": enc["attention_mask"],
            "is_event": torch.tensor([float(item["is_event"]) for item in batch], dtype=torch.float32),
            "not_event_reason_id": torch.tensor([int(item["not_event_reason_id"]) for item in batch], dtype=torch.long),
            "category_id": torch.tensor([int(item["category_id"]) for item in batch], dtype=torch.long),
            "photo_appeal": torch.tensor([int(item["photo_appeal"]) for item in batch], dtype=torch.long),
            "weight": torch.tensor([float(item.get("weight", 1.0)) for item in batch], dtype=torch.float32),
        }

    return collate


def _masked_weighted_ce(
    logits: torch.Tensor,
    targets: torch.Tensor,
    weights: torch.Tensor,
    mask: torch.Tensor,
    ce_fn: nn.CrossEntropyLoss,
) -> torch.Tensor:
    if not bool(mask.any()):
        return logits.sum() * 0.0
    losses = ce_fn(logits[mask], targets[mask])
    w = weights[mask]
    return (losses * w).sum() / w.sum().clamp(min=1e-9)


def _evaluate(model: MultiHeadEventClassifier, loader: DataLoader | None, device: torch.device) -> dict[str, float]:
    if loader is None or len(loader.dataset) == 0:
        return {"isEventF1": 0.0, "categoryMacroF1": 0.0, "photoAppealMae": 0.0}

    model.eval()
    y_true_event: list[int] = []
    y_pred_event: list[int] = []
    y_true_cat: list[int] = []
    y_pred_cat: list[int] = []
    y_true_appeal: list[int] = []
    y_pred_appeal: list[int] = []

    with torch.no_grad():
        for batch in loader:
            input_ids = batch["input_ids"].to(device)
            attention_mask = batch["attention_mask"].to(device)
            ev_logits, _, cat_logits, app_logits = model(input_ids, attention_mask)

            ev_probs = torch.sigmoid(ev_logits.squeeze(-1)).cpu().numpy()
            ev_preds = (ev_probs >= 0.5).astype(int).tolist()
            ev_true = batch["is_event"].int().tolist()
            y_true_event.extend(ev_true)
            y_pred_event.extend(ev_preds)

            cat_preds = cat_logits.argmax(dim=-1).cpu().tolist()
            app_preds = app_logits.argmax(dim=-1).cpu().tolist()
            for idx, is_ev in enumerate(ev_true):
                if is_ev == 1:
                    y_true_cat.append(int(batch["category_id"][idx]))
                    y_pred_cat.append(int(cat_preds[idx]))
                    y_true_appeal.append(int(batch["photo_appeal"][idx]))
                    y_pred_appeal.append(int(app_preds[idx]))

    is_event_f1 = float(f1_score(y_true_event, y_pred_event, zero_division=0)) if y_true_event else 0.0
    cat_macro_f1 = float(f1_score(y_true_cat, y_pred_cat, average="macro", zero_division=0)) if y_true_cat else 0.0
    appeal_mae = float(np.mean(np.abs(np.array(y_true_appeal) - np.array(y_pred_appeal)))) if y_true_appeal else 0.0
    return {
        "isEventF1": round(is_event_f1, 4),
        "categoryMacroF1": round(cat_macro_f1, 4),
        "photoAppealMae": round(appeal_mae, 4),
    }


def _verify_onnx(
    onnx_path: Path,
    pt_outputs: tuple[np.ndarray, ...],
    sample_inputs: dict[str, np.ndarray],
    atol: float,
    label: str,
) -> None:
    session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    ort_outs = session.run(
        ["is_event_logits", "not_event_reason_logits", "category_logits", "photo_appeal_logits"],
        sample_inputs,
    )
    max_diffs = [float(np.max(np.abs(pt - ort_o))) for pt, ort_o in zip(pt_outputs, ort_outs)]
    print(f"[verify:{label}] max abs diffs vs PyTorch: {[round(d, 5) for d in max_diffs]}")
    for name, diff in zip(
        ["is_event_logits", "not_event_reason_logits", "category_logits", "photo_appeal_logits"],
        max_diffs,
    ):
        if diff > atol:
            raise RuntimeError(f"ONNX verification failed for {name} ({label}): diff={diff} > atol={atol}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Train and export PhotoScout multi-head ONNX event decision model.")
    parser.add_argument("--data-dir", default="../../data/models/datasets", help="Directory containing train.jsonl & val.jsonl")
    parser.add_argument("--out-dir", default="../../data/models/onnx/events-decision-v1", help="Model export directory")
    parser.add_argument("--model-id", default="events-decision-v1", help="Model identifier written to manifest.json")
    parser.add_argument("--backbone", default="sentence-transformers/all-MiniLM-L6-v2", help="HuggingFace encoder backbone")
    parser.add_argument("--epochs", type=int, default=6, help="Training epochs")
    parser.add_argument("--batch-size", type=int, default=16, help="Batch size")
    parser.add_argument("--max-length", type=int, default=256, help="Max token sequence length")
    parser.add_argument("--lr", type=float, default=3e-4, help="Learning rate")
    parser.add_argument(
        "--freeze-backbone",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="Freeze encoder backbone (default: True when train rows < 400, else False)",
    )
    parser.add_argument(
        "--quantize",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Quantize exported ONNX model to int8 (default: True)",
    )
    args = parser.parse_args()

    data_dir = Path(args.data_dir).resolve()
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    train_rows = _load_jsonl(data_dir / "train.jsonl")
    val_rows = _load_jsonl(data_dir / "val.jsonl")
    if not train_rows:
        raise SystemExit(f"No training rows found in {data_dir / 'train.jsonl'}. Run export_dataset.py first.")

    freeze_backbone = (len(train_rows) < 400) if args.freeze_backbone is None else args.freeze_backbone
    print(
        f"[train] rows: train={len(train_rows)}, val={len(val_rows)} | "
        f"backbone={args.backbone} | freeze_backbone={freeze_backbone} | quantize={args.quantize}"
    )

    device = torch.device("cpu")
    tokenizer = AutoTokenizer.from_pretrained(args.backbone)
    model = MultiHeadEventClassifier(
        backbone_name=args.backbone,
        num_categories=len(ALL_CATEGORIES),
        num_reasons=len(NOT_EVENT_REASON_KEYS),
        num_appeal=len(PHOTO_APPEAL_LEVELS),
    ).to(device)

    if freeze_backbone:
        for param in model.encoder.parameters():
            param.requires_grad = False

    collate_fn = _make_collate_fn(tokenizer, args.max_length)
    train_loader = DataLoader(EventDataset(train_rows), batch_size=args.batch_size, shuffle=True, collate_fn=collate_fn)
    val_loader = (
        DataLoader(EventDataset(val_rows), batch_size=args.batch_size, shuffle=False, collate_fn=collate_fn)
        if val_rows
        else None
    )

    trainable_params = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(trainable_params, lr=args.lr, weight_decay=0.01)
    bce_none = nn.BCEWithLogitsLoss(reduction="none")
    ce_none = nn.CrossEntropyLoss(reduction="none")

    for epoch in range(1, args.epochs + 1):
        model.train()
        total_loss = 0.0
        steps = 0
        for batch in tqdm(train_loader, desc=f"Epoch {epoch}/{args.epochs}", leave=False):
            input_ids = batch["input_ids"].to(device)
            attention_mask = batch["attention_mask"].to(device)
            is_event = batch["is_event"].to(device)
            reason_id = batch["not_event_reason_id"].to(device)
            category_id = batch["category_id"].to(device)
            photo_appeal = batch["photo_appeal"].to(device)
            weights = batch["weight"].to(device)

            optimizer.zero_grad()
            ev_logits, reason_logits, cat_logits, app_logits = model(input_ids, attention_mask)

            ev_losses = bce_none(ev_logits.squeeze(-1), is_event)
            ev_loss = (ev_losses * weights).sum() / weights.sum().clamp(min=1e-9)

            neg_mask = is_event < 0.5
            pos_mask = is_event >= 0.5

            reason_loss = _masked_weighted_ce(reason_logits, reason_id, weights, neg_mask, ce_none)
            cat_loss = _masked_weighted_ce(cat_logits, category_id, weights, pos_mask, ce_none)
            app_loss = _masked_weighted_ce(app_logits, photo_appeal, weights, pos_mask, ce_none)

            loss = ev_loss + reason_loss + cat_loss + app_loss
            loss.backward()
            torch.nn.utils.clip_grad_norm_(trainable_params, 1.0)
            optimizer.step()

            total_loss += float(loss.item())
            steps += 1

        metrics = _evaluate(model, val_loader, device)
        avg_loss = total_loss / max(1, steps)
        print(
            f"Epoch {epoch}/{args.epochs} | loss={avg_loss:.4f} | "
            f"isEventF1={metrics['isEventF1']:.4f} | "
            f"categoryMacroF1={metrics['categoryMacroF1']:.4f} | "
            f"photoAppealMae={metrics['photoAppealMae']:.4f}"
        )

    final_metrics = _evaluate(model, val_loader, device)

    # Save tokenizer
    tokenizer.save_pretrained(str(out_dir))

    # Export ONNX (opset 17, dynamic batch & seq axes)
    model.eval()
    sample_texts = [row["text"] for row in (val_rows[:2] if val_rows else train_rows[:2])]
    sample_enc = tokenizer(
        sample_texts,
        padding=True,
        truncation=True,
        max_length=args.max_length,
        return_tensors="pt",
    )
    sample_ids = sample_enc["input_ids"].to(device)
    sample_mask = sample_enc["attention_mask"].to(device)

    with torch.no_grad():
        pt_outs = tuple(t.cpu().numpy() for t in model(sample_ids, sample_mask))

    fp32_path = out_dir / "model.onnx"
    export_kwargs: dict[str, Any] = {
        "export_params": True,
        "opset_version": 17,
        "do_constant_folding": True,
        "input_names": ["input_ids", "attention_mask"],
        "output_names": [
            "is_event_logits",
            "not_event_reason_logits",
            "category_logits",
            "photo_appeal_logits",
        ],
        "dynamic_axes": {
            "input_ids": {0: "batch", 1: "seq"},
            "attention_mask": {0: "batch", 1: "seq"},
            "is_event_logits": {0: "batch"},
            "not_event_reason_logits": {0: "batch"},
            "category_logits": {0: "batch"},
            "photo_appeal_logits": {0: "batch"},
        },
    }
    if "dynamo" in inspect.signature(torch.onnx.export).parameters:
        export_kwargs["dynamo"] = False

    torch.onnx.export(model, (sample_ids, sample_mask), str(fp32_path), **export_kwargs)

    ort_inputs = {
        "input_ids": sample_ids.cpu().numpy().astype(np.int64),
        "attention_mask": sample_mask.cpu().numpy().astype(np.int64),
    }
    _verify_onnx(fp32_path, pt_outs, ort_inputs, atol=1e-3, label="fp32")

    model_file = "model.onnx"
    if args.quantize:
        int8_path = out_dir / "model.int8.onnx"
        quantize_dynamic(
            model_input=str(fp32_path),
            model_output=str(int8_path),
            weight_type=QuantType.QInt8,
        )
        _verify_onnx(int8_path, pt_outs, ort_inputs, atol=1.0, label="int8")
        fp32_path.unlink(missing_ok=True)
        data_sidecar = out_dir / "model.onnx.data"
        data_sidecar.unlink(missing_ok=True)
        model_file = "model.int8.onnx"

    manifest = {
        "id": args.model_id,
        "modelId": args.model_id,
        "version": "1.0.0",
        "modelFile": model_file,
        "tokenizerFile": "tokenizer.json",
        "tokenizerConfigFile": "tokenizer_config.json",
        "backbone": args.backbone,
        "baseModel": args.backbone,
        "maxLength": args.max_length,
        "opset": 17,
        "quantized": bool(args.quantize),
        "quantization": "int8" if args.quantize else "fp32",
        "freezeBackbone": bool(freeze_backbone),
        "inputNames": ["input_ids", "attention_mask"],
        "outputNames": {
            "isEvent": "is_event_logits",
            "notEventReason": "not_event_reason_logits",
            "category": "category_logits",
            "photoAppeal": "photo_appeal_logits",
        },
        "labels": {
            "notEventReason": NOT_EVENT_REASON_KEYS,
            "category": ALL_CATEGORIES,
            "photoAppealLevels": PHOTO_APPEAL_LEVELS,
        },
        "metrics": {
            **final_metrics,
            "trainRows": len(train_rows),
            "valRows": len(val_rows),
        },
        "sampleCount": len(train_rows) + len(val_rows),
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"[done] Exported {model_file}, tokenizer files, and manifest.json to {out_dir}")


if __name__ == "__main__":
    main()
