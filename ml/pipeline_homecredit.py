"""
ml/pipeline_homecredit.py
-------------------------
End-to-end pipeline for the Home Credit Default Risk dataset.

Upgraded to:
  - HistGradientBoostingClassifier with monotonic constraints
  - Larger stratified sample: 50,000 rows
  - Calibrated model (isotonic, cv=3) + raw tree model saved separately for SHAP
  - GDPR Data Minimisation (Art. 5(1)(c))
  - Equal Opportunity + Demographic Parity fairness audit (Full + Minimised)
  - Individual Prediction Stability Check (decision_flipped)
  - Global SHAP summary
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.calibration import CalibratedClassifierCV
from sklearn.model_selection import StratifiedKFold, train_test_split

sys.path.insert(0, str(Path(__file__).parent))
from utils import (
    RANDOM_STATE,
    RETAINED_SOCIOECONOMIC_PROXIES,
    apply_minimisation,
    compute_local_shap,
    compute_shap,
    encode_full,
    fairness_audit,
    make_hgb,
    run_cv,
    save_audit_summary,
    select_features_mdi,
    stability_check,
)

# ── Home-Credit–specific constants ─────────────────────────────────────────
HC_EXTRA_DROPS = [
    "REGION_RATING_CLIENT",
    "REGION_RATING_CLIENT_W_CITY",
]

OUTPUT_DIR   = Path(__file__).parent / "outputs" / "homecredit"
DATA_PATH    = Path(__file__).parent.parent / "data" / "application_train.csv"
TARGET_COL   = "TARGET"
SAMPLE_SIZE  = 50_000
TEST_SIZE    = 0.20

# Monotonic constraints for Home Credit features:
#   +1 = higher value increases default probability (bad)
#   -1 = higher value decreases default probability (good)
HC_MONOTONIC = {
    "CREDIT_INCOME_RATIO":    +1,  # higher loan/income -> more default risk
    "ANNUITY_INCOME_RATIO":   +1,  # higher payment burden -> more default risk
    "EXT_SOURCE_1":           -1,  # higher bureau score -> less default risk
    "EXT_SOURCE_2":           -1,
    "EXT_SOURCE_3":           -1,
    "EXT_SOURCE_MEAN":        -1,
    "AMT_INCOME_TOTAL":       -1,  # higher income -> less default risk
    "YEARS_EMPLOYED":         -1,  # longer employment tenure -> less risk
}


def load_and_clean() -> pd.DataFrame:
    print("=" * 65)
    print("  HOME CREDIT DEFAULT RISK — Loading & Cleaning")
    print("=" * 65)

    df = pd.read_csv(DATA_PATH)
    print(f"  Raw shape: {df.shape}")

    # Drop columns with >60% missing
    miss_rate = df.isnull().mean()
    high_miss_cols = miss_rate[miss_rate > 0.60].index.tolist()
    df = df.drop(columns=high_miss_cols, errors="ignore")
    print(f"  Dropped {len(high_miss_cols)} columns with >60% missing -> shape: {df.shape}")

    df = df.drop(columns=["SK_ID_CURR"], errors="ignore")

    if "CODE_GENDER" in df.columns:
        df["CODE_GENDER"] = df["CODE_GENDER"].replace("XNA", "Unknown")

    if "DAYS_BIRTH" in df.columns:
        df["AGE_YEARS"] = (df["DAYS_BIRTH"].abs() / 365.25).round(2)

    if "DAYS_EMPLOYED" in df.columns:
        sentinel_mask = df["DAYS_EMPLOYED"] == 365243
        df["IS_EMPLOYED"] = (~sentinel_mask).astype(int)
        df["DAYS_EMPLOYED"] = df["DAYS_EMPLOYED"].where(~sentinel_mask, 0)
        df["YEARS_EMPLOYED"] = (df["DAYS_EMPLOYED"].abs() / 365.25).round(2)

    # High-Signal Financial Ratios (monotonic constraints applied)
    df["CREDIT_INCOME_RATIO"]  = (df["AMT_CREDIT"] / (df["AMT_INCOME_TOTAL"] + 1.0)).round(4)
    df["ANNUITY_INCOME_RATIO"] = (df["AMT_ANNUITY"] / (df["AMT_INCOME_TOTAL"] + 1.0)).round(4)
    ext_cols = [c for c in ["EXT_SOURCE_1", "EXT_SOURCE_2", "EXT_SOURCE_3"] if c in df.columns]
    if ext_cols:
        df["EXT_SOURCE_MEAN"] = df[ext_cols].mean(axis=1).round(4)
    print("  Engineered: CREDIT_INCOME_RATIO, ANNUITY_INCOME_RATIO, EXT_SOURCE_MEAN")

    # Impute
    for c in df.select_dtypes(include="number").columns:
        if df[c].isnull().any():
            df[c] = df[c].fillna(df[c].median())
    for c in df.select_dtypes(include="object").columns:
        if df[c].isnull().any():
            df[c] = df[c].fillna("Unknown")

    print(f"  Remaining NaN count: {df.isnull().sum().sum()}")
    print(f"  Target distribution:\n{df[TARGET_COL].value_counts().to_string()}")
    return df


def stratified_sample(df: pd.DataFrame) -> pd.DataFrame:
    if len(df) > SAMPLE_SIZE:
        df_sampled, _ = train_test_split(
            df,
            train_size=SAMPLE_SIZE,
            stratify=df[TARGET_COL],
            random_state=RANDOM_STATE,
        )
        print(f"\n  Stratified sample: {len(df)} -> {len(df_sampled)} rows")
        print(f"  Sampled target dist:\n{df_sampled[TARGET_COL].value_counts().to_string()}")
        return df_sampled.reset_index(drop=True)
    return df.reset_index(drop=True)


def run_pipeline() -> None:
    t0 = time.time()
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    # 1 & 2: Load, clean, sample
    df = load_and_clean()
    df = stratified_sample(df)

    # 3: Train / test split
    X = df.drop(columns=[TARGET_COL])
    y = df[TARGET_COL].values

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=TEST_SIZE, stratify=y, random_state=RANDOM_STATE,
    )
    gender_train = X_train["CODE_GENDER"].copy().reset_index(drop=True)
    gender_test  = X_test["CODE_GENDER"].copy().reset_index(drop=True)
    print(f"\n  Train size: {len(X_train)}  |  Test size: {len(X_test)}")

    # 4: Shared SKF object
    skf = StratifiedKFold(n_splits=5, shuffle=True, random_state=RANDOM_STATE)

    # 4a: Full model CV with monotonic constraints
    cv_full = run_cv(X_train, y_train, skf, monotonic_cst=HC_MONOTONIC, label="Full (Monotonic HGB)")

    # 5: GDPR Minimisation
    X_train_min, minimisation_log = apply_minimisation(X_train, dataset_extra_drops=HC_EXTRA_DROPS)
    X_test_min, _ = apply_minimisation(X_test, dataset_extra_drops=HC_EXTRA_DROPS)

    retained_proxies = {
        col: reason
        for col, reason in RETAINED_SOCIOECONOMIC_PROXIES.items()
        if col in X_train.columns
    }

    # 5b: Minimised model CV
    cv_minimised = run_cv(X_train_min, y_train, skf, monotonic_cst=HC_MONOTONIC, label="Minimised (GDPR)")

    # 6: Fit final Full model
    print("\n--- Fitting final Full model on full training set ---")
    X_tr_enc_full, X_te_enc_full, feat_names_full, ohe_full, num_cols_f, cat_cols_f = encode_full(
        X_train, X_test
    )
    hgb_selector = make_hgb(HC_MONOTONIC, feat_names_full)
    hgb_selector.fit(X_tr_enc_full, y_train)
    selected_idx_full = select_features_mdi(hgb_selector, feat_names_full, X_train=X_tr_enc_full, y_train=y_train)
    feat_names_full_sel = [feat_names_full[i] for i in selected_idx_full]

    model_full = make_hgb(HC_MONOTONIC, feat_names_full_sel)
    model_full.fit(X_tr_enc_full[:, selected_idx_full], y_train)
    print(f"  Full raw model: {len(feat_names_full_sel)} features selected from {len(feat_names_full)}")

    print("  Fitting CalibratedClassifierCV (isotonic, cv=3) for Full model...")
    model_full_cal = CalibratedClassifierCV(
        estimator=make_hgb(HC_MONOTONIC, feat_names_full_sel),
        method="isotonic",
        cv=3,
    )
    model_full_cal.fit(X_tr_enc_full[:, selected_idx_full], y_train)

    # 7: Fit final Minimised model
    print("\n--- Fitting final Minimised model on full training set ---")
    X_tr_enc_min, X_te_enc_min, feat_names_min, ohe_min, num_cols_m, cat_cols_m = encode_full(
        X_train_min, X_test_min
    )
    hgb_sel_min = make_hgb(HC_MONOTONIC, feat_names_min)
    hgb_sel_min.fit(X_tr_enc_min, y_train)
    selected_idx_min = select_features_mdi(hgb_sel_min, feat_names_min, X_train=X_tr_enc_min, y_train=y_train)
    feat_names_min_sel = [feat_names_min[i] for i in selected_idx_min]

    model_minimised = make_hgb(HC_MONOTONIC, feat_names_min_sel)
    model_minimised.fit(X_tr_enc_min[:, selected_idx_min], y_train)
    print(f"  Minimised raw model: {len(feat_names_min_sel)} features selected from {len(feat_names_min)}")

    print("  Fitting CalibratedClassifierCV (isotonic, cv=3) for Minimised model...")
    model_min_cal = CalibratedClassifierCV(
        estimator=make_hgb(HC_MONOTONIC, feat_names_min_sel),
        method="isotonic",
        cv=3,
    )
    model_min_cal.fit(X_tr_enc_min[:, selected_idx_min], y_train)

    # 8 & 9: Fairness Audits
    fairness_full = fairness_audit(
        model_full_cal,
        X_te_enc_full[:, selected_idx_full],
        y_test, gender_test,
        model_label="Full (Calibrated HGB)",
    )
    fairness_min = fairness_audit(
        model_min_cal,
        X_te_enc_min[:, selected_idx_min],
        y_test, gender_test,
        model_label="Minimised (Calibrated HGB)",
    )

    # 10: Stability Check
    rng = np.random.RandomState(RANDOM_STATE + 7)
    stability_indices = sorted(rng.choice(len(X_test), size=10, replace=False).tolist())
    stability = stability_check(
        X_train, y_train,
        X_test, y_test,
        test_indices=stability_indices,
        monotonic_cst=HC_MONOTONIC,
    )

    # 11: SHAP Global Summary (raw tree model)
    shap_top10, _ = compute_shap(
        model_full,
        X_te_enc_full[:, selected_idx_full],
        feat_names_full_sel,
        output_path=OUTPUT_DIR / "shap_summary.png",
    )

    local_shap = compute_local_shap(
        model_full,
        X_te_enc_full[:, selected_idx_full],
        feat_names_full_sel,
        stability_indices,
    )

    # 12: Export models
    model_full_meta = {
        "model":               model_full,       # raw HGB for SHAP
        "model_calibrated":    model_full_cal,   # calibrated for predict_proba
        "ohe":                 ohe_full,
        "num_cols":            num_cols_f,
        "cat_cols":            cat_cols_f,
        "feat_names_all":      feat_names_full,
        "selected_indices":    selected_idx_full,
        "feat_names_selected": feat_names_full_sel,
        "monotonic_cst":       HC_MONOTONIC,
        "model_type":          "HistGradientBoostingClassifier",
    }
    model_min_meta = {
        "model":               model_minimised,
        "model_calibrated":    model_min_cal,
        "ohe":                 ohe_min,
        "num_cols":            num_cols_m,
        "cat_cols":            cat_cols_m,
        "feat_names_all":      feat_names_min,
        "selected_indices":    selected_idx_min,
        "feat_names_selected": feat_names_min_sel,
        "gdpr_dropped_base_attrs": list(minimisation_log.keys()),
        "monotonic_cst":       HC_MONOTONIC,
        "model_type":          "HistGradientBoostingClassifier",
    }

    joblib.dump(model_full_meta, OUTPUT_DIR / "model_full.joblib")
    joblib.dump(model_min_meta,  OUTPUT_DIR / "model_minimised.joblib")
    print(f"\n  Models saved -> {OUTPUT_DIR}")

    # 13: Assemble audit_summary.json
    elapsed = round(time.time() - t0, 1)
    summary = {
        "dataset":             "homecredit",
        "source_file":         "application_train.csv",
        "sample_size":         int(len(df)),
        "train_size":          int(len(X_train)),
        "test_size":           int(len(X_test)),
        "target_col":          TARGET_COL,
        "positive_class_label":"1 = Payment difficulties (default)",
        "model_type":          "HistGradientBoostingClassifier",
        "monotonic_constraints": HC_MONOTONIC,
        "runtime_seconds":     elapsed,
        "cv_full":             cv_full,
        "cv_minimised":        cv_minimised,
        "delta_roc_auc":       round(cv_minimised["roc_auc_mean"] - cv_full["roc_auc_mean"], 4),
        "delta_balanced_accuracy": round(
            cv_minimised["balanced_accuracy_mean"] - cv_full["balanced_accuracy_mean"], 4
        ),
        "data_minimisation": {
            "gdpr_article":              "5(1)(c) Data Minimisation",
            "dropped_base_attributes":   minimisation_log,
            "retained_socioeconomic_proxies": retained_proxies,
            "dataset_specific_extra_drops": HC_EXTRA_DROPS,
        },
        "fairness": {
            "full_model":      fairness_full,
            "minimised_model": fairness_min,
        },
        "stability":               stability,
        "shap_top10_global":       shap_top10,
        "local_shap_stability_applicants": local_shap,
    }

    save_audit_summary(summary, OUTPUT_DIR / "audit_summary.json")
    print(f"\n{'='*65}")
    print(f"  Home Credit pipeline complete in {elapsed}s")
    print(f"  Outputs -> {OUTPUT_DIR}")
    print(f"{'='*65}")


if __name__ == "__main__":
    run_pipeline()
