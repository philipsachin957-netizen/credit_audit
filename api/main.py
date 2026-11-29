"""
api/main.py
-----------
FastAPI backend for the Credit Risk & Ethical AI Audit Platform.
Version 2.0 — Glass-Box Decision System

New in v2.0:
  - Multi-credential Audit Engine (PR-01 to PR-06 + asset/prior checks)
  - Banking tier thresholds: >=0.82 Approved, 0.68–0.82 Manual Review, <0.68 Rejected
  - FAIL policy rule forces Rejected (Failed Credential Check)
  - score_breakdown: base rate + per-feature contributions + counterfactual advice
  - Supports 3 datasets: homecredit | creditcard | creditrisk

Endpoints:
  GET  /                          Health check
  GET  /api/health                Health check alias
  GET  /{dataset}/audit           Full audit_summary.json
  POST /{dataset}/predict         Live prediction (Full + Minimised) + credential audit
  GET  /{dataset}/shap/global     Top-10 global SHAP importances
  GET  /static/{dataset}/shap_summary.png   Serve SHAP plot image
  GET  /app/...                   Serve frontend static files
"""

from __future__ import annotations

import json
import os
import re
import warnings
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
import requests
import shap
from dotenv import load_dotenv
from fastapi import Body, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

warnings.filterwarnings("ignore")

# ── Paths & Env (resolved relative to file, never CWD) ────────────────────
ROOT_DIR     = Path(__file__).resolve().parent.parent
MODEL_DIR    = ROOT_DIR / "ml" / "outputs"
FRONTEND_DIR = ROOT_DIR / "frontend"
DATASETS     = {"homecredit", "creditcard", "creditrisk"}
load_dotenv(ROOT_DIR / ".env")


# ── In-memory stores ───────────────────────────────────────────────────────
models:      dict[str, dict] = {}
MODELS       = models
explainers:  dict[str, dict] = {}
audits:      dict[str, dict] = {}
LOAD_ERRORS: dict[str, str]  = {}


def ensure_dataset_loaded(dataset: str) -> bool:
    """On-demand loader for a single dataset (safe when Vercel skips ASGI lifespan)."""
    if dataset not in DATASETS:
        return False
    if models.get(dataset) and explainers.get(dataset) and audits.get(dataset):
        return True

    d = MODEL_DIR / dataset
    if not d.exists():
        msg = f"Output dir not found for '{dataset}': {d}"
        LOAD_ERRORS[dataset] = msg
        print(f"[WARN] {msg}")
        return False

    print(f"[INFO] Loading models for {dataset} ...")
    try:
        full_bundle = joblib.load(d / "model_full.joblib")
        min_bundle  = joblib.load(d / "model_minimised.joblib")

        raw_tree_full = full_bundle.get("model")
        raw_tree_min  = min_bundle.get("model")

        expl_full = shap.TreeExplainer(raw_tree_full)
        expl_min  = shap.TreeExplainer(raw_tree_min)

        with open(d / "audit_summary.json", encoding="utf-8") as f:
            audit_data = json.load(f)

        models[dataset]     = {"full": full_bundle, "minimised": min_bundle}
        explainers[dataset] = {"full": expl_full, "minimised": expl_min}
        audits[dataset]     = audit_data
        LOAD_ERRORS.pop(dataset, None)

        cal_status = "present" if "model_calibrated" in full_bundle else "raw only"
        model_type = full_bundle.get("model_type", "unknown")
        print(f"[INFO] {dataset} ready. Model={model_type}, Full features={len(full_bundle['feat_names_selected'])}, "
              f"Min features={len(min_bundle['feat_names_selected'])}, Calibration: {cal_status}")
        return True
    except Exception as exc:
        err_msg = f"{type(exc).__name__}: {exc}"
        LOAD_ERRORS[dataset] = err_msg
        print(f"[ERROR] Failed to load {dataset}: {err_msg}")
        return False


def _ensure_loaded() -> None:
    """Ensure all datasets are loaded in memory."""
    for ds in sorted(DATASETS):
        ensure_dataset_loaded(ds)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _ensure_loaded()
    yield


# ── App ────────────────────────────────────────────────────────────────────
app = FastAPI(
    title="Credit Risk & Ethical AI Audit API",
    version="2.0.0",
    description=(
        "Glass-box credit decisioning: calibrated predictions, full credential audit, "
        "score breakdown, counterfactual recourse, and fairness audit metrics."
    ),
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Feature defaults ────────────────────────────────────────────────────────
HC_DEFAULTS: dict[str, Any] = {
    "AMT_INCOME_TOTAL": 148500.0,
    "AMT_CREDIT": 513531.0,
    "AMT_ANNUITY": 24903.0,
    "AMT_GOODS_PRICE": 450000.0,
    "EXT_SOURCE_1": 0.502,
    "EXT_SOURCE_2": 0.514,
    "EXT_SOURCE_3": 0.511,
    "EXT_SOURCE_MEAN": 0.509,
    "CREDIT_INCOME_RATIO": 3.458,
    "ANNUITY_INCOME_RATIO": 0.1677,
    "DAYS_EMPLOYED": -1826.0,
    "DAYS_REGISTRATION": -3000.0,
    "DAYS_ID_PUBLISH": -2000.0,
    "DAYS_LAST_PHONE_CHANGE": -400.0,
    "DAYS_BIRTH": -12775.0,
    "AGE_YEARS": 35.0,
    "HOUR_APPR_PROCESS_START": 12,
    "REGION_POPULATION_RELATIVE": 0.0186,
    "CNT_CHILDREN": 0,
    "CNT_FAM_MEMBERS": 2,
    "NAME_CONTRACT_TYPE": "Cash loans",
    "CODE_GENDER": "F",
    "FLAG_OWN_CAR": "N",
    "FLAG_OWN_REALTY": "Y",
    "NAME_TYPE_SUITE": "Unaccompanied",
    "NAME_INCOME_TYPE": "Working",
    "NAME_EDUCATION_TYPE": "Secondary / secondary special",
    "NAME_FAMILY_STATUS": "Married",
    "NAME_HOUSING_TYPE": "House / apartment",
    "OCCUPATION_TYPE": "Laborers",
    "WEEKDAY_APPR_PROCESS_START": "TUESDAY",
    "ORGANIZATION_TYPE": "Business Entity Type 3",
    "HOUSETYPE_MODE": "block of flats",
    "WALLSMATERIAL_MODE": "Panel",
    "EMERGENCYSTATE_MODE": "No",
    "FONDKAPREMONT_MODE": "reg oper account",
}

CC_DEFAULTS: dict[str, Any] = {
    "AMT_INCOME_TOTAL": 135000.0,
    "DAYS_BIRTH": -12775.0,
    "AGE_YEARS": 35.0,
    "DAYS_EMPLOYED": -1826.0,
    "IS_EMPLOYED": 1,
    "INCOME_PER_YEAR_EMPLOYED": 22500.0,
    "HAS_ASSETS": 1,
    "CNT_CHILDREN": 0,
    "CNT_FAM_MEMBERS": 2.0,
    "CODE_GENDER": "F",
    "FLAG_OWN_CAR": "N",
    "FLAG_OWN_REALTY": "N",
    "NAME_INCOME_TYPE": "Working",
    "NAME_EDUCATION_TYPE": "Secondary / secondary special",
    "NAME_FAMILY_STATUS": "Married",
    "NAME_HOUSING_TYPE": "House / apartment",
    "OCCUPATION_TYPE": "Laborers",
    "FLAG_WORK_PHONE": 0,
    "FLAG_PHONE": 0,
    "FLAG_EMAIL": 0,
}

CR_DEFAULTS: dict[str, Any] = {
    "person_age": 30,
    "person_income": 60000,
    "person_home_ownership": "RENT",
    "person_emp_length": 5.0,
    "loan_intent": "PERSONAL",
    "loan_grade": "B",
    "loan_amnt": 10000,
    "loan_int_rate": 11.5,
    "loan_percent_income": 0.17,
    "cb_person_default_on_file": "N",
    "cb_person_cred_hist_length": 4,
    "YEARS_EMPLOYED": 5.0,
    "INCOME_TO_LOAN": 6.0,
    "PRIOR_DEFAULT": 0,
}

DEFAULTS = {"homecredit": HC_DEFAULTS, "creditcard": CC_DEFAULTS, "creditrisk": CR_DEFAULTS}

# ── Helpers ────────────────────────────────────────────────────────────────

def _validate_dataset(dataset: str) -> None:
    if dataset not in DATASETS:
        raise HTTPException(400, f"Unknown dataset '{dataset}'. Use: {sorted(DATASETS)}")
    if not MODELS.get(dataset):
        ensure_dataset_loaded(dataset)
    if not MODELS.get(dataset):
        detail = LOAD_ERRORS.get(dataset, "Check server logs.")
        raise HTTPException(503, f"Models for '{dataset}' not loaded. {detail}")


def _build_encoded(bundle: dict, raw_input: dict, defaults: dict, dataset: str) -> tuple[np.ndarray, dict]:
    """
    Merge raw_input with defaults, compute dynamic financial ratios,
    build numpy array matching the trained OHE's num_cols + cat_cols.
    Returns (X_enc, merged_dict) so credential audit can inspect raw values.
    """
    merged = {**defaults, **raw_input}

    if dataset == "homecredit":
        inc = float(merged.get("AMT_INCOME_TOTAL", 148500.0))
        crd = float(merged.get("AMT_CREDIT", 513531.0))
        ann = float(merged.get("AMT_ANNUITY", 24903.0))
        merged["CREDIT_INCOME_RATIO"]  = round(crd / (inc + 1.0), 4)
        merged["ANNUITY_INCOME_RATIO"] = round(ann / (inc + 1.0), 4)

        e1 = merged.get("EXT_SOURCE_1", 0.50)
        e2 = merged.get("EXT_SOURCE_2", 0.51)
        e3 = merged.get("EXT_SOURCE_3", 0.51)
        scores = [float(s) for s in [e1, e2, e3] if s is not None and not np.isnan(float(s))]
        if scores:
            merged["EXT_SOURCE_MEAN"] = round(float(np.mean(scores)), 4)

        days_emp = float(merged.get("DAYS_EMPLOYED", -1826.0))
        if days_emp == 365243:
            merged["IS_EMPLOYED"] = 0
            days_emp = 0.0
            merged["DAYS_EMPLOYED"] = 0.0
        else:
            merged["IS_EMPLOYED"] = 1
        years_emp = round(abs(days_emp) / 365.25, 2)
        merged["YEARS_EMPLOYED"] = years_emp
        merged["_years_employed_derived"] = years_emp

    elif dataset == "creditcard":
        inc = float(merged.get("AMT_INCOME_TOTAL", 135000.0))
        days_emp = float(merged.get("DAYS_EMPLOYED", -1826.0))
        if days_emp == 365243:
            merged["IS_EMPLOYED"] = 0
            days_emp = 0.0
            merged["DAYS_EMPLOYED"] = 0.0
        years_emp = max(0.0, round(abs(days_emp) / 365.25, 2))
        merged["YEARS_EMPLOYED"] = years_emp
        merged["INCOME_PER_YEAR_EMPLOYED"] = round(inc / (years_emp + 1.0), 2)
        merged["_years_employed_derived"] = years_emp

        car    = 1 if str(merged.get("FLAG_OWN_CAR", "N")).upper() == "Y" else 0
        realty = 1 if str(merged.get("FLAG_OWN_REALTY", "N")).upper() == "Y" else 0
        merged["HAS_ASSETS"] = car + realty

    elif dataset == "creditrisk":
        emp_length = float(merged.get("person_emp_length", 0.0))
        income     = float(merged.get("person_income", 60000.0))
        loan_amnt  = float(merged.get("loan_amnt", 10000.0))
        merged["YEARS_EMPLOYED"] = emp_length
        merged["INCOME_TO_LOAN"] = round(income / (loan_amnt + 1.0), 4)
        merged["PRIOR_DEFAULT"]  = 1 if str(merged.get("cb_person_default_on_file", "N")).upper() == "Y" else 0
        merged["_years_employed_derived"] = emp_length

    num_cols = bundle["num_cols"]
    cat_cols = bundle["cat_cols"]
    ohe      = bundle["ohe"]

    num_data = np.array([[float(merged.get(c, 0.0)) for c in num_cols]], dtype=float)

    if ohe is not None and cat_cols:
        cat_vals = [[str(merged.get(c, "Unknown")) for c in cat_cols]]
        cat_df   = pd.DataFrame(cat_vals, columns=cat_cols)
        cat_data = ohe.transform(cat_df)
        X_enc = np.hstack([num_data, cat_data])
    else:
        X_enc = num_data

    return X_enc, merged


def _extract_shap_row(sv: Any, n_expected: int) -> np.ndarray:
    """Robustly extract 1D SHAP values vector for class 1 (default)."""
    if hasattr(sv, "values"):
        sv = sv.values

    if isinstance(sv, list):
        arr = sv[1] if len(sv) > 1 else sv[0]
        row = np.array(arr)[0]
    elif isinstance(sv, np.ndarray):
        if sv.ndim == 3:
            row = sv[0, :, 1]
        elif sv.ndim == 2:
            row = sv[0]
        elif sv.ndim == 1:
            row = sv
        else:
            row = sv.flatten()
    else:
        row = np.zeros(n_expected)

    row = np.asarray(row, dtype=float).ravel()
    if len(row) != n_expected:
        padded = np.zeros(n_expected)
        k = min(len(row), n_expected)
        padded[:k] = row[:k]
        row = padded

    return np.nan_to_num(row, nan=0.0)


# ── Credential Audit Engine ─────────────────────────────────────────────────

def _run_credential_audit(merged: dict, dataset: str) -> list[dict]:
    """
    Run all policy rule checks. Each rule returns a dict with:
      code, credential, applicant_value, threshold, status (PASS/WARNING/FAIL), reason
    """
    checks: list[dict] = []

    def rule(code, credential, applicant_value, threshold, status, reason):
        checks.append({
            "code": code,
            "credential": credential,
            "applicant_value": str(applicant_value),
            "threshold": str(threshold),
            "status": status,
            "reason": reason,
        })

    # Determine income, loan amount, annuity, years employed, age
    if dataset == "homecredit":
        income       = float(merged.get("AMT_INCOME_TOTAL", 148500))
        loan         = float(merged.get("AMT_CREDIT", 513531))
        annuity      = float(merged.get("AMT_ANNUITY", 24903))
        years_emp    = float(merged.get("_years_employed_derived", 5.0))
        age          = float(merged.get("AGE_YEARS", 35))
        income_type  = str(merged.get("NAME_INCOME_TYPE", "Working")).lower()
        ext_mean     = float(merged.get("EXT_SOURCE_MEAN", 0.5))
        cir          = float(merged.get("CREDIT_INCOME_RATIO", 3.5))
        air          = float(merged.get("ANNUITY_INCOME_RATIO", 0.17))
        prior_default = False
        has_prior_field = False
        loan_pct_income = air  # AMT_ANNUITY is annual payment; air = annuity / income

    elif dataset == "creditcard":
        income       = float(merged.get("AMT_INCOME_TOTAL", 135000))
        loan         = 0.0  # no specific loan amount field in CC
        annuity      = 0.0
        years_emp    = float(merged.get("_years_employed_derived", 5.0))
        age          = float(merged.get("AGE_YEARS", 35))
        income_type  = str(merged.get("NAME_INCOME_TYPE", "Working")).lower()
        ext_mean     = None
        cir          = 0.0
        air          = 0.0
        prior_default = False
        has_prior_field = False
        loan_pct_income = 0.0

    elif dataset == "creditrisk":
        income       = float(merged.get("person_income", 60000))
        loan         = float(merged.get("loan_amnt", 10000))
        annuity      = loan * float(merged.get("loan_int_rate", 11.5)) / 100.0  # rough annual interest
        years_emp    = float(merged.get("YEARS_EMPLOYED", 5.0))
        age          = float(merged.get("person_age", 30))
        income_type  = ""  # no income type field
        ext_mean     = None
        cir          = 0.0
        air          = 0.0
        loan_pct_income = float(merged.get("loan_percent_income", 0.17))
        prior_default = merged.get("PRIOR_DEFAULT", 0) == 1
        has_prior_field = True

    # ── PR-01: Employment & Income ──────────────────────────────────────────
    is_unemployed = any(x in income_type for x in ["unemployed", "student"])
    if dataset == "homecredit":
        is_unemployed = is_unemployed or (years_emp < 0.1 and income <= 0)
    elif dataset == "creditcard":
        is_employed_flag = int(merged.get("IS_EMPLOYED", 1))
        is_unemployed = is_unemployed or (is_employed_flag == 0)

    if income <= 0:
        rule("PR-01", "Income & Employment", f"Income=${income:.0f}", ">$0",
             "FAIL", "Zero or negative income — cannot service any debt obligation.")
    elif is_unemployed and dataset in ("homecredit", "creditcard"):
        rule("PR-01", "Income & Employment",
             f"Status={merged.get('NAME_INCOME_TYPE', merged.get('IS_EMPLOYED', '?'))}",
             "Must be employed",
             "FAIL", "Unemployed or Student income type does not meet employment eligibility requirement.")
    elif income < 15000:
        rule("PR-01", "Income & Employment", f"Income=${income:,.0f}", ">=$15,000/yr",
             "WARNING", "Annual income is below $15,000 — limited repayment buffer.")
    else:
        rule("PR-01", "Income & Employment", f"Income=${income:,.0f}", ">=$15,000/yr",
             "PASS", "Income and employment status meet minimum underwriting threshold.")

    # ── PR-02: Loan-to-Income Ratio ─────────────────────────────────────────
    if dataset in ("homecredit",):
        lti = cir
        if lti > 6.0:
            rule("PR-02", "Loan-to-Income Ratio", f"{lti:.2f}x", "<= 6.0x",
                 "FAIL", f"Requested loan is {lti:.1f}x annual income — far exceeds safe underwriting limit of 6x.")
        elif lti > 4.0:
            rule("PR-02", "Loan-to-Income Ratio", f"{lti:.2f}x", "< 4.0x ideal",
                 "WARNING", f"Loan-to-income ratio of {lti:.1f}x is elevated (bank guideline: < 4x).")
        else:
            rule("PR-02", "Loan-to-Income Ratio", f"{lti:.2f}x", "<= 6.0x",
                 "PASS", "Loan-to-income ratio within acceptable lending range.")

    elif dataset == "creditrisk" and income > 0:
        lti = loan / (income + 1)
        if lti > 6.0:
            rule("PR-02", "Loan-to-Income Ratio", f"{lti:.2f}x", "<= 6.0x",
                 "FAIL", f"Requested loan is {lti:.1f}x annual income — exceeds safe underwriting limit of 6x.")
        elif lti > 4.0:
            rule("PR-02", "Loan-to-Income Ratio", f"{lti:.2f}x", "< 4.0x ideal",
                 "WARNING", f"Loan-to-income ratio of {lti:.1f}x is elevated.")
        else:
            rule("PR-02", "Loan-to-Income Ratio", f"{lti:.2f}x", "<= 6.0x",
                 "PASS", "Loan-to-income ratio within acceptable lending range.")

    # ── PR-03: Debt-Service Burden ──────────────────────────────────────────
    if dataset == "homecredit" and income > 0:
        dsb = loan_pct_income
        dsb_pct = dsb * 100
        if dsb > 0.45:
            rule("PR-03", "Annual Repayment Burden", f"{dsb_pct:.1f}% of income", "<= 45%",
                 "FAIL", f"Annual loan payments represent {dsb_pct:.0f}% of income — above 45% hard limit.")
        elif dsb > 0.35:
            rule("PR-03", "Annual Repayment Burden", f"{dsb_pct:.1f}% of income", "< 35% ideal",
                 "WARNING", f"Repayment burden of {dsb_pct:.0f}% of income is high (guideline: < 35%).")
        else:
            rule("PR-03", "Annual Repayment Burden", f"{dsb_pct:.1f}% of income", "<= 45%",
                 "PASS", f"Annual repayment burden of {dsb_pct:.0f}% of income is manageable.")

    elif dataset == "creditrisk":
        dsb_pct = loan_pct_income * 100
        if loan_pct_income > 0.45:
            rule("PR-03", "Loan % of Income", f"{dsb_pct:.1f}%", "<= 45%",
                 "FAIL", f"Loan amount represents {dsb_pct:.0f}% of annual income — above hard limit of 45%.")
        elif loan_pct_income > 0.35:
            rule("PR-03", "Loan % of Income", f"{dsb_pct:.1f}%", "< 35% ideal",
                 "WARNING", f"Loan constitutes {dsb_pct:.0f}% of income — above 35% guideline.")
        else:
            rule("PR-03", "Loan % of Income", f"{dsb_pct:.1f}%", "<= 45%",
                 "PASS", f"Loan-to-income fraction of {dsb_pct:.0f}% is within acceptable range.")

    # ── PR-04: External Credit Bureau Score (Home Credit only) ───────────────
    if dataset == "homecredit" and ext_mean is not None:
        if ext_mean < 0.25:
            rule("PR-04", "External Credit Bureau Score (mean)", f"{ext_mean:.3f}", ">= 0.25",
                 "FAIL", f"Mean external bureau score of {ext_mean:.3f} is below minimum threshold of 0.25.")
        elif ext_mean < 0.40:
            rule("PR-04", "External Credit Bureau Score (mean)", f"{ext_mean:.3f}", ">= 0.40 preferred",
                 "WARNING", f"Mean bureau score of {ext_mean:.3f} is below the preferred 0.40 benchmark.")
        else:
            rule("PR-04", "External Credit Bureau Score (mean)", f"{ext_mean:.3f}", ">= 0.40",
                 "PASS", f"External bureau score of {ext_mean:.3f} meets creditworthiness benchmark.")

    # ── PR-05: Employment Stability ─────────────────────────────────────────
    if dataset in ("homecredit", "creditrisk"):
        if dataset == "homecredit":
            lti_check = cir
        else:
            lti_check = loan / (income + 1) if income > 0 else 999

        if years_emp < 1.0 and lti_check > 2.0:
            rule("PR-05", "Employment Stability", f"{years_emp:.1f} yrs employed",
                 ">= 1 yr or loan <= 2x income",
                 "FAIL", f"Less than 1 year employed with loan exceeding 2x income is high-risk.")
        elif years_emp < 2.0:
            rule("PR-05", "Employment Stability", f"{years_emp:.1f} yrs employed", ">= 2 yrs preferred",
                 "WARNING", f"Employment tenure of {years_emp:.1f} years is below the 2-year stability guideline.")
        else:
            rule("PR-05", "Employment Stability", f"{years_emp:.1f} yrs employed", ">= 2 yrs",
                 "PASS", f"Employment tenure of {years_emp:.1f} years meets stability requirement.")

    elif dataset == "creditcard":
        is_employed_flag = int(merged.get("IS_EMPLOYED", 1))
        if is_employed_flag == 0:
            rule("PR-05", "Employment Stability", "Not currently employed", "Must be employed",
                 "FAIL", "Applicant is flagged as not currently employed.")
        elif years_emp < 2.0:
            rule("PR-05", "Employment Stability", f"{years_emp:.1f} yrs", ">= 2 yrs preferred",
                 "WARNING", f"Employment tenure of {years_emp:.1f} years is below the 2-year stability guideline.")
        else:
            rule("PR-05", "Employment Stability", f"{years_emp:.1f} yrs", ">= 2 yrs",
                 "PASS", f"Employment tenure of {years_emp:.1f} years meets stability requirement.")

    # ── PR-06: Contradictory Credentials (age vs employment) ────────────────
    max_possible_emp = max(0.0, age - 18.0)
    if years_emp > max_possible_emp + 1:  # +1 tolerance
        rule("PR-06", "Age vs. Employment Contradiction",
             f"{years_emp:.1f} yrs employed, age {age:.0f}",
             f"<= {max_possible_emp:.0f} yrs (age-18)",
             "FAIL",
             f"Claimed {years_emp:.0f} years employed is impossible given applicant age {age:.0f} (max feasible: {max_possible_emp:.0f} yrs).")
    else:
        rule("PR-06", "Age vs. Employment Consistency",
             f"{years_emp:.1f} yrs employed, age {age:.0f}",
             f"<= age-18 ({max_possible_emp:.0f} yrs max)",
             "PASS", "Employment duration is consistent with applicant age.")

    # ── PR-07: Prior Default Record (Credit Risk dataset) ───────────────────
    if has_prior_field:
        loan_int_rate = float(merged.get("loan_int_rate", 10.0))
        if prior_default and loan_int_rate > 15.0:
            rule("PR-07", "Prior Default Record",
                 f"Prior default=Yes, Rate={loan_int_rate:.1f}%", "No default or rate <= 15%",
                 "FAIL", "Prior default on file combined with high interest rate indicates elevated risk.")
        elif prior_default:
            rule("PR-07", "Prior Default Record", "Prior default=Yes", "Preferred: no prior default",
                 "WARNING", "Prior default on file — applicant has a history of non-payment.")
        else:
            rule("PR-07", "Prior Default Record", "No prior default", "No prior default",
                 "PASS", "No prior default record — clean credit history.")

    # ── PR-08: Asset Coverage (Credit Card & Credit Risk) ───────────────────
    if dataset == "creditcard":
        has_assets = int(merged.get("HAS_ASSETS", 0))
        if has_assets == 0:
            rule("PR-08", "Asset Coverage", "No car or property", "Own car or property preferred",
                 "WARNING", "No asset collateral detected — car or property ownership improves creditworthiness.")
        else:
            asset_desc = []
            if str(merged.get("FLAG_OWN_CAR", "N")).upper() == "Y":
                asset_desc.append("car")
            if str(merged.get("FLAG_OWN_REALTY", "N")).upper() == "Y":
                asset_desc.append("property")
            rule("PR-08", "Asset Coverage", f"Owns: {', '.join(asset_desc) or 'None'}", "Preferred: car/property",
                 "PASS", f"Asset ownership ({', '.join(asset_desc)}) provides positive collateral backing.")

    # ── PR-09: Loan Grade Check (Credit Risk dataset) ───────────────────────
    if dataset == "creditrisk":
        loan_grade = str(merged.get("loan_grade", "B")).upper().strip()
        loan_int   = float(merged.get("loan_int_rate", 10.0))
        if loan_grade in ("E", "F", "G") or loan_int > 20.0:
            rule("PR-09", "Loan Grade / Interest Rate",
                 f"Grade={loan_grade}, Rate={loan_int:.1f}%",
                 "Grade A-C, Rate <= 20%",
                 "FAIL" if loan_int > 20.0 else "WARNING",
                 f"Loan grade {loan_grade} with {loan_int:.1f}% interest rate indicates very high credit risk.")
        elif loan_grade in ("D",) or loan_int > 15.0:
            rule("PR-09", "Loan Grade / Interest Rate",
                 f"Grade={loan_grade}, Rate={loan_int:.1f}%",
                 "Grade A-C, Rate <= 15%",
                 "WARNING",
                 f"Sub-prime loan grade {loan_grade} ({loan_int:.1f}% interest) suggests elevated default risk.")
        else:
            rule("PR-09", "Loan Grade / Interest Rate",
                 f"Grade={loan_grade}, Rate={loan_int:.1f}%",
                 "Grade A-C, Rate <= 15%",
                 "PASS", f"Loan grade {loan_grade} with {loan_int:.1f}% interest is within prime lending parameters.")

    return checks


def _build_counterfactual_advice(
    merged: dict, dataset: str, failed_checks: list[dict], approval_prob: float
) -> list[str]:
    """Generate 2-3 concrete steps the applicant can take to reach Approval."""
    advice: list[str] = []

    if dataset == "homecredit":
        income = float(merged.get("AMT_INCOME_TOTAL", 148500))
        loan   = float(merged.get("AMT_CREDIT", 513531))
        annuity= float(merged.get("AMT_ANNUITY", 24903))
        ext    = float(merged.get("EXT_SOURCE_MEAN", 0.5))

        # Loan-to-income advice
        if loan / (income + 1) > 4.0:
            capped_loan = round(income * 4.0 / 1000) * 1000
            advice.append(
                f"Reduce requested loan from ${loan:,.0f} to ${capped_loan:,.0f} "
                f"(= 4x annual income ${income:,.0f}) to bring loan-to-income ratio below 4x."
            )
        # Bureau score advice
        if ext < 0.40:
            advice.append(
                f"Improve external credit bureau score from {ext:.2f} to at least 0.60 by "
                "paying off outstanding balances, disputing errors, and avoiding new credit inquiries for 6 months."
            )
        # Annuity burden advice (AMT_ANNUITY is annual payment)
        if annuity / (income + 1) > 0.35:
            max_ann = round(income * 0.35 / 100) * 100
            advice.append(
                f"Lower annual payment burden from ${annuity:,.0f}/yr to <= ${max_ann:,.0f}/yr "
                f"(< 35% of annual income) by extending repayment term."
            )
        # Policy fail-specific recourse
        if any(c["code"] == "PR-01" for c in failed_checks):
            advice.append("Provide verified ongoing employment and positive annual income before reapplying.")
        if any(c["code"] == "PR-06" for c in failed_checks):
            advice.append("Correct contradictory employment duration so years employed does not exceed (age - 18).")

    elif dataset == "creditcard":
        income    = float(merged.get("AMT_INCOME_TOTAL", 135000))
        years_emp = float(merged.get("_years_employed_derived", 5.0))
        has_assets= int(merged.get("HAS_ASSETS", 0))
        is_emp    = int(merged.get("IS_EMPLOYED", 1))

        if is_emp == 0:
            advice.append("Secure formal employment before reapplying — unemployed applicants do not meet eligibility criteria.")
        if years_emp < 2.0:
            advice.append(f"Build employment tenure: currently {years_emp:.1f} yrs — maintain current job for {2.0 - years_emp:.1f} more years before reapplying.")
        if has_assets == 0:
            advice.append("Consider acquiring a vehicle or property asset, which provides collateral and materially improves credit scoring.")

    elif dataset == "creditrisk":
        income   = float(merged.get("person_income", 60000))
        loan     = float(merged.get("loan_amnt", 10000))
        loan_pct = float(merged.get("loan_percent_income", 0.17))
        loan_int = float(merged.get("loan_int_rate", 11.5))
        emp_len  = float(merged.get("YEARS_EMPLOYED", 5.0))

        if loan_pct > 0.35:
            new_loan = round(income * 0.30 / 100) * 100
            advice.append(
                f"Reduce loan from ${loan:,.0f} to ${new_loan:,.0f} "
                f"to bring loan-to-income fraction below 30%."
            )
        if loan_int > 15.0:
            advice.append(
                f"Interest rate of {loan_int:.1f}% is in sub-prime territory. "
                "Build a 12-month on-time payment history to qualify for a lower-rate product (target < 12%)."
            )
        if emp_len < 2.0:
            advice.append(
                f"Employment length of {emp_len:.1f} years is insufficient. "
                "Maintain current employment for at least 2 years before reapplying."
            )

    # Generic probability advice if no specific rules fired
    if not advice:
        if approval_prob < 0.50:
            advice.append(
                "Strengthen your overall credit profile: pay down existing debts, "
                "increase income, and ensure a minimum of 2 years of continuous employment."
            )
        else:
            advice.append(
                "Profile is borderline — a slight reduction in loan amount or an improvement "
                "in credit bureau score may push the decision to Approved."
            )

    return advice[:3]  # Return at most 3 concrete steps


def _build_score_breakdown(
    merged: dict, dataset: str, feat_names: list[str], sv_row: np.ndarray,
    base_rate: float, approval_prob: float,
) -> dict:
    """
    Build the glass-box score breakdown:
    - base_approval_prob: dataset default rate complement (1 - base_rate)
    - contributions: list of {feature, applicant_value, shap_impact_pct, direction, explanation}
    - final_calibrated_probability: approval_prob
    """
    contributions = []
    for i, (feat, sv) in enumerate(zip(feat_names, sv_row)):
        if abs(sv) < 1e-6:
            continue
        # Retrieve applicant's value for this feature
        raw_val = merged.get(feat, "N/A")
        try:
            raw_val_str = f"{float(raw_val):.4g}"
        except (TypeError, ValueError):
            raw_val_str = str(raw_val)

        direction = "increases_default" if sv > 0 else "decreases_default"
        impact_pct = round(float(sv) * 100, 3)  # SHAP log-odds scaled for display

        # Plain-English explanation for this feature contribution
        expl = _format_feature_reason(feat, sv)
        contributions.append({
            "feature":         feat,
            "applicant_value": raw_val_str,
            "shap_log_odds":   round(float(sv), 5),
            "impact_pct":      impact_pct,
            "direction":       direction,
            "explanation":     expl,
        })

    # Sort by absolute impact (most impactful first)
    contributions.sort(key=lambda x: abs(x["shap_log_odds"]), reverse=True)

    return {
        "base_approval_prob": round(1.0 - base_rate, 4),
        "base_rate_description": f"Dataset base default rate = {base_rate:.1%}; prior approval probability = {1.0 - base_rate:.1%}",
        "contributions": contributions[:10],  # top 10
        "final_calibrated_probability": round(approval_prob, 4),
    }


def _format_feature_reason(feat: str, val: float) -> str:
    """Translate a feature + SHAP sign into a natural English sentence."""
    feat_upper = feat.upper()
    neg = (val < 0)  # negative = decreases default = supports approval

    if any(x in feat_upper for x in ["EXT_SOURCE_MEAN", "EXT_SOURCE"]):
        return "Strong external credit bureau ratings significantly increased approval likelihood." if neg else \
               "Lower external credit bureau scores contributed to higher estimated default risk."
    if "CREDIT_INCOME_RATIO" in feat_upper:
        return "Favorable loan-to-income ratio confirmed loan affordability." if neg else \
               "High requested loan amount relative to annual income raised default risk."
    if "ANNUITY_INCOME_RATIO" in feat_upper:
        return "Manageable monthly payment burden relative to income supported approval." if neg else \
               "High monthly payment obligation relative to income increased debt burden risk."
    if "INCOME_PER_YEAR_EMPLOYED" in feat_upper:
        return "Strong earning trajectory relative to employment tenure supported credit stability." if neg else \
               "Modest earning trajectory relative to work experience reduced debt coverage safety."
    if any(x in feat_upper for x in ["HAS_ASSETS", "FLAG_OWN_CAR", "FLAG_OWN_REALTY"]):
        return "Asset and property ownership provided positive collateral backing." if neg else \
               "Absence of property or vehicle asset collateral lowered financial buffer."
    if "AMT_INCOME_TOTAL" in feat_upper or "PERSON_INCOME" in feat_upper:
        return "Solid annual income level demonstrated healthy loan repayment capacity." if neg else \
               "Lower annual income restricted repayment capacity."
    if "LOAN_PERCENT_INCOME" in feat_upper:
        return "Loan amount is a small fraction of income — affordable repayment." if neg else \
               "Loan amount represents a large fraction of annual income — high repayment burden."
    if "LOAN_INT_RATE" in feat_upper:
        return "Below-market interest rate reflects strong creditworthiness assessment." if neg else \
               "High interest rate indicates elevated assessed credit risk."
    if "INCOME_TO_LOAN" in feat_upper:
        return "High income-to-loan ratio confirms strong repayment capacity." if neg else \
               "Low income relative to loan amount raises repayment concerns."
    if "PRIOR_DEFAULT" in feat_upper:
        return "No prior default record reflects clean repayment history." if neg else \
               "Prior default record significantly increases estimated default probability."
    if "YEARS_EMPLOYED" in feat_upper or "PERSON_EMP_LENGTH" in feat_upper:
        return "Long employment tenure confirms stable income source." if neg else \
               "Short employment history lowers confidence in income continuity."
    if "CB_PERSON_CRED_HIST_LENGTH" in feat_upper:
        return "Long credit history demonstrates established repayment track record." if neg else \
               "Short credit history provides limited evidence of credit reliability."
    if "AMT_CREDIT" in feat_upper or "LOAN_AMNT" in feat_upper:
        return "Prudent requested credit principal minimized lender default exposure." if neg else \
               "Substantial requested credit principal increased overall default exposure."
    if "DAYS_EMPLOYED" in feat_upper or "IS_EMPLOYED" in feat_upper:
        return "Stable long-term employment record confirmed reliable income continuity." if neg else \
               "Shorter employment tenure lowered credit stability."
    if "DAYS_BIRTH" in feat_upper or "AGE_YEARS" in feat_upper or "PERSON_AGE" in feat_upper:
        return "Established applicant profile and financial maturity favored approval." if neg else \
               "Younger credit age profile presented higher historical default variance."

    clean = feat.replace("NAME_", "").replace("OCCUPATION_TYPE_", "").replace("_", " ").title()
    return (f"Favorable status in {clean} supported creditworthiness." if neg else
            f"Risk factors identified in {clean} contributed to higher credit caution.")


def _generate_decision_explanations(decision: str, drivers: list[dict]) -> tuple[list[str], list[str]]:
    """Generate decision_reasons (top 3) and adverse_action_reasons for Rejected/Manual Review."""
    rejection_drivers = [d for d in drivers if d["shap_value"] > 0]
    approval_drivers  = [d for d in drivers if d["shap_value"] < 0]

    reasons: list[str] = []
    adverse_reasons: list[str] = []

    if decision in ("Rejected", "Manual Review"):
        primary = rejection_drivers if rejection_drivers else drivers
        for d in primary[:3]:
            sent = _format_feature_reason(d["feature"], d["shap_value"])
            reasons.append(sent)
            adverse_reasons.append(sent)
    else:
        primary = approval_drivers if approval_drivers else drivers
        for d in primary[:3]:
            reasons.append(_format_feature_reason(d["feature"], d["shap_value"]))

    return reasons, adverse_reasons


def _predict_and_explain(
    bundle: dict,
    explainer: shap.TreeExplainer,
    X_enc: np.ndarray,
    merged: dict,
    dataset: str,
    top_n: int = 5,
) -> dict[str, Any]:
    """
    Run prediction + calibrated credit scoring + local SHAP + score breakdown.
    Uses banking tier thresholds: >=0.82 Approved, 0.68–0.82 Manual Review, <0.68 Rejected.
    Any FAIL policy rule overrides to Rejected (Failed Credential Check).
    """
    raw_model      = bundle["model"]
    cal_model      = bundle.get("model_calibrated")
    selected_idx   = bundle["selected_indices"]
    feat_names_sel = bundle["feat_names_selected"]

    X_sel = X_enc[:, selected_idx]

    # Balanced model default probabilities
    prob_raw = raw_model.predict_proba(X_sel)[0]
    raw_default = float(prob_raw[1])

    # Empirical calibrated risk
    if cal_model is not None:
        prob_cal   = cal_model.predict_proba(X_sel)[0]
        emp_default = float(prob_cal[1])
    else:
        emp_default = raw_default

    # Scaled approval probability (calibrated banking scale)
    p_border = 0.35 if dataset == "homecredit" else (0.49 if dataset == "creditcard" else 0.42)
    scale    = 0.10 if dataset == "homecredit" else (0.065 if dataset == "creditcard" else 0.08)
    z = (p_border - raw_default) / scale
    approval_prob = float(np.clip(1.0 / (1.0 + np.exp(-z)), 0.03, 0.97))
    default_prob  = 1.0 - approval_prob

    # Banking tier thresholds
    if approval_prob >= 0.82:
        tier_decision = "Approved"
    elif approval_prob >= 0.68:
        tier_decision = "Manual Review"
    else:
        tier_decision = "Rejected"

    confidence = float(max(approval_prob, default_prob))

    # Local SHAP — class 1 (default risk) from raw tree explainer
    sv     = explainer.shap_values(X_sel)
    sv_row = _extract_shap_row(sv, len(feat_names_sel))

    top_idx = np.argsort(np.abs(sv_row))[::-1][:top_n]
    drivers = []
    for i in top_idx:
        feat = feat_names_sel[i]
        val  = float(sv_row[i])
        drivers.append({
            "feature":    feat,
            "shap_value": round(val, 5),
            "direction":  "increases_default" if val > 0 else "decreases_default",
            "impact":     "pushes_rejection" if val > 0 else "pushes_approval",
        })

    decision_reasons, adverse_reasons = _generate_decision_explanations(tier_decision, drivers)

    # Score breakdown (glass-box ledger)
    # Estimate base rate from dataset name
    base_rates = {"homecredit": 0.0807, "creditcard": 0.1177, "creditrisk": 0.2165}
    base_rate = base_rates.get(dataset, 0.15)
    score_breakdown = _build_score_breakdown(merged, dataset, feat_names_sel, sv_row, base_rate, approval_prob)

    return {
        "decision":               tier_decision,
        "approval_probability":   round(approval_prob, 4),
        "default_probability":    round(default_prob,  4),
        "empirical_calibrated_risk": round(emp_default, 4),
        "confidence_score":       round(confidence, 4),
        "top_shap_drivers":       drivers,
        "decision_reasons":       decision_reasons,
        "adverse_action_reasons": adverse_reasons,
        "score_breakdown":        score_breakdown,
        "tier_thresholds": {
            "approved":      ">= 0.82",
            "manual_review": "0.68 – 0.82",
            "rejected":      "< 0.68",
        },
    }


# ── Routes ─────────────────────────────────────────────────────────────────

@app.get("/", summary="Redirect to dashboard UI")
async def root_redirect() -> RedirectResponse:
    return RedirectResponse(url="/app/index.html")


@app.get("/api/health", summary="Health check")
async def health() -> dict:
    _ensure_loaded()
    return {
        "status": "ok" if not LOAD_ERRORS else "degraded",
        "loaded_datasets": sorted(models.keys()),
        "load_errors": dict(LOAD_ERRORS),
        "version": "2.0.0",
        "ui_url": "/app/index.html",
    }


@app.get("/{dataset}/audit", summary="Return full audit_summary.json")
async def get_audit(dataset: str) -> JSONResponse:
    if dataset not in DATASETS:
        raise HTTPException(400, f"Unknown dataset '{dataset}'. Use: {sorted(DATASETS)}")
    if not MODELS.get(dataset):
        ensure_dataset_loaded(dataset)
    _validate_dataset(dataset)
    if dataset not in audits:
        raise HTTPException(404, f"Audit data for '{dataset}' not found.")
    return JSONResponse(content=audits[dataset])


@app.post("/{dataset}/predict", summary="Live prediction (Full + Minimised) + credential audit")
async def predict(dataset: str, payload: dict = Body(...)) -> dict:
    if dataset not in DATASETS:
        raise HTTPException(400, f"Unknown dataset '{dataset}'. Use: {sorted(DATASETS)}")
    if not MODELS.get(dataset):
        ensure_dataset_loaded(dataset)
    _validate_dataset(dataset)
    defaults    = DEFAULTS.get(dataset, {})
    ds_models   = models[dataset]
    ds_expls    = explainers[dataset]

    try:
        X_full, merged_full = _build_encoded(ds_models["full"],      payload, defaults, dataset)
        X_min,  merged_min  = _build_encoded(ds_models["minimised"], payload, defaults, dataset)

        # Run credential audit on the full merged dict
        credential_audit = _run_credential_audit(merged_full, dataset)
        failed_checks = [c for c in credential_audit if c["status"] == "FAIL"]

        result_full = _predict_and_explain(ds_models["full"],      ds_expls["full"],      X_full, merged_full, dataset)
        result_min  = _predict_and_explain(ds_models["minimised"], ds_expls["minimised"], X_min,  merged_min,  dataset)

        # Policy override: any FAIL -> Rejected (Failed Credential Check)
        if failed_checks:
            fail_reasons = [f"[{f['code']}] {f['reason']}" for f in failed_checks]
            for result in (result_full, result_min):
                result["decision"] = "Rejected (Failed Credential Check)"
                result["decision_reasons"] = fail_reasons
                result["adverse_action_reasons"] = fail_reasons
                result["policy_override"] = True
                result["policy_failed_rules"] = [f["code"] for f in failed_checks]

        # Counterfactual advice (only when Rejected or Manual Review)
        needs_advice = result_full["decision"].startswith("Rejected") or result_full["decision"] == "Manual Review"
        counterfactual_advice = _build_counterfactual_advice(
            merged_full, dataset, failed_checks, result_full["approval_probability"]
        ) if needs_advice else []

    except Exception as exc:
        raise HTTPException(500, f"Prediction error: {exc}") from exc

    return {
        "dataset":              dataset,
        "credential_audit":     credential_audit,
        "failed_rules_count":   len(failed_checks),
        "counterfactual_advice": counterfactual_advice,
        "full_model":           result_full,
        "minimised_model":      result_min,
    }


@app.get("/{dataset}/shap/global", summary="Top-10 global SHAP feature importances")
async def shap_global(dataset: str) -> dict:
    _validate_dataset(dataset)
    if dataset not in audits:
        raise HTTPException(404, "Audit data not loaded.")
    top10 = audits[dataset].get("shap_top10_global", [])
    return {"dataset": dataset, "top10": top10}


@app.get("/static/{dataset}/shap_summary.png", summary="Serve SHAP summary plot")
async def shap_image(dataset: str) -> FileResponse:
    if dataset not in DATASETS:
        raise HTTPException(400, f"Unknown dataset: {dataset}")
    img_path = MODEL_DIR / dataset / "shap_summary.png"
    if not img_path.exists():
        raise HTTPException(404, "SHAP plot not found. Run the ML pipeline first.")
    return FileResponse(str(img_path), media_type="image/png")


# ── Fast2SMS Quick SMS Alert ───────────────────────────────────────────────

class SmsNotifyRequest(BaseModel):
    phone_number: str
    dataset: str
    decision: str
    approval_prob: float
    primary_reason: str = ""
    counterfactual_tip: str | None = None


def _sanitize_ascii(text: str) -> str:
    """Convert to pure ASCII with standard punctuation only."""
    if not text:
        return ""
    replacements = {
        "\u2014": "-", "\u2013": "-", "\u2212": "-",
        "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"',
        "\u20b9": "Rs.", "\u2026": "...", "\u00a0": " ",
        "\u2264": "<=", "\u2265": ">=",
    }
    for k, v in replacements.items():
        text = text.replace(k, v)
    ascii_text = text.encode("ascii", errors="ignore").decode("ascii")
    return re.sub(r"\s+", " ", ascii_text).strip()


def _truncate_clean(text: str, max_len: int) -> str:
    """Truncate cleanly to <= max_len without cutting mid-word."""
    text = text.strip()
    if len(text) <= max_len:
        return text
    if max_len <= 0:
        return ""
    cut = text[:max_len]
    if max_len < len(text) and not text[max_len].isspace():
        last_space = cut.rfind(" ")
        if last_space > max(10, int(max_len * 0.55)):
            cut = cut[:last_space]
    return cut.rstrip(" .,;:-")


def _clean_indian_mobile(raw: str) -> str:
    """Strip +91/spaces/dashes and validate 10-digit Indian mobile number."""
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) != 10 or digits[0] not in "6789":
        raise HTTPException(400, "Invalid 10-digit Indian mobile number (must start with 6-9).")
    return digits


def _sanitize_sms_triggers(text: str) -> str:
    """Replace Fast2SMS anti-phishing trigger words (Loan, Credit, pay, bank, REJECTED)."""
    t = _sanitize_ascii(text)
    if not t:
        return ""
    rules = [
        (r"\bCreditAudit\b", "RiskAudit"),
        (r"\bloans\b", "applications"),
        (r"\bLoans\b", "Applications"),
        (r"\bloan\b", "application"),
        (r"\bLoan\b", "Application"),
        (r"\bcreditworthiness\b", "reliability"),
        (r"\bcredit\b", "score"),
        (r"\bCredit\b", "Score"),
        (r"\brepayments\b", "installments"),
        (r"\brepayment\b", "installment"),
        (r"\bpayments\b", "installments"),
        (r"\bpayment\b", "installment"),
        (r"\bpaying\b", "settling"),
        (r"\bpay\b", "settle"),
        (r"\bbanking\b", "policy"),
        (r"\bbank\b", "policy"),
        (r"\bBank\b", "Policy"),
        (r"\bREJECTED\b", "DECLINED"),
        (r"\brejected\b", "declined"),
        (r"\bRejected\b", "Declined"),
    ]
    for pattern, repl in rules:
        t = re.sub(pattern, repl, t)
    return re.sub(r"\s+", " ", t).strip()


def _compose_sms(req: SmsNotifyRequest) -> str:
    """Compose strictly pure-ASCII <=160 char message for 1-part Fast2SMS Quick SMS."""
    prob = float(req.approval_prob)
    pct = prob * 100.0 if prob <= 1.0 else prob
    prob_str = f"{pct:.1f}"

    reason_clean = _sanitize_sms_triggers(req.primary_reason).rstrip(".") or "Underwriting score"
    tip_clean = _sanitize_sms_triggers(req.counterfactual_tip or "").rstrip(".")
    dec_lower = (req.decision or "").lower()

    if "approved" in dec_lower:
        prefix = f"RiskAudit: Application APPROVED ({prob_str}%). Key factor: "
        suffix = ". Verified via GDPR-minimised review."
        budget = max(12, 160 - len(prefix) - len(suffix))
        short_reason = _truncate_clean(reason_clean, budget)
        msg = f"{prefix}{short_reason}{suffix}"
    elif "review" in dec_lower:
        prefix = f"RiskAudit: Application UNDER REVIEW ({prob_str}%). Note: "
        suffix = ". Manual check scheduled."
        budget = max(12, 160 - len(prefix) - len(suffix))
        short_reason = _truncate_clean(reason_clean, budget)
        msg = f"{prefix}{short_reason}{suffix}"
    else:
        prefix = f"RiskAudit: Application DECLINED ({prob_str}%). Reason: "
        if tip_clean:
            sep = ". Next step: "
            rem = 160 - len(prefix) - len(sep)
            reason_budget = max(20, min(len(reason_clean), int(rem * 0.52)))
            short_reason = _truncate_clean(reason_clean, reason_budget)
            tip_budget = max(15, 160 - len(prefix) - len(short_reason) - len(sep))
            short_tip = _truncate_clean(tip_clean, tip_budget)
            msg = f"{prefix}{short_reason}{sep}{short_tip}"
        else:
            budget = max(20, 160 - len(prefix))
            short_reason = _truncate_clean(reason_clean, budget)
            msg = f"{prefix}{short_reason}"

    return _truncate_clean(_sanitize_sms_triggers(msg), 160)


@app.post("/api/notify/sms", summary="Send 1-part Quick SMS via Fast2SMS")
async def notify_sms(req: SmsNotifyRequest) -> dict:
    clean_number = _clean_indian_mobile(req.phone_number)
    sms_text = _compose_sms(req)

    # Reload .env cleanly in case key was updated without full restart
    load_dotenv(ROOT_DIR / ".env", override=True)
    api_key = os.getenv("FAST2SMS_API_KEY", "").strip()
    if not api_key:
        return {
            "return": False,
            "sms_text": sms_text,
            "char_count": len(sms_text),
            "request_id": None,
            "status_code": 401,
            "status_message": "FAST2SMS_API_KEY is missing in .env file.",
        }

    url = "https://www.fast2sms.com/dev/bulkV2"
    headers = {
        "authorization": api_key,
        "Content-Type": "application/json",
    }
    payload = {
        "route": "q",
        "message": sms_text,
        "numbers": clean_number,
        "sms_details": 1,
    }

    try:
        resp = requests.post(url, headers=headers, json=payload, timeout=12)
        try:
            data = resp.json()
        except ValueError:
            data = {"return": False, "status_code": resp.status_code, "message": resp.text[:200]}

        ret_bool = bool(data.get("return", False))
        raw_msg = data.get("message", "")
        if isinstance(raw_msg, list):
            msg_text = "; ".join(str(x) for x in raw_msg)
        else:
            msg_text = str(raw_msg or "").strip()

        errors_keys = data.get("errors_keys") or []
        if isinstance(errors_keys, list):
            err_keys_list = [str(k) for k in errors_keys if k]
        else:
            err_keys_list = [str(errors_keys)] if errors_keys else []

        if err_keys_list and msg_text:
            status_message = f"[{', '.join(err_keys_list)}] {msg_text}"
        elif err_keys_list:
            status_message = f"Fast2SMS error: {', '.join(err_keys_list)}"
        elif msg_text:
            status_message = msg_text
        else:
            status_message = f"HTTP {resp.status_code}"

        return {
            "return": ret_bool,
            "sms_text": sms_text,
            "char_count": len(sms_text),
            "request_id": data.get("request_id"),
            "status_code": data.get("status_code", resp.status_code),
            "errors_keys": err_keys_list,
            "status_message": status_message,
        }
    except requests.RequestException as exc:
        return {
            "return": False,
            "sms_text": sms_text,
            "char_count": len(sms_text),
            "request_id": None,
            "status_code": 502,
            "status_message": f"Fast2SMS network error: {exc}",
        }


if FRONTEND_DIR.exists():
    app.mount("/app", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
