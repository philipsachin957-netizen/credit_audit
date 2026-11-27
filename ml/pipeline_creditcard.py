"""
ml/pipeline_creditcard.py
--------------------------
End-to-end pipeline for the Credit Card Approval Prediction dataset.

Upgraded to:
  - HistGradientBoostingClassifier with monotonic constraints
  - Larger stratified sample: 30,000 rows
  - Calibrated model (isotonic, cv=3) + raw tree model saved separately for SHAP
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

CC_EXTRA_DROPS: list[str] = []

OUTPUT_DIR        = Path(__file__).parent / "outputs" / "creditcard"
APP_PATH          = Path(__file__).parent.parent / "data" / "application_record.csv"
CREDIT_PATH       = Path(__file__).parent.parent / "data" / "credit_record.csv"
TARGET_COL        = "DEFAULT"
SAMPLE_SIZE       = 30_000
TEST_SIZE         = 0.20
DEFAULT_STATUSES  = {"1", "2", "3", "4", "5"}

# Monotonic constraints for Credit Card features
CC_MONOTONIC = {
    "INCOME_PER_YEAR_EMPLOYED": -1,  # higher income efficiency -> less default
    "AMT_INCOME_TOTAL":         -1,  # higher income -> less default
    "HAS_ASSETS":               -1,  # more assets -> less default
    "YEARS_EMPLOYED":           -1,  # longer employment tenure -> less default
}


def load_and_engineer() -> pd.DataFrame:
    print("=" * 65)
    print("  CREDIT CARD APPROVAL — Loading & Target Engineering")
    print("=" * 65)

    app    = pd.read_csv(APP_PATH)
    credit = pd.read_csv(CREDIT_PATH)
    print(f"  application_record.csv : {app.shape}")
    print(f"  credit_record.csv      : {credit.shape}")

    credit["STATUS"] = credit["STATUS"].astype(str).str.strip()
    target_df = (
        credit.groupby("ID")["STATUS"]
        .apply(lambda s: int(s.isin(DEFAULT_STATUSES).any()))
        .reset_index()
        .rename(columns={"STATUS": TARGET_COL})
    )

    print(f"\n  Target Engineering:")
    print(f"    Default statuses (bad): {sorted(DEFAULT_STATUSES)}")
    print(f"    Good statuses (C, X, 0): 0=1-29 days / C=paid / X=no loan")
    print(f"    Engineered target dist:\n{target_df[TARGET_COL].value_counts().to_string()}")

    df = pd.merge(app, target_df, on="ID", how="inner")
    df = df.drop(columns=["ID"])
    print(f"\n  After inner join: {df.shape}")
    print(f"  Merged target dist:\n{df[TARGET_COL].value_counts().to_string()}")

    if "DAYS_EMPLOYED" in df.columns:
        sentinel_mask = df["DAYS_EMPLOYED"] == 365243
        df["IS_EMPLOYED"] = (~sentinel_mask).astype(int)
        df["DAYS_EMPLOYED"] = df["DAYS_EMPLOYED"].where(~sentinel_mask, 0)
        print(f"\n  DAYS_EMPLOYED: {sentinel_mask.sum()} rows with sentinel 365243 -> recoded to 0")

    if "DAYS_BIRTH" in df.columns:
        df["AGE_YEARS"] = (df["DAYS_BIRTH"].abs() / 365.25).round(2)

    years_employed = (df["DAYS_EMPLOYED"].abs() / 365.25).round(2)
    df["YEARS_EMPLOYED"] = years_employed
    df["INCOME_PER_YEAR_EMPLOYED"] = (df["AMT_INCOME_TOTAL"] / (years_employed + 1.0)).round(2)

    car_val    = (df["FLAG_OWN_CAR"].astype(str).str.upper() == "Y").astype(int)
    realty_val = (df["FLAG_OWN_REALTY"].astype(str).str.upper() == "Y").astype(int)
    df["HAS_ASSETS"] = car_val + realty_val
    print("  Engineered: INCOME_PER_YEAR_EMPLOYED, HAS_ASSETS")

    if "OCCUPATION_TYPE" in df.columns:
        n_missing = df["OCCUPATION_TYPE"].isnull().sum()
        df["OCCUPATION_TYPE"] = df["OCCUPATION_TYPE"].fillna("Unknown")
        print(f"  OCCUPATION_TYPE: {n_missing} NaN -> 'Unknown'")

    if "CNT_FAM_MEMBERS" in df.columns and df["CNT_FAM_MEMBERS"].isnull().any():
        df["CNT_FAM_MEMBERS"] = df["CNT_FAM_MEMBERS"].fillna(df["CNT_FAM_MEMBERS"].median())

    if "FLAG_MOBIL" in df.columns:
        vc = df["FLAG_MOBIL"].value_counts()
        if vc.iloc[0] / len(df) > 0.99:
            df = df.drop(columns=["FLAG_MOBIL"])
            print("  FLAG_MOBIL dropped (>99% same value)")

    print(f"\n  Remaining NaN count: {df.isnull().sum().sum()}")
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

    df = load_and_engineer()
    df = stratified_sample(df)

    X = df.drop(columns=[TARGET_COL])
    y = df[TARGET_COL].values

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=TEST_SIZE, stratify=y, random_state=RANDOM_STATE,
    )
    gender_train = X_train["CODE_GENDER"].copy().reset_index(drop=True)
    gender_test  = X_test["CODE_GENDER"].copy().reset_index(drop=True)
    print(f"\n  Train size: {len(X_train)}  |  Test size: {len(X_test)}")

    skf = StratifiedKFold(n_splits=5, shuffle=True, random_state=RANDOM_STATE)

    cv_full = run_cv(X_train, y_train, skf, monotonic_cst=CC_MONOTONIC, label="Full (Monotonic HGB)")

    X_train_min, minimisation_log = apply_minimisation(X_train, dataset_extra_drops=CC_EXTRA_DROPS)
    X_test_min, _ = apply_minimisation(X_test, dataset_extra_drops=CC_EXTRA_DROPS)

    retained_proxies = {
        col: reason
        for col, reason in RETAINED_SOCIOECONOMIC_PROXIES.items()
        if col in X_train.columns
    }

    cv_minimised = run_cv(X_train_min, y_train, skf, monotonic_cst=CC_MONOTONIC, label="Minimised (GDPR)")

    # Fit final Full model
    print("\n--- Fitting final Full model on full training set ---")
    X_tr_enc_full, X_te_enc_full, feat_names_full, ohe_full, num_cols_f, cat_cols_f = encode_full(
        X_train, X_test
    )
    hgb_selector = make_hgb(CC_MONOTONIC, feat_names_full)
    hgb_selector.fit(X_tr_enc_full, y_train)
    selected_idx_full = select_features_mdi(hgb_selector, feat_names_full, X_train=X_tr_enc_full, y_train=y_train)
    feat_names_full_sel = [feat_names_full[i] for i in selected_idx_full]

    model_full = make_hgb(CC_MONOTONIC, feat_names_full_sel)
    model_full.fit(X_tr_enc_full[:, selected_idx_full], y_train)
    print(f"  Full raw model: {len(feat_names_full_sel)} features selected from {len(feat_names_full)}")

    print("  Fitting CalibratedClassifierCV (isotonic, cv=3) for Full model...")
    model_full_cal = CalibratedClassifierCV(
        estimator=make_hgb(CC_MONOTONIC, feat_names_full_sel),
        method="isotonic",
        cv=3,
    )
    model_full_cal.fit(X_tr_enc_full[:, selected_idx_full], y_train)

    # Fit final Minimised model
    print("\n--- Fitting final Minimised model on full training set ---")
    X_tr_enc_min, X_te_enc_min, feat_names_min, ohe_min, num_cols_m, cat_cols_m = encode_full(
        X_train_min, X_test_min
    )
    hgb_sel_min = make_hgb(CC_MONOTONIC, feat_names_min)
    hgb_sel_min.fit(X_tr_enc_min, y_train)
    selected_idx_min = select_features_mdi(hgb_sel_min, feat_names_min, X_train=X_tr_enc_min, y_train=y_train)
    feat_names_min_sel = [feat_names_min[i] for i in selected_idx_min]

    model_minimised = make_hgb(CC_MONOTONIC, feat_names_min_sel)
    model_minimised.fit(X_tr_enc_min[:, selected_idx_min], y_train)
    print(f"  Minimised raw model: {len(feat_names_min_sel)} features selected from {len(feat_names_min)}")

    print("  Fitting CalibratedClassifierCV (isotonic, cv=3) for Minimised model...")
    model_min_cal = CalibratedClassifierCV(
        estimator=make_hgb(CC_MONOTONIC, feat_names_min_sel),
        method="isotonic",
        cv=3,
    )
    model_min_cal.fit(X_tr_enc_min[:, selected_idx_min], y_train)

    fairness_full = fairness_audit(
        model_full_cal, X_te_enc_full[:, selected_idx_full],
        y_test, gender_test, model_label="Full (Calibrated HGB)",
    )
    fairness_min = fairness_audit(
        model_min_cal, X_te_enc_min[:, selected_idx_min],
        y_test, gender_test, model_label="Minimised (Calibrated HGB)",
    )

    rng = np.random.RandomState(RANDOM_STATE + 7)
    stability_indices = sorted(rng.choice(len(X_test), size=10, replace=False).tolist())
    stability = stability_check(
        X_train, y_train, X_test, y_test,
        test_indices=stability_indices,
        monotonic_cst=CC_MONOTONIC,
    )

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

    model_full_meta = {
        "model":               model_full,
        "model_calibrated":    model_full_cal,
        "ohe":                 ohe_full,
        "num_cols":            num_cols_f,
        "cat_cols":            cat_cols_f,
        "feat_names_all":      feat_names_full,
        "selected_indices":    selected_idx_full,
        "feat_names_selected": feat_names_full_sel,
        "monotonic_cst":       CC_MONOTONIC,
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
        "monotonic_cst":       CC_MONOTONIC,
        "model_type":          "HistGradientBoostingClassifier",
    }

    joblib.dump(model_full_meta, OUTPUT_DIR / "model_full.joblib")
    joblib.dump(model_min_meta,  OUTPUT_DIR / "model_minimised.joblib")
    print(f"\n  Models saved -> {OUTPUT_DIR}")

    elapsed = round(time.time() - t0, 1)
    summary = {
        "dataset":             "creditcard",
        "source_files":        ["application_record.csv", "credit_record.csv"],
        "sample_size":         int(len(df)),
        "train_size":          int(len(X_train)),
        "test_size":           int(len(X_test)),
        "target_col":          TARGET_COL,
        "target_engineering":  {
            "rule":            "DEFAULT=1 if any STATUS in {1,2,3,4,5} (>=30 days past due)",
            "default_statuses": sorted(DEFAULT_STATUSES),
            "good_statuses":   ["C (paid off)", "X (no loan)", "0 (1-29 days)"],
        },
        "positive_class_label":"1 = Default (bad credit history)",
        "model_type":          "HistGradientBoostingClassifier",
        "monotonic_constraints": CC_MONOTONIC,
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
            "dataset_specific_extra_drops": CC_EXTRA_DROPS,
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
    print(f"  Credit Card pipeline complete in {elapsed}s")
    print(f"  Outputs -> {OUTPUT_DIR}")
    print(f"{'='*65}")


if __name__ == "__main__":
    run_pipeline()
