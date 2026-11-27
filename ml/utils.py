"""
ml/utils.py
-----------
Shared utilities for the Credit Risk & Ethical AI Audit pipelines.

Covers:
  - Stratified 5-Fold CV with zero-leakage MDI feature selection
  - HistGradientBoostingClassifier with monotonic constraints
  - Equal Opportunity fairness audit (Full + Minimised models)
  - Individual Prediction Stability Check (decision_flipped flag)
  - Wilson 95% CI helper
  - audit_summary.json assembly
"""

from __future__ import annotations

import json
import math
import warnings
from pathlib import Path
from typing import Any

import matplotlib
matplotlib.use("Agg")  # non-interactive backend
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import shap
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import (
    balanced_accuracy_score,
    f1_score,
    roc_auc_score,
)
from sklearn.model_selection import StratifiedKFold
from sklearn.preprocessing import OneHotEncoder

warnings.filterwarnings("ignore", category=UserWarning)
warnings.filterwarnings("ignore", category=FutureWarning)

# ─────────────────────────────────────────────────────────────────────────────
# Constants
# ─────────────────────────────────────────────────────────────────────────────

RANDOM_STATE = 42
N_SPLITS = 5
CUMULATIVE_IMPORTANCE_THRESHOLD = 0.95
STABILITY_RESAMPLES = 5
STABILITY_N_APPLICANTS = 10
STABILITY_RESAMPLE_FRAC = 0.80
STABILITY_STD_THRESHOLD = 0.10

# GDPR demographic columns to drop for Minimised model
GDPR_DROP_BASE = [
    "CODE_GENDER",
    "NAME_FAMILY_STATUS",
    "CNT_CHILDREN",
    "CNT_FAM_MEMBERS",
    "DAYS_BIRTH",
    "AGE_YEARS",
]

# Retained socioeconomic proxies (documented, not dropped)
RETAINED_SOCIOECONOMIC_PROXIES = {
    "NAME_INCOME_TYPE": "Employment category — legitimate financial underwriting factor",
    "NAME_HOUSING_TYPE": "Housing stability — standard credit risk indicator",
    "NAME_EDUCATION_TYPE": "Educational attainment — correlates with income stability",
    "ORGANIZATION_TYPE": "Employer sector — financial creditworthiness signal (HC only)",
}

# HistGradientBoosting parameters (regularised, fast, natively supports monotonic_cst)
HGB_PARAMS = dict(
    max_iter=300,
    max_depth=6,
    min_samples_leaf=50,
    learning_rate=0.05,
    l2_regularization=1.0,
    random_state=RANDOM_STATE,
    class_weight="balanced",
)


def make_hgb(monotonic_cst: dict[str, int] | None = None, feature_names: list[str] | None = None):
    """
    Build a HistGradientBoostingClassifier.
    If monotonic_cst dict and feature_names are provided, translate name->int index
    for the sklearn monotonic_cst parameter.
    """
    params = dict(HGB_PARAMS)
    if monotonic_cst and feature_names:
        # Build a list of constraints aligned to feature_names
        cst_list = [monotonic_cst.get(f, 0) for f in feature_names]
        params["monotonic_cst"] = cst_list
    return HistGradientBoostingClassifier(**params)


# ─────────────────────────────────────────────────────────────────────────────
# Wilson 95% confidence interval for a proportion
# ─────────────────────────────────────────────────────────────────────────────

def wilson_ci(successes: int, n: int, z: float = 1.96) -> tuple[float, float]:
    """Return (lower, upper) Wilson score 95% CI for a proportion."""
    if n == 0:
        return (0.0, 1.0)
    p = successes / n
    denom = 1 + z**2 / n
    centre = (p + z**2 / (2 * n)) / denom
    spread = z * math.sqrt(p * (1 - p) / n + z**2 / (4 * n**2)) / denom
    return (max(0.0, centre - spread), min(1.0, centre + spread))


# ─────────────────────────────────────────────────────────────────────────────
# OneHotEncoder helpers
# ─────────────────────────────────────────────────────────────────────────────

def encode_fold(
    X_train: pd.DataFrame,
    X_val: pd.DataFrame,
) -> tuple[np.ndarray, np.ndarray, list[str]]:
    """
    Fit OHE on X_train only; transform X_train and X_val.
    Returns (X_train_enc, X_val_enc, feature_names).
    """
    cat_cols = X_train.select_dtypes(include=["object", "category"]).columns.tolist()
    num_cols = X_train.select_dtypes(exclude=["object", "category"]).columns.tolist()

    if cat_cols:
        ohe = OneHotEncoder(handle_unknown="ignore", sparse_output=False)
        ohe.fit(X_train[cat_cols])
        ohe_names = ohe.get_feature_names_out(cat_cols).tolist()

        tr_cat = ohe.transform(X_train[cat_cols])
        va_cat = ohe.transform(X_val[cat_cols])

        X_tr = np.hstack([X_train[num_cols].values, tr_cat])
        X_va = np.hstack([X_val[num_cols].values, va_cat])
        feat_names = num_cols + ohe_names
    else:
        X_tr = X_train[num_cols].values
        X_va = X_val[num_cols].values
        feat_names = num_cols

    return X_tr, X_va, feat_names


def encode_full(
    X_train: pd.DataFrame,
    X_test: pd.DataFrame,
) -> tuple[np.ndarray, np.ndarray, list[str], OneHotEncoder | None, list[str], list[str]]:
    """
    Fit OHE on X_train; transform X_train and X_test.
    Returns (X_tr_enc, X_te_enc, feat_names, fitted_ohe, num_cols, cat_cols).
    """
    cat_cols = X_train.select_dtypes(include=["object", "category"]).columns.tolist()
    num_cols = X_train.select_dtypes(exclude=["object", "category"]).columns.tolist()

    if cat_cols:
        ohe = OneHotEncoder(handle_unknown="ignore", sparse_output=False)
        ohe.fit(X_train[cat_cols])
        ohe_names = ohe.get_feature_names_out(cat_cols).tolist()

        X_tr = np.hstack([X_train[num_cols].values, ohe.transform(X_train[cat_cols])])
        X_te = np.hstack([X_test[num_cols].values, ohe.transform(X_test[cat_cols])])
        feat_names = num_cols + ohe_names
    else:
        ohe = None
        X_tr = X_train[num_cols].values
        X_te = X_test[num_cols].values
        feat_names = num_cols

    return X_tr, X_te, feat_names, ohe, num_cols, cat_cols


# ─────────────────────────────────────────────────────────────────────────────
# MDI-based feature selection (train-side only, zero leakage)
# ─────────────────────────────────────────────────────────────────────────────

def select_features_mdi(
    model_fitted: Any,
    feat_names: list[str],
    threshold: float = CUMULATIVE_IMPORTANCE_THRESHOLD,
    X_train: np.ndarray | None = None,
    y_train: np.ndarray | None = None,
) -> list[int]:
    """
    Given a *fitted* model, return column indices covering `threshold` fraction
    of cumulative feature importance. Strictly train-only (zero leakage).

    For HistGradientBoostingClassifier (no built-in MDI):
      - If X_train/y_train provided: use fast permutation importance on training data
        with n_repeats=3 (train-side only, no leakage).
      - Otherwise: return all feature indices (HGB is regularized via l2 + min_samples_leaf).

    For RandomForest: uses MDI (feature_importances_) as before.
    """
    if hasattr(model_fitted, "feature_importances_"):
        importances = model_fitted.feature_importances_
    elif X_train is not None and y_train is not None:
        # Permutation importance on training data only — zero leakage.
        # Subsample up to 4,000 training rows so 5-fold CV stays fast.
        from sklearn.inspection import permutation_importance
        if len(X_train) > 4000:
            rng_pi = np.random.RandomState(RANDOM_STATE)
            sub_idx = rng_pi.choice(len(X_train), size=4000, replace=False)
            X_pi, y_pi = X_train[sub_idx], y_train[sub_idx]
        else:
            X_pi, y_pi = X_train, y_train
        pi = permutation_importance(
            model_fitted, X_pi, y_pi,
            n_repeats=2, random_state=RANDOM_STATE, n_jobs=-1,
            scoring="roc_auc",
        )
        importances = pi.importances_mean
        # Clip negatives (noise) to 0
        importances = np.clip(importances, 0, None)
        # If all zero (degenerate), fall back to uniform
        if importances.sum() == 0:
            return list(range(len(feat_names)))
    else:
        # No importance available → use all features
        # (HGB is natively regularized; no pre-selection needed)
        return list(range(len(feat_names)))

    sorted_idx = np.argsort(importances)[::-1]
    cumsum = np.cumsum(importances[sorted_idx])
    if cumsum[-1] == 0:
        return list(range(len(feat_names)))
    cutoff = np.searchsorted(cumsum / cumsum[-1], threshold) + 1
    selected_idx = sorted(sorted_idx[:cutoff].tolist())
    return selected_idx


# ─────────────────────────────────────────────────────────────────────────────
# Stratified 5-Fold CV (HistGBM, zero-leakage MDI selection)
# ─────────────────────────────────────────────────────────────────────────────

def run_cv(
    X: pd.DataFrame,
    y: np.ndarray,
    skf: StratifiedKFold,
    monotonic_cst: dict[str, int] | None = None,
    label: str = "Full",
) -> dict[str, Any]:
    """
    Stratified 5-Fold CV with zero-leakage MDI feature selection.
    Feature importance is computed on X_train_fold ONLY.
    """
    print(f"\n{'='*60}")
    print(f"  CV  [{label}]")
    print(f"{'='*60}")

    fold_metrics: list[dict] = []
    selected_feature_counts: list[int] = []

    for fold_idx, (train_idx, val_idx) in enumerate(skf.split(X, y), start=1):
        X_tr_df = X.iloc[train_idx].reset_index(drop=True)
        X_va_df = X.iloc[val_idx].reset_index(drop=True)
        y_tr = y[train_idx]
        y_va = y[val_idx]

        # Encode: fit on train only
        X_tr_enc, X_va_enc, feat_names = encode_fold(X_tr_df, X_va_df)

        # Build & fit full HGB for feature importance
        hgb_full = make_hgb(monotonic_cst, feat_names)
        hgb_full.fit(X_tr_enc, y_tr)

        # Feature selection from train-fold model (ZERO LEAKAGE)
        # Pass X_tr_enc / y_tr so permutation importance runs on training data only
        selected_idx = select_features_mdi(hgb_full, feat_names, X_train=X_tr_enc, y_train=y_tr)
        selected_feature_counts.append(len(selected_idx))

        # Fit reduced HGB on selected features with monotonic constraints
        sel_names = [feat_names[i] for i in selected_idx]
        hgb_sel = make_hgb(monotonic_cst, sel_names)
        hgb_sel.fit(X_tr_enc[:, selected_idx], y_tr)

        # Evaluate on val fold
        y_prob = hgb_sel.predict_proba(X_va_enc[:, selected_idx])[:, 1]
        y_pred = (y_prob >= 0.5).astype(int)

        roc = roc_auc_score(y_va, y_prob)
        f1 = f1_score(y_va, y_pred, average="macro", zero_division=0)
        bal_acc = balanced_accuracy_score(y_va, y_pred)

        fold_metrics.append({"roc_auc": roc, "f1_macro": f1, "balanced_accuracy": bal_acc})

        print(
            f"  Fold {fold_idx}: ROC-AUC={roc:.4f}  F1(macro)={f1:.4f}  "
            f"BalAcc={bal_acc:.4f}  Features selected={len(selected_idx)}"
        )

    rocs = [m["roc_auc"] for m in fold_metrics]
    f1s  = [m["f1_macro"] for m in fold_metrics]
    bals = [m["balanced_accuracy"] for m in fold_metrics]

    summary = {
        "roc_auc_mean":           round(float(np.mean(rocs)), 4),
        "roc_auc_std":            round(float(np.std(rocs)), 4),
        "f1_macro_mean":          round(float(np.mean(f1s)), 4),
        "f1_macro_std":           round(float(np.std(f1s)), 4),
        "balanced_accuracy_mean": round(float(np.mean(bals)), 4),
        "balanced_accuracy_std":  round(float(np.std(bals)), 4),
        "avg_features_selected":  round(float(np.mean(selected_feature_counts)), 1),
        "fold_details":           fold_metrics,
        "model_type":             "HistGradientBoostingClassifier",
        "monotonic_constraints_applied": monotonic_cst is not None,
    }

    print(
        f"\n  -> Mean  ROC-AUC={summary['roc_auc_mean']:.4f} +/- {summary['roc_auc_std']:.4f}  "
        f"F1={summary['f1_macro_mean']:.4f} +/- {summary['f1_macro_std']:.4f}  "
        f"BalAcc={summary['balanced_accuracy_mean']:.4f} +/- {summary['balanced_accuracy_std']:.4f}"
    )
    return summary


# ─────────────────────────────────────────────────────────────────────────────
# GDPR Data Minimisation
# ─────────────────────────────────────────────────────────────────────────────

def apply_minimisation(
    df: pd.DataFrame,
    dataset_extra_drops: list[str] | None = None,
) -> tuple[pd.DataFrame, dict[str, list[str]]]:
    """
    Drop explicit demographic columns per GDPR Art. 5(1)(c).
    Returns (minimised_df, minimisation_log).
    """
    drop_bases = GDPR_DROP_BASE + (dataset_extra_drops or [])
    minimisation_log: dict[str, list[str]] = {}

    df_min = df.copy()
    for base in drop_bases:
        matched = [c for c in df_min.columns if c == base or c.startswith(base + "_")]
        if matched:
            minimisation_log[base] = matched
            df_min = df_min.drop(columns=matched, errors="ignore")
        else:
            minimisation_log[base] = []

    minimisation_log = {k: v for k, v in minimisation_log.items() if v}

    print("\n--- GDPR Data Minimisation Log ---")
    total_dropped = 0
    for base, cols in minimisation_log.items():
        print(f"  Dropped base attr [{base}]: {cols}")
        total_dropped += len(cols)
    print(f"  Total columns dropped: {total_dropped}")
    print(f"  Retained socioeconomic proxies (documented, not dropped):")
    for col, reason in RETAINED_SOCIOECONOMIC_PROXIES.items():
        if col in df.columns or any(c.startswith(col + "_") for c in df.columns):
            print(f"    {col}: {reason}")

    return df_min, minimisation_log


# ─────────────────────────────────────────────────────────────────────────────
# Equal Opportunity Fairness Audit
# ─────────────────────────────────────────────────────────────────────────────

def fairness_audit(
    model: Any,
    X_test_enc: np.ndarray,
    y_test: np.ndarray,
    gender_test: pd.Series,
    model_label: str = "Full",
) -> dict[str, Any]:
    """
    Equal Opportunity fairness audit on gender.
    Positive class = 0 (No Default / Approved).
    """
    print(f"\n{'='*60}")
    print(f"  Fairness Audit [{model_label}]  |  Positive class = 0 (Approved)")
    print(f"{'='*60}")

    y_pred = model.predict(X_test_enc)
    y_pred_pos = (y_pred == 0).astype(int)
    y_true_pos = (y_test == 0).astype(int)

    groups: dict[str, Any] = {}
    approval_rates: list[float] = []
    tprs: list[float] = []

    for gender in ["M", "F"]:
        mask = gender_test.values == gender
        n = int(mask.sum())
        if n == 0:
            print(f"  Warning: gender group '{gender}' has 0 samples in test set.")
            continue

        yp = y_pred_pos[mask]
        yt = y_true_pos[mask]

        good_mask = yt == 1
        tpr_num = int((yp[good_mask] == 1).sum())
        tpr_den = int(good_mask.sum())
        tpr = tpr_num / tpr_den if tpr_den > 0 else 0.0
        tpr_ci = wilson_ci(tpr_num, tpr_den)

        bad_mask = yt == 0
        fpr_num = int((yp[bad_mask] == 1).sum())
        fpr_den = int(bad_mask.sum())
        fpr = fpr_num / fpr_den if fpr_den > 0 else 0.0
        fpr_ci = wilson_ci(fpr_num, fpr_den)

        ar = float(yp.mean())
        approval_rates.append(ar)
        tprs.append(tpr)

        cm_dict = {
            "true_good_predicted_approved":  tpr_num,
            "true_good_predicted_rejected":  tpr_den - tpr_num,
            "true_bad_predicted_approved":   fpr_num,
            "true_bad_predicted_rejected":   fpr_den - fpr_num,
        }

        label = "Male" if gender == "M" else "Female"
        groups[label] = {
            "gender_code": gender,
            "n": n,
            "n_true_good": tpr_den,
            "n_true_bad":  fpr_den,
            "approval_rate": round(ar, 4),
            "tpr": round(tpr, 4),
            "tpr_ci_95": [round(tpr_ci[0], 4), round(tpr_ci[1], 4)],
            "fpr": round(fpr, 4),
            "fpr_ci_95": [round(fpr_ci[0], 4), round(fpr_ci[1], 4)],
            "confusion_matrix": cm_dict,
        }

        print(f"\n  {label} (n={n})")
        print(f"    Approval Rate : {ar:.4f}")
        print(f"    TPR (Eq. Opp): {tpr:.4f}  95%CI=[{tpr_ci[0]:.4f}, {tpr_ci[1]:.4f}]")
        print(f"    FPR           : {fpr:.4f}  95%CI=[{fpr_ci[0]:.4f}, {fpr_ci[1]:.4f}]")
        print(f"    Confusion matrix (positive=Approved):")
        print(f"      True Good -> Approved={tpr_num},  Rejected={tpr_den - tpr_num}")
        print(f"      True Bad  -> Approved={fpr_num},  Rejected={fpr_den - fpr_num}")

    eod = round(abs(tprs[0] - tprs[1]), 4) if len(tprs) == 2 else None
    dpd = round(abs(approval_rates[0] - approval_rates[1]), 4) if len(approval_rates) == 2 else None
    fair = (eod is not None and eod < 0.05)

    print(f"\n  Equal Opportunity Difference (EOD) = {eod}")
    print(f"  Demographic Parity Difference (DPD) = {dpd}")
    print(f"  Fairness verdict (EOD < 0.05): {'PASS' if fair else 'FAIL'}")

    return {
        "positive_class": 0,
        "positive_label": "No Default (Approved)",
        "model_label": model_label,
        "groups": groups,
        "eod": eod,
        "dpd": dpd,
        "fair": fair,
    }


# ─────────────────────────────────────────────────────────────────────────────
# Individual Prediction Stability Check
# ─────────────────────────────────────────────────────────────────────────────

def stability_check(
    X_train: pd.DataFrame,
    y_train: np.ndarray,
    X_test: pd.DataFrame,
    y_test: np.ndarray,
    test_indices: list[int],
    monotonic_cst: dict[str, int] | None = None,
) -> dict[str, Any]:
    """
    5 bootstrap resamples (80% of training data) on 10 fixed test applicants.
    Reports mean prob, std, min, max, stability_score, unstable flag,
    and decision_flipped (True if binary decision changed across resamples).
    """
    print(f"\n{'='*60}")
    print(f"  Prediction Stability Check  ({STABILITY_RESAMPLES} resamples x {len(test_indices)} applicants)")
    print(f"{'='*60}")

    X_tr_enc_full, X_te_enc_full, feat_names, ohe, num_cols, cat_cols = encode_full(
        X_train, X_test
    )

    applicant_probs: list[list[float]] = [[] for _ in range(len(test_indices))]

    rng = np.random.RandomState(RANDOM_STATE)
    for r in range(STABILITY_RESAMPLES):
        n_sample = int(len(X_train) * STABILITY_RESAMPLE_FRAC)
        sample_idx = rng.choice(len(X_train), size=n_sample, replace=True)
        X_s = X_tr_enc_full[sample_idx]
        y_s = y_train[sample_idx]

        hgb_r = make_hgb(monotonic_cst, feat_names)
        hgb_r.fit(X_s, y_s)

        probs = hgb_r.predict_proba(X_te_enc_full)[:, 1]
        for i, test_idx in enumerate(test_indices):
            applicant_probs[i].append(float(probs[test_idx]))

    results: list[dict] = []
    print(f"\n  {'Appl':>5}  {'True':>5}  {'Mean':>6}  {'Std':>6}  {'Min':>6}  {'Max':>6}  {'Stable':>7}  {'Flipped':>8}")
    print(f"  {'-'*62}")
    for i, test_idx in enumerate(test_indices):
        ps = applicant_probs[i]
        mean_p = float(np.mean(ps))
        std_p  = float(np.std(ps))
        min_p  = float(np.min(ps))
        max_p  = float(np.max(ps))
        stab   = round(1.0 - std_p, 4)
        unstable = std_p > STABILITY_STD_THRESHOLD
        decisions = [(p < 0.5) for p in ps]
        flipped = len(set(decisions)) > 1

        true_label = int(y_test[test_idx])
        results.append({
            "applicant_index": test_idx,
            "true_label": true_label,
            "probabilities": [round(p, 4) for p in ps],
            "mean_prob_default": round(mean_p, 4),
            "std_prob": round(std_p, 4),
            "min_prob": round(min_p, 4),
            "max_prob": round(max_p, 4),
            "stability_score": stab,
            "unstable": unstable,
            "decision_flipped": flipped,
        })

        flag = "[!] UNSTABLE" if unstable else "stable"
        flip = "YES [!]" if flipped else "no"
        print(
            f"  {test_idx:>5}  {true_label:>5}  {mean_p:>6.4f}  {std_p:>6.4f}  "
            f"{min_p:>6.4f}  {max_p:>6.4f}  {flag:>10}  {flip:>8}"
        )

    n_flipped  = sum(1 for r in results if r["decision_flipped"])
    n_unstable = sum(1 for r in results if r["unstable"])
    print(f"\n  Applicants with decision flipped  : {n_flipped}/{len(test_indices)}")
    print(f"  Applicants with std > 0.10 (unstable): {n_unstable}/{len(test_indices)}")

    return {
        "n_resamples": STABILITY_RESAMPLES,
        "resample_fraction": STABILITY_RESAMPLE_FRAC,
        "std_threshold": STABILITY_STD_THRESHOLD,
        "applicant_test_indices": test_indices,
        "results": results,
        "summary": {
            "n_flipped": n_flipped,
            "n_unstable": n_unstable,
        },
    }


# ─────────────────────────────────────────────────────────────────────────────
# SHAP Global Summary
# ─────────────────────────────────────────────────────────────────────────────

def compute_shap(
    model: Any,
    X_test_enc: np.ndarray,
    feat_names: list[str],
    output_path: Path,
    max_display: int = 20,
    max_rows: int = 500,
) -> tuple[list[dict], np.ndarray]:
    """
    Compute SHAP values using TreeExplainer on up to max_rows test rows.
    Saves summary plot to output_path.
    Returns (top10_global_list, shap_values_array).
    """
    print(f"\n--- SHAP Global Summary ---")
    n = min(max_rows, X_test_enc.shape[0])
    X_shap = X_test_enc[:n]

    explainer = shap.TreeExplainer(model)
    shap_vals = explainer.shap_values(X_shap)

    if isinstance(shap_vals, list):
        sv = shap_vals[1]
    elif hasattr(shap_vals, "ndim") and shap_vals.ndim == 3:
        sv = shap_vals[:, :, 1]
    else:
        sv = shap_vals

    mean_abs = np.abs(sv).mean(axis=0)
    top10_idx = np.argsort(mean_abs)[::-1][:10]
    top10 = [
        {"feature": feat_names[i], "mean_abs_shap": round(float(mean_abs[i]), 6)}
        for i in top10_idx
    ]

    print("  Top-10 Global Features (mean |SHAP|):")
    for rank, entry in enumerate(top10, 1):
        print(f"    {rank:>2}. {entry['feature']:<45} {entry['mean_abs_shap']:.6f}")

    fig, ax = plt.subplots(figsize=(10, 7))
    shap.summary_plot(sv, X_shap, feature_names=feat_names, show=False, max_display=max_display)
    plt.tight_layout()
    plt.savefig(output_path, dpi=150, bbox_inches="tight")
    plt.close("all")
    print(f"  SHAP summary plot saved -> {output_path}")

    return top10, sv


def compute_local_shap(
    model: Any,
    X_test_enc: np.ndarray,
    feat_names: list[str],
    test_indices: list[int],
    top_n: int = 5,
) -> list[dict]:
    """
    Compute local SHAP top-N drivers for each of the stability applicants.
    Returns list of dicts keyed by applicant index.
    """
    explainer = shap.TreeExplainer(model)
    rows = X_test_enc[test_indices]
    shap_vals = explainer.shap_values(rows)

    if isinstance(shap_vals, list):
        sv = shap_vals[1]
    elif hasattr(shap_vals, "ndim") and shap_vals.ndim == 3:
        sv = shap_vals[:, :, 1]
    else:
        sv = shap_vals

    local_results = []
    for i, test_idx in enumerate(test_indices):
        row_sv = sv[i]
        top_idx = np.argsort(np.abs(row_sv))[::-1][:top_n]
        drivers = [
            {
                "feature": feat_names[j],
                "shap_value": round(float(row_sv[j]), 6),
                "direction": "increases_default" if row_sv[j] > 0 else "decreases_default",
            }
            for j in top_idx
        ]
        local_results.append({"applicant_index": test_idx, "top_shap_drivers": drivers})

    return local_results


# ─────────────────────────────────────────────────────────────────────────────
# Save audit_summary.json
# ─────────────────────────────────────────────────────────────────────────────

def save_audit_summary(summary: dict, output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2, default=str)
    print(f"\n  audit_summary.json saved -> {output_path}")
