"""
ml/pipeline_creditrisk.py
--------------------------
End-to-end pipeline for the generic Credit Risk dataset (credit_risk_dataset.csv).

Target: loan_status (0=no default, 1=default; rows with days-past-due values
are recoded: 0 stays 0, any >0 becomes 1).

Uses full cleaned dataset (no downsampling unless >50k rows).
Monotonic constraints applied on key financial ratios.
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
    apply_minimisation,
    compute_local_shap,
    compute_shap,
    encode_full,
    make_hgb,
    run_cv,
    save_audit_summary,
    select_features_mdi,
    stability_check,
    wilson_ci,
)

OUTPUT_DIR   = Path(__file__).parent / "outputs" / "creditrisk"
DATA_PATH    = Path(__file__).parent.parent / "data" / "credit_risk_dataset.csv"
TARGET_COL   = "loan_status"
TEST_SIZE    = 0.20

# GDPR drops relevant to this dataset
CR_GDPR_DROPS = ["person_age"]

# Monotonic constraints for Credit Risk features
CR_MONOTONIC = {
    "loan_percent_income": +1,   # higher loan/income -> more default risk
    "loan_int_rate":       +1,   # higher interest rate -> more default risk
    "loan_amnt":           +1,   # higher loan amount -> more default risk (marginal)
    "person_income":       -1,   # higher income -> less default risk
    "person_emp_length":   -1,   # longer employment -> less default risk
    "YEARS_EMPLOYED":      -1,   # longer employment -> less default risk
    "cb_person_cred_hist_length": -1,  # longer credit history -> less risk
}


def load_and_clean() -> pd.DataFrame:
    print("=" * 65)
    print("  CREDIT RISK DATASET — Loading & Cleaning")
    print("=" * 65)

    df = pd.read_csv(DATA_PATH)
    print(f"  Raw shape: {df.shape}")
    print(f"  Columns: {list(df.columns)}")

    # Recode target: loan_status >0 means past due -> DEFAULT
    df[TARGET_COL] = (df[TARGET_COL] > 0).astype(int)
    print(f"\n  Target recoded (>0 = default):")
    print(f"  {df[TARGET_COL].value_counts().to_string()}")
    base_rate = df[TARGET_COL].mean()
    print(f"  Default base rate: {base_rate:.2%}")

    # Clamp extreme outliers
    # person_emp_length: cap at (age - 18); also cap at 50
    if "person_emp_length" in df.columns and "person_age" in df.columns:
        max_emp = (df["person_age"] - 18).clip(lower=0)
        df["person_emp_length"] = df["person_emp_length"].clip(upper=50)
        df["person_emp_length"] = np.minimum(df["person_emp_length"], max_emp)

    # Impute missing values
    df["person_emp_length"] = df["person_emp_length"].fillna(df["person_emp_length"].median())
    df["loan_int_rate"]     = df["loan_int_rate"].fillna(df["loan_int_rate"].median())

    # Derived features
    df["YEARS_EMPLOYED"]    = df["person_emp_length"].round(2)
    df["INCOME_TO_LOAN"]    = (df["person_income"] / (df["loan_amnt"] + 1)).round(4)

    # Binary prior default flag
    if "cb_person_default_on_file" in df.columns:
        df["PRIOR_DEFAULT"] = (df["cb_person_default_on_file"].astype(str).str.upper() == "Y").astype(int)

    print(f"  Remaining NaN count: {df.isnull().sum().sum()}")
    return df


def group_fairness_audit(
    model, X_enc: np.ndarray, y: np.ndarray, group_series: pd.Series,
    group_name: str, model_label: str = "Full"
) -> dict:
    """Fairness audit matching utils.fairness_audit schema (Positive class = 0 Approved)."""
    y_pred = model.predict(X_enc)
    y_pred_pos = (y_pred == 0).astype(int)
    y_true_pos = (y == 0).astype(int)

    groups_out = {}
    tprs = []
    ars  = []
    for grp in ["RENT", "MORTGAGE", "OWN"]:
        mask = group_series.values == grp
        n = int(mask.sum())
        if n < 10:
            continue
        yp = y_pred_pos[mask]
        yt = y_true_pos[mask]
        good = yt == 1
        bad  = yt == 0
        tpr_n, tpr_d = int((yp[good] == 1).sum()), int(good.sum())
        fpr_n, fpr_d = int((yp[bad] == 1).sum()),  int(bad.sum())
        tpr = tpr_n / tpr_d if tpr_d > 0 else 0.0
        fpr = fpr_n / fpr_d if fpr_d > 0 else 0.0
        ar  = float(yp.mean())
        tpr_ci = wilson_ci(tpr_n, tpr_d)
        fpr_ci = wilson_ci(fpr_n, fpr_d)
        tprs.append(tpr)
        ars.append(ar)
        groups_out[str(grp)] = {
            "n": n,
            "n_true_good": tpr_d,
            "n_true_bad":  fpr_d,
            "approval_rate": round(ar, 4),
            "tpr": round(tpr, 4),
            "tpr_ci_95": [round(tpr_ci[0], 4), round(tpr_ci[1], 4)],
            "fpr": round(fpr, 4),
            "fpr_ci_95": [round(fpr_ci[0], 4), round(fpr_ci[1], 4)],
            "confusion_matrix": {
                "true_good_predicted_approved": tpr_n,
                "true_good_predicted_rejected": tpr_d - tpr_n,
                "true_bad_predicted_approved":  fpr_n,
                "true_bad_predicted_rejected":  fpr_d - fpr_n,
            },
        }
    eod = round(max(tprs) - min(tprs), 4) if len(tprs) >= 2 else None
    dpd = round(max(ars)  - min(ars),  4) if len(ars)  >= 2 else None
    fair = (eod is not None and eod < 0.05)
    return {
        "positive_class": 0,
        "positive_label": "No Default (Approved)",
        "group_attribute": group_name,
        "model_label": model_label,
        "groups": groups_out,
        "eod": eod,
        "dpd": dpd,
        "fair": fair,
    }


def run_pipeline() -> None:
    t0 = time.time()
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    df = load_and_clean()

    X = df.drop(columns=[TARGET_COL])
    y = df[TARGET_COL].values

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=TEST_SIZE, stratify=y, random_state=RANDOM_STATE,
    )
    # Fairness by home ownership and loan intent
    home_train = X_train["person_home_ownership"].copy().reset_index(drop=True)
    home_test  = X_test["person_home_ownership"].copy().reset_index(drop=True)
    intent_test = X_test["loan_intent"].copy().reset_index(drop=True)
    print(f"\n  Train size: {len(X_train)}  |  Test size: {len(X_test)}")

    skf = StratifiedKFold(n_splits=5, shuffle=True, random_state=RANDOM_STATE)

    # GDPR minimisation: drop person_age
    X_train_min, minimisation_log = apply_minimisation(X_train, dataset_extra_drops=CR_GDPR_DROPS)
    X_test_min, _ = apply_minimisation(X_test, dataset_extra_drops=CR_GDPR_DROPS)

    cv_full      = run_cv(X_train, y_train, skf, monotonic_cst=CR_MONOTONIC, label="Full (Monotonic HGB)")
    cv_minimised = run_cv(X_train_min, y_train, skf, monotonic_cst=CR_MONOTONIC, label="Minimised (GDPR)")

    # Fit final Full model
    print("\n--- Fitting final Full model ---")
    X_tr_enc_full, X_te_enc_full, feat_names_full, ohe_full, num_cols_f, cat_cols_f = encode_full(
        X_train, X_test
    )
    hgb_sel = make_hgb(CR_MONOTONIC, feat_names_full)
    hgb_sel.fit(X_tr_enc_full, y_train)
    selected_idx_full = select_features_mdi(hgb_sel, feat_names_full, X_train=X_tr_enc_full, y_train=y_train)
    feat_names_full_sel = [feat_names_full[i] for i in selected_idx_full]

    model_full = make_hgb(CR_MONOTONIC, feat_names_full_sel)
    model_full.fit(X_tr_enc_full[:, selected_idx_full], y_train)
    print(f"  Full raw model: {len(feat_names_full_sel)} features selected from {len(feat_names_full)}")

    model_full_cal = CalibratedClassifierCV(
        estimator=make_hgb(CR_MONOTONIC, feat_names_full_sel),
        method="isotonic", cv=3,
    )
    model_full_cal.fit(X_tr_enc_full[:, selected_idx_full], y_train)

    # Fit final Minimised model
    print("\n--- Fitting final Minimised model ---")
    X_tr_enc_min, X_te_enc_min, feat_names_min, ohe_min, num_cols_m, cat_cols_m = encode_full(
        X_train_min, X_test_min
    )
    hgb_sel_min = make_hgb(CR_MONOTONIC, feat_names_min)
    hgb_sel_min.fit(X_tr_enc_min, y_train)
    selected_idx_min = select_features_mdi(hgb_sel_min, feat_names_min, X_train=X_tr_enc_min, y_train=y_train)
    feat_names_min_sel = [feat_names_min[i] for i in selected_idx_min]

    model_min = make_hgb(CR_MONOTONIC, feat_names_min_sel)
    model_min.fit(X_tr_enc_min[:, selected_idx_min], y_train)

    model_min_cal = CalibratedClassifierCV(
        estimator=make_hgb(CR_MONOTONIC, feat_names_min_sel),
        method="isotonic", cv=3,
    )
    model_min_cal.fit(X_tr_enc_min[:, selected_idx_min], y_train)

    # Fairness by home ownership (Full & Minimised) + loan intent
    fairness_full   = group_fairness_audit(model_full_cal, X_te_enc_full[:, selected_idx_full], y_test, home_test, "person_home_ownership", "Full (Calibrated HGB)")
    fairness_min    = group_fairness_audit(model_min_cal,  X_te_enc_min[:, selected_idx_min],   y_test, home_test, "person_home_ownership", "Minimised (Calibrated HGB)")
    fairness_intent = group_fairness_audit(model_full_cal, X_te_enc_full[:, selected_idx_full], y_test, intent_test, "loan_intent", "Full (Calibrated HGB)")

    # Stability check
    rng = np.random.RandomState(RANDOM_STATE + 7)
    stability_indices = sorted(rng.choice(len(X_test), size=10, replace=False).tolist())
    stability = stability_check(
        X_train, y_train, X_test, y_test,
        test_indices=stability_indices,
        monotonic_cst=CR_MONOTONIC,
    )

    # SHAP
    shap_top10, _ = compute_shap(
        model_full, X_te_enc_full[:, selected_idx_full], feat_names_full_sel,
        output_path=OUTPUT_DIR / "shap_summary.png",
    )
    local_shap = compute_local_shap(
        model_full, X_te_enc_full[:, selected_idx_full],
        feat_names_full_sel, stability_indices,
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
        "monotonic_cst":       CR_MONOTONIC,
        "model_type":          "HistGradientBoostingClassifier",
    }
    model_min_meta = {
        "model":               model_min,
        "model_calibrated":    model_min_cal,
        "ohe":                 ohe_min,
        "num_cols":            num_cols_m,
        "cat_cols":            cat_cols_m,
        "feat_names_all":      feat_names_min,
        "selected_indices":    selected_idx_min,
        "feat_names_selected": feat_names_min_sel,
        "gdpr_dropped_base_attrs": list(minimisation_log.keys()),
        "monotonic_cst":       CR_MONOTONIC,
        "model_type":          "HistGradientBoostingClassifier",
    }

    joblib.dump(model_full_meta, OUTPUT_DIR / "model_full.joblib")
    joblib.dump(model_min_meta,  OUTPUT_DIR / "model_minimised.joblib")
    print(f"\n  Models saved -> {OUTPUT_DIR}")

    elapsed = round(time.time() - t0, 1)
    summary = {
        "dataset":             "creditrisk",
        "source_file":         "credit_risk_dataset.csv",
        "sample_size":         int(len(df)),
        "train_size":          int(len(X_train)),
        "test_size":           int(len(X_test)),
        "target_col":          TARGET_COL,
        "positive_class_label":"0 = No Default (Good Standing)",
        "model_type":          "HistGradientBoostingClassifier",
        "monotonic_constraints": CR_MONOTONIC,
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
            "retained_socioeconomic_proxies": {
                "person_home_ownership": "Housing stability — standard credit risk indicator",
                "loan_intent": "Loan purpose — standard underwriting context",
            },
            "dataset_specific_extra_drops": CR_GDPR_DROPS,
        },
        "fairness": {
            "full_model":      fairness_full,
            "minimised_model": fairness_min,
            "loan_intent":     fairness_intent,
        },
        "stability":               stability,
        "shap_top10_global":       shap_top10,
        "local_shap_stability_applicants": local_shap,
    }

    save_audit_summary(summary, OUTPUT_DIR / "audit_summary.json")
    print(f"\n{'='*65}")
    print(f"  Credit Risk pipeline complete in {elapsed}s")
    print(f"  Outputs -> {OUTPUT_DIR}")
    print(f"{'='*65}")


if __name__ == "__main__":
    run_pipeline()
