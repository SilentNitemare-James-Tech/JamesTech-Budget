(() => {
  "use strict";

  // Shared settings and local calendar helpers.
  const defaultWeekStart = 1;
  const storageKey = "jamestech-budget-v1";
  const categories = ["Food", "Gas", "Bills", "Subscriptions", "Entertainment", "Other"];
  const colors = ["#76ebbb", "#82b1ff", "#ffc978", "#c3a5ff", "#ff9cad", "#a9bbcc"];
  const frequencies = { weekly: "Weekly", biweekly: "Every 2 weeks", monthly: "Monthly" };
  const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const money = cents => currency.format(cents / 100);
  const cents = dollars => Math.round(dollars * 100);
  const $ = id => document.getElementById(id);
  const income = $("income-form").elements;
  const schedule = $("pay-schedule").elements;
  const savings = $("savings-form").elements;
  const ira = $("ira-form").elements;
  const projection = $("projection-form").elements;
  const purchase = $("purchase-form").elements;
  const lists = [];
  const newId = () => window.crypto.randomUUID?.() ?? Date.now() + "-" + Math.random().toString(36).slice(2);
  let editingId = null;
  let editingPaycheck = null;

  function dateKey(date) {
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return String(date.getFullYear()).padStart(4, "0") + "-" + month + "-" + day;
  }

  function offsetDate(key, days) {
    const date = new Date(key + "T12:00:00");
    date.setDate(date.getDate() + days);
    return dateKey(date);
  }

  function startOfWeek(key, weekday = state.weekStartsOn ?? defaultWeekStart) {
    const day = new Date(key + "T12:00:00").getDay();
    return offsetDate(key, -((day - weekday + 7) % 7));
  }

  function validDate(key) {
    if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key) || key < "1900-01-01" || key > "9998-12-31") return false;
    const date = new Date(key + "T12:00:00");
    return Number.isFinite(date.getTime()) && dateKey(date) === key;
  }

  function displayDate(key) {
    return new Date(key + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  const today = () => dateKey(new Date());
  const validNumber = (value, max, min = 0) =>
    Number.isFinite(value) && value >= min && value <= max && Math.abs(value - cents(value) / 100) < 0.000001;
  const validMode = value => value === "amount" || value === "percent";
  const payCadences = { weekly: "Weekly", biweekly: "Every 2 weeks" };
  const validCadence = value => typeof value === "string" && Object.hasOwn(payCadences, value);
  const payWeeks = entry => entry.frequency === "biweekly" ? 2 : 1;
  const validSavingPlan = plan => plan && validMode(plan.mode) &&
    validNumber(plan.value, plan.mode === "percent" ? 100 : 1000000);
  const validWeekStart = value => Number.isInteger(value) && value >= 0 && value <= 6;
  const validSchedule = plan => plan === undefined || (plan &&
    validCadence(plan.frequency) && (plan.date === null || validDate(plan.date)));
  const validPay = entry => entry && validDate(entry.date) &&
    (entry.frequency === undefined || validCadence(entry.frequency)) &&
    validNumber(entry.rate, 1000000) && validNumber(entry.hours, 168 * payWeeks(entry)) &&
    validMode(entry.taxMode) && validNumber(entry.tax, entry.taxMode === "percent" ? 100 : 168000000 * payWeeks(entry));
  const validPurchase = item => item && typeof item.id === "string" && item.id.length > 0 &&
    typeof item.title === "string" && item.title.trim().length > 0 && item.title.length <= 100 &&
    validNumber(item.amount, 1000000, .01) && categories.includes(item.category) && validDate(item.date) &&
    (item.type === "One-time" && item.frequency === null ||
     item.type === "Recurring" && Object.hasOwn(frequencies, item.frequency));

  const defaultProjection = { years: 10, savingsRate: 0, iraRate: 0, savingsWeekly: 0, iraWeekly: 0 };
  const projectionFields = {
    years: value => Number.isInteger(value) && value >= 1 && value <= 50,
    savingsRate: value => validNumber(value, 20),
    iraRate: value => validNumber(value, 20),
    savingsWeekly: value => validNumber(value, 1000000),
    iraWeekly: value => validNumber(value, 1000000)
  };
  const validContribution = item => item && typeof item.id === "string" && item.id.length > 0 &&
    validDate(item.date) && validNumber(item.amount, 1000000, .01);

  const validNamedAmount = item => validContribution(item) && typeof item.title === "string" &&
    item.title.trim().length > 0 && item.title.length <= 100;
  const validExtraIncome = item => validNamedAmount(item) &&
    (item.frequency === null || Object.hasOwn(frequencies, item.frequency));

  // State and backup validation. Keep one saved snapshot per budget week.
  let selectedDate = today();
  let state = { version: 1, savings: { mode: "amount", value: 0, target: null }, drafts: [], history: [], purchases: [] };

  function validateBackup(data) {
    if (data?.version !== 1 ||
        (data.weekStartsOn !== undefined && !validWeekStart(data.weekStartsOn)) || !validSavingPlan(data.savings) || !validSchedule(data.paySchedule) ||
        (data.savings.target !== null && !validNumber(data.savings.target, 100000000)) ||
        !Array.isArray(data.drafts) || !Array.isArray(data.history) || !Array.isArray(data.purchases) ||
        !data.drafts.every(validPay) ||
        !data.history.every(entry => validPay(entry) && payTotals(entry).net >= 0 &&
          (entry.savingPlan === undefined || validSavingPlan(entry.savingPlan)) &&
          Number.isSafeInteger(entry.saved) && entry.saved >= 0 && entry.saved <= 16800000000 * payWeeks(entry)) ||
        !data.purchases.every(validPurchase)) {
      throw new Error("Invalid JamesTech Budget backup.");
    }
    const { iraContributions = [], extraIncome = [], manualSavings = [], projections = defaultProjection } = data;
    if (!Array.isArray(iraContributions) || !iraContributions.every(validContribution) ||
        !Array.isArray(extraIncome) || !extraIncome.every(validExtraIncome) ||
        !Array.isArray(manualSavings) || !manualSavings.every(validNamedAmount) ||
        !projections || !Object.entries(projectionFields).every(([field, valid]) => valid(projections[field]))) {
      throw new Error("Invalid savings or IRA data.");
    }
    const unique = (entries, key) => new Set(entries.map(key)).size === entries.length;
    if (!uniquePayWeeks(data, data.weekStartsOn ?? defaultWeekStart) || !unique(data.purchases, item => item.id) ||
        ![iraContributions, extraIncome, manualSavings].every(entries => unique(entries, item => item.id))) {
      throw new Error("The backup contains duplicate records.");
    }
    return data;
  }

  function uniquePayWeeks(budget, weekday) {
    return [budget.drafts, budget.history].every(entries =>
      new Set(entries.map(entry => startOfWeek(entry.date, weekday))).size === entries.length);
  }

  function announce(message) {
    $("status").hidden = false;
    $("status").textContent = message;
  }

  function persist() {
    if (accountId) {
      pending = true;
      void syncBudget();
      return false;
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
      return true;
    } catch {
      announce("Browser storage is unavailable. Export your data to keep a copy.");
      return false;
    }
  }

  function load() {
    try {
      const backup = localStorage.getItem(storageKey);
      if (backup !== null) state = validateBackup(JSON.parse(backup));
    } catch {
      announce("Saved data could not be loaded. Restore a JSON backup if you have one.");
    }
  }

  function setWeek(entries, entry) {
    const week = startOfWeek(entry.date);
    const index = entries.findIndex(item => startOfWeek(item.date) === week);
    if (index < 0) entries.push(entry);
    else entries[index] = entry;
  }

  // Money is calculated in cents. Recurring costs are rounded per purchase.
  function payTotals(entry) {
    const gross = cents(entry.rate * entry.hours);
    const tax = entry.taxMode === "percent" ? Math.round(gross * entry.tax / 100) : cents(entry.tax);
    return { gross, tax, net: gross - tax };
  }

  function weeklySavings(net) {
    const plan = state.savings;
    return plan.mode === "percent" ? Math.round(Math.max(0, net) * plan.value / 100) : cents(plan.value);
  }

  function paycheckSavings(entry, plan) {
    const { net } = payTotals(entry);
    return plan.mode === "percent" ? Math.round(net * plan.value / 100) : cents(plan.value) * payWeeks(entry);
  }

  function nextPayday(plan, from) {
    if (!plan?.date) return null;
    const period = 7 * payWeeks(plan);
    const elapsedDays = (Date.parse(from) - Date.parse(plan.date)) / 86400000;
    return offsetDate(plan.date, Math.max(0, Math.ceil(elapsedDays / period)) * period);
  }

  function fillSchedule() {
    schedule.frequency.value = state.paySchedule?.frequency ?? "weekly";
    schedule.date.value = state.paySchedule?.date ?? "";
    schedule.weekStartsOn.value = state.weekStartsOn ?? defaultWeekStart;
  }

  function weeklyAmount(item) {
    const cost = cents(item.amount);
    if (item.frequency === "biweekly") return Math.round(cost / 2);
    if (item.frequency === "monthly") return Math.round(cost * 12 / 52);
    return cost;
  }

  function budgetExpenses(start, end) {
    const totals = Object.fromEntries(categories.map(category => [category, 0]));
    for (const item of state.purchases) {
      const inScope = item.date <= end && (item.type === "Recurring" || item.date >= start);
      if (inScope) totals[item.category] += weeklyAmount(item);
    }
    return totals;
  }

  // Input handling and live dashboard.
  function readPay() {
    return {
      date: editingPaycheck ? income.date.value : selectedDate,
      frequency: income.frequency.value,
      rate: income.rate.valueAsNumber, hours: income.hours.valueAsNumber,
      taxMode: income.taxMode.value, tax: income.tax.valueAsNumber
    };
  }

  function weekPay() {
    const week = startOfWeek(selectedDate);
    const byWeek = entry => startOfWeek(entry.date) === week;
    return state.drafts.find(byWeek) || state.history.find(byWeek);
  }

  function fillIncome() {
    const entry = editingPaycheck ?? weekPay();
    income.date.value = editingPaycheck?.date ?? selectedDate;
    income.frequency.value = entry ? entry.frequency ?? "weekly" : state.paySchedule?.frequency ?? "weekly";
    $("income-title").textContent = editingPaycheck ? "Edit saved paycheck" : "Income calculator";
    $("save-paycheck").textContent = editingPaycheck ? "Save changes" : "Save paycheck";
    $("cancel-pay-edit").hidden = !editingPaycheck;
    income.rate.value = entry?.rate ?? 0;
    income.hours.value = entry?.hours ?? 0;
    income.taxMode.value = entry?.taxMode ?? "amount";
    income.tax.value = entry?.tax ?? 0;
    updateTaxField();
  }

  function updateTaxField() {
    const percent = income.taxMode.value === "percent";
    $("tax-label").textContent = percent ? "Taxes withheld (%)" : "Taxes withheld ($)";
    const entry = readPay();
    income.hours.max = 168 * payWeeks(entry);
    income.tax.max = percent ? 100 : 168000000 * payWeeks(entry);
    income.tax.setCustomValidity("");
    if (validPay(entry) && payTotals(entry).net < 0) {
      income.tax.setCustomValidity("Taxes withheld cannot exceed gross pay.");
    }
  }

  function fillSavings() {
    savings.mode.value = state.savings.mode;
    savings.value.value = state.savings.value;
    savings.target.value = state.savings.target ?? "";
    updateSavingsField();
  }

  function updateSavingsField() {
    const percent = savings.mode.value === "percent";
    $("saving-label").textContent = percent ? "Share of paycheck net pay (%)" : "Weekly amount ($)";
    savings.value.max = percent ? 100 : 1000000;
  }

  function renderDashboard() {
    const start = startOfWeek(selectedDate);
    const end = offsetDate(start, 6);
    $("week-label").textContent = displayDate(start) + " – " + displayDate(end);
    const upcomingPayday = nextPayday(state.paySchedule, today());
    $("next-payday").hidden = !upcomingPayday;
    if (upcomingPayday) $("next-payday").textContent = "Next scheduled payday: " + displayDate(upcomingPayday);

    const entry = readPay();
    const weeks = payWeeks(entry);
    // Blank or temporarily invalid fields contribute zero until corrected.
    for (const [field, max] of [["rate", 1000000], ["hours", 168 * weeks], ["tax", entry.taxMode === "percent" ? 100 : 168000000 * weeks]]) {
      if (!validNumber(entry[field], max)) entry[field] = 0;
    }
    const paycheck = payTotals(entry);
    const previousWeek = offsetDate(start, -7);
    const previousPaycheck = !editingPaycheck && !weekPay()
      ? state.history.find(item => item.frequency === "biweekly" && startOfWeek(item.date) === previousWeek)
      : null;
    const previousNet = previousPaycheck ? payTotals(previousPaycheck).net : 0;
    const net = previousPaycheck ? Math.floor(previousNet / 2) : Math.ceil(paycheck.net / weeks);
    $("income-allocation").hidden = !previousPaycheck && weeks === 1;
    if (previousPaycheck || weeks === 2) {
      $("income-allocation").textContent = previousPaycheck
        ? "Net Pay includes the second half of the " + displayDate(previousPaycheck.date) + " paycheck."
        : "Net Pay shows this week’s share of your two-week paycheck.";
    }
    const extra = (state.extraIncome ?? []).reduce((sum, item) => {
      const inScope = item.date <= end && (item.frequency !== null || item.date >= start);
      return inScope ? sum + weeklyAmount(item) : sum;
    }, 0);
    $("extra-income-summary").hidden = extra === 0;
    $("extra-income-summary").textContent = "Net Pay includes " + money(extra) + " in extra income this week.";
    const savedPaycheck = editingPaycheck ?? state.history.find(item => startOfWeek(item.date) === start);
    let saving = weeklySavings(net);
    if (previousPaycheck) {
      saving = Math.floor(previousPaycheck.saved / 2);
    } else if (savedPaycheck) {
      const recorded = editingPaycheck?.savingPlan ? paycheckSavings(entry, editingPaycheck.savingPlan) : savedPaycheck.saved;
      saving = Math.ceil(recorded / (editingPaycheck ? weeks : payWeeks(savedPaycheck)));
    }
    const totals = budgetExpenses(start, end);
    const expense = Object.values(totals).reduce((sum, value) => sum + value, 0);
    const iraThisWeek = iraTotal(item => item.date >= start && item.date <= end);
    const free = net + extra - saving - expense - iraThisWeek;
    $("gross-pay").value = money(paycheck.gross);
    $("paycheck-net").value = money(paycheck.net);
    $("net-pay").value = money(net + extra);
    $("weekly-saving").value = money(saving + iraThisWeek);
    $("total-expenses").value = money(expense);
    $("free-money").value = money(free);
    $("free-money").dataset.tone = free < 0 ? "red" : free < 5000 ? "yellow" : "green";
    $("free-caption").textContent = free < 0 ? "Over budget" : "Available after savings and expenses";

    const saved = savedTotal();
    const target = cents(state.savings.target ?? 0);
    $("saved-total").value = money(saved);
    $("overview-savings-balance").textContent = "Recorded balance " + money(saved);
    $("goal").hidden = target === 0;
    if (target > 0) {
      $("goal-progress").max = target;
      $("goal-progress").value = Math.min(saved, target);
      $("goal-caption").textContent = money(saved) + " of " + money(target) + " saved";
    }
    renderChart(totals, expense);
  }

  function node(tag, value, className) {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = value;
    if (className) element.className = className;
    return element;
  }

  function renderChart(totals, expense) {
    const chart = $("chart");
    const legend = $("chart-legend");
    chart.replaceChildren();
    legend.replaceChildren();
    let x = 0;
    categories.forEach((category, index) => {
      const color = colors[index];
      const value = totals[category];
      if (value > 0) {
        const width = value / expense * 300;
        const bar = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        for (const [name, attribute] of Object.entries({ x, y: 0, width, height: 16, fill: color })) {
          bar.setAttribute(name, attribute);
        }
        chart.append(bar);
        x += width;
      }
      const row = node("li");
      const swatch = node("span", "", "swatch");
      swatch.style.backgroundColor = color;
      row.append(swatch, node("span", category), node("span", money(value)));
      legend.append(row);
    });
  }

  function renderHistory() {
    const container = $("history");
    container.replaceChildren();
    if (state.history.length === 0) {
      container.append(node("p", "Save a paycheck to start your income history.", "muted"));
      return;
    }
    const scroll = node("div", undefined, "table-scroll");
    scroll.tabIndex = 0;
    scroll.setAttribute("aria-label", "Scrollable paycheck history");
    const table = node("table");
    const headings = table.createTHead().insertRow();
    for (const label of ["Payday", "Actions", "Frequency", "Hours", "Gross", "Taxes", "Net", "Savings"]) {
      const heading = node("th", label);
      heading.scope = "col";
      headings.append(heading);
    }
    const body = table.createTBody();
    for (const entry of [...state.history].sort((a, b) => b.date.localeCompare(a.date))) {
      const { gross, tax, net } = payTotals(entry);
      const row = body.insertRow();
      row.insertCell().textContent = displayDate(entry.date);
      const edit = node("button", "Edit");
      edit.type = "button";
      edit.setAttribute("aria-label", "Edit paycheck for " + displayDate(entry.date));
      edit.addEventListener("click", () => {
        editingPaycheck = entry;
        selectedDate = entry.date;
        income.date.setCustomValidity("");
        fillIncome();
        renderDashboard();
        // Bring the selected record directly into view for keyboard and touch users.
        activateView("income");
        income.date.focus();
      });
      const remove = node("button", "Delete");
      remove.type = "button";
      remove.setAttribute("aria-label", "Delete paycheck for " + displayDate(entry.date));
      remove.addEventListener("click", () => deletePaycheck(entry));
      const actions = node("div", undefined, "actions");
      actions.append(edit, remove);
      row.insertCell().append(actions);
      for (const value of [payCadences[entry.frequency ?? "weekly"], entry.hours,
        money(gross), money(tax), money(net), money(entry.saved)]) {
        row.insertCell().textContent = value;
      }
    }
    scroll.append(table);
    container.append(scroll);
  }

  function deletePaycheck(entry) {
    if (!window.confirm("Delete the paycheck for " + displayDate(entry.date) + " and clear its week’s income draft?")) return;
    const week = startOfWeek(entry.date);
    state.history = state.history.filter(item => item !== entry);
    state.drafts = state.drafts.filter(item => startOfWeek(item.date) !== week);
    if (editingPaycheck === entry) {
      editingPaycheck = null;
      income.date.setCustomValidity("");
    }
    if (!editingPaycheck && startOfWeek(selectedDate) === week) fillIncome();
    if (persist()) announce("Paycheck deleted.");
    refresh();
    $("history").querySelector("button")?.focus();
    if (state.history.length === 0) document.querySelector('[data-view="history"]').focus();
  }

  // Purchase lists, category totals, and editing.
  function fillCategories(select, includeAll = false) {
    if (includeAll) select.add(new Option("All categories", ""));
    for (const category of categories) select.add(new Option(category, category));
  }

  function buildLists() {
    for (const type of ["Recurring", "One-time"]) {
      const section = $("expense-template").content.firstElementChild.cloneNode(true);
      section.querySelector("h2").textContent = type;
      section.querySelector(".scope").textContent = type === "Recurring"
        ? "Weekly equivalents for listed purchases, including future start dates."
        : "Purchase totals across all dates.";
      const filter = section.querySelector(".filter");
      const sort = section.querySelector(".sort");
      fillCategories(filter, true);
      const list = { section, type, filter, sort };
      filter.addEventListener("change", () => renderList(list));
      sort.addEventListener("change", () => renderList(list));
      lists.push(list);
      $("purchase-lists").append(section);
    }
  }

  function renderList({ section, type, filter, sort }) {
    const rows = state.purchases.filter(item => item.type === type && (!filter.value || item.category === filter.value));
    const byDate = (a, b) => b.date.localeCompare(a.date);
    const order = {
      date: byDate,
      amount: (a, b) => b.amount - a.amount || byDate(a, b),
      category: (a, b) => a.category.localeCompare(b.category) || byDate(a, b)
    };
    rows.sort(order[sort.value]);
    const entries = section.querySelector(".entries");
    const totals = section.querySelector(".category-totals");
    entries.replaceChildren();
    totals.replaceChildren();
    const categoryCosts = Object.fromEntries(categories.map(category => [category, 0]));
    for (const item of rows) {
      categoryCosts[item.category] += weeklyAmount(item);
      const row = node("li");
      const heading = node("div", undefined, "entry-head");
      heading.append(node("strong", item.title), node("span", money(cents(item.amount)), "entry-amount"));
      const details = [item.category, displayDate(item.date)];
      if (type === "Recurring") details.push(frequencies[item.frequency], money(weeklyAmount(item)) + "/week");
      row.append(heading, node("p", details.join(" · "), "muted"));
      const actions = node("div", undefined, "actions");
      const edit = node("button", "Edit");
      const remove = node("button", "Delete");
      edit.type = remove.type = "button";
      edit.setAttribute("aria-label", "Edit " + item.title);
      remove.setAttribute("aria-label", "Delete " + item.title);
      edit.addEventListener("click", () => editPurchase(item));
      remove.addEventListener("click", () => deletePurchase(item));
      actions.append(edit, remove);
      row.append(actions);
      entries.append(row);
    }
    if (!rows.length) entries.append(node("li", "No matching purchases.", "muted"));
    for (const category of filter.value ? [filter.value] : categories) {
      totals.append(node("dt", category), node("dd", money(categoryCosts[category])));
    }
    const subtotal = Object.values(categoryCosts).reduce((sum, cost) => sum + cost, 0);
    section.querySelector(".subtotal").value = money(subtotal) + (type === "Recurring" ? "/wk" : "");
  }

  function updateFrequency() {
    const recurring = purchase.type.value === "Recurring";
    $("frequency-field").hidden = !recurring;
    purchase.frequency.disabled = !recurring;
  }

  function clearPurchase() {
    editingId = null;
    $("purchase-form").reset();
    purchase.title.setCustomValidity("");
    const start = startOfWeek(selectedDate);
    purchase.date.value = today() >= start && today() <= offsetDate(start, 6) ? today() : selectedDate;
    $("purchase-title").textContent = "Add a purchase";
    $("purchase-submit").textContent = "Add purchase";
    $("cancel-edit").hidden = true;
    updateFrequency();
  }

  function editPurchase(item) {
    editingId = item.id;
    for (const field of ["title", "amount", "category", "date", "type", "frequency"]) {
      purchase[field].value = item[field] ?? "weekly";
    }
    purchase.title.setCustomValidity("");
    $("purchase-title").textContent = "Edit purchase";
    $("purchase-submit").textContent = "Save changes";
    $("cancel-edit").hidden = false;
    updateFrequency();
    purchase.title.focus();
  }

  function deletePurchase(item) {
    if (!window.confirm("Delete " + item.title + "?")) return;
    state.purchases = state.purchases.filter(entry => entry.id !== item.id);
    if (editingId === item.id) clearPurchase();
    if (persist()) announce("Purchase deleted.");
    refresh();
  }

  const savedTotal = () => state.history.reduce((sum, item) => sum + item.saved, 0) +
    (state.manualSavings ?? []).reduce((sum, item) => sum + cents(item.amount), 0);
  const contributions = () => state.iraContributions ?? [];

  function iraTotal(include = () => true) {
    return contributions().reduce((sum, item) => include(item) ? sum + cents(item.amount) : sum, 0);
  }

  function fillProjection() {
    for (const [field, value] of Object.entries(defaultProjection)) {
      projection[field].value = state.projections?.[field] ?? value;
    }
    ira.date.value = today();
    ira.date.max = today();
    ira.amount.value = "";
  }

  function projectBalance(balance, annualRate, years, weeklyDeposit) {
    const weeks = years * 52;
    const deposits = weeks * weeklyDeposit;
    if (annualRate === 0) return { growth: 0, balance: balance + deposits };

    const weeklyLogRate = Math.log1p(annualRate / 100) / 52;
    const growthFactor = Math.expm1(weeks * weeklyLogRate);
    const projected = Math.round(balance * (1 + growthFactor) + weeklyDeposit * growthFactor / Math.expm1(weeklyLogRate));
    return { growth: projected - balance - deposits, balance: projected };
  }

  function renderProjections() {
    const { years, savingsRate, iraRate, savingsWeekly, iraWeekly } = state.projections ?? defaultProjection;
    $("projection-title").textContent = "Projected balances in " + years + (years === 1 ? " year" : " years");
    const savingsBalance = savedTotal();
    const iraBalance = iraTotal();
    const savingsResult = projectBalance(savingsBalance, savingsRate, years, cents(savingsWeekly));
    const iraResult = projectBalance(iraBalance, iraRate, years, cents(iraWeekly));
    const results = $("projection-results");
    results.replaceChildren();
    for (const [label, recorded, growth, balance] of [
      ["Savings", savingsBalance, savingsResult.growth, savingsResult.balance],
      ["IRA", iraBalance, iraResult.growth, iraResult.balance],
      ["Combined", savingsBalance + iraBalance, savingsResult.growth + iraResult.growth, savingsResult.balance + iraResult.balance]
    ]) {
      const row = results.insertRow();
      const heading = node("th", label);
      heading.scope = "row";
      row.append(heading);
      for (const value of [recorded, growth, balance]) row.insertCell().textContent = money(value);
    }
  }

  function renderIra() {
    $("ira-total").value = money(iraTotal());
    const history = $("ira-history");
    history.replaceChildren();
    const sorted = [...contributions()].sort((a, b) => b.date.localeCompare(a.date));
    if (!sorted.length) history.append(node("li", "No IRA contributions yet.", "muted"));
    for (const item of sorted) {
      const row = node("li");
      const heading = node("div", undefined, "entry-head");
      heading.append(node("strong", money(cents(item.amount))), node("span", displayDate(item.date), "muted"));
      const actions = node("div", undefined, "actions");
      const remove = node("button", "Delete");
      remove.type = "button";
      remove.setAttribute("aria-label", "Delete " + money(cents(item.amount)) + " contribution from " + displayDate(item.date));
      remove.addEventListener("click", () => {
        if (!window.confirm("Delete this IRA contribution?")) return;
        state.iraContributions = contributions().filter(entry => entry.id !== item.id);
        if (persist()) announce("IRA contribution deleted.");
        refresh();
      });
      actions.append(remove);
      row.append(heading, actions);
      history.append(row);
    }
  }

  $("ira-form").addEventListener("submit", event => {
    event.preventDefault();
    const item = {
      id: newId(),
      amount: ira.amount.valueAsNumber,
      date: ira.date.value
    };
    if (!validContribution(item) || item.date > today()) {
      announce("Enter a valid amount and a contribution date through today.");
      return;
    }
    (state.iraContributions ??= []).push(item);
    ira.amount.value = "";
    if (persist()) announce("IRA contribution added.");
    refresh();
  });

  $("projection-form").addEventListener("submit", event => event.preventDefault());
  for (const [field, valid] of Object.entries(projectionFields)) {
    projection[field].addEventListener("input", () => {
      const value = projection[field].valueAsNumber;
      if (!valid(value)) return;
      (state.projections ??= { ...defaultProjection })[field] = value;
      persist();
      renderProjections();
    });
  }

  function setupMoneyEntries(key, prefix, label, valid, emptyMessage) {
    const form = $(prefix + "-form");
    const fields = form.elements;
    const list = $(prefix + "-list");
    const save = form.querySelector('button[type="submit"]');
    const cancel = form.querySelector('button[type="button"]');
    let editing = null;

    function reset() {
      editing = null;
      form.reset();
      fields.date.value = today();
      if (!fields.frequency) fields.date.max = today();
      save.textContent = "Add " + label;
      cancel.hidden = true;
    }

    function render() {
      const entries = [...(state[key] ?? [])].sort((a, b) => b.date.localeCompare(a.date));
      list.replaceChildren();
      if (!entries.length) list.append(node("li", emptyMessage, "muted"));
      for (const item of entries) {
        const row = node("li");
        const heading = node("div", undefined, "entry-head");
        heading.append(node("strong", item.title), node("span", money(cents(item.amount)), "entry-amount"));
        const details = [displayDate(item.date)];
        if (item.frequency) details.push(frequencies[item.frequency]);
        const actions = node("div", undefined, "actions");
        const edit = node("button", "Edit");
        edit.type = "button";
        edit.setAttribute("aria-label", "Edit " + item.title);
        edit.addEventListener("click", () => {
          editing = item.id;
          fields.title.value = item.title;
          fields.amount.value = item.amount;
          fields.date.value = item.date;
          if (fields.frequency) fields.frequency.value = item.frequency ?? "";
          save.textContent = "Save changes";
          cancel.hidden = false;
          fields.title.focus();
        });
        const remove = node("button", "Delete");
        remove.type = "button";
        remove.setAttribute("aria-label", "Delete " + item.title);
        remove.addEventListener("click", () => {
          if (!window.confirm("Delete " + item.title + "?")) return;
          state[key] = state[key].filter(entry => entry.id !== item.id);
          if (editing === item.id) reset();
          if (persist()) announce("Entry deleted.");
          refresh();
          save.focus();
        });
        actions.append(edit, remove);
        row.append(heading, node("p", details.join(" · "), "muted"), actions);
        list.append(row);
      }
    }

    cancel.addEventListener("click", () => {
      reset();
      fields.title.focus();
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      const item = { id: editing ?? newId(), title: fields.title.value.trim(),
        amount: fields.amount.valueAsNumber, date: fields.date.value };
      if (fields.frequency) item.frequency = fields.frequency.value || null;
      if (!valid(item) || (!fields.frequency && item.date > today())) {
        announce("Enter a valid name, amount, and date.");
        return;
      }
      const entries = state[key] ?? [];
      state[key] = editing ? entries.map(entry => entry.id === editing ? item : entry) : [...entries, item];
      reset();
      if (persist()) announce("Entry saved.");
      refresh();
    });
    return { reset, render };
  }

  const moneyEntries = [
    setupMoneyEntries("extraIncome", "extra-income", "income", validExtraIncome, "No extra income logged."),
    setupMoneyEntries("manualSavings", "manual-savings", "savings", validNamedAmount, "No manual savings logged.")
  ];

  function refresh() {
    moneyEntries.forEach(entries => entries.render());
    renderIra();
    renderProjections();
    renderDashboard();
    renderHistory();
    lists.forEach(renderList);
  }

  // Pay schedules set a default. Historical entries retain their own frequency.
  $("pay-schedule").addEventListener("submit", event => {
    event.preventDefault();
    const frequency = schedule.frequency.value;
    const date = schedule.date.value || null;
    const weekday = Number(schedule.weekStartsOn.value);
    if (!validCadence(frequency) || (date !== null && !validDate(date)) || !validWeekStart(weekday)) return;
    const weekChanged = weekday !== (state.weekStartsOn ?? defaultWeekStart);
    if (weekChanged && !uniquePayWeeks(state, weekday)) {
      announce("This start day would put more than one saved paycheck or draft in the same week. Choose another day.");
      return;
    }
    state.paySchedule = { frequency, date };
    state.weekStartsOn = weekday;
    if (!editingPaycheck && (weekChanged || !weekPay())) fillIncome();
    if (weekChanged && !editingId) {
      const start = startOfWeek(selectedDate);
      purchase.date.value = today() >= start && today() <= offsetDate(start, 6) ? today() : selectedDate;
    }
    if (persist()) announce("Pay schedule saved.");
    renderDashboard();
  });

  $("cancel-pay-edit").addEventListener("click", () => {
    editingPaycheck = null;
    income.date.setCustomValidity("");
    fillIncome();
    renderDashboard();
    activateView("history");
  });

  // Connect form events and persist valid edits as they happen.
  $("income-form").addEventListener("input", event => {
    if (event.target === income.date) return;
    updateTaxField();
    const entry = readPay();
    if (!editingPaycheck && validPay(entry)) {
      setWeek(state.drafts, entry);
      persist();
    }
    renderDashboard();
  });

  income.date.addEventListener("change", () => {
    income.date.setCustomValidity("");
    if (editingPaycheck) {
      updateTaxField();
      return;
    }
    if (!validDate(income.date.value)) {
      income.date.value = selectedDate;
      return;
    }
    selectedDate = income.date.value;
    fillIncome();
    if (!editingId) {
      const start = startOfWeek(selectedDate);
      purchase.date.value = today() >= start && today() <= offsetDate(start, 6) ? today() : selectedDate;
    }
    renderDashboard();
  });

  $("income-form").addEventListener("submit", event => {
    event.preventDefault();
    updateTaxField();
    if (!$("income-form").reportValidity()) return;
    const entry = readPay();
    if (!validPay(entry)) return;
    const previous = editingPaycheck;
    const oldWeek = previous ? startOfWeek(previous.date) : null;
    const newWeek = startOfWeek(entry.date);
    if (previous && oldWeek !== newWeek) {
      const occupied = [...state.history, ...state.drafts].some(item => startOfWeek(item.date) === newWeek);
      if (occupied) {
        income.date.setCustomValidity("That week already has paycheck data. Choose another date.");
        income.date.reportValidity();
        return;
      }
      state.history = state.history.filter(item => startOfWeek(item.date) !== oldWeek);
      state.drafts = state.drafts.filter(item => startOfWeek(item.date) !== oldWeek);
    }
    const plan = previous ? previous.savingPlan : { mode: state.savings.mode, value: state.savings.value };
    const saved = plan ? paycheckSavings(entry, plan) : previous.saved;
    setWeek(state.drafts, entry);
    setWeek(state.history, { ...entry, ...(plan && { savingPlan: plan }), saved });
    editingPaycheck = null;
    selectedDate = entry.date;
    fillIncome();
    if (!editingId) purchase.date.value = entry.date;
    if (persist()) announce(previous ? "Saved paycheck updated." : "Paycheck added to history.");
    refresh();
    if (previous) activateView("history");
  });

  $("savings-form").addEventListener("submit", event => event.preventDefault());
  $("savings-form").addEventListener("input", event => {
    updateSavingsField();
    // Save the mode and its amount together so a dollar amount cannot become an invalid percentage.
    if (event.target !== savings.target && savings.value.validity.valid) {
      state.savings.mode = savings.mode.value;
      state.savings.value = savings.value.valueAsNumber;
      persist();
    } else if (event.target === savings.target && savings.target.validity.valid) {
      state.savings.target = savings.target.value === "" ? null : savings.target.valueAsNumber;
      persist();
    }
    renderDashboard();
  });

  purchase.type.addEventListener("change", updateFrequency);
  purchase.title.addEventListener("input", () => purchase.title.setCustomValidity(""));
  $("cancel-edit").addEventListener("click", clearPurchase);
  $("purchase-form").addEventListener("submit", event => {
    event.preventDefault();
    const title = purchase.title.value.trim();
    if (!title) {
      purchase.title.setCustomValidity("Enter a purchase name.");
      purchase.title.reportValidity();
      return;
    }
    const item = {
      id: editingId ?? newId(),
      title, amount: purchase.amount.valueAsNumber, category: purchase.category.value,
      date: purchase.date.value, type: purchase.type.value,
      frequency: purchase.type.value === "Recurring" ? purchase.frequency.value : null
    };
    if (!validPurchase(item)) return;
    const message = editingId ? "Purchase updated." : "Purchase added.";
    if (editingId) state.purchases = state.purchases.map(entry => entry.id === editingId ? item : entry);
    else state.purchases.push(item);
    clearPurchase();
    if (persist()) announce(message);
    refresh();
  });

  // Reset affects the current budget week. Backups include all records and drafts.
  $("reset").addEventListener("click", () => {
    if (!window.confirm("Clear hours and one-time purchases for the current budget week? Saved history will be kept.")) return;
    selectedDate = today();
    const start = startOfWeek(selectedDate);
    const end = offsetDate(start, 6);
    editingPaycheck = null;
    income.date.setCustomValidity("");
    const entry = weekPay();
    setWeek(state.drafts, {
      date: selectedDate, frequency: entry?.frequency ?? state.paySchedule?.frequency ?? "weekly",
      hours: 0, rate: entry?.rate ?? 0, taxMode: entry?.taxMode ?? "amount",
      tax: entry?.taxMode === "percent" ? entry.tax : 0
    });
    state.purchases = state.purchases.filter(item => item.type === "Recurring" || item.date < start || item.date > end);
    fillIncome();
    clearPurchase();
    if (persist()) announce("Current week reset. Saved history is intact.");
    refresh();
  });

  $("export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = node("a");
    link.href = url;
    link.download = "jamestech-budget-" + today() + ".json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $("import").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    let backup;
    try {
      backup = validateBackup(JSON.parse(await file.text()));
    } catch {
      announce("Import failed. Choose a valid JamesTech Budget JSON backup.");
      return;
    }
    if (!window.confirm("Replace the current budget data with this backup?")) return;
    state = backup;
    editingPaycheck = null;
    selectedDate = today();
    fillIncome();
    fillSavings();
    fillProjection();
    fillSchedule();
    moneyEntries.forEach(entries => entries.reset());
    clearPurchase();
    if (persist()) announce("Backup restored.");
    refresh();
  });

  // Console navigation keeps the entire budget in memory while switching views.
  const viewButtons = [...document.querySelectorAll("[data-view]")];
  const viewPanels = [...document.querySelectorAll("[data-screen]")];

  function activateView(view) {
    for (const panel of viewPanels) panel.hidden = panel.dataset.screen !== view;
    for (const button of viewButtons) {
      if (button.dataset.view === view) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
  }

  for (const button of viewButtons) {
    button.addEventListener("click", () => activateView(button.dataset.view));
  }

  function showLogin(visible) {
    $("account-panel").hidden = !visible;
    $("budget-main").hidden = visible;
    $("top-actions").hidden = visible;
    $("open-login").hidden = Boolean(accountId) || !cloud;
    document.body.classList.toggle("login-screen", visible);
    if (visible) {
      $("status").hidden = true;
      window.scrollTo(0, 0);
    }
  }

  $("open-login").addEventListener("click", () => showLogin(true));
  $("continue-guest").addEventListener("click", () => {
    if (recovering) {
      $("sign-out").click();
      return;
    }
    showLogin(false);
  });

  // Account storage. The guest budget stays under its original browser key.
  let cloud = null;
  let accountId = null;
  let revision = null;
  let pending = false;
  let writing = null;
  let conflict = false;
  let recovering = false;
  let switching = false;

  const authForm = $("account-form");
  const emailField = authForm.elements.email;
  const passwordField = authForm.elements.password;
  const accountMessage = message => { $("account-status").textContent = message; };
  function lockBudget(locked) {
    $("budget-main").inert = locked;
    $("export").disabled = $("import").disabled = locked;
  }
  const emptyBudget = () => ({ version: 1, savings: { mode: "amount", value: 0, target: null }, drafts: [], history: [], purchases: [] });

  function displayBudget() {
    editingPaycheck = null;
    income.date.setCustomValidity("");
    selectedDate = today();
    fillIncome();
    fillSavings();
    fillProjection();
    fillSchedule();
    moneyEntries.forEach(entries => entries.reset());
    clearPurchase();
    refresh();
  }

  // An update succeeds only if the cloud revision still matches our last read.
  // That prevents an older tab or device from silently overwriting a newer save.
  async function syncBudget() {
    if (writing || !pending || conflict || !accountId) return;
    const owner = accountId;
    pending = false;
    $("retry-sync").hidden = true;
    accountMessage("Saving to your account…");
    writing = (async () => {
      try {
        const snapshot = JSON.parse(JSON.stringify(state));
        const request = revision === null
          ? cloud.from("budgets").insert({ owner, budget: snapshot, revision: 1 })
          : cloud.from("budgets").update({ budget: snapshot, revision: revision + 1 }).eq("owner", owner).eq("revision", revision);
        const { data, error } = await request.select("revision").maybeSingle();
        if (accountId !== owner) return;
        if (error && error.code !== "23505") throw error;
        if (!data) {
          conflict = true;
          pending = true;
          $("reload-cloud").hidden = false;
          accountMessage("Another device saved a newer budget. Export your current edits before loading the cloud copy.");
          return;
        }
        revision = data.revision;
        accountMessage("Saved to your account.");
      } catch {
        if (accountId !== owner) return;
        pending = true;
        $("retry-sync").hidden = false;
        accountMessage("Couldn’t save to your account. Retry sync or export a backup before leaving.");
      }
    })();
    await writing;
    writing = null;
    if (pending && !conflict && $("retry-sync").hidden) void syncBudget();
  }

  async function openAccount(session, force = false) {
    const next = session?.user.id ?? null;
    if (switching || (!force && next === accountId)) return;
    switching = true;
    lockBudget(true);
    $("retry-sync").hidden = $("reload-cloud").hidden = true;
    $("sign-out").hidden = !next;
    authForm.hidden = Boolean(next);
    accountMessage(next ? "Loading your budget…" : "Using the budget saved in this browser.");
    try {
      if (writing) await writing;
      accountId = next;
      pending = conflict = false;
      revision = null;
      state = emptyBudget();
      if (next) {
        const { data, error } = await cloud.from("budgets").select("budget, revision").eq("owner", next).maybeSingle();
        if (error) throw error;
        if (data) {
          state = validateBackup(data.budget);
          revision = data.revision;
        }
        accountMessage("Signed in as " + session.user.email + ".");
      } else {
        load();
      }
      displayBudget();
      showLogin(!next);
      lockBudget(false);
    } catch {
      if (next) showLogin(false);
      // Keep the editor locked so a failed read cannot overwrite stored data.
      accountMessage("Couldn’t load your account budget. Sign out and sign in to retry.");
    } finally {
      switching = false;
    }
  }

  async function authAction(action) {
    if (switching) return;
    try {
      await action();
    } catch (error) {
      accountMessage(error?.message || "Couldn’t connect to account services.");
    }
  }

  async function initializeAccounts() {
    const config = window.JAMESTECH_CLOUD;
    if (!config?.url || !config?.publishableKey) return;
    showLogin(true);
    $("continue-guest").disabled = true;
    lockBudget(true);
    accountMessage("Checking your sign-in…");
    try {
      const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
      cloud = createClient(config.url, config.publishableKey, { auth: { flowType: "pkce" } });
      cloud.auth.onAuthStateChange((event, session) => {
        // Schedule database calls outside Supabase's auth callback.
        setTimeout(() => {
          $("continue-guest").disabled = false;
          if (event === "PASSWORD_RECOVERY") {
            recovering = true;
            showLogin(true);
            $("continue-guest").textContent = "Cancel password reset";
            lockBudget(true);
            authForm.hidden = false;
            $("sign-out").hidden = false;
            emailField.parentElement.hidden = true;
            emailField.required = false;
            $("sign-up").hidden = $("forgot-password").hidden = true;
            $("sign-in").textContent = "Update password";
            accountMessage("Enter a new password for your account.");
          } else if (!recovering || event === "SIGNED_OUT") {
            if (event === "SIGNED_OUT") resetRecoveryForm();
            void openAccount(session, event === "INITIAL_SESSION");
          }
        }, 0);
      });
    } catch {
      authForm.hidden = true;
      showLogin(false);
      accountMessage("Account services are unavailable. The local budget is available.");
      lockBudget(false);
    }
  }

  function resetRecoveryForm() {
    recovering = false;
    $("continue-guest").textContent = "Continue on this device";
    emailField.parentElement.hidden = false;
    emailField.required = true;
    $("sign-up").hidden = $("forgot-password").hidden = false;
    $("sign-in").textContent = "Sign in";
  }

  const redirectUrl = () => new URL(location.pathname, location.origin).href;

  authForm.addEventListener("submit", event => {
    event.preventDefault();
    void authAction(async () => {
      if (recovering) {
        if (passwordField.value.length < 8) throw new Error("Use at least 8 characters for your password.");
        const { data, error } = await cloud.auth.updateUser({ password: passwordField.value });
        if (error) throw error;
        authForm.reset();
        resetRecoveryForm();
        await openAccount({ user: data.user }, true);
        return;
      }
      const { error } = await cloud.auth.signInWithPassword({ email: emailField.value.trim(), password: passwordField.value });
      if (error) throw error;
      authForm.reset();
    });
  });

  $("sign-up").addEventListener("click", () => void authAction(async () => {
    if (!authForm.reportValidity()) return;
    if (passwordField.value.length < 8) throw new Error("Use at least 8 characters for your password.");
    const { data, error } = await cloud.auth.signUp({
      email: emailField.value.trim(), password: passwordField.value, options: { emailRedirectTo: redirectUrl() }
    });
    if (error) throw error;
    authForm.reset();
    if (!data.session) accountMessage("Check your email for a confirmation link. Open it in this browser.");
  }));

  $("forgot-password").addEventListener("click", () => void authAction(async () => {
    if (!emailField.reportValidity()) return;
    const { error } = await cloud.auth.resetPasswordForEmail(emailField.value.trim(), { redirectTo: redirectUrl() });
    if (error) throw error;
    accountMessage("If that address is registered, a reset link will arrive by email. Open it in this browser.");
  }));

  $("sign-out").addEventListener("click", () => void authAction(async () => {
    if (writing) await writing;
    if (pending || writing) {
      accountMessage("Your latest edits are unsaved. Retry sync, or export them and reload the page before signing out.");
      return;
    }
    const { error } = await cloud.auth.signOut({ scope: "local" });
    if (error) throw error;
    if (recovering) {
      resetRecoveryForm();
      await openAccount(null, true);
    }
  }));

  $("retry-sync").addEventListener("click", () => void syncBudget());
  $("reload-cloud").addEventListener("click", () => void authAction(async () => {
    if (!window.confirm("Discard unsynced edits and load the saved cloud budget?")) return;
    const { data, error } = await cloud.auth.getSession();
    if (error) throw error;
    await openAccount(data.session, true);
  }));
  window.addEventListener("beforeunload", event => {
    if (!pending && !writing) return;
    event.preventDefault();
    event.returnValue = "";
  });

  // Initialize the dashboard from browser storage.
  load();
  fillIncome();
  fillSavings();
  fillProjection();
  fillSchedule();
  moneyEntries.forEach(entries => entries.reset());
  fillCategories(purchase.category);
  clearPurchase();
  buildLists();
  refresh();
  void initializeAccounts();
})();





