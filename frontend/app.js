/* ══════════════════════════════════════════════
   CreditAudit — Glass-Box Terminal & Fast2SMS Client
   ══════════════════════════════════════════════ */

const API_BASE = window.location.origin;

// ── State ──────────────────────────────────────────────────────────────────
let currentDataset = "homecredit";
let auditCache = { homecredit: null, creditcard: null, creditrisk: null };
let shapCharts = { full: null, min: null };
let perfChart = null;
let latestPrediction = null;

// ── Inline SVG Icon Helpers (1.5px stroke, zero emojis) ───────────────────
const ICONS = {
  pass: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><polyline points="20 6 9 17 4 12"/></svg>`,
  warn: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  fail: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`,
  search: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
};

// ── Form Field Definitions ─────────────────────────────────────────────────

const HC_FIELDS = [
  { section: "Credit Scores" },
  { key: "EXT_SOURCE_2", label: "External Credit Score 2", type: "range", min: 0, max: 1, step: 0.01, def: 0.51 },
  { key: "EXT_SOURCE_3", label: "External Credit Score 3", type: "range", min: 0, max: 1, step: 0.01, def: 0.51 },
  { key: "EXT_SOURCE_1", label: "External Credit Score 1", type: "range", min: 0, max: 1, step: 0.01, def: 0.50 },
  { divider: true },
  { section: "Financials" },
  { key: "AMT_INCOME_TOTAL", label: "Annual Income ($)", type: "number", min: 0, step: 1000, def: 148500 },
  { key: "AMT_CREDIT",       label: "Loan Amount ($)",   type: "number", min: 0, step: 1000, def: 513531 },
  { key: "AMT_ANNUITY",      label: "Annual Payment ($)", type: "number", min: 0, step: 100, def: 24903 },
  { divider: true },
  { section: "Employment & Age" },
  { key: "_years_employed", label: "Years Employed", type: "number", min: 0, max: 50, def: 5,
    transform: v => ({ DAYS_EMPLOYED: -(parseFloat(v) * 365) }),
    onchange: "syncEmploymentStatus" },
  { key: "_age", label: "Applicant Age", type: "number", min: 18, max: 80, def: 35,
    transform: v => ({ DAYS_BIRTH: -(parseFloat(v) * 365), AGE_YEARS: parseFloat(v) }) },
  { divider: true },
  { section: "Profile" },
  { key: "NAME_INCOME_TYPE", label: "Income Type", type: "select",
    opts: ["Working","Commercial associate","State servant","Pensioner","Unemployed","Student"], def: "Working",
    onchange: "syncIncomeType" },
  { key: "NAME_EDUCATION_TYPE", label: "Education", type: "select",
    opts: ["Secondary / secondary special","Higher education","Incomplete higher","Lower secondary","Academic degree"],
    def: "Secondary / secondary special" },
  { key: "NAME_HOUSING_TYPE", label: "Housing Type", type: "select",
    opts: ["House / apartment","Rented apartment","With parents","Municipal apartment","Office apartment","Co-op apartment"],
    def: "House / apartment" },
  { key: "ORGANIZATION_TYPE", label: "Organization", type: "select",
    opts: ["Business Entity Type 3","School","Government","Self-employed","Transport: type 3","Construction","Medicine","Trade: type 7","Industry: type 1","Security Professions"],
    def: "Business Entity Type 3" },
];

const CC_FIELDS = [
  { section: "Financials & Employment" },
  { key: "AMT_INCOME_TOTAL", label: "Annual Income ($)", type: "number", min: 0, step: 1000, def: 135000 },
  { key: "_years_employed", label: "Years Employed", type: "number", min: 0, max: 50, def: 5,
    transform: v => ({ DAYS_EMPLOYED: -(parseFloat(v) * 365), IS_EMPLOYED: 1 }),
    onchange: "syncEmploymentStatus" },
  { key: "_age", label: "Applicant Age", type: "number", min: 18, max: 80, def: 35,
    transform: v => ({ DAYS_BIRTH: -(parseFloat(v) * 365), AGE_YEARS: parseFloat(v) }) },
  { divider: true },
  { section: "Assets" },
  { key: "FLAG_OWN_CAR",    label: "Owns a Car",    type: "select", opts: ["N","Y"], def: "N" },
  { key: "FLAG_OWN_REALTY", label: "Owns Property", type: "select", opts: ["N","Y"], def: "N" },
  { divider: true },
  { section: "Profile" },
  { key: "NAME_INCOME_TYPE", label: "Income Type", type: "select",
    opts: ["Working","Commercial associate","Pensioner","State servant","Student"], def: "Working",
    onchange: "syncIncomeType" },
  { key: "NAME_EDUCATION_TYPE", label: "Education", type: "select",
    opts: ["Secondary / secondary special","Higher education","Incomplete higher","Lower secondary","Academic degree"],
    def: "Secondary / secondary special" },
  { key: "NAME_HOUSING_TYPE", label: "Housing Type", type: "select",
    opts: ["House / apartment","Rented apartment","With parents","Municipal apartment","Co-op apartment"],
    def: "House / apartment" },
  { key: "OCCUPATION_TYPE", label: "Occupation", type: "select",
    opts: ["Laborers","Core staff","Accountants","Managers","Drivers","Sales staff","Cleaning staff","Security staff","Secretaries","Unknown"],
    def: "Laborers" },
  { key: "FLAG_WORK_PHONE", label: "Has Work Phone", type: "select",
    opts: [{val:"0",label:"No"},{val:"1",label:"Yes"}], def: "0" },
];

const CR_FIELDS = [
  { section: "Loan Details" },
  { key: "loan_amnt",           label: "Loan Amount ($)",     type: "number", min: 500, step: 500, def: 10000 },
  { key: "loan_int_rate",       label: "Interest Rate (%)",   type: "range",  min: 5, max: 30, step: 0.1, def: 11.5 },
  { key: "loan_percent_income", label: "Loan % of Income",    type: "range",  min: 0, max: 1, step: 0.01, def: 0.17 },
  { key: "loan_grade",          label: "Loan Grade",          type: "select", opts: ["A","B","C","D","E","F","G"], def: "B" },
  { key: "loan_intent",         label: "Loan Purpose",        type: "select",
    opts: ["PERSONAL","EDUCATION","MEDICAL","VENTURE","HOMEIMPROVEMENT","DEBTCONSOLIDATION"], def: "PERSONAL" },
  { divider: true },
  { section: "Personal & Credit History" },
  { key: "person_age",          label: "Applicant Age",       type: "number", min: 18, max: 80, def: 30,
    onchange: "syncEmploymentStatus" },
  { key: "person_income",       label: "Annual Income ($)",   type: "number", min: 0, step: 1000, def: 60000 },
  { key: "person_emp_length",   label: "Years Employed",      type: "number", min: 0, max: 50, def: 5,
    onchange: "syncEmploymentStatus" },
  { key: "person_home_ownership", label: "Home Ownership",   type: "select",
    opts: ["RENT","OWN","MORTGAGE","OTHER"], def: "RENT" },
  { key: "cb_person_cred_hist_length", label: "Credit History (years)", type: "number", min: 0, max: 40, def: 4 },
  { key: "cb_person_default_on_file",  label: "Prior Default on File",  type: "select",
    opts: ["N","Y"], def: "N" },
];

// ── Presets ────────────────────────────────────────────────────────────────
const PRESETS = {
  homecredit: {
    strong: {
      EXT_SOURCE_1: 0.82, EXT_SOURCE_2: 0.85, EXT_SOURCE_3: 0.80,
      AMT_INCOME_TOTAL: 360000, AMT_CREDIT: 240000, AMT_ANNUITY: 14000,
      _years_employed: 12, _age: 46,
      NAME_INCOME_TYPE: "Commercial associate", NAME_EDUCATION_TYPE: "Higher education",
      NAME_HOUSING_TYPE: "House / apartment", ORGANIZATION_TYPE: "Business Entity Type 3"
    },
    borderline: {
      EXT_SOURCE_1: 0.45, EXT_SOURCE_2: 0.48, EXT_SOURCE_3: 0.46,
      AMT_INCOME_TOTAL: 135000, AMT_CREDIT: 450000, AMT_ANNUITY: 25000,
      _years_employed: 3, _age: 30,
      NAME_INCOME_TYPE: "Working", NAME_EDUCATION_TYPE: "Secondary / secondary special",
      NAME_HOUSING_TYPE: "House / apartment", ORGANIZATION_TYPE: "Self-employed"
    },
    risk: {
      EXT_SOURCE_1: 0.15, EXT_SOURCE_2: 0.12, EXT_SOURCE_3: 0.14,
      AMT_INCOME_TOTAL: 75000, AMT_CREDIT: 550000, AMT_ANNUITY: 35000,
      _years_employed: 0.5, _age: 22,
      NAME_INCOME_TYPE: "Working", NAME_EDUCATION_TYPE: "Secondary / secondary special",
      NAME_HOUSING_TYPE: "Rented apartment", ORGANIZATION_TYPE: "Construction"
    }
  },
  creditcard: {
    strong: {
      AMT_INCOME_TOTAL: 450000, _years_employed: 12, _age: 50,
      FLAG_OWN_CAR: "Y", FLAG_OWN_REALTY: "Y",
      NAME_INCOME_TYPE: "Commercial associate", NAME_EDUCATION_TYPE: "Higher education",
      NAME_HOUSING_TYPE: "House / apartment", OCCUPATION_TYPE: "Managers", FLAG_WORK_PHONE: "1"
    },
    borderline: {
      AMT_INCOME_TOTAL: 135000, _years_employed: 2.5, _age: 31,
      FLAG_OWN_CAR: "N", FLAG_OWN_REALTY: "Y",
      NAME_INCOME_TYPE: "Working", NAME_EDUCATION_TYPE: "Secondary / secondary special",
      NAME_HOUSING_TYPE: "House / apartment", OCCUPATION_TYPE: "Laborers", FLAG_WORK_PHONE: "0"
    },
    risk: {
      AMT_INCOME_TOTAL: 45000, _years_employed: 0.5, _age: 24,
      FLAG_OWN_CAR: "N", FLAG_OWN_REALTY: "N",
      NAME_INCOME_TYPE: "Working", NAME_EDUCATION_TYPE: "Secondary / secondary special",
      NAME_HOUSING_TYPE: "With parents", OCCUPATION_TYPE: "Laborers", FLAG_WORK_PHONE: "0"
    }
  },
  creditrisk: {
    strong: {
      loan_amnt: 5000, loan_int_rate: 7.5, loan_percent_income: 0.08, loan_grade: "A",
      loan_intent: "EDUCATION", person_age: 40, person_income: 90000,
      person_emp_length: 10, person_home_ownership: "OWN",
      cb_person_cred_hist_length: 12, cb_person_default_on_file: "N"
    },
    borderline: {
      loan_amnt: 10000, loan_int_rate: 12.5, loan_percent_income: 0.25, loan_grade: "C",
      loan_intent: "PERSONAL", person_age: 30, person_income: 50000,
      person_emp_length: 3, person_home_ownership: "RENT",
      cb_person_cred_hist_length: 4, cb_person_default_on_file: "N"
    },
    risk: {
      loan_amnt: 25000, loan_int_rate: 22.0, loan_percent_income: 0.60, loan_grade: "F",
      loan_intent: "VENTURE", person_age: 22, person_income: 30000,
      person_emp_length: 0.5, person_home_ownership: "RENT",
      cb_person_cred_hist_length: 1, cb_person_default_on_file: "Y"
    }
  }
};

// ── Slider Progress Fill Helper ────────────────────────────────────────────
function updateSliderFill(el) {
  if (!el || el.type !== "range") return;
  const min = parseFloat(el.min) || 0;
  const max = parseFloat(el.max) || 1;
  const val = parseFloat(el.value) || 0;
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  el.style.setProperty("--pct", `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`);
}

// ── Input Auto-Sync ────────────────────────────────────────────────────────
function syncIncomeType() {
  if (currentDataset !== "homecredit" && currentDataset !== "creditcard") return;
  const incomeEl = document.getElementById("field-NAME_INCOME_TYPE");
  if (!incomeEl) return;
  const val = incomeEl.value.toLowerCase();
  if (val === "unemployed" || val === "student") {
    const empEl = document.getElementById("field-_years_employed");
    if (empEl) { empEl.value = 0; }
  }
}

function syncEmploymentStatus() {
  const ageEl = document.getElementById("field-_age") || document.getElementById("field-person_age");
  const empEl = document.getElementById("field-_years_employed") || document.getElementById("field-person_emp_length");
  if (!ageEl || !empEl) return;
  const age = parseFloat(ageEl.value) || 18;
  const emp = parseFloat(empEl.value) || 0;
  const maxEmp = Math.max(0, age - 18);
  if (emp > maxEmp) {
    empEl.value = maxEmp;
    alert(`Employment years capped at ${maxEmp} (applicant age ${age} - 18).`);
  }
}

// ── DOMContentLoaded ───────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", () => {
  buildForm(currentDataset);
  loadAuditData(currentDataset);
  checkApiStatus();
});

// ── API Status ─────────────────────────────────────────────────────────────
async function checkApiStatus() {
  const badge = document.getElementById("api-status");
  try {
    const r = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      const data = await r.json();
      badge.textContent = `API Online · v${data.version || "2.0"}`;
      badge.className = "api-badge api-online";
    } else { throw new Error(); }
  } catch {
    badge.textContent = "API Offline";
    badge.className = "api-badge api-offline";
  }
}

// ── Dataset Switcher ───────────────────────────────────────────────────────
function switchDataset(ds) {
  currentDataset = ds;
  latestPrediction = null;
  document.querySelectorAll(".btn-ds").forEach(b => b.classList.toggle("active", b.dataset.ds === ds));
  buildForm(ds);
  loadAuditData(ds);
  updateSmsPreview();
  document.getElementById("results-placeholder").classList.remove("hidden");
  document.getElementById("results-content").classList.add("hidden");
  if (shapCharts.full) { shapCharts.full.destroy(); shapCharts.full = null; }
  if (shapCharts.min)  { shapCharts.min.destroy();  shapCharts.min  = null; }
}

// ── Tab Switcher ───────────────────────────────────────────────────────────
function switchTab(tab) {
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".tab-content").forEach(c => c.classList.toggle("active", c.id === `tab-${tab}`));
}

// ── Form Builder ───────────────────────────────────────────────────────────
function buildForm(ds) {
  const fields = ds === "homecredit" ? HC_FIELDS : (ds === "creditcard" ? CC_FIELDS : CR_FIELDS);
  const labels = { homecredit: "Home Credit Default Risk", creditcard: "Credit Card Approval", creditrisk: "Generic Credit Risk" };
  document.getElementById("form-dataset-label").textContent = labels[ds] || ds;

  const container = document.getElementById("form-fields");
  container.innerHTML = "";

  fields.forEach(f => {
    if (f.section) {
      const div = document.createElement("div");
      div.className = "field-section-label";
      div.textContent = f.section;
      container.appendChild(div);
      return;
    }
    if (f.divider) {
      const hr = document.createElement("div");
      hr.className = "field-divider";
      container.appendChild(hr);
      return;
    }

    const group = document.createElement("div");
    group.className = "field-group";

    const label = document.createElement("label");
    label.className = "field-label";
    label.htmlFor = `field-${f.key}`;
    label.textContent = f.label;

    let input;
    if (f.type === "select") {
      input = document.createElement("select");
      input.className = "field-input";
      input.id = `field-${f.key}`;
      (f.opts || []).forEach(opt => {
        const o = document.createElement("option");
        if (typeof opt === "object") { o.value = opt.val; o.textContent = opt.label; }
        else { o.value = opt; o.textContent = opt; }
        if ((typeof opt === "object" ? opt.val : opt) === String(f.def)) o.selected = true;
        input.appendChild(o);
      });
      if (f.onchange) {
        input.addEventListener("change", () => window[f.onchange] && window[f.onchange]());
      }
    } else if (f.type === "range") {
      const wrap = document.createElement("div");
      wrap.className = "range-wrap";
      input = document.createElement("input");
      input.type = "range";
      input.className = "field-range";
      input.id = `field-${f.key}`;
      input.min = f.min; input.max = f.max; input.step = f.step; input.value = f.def;
      updateSliderFill(input);
      const valSpan = document.createElement("span");
      valSpan.className = "range-val";
      valSpan.id = `val-${f.key}`;
      valSpan.textContent = parseFloat(f.def).toFixed(2);
      input.addEventListener("input", () => {
        valSpan.textContent = parseFloat(input.value).toFixed(2);
        updateSliderFill(input);
      });
      if (f.onchange) {
        input.addEventListener("change", () => window[f.onchange] && window[f.onchange]());
      }
      wrap.appendChild(input);
      wrap.appendChild(valSpan);
      group.appendChild(label);
      group.appendChild(wrap);
      container.appendChild(group);
      return;
    } else {
      input = document.createElement("input");
      input.type = "number";
      input.className = "field-input mono-input";
      input.id = `field-${f.key}`;
      if (f.min !== undefined) input.min = f.min;
      if (f.max !== undefined) input.max = f.max;
      if (f.step !== undefined) input.step = f.step;
      input.value = f.def;
      if (f.onchange) {
        input.addEventListener("change", () => window[f.onchange] && window[f.onchange]());
      }
    }

    group.appendChild(label);
    group.appendChild(input);
    container.appendChild(group);
  });
}

// ── Apply Preset ───────────────────────────────────────────────────────────
function applyPreset(type) {
  const dsPresets = PRESETS[currentDataset];
  if (!dsPresets || !dsPresets[type]) return;
  const vals = dsPresets[type];

  for (const [key, val] of Object.entries(vals)) {
    const el = document.getElementById(`field-${key}`);
    if (el) {
      el.value = val;
      if (el.type === "range") updateSliderFill(el);
      const valSpan = document.getElementById(`val-${key}`);
      if (valSpan) valSpan.textContent = parseFloat(val).toFixed(2);
    }
  }
  runPrediction();
}

// ── Collect Form Values ────────────────────────────────────────────────────
function collectFormValues() {
  const fields = currentDataset === "homecredit" ? HC_FIELDS : (currentDataset === "creditcard" ? CC_FIELDS : CR_FIELDS);
  const payload = {};

  fields.forEach(f => {
    if (f.section || f.divider) return;
    const el = document.getElementById(`field-${f.key}`);
    if (!el) return;

    const rawVal = el.value;
    if (f.transform) {
      Object.assign(payload, f.transform(rawVal));
    } else {
      const numVal = parseFloat(rawVal);
      payload[f.key] = isNaN(numVal) ? rawVal : numVal;
    }
  });

  return payload;
}

// ── Run Prediction ─────────────────────────────────────────────────────────
async function runPrediction() {
  const btn = document.querySelector(".btn-predict");
  const btnText = document.getElementById("predict-btn-text");
  btn.classList.add("loading");
  btnText.textContent = "Computing…";

  try {
    const payload = collectFormValues();
    const res = await fetch(`${API_BASE}/${currentDataset}/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }

    const data = await res.json();
    latestPrediction = data;
    renderPredictionResults(data);
    updateSmsPreview();
    document.getElementById("results-placeholder").classList.add("hidden");
    document.getElementById("results-content").classList.remove("hidden");

  } catch (e) {
    alert(`Failed to reach API at ${API_BASE}.\n\n${e.message}`);
  } finally {
    btn.classList.remove("loading");
    btnText.textContent = "Run Prediction";
  }
}

// ── SMS Pure-ASCII Composer & Preview ──────────────────────────────────────
function sanitizeAscii(text) {
  if (!text) return "";
  return String(text)
    .replace(/[\u2014\u2013\u2212]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u20b9/g, "Rs.")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateClean(text, maxLen) {
  const t = String(text || "").trim();
  if (t.length <= maxLen) return t;
  if (maxLen <= 0) return "";
  let cut = t.slice(0, maxLen);
  if (maxLen < t.length && !/\s/.test(t[maxLen])) {
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > Math.max(10, Math.floor(maxLen * 0.55))) {
      cut = cut.slice(0, lastSpace);
    }
  }
  return cut.replace(/[ .,;:-]+$/, "");
}

function sanitizeSmsTriggers(text) {
  let t = sanitizeAscii(text);
  if (!t) return "";
  const rules = [
    [/\bCreditAudit\b/g, "RiskAudit"],
    [/\bloans\b/g, "applications"],
    [/\bLoans\b/g, "Applications"],
    [/\bloan\b/g, "application"],
    [/\bLoan\b/g, "Application"],
    [/\bcreditworthiness\b/g, "reliability"],
    [/\bcredit\b/g, "score"],
    [/\bCredit\b/g, "Score"],
    [/\brepayments\b/g, "installments"],
    [/\brepayment\b/g, "installment"],
    [/\bpayments\b/g, "installments"],
    [/\bpayment\b/g, "installment"],
    [/\bpaying\b/g, "settling"],
    [/\bpay\b/g, "settle"],
    [/\bbanking\b/g, "policy"],
    [/\bbank\b/g, "policy"],
    [/\bBank\b/g, "Policy"],
    [/\bREJECTED\b/g, "DECLINED"],
    [/\brejected\b/g, "declined"],
    [/\bRejected\b/g, "Declined"],
  ];
  for (const [re, repl] of rules) t = t.replace(re, repl);
  return t.replace(/\s+/g, " ").trim();
}

function buildSmsPreviewString(data) {
  const min = data.minimised_model || {};
  const prob = ((min.approval_probability || 0) * 100).toFixed(1);
  const rawReason = (min.decision_reasons && min.decision_reasons[0]) || "Underwriting score";
  const reasonClean = sanitizeSmsTriggers(rawReason).replace(/\.+$/, "") || "Underwriting score";
  const tipRaw = (data.counterfactual_advice && data.counterfactual_advice[0]) || "";
  const tipClean = sanitizeSmsTriggers(tipRaw).replace(/\.+$/, "");
  const dec = (min.decision || "").toLowerCase();

  let msg = "";
  if (dec.includes("approved")) {
    const prefix = `RiskAudit: Application APPROVED (${prob}%). Key factor: `;
    const suffix = ". Verified via GDPR-minimised review.";
    const budget = Math.max(12, 160 - prefix.length - suffix.length);
    msg = `${prefix}${truncateClean(reasonClean, budget)}${suffix}`;
  } else if (dec.includes("review")) {
    const prefix = `RiskAudit: Application UNDER REVIEW (${prob}%). Note: `;
    const suffix = ". Manual check scheduled.";
    const budget = Math.max(12, 160 - prefix.length - suffix.length);
    msg = `${prefix}${truncateClean(reasonClean, budget)}${suffix}`;
  } else {
    const prefix = `RiskAudit: Application DECLINED (${prob}%). Reason: `;
    if (tipClean) {
      const sep = ". Next step: ";
      const rem = 160 - prefix.length - sep.length;
      const rBudget = Math.max(20, Math.min(reasonClean.length, Math.floor(rem * 0.52)));
      const shortR = truncateClean(reasonClean, rBudget);
      const tBudget = Math.max(15, 160 - prefix.length - shortR.length - sep.length);
      const shortT = truncateClean(tipClean, tBudget);
      msg = `${prefix}${shortR}${sep}${shortT}`;
    } else {
      msg = `${prefix}${truncateClean(reasonClean, Math.max(20, 160 - prefix.length))}`;
    }
  }
  return truncateClean(sanitizeSmsTriggers(msg), 160);
}

function updateSmsPreview() {
  const previewEl = document.getElementById("sms-preview");
  const countEl   = document.getElementById("sms-char-count");
  const sendBtn   = document.getElementById("btn-send-sms");
  const statusEl  = document.getElementById("sms-status");
  if (!previewEl || !countEl || !sendBtn) return;

  if (!latestPrediction) {
    previewEl.textContent = "Run a simulation to preview the 1-part ASCII SMS alert.";
    countEl.textContent = "0 / 160 chars (1 SMS)";
    countEl.classList.remove("ready");
    sendBtn.disabled = true;
    if (statusEl) statusEl.classList.add("hidden");
    return;
  }

  const msg = buildSmsPreviewString(latestPrediction);
  previewEl.textContent = msg;
  countEl.textContent = `${msg.length} / 160 chars (1 SMS)`;
  countEl.classList.add("ready");
  sendBtn.disabled = false;
}

async function sendDecisionSms() {
  if (!latestPrediction) return;
  const phoneEl  = document.getElementById("sms-phone");
  const sendBtn  = document.getElementById("btn-send-sms");
  const statusEl = document.getElementById("sms-status");

  const phone = (phoneEl ? phoneEl.value : "").trim();
  if (!phone) {
    statusEl.className = "sms-status sms-err";
    statusEl.textContent = "Enter a 10-digit Indian mobile number first.";
    statusEl.classList.remove("hidden");
    return;
  }

  const min = latestPrediction.minimised_model || {};
  const primaryReason = (min.decision_reasons && min.decision_reasons[0]) || "Underwriting score";
  const tip = (latestPrediction.counterfactual_advice && latestPrediction.counterfactual_advice[0]) || null;

  sendBtn.disabled = true;
  sendBtn.textContent = "Sending…";
  statusEl.classList.add("hidden");

  try {
    const res = await fetch(`${API_BASE}/api/notify/sms`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone_number: phone,
        dataset: currentDataset,
        decision: min.decision || "Rejected",
        approval_prob: min.approval_probability || 0,
        primary_reason: primaryReason,
        counterfactual_tip: tip,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.className = "sms-status sms-err";
      statusEl.textContent = body.detail || `Error HTTP ${res.status}`;
    } else if (body.return) {
      const msgLower = String(body.status_message || "").toLowerCase();
      if (msgLower.includes("after approval")) {
        statusEl.className = "sms-status sms-warn";
        statusEl.textContent = `Pending Review: ${body.status_message} (ID: ${body.request_id || "N/A"})`;
      } else {
        statusEl.className = "sms-status sms-ok";
        statusEl.textContent = `Queued / Sent (${body.char_count} chars): ${body.status_message} (ID: ${body.request_id || "N/A"})`;
      }
    } else {
      statusEl.className = "sms-status sms-err";
      statusEl.textContent = `Fast2SMS (${body.status_code || "ERR"}): ${body.status_message}`;
    }
    statusEl.classList.remove("hidden");
  } catch (e) {
    statusEl.className = "sms-status sms-err";
    statusEl.textContent = `Network error: ${e.message}`;
    statusEl.classList.remove("hidden");
  } finally {
    sendBtn.disabled = false;
    sendBtn.textContent = "Send Decision SMS";
  }
}

// ── Render All Results ─────────────────────────────────────────────────────
function renderPredictionResults(data) {
  const full = data.full_model;
  const min  = data.minimised_model;

  renderCredentialAudit(data.credential_audit || []);
  renderModelCard("full", full, data.counterfactual_advice || []);
  renderModelCard("min",  min,  []);

  const delta = (full.approval_probability - min.approval_probability) * 100;
  const sign = delta >= 0 ? "+" : "";
  document.getElementById("delta-pill").textContent = `Δ ${sign}${delta.toFixed(1)}%`;

  const aaBox = document.getElementById("adverse-action-banner");
  const aaList = document.getElementById("adverse-action-list");
  if (full.decision !== "Approved" && full.adverse_action_reasons && full.adverse_action_reasons.length) {
    aaBox.classList.remove("hidden");
    aaList.innerHTML = full.adverse_action_reasons.map(r => `<li>${r}</li>`).join("");
  } else {
    aaBox.classList.add("hidden");
  }
}

// ── Credential Audit Table ─────────────────────────────────────────────────
function renderCredentialAudit(checks) {
  const wrap = document.getElementById("credential-audit-table");
  const badge = document.getElementById("audit-summary-badge");

  const passCount    = checks.filter(c => c.status === "PASS").length;
  const warnCount    = checks.filter(c => c.status === "WARNING").length;
  const actFailCount = checks.filter(c => c.status === "FAIL").length;

  badge.innerHTML = `
    <span class="audit-badge badge-pass">${passCount} PASS</span>
    <span class="audit-badge badge-warn">${warnCount} WARNING</span>
    <span class="audit-badge badge-fail">${actFailCount} FAIL</span>
  `;

  if (!checks.length) {
    wrap.innerHTML = "<p class='no-data'>No credential checks available.</p>";
    return;
  }

  let html = `<table class="audit-table">
    <thead>
      <tr>
        <th>Code</th><th>Credential</th><th>Your Value</th><th>Threshold</th><th>Status</th><th>Reason</th>
      </tr>
    </thead><tbody>`;

  checks.forEach(c => {
    const cls = c.status === "PASS" ? "audit-pass" : (c.status === "WARNING" ? "audit-warn" : "audit-fail");
    const statusCls = c.status === "PASS" ? "status-pass" : (c.status === "WARNING" ? "status-warn" : "status-fail");
    const icon = c.status === "PASS" ? ICONS.pass : (c.status === "WARNING" ? ICONS.warn : ICONS.fail);
    html += `<tr class="${cls}">
      <td class="audit-code">${c.code}</td>
      <td class="audit-cred">${c.credential}</td>
      <td class="audit-val">${c.applicant_value}</td>
      <td class="audit-thresh">${c.threshold}</td>
      <td class="audit-status ${statusCls}">${icon} ${c.status}</td>
      <td class="audit-reason">${c.reason}</td>
    </tr>`;
  });

  html += "</tbody></table>";
  wrap.innerHTML = html;
}

// ── Model Card Renderer ────────────────────────────────────────────────────
function renderModelCard(id, m, counterfactualAdvice) {
  const badge = document.getElementById(`${id}-decision`);
  badge.textContent = m.decision;
  if (m.decision === "Approved") badge.className = "decision-badge badge-approved";
  else if (m.decision === "Manual Review") badge.className = "decision-badge badge-manual";
  else badge.className = "decision-badge badge-rejected";

  const pct = (m.approval_probability * 100).toFixed(1);
  const barEl = document.getElementById(`${id}-prob-bar`);
  barEl.style.width = pct + "%";
  barEl.style.background = m.decision === "Approved" ? "var(--success)"
    : (m.decision === "Manual Review" ? "var(--warning)" : "var(--danger)");
  document.getElementById(`${id}-prob-val`).textContent = pct + "%";
  document.getElementById(`${id}-conf`).textContent = (m.confidence_score * 100).toFixed(1) + "%";

  if (m.policy_override) {
    badge.title = `Failed policy rules: ${(m.policy_failed_rules || []).join(", ")}`;
  }

  // Explanation Box
  const expBox   = document.getElementById(`${id}-explanation-box`);
  const expIcon  = document.getElementById(`${id}-explanation-icon`);
  const expTitle = document.getElementById(`${id}-explanation-title`);
  const expList  = document.getElementById(`${id}-explanation-list`);

  if (expBox && expList) {
    if (m.decision.startsWith("Rejected")) {
      expBox.className = "explanation-box box-rejected";
      if (expIcon) { expIcon.innerHTML = ICONS.warn; expIcon.style.color = "var(--danger)"; }
      if (expTitle) expTitle.textContent = "Why This Loan Was Rejected (GDPR Art. 22 Adverse Action)";
    } else if (m.decision === "Manual Review") {
      expBox.className = "explanation-box box-manual";
      if (expIcon) { expIcon.innerHTML = ICONS.search; expIcon.style.color = "var(--warning)"; }
      if (expTitle) expTitle.textContent = "Referred for Manual Review — Key Risk Factors";
    } else {
      expBox.className = "explanation-box box-approved";
      if (expIcon) { expIcon.innerHTML = ICONS.pass; expIcon.style.color = "var(--success)"; }
      if (expTitle) expTitle.textContent = "Key Approval Drivers (Plain English)";
    }
    const reasons = (m.decision_reasons && m.decision_reasons.length)
      ? m.decision_reasons
      : (m.top_shap_drivers || []).slice(0, 3).map(d =>
          `${d.feature}: ${d.shap_value > 0 ? "Elevated credit risk" : "Supported approval"}`);
    expList.innerHTML = reasons.map(r => `<li>${r}</li>`).join("");
  }

  // Score Breakdown (Glass-Box Ledger)
  const sb = m.score_breakdown;
  const sbWrap = document.getElementById(`${id}-breakdown-table`);
  if (sb && sbWrap) {
    const baseApprPct = (sb.base_approval_prob * 100).toFixed(1);
    const finalPct    = (sb.final_calibrated_probability * 100).toFixed(1);

    let html = `<div class="sb-row sb-base">
      <span class="sb-label">Base Approval Probability</span>
      <span class="sb-val">${baseApprPct}%</span>
      <span class="sb-note">${sb.base_rate_description || ""}</span>
    </div>`;

    if (sb.contributions && sb.contributions.length) {
      html += `<div class="sb-row sb-header">
        <span>Feature Adjustments (Top 5)</span>
        <span>SHAP Impact</span>
      </div>`;
      sb.contributions.slice(0, 5).forEach(c => {
        const cls = c.direction === "decreases_default" ? "sb-positive" : "sb-negative";
        const sign = c.impact_pct >= 0 ? "+" : "";
        const prefix = c.direction === "decreases_default" ? "+" : "-";
        html += `<div class="sb-row ${cls}">
          <span class="sb-feat">[${prefix}] ${c.feature} = ${c.applicant_value}</span>
          <span class="sb-impact">${sign}${c.impact_pct.toFixed(2)}%</span>
        </div>`;
      });
    }

    html += `<div class="sb-row sb-final">
      <span class="sb-label">Final Calibrated Approval Probability</span>
      <span class="sb-val">${finalPct}%</span>
    </div>`;

    sbWrap.innerHTML = html;
  }

  // SHAP Chart (Dark-calibrated Chart.js)
  const canvasId = `chart-shap-${id}`;
  if (shapCharts[id]) { shapCharts[id].destroy(); shapCharts[id] = null; }

  const drivers = (m.top_shap_drivers || []).slice(0, 5);
  const labels  = drivers.map(d => truncate(d.feature, 22));
  const vals    = drivers.map(d => d.shap_value);
  const colors  = vals.map(v => v > 0 ? "rgba(244, 63, 94, 0.85)" : "rgba(16, 185, 129, 0.85)");
  const borders = vals.map(v => v > 0 ? "#f43f5e" : "#10b981");

  const canvas = document.getElementById(canvasId);
  if (canvas) {
    const ctx = canvas.getContext("2d");
    shapCharts[id] = new Chart(ctx, {
      type: "bar",
      data: {
        labels,
        datasets: [{
          label: "SHAP Impact",
          data: vals,
          backgroundColor: colors,
          borderColor: borders,
          borderWidth: 1,
          borderRadius: 4,
          borderSkipped: false,
        }]
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "#0d1421",
            titleColor: "#f1f5f9",
            bodyColor: "#cbd5e1",
            borderColor: "rgba(148, 163, 184, 0.24)",
            borderWidth: 1,
            titleFont: { family: "'JetBrains Mono', monospace", size: 11 },
            bodyFont: { family: "'JetBrains Mono', monospace", size: 11 },
            padding: 10,
            callbacks: {
              label: ctx => {
                const v = ctx.raw;
                return ` SHAP: ${v > 0 ? "+" : ""}${v.toFixed(4)} (${v > 0 ? "increases risk" : "supports approval"})`;
              }
            }
          }
        },
        scales: {
          x: {
            grid: { color: "rgba(148, 163, 184, 0.10)" },
            border: { color: "rgba(148, 163, 184, 0.14)" },
            ticks: { color: "#64748b", font: { family: "'JetBrains Mono', monospace", size: 10 } },
          },
          y: {
            grid: { display: false },
            border: { display: false },
            ticks: { color: "#cbd5e1", font: { family: "'JetBrains Mono', monospace", size: 10.5 } },
          }
        }
      }
    });
  }

  // Counterfactual Advice
  const cfBox  = document.getElementById(`${id}-counterfactual`);
  const cfList = document.getElementById(`${id}-cf-list`);
  if (cfBox && cfList) {
    if (m.decision !== "Approved" && counterfactualAdvice && counterfactualAdvice.length && id === "full") {
      cfBox.classList.remove("hidden");
      cfList.innerHTML = counterfactualAdvice.map(step => `<li>${step}</li>`).join("");
    } else {
      cfBox.classList.add("hidden");
    }
  }
}

// ── Load Audit Data (Tab 2 & 3) ────────────────────────────────────────────
async function loadAuditData(ds) {
  if (auditCache[ds]) {
    renderAuditTabs(auditCache[ds], ds);
    return;
  }
  try {
    const r = await fetch(`${API_BASE}/${ds}/audit`);
    if (!r.ok) return;
    const data = await r.json();
    auditCache[ds] = data;
    renderAuditTabs(data, ds);
  } catch (e) {
    console.warn("Could not load audit data:", e);
  }
}

function renderAuditTabs(data, ds) {
  renderMinimisationTab(data);
  renderFairnessTab(data, ds);
}

// ── Tab 2: GDPR Minimisation ───────────────────────────────────────────────
function renderMinimisationTab(data) {
  const dm = data.data_minimisation || {};

  const droppedWrap = document.getElementById("dropped-table");
  const dropped = dm.dropped_base_attributes || {};
  if (Object.keys(dropped).length) {
    let html = `<table class="audit-table"><thead><tr><th>Base Attribute</th><th>Columns Dropped</th></tr></thead><tbody>`;
    Object.entries(dropped).forEach(([base, cols]) => {
      html += `<tr><td><code>${base}</code></td><td><small>${cols.join(", ")}</small></td></tr>`;
    });
    html += `</tbody></table>`;
    droppedWrap.innerHTML = html;
  } else {
    droppedWrap.innerHTML = "<p class='no-data'>No attributes dropped for this dataset.</p>";
  }

  const retainedWrap = document.getElementById("retained-table");
  const retained = dm.retained_socioeconomic_proxies || {};
  if (Object.keys(retained).length) {
    let html = `<table class="audit-table"><thead><tr><th>Feature</th><th>Justification</th></tr></thead><tbody>`;
    Object.entries(retained).forEach(([col, reason]) => {
      html += `<tr><td><code>${col}</code></td><td>${reason}</td></tr>`;
    });
    html += `</tbody></table>`;
    retainedWrap.innerHTML = html;
  } else {
    retainedWrap.innerHTML = "<p class='no-data'>No socioeconomic proxies documented.</p>";
  }

  const cvFull = data.cv_full || {};
  const cvMin  = data.cv_minimised || {};
  const perfSummary = document.getElementById("perf-summary");

  const deltaRoc = data.delta_roc_auc || 0;
  perfSummary.innerHTML = `
    <div class="metric-box"><div class="metric-label">Full Model — ROC-AUC</div>
      <div class="metric-val">${(cvFull.roc_auc_mean||0).toFixed(4)}</div>
      <div class="metric-sub">± ${(cvFull.roc_auc_std||0).toFixed(4)}</div></div>
    <div class="metric-box"><div class="metric-label">Minimised — ROC-AUC</div>
      <div class="metric-val">${(cvMin.roc_auc_mean||0).toFixed(4)}</div>
      <div class="metric-sub">± ${(cvMin.roc_auc_std||0).toFixed(4)}</div></div>
    <div class="metric-box"><div class="metric-label">Delta ROC-AUC</div>
      <div class="metric-val ${deltaRoc >= 0 ? 'pos' : 'neg'}">${deltaRoc >= 0 ? "+" : ""}${deltaRoc.toFixed(4)}</div>
      <div class="metric-sub">Minimised vs Full</div></div>
    <div class="metric-box"><div class="metric-label">Model Type</div>
      <div class="metric-val" style="font-size:0.82rem">${data.model_type || "HistGBM"}</div>
      <div class="metric-sub">Monotonic Constraints</div></div>
  `;

  if (perfChart) { perfChart.destroy(); perfChart = null; }
  const labels = ["ROC-AUC", "F1 (macro)", "Balanced Accuracy"];
  const fullVals = [cvFull.roc_auc_mean||0, cvFull.f1_macro_mean||0, cvFull.balanced_accuracy_mean||0];
  const minVals  = [cvMin.roc_auc_mean||0,  cvMin.f1_macro_mean||0,  cvMin.balanced_accuracy_mean||0];
  const ctx = document.getElementById("chart-perf");
  if (ctx) {
    perfChart = new Chart(ctx.getContext("2d"), {
      type: "bar",
      data: {
        labels,
        datasets: [
          { label: "Full Model",     data: fullVals, backgroundColor: "rgba(34, 211, 238, 0.80)", borderColor: "#22d3ee", borderWidth: 1, borderRadius: 4 },
          { label: "GDPR Minimised", data: minVals,  backgroundColor: "rgba(16, 185, 129, 0.80)", borderColor: "#10b981", borderWidth: 1, borderRadius: 4 },
        ]
      },
      options: {
        responsive: true,
        plugins: {
          legend: { labels: { color: "#cbd5e1", font: { family: "'Plus Jakarta Sans', sans-serif", size: 11 } } },
          tooltip: {
            mode: "index",
            backgroundColor: "#0d1421",
            titleColor: "#f1f5f9",
            bodyColor: "#cbd5e1",
            borderColor: "rgba(148, 163, 184, 0.24)",
            borderWidth: 1,
            titleFont: { family: "'JetBrains Mono', monospace", size: 11 },
            bodyFont: { family: "'JetBrains Mono', monospace", size: 11 },
          }
        },
        scales: {
          x: {
            ticks: { color: "#94a3b8", font: { family: "'JetBrains Mono', monospace", size: 11 } },
            grid: { color: "rgba(148, 163, 184, 0.10)" },
            border: { color: "rgba(148, 163, 184, 0.14)" }
          },
          y: {
            min: 0.45, max: 1.0,
            ticks: { color: "#64748b", font: { family: "'JetBrains Mono', monospace", size: 10.5 } },
            grid: { color: "rgba(148, 163, 184, 0.10)" },
            border: { color: "rgba(148, 163, 184, 0.14)" }
          }
        }
      }
    });
  }
}

// ── Tab 3: Fairness ────────────────────────────────────────────────────────
function renderFairnessTab(data, ds) {
  const fairness = data.fairness || {};
  const full_fair = fairness.full_model || {};
  const min_fair  = fairness.minimised_model || {};

  const headline = document.getElementById("fairness-headline");
  const eod = full_fair.eod;
  const dpd = full_fair.dpd;
  const auditAttr = full_fair.group_attribute ? `Attribute: ${full_fair.group_attribute}` : "Gender audit";
  headline.innerHTML = `
    <div class="fairness-badge ${eod !== null && eod !== undefined && eod < 0.05 ? 'fair-pass' : 'fair-fail'}">
      EOD ${eod !== null && eod !== undefined ? eod.toFixed(4) : 'N/A'} ${eod !== null && eod !== undefined && eod < 0.05 ? `${ICONS.pass} PASS` : `${ICONS.fail} FAIL`}
    </div>
    <div class="fairness-badge ${dpd !== null && dpd !== undefined && dpd < 0.05 ? 'fair-pass' : 'fair-fail'}">
      DPD ${dpd !== null && dpd !== undefined ? dpd.toFixed(4) : 'N/A'} ${dpd !== null && dpd !== undefined && dpd < 0.05 ? `${ICONS.pass} PASS` : `${ICONS.fail} FAIL`}
    </div>
    <div class="fairness-badge fair-info">
      Positive class = 0 (Approved) · ${auditAttr} · 95% Wilson CI
    </div>
  `;

  renderFairnessTable("fairness-full-table", "cm-full", full_fair);
  renderFairnessTable("fairness-min-table",  "cm-min",  min_fair);

  const stability = data.stability || {};
  const stab_results = stability.results || [];
  const stabWrap = document.getElementById("stability-table");
  if (stab_results.length) {
    let html = `<table class="audit-table"><thead><tr>
      <th>Applicant</th><th>True Label</th><th>Mean P(Default)</th><th>Std Dev</th>
      <th>Min</th><th>Max</th><th>Stability</th><th>Decision Flipped?</th>
    </tr></thead><tbody>`;
    stab_results.forEach(r => {
      const unstableClass = r.unstable ? "audit-fail" : (r.decision_flipped ? "audit-warn" : "");
      html += `<tr class="${unstableClass}">
        <td class="audit-code">${r.applicant_index}</td>
        <td>${r.true_label === 0 ? `<span class="status-pass">${ICONS.pass} No Default</span>` : `<span class="status-fail">${ICONS.fail} Default</span>`}</td>
        <td>${(r.mean_prob_default * 100).toFixed(1)}%</td>
        <td>${(r.std_prob * 100).toFixed(2)}%</td>
        <td>${(r.min_prob * 100).toFixed(1)}%</td>
        <td>${(r.max_prob * 100).toFixed(1)}%</td>
        <td>${r.unstable ? `<span class="status-warn">${ICONS.warn} Unstable</span>` : `<span class="status-pass">${ICONS.pass} Stable</span>`}</td>
        <td>${r.decision_flipped ? `<span class="status-warn">${ICONS.warn} YES</span>` : `<span class="status-pass">${ICONS.pass} No</span>`}</td>
      </tr>`;
    });
    html += `</tbody></table>`;
    stabWrap.innerHTML = html;
  } else {
    stabWrap.innerHTML = "<p class='no-data'>No stability data available.</p>";
  }

  const img = document.getElementById("shap-img");
  img.src = `${API_BASE}/static/${ds}/shap_summary.png`;
  img.onerror = () => { img.alt = "SHAP plot not available — run ML pipeline first."; };
}

function renderFairnessTable(tableId, cmId, fairData) {
  const wrap = document.getElementById(tableId);
  const cmWrap = document.getElementById(cmId);
  const groups = fairData.groups || {};

  if (!Object.keys(groups).length) {
    wrap.innerHTML = "<p class='no-data'>No fairness data available. Run the ML pipeline first.</p>";
    cmWrap.innerHTML = "";
    return;
  }

  let html = `<table class="audit-table"><thead><tr>
    <th>Group</th><th>N</th><th>Approval Rate</th><th>TPR</th><th>TPR 95%CI</th><th>FPR</th>
  </tr></thead><tbody>`;
  Object.entries(groups).forEach(([grp, g]) => {
    html += `<tr>
      <td class="audit-cred">${grp}</td><td>${g.n}</td>
      <td>${(g.approval_rate * 100).toFixed(1)}%</td>
      <td>${(g.tpr * 100).toFixed(1)}%</td>
      <td>[${(g.tpr_ci_95[0]*100).toFixed(1)}%, ${(g.tpr_ci_95[1]*100).toFixed(1)}%]</td>
      <td>${(g.fpr * 100).toFixed(1)}%</td>
    </tr>`;
  });
  html += `</tbody></table>`;

  if (fairData.eod !== null && fairData.eod !== undefined) {
    html += `<div class="fairness-metric">
      Equal Opportunity Diff: <strong>${fairData.eod}</strong> |
      Dem. Parity Diff: <strong>${fairData.dpd}</strong> |
      Verdict: <strong>${fairData.fair ? `<span class="status-pass">${ICONS.pass} FAIR</span>` : `<span class="status-fail">${ICONS.fail} UNFAIR</span>`}</strong>
    </div>`;
  }
  wrap.innerHTML = html;

  let cmHtml = "";
  Object.entries(groups).forEach(([grp, g]) => {
    const cm = g.confusion_matrix || {};
    cmHtml += `<div class="cm-block">
      <div class="cm-title">Confusion Matrix — ${grp}</div>
      <table class="cm-table"><thead><tr><th></th><th>Pred: Approved</th><th>Pred: Rejected</th></tr></thead>
      <tbody>
        <tr><td>True Good</td><td class="cm-tp">${cm.true_good_predicted_approved||0}</td><td class="cm-fn">${cm.true_good_predicted_rejected||0}</td></tr>
        <tr><td>True Bad</td><td class="cm-fp">${cm.true_bad_predicted_approved||0}</td><td class="cm-tn">${cm.true_bad_predicted_rejected||0}</td></tr>
      </tbody></table>
    </div>`;
  });
  cmWrap.innerHTML = cmHtml;
}

// ── Utilities ──────────────────────────────────────────────────────────────
function truncate(str, len) {
  return str.length > len ? str.slice(0, len - 1) + "..." : str;
}
