const cardsEl = document.getElementById("cards");
const headlineEl = document.getElementById("headline");
const updatedEl = document.getElementById("updated-label");
const errorBanner = document.getElementById("error-banner");
const eegBayEl = document.getElementById("eeg-bay");
const eegTraceEl = document.getElementById("eeg-trace");
const eegStatusLabelEl = document.getElementById("eeg-status-label");

const EEG_WAVEFORMS = {
  green: "M0,38 L78,38 L92,38 L100,26 L108,52 L116,14 L126,60 L134,34 L144,38 L228,38 L242,38 L250,28 L258,48 L266,18 L276,56 L284,36 L296,38 L420,38",
  yellow: "M0,38 L42,38 L52,22 L60,54 L70,18 L80,58 L92,30 L104,44 L146,38 L160,24 L172,56 L184,12 L196,62 L210,32 L226,42 L280,38 L294,20 L306,56 L318,28 L334,44 L420,38",
  red: "M0,38 L34,38 L44,10 L54,66 L64,8 L74,64 L86,38 L138,38 L148,14 L158,64 L168,38 L290,38 L298,35 L306,41 L314,38 L420,38",
};

const expandedModels = new Set();

function timeAgo(unixSec) {
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function currentReceiptBucket(date = new Date()) {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(Math.floor(date.getUTCMinutes() / 15) * 15).padStart(2, "0");
  return `${yyyy}${mm}${dd}-${hh}${min}`;
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-9999px";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  document.body.removeChild(area);
  return ok;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function categoryLabel(cat) {
  if (cat === "nerf") return "nerf / dumb";
  if (cat === "outage") return "outage / slow";
  return "good vibes";
}

function renderSource(model) {
  if (!model.source) return "";
  const complaints = (model.counts?.nerfReports ?? 0) + (model.counts?.outageReports ?? 0);
  const source = model.source === "hackernews" ? "Hacker News" : "Reddit";
  const volume = typeof model.complaintVolumeRatio === "number"
    ? " Complaint count: " + model.complaintVolumeRatio.toFixed(1) + "× that source's average 24h count."
    : "";
  return '<p class="card-source" style="font-size:0.8rem;opacity:0.8;margin:0 0 0.75rem">Source: ' + source +
    '. ' + complaints + (complaints === 1 ? ' complaint. ' : ' complaints. ') +
    escapeHtml((model.baselineNote ?? "") + volume) + '</p>';
}

function renderCard(model) {
  const isOpen = expandedModels.has(model.id);
  const receiptsCount = model.receipts.length;

  const themesHtml =
    model.topThemes.length > 0 && ["yellow", "red"].includes(model.communityStatus ?? model.status)
      ? `<div class="themes">${model.topThemes
          .map((t) => `<span class="theme-tag">${escapeHtml(t)}</span>`)
          .join("")}</div>`
      : "";

  const receiptsHtml =
    isOpen && receiptsCount > 0
      ? `<ul class="receipts-list">
          ${model.receipts
            .map(
              (r) => `
            <li class="receipt-item">
              <a class="receipt-link" href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer">
                ${escapeHtml(r.title)}
              </a>
              <div class="receipt-meta">
                <span class="badge badge-${escapeHtml(r.category)}">${categoryLabel(r.category)}</span>
                <span>${escapeHtml(r.subreddit === "Hacker News" ? r.subreddit : "r/" + r.subreddit)}</span>
                <span>${timeAgo(r.createdUtc)}</span>
              </div>
            </li>
          `,
            )
            .join("")}
        </ul>`
      : "";

  const hours = Math.max(1, Math.round(model.coverageHours || 0));
  const asOf = model.stale && model.dataAsOf ? `, as of ${timeAgo(Math.floor(Date.parse(model.dataAsOf) / 1000))}` : "";
  const scannedText =
    model.counts.totalScanned > 0
      ? `${model.counts.totalScanned} posts from the last ${hours}h${asOf}`
      : "No recent posts loaded";

  const toggleHtml =
    receiptsCount > 0
      ? `<button class="receipts-toggle" type="button" data-model="${escapeHtml(model.id)}" aria-expanded="${isOpen}">
          ${isOpen ? "Hide receipts ▴" : `See the receipts (${receiptsCount}) ▾`}
        </button>`
      : model.counts.totalScanned > 0
        ? `<span>All quiet</span>`
        : "";

  const officialBadge =
    model.officialStatus && model.officialStatus.indicator !== "none"
      ? `<a class="signal-pill signal-official" href="${escapeHtml(model.officialStatus.url)}" target="_blank" rel="noopener noreferrer">Official: ${escapeHtml(model.officialStatus.description)}</a>`
      : "";

  const baselineBadge =
    typeof model.baselineRatio === "number" && model.baselineRatio >= 1.5
      ? `<span class="signal-pill signal-spike">${model.baselineRatio.toFixed(1)}× normal</span>`
      : "";

  const signalsHtml = officialBadge || baselineBadge ? `<div class="signals-row">${officialBadge}${baselineBadge}</div>` : "";

  const hourKey = `lobo_voted_${model.id}_${new Date().toISOString().slice(0, 13)}`;
  const alreadyVoted = Boolean(window.localStorage && localStorage.getItem(hourKey));
  const voteCount = Number(model.crowdVotes1h) || 0;
  const voteCountLabel = voteCount === 1 ? "1 person felt this (1h)" : `${voteCount} felt this (1h)`;

  return `
    <article class="card status-${escapeHtml(model.status)}">
      <div class="card-head">
        <div>
          <h2 class="model-title"><a class="model-title-link" href="/${escapeHtml(model.id)}">${escapeHtml(model.name)}</a></h2>
          <p class="model-subtitle">${escapeHtml(model.subtitle)}</p>
        </div>
        <span class="verdict-pill ${escapeHtml(model.status)}">
          <i class="dot dot-${escapeHtml(model.status)}"></i>
          ${escapeHtml(model.verdict)}
        </span>
      </div>

      ${signalsHtml}
      <p class="card-summary">${escapeHtml(model.summary)}</p>
      ${renderSource(model)}
      ${themesHtml}

      <div class="vote-row">
        <button class="vote-btn${alreadyVoted ? " voted" : ""}" type="button" data-vote-model="${escapeHtml(model.id)}" ${alreadyVoted ? "disabled" : ""}>
          ${alreadyVoted ? "✓ Logged for this hour" : "Feels lobotomized for me too"}
        </button>
        <span class="vote-count">${voteCountLabel}</span>
      </div>

      <div class="card-share-row">
        <button class="copy-receipt-btn" type="button" data-receipt-model="${escapeHtml(model.id)}">Copy receipt link</button>
        <a class="model-detail-link" href="/${escapeHtml(model.id)}">Card &amp; badge ↗</a>
      </div>

      <div class="card-foot">
        <span>${scannedText}</span>
        ${toggleHtml}
      </div>

      ${receiptsHtml}
    </article>
  `;
}

let lastSnapshot = null;

function render(snapshot) {
  lastSnapshot = snapshot;
  headlineEl.textContent = snapshot.headline;
  const sourceNote = document.getElementById("source-note");
  if (sourceNote) sourceNote.textContent = snapshot.sourceNote ?? "";
  headlineEl.classList.remove("loading-pulse");

  const updatedUnix = Math.floor(new Date(snapshot.generatedAt).getTime() / 1000);
  updatedEl.textContent = `Updated ${timeAgo(updatedUnix)}`;

  if (eegBayEl && eegTraceEl && eegStatusLabelEl && Array.isArray(snapshot.models)) {
    const hasRed = snapshot.models.some((m) => m.status === "red");
    const hasYellow = snapshot.models.some((m) => m.status === "yellow");
    const mood = hasRed ? "red" : hasYellow ? "yellow" : "green";
    eegBayEl.setAttribute("data-mood", mood);
    eegTraceEl.setAttribute("d", EEG_WAVEFORMS[mood]);
    eegStatusLabelEl.textContent =
      mood === "red"
        ? "Lobotomy spike detected"
        : mood === "yellow"
          ? "Elevated chatter"
          : "Steady signal";
  }

  cardsEl.innerHTML = snapshot.models.map(renderCard).join("");
  errorBanner.classList.add("hidden");
}

cardsEl.addEventListener("click", async (event) => {
  const copyBtn = event.target.closest(".copy-receipt-btn");
  if (copyBtn) {
    const modelId = copyBtn.getAttribute("data-receipt-model");
    if (!modelId) return;
    const url = `${window.location.origin}/${encodeURIComponent(modelId)}?t=${currentReceiptBucket()}`;
    const copied = await copyText(url);
    if (copied) {
      if (copyBtn._resetTimer) clearTimeout(copyBtn._resetTimer);
      copyBtn.textContent = "Receipt copied ✓";
      copyBtn.classList.add("copied");
      copyBtn._resetTimer = setTimeout(() => {
        copyBtn.textContent = "Copy receipt link";
        copyBtn.classList.remove("copied");
        copyBtn._resetTimer = null;
      }, 2000);
    }
    return;
  }

  const voteBtn = event.target.closest(".vote-btn");
  if (voteBtn && lastSnapshot) {
    const modelId = voteBtn.getAttribute("data-vote-model");
    if (!modelId) return;
    voteBtn.disabled = true;
    voteBtn.textContent = "Logging…";
    try {
      const res = await fetch("/api/vote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const hourKey = `lobo_voted_${modelId}_${new Date().toISOString().slice(0, 13)}`;
        try { localStorage.setItem(hourKey, "1"); } catch {}
        const target = lastSnapshot.models.find((m) => m.id === modelId);
        if (target && typeof data.count1h === "number") target.crowdVotes1h = data.count1h;
        render(lastSnapshot);
        return;
      }
    } catch {}
    voteBtn.disabled = false;
    voteBtn.textContent = "Feels lobotomized for me too";
    return;
  }

  const btn = event.target.closest(".receipts-toggle");
  if (!btn || !lastSnapshot) return;
  const id = btn.getAttribute("data-model");
  if (!id) return;
  if (expandedModels.has(id)) {
    expandedModels.delete(id);
  } else {
    expandedModels.add(id);
  }
  render(lastSnapshot);
});

async function loadPulse() {
  try {
    const res = await fetch("/api/pulse");
    if (!res.ok) throw new Error(`Server returned ${res.status}`);
    const data = await res.json();
    render(data);
  } catch (err) {
    errorBanner.textContent = `Couldn't refresh right now (${err.message}). We'll keep trying.`;
    errorBanner.classList.remove("hidden");
  }
}

const waitlistForm = document.getElementById("waitlist-form");
const waitlistEmail = document.getElementById("waitlist-email");
const waitlistBtn = document.getElementById("waitlist-btn");
const waitlistStatus = document.getElementById("waitlist-status");

if (waitlistForm && waitlistEmail && waitlistBtn && waitlistStatus) {
  waitlistForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = waitlistEmail.value.trim();
    const hp = waitlistForm.querySelector('input[name="website"]')?.value || "";
    if (!email) {
      waitlistStatus.textContent = "Enter an email address first.";
      waitlistStatus.className = "waitlist-status error";
      return;
    }
    waitlistBtn.disabled = true;
    waitlistStatus.textContent = "Saving…";
    waitlistStatus.className = "waitlist-status";
    try {
      const res = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, website: hp }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not save signup.");
      waitlistEmail.value = "";
      waitlistStatus.textContent = "You're on the list. We'll only email if we launch the canary alerts.";
      waitlistStatus.className = "waitlist-status ok";
    } catch (err) {
      waitlistStatus.textContent = err.message || "Something went wrong.";
      waitlistStatus.className = "waitlist-status error";
    } finally {
      waitlistBtn.disabled = false;
    }
  });
}

// Initial load + gentle 30-minute auto-refresh
loadPulse();
setInterval(() => loadPulse(), 30 * 60 * 1000);
