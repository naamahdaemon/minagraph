const { Graph } = graphology;
let currentTheme = "dark"; // 👈 Declare it globally so reducers and other functions can use it
let API_TOKEN = "minataur-token:your_minataur_token_here";
let BASE_KEY = "";
let LIMIT = 10;
let FIRST_ITERATION_LIMIT = 10;
let DEPTH = 2;
let FETCH_START_TIMESTAMP = null;
let FETCH_END_TIMESTAMP = null;
const fetchBlockRangeCache = new Map();
const alchemyBlockTimestampCache = new Map();
const minaRosettaBlockTimestampCache = new Map();
const MINA_ROSETTA_PROXY_KEY = "755beb7f-24bc-4ead-924c-031e89af6d89";
const MINA_DEVNET_ROSETTA_URL = "https://devnet-rosetta.naamahdaemon.eu";
const WIDTH = 2000;
const HEIGHT = 2000;
const visitedKeys = new Set();
let visitedKeysByChain = new Map();
let fetchProfilesByChain = new Map();
let nodeFetchCoverageByChain = new Map();
const nameColorMap = new Map();
let transactionsByNeighbor = {};

function dateInputToUtcTimestamp(value, endOfDay = false) {
  if (!value) return null;
  const suffix = endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z";
  const timestamp = Date.parse(`${value}${suffix}`);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function syncFetchDateRangeFromInputs() {
  const startValue = document.getElementById("param-start-date")?.value || "";
  const endValue = document.getElementById("param-end-date")?.value || "";
  const start = dateInputToUtcTimestamp(startValue, false);
  const end = dateInputToUtcTimestamp(endValue, true);
  if (start !== null && end !== null && start > end) {
    showErrorPopup("Fetch start date must be before or equal to end date.");
    return false;
  }
  FETCH_START_TIMESTAMP = start;
  FETCH_END_TIMESTAMP = end;
  return true;
}

function getTransactionTimestampMs(transaction) {
  const value = transaction?.timestamp ?? transaction?.blockTime ?? transaction?.timeStamp;
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string" && !/^\d+(\.\d+)?$/.test(value)) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

function isTransactionInFetchDateRange(transaction) {
  if (FETCH_START_TIMESTAMP === null && FETCH_END_TIMESTAMP === null) return true;
  const timestamp = getTransactionTimestampMs(transaction);
  if (timestamp === null) return false;
  return (FETCH_START_TIMESTAMP === null || timestamp >= FETCH_START_TIMESTAMP) &&
    (FETCH_END_TIMESTAMP === null || timestamp <= FETCH_END_TIMESTAMP);
}

function filterTransactionsByFetchDateRange(transactions) {
  return (transactions || []).filter(isTransactionInFetchDateRange);
}

let totalSteps = 0;
let currentStep = 0;
let pause = false;
let graph, renderer;
let adaptiveViewportManager = null;
const ADAPTIVE_VIEWPORT_STORAGE_KEY = "minagraph-adaptive-viewport-enabled";
const ADAPTIVE_VIEWPORT_SETTINGS_STORAGE_KEY = "minagraph-adaptive-viewport-settings";
const LAYOUT_SCOPE_STORAGE_KEY = "minagraph-layout-scope";
const AMOUNT_WEIGHTED_LAYOUT_STORAGE_KEY = "minagraph-layout-amount-weighting";
const AMOUNT_WEIGHTED_LAYOUT_DEFAULT_INFLUENCE = 35;
const ADAPTIVE_VIEWPORT_DEFAULTS = Object.freeze({
  minDistancePx: 64,
  viewportMarginPercent: 0.08,
  positionStability: 0.18,
  maxDisplacementPx: 120,
  aspectAdaptation: 0.5,
});

let hoveredNode = null;
let searchQuery = "";
let searchDirectlyMatchedNodes = new Set();
let selectedNode = null;
let strictTouchFocusedNode = null;
let multiSelectionEnabled = false;
let multiSelectionActivationMode = null;
let multiSelectionFocused = false;
let multiSelectionFollowLinks = false;
let multiSelectionFetchInProgress = false;
let suppressGraphStageClickUntil = 0;
const manuallyMultiSelectedNodes = new Set();
const timelineMultiSelectedNodes = new Set();
let selectedNodeDirectionFilter = "all";
let nodeColorMenuNode = null;
let showNodeTransactionsChronologically = false;
const NODE_TRANSACTION_PAGE_SIZE = 100;
let nodeTransactionRenderLimit = NODE_TRANSACTION_PAGE_SIZE;
let nodeTransactionRenderContext = "";

//let commandTypeFilter = null;
const commandTypeFilter = new Set(); // allows multiple command types
const chainFilter = new Set();
const tokenFilter = new Set();
let tokenFilterCatalog = new Map();
let tokenFilterCatalogSignature = "";
const nodeColorFilter = new Set();
let minimumNodeExchangeAmount = 0;
let nodeExchangeAmountTotals = new Map();
const NODE_DEFAULT_COLOR_FILTER = "__default__";
const NODE_CUSTOM_COLOR_STORAGE_KEY = "minagraph-node-custom-colors-v1";
const NODE_CUSTOM_COLORS = Object.freeze([
  { value: "#ff1744", label: "Flash red" },
  { value: "#f50057", label: "Flash raspberry" },
  { value: "#ff4081", label: "Flash pink" },
  { value: "#ff9e80", label: "Flash coral" },
  { value: "#ff3d00", label: "Flash vermilion" },
  { value: "#ff6d00", label: "Flash orange" },
  { value: "#ff9100", label: "Flash amber" },
  { value: "#ffea00", label: "Flash yellow" },
  { value: "#c6ff00", label: "Flash lime" },
  { value: "#76ff03", label: "Flash chartreuse" },
  { value: "#00e676", label: "Flash green" },
  { value: "#00bfa5", label: "Flash deep teal" },
  { value: "#1de9b6", label: "Flash turquoise" },
  { value: "#00e5ff", label: "Flash cyan" },
  { value: "#00b0ff", label: "Flash sky blue" },
  { value: "#2979ff", label: "Flash blue" },
  { value: "#3d5afe", label: "Flash indigo" },
  { value: "#651fff", label: "Flash violet" },
  { value: "#aa00ff", label: "Flash electric purple" },
  { value: "#d500f9", label: "Flash magenta" }
]);

function loadPersistedNodeCustomColors() {
  try {
    const stored = JSON.parse(localStorage.getItem(NODE_CUSTOM_COLOR_STORAGE_KEY) || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch (error) {
    console.warn("Unable to load saved node colors:", error);
    return {};
  }
}

const persistedNodeCustomColors = loadPersistedNodeCustomColors();

function getNodeCustomColorStorageId(node) {
  const id = String(node ?? "");
  return /^0x[0-9a-f]{40}$/i.test(id) ? id.toLowerCase() : id;
}

function savePersistedNodeCustomColors() {
  try {
    localStorage.setItem(NODE_CUSTOM_COLOR_STORAGE_KEY, JSON.stringify(persistedNodeCustomColors));
  } catch (error) {
    console.warn("Unable to save node colors:", error);
  }
}

function setPersistedNodeCustomColor(node, color, { save = true } = {}) {
  if (node === null || node === undefined || !/^#[0-9a-f]{6}$/i.test(String(color || ""))) return;
  persistedNodeCustomColors[getNodeCustomColorStorageId(node)] = String(color).toLowerCase();
  if (save) savePersistedNodeCustomColors();
}

function removePersistedNodeCustomColor(node) {
  if (node === null || node === undefined) return;
  delete persistedNodeCustomColors[getNodeCustomColorStorageId(node)];
  savePersistedNodeCustomColors();
}

function getPersistedNodeCustomColor(node) {
  const color = persistedNodeCustomColors[getNodeCustomColorStorageId(node)] || "";
  return /^#[0-9a-f]{6}$/i.test(color) ? color : null;
}

function applyPersistedNodeCustomColor(node) {
  if (!graph?.hasNode(node)) return null;
  const color = getPersistedNodeCustomColor(node);
  if (!color) return null;
  graph.setNodeAttribute(node, "customColor", color);
  graph.setNodeAttribute(node, "color", color);
  return color;
}

function getFavoriteChainsForNode(node) {
  if (!graph?.hasNode(node)) return [];
  const chains = getNodeChains(node, graph.getNodeAttributes(node));
  const fallbackChain = String(selectedBlockchain || "").trim().toLowerCase();
  return [...new Set((chains.length ? chains : [fallbackChain]).filter(Boolean))];
}

function getNodeFavoriteEntries(node, chains = getFavoriteChainsForNode(node)) {
  const chainSet = new Set(chains.map(chain => String(chain).toLowerCase()));
  return getFavorites().filter(favorite =>
    chainSet.has(String(favorite.chain || "").toLowerCase()) &&
    addressesMatchForTransaction(favorite.address, node)
  );
}

function escapeHtmlText(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function renderNodeFavoriteIdentity(node) {
  const namedFavorites = getNodeFavoriteEntries(node)
    .map(favorite => ({
      label: String(favorite.label || "").trim(),
      chain: String(favorite.chain || "").trim()
    }))
    .filter(favorite => favorite.label);
  if (!namedFavorites.length) return "";

  const labelsByName = new Map();
  namedFavorites.forEach(({ label, chain }) => {
    if (!labelsByName.has(label)) labelsByName.set(label, new Set());
    if (chain) labelsByName.get(label).add(chain);
  });
  const showChains = labelsByName.size > 1;

  return `
    <div class="node-favorite-identity" aria-label="Favorite name">
      <span class="node-favorite-identity-icon" aria-hidden="true">★</span>
      <div class="node-favorite-identity-names">
        ${[...labelsByName.entries()].map(([label, chains]) => `
          <span class="node-favorite-identity-name">
            ${escapeHtmlText(label)}
            ${showChains && chains.size
              ? `<small>${[...chains].map(capitalize).map(escapeHtmlText).join(" · ")}</small>`
              : ""}
          </span>
        `).join("")}
      </div>
    </div>`;
}

function saveNodeAsFavoriteAcrossChains(node, label = "") {
  if (!graph?.hasNode(node)) return [];
  const favoriteLabel = String(label || "").trim();
  const chains = getFavoriteChainsForNode(node);
  const favorites = getFavorites();
  chains.forEach(chain => {
    const index = favorites.findIndex(favorite =>
      String(favorite.chain || "").toLowerCase() === chain &&
      addressesMatchForTransaction(favorite.address, node)
    );
    if (index === -1) favorites.push({ address: node, chain, label: favoriteLabel });
    else favorites[index] = { ...favorites[index], label: favoriteLabel };
  });
  saveFavorites(favorites);
  refreshSearchAfterFavoriteChange();
  return chains;
}

function removeNodeFromFavoritesAcrossChains(node) {
  const chains = getFavoriteChainsForNode(node);
  const chainSet = new Set(chains);
  const favorites = getFavorites().filter(favorite => !(
    chainSet.has(String(favorite.chain || "").toLowerCase()) &&
    addressesMatchForTransaction(favorite.address, node)
  ));
  saveFavorites(favorites);
  refreshSearchAfterFavoriteChange();
  return chains;
}

function getWatchableChainsForNode(node) {
  return getFavoriteChainsForNode(node).filter(supportsAddressWatch);
}

async function getNodeNotificationWatchState(node, chains = getWatchableChainsForNode(node)) {
  if (!chains.length) return { enabled: false, mixed: false, watchedCount: 0, chains };
  const states = await Promise.all(chains.map(chain => isWatched(node, chain)));
  const watchedCount = states.filter(Boolean).length;
  return {
    enabled: watchedCount === chains.length,
    mixed: watchedCount > 0 && watchedCount < chains.length,
    watchedCount,
    chains
  };
}

function renderNodeNotificationToggle(menu, state, node) {
  const button = menu.querySelector("[data-node-notification-toggle]");
  const summary = menu.querySelector("[data-node-notification-summary]");
  if (!button || nodeColorMenuNode !== node) return;
  const supported = state.chains.length > 0;
  button.disabled = !supported;
  button.dataset.busy = "false";
  button.classList.toggle("is-active", state.enabled);
  button.classList.toggle("is-mixed", state.mixed);
  button.setAttribute("aria-checked", state.mixed ? "mixed" : String(state.enabled));
  button.title = !supported
    ? "Notifications are not supported for this node"
    : state.enabled ? "Disable notifications" : "Enable notifications";
  if (summary) {
    summary.textContent = !supported
      ? "Unavailable for this blockchain"
      : state.mixed
        ? `${state.watchedCount}/${state.chains.length} chains enabled`
        : `${state.enabled ? "Enabled" : "Disabled"} · ${state.chains.map(getExplorerChainLabel).join(", ")}`;
  }
}

async function syncNodeNotificationToggle(menu, node) {
  const button = menu.querySelector("[data-node-notification-toggle]");
  const summary = menu.querySelector("[data-node-notification-summary]");
  if (!button) return;
  button.disabled = true;
  button.dataset.busy = "true";
  button.classList.remove("is-active", "is-mixed");
  button.setAttribute("aria-checked", "false");
  if (summary) summary.textContent = "Checking…";
  const state = await getNodeNotificationWatchState(node);
  renderNodeNotificationToggle(menu, state, node);
}

function refreshSearchAfterFavoriteChange() {
  const activeQuery = document.getElementById("search-input")?.value || "";
  if (activeQuery.trim() && renderer) handleSearch(activeQuery);
  else renderer?.refresh?.();
}

function ensureNodeColorMenu() {
  let menu = document.getElementById("node-color-menu");
  if (menu) return menu;
  menu = document.createElement("div");
  menu.id = "node-color-menu";
  menu.className = "node-color-menu";
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Node actions");
  menu.innerHTML = `
    <div class="node-favorite-editor">
      <label for="node-favorite-name">Node name</label>
      <input id="node-favorite-name" type="text" autocomplete="off" placeholder="Optional favorite name">
      <div class="node-favorite-actions">
        <button type="button" data-node-favorite-save>Add favorite</button>
        <button type="button" data-node-favorite-remove hidden>Remove</button>
      </div>
      <small data-node-favorite-chains></small>
    </div>
    <div class="node-notification-editor">
      <span><strong>Notifications</strong><small data-node-notification-summary>Checking…</small></span>
      <button type="button" class="node-notification-toggle" role="switch" aria-checked="false"
        aria-label="Toggle notifications for this node" data-node-notification-toggle>
        <span aria-hidden="true"></span>
      </button>
    </div>
    <div class="node-color-menu-title">Node color</div>
    <div class="node-color-swatches">
      ${NODE_CUSTOM_COLORS.map(color => `<button type="button" role="menuitem" data-node-color="${color.value}"
        aria-label="${color.label}" title="${color.label}" style="--node-swatch:${color.value}"></button>`).join("")}
    </div>
    <button type="button" class="node-color-reset" role="menuitem" data-node-color-reset>Reset color</button>
    <button type="button" class="node-delete-action" role="menuitem" data-node-delete>Delete node</button>`;
  document.body.appendChild(menu);

  menu.addEventListener("click", async event => {
    const favoriteSaveButton = event.target.closest("[data-node-favorite-save]");
    const favoriteRemoveButton = event.target.closest("[data-node-favorite-remove]");
    const colorButton = event.target.closest("[data-node-color]");
    const resetButton = event.target.closest("[data-node-color-reset]");
    const deleteButton = event.target.closest("[data-node-delete]");
    const notificationButton = event.target.closest("[data-node-notification-toggle]");
    if (!nodeColorMenuNode || !graph?.hasNode(nodeColorMenuNode)) return;
    if (favoriteSaveButton) {
      const name = menu.querySelector("#node-favorite-name")?.value || "";
      saveNodeAsFavoriteAcrossChains(nodeColorMenuNode, name);
      hideNodeColorMenu();
      return;
    }
    if (favoriteRemoveButton) {
      removeNodeFromFavoritesAcrossChains(nodeColorMenuNode);
      hideNodeColorMenu();
      return;
    }
    if (deleteButton) {
      const nodeToDelete = nodeColorMenuNode;
      hideNodeColorMenu();
      deleteSelectedNode(nodeToDelete);
      return;
    }
    if (notificationButton) {
      if (notificationButton.dataset.busy === "true") return;
      const node = nodeColorMenuNode;
      const chains = getWatchableChainsForNode(node);
      if (!chains.length) return;
      const shouldWatch = notificationButton.getAttribute("aria-checked") !== "true";
      notificationButton.dataset.busy = "true";
      notificationButton.disabled = true;
      const summary = menu.querySelector("[data-node-notification-summary]");
      if (summary) summary.textContent = shouldWatch ? "Enabling…" : "Disabling…";
      try {
        await Promise.all(chains.map(chain => toggleWatch(shouldWatch, node, chain)));
      } catch (error) {
        console.error("Unable to update node notifications:", error);
        showErrorPopup("Unable to update notifications for every supported blockchain.");
      }
      if (nodeColorMenuNode === node) await syncNodeNotificationToggle(menu, node);
      return;
    }
    if (!colorButton && !resetButton) return;
    if (colorButton) {
      const color = colorButton.dataset.nodeColor;
      graph.setNodeAttribute(nodeColorMenuNode, "customColor", color);
      graph.setNodeAttribute(nodeColorMenuNode, "color", color);
      setPersistedNodeCustomColor(nodeColorMenuNode, color);
    } else {
      const originalColor = graph.getNodeAttribute(nodeColorMenuNode, "originalColor");
      graph.removeNodeAttribute(nodeColorMenuNode, "customColor");
      if (originalColor) graph.setNodeAttribute(nodeColorMenuNode, "color", originalColor);
      removePersistedNodeCustomColor(nodeColorMenuNode);
    }
    hideNodeColorMenu();
    refreshLegendFilteredViews();
  });

  menu.querySelector("#node-favorite-name")?.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    menu.querySelector("[data-node-favorite-save]")?.click();
  });

  document.addEventListener("pointerdown", event => {
    if (!menu.hidden && !menu.contains(event.target)) hideNodeColorMenu();
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !menu.hidden) hideNodeColorMenu();
  });
  return menu;
}

function syncNodeColorFilterControls() {
  document.querySelectorAll("[data-node-color-filter]").forEach(button => {
    const active = nodeColorFilter.has(button.dataset.nodeColorFilter);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function initializeLegendDisclosures() {
  // A PWA can briefly combine cached HTML with a newer script/stylesheet.
  // Upgrade old div-based sections before styling or binding their controls.
  document.querySelectorAll("#legend .legend-section").forEach(section => {
    const header = section.querySelector(".legend-toggle");
    if (!header) return;
    let disclosure = section;
    let summary = header;
    if (section.tagName !== "DETAILS" || header.tagName !== "SUMMARY") {
      disclosure = document.createElement("details");
      disclosure.className = section.className;
      summary = document.createElement("summary");
      summary.className = "legend-toggle";
      summary.dataset.target = header.dataset.target || "";
      summary.textContent = header.textContent.replace(/^[▶▼]\s*/, "").trim();
      disclosure.open = header.textContent.trim().startsWith("▼");
      disclosure.append(summary);
      [...section.childNodes].forEach(child => {
        if (child !== header) disclosure.append(child);
      });
      section.replaceWith(disclosure);
    }
    const content = summary.dataset.target ? disclosure.querySelector(summary.dataset.target) : null;
    content?.style.removeProperty("display");
  });
}

function initializeNodeColorFilters() {
  let container = document.getElementById("node-color-filter-swatches");
  if (!container) {
    const directionSection = document.querySelector('[data-target="#node-direction-types"]')?.closest(".legend-section");
    if (!directionSection) return;
    const section = document.createElement("details");
    section.className = "legend-section";
    section.innerHTML = `<summary class="legend-toggle" data-target="#node-color-filter">Node Colors</summary>
      <div id="node-color-filter">
        <p class="node-color-filter-hint">Select one or more node colors.</p>
        <div id="node-color-filter-swatches" class="node-color-filter-swatches" role="group" aria-label="Filter nodes by custom color"></div>
      </div>`;
    directionSection.before(section, document.createElement("hr"));
    container = section.querySelector("#node-color-filter-swatches");
  }
  if (!container || container.dataset.initialized === "true") return;
  container.dataset.initialized = "true";
  container.innerHTML = `<button type="button" class="node-color-filter-default"
    data-node-color-filter="${NODE_DEFAULT_COLOR_FILTER}" aria-label="Filter nodes without a custom color"
    title="Nodes without a custom color" aria-pressed="false">Default color</button>` +
    NODE_CUSTOM_COLORS.map(color => `<button type="button" data-node-color-filter="${color.value}"
    aria-label="Filter ${color.label}" title="${color.label}" aria-pressed="false"
    style="--node-swatch:${color.value}"></button>`).join("");
  container.addEventListener("click", event => {
    const button = event.target.closest("[data-node-color-filter]");
    if (!button) return;
    const color = button.dataset.nodeColorFilter;
    if (nodeColorFilter.has(color)) nodeColorFilter.delete(color);
    else nodeColorFilter.add(color);
    syncNodeColorFilterControls();
    refreshLegendFilteredViews();
  });
  syncNodeColorFilterControls();
}

function initializeLegendPillColors() {
  document.querySelectorAll(".legend-pill-list > .legend-item, .legend-pill-list > .legend-chain").forEach(item => {
    const color = item.style.color;
    if (!color) return;
    item.style.setProperty("--legend-pill-color", color);
  });
}

function showNodeColorMenu(node, clientX, clientY) {
  if (!graph?.hasNode(node)) return;
  const menu = ensureNodeColorMenu();
  nodeColorMenuNode = node;
  const chains = getFavoriteChainsForNode(node);
  const favoriteEntries = getNodeFavoriteEntries(node, chains);
  const nameInput = menu.querySelector("#node-favorite-name");
  if (nameInput) nameInput.value = favoriteEntries[0]?.label || "";
  const saveButton = menu.querySelector("[data-node-favorite-save]");
  if (saveButton) saveButton.textContent = favoriteEntries.length ? "Save name" : "Add favorite";
  const removeButton = menu.querySelector("[data-node-favorite-remove]");
  if (removeButton) removeButton.hidden = favoriteEntries.length === 0;
  const chainSummary = menu.querySelector("[data-node-favorite-chains]");
  if (chainSummary) chainSummary.textContent = chains.length
    ? `${favoriteEntries.length ? "Favorite" : "Add"} on: ${chains.map(getExplorerChainLabel).join(", ")}`
    : "Favorite on the current blockchain";
  syncNodeNotificationToggle(menu, node).catch(error => {
    console.error("Unable to read node notification status:", error);
    if (nodeColorMenuNode !== node) return;
    const button = menu.querySelector("[data-node-notification-toggle]");
    if (button) {
      button.disabled = true;
      button.dataset.busy = "false";
    }
    const summary = menu.querySelector("[data-node-notification-summary]");
    if (summary) summary.textContent = "Status unavailable";
  });
  menu.hidden = false;
  menu.style.left = "0px";
  menu.style.top = "0px";
  const rect = menu.getBoundingClientRect();
  const margin = 8;
  menu.style.left = `${Math.max(margin, Math.min(clientX, window.innerWidth - rect.width - margin))}px`;
  menu.style.top = `${Math.max(margin, Math.min(clientY, window.innerHeight - rect.height - margin))}px`;
}

function hideNodeColorMenu() {
  const menu = document.getElementById("node-color-menu");
  if (menu) menu.hidden = true;
  nodeColorMenuNode = null;
}

function getFetchProfileSignature(chain, rootKey, depth) {
  return JSON.stringify({
    chain,
    rootKey: normalizeAddressForChain(rootKey, chain),
    firstIterationLimit: Math.max(1, Math.floor(Number(FIRST_ITERATION_LIMIT) || 1)),
    iterationLimit: Math.max(0, Math.floor(Number(LIMIT) || 0)),
    depth: Math.max(0, Math.floor(Number(depth) || 0)),
    startTimestamp: FETCH_START_TIMESTAMP,
    endTimestamp: FETCH_END_TIMESTAMP
  });
}

function getFetchProfilesForChain(chain) {
  if (!fetchProfilesByChain.has(chain)) fetchProfilesByChain.set(chain, new Map());
  return fetchProfilesByChain.get(chain);
}

function hasFetchProfile(chain, normalizedKey, signature) {
  return getFetchProfilesForChain(chain).get(normalizedKey)?.has(signature) === true;
}

function addFetchProfile(chain, normalizedKey, signature) {
  const profiles = getFetchProfilesForChain(chain);
  if (!profiles.has(normalizedKey)) profiles.set(normalizedKey, new Set());
  profiles.get(normalizedKey).add(signature);
}

function removeFetchProfile(chain, normalizedKey, signature) {
  const profiles = getFetchProfilesForChain(chain);
  const signatures = profiles.get(normalizedKey);
  if (!signatures) return;
  signatures.delete(signature);
  if (signatures.size === 0) profiles.delete(normalizedKey);
}

function getNodeFetchCoverageSignature(chain, limit) {
  return JSON.stringify({
    chain,
    limit: Math.max(1, Math.floor(Number(limit) || 1)),
    startTimestamp: FETCH_START_TIMESTAMP,
    endTimestamp: FETCH_END_TIMESTAMP
  });
}

function getNodeFetchCoverageForChain(chain) {
  if (!nodeFetchCoverageByChain.has(chain)) nodeFetchCoverageByChain.set(chain, new Map());
  return nodeFetchCoverageByChain.get(chain);
}

function hasNodeFetchCoverage(chain, normalizedKey, signature) {
  return getNodeFetchCoverageForChain(chain).get(normalizedKey)?.has(signature) === true;
}

function addNodeFetchCoverage(chain, normalizedKey, signature) {
  const coverage = getNodeFetchCoverageForChain(chain);
  if (!coverage.has(normalizedKey)) coverage.set(normalizedKey, new Set());
  coverage.get(normalizedKey).add(signature);
}

function getRequestedNodeFetchLimit() {
  const inputValue = document.getElementById("param-first-iteration")?.value;
  return Math.max(1, Math.floor(Number(inputValue ?? FIRST_ITERATION_LIMIT) || 1));
}

let showAllLabels = true;
let showEdgeDirections = true;
let selectedBlockchain = "mina"; // 👈 default value

// Shared metadata for every EVM-compatible network. Keeping these values in
// one place prevents a newly supported chain from being fetchable while being
// absent from balances, colors, explorers or cross-chain expansion.
const EVM_CHAIN_CONFIG = Object.freeze({
  ethereum: { label: "Ethereum", endpoint: "https://eth-mainnet.g.alchemy.com/v2/", nativeSymbol: "ETH", priceId: "ethereum", explorer: "https://etherscan.io", color: [230, 70, 60], categories: ["external", "internal", "erc20", "erc721", "erc1155"] },
  polygon: { label: "Polygon", endpoint: "https://polygon-mainnet.g.alchemy.com/v2/", nativeSymbol: "POL", priceId: "polygon-ecosystem-token", explorer: "https://polygonscan.com", color: [270, 60, 60], categories: ["external", "internal", "erc20", "erc721", "erc1155"] },
  bsc: { label: "BNB Smart Chain", endpoint: "https://bnb-mainnet.g.alchemy.com/v2/", nativeSymbol: "BNB", priceId: "binancecoin", explorer: "https://bscscan.com", color: [45, 100, 50], categories: ["external", "erc20", "erc721", "erc1155"] },
  zksync: { label: "zkSync Era", endpoint: "https://zksync-mainnet.g.alchemy.com/v2/", nativeSymbol: "ETH", priceId: "ethereum", explorer: "https://explorer.zksync.io", color: [330, 100, 70], categories: ["external", "erc20", "erc721", "erc1155"] },
  optimism: { label: "Optimism", endpoint: "https://opt-mainnet.g.alchemy.com/v2/", nativeSymbol: "ETH", priceId: "ethereum", explorer: "https://optimistic.etherscan.io", color: [20, 100, 60], categories: ["external", "erc20", "erc721", "erc1155"] },
  arbitrum: { label: "Arbitrum", endpoint: "https://arb-mainnet.g.alchemy.com/v2/", nativeSymbol: "ETH", priceId: "ethereum", explorer: "https://arbiscan.io", color: [190, 70, 60], categories: ["external", "erc20", "erc721", "erc1155"] },
  base: { label: "Base", endpoint: "https://base-mainnet.g.alchemy.com/v2/", nativeSymbol: "ETH", priceId: "ethereum", explorer: "https://basescan.org", color: [200, 100, 60], categories: ["external", "erc20", "erc721", "erc1155"] },
  avalanche: { label: "Avalanche C-Chain", endpoint: "https://avax-mainnet.g.alchemy.com/v2/", nativeSymbol: "AVAX", priceId: "avalanche-2", explorer: "https://snowtrace.io", color: [354, 83, 57], categories: ["external", "erc20", "erc721", "erc1155"], watchSupported: false },
  linea: { label: "Linea", endpoint: "https://linea-mainnet.g.alchemy.com/v2/", nativeSymbol: "ETH", priceId: "ethereum", explorer: "https://lineascan.build", color: [190, 68, 54], categories: ["external", "erc20", "erc721", "erc1155"], watchSupported: false },
  scroll: { label: "Scroll", endpoint: "https://scroll-mainnet.g.alchemy.com/v2/", nativeSymbol: "ETH", priceId: "ethereum", explorer: "https://scrollscan.com", color: [30, 76, 70], categories: ["external", "erc20", "erc721", "erc1155"], watchSupported: false },
  cronos: { label: "Cronos", endpoint: null, nativeSymbol: "CRO", priceId: "crypto-com-chain", explorer: "https://cronoscan.com", color: [0, 85, 50], categories: ["external", "erc20", "erc721", "erc1155"] }
});
const EVM_CHAINS = Object.freeze(Object.keys(EVM_CHAIN_CONFIG));
const ALCHEMY_EVM_CHAINS = Object.freeze(EVM_CHAINS.filter(chain => EVM_CHAIN_CONFIG[chain].endpoint));

function isEvmChain(chain) {
  return Object.hasOwn(EVM_CHAIN_CONFIG, chain);
}

function isAlchemyEvmChain(chain) {
  return ALCHEMY_EVM_CHAINS.includes(chain);
}

function normalizeAddressForChain(address, chain) {
  return isEvmChain(chain) ? String(address).toLowerCase() : address;
}

const delayByBlockchain = {
  mina: 0,
  "mina-devnet": 0,
  ethereum: 300,
  zksync: 300,
  optimism: 300,
  arbitrum: 300,
  polygon: 300,
  bsc: 300,
  solana: 300,
  cronos: 500,
  tezos: 300,
  base: 300,
  bitcoin: 200,
  avalanche: 300,
  linea: 300,
  scroll: 300,
};

let cancelRequested = false;
let isLayoutRunning = false;
let layoutWorker;
let currentLayout = null;  // the one currently running
let previousLayout = null;
const LAYOUT_STORAGE_KEY = "layoutSettings";
const FILTER_PANEL_VISIBILITY_KEY = "minagraphFilterPanelVisible";
const EDGE_THICKNESS_STORAGE_KEY = "minagraphEdgeThicknessMode";
const EDGE_THICKNESS_MODES = new Set(["uniform", "transactions", "amount"]);
const DEFAULT_EDGE_SIZE = 0.8;
const MIN_WEIGHTED_EDGE_SIZE = 0.8;
const MAX_WEIGHTED_EDGE_SIZE = 4;
let isFilterPanelVisible = true;
let edgeThicknessMode = "uniform";
let edgeVisualSizes = new Map();
let nodeVisualSizes = new Map();

const LAYOUT_PARAMETER_HELP = Object.freeze({
  "layout-algorithm": "Selects the spatialization model. Fruchterman-Reingold produces balanced force-directed layouts; ForceAtlas2 emphasizes hubs and communities; Spacious adds a dedicated expansion and anti-overlap pass without changing the other layouts; OpenOrd-inspired favors large-scale separation and is experimental.",
  "layout-scope": "Chooses whether the layout moves every loaded node or only nodes connected by transactions visible when the layout starts. Hidden nodes keep their current positions.",
  "layout-linlog": "ForceAtlas2 only. Replaces linear attraction with logarithmic attraction, weakening long-distance links so communities separate more clearly.",
  "layout-outbound": "ForceAtlas2 only. Distributes each sender's attraction across its outgoing connections using a moderated mass compensation. Highly connected senders pull each recipient less strongly, so transaction direction remains visible without the extreme branches of full linear distribution.",
  "layout-strong-gravity": "ForceAtlas2 only. Applies gravity proportionally to distance from the layout center. It pulls remote nodes back much more strongly and creates a more compact graph.",
  "layout-prevent-overlap": "ForceAtlas2 only. Enforces a minimum separation during force calculations. It reduces exact overlaps but does not guarantee that every rendered node disc or label stays separate.",
  "layout-ewi": "OpenOrd-inspired only. Raises edge weights to this exponent before attraction is calculated. 0 ignores weights; larger values favor heavy links. Minagraph edges currently default to weight 1, so this usually has no visible effect.",
  "layout-cooling": "OpenOrd-inspired only. Shapes the progressive temperature schedule across all requested iterations. Values closer to 1 preserve more movement during later phases; lower values stabilize the graph sooner.",
  "layout-attraction": "OpenOrd-inspired only. Multiplies the force pulling connected nodes together. Higher values shorten links and tighten connected groups.",
  "layout-repulsion": "OpenOrd-inspired only. Multiplies the force pushing every pair of nodes apart. Higher values spread the graph and increase spacing.",
  "layout-iterations": "Maximum number of spatialization steps. More iterations can improve convergence but take longer. They do not add graph data or change the rendering quality directly.",
  "layout-width": "Width of the algorithm's coordinate space and gravity center, not the screen or canvas width. Larger values give every layout, including OpenOrd-inspired, more horizontal room.",
  "layout-height": "Height of the algorithm's coordinate space and gravity center, not the screen or canvas height. Larger values give every layout, including OpenOrd-inspired, more vertical room.",
  "layout-gravity": "Pulls nodes toward the center in every layout. Higher values reduce remote branches and produce a more compact graph.",
  "layout-scale": "Controls repulsion in every layout. Higher values generally spread nodes farther apart; lower values produce a tighter graph.",
  "toggle-labels": "Shows or hides node labels. This is a rendering option only and never changes node positions or spatialization.",
  "toggle-edge-directions": "Shows or hides arrowheads indicating transaction direction from sender to receiver. This changes rendering only and never changes graph data or spatialization.",
  "edge-thickness-mode": "Changes link thickness using a uniform size, transaction count, or transferred amount. This is visual only: link thickness never influences spatialization or edge weight."
});
let activeLayoutHelpAnchor = null;
let layoutHelpPinned = false;
let suppressLayoutHelpDismissalClick = false;

// Opt-in bridge for browser automation. Sigma renders nodes on canvases, so
// Playwright cannot locate them through the DOM. Getters are used because both
// objects can be replaced when the graph is reloaded.
if (new URLSearchParams(window.location.search).get("e2e") === "1") {
  Object.defineProperty(window, "__MINAGRAPH_TEST__", {
    configurable: true,
    value: Object.freeze({
      get graph() {
        return graph;
      },
      get renderer() {
        return renderer;
      },
    }),
  });
}

const commandTypeAliases = {
  payment: ["payment", "transfer"],
  zkapp: ["zkapp", "contract_call","contract_creation"],
  delegation: ["delegation","stake","delegate"],
  token_transfer: ["token_transfer", "nft_transfer", "token_mint", "token_burn"],
};  
const TOKEN_MOVEMENT_TYPES = Object.freeze(commandTypeAliases.token_transfer);
const isTokenMovement = command => TOKEN_MOVEMENT_TYPES.includes(command);
// Reverse map: actual command types → legend alias(es)
const expandedCommandTypeFilter = () => {
  const expanded = new Set();
  commandTypeFilter.forEach(alias => {
    const realTypes = commandTypeAliases[alias] || [alias];
    realTypes.forEach(t => expanded.add(t));
  });
  return expanded;
};

function getTransactionTokenKey(transaction) {
  const chain = transaction?.blockchain || "unknown";
  if (!isTokenMovement(transaction?.command_type || transaction?.label)) {
    return JSON.stringify([chain, "native"]);
  }
  const rawContract = String(transaction.token_contract || "");
  const contract = EVM_CHAIN_CONFIG[chain] ? rawContract.toLowerCase() : rawContract;
  return JSON.stringify([chain, "token", contract, String(transaction.token_id ?? ""),
    contract || transaction.token_id != null ? "" : String(transaction.token_name || transaction.token_symbol || "unknown")]);
}

function transactionMatchesTokenFilter(transaction) {
  return tokenFilter.size === 0 || tokenFilter.has(getTransactionTokenKey(transaction));
}

function getTransactionTokenDescription(transaction) {
  const chain = transaction.blockchain || "unknown";
  const nativeSymbols = { mina: "MINA", "mina-devnet": "MINA", solana: "SOL", tezos: "XTZ", bitcoin: "BTC" };
  const chainLabel = EVM_CHAIN_CONFIG[chain]?.label || (chain === "mina-devnet" ? "Mina Devnet" : chain);
  const isToken = isTokenMovement(transaction.command_type || transaction.label);
  const contract = isToken ? String(transaction.token_contract || "") : "";
  const tokenId = isToken ? String(transaction.token_id ?? "") : "";
  const known = isToken ? getKnownTokenInfo(contract) : null;
  const symbol = isToken
    ? (transaction.token_symbol || known?.symbol || transaction.token_name || "Unknown token")
    : (EVM_CHAIN_CONFIG[chain]?.nativeSymbol || nativeSymbols[chain] || chain.toUpperCase());
  const identity = contract ? `${contract.slice(0, 6)}…${contract.slice(-6)}` : (tokenId ? `${tokenId.slice(0, 8)}…${tokenId.slice(-6)}` : "");
  const idSuffix = contract && tokenId !== "" ? ` #${tokenId}` : "";
  return {
    key: getTransactionTokenKey(transaction),
    label: `${symbol} · ${chainLabel}${identity ? ` · ${identity}${idSuffix}` : (isToken ? " · Unknown contract" : " · Native")}`,
    search: [symbol, transaction.token_name, known?.name, contract, tokenId, chain, chainLabel].filter(Boolean).join(" ").toLowerCase(),
    title: [symbol, chainLabel, contract, tokenId !== "" ? `Token ID: ${tokenId}` : ""].filter(Boolean).join(" · ")
  };
}

function syncTokenFilterCatalog() {
  if (!document.getElementById("token-filter-results")) return;
  const catalog = new Map();
  graph?.forEachEdge((edge, transaction) => {
    const token = getTransactionTokenDescription(transaction);
    const existing = catalog.get(token.key);
    if (existing) {
      existing.count++;
      existing.aliases.add(token.search);
    } else {
      catalog.set(token.key, { ...token, count: 1, aliases: new Set([token.search]) });
    }
  });
  catalog.forEach(token => { token.search = [...token.aliases].join(" "); });
  const signature = JSON.stringify([...catalog.values()].map(({ key, label, search, count }) => [key, label, search, count]));
  tokenFilterCatalog = catalog;
  if (signature === tokenFilterCatalogSignature) return;
  tokenFilterCatalogSignature = signature;
  renderTokenFilterControls();
}

function renderTokenFilterControls() {
  const results = document.getElementById("token-filter-results");
  const selected = document.getElementById("token-filter-selected");
  if (!results || !selected) return;
  results.replaceChildren();
  selected.replaceChildren();
  const createButton = (token, remove = false) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = remove ? "token-filter-chip" : "token-filter-option";
    button.textContent = `${token.label}${remove ? " ×" : ` (${token.count})`}`;
    button.title = token.title || token.label;
    button.setAttribute("aria-label", `${remove ? "Remove" : "Filter by"} ${token.label}`);
    if (!remove) button.setAttribute("aria-pressed", String(tokenFilter.has(token.key)));
    button.addEventListener("click", () => {
      if (tokenFilter.has(token.key)) tokenFilter.delete(token.key);
      else tokenFilter.add(token.key);
      renderTokenFilterControls();
      refreshLegendFilteredViews();
    });
    return button;
  };
  tokenFilter.forEach(key => selected.append(createButton(tokenFilterCatalog.get(key) || { key, label: "Unavailable asset", title: key }, true)));
  const query = (document.getElementById("token-filter-search")?.value || "").trim().toLowerCase();
  const matches = [...tokenFilterCatalog.values()].filter(token => token.search.includes(query))
    .sort((left, right) => left.label.localeCompare(right.label));
  matches.slice(0, 40).forEach(token => results.append(createButton(token)));
  const status = document.getElementById("token-filter-status");
  if (status) status.textContent = !tokenFilterCatalog.size ? "Load a graph to see its assets."
    : !matches.length ? "No matching assets in the loaded graph."
      : `${matches.length} matching assets${matches.length > 40 ? " · Showing the first 40; refine your search." : ""}`;
  const clear = document.getElementById("token-filter-clear");
  if (clear) clear.disabled = tokenFilter.size === 0 && !query;
}

function initializeTokenFilter() {
  document.getElementById("token-filter-search")?.addEventListener("input", renderTokenFilterControls);
  document.getElementById("token-filter-clear")?.addEventListener("click", () => {
    tokenFilter.clear();
    document.getElementById("token-filter-search").value = "";
    renderTokenFilterControls();
    refreshLegendFilteredViews();
  });
  syncTokenFilterCatalog();
}

function transactionMatchesActiveLegendFilters(transaction) {
  const visibleTypes = expandedCommandTypeFilter();
  const command = transaction?.command_type || transaction?.label;
  const typeMatch = visibleTypes.size === 0 || visibleTypes.has(command);
  const chainMatch = chainFilter.size === 0 || chainFilter.has(transaction?.blockchain);
  return typeMatch && chainMatch && transactionMatchesTokenFilter(transaction);
}

// Date filtering is materialized on each edge by applyDateFilter. Consumers
// such as the renderer and the details panel must read that shared state rather
// than independently reinterpreting the slider bounds, otherwise an edge can
// remain visible on the graph while disappearing from the node details.
function edgeMatchesSelectedNodeDirection(source, target, referenceNode = selectedNode) {
  if (!referenceNode || selectedNodeDirectionFilter === "all") return true;
  if (selectedNodeDirectionFilter === "incoming") return target === referenceNode;
  if (selectedNodeDirectionFilter === "outgoing") return source === referenceNode;
  return true;
}

function nodeMatchesActiveColorFilter(node) {
  if (nodeColorFilter.size === 0) return true;
  if (!graph?.hasNode(node)) return false;
  const color = String(graph.getNodeAttribute(node, "customColor") || "").toLowerCase();
  return color
    ? nodeColorFilter.has(color)
    : nodeColorFilter.has(NODE_DEFAULT_COLOR_FILTER);
}

function edgeMatchesActiveColorFilter(source, target) {
  return nodeMatchesActiveColorFilter(source) && nodeMatchesActiveColorFilter(target);
}

function getMultiSelectedNodes() {
  const selected = new Set();
  for (const node of manuallyMultiSelectedNodes) if (graph?.hasNode(node)) selected.add(node);
  for (const node of timelineMultiSelectedNodes) if (graph?.hasNode(node)) selected.add(node);
  return selected;
}

function edgeMatchesMultiSelection(source, target) {
  if (!multiSelectionEnabled) return true;
  const selected = getMultiSelectedNodes();
  if (selected.size === 0) return true;
  if (multiSelectionFocused) return selected.has(source) && selected.has(target);
  if (multiSelectionFollowLinks) return selected.has(source) || selected.has(target);
  return true;
}

function nodeMatchesMultiSelection(node) {
  if (!multiSelectionEnabled || !graph?.hasNode(node)) return true;
  const selected = getMultiSelectedNodes();
  if (selected.size === 0 || selected.has(node)) return true;
  if (multiSelectionFocused) return false;
  if (!multiSelectionFollowLinks) return true;
  return graph.edges(node).some(edge => {
    if (!graph.hasEdge(edge)) return false;
    const source = graph.source(edge);
    const target = graph.target(edge);
    const otherNode = source === node ? target : source;
    return selected.has(otherNode) && edgeMatchesActiveViewWithoutMultiSelection(
      graph.getEdgeAttributes(edge),
      source,
      target
    );
  });
}

function edgeMatchesActiveViewWithoutMultiSelection(attributes, source, target, referenceNode = selectedNode) {
  return attributes?.hidden !== true &&
    attributes?.searchHidden !== true &&
    transactionMatchesActiveLegendFilters(attributes) &&
    edgeMatchesSelectedNodeDirection(source, target, referenceNode) &&
    edgeMatchesActiveColorFilter(source, target);
}

function edgeMatchesActiveView(attributes, source, target, referenceNode = selectedNode) {
  return edgeMatchesActiveViewWithoutMultiSelection(attributes, source, target, referenceNode) &&
    edgeMatchesMultiSelection(source, target);
}

function nodeMatchesMinimumExchangeAmount(node) {
  return minimumNodeExchangeAmount <= 0 ||
    (nodeExchangeAmountTotals.get(node) || 0) > minimumNodeExchangeAmount;
}

function edgeMatchesMinimumExchangeAmount(source, target) {
  return nodeMatchesMinimumExchangeAmount(source) && nodeMatchesMinimumExchangeAmount(target);
}

function rebuildNodeExchangeAmountTotals(referenceNode = selectedNode) {
  nodeExchangeAmountTotals = new Map();
  if (!graph || minimumNodeExchangeAmount <= 0) return;
  // Highlighting an Activity entry must not change the population used by
  // the amount filter. getDatePlaybackFocus itself reads these totals, so
  // consulting it here creates a circular filter while the map is empty.
  graph.forEachEdge((edge, attributes, source, target) => {
    if (!edgeMatchesActiveView(attributes, source, target, referenceNode)) return;
    const amount = Math.abs(getEdgeTransferredAmount(attributes));
    if (!Number.isFinite(amount) || amount <= 0) return;
    nodeExchangeAmountTotals.set(source, (nodeExchangeAmountTotals.get(source) || 0) + amount);
    if (target !== source) {
      nodeExchangeAmountTotals.set(target, (nodeExchangeAmountTotals.get(target) || 0) + amount);
    }
  });
}

function graphEdgeMatchesActiveView(edge, referenceNode = selectedNode) {
  if (!graph?.hasEdge(edge)) return false;
  const source = graph.source(edge);
  const target = graph.target(edge);
  return edgeMatchesActiveView(graph.getEdgeAttributes(edge), source, target, referenceNode) &&
    edgeMatchesMinimumExchangeAmount(source, target);
}

function edgeMatchesFocusedGraphSubset(source, target, focusNode) {
  return !focusNode || source === focusNode || target === focusNode;
}

function getActiveGraphSubset() {
  if (!graph) return { nodes: [], edges: [] };
  const playbackFocus = getDatePlaybackFocus();
  const focusNode = strictTouchFocusedNode || selectedNode;
  const edges = [];
  const edgeNodes = new Set();
  graph.forEachEdge((edge, attributes, source, target) => {
    if (attributes.hidden === true || attributes.searchHidden === true || !transactionMatchesActiveLegendFilters(attributes)) return;
    if (!edgeMatchesActiveColorFilter(source, target)) return;
    if (!edgeMatchesMultiSelection(source, target)) return;
    if (!edgeMatchesMinimumExchangeAmount(source, target)) return;
    if (playbackFocus && !playbackFocus.edges.has(edge)) return;
    if (!edgeMatchesFocusedGraphSubset(source, target, focusNode)) return;
    if (!playbackFocus && !edgeMatchesSelectedNodeDirection(source, target)) return;
    if (strictTouchFocusedNode && !edgeMatchesStrictTouchFocus(edge)) return;
    edges.push(edge);
    edgeNodes.add(source);
    edgeNodes.add(target);
  });

  const relationshipFilterActive = Boolean(
    playbackFocus ||
    focusNode ||
    commandTypeFilter.size > 0 ||
    chainFilter.size > 0 ||
    tokenFilter.size > 0 ||
    minimumNodeExchangeAmount > 0 ||
    (multiSelectionEnabled && (multiSelectionFocused || multiSelectionFollowLinks) && getMultiSelectedNodes().size > 0)
  );
  const nodes = new Set(edgeNodes);
  if (!relationshipFilterActive) {
    graph.forEachNode((node, attributes) => {
      if (attributes.hidden !== true && attributes.searchHidden !== true && nodeMatchesActiveColorFilter(node) &&
          nodeMatchesMultiSelection(node) && nodeMatchesMinimumExchangeAmount(node)) nodes.add(node);
    });
  } else {
    if (focusNode && graph.hasNode(focusNode) && graph.getNodeAttribute(focusNode, "hidden") !== true &&
        graph.getNodeAttribute(focusNode, "searchHidden") !== true &&
        nodeMatchesActiveColorFilter(focusNode) && nodeMatchesMinimumExchangeAmount(focusNode)) nodes.add(focusNode);
  }
  return { nodes: [...nodes], edges };
}

function getVisibleGraphNodeIds() {
  return getActiveGraphSubset().nodes;
}

function getAdaptiveViewportNodeIds() {
  const scope = document.getElementById("layout-scope")?.value || "all";
  return scope === "visible" ? getVisibleGraphNodeIds() : (graph?.nodes() || []);
}

function getGraphViewportElements() {
  return [
    document.getElementById("left-sidebar"),
    document.getElementById("side-panel"),
    document.getElementById("date-slicer-container"),
    document.getElementById("date-playback-feed"),
  ].filter(Boolean);
}

function getGraphViewportInsets() {
  const container = renderer?.getContainer?.();
  const dimensions = renderer?.getDimensions?.();
  if (!container || !(dimensions?.width > 0 && dimensions?.height > 0)) {
    return { left: 0, right: 0, top: 0, bottom: 0 };
  }
  const containerRect = container.getBoundingClientRect();
  const insets = { left: 0, right: 0, top: 0, bottom: 0 };
  const addPanelInset = (panel, side) => {
    if (!panel?.classList.contains("open")) return;
    const style = getComputedStyle(panel);
    if (style.visibility === "hidden" || style.display === "none") return;
    const rect = panel.getBoundingClientRect();
    const verticalOverlap = Math.max(0, Math.min(rect.bottom, containerRect.bottom) - Math.max(rect.top, containerRect.top));
    if (verticalOverlap < containerRect.height * 0.5) return;
    const horizontalOverlap = Math.max(0, Math.min(rect.right, containerRect.right) - Math.max(rect.left, containerRect.left));
    // Full-screen mobile drawers temporarily replace the graph rather than
    // defining a meaningful sliver in which it should be fitted.
    if (horizontalOverlap <= 0 || horizontalOverlap >= containerRect.width * 0.8) return;
    if (side === "left" && rect.left <= containerRect.left + 1) insets.left = Math.max(insets.left, horizontalOverlap);
    if (side === "right" && rect.right >= containerRect.right - 1) insets.right = Math.max(insets.right, horizontalOverlap);
  };
  addPanelInset(document.getElementById("left-sidebar"), "left");
  addPanelInset(document.getElementById("side-panel"), "right");

  // Floating timeline panels only reduce the graph's horizontal workspace on
  // desktop. Mobile deliberately keeps the full-width centering behaviour.
  const desktopViewport = window.matchMedia("(min-width: 769px)").matches &&
    !document.body.classList.contains("mobile-mode");
  const addFloatingPanelInset = (panel, side, active) => {
    if (!desktopViewport || !active || !panel) return;
    const style = getComputedStyle(panel);
    if (style.visibility === "hidden" || style.display === "none") return;
    const rect = panel.getBoundingClientRect();
    const verticalOverlap = Math.max(0, Math.min(rect.bottom, containerRect.bottom) - Math.max(rect.top, containerRect.top));
    const horizontalOverlap = Math.max(0, Math.min(rect.right, containerRect.right) - Math.max(rect.left, containerRect.left));
    if (verticalOverlap <= 0 || horizontalOverlap <= 0 || horizontalOverlap >= containerRect.width * 0.8) return;
    if (side === "left") insets.left = Math.max(insets.left, Math.max(0, rect.right - containerRect.left));
    if (side === "right") insets.right = Math.max(insets.right, Math.max(0, containerRect.right - rect.left));
  };

  const datePanel = document.getElementById("date-filter-panel");
  const datePanelMode = datePanel?.dataset.displayMode ||
    (datePanel?.classList.contains("is-compact") ? "compact" : datePanel?.classList.contains("is-minimal") ? "minimal" : "full");
  addFloatingPanelInset(
    document.getElementById("date-slicer-container"),
    "right",
    datePanelMode === "full"
  );
  const timelineFeed = document.getElementById("date-playback-feed");
  addFloatingPanelInset(timelineFeed, "right", timelineFeed?.hidden === false);
  return insets;
}

function syncAdaptiveViewportContext() {
  if (!window.AdaptiveViewportManager) return;
  if (!adaptiveViewportManager) {
    adaptiveViewportManager = new window.AdaptiveViewportManager({
      getVisibleNodeIds: getAdaptiveViewportNodeIds,
      getViewportInsets: getGraphViewportInsets,
      getViewportElements: getGraphViewportElements,
      isBusy: () => isLayoutRunning,
      isNodeFixed: (_node, attributes) => Boolean(attributes?.fixed || attributes?.pinned || attributes?.manuallyPositioned),
      onViewportFit: nodeIds => centerGraphInViewport({ trackLayout: false, nodeIds }),
      onFinalViewportFit: nodeIds => fitGraphNodesInViewport(
        Array.isArray(nodeIds) && nodeIds.length > 0 ? nodeIds : getAdaptiveViewportNodeIds()
      ),
    });
  }
  adaptiveViewportManager.setContext({ graph, renderer });
}

function initializeAdaptiveViewportControl() {
  const checkbox = document.getElementById("adaptive-viewport-enabled");
  if (!checkbox) return;
  const settingsPanel = document.getElementById("adaptive-viewport-settings");
  const inputs = {
    minDistancePx: document.getElementById("adaptive-viewport-spacing"),
    viewportMarginPercent: document.getElementById("adaptive-viewport-margin"),
    positionStability: document.getElementById("adaptive-viewport-stability"),
    maxDisplacementPx: document.getElementById("adaptive-viewport-displacement"),
    aspectAdaptation: document.getElementById("adaptive-viewport-aspect"),
  };
  let enabled = false;
  let savedSettings = { ...ADAPTIVE_VIEWPORT_DEFAULTS };
  try {
    enabled = localStorage.getItem(ADAPTIVE_VIEWPORT_STORAGE_KEY) === "true";
    const stored = JSON.parse(localStorage.getItem(ADAPTIVE_VIEWPORT_SETTINGS_STORAGE_KEY) || "null");
    if (stored && typeof stored === "object") savedSettings = { ...savedSettings, ...stored };
  } catch (error) {
    console.warn("Could not load Adaptive Viewport preference:", error);
  }
  inputs.minDistancePx.value = savedSettings.minDistancePx;
  inputs.viewportMarginPercent.value = Math.round(savedSettings.viewportMarginPercent * 100);
  inputs.positionStability.value = Math.round(savedSettings.positionStability * 100);
  inputs.maxDisplacementPx.value = savedSettings.maxDisplacementPx;
  inputs.aspectAdaptation.value = Math.round(savedSettings.aspectAdaptation * 100);

  const readInput = (input, fallback) => {
    const min = Number(input.dataset.min);
    const max = Number(input.dataset.max);
    const parsed = Number(String(input.value).replace(",", "."));
    const value = Number.isFinite(parsed)
      ? Math.max(min, Math.min(max, parsed))
      : fallback;
    input.value = value;
    return value;
  };
  const readSettings = () => ({
    minDistancePx: readInput(inputs.minDistancePx, ADAPTIVE_VIEWPORT_DEFAULTS.minDistancePx),
    viewportMarginPercent: readInput(inputs.viewportMarginPercent, ADAPTIVE_VIEWPORT_DEFAULTS.viewportMarginPercent * 100) / 100,
    positionStability: readInput(inputs.positionStability, ADAPTIVE_VIEWPORT_DEFAULTS.positionStability * 100) / 100,
    maxDisplacementPx: readInput(inputs.maxDisplacementPx, ADAPTIVE_VIEWPORT_DEFAULTS.maxDisplacementPx),
    aspectAdaptation: readInput(inputs.aspectAdaptation, ADAPTIVE_VIEWPORT_DEFAULTS.aspectAdaptation * 100) / 100,
  });
  const applySettings = ({ persist = true } = {}) => {
    const settings = readSettings();
    adaptiveViewportManager?.updateOptions(settings);
    if (!persist) return;
    try {
      localStorage.setItem(ADAPTIVE_VIEWPORT_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch (error) {
      console.warn("Could not save Adaptive Viewport settings:", error);
    }
  };
  checkbox.checked = enabled;
  settingsPanel.hidden = !enabled;
  syncAdaptiveViewportContext();
  applySettings({ persist: false });
  adaptiveViewportManager?.setEnabled(enabled);
  checkbox.addEventListener("change", () => {
    settingsPanel.hidden = !checkbox.checked;
    adaptiveViewportManager?.setEnabled(checkbox.checked);
    try {
      localStorage.setItem(ADAPTIVE_VIEWPORT_STORAGE_KEY, String(checkbox.checked));
    } catch (error) {
      console.warn("Could not save Adaptive Viewport preference:", error);
    }
  });
  Object.values(inputs).forEach(input => input.addEventListener("change", () => applySettings()));
  Object.values(inputs).forEach(input => input.addEventListener("keydown", event => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const step = Number(input.dataset.step) || 1;
    const current = Number(String(input.value).replace(",", ".")) || 0;
    input.value = current + (event.key === "ArrowUp" ? step : -step);
    applySettings();
  }));
  settingsPanel.querySelectorAll("[data-adaptive-step]").forEach(button => {
    button.addEventListener("click", () => {
      const input = button.closest(".adaptive-number-control")?.querySelector("input[data-adaptive-number]");
      if (!input) return;
      const step = Number(input.dataset.step) || 1;
      const current = Number(String(input.value).replace(",", ".")) || 0;
      input.value = current + (button.dataset.adaptiveStep === "up" ? step : -step);
      applySettings();
    });
  });
}

function initializeLayoutScopePersistence() {
  const select = document.getElementById("layout-scope");
  if (!select) return;
  try {
    const saved = localStorage.getItem(LAYOUT_SCOPE_STORAGE_KEY);
    if (saved === "all" || saved === "visible") select.value = saved;
  } catch (error) {
    console.warn("Could not load layout scope preference:", error);
  }
  select.addEventListener("change", () => {
    try {
      localStorage.setItem(LAYOUT_SCOPE_STORAGE_KEY, select.value);
    } catch (error) {
      console.warn("Could not save layout scope preference:", error);
    }
  });
}

function initializeAmountWeightedLayoutControl() {
  const checkbox = document.getElementById("layout-amount-weight-enabled");
  const settings = document.getElementById("layout-amount-weight-settings");
  const influence = document.getElementById("layout-amount-weight-influence");
  const value = document.getElementById("layout-amount-weight-value");
  if (!checkbox || !settings || !influence || !value) return;

  const updateUi = () => {
    const influencePercent = Math.max(0, Math.min(100, Number(influence.value) || 0));
    influence.value = String(influencePercent);
    value.value = `${influencePercent}%`;
    value.textContent = `${influencePercent}%`;
    settings.hidden = !checkbox.checked;
  };
  const persist = () => {
    updateUi();
    try {
      localStorage.setItem(AMOUNT_WEIGHTED_LAYOUT_STORAGE_KEY, JSON.stringify({
        enabled: checkbox.checked,
        influencePercent: Number(influence.value)
      }));
    } catch (error) {
      console.warn("Could not save amount-weighted layout preference:", error);
    }
  };

  try {
    const saved = JSON.parse(localStorage.getItem(AMOUNT_WEIGHTED_LAYOUT_STORAGE_KEY) || "null");
    checkbox.checked = saved?.enabled === true;
    influence.value = String(Number.isFinite(Number(saved?.influencePercent))
      ? saved.influencePercent
      : AMOUNT_WEIGHTED_LAYOUT_DEFAULT_INFLUENCE);
  } catch (error) {
    checkbox.checked = false;
    influence.value = String(AMOUNT_WEIGHTED_LAYOUT_DEFAULT_INFLUENCE);
    console.warn("Could not restore amount-weighted layout preference:", error);
  }
  updateUi();
  checkbox.addEventListener("change", persist);
  influence.addEventListener("input", updateUi);
  influence.addEventListener("change", persist);
}

function edgeMatchesTimelineSelection(edge) {
  return datePlaybackFocusedEdges.size === 0 || datePlaybackFocusedEdges.has(edge);
}

function nodeMatchesSelectedNodeDirection(node) {
  if (!selectedNode || selectedNodeDirectionFilter === "all" || !graph?.hasNode(selectedNode)) return true;
  if (node === selectedNode) return true;
  return graph.edges(selectedNode).some(edge => {
    if (!graphEdgeMatchesActiveView(edge)) return false;
    return graph.source(edge) === node || graph.target(edge) === node;
  });
}

function edgeMatchesStrictTouchFocus(edge, focusNode = strictTouchFocusedNode) {
  if (!focusNode || !graph?.hasNode(focusNode) || !graph?.hasEdge(edge)) return false;
  const source = graph.source(edge);
  const target = graph.target(edge);
  return (source === focusNode || target === focusNode) && graphEdgeMatchesActiveView(edge, focusNode);
}

function nodeMatchesStrictTouchFocus(node, focusNode = strictTouchFocusedNode, allowedEdges = null) {
  if (!focusNode || !graph?.hasNode(focusNode)) return true;
  if (node === focusNode) return true;
  return graph.edges(focusNode).some(edge =>
    (!allowedEdges || allowedEdges.has(edge)) &&
    edgeMatchesStrictTouchFocus(edge, focusNode) &&
    (graph.source(edge) === node || graph.target(edge) === node)
  );
}

function syncNodeDirectionFilterControls() {
  const hasSelection = Boolean(selectedNode && graph?.hasNode(selectedNode));
  document.querySelectorAll("[data-node-direction]").forEach(button => {
    const mode = button.dataset.nodeDirection;
    button.textContent = mode === "incoming" ? "In" : mode === "outgoing" ? "Out" : "All";
    const isChosen = mode === selectedNodeDirectionFilter;
    const isActive = hasSelection ? isChosen : mode === "all";
    const isArmed = !hasSelection && isChosen && mode !== "all";
    button.classList.toggle("active", isActive);
    button.classList.toggle("armed", isArmed);
    button.setAttribute("aria-pressed", String(isActive));
    button.title = isArmed ? "This direction will apply when a node is selected." : "";
  });
  const hint = document.getElementById("node-direction-filter-hint");
  if (hint) {
    hint.textContent = hasSelection
      ? "Filtering links relative to the selected node."
      : selectedNodeDirectionFilter === "all"
        ? "Choose a direction now; it will apply when a node is selected."
        : `${selectedNodeDirectionFilter === "incoming" ? "Incoming" : "Outgoing"} is ready and will apply when a node is selected.`;
  }
}

function setSelectedNodeDirectionFilter(mode) {
  if (!["all", "incoming", "outgoing"].includes(mode)) return;
  selectedNodeDirectionFilter = mode;
  syncNodeDirectionFilterControls();
  refreshLegendFilteredViews();
}

function refreshSelectedNodePanelIfOpen() {
  const panel = document.getElementById("side-panel");
  if (panel?.classList.contains("open") && selectedNode && graph?.hasNode(selectedNode)) {
    showNodePanel(selectedNode, false);
  }
}

function refreshLegendFilteredViews() {
  rebuildVisibleGraphMetrics();
  if (typeof renderer !== "undefined" && renderer?.refresh) renderer.refresh();
  refreshSelectedNodePanelIfOpen();
  refreshDatePlaybackFeedForCurrentRange();
}

function setMinimumNodeExchangeAmount(value) {
  const normalized = Number.parseFloat(String(value ?? "").trim().replace(",", "."));
  minimumNodeExchangeAmount = Number.isFinite(normalized) && normalized > 0 ? normalized : 0;
  const input = document.getElementById("minimum-node-exchange-amount");
  input?.closest(".node-amount-filter-control")?.classList.toggle("active", minimumNodeExchangeAmount > 0);
  if (input) input.setAttribute("aria-invalid", "false");
  refreshLegendFilteredViews();
}
const MINATAUR_API_ADDRESS = "B62qk3SwELMgRYALi8fiQvpqfBs48m3cqCd7o4d5dJUqEQ6mW9gEySm";
const DONATION_ADDRESS = "B62qrZNc5YzuBzSaCPSNRASCkPjKosaj3zYZELM6X5nCsha6rEh6s8F";

/*
const WALLETCONNECT_PROJECT_ID = "e7c987c4886cb9b77abbda154818712e"; // à créer sur https://cloud.walletconnect.com/
const EVM_DONATION_ADDRESS = "0x52356a419879331172c1326909316bb8205071e0"; // replace with your address

const ERC20_ADDRESSES = {
  USDT: {
    polygon: "0x3813e82e6f7098b9583FC0F33a962D02018B6803",
    ethereum: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
    bsc: "0x55d398326f99059fF775485246999027B3197955"
  },
  USDC: {
    polygon: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", //0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359
    ethereum: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    bsc: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d"
  }
};

const CHAIN_NAMES = {
  1: "ethereum",
  56: "bsc",
  137: "polygon"
};

const ERC20_ABI = [
  "function transfer(address to, uint256 value) public returns (bool)",
  "function decimals() public view returns (uint8)"
];
*/
let allTimestamps = [];  // 🔁 collected from edges
let currentRange = [0, 0];
const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
const DATE_WINDOW_PANEL_STORAGE_KEY = "minagraph-date-window-panel-open";
let dateWindowShiftState = null;
let updatingRangeFromWindowShift = false;
let datePlaybackAdvancedEnabled = false;
let datePlaybackDirection = 0;
let datePlaybackTimer = null;
const datePlaybackFocusedEdges = new Set();
const datePlaybackFlashDeadlines = new Map();
const datePlaybackNodeFlashDeadlines = new Map();
let datePlaybackFlashFrame = null;
let datePlaybackAutoFlashEdge = null;
const DATE_PLAYBACK_DEFAULT_HIGHLIGHT_DURATION_SECONDS = 2;
let datePlaybackVisibleEdges = new Set();
let datePlaybackFeedPinnedTop = true;
let datePlaybackSortRules = [];
let datePlaybackLastTouchTransaction = { edge: null, time: 0 };
let datePlaybackLastHandledTouchAt = 0;
const DATE_PLAYBACK_MAX_FEED_ITEMS = 100;
const DATE_PLAYBACK_STORAGE_KEY = "minagraph-date-playback-settings";
const DATE_PLAYBACK_FEED_HEIGHT_STORAGE_KEY = "minagraph-date-playback-feed-height";
let datePlaybackFeedPreferredHeight = null;
const LIVE_VIEW_FETCH_LIMIT = 10;
const LIVE_VIEW_INITIAL_DELAY_MS = 3 * 60 * 1000;
const LIVE_VIEW_BETWEEN_FETCHES_MS = 2500;
const liveViewQueue = [];
const liveViewQueuedAddresses = new Set();
const liveViewHandledMessages = new Set();
let liveViewQueueTimer = null;
let liveViewProcessing = false;
let histogramChart;
let dateHistogramBins = [];
let isFullscreen = false;
let fullscreenUiVisible = false;
let fullscreenUiSidebarRequested = false;
let sidebar;
let details;
let tooltip;
let panel;
let apiTokenInput;
let blockchainSelect;
let tokenInput;
let chain;
let toggleBtn;
let searchDiv;
let searchInput;
let algorithmSelect;
let faSettings;
let ordSettings;
let themeToggleBtn;
let appContainer;
let inputs;
const SIDEBAR_STATE_STORAGE_KEY = "minagraph-left-sidebar-open";

function setLeftSidebarOpen(open, { persist = false, restoreFocus = false } = {}) {
  const sidebarElement = sidebar || document.getElementById("left-sidebar");
  const appElement = appContainer || document.getElementById("app-container");
  const menuButton = document.getElementById("menu-toggle");
  const backdrop = document.getElementById("sidebar-backdrop");
  if (!sidebarElement || !appElement) return;

  const isOpen = Boolean(open);
  const isDesktop = window.innerWidth >= 769;
  sidebarElement.classList.toggle("open", isOpen);
  sidebarElement.setAttribute("aria-hidden", String(!isOpen));
  appElement.classList.toggle("sidebar-open", isOpen && isDesktop);
  document.body.classList.toggle("left-sidebar-open", isOpen);
  menuButton?.setAttribute("aria-expanded", String(isOpen));
  menuButton?.setAttribute("aria-label", isOpen ? "Close settings" : "Open settings");
  menuButton?.setAttribute("title", isOpen ? "Close settings (S)" : "Open settings (S)");
  if (backdrop) {
    backdrop.hidden = !isOpen || isDesktop;
    backdrop.classList.toggle("visible", isOpen && !isDesktop);
  }
  if (persist && isDesktop) localStorage.setItem(SIDEBAR_STATE_STORAGE_KEY, String(isOpen));
  if (restoreFocus && !isOpen) menuButton?.focus({ preventScroll: true });
  updateLegendOffset();
}

function toggleLeftSidebar() {
  const sidebarElement = sidebar || document.getElementById("left-sidebar");
  const shouldOpen = !sidebarElement?.classList.contains("open");
  if (isFullscreen && fullscreenUiVisible) fullscreenUiSidebarRequested = shouldOpen;
  setLeftSidebarOpen(shouldOpen, { persist: true });
}

function syncDateSlicerWithNodePanel() {
  const nodePanel = document.getElementById("side-panel");
  const dateSlicer = document.getElementById("date-slicer-container");
  const playbackFeed = document.getElementById("date-playback-feed");
  if (!nodePanel || !dateSlicer) return;
  const panelOpen = nodePanel.classList.contains("open");
  const panelWidth = panelOpen ? nodePanel.getBoundingClientRect().width : 0;
  const slicerWidth = Math.min(dateSlicer.getBoundingClientRect().width || 400, 400);
  const gap = 20;
  const fitsBesidePanel = window.innerWidth >= 769 && panelOpen &&
    window.innerWidth - panelWidth >= slicerWidth + gap * 2;
  dateSlicer.style.setProperty("--node-panel-offset", `${Math.ceil(panelWidth + gap)}px`);
  dateSlicer.classList.toggle("on-left", fitsBesidePanel);
  if (playbackFeed) {
    const playbackRightOffset = window.innerWidth <= 768 ? 10 : (panelOpen ? panelWidth + gap : 34);
    playbackFeed.style.setProperty("--playback-feed-right", `${Math.ceil(playbackRightOffset)}px`);
    const slicerRect = dateSlicer.getBoundingClientRect();
    const feedRect = playbackFeed.getBoundingClientRect();
    if (!playbackFeed.hidden && slicerRect.height > 0 && feedRect.height > 0) {
      const availableHeight = Math.max(0, Math.floor(slicerRect.top - feedRect.top - 12));
      const maximumFeedHeight = window.innerWidth <= 768
        ? (playbackFeed.classList.contains("sorting") ? 360 : 180)
        : 500;
      playbackFeed.style.maxHeight = `${availableHeight}px`;
      if (Number.isFinite(datePlaybackFeedPreferredHeight)) {
        const minimumHeight = Math.min(92, availableHeight);
        // A stored compact height is useful for the transaction list, but it
        // must not crush the sorting controls when that panel is expanded.
        const preferredHeight = playbackFeed.classList.contains("sorting")
          ? Math.max(datePlaybackFeedPreferredHeight, maximumFeedHeight)
          : datePlaybackFeedPreferredHeight;
        const appliedHeight = Math.min(availableHeight, Math.max(minimumHeight, preferredHeight));
        playbackFeed.style.height = `${appliedHeight}px`;
        playbackFeed.classList.add("user-resized");
      } else {
        playbackFeed.style.removeProperty("height");
        playbackFeed.style.maxHeight = `${Math.min(maximumFeedHeight, availableHeight)}px`;
        playbackFeed.classList.remove("user-resized");
      }
    } else {
      playbackFeed.style.removeProperty("height");
      playbackFeed.style.removeProperty("max-height");
    }
  }
}

function initializeDatePlaybackFeedResize() {
  const feed = document.getElementById("date-playback-feed");
  const handle = document.getElementById("date-playback-feed-resize-handle");
  if (!feed || !handle) return;

  const storedHeight = Number(localStorage.getItem(DATE_PLAYBACK_FEED_HEIGHT_STORAGE_KEY));
  if (Number.isFinite(storedHeight) && storedHeight > 0) {
    datePlaybackFeedPreferredHeight = storedHeight;
    feed.classList.add("user-resized");
  }

  const applyHeight = height => {
    datePlaybackFeedPreferredHeight = Math.max(92, Math.round(height));
    localStorage.setItem(DATE_PLAYBACK_FEED_HEIGHT_STORAGE_KEY, String(datePlaybackFeedPreferredHeight));
    syncDateSlicerWithNodePanel();
    scheduleRotateSliderPosition();
  };

  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = feed.getBoundingClientRect().height;
    feed.classList.add("resizing");
    handle.setPointerCapture?.(event.pointerId);

    const move = moveEvent => applyHeight(startHeight + moveEvent.clientY - startY);
    const finish = () => {
      feed.classList.remove("resizing");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("pointercancel", finish);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  });

  handle.addEventListener("keydown", event => {
    if (!['ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') {
      datePlaybackFeedPreferredHeight = null;
      localStorage.removeItem(DATE_PLAYBACK_FEED_HEIGHT_STORAGE_KEY);
      syncDateSlicerWithNodePanel();
      return;
    }
    const currentHeight = feed.getBoundingClientRect().height;
    applyHeight(currentHeight + (event.key === 'ArrowDown' ? 20 : -20));
  });

  syncDateSlicerWithNodePanel();
}

function getDatePlaybackStepMilliseconds() {
  const value = Math.max(1, Number(document.getElementById("date-playback-step-value")?.value) || 1);
  const unit = document.getElementById("date-playback-step-unit")?.value || "days";
  const factors = { seconds: 1000, minutes: 60000, hours: 3600000, days: DAY_IN_MILLISECONDS };
  return value * (factors[unit] || DAY_IN_MILLISECONDS);
}

function getDatePlaybackCadenceMilliseconds() {
  const seconds = Math.max(0.1, Number(document.getElementById("date-playback-cadence")?.value) || 1);
  return seconds * 1000;
}

function getDatePlaybackHighlightDurationMilliseconds() {
  const seconds = Math.max(
    0.1,
    Number(document.getElementById("date-playback-highlight-duration")?.value) || DATE_PLAYBACK_DEFAULT_HIGHLIGHT_DURATION_SECONDS
  );
  return seconds * 1000;
}

function getStoredDatePlaybackSettings() {
  try {
    return JSON.parse(localStorage.getItem(DATE_PLAYBACK_STORAGE_KEY) || "null") || {};
  } catch (error) {
    console.warn("Could not restore advanced playback settings:", error);
    return {};
  }
}

function saveDatePlaybackSettings() {
  try {
    localStorage.setItem(DATE_PLAYBACK_STORAGE_KEY, JSON.stringify({
      enabled: document.getElementById("date-playback-enabled")?.checked === true,
      stepValue: Math.max(1, Number(document.getElementById("date-playback-step-value")?.value) || 1),
      stepUnit: document.getElementById("date-playback-step-unit")?.value || "days",
      cadence: Math.max(0.1, Number(document.getElementById("date-playback-cadence")?.value) || 1),
      highlightDuration: Math.max(0.1, Number(document.getElementById("date-playback-highlight-duration")?.value) || DATE_PLAYBACK_DEFAULT_HIGHLIGHT_DURATION_SECONDS),
      rangeMode: document.getElementById("date-playback-range-mode")?.value || "cumulative",
      liveView: document.getElementById("date-playback-live-view")?.checked === true,
      liveAutoLayout: document.getElementById("date-playback-live-auto-layout")?.checked !== false,
      collapsed: document.getElementById("date-playback-collapse")?.getAttribute("aria-expanded") === "false",
      sortRules: datePlaybackSortRules
    }));
  } catch (error) {
    console.warn("Could not save advanced playback settings:", error);
  }
}

function formatDatePlaybackTimestamp(timestamp) {
  return new Date(timestamp).toLocaleString(undefined, {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit"
  });
}

function formatDatePlaybackSliderValue(timestamp) {
  if (!datePlaybackAdvancedEnabled) return new Date(timestamp).toLocaleDateString();
  const unit = document.getElementById("date-playback-step-unit")?.value || "days";
  const options = { year: "numeric", month: "2-digit", day: "2-digit" };
  if (unit !== "days") Object.assign(options, { hour: "2-digit" });
  if (["minutes", "seconds"].includes(unit)) Object.assign(options, { minute: "2-digit" });
  if (unit === "seconds") Object.assign(options, { second: "2-digit" });
  return new Date(timestamp).toLocaleString(undefined, options);
}

function updateDateSliderStep() {
  const slider = document.getElementById("slicer-range");
  if (!slider?.noUiSlider) return;
  slider.noUiSlider.updateOptions({
    step: datePlaybackAdvancedEnabled ? getDatePlaybackStepMilliseconds() : DAY_IN_MILLISECONDS
  }, false);
}

function buildDateHistogramScale(timestamps, minTimestamp, maxTimestamp) {
  const validTimestamps = timestamps.map(Number).filter(Number.isFinite);
  const min = Number(minTimestamp);
  const max = Number(maxTimestamp);
  if (!validTimestamps.length || !Number.isFinite(min) || !Number.isFinite(max)) {
    return { bins: [], counts: [], labels: [], binSize: 1 };
  }

  const span = Math.max(1, max - min + 1);
  const configuredStep = datePlaybackAdvancedEnabled
    ? Math.max(1, getDatePlaybackStepMilliseconds())
    : null;
  const maximumBins = 240;
  const defaultBinCount = 20;
  const binSize = configuredStep
    ? configuredStep * Math.max(1, Math.ceil(span / (configuredStep * maximumBins)))
    : Math.max(1, Math.ceil(span / defaultBinCount));
  const binCount = Math.max(1, Math.ceil(span / binSize));
  const bins = Array.from({ length: binCount }, (_, index) => ({
    start: min + index * binSize,
    end: Math.min(max, min + (index + 1) * binSize - 1)
  }));
  const counts = new Array(binCount).fill(0);
  validTimestamps.forEach(timestamp => {
    if (timestamp < min || timestamp > max) return;
    const index = Math.min(Math.floor((timestamp - min) / binSize), binCount - 1);
    counts[index] += 1;
  });
  const showTime = binSize < DAY_IN_MILLISECONDS;
  const labels = bins.map(bin => new Date(bin.start).toLocaleString(undefined, showTime
    ? { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }
    : { year: "2-digit", month: "2-digit", day: "2-digit" }));
  return { bins, counts, labels, binSize };
}

function refreshDateHistogramScale(range = currentRange) {
  if (!histogramChart || !allTimestamps.length) return;
  const globalMin = allTimestamps[0];
  const globalMax = allTimestamps[allTimestamps.length - 1];
  const requestedMin = Number(range?.[0]);
  const requestedMax = Number(range?.[1]);
  const minTimestamp = Number.isFinite(requestedMin)
    ? Math.max(globalMin, Math.min(requestedMin, globalMax))
    : globalMin;
  const maxTimestamp = Number.isFinite(requestedMax)
    ? Math.max(minTimestamp, Math.min(requestedMax, globalMax))
    : globalMax;
  const scale = buildDateHistogramScale(allTimestamps, minTimestamp, maxTimestamp);
  dateHistogramBins = scale.bins;
  histogramChart.data.labels = scale.labels;
  histogramChart.data.datasets[0].data = scale.counts;
  updateDateHistogramRange();
}

let dateHistogramScaleRefreshFrame = 0;
let pendingDateHistogramScaleRange = null;

function scheduleDateHistogramScaleRefresh(range = currentRange) {
  pendingDateHistogramScaleRange = Array.isArray(range) ? range.map(Number) : currentRange.map(Number);
  if (dateHistogramScaleRefreshFrame) return;
  dateHistogramScaleRefreshFrame = requestAnimationFrame(() => {
    dateHistogramScaleRefreshFrame = 0;
    const nextRange = pendingDateHistogramScaleRange;
    pendingDateHistogramScaleRange = null;
    refreshDateHistogramScale(nextRange);
  });
}

function formatDatePlaybackParty(name, key) {
  const address = String(key || "Unknown");
  const shortAddress = address.length > 17 ? `${address.slice(0, 8)}…${address.slice(-6)}` : address;
  const cleanName = String(name || "").trim();
  return cleanName && !["noname", "address", "unknown"].includes(cleanName.toLowerCase())
    ? `${cleanName} (${shortAddress})`
    : shortAddress;
}

function getDatePlaybackFocus() {
  if (!graph || datePlaybackFocusedEdges.size === 0) return null;
  const existingEdges = new Set([...datePlaybackFocusedEdges].filter(edge => graph.hasEdge(edge)));
  if (existingEdges.size !== datePlaybackFocusedEdges.size) {
    datePlaybackFocusedEdges.clear();
    existingEdges.forEach(edge => datePlaybackFocusedEdges.add(edge));
  }
  if (existingEdges.size === 0) return null;
  const referenceNode = strictTouchFocusedNode || selectedNode;
  const edges = new Set([...existingEdges].filter(edge => graphEdgeMatchesActiveView(edge, referenceNode)));
  const nodes = new Set();
  edges.forEach(edge => {
    nodes.add(graph.source(edge));
    nodes.add(graph.target(edge));
  });
  return { edges, nodes };
}

function isDatePlaybackFlashVisible(edge, now = Date.now()) {
  const deadline = datePlaybackFlashDeadlines.get(edge) || 0;
  return deadline > now && Math.floor(now / 350) % 2 === 0;
}

function isDatePlaybackNodeFlashing(node, now = Date.now()) {
  const nodeDeadline = datePlaybackNodeFlashDeadlines.get(node) || 0;
  if (nodeDeadline > now && Math.floor(now / 350) % 2 === 0) return true;
  for (const edge of datePlaybackFlashDeadlines.keys()) {
    if (!graph?.hasEdge(edge) || !isDatePlaybackFlashVisible(edge, now)) continue;
    if (graph.source(edge) === node || graph.target(edge) === node) return true;
  }
  return false;
}

function runDatePlaybackFlashAnimation() {
  datePlaybackFlashFrame = null;
  const now = Date.now();
  datePlaybackFlashDeadlines.forEach((deadline, edge) => {
    if (deadline <= now || !graph?.hasEdge(edge)) {
      datePlaybackFlashDeadlines.delete(edge);
      if (datePlaybackAutoFlashEdge === edge) datePlaybackAutoFlashEdge = null;
    }
  });
  datePlaybackNodeFlashDeadlines.forEach((deadline, node) => {
    if (deadline <= now || !graph?.hasNode(node)) datePlaybackNodeFlashDeadlines.delete(node);
  });
  renderer?.refresh?.();
  if (datePlaybackFlashDeadlines.size > 0 || datePlaybackNodeFlashDeadlines.size > 0) {
    datePlaybackFlashFrame = requestAnimationFrame(runDatePlaybackFlashAnimation);
  }
}

function startDatePlaybackNodeFlash(node) {
  if (!graph?.hasNode(node)) return;
  datePlaybackNodeFlashDeadlines.set(node, Date.now() + getDatePlaybackHighlightDurationMilliseconds());
  if (datePlaybackFlashFrame === null) {
    datePlaybackFlashFrame = requestAnimationFrame(runDatePlaybackFlashAnimation);
  }
}

function startDatePlaybackFlash(edge) {
  datePlaybackFlashDeadlines.set(edge, Date.now() + getDatePlaybackHighlightDurationMilliseconds());
  if (datePlaybackFlashFrame === null) {
    datePlaybackFlashFrame = requestAnimationFrame(runDatePlaybackFlashAnimation);
  }
}

function highlightLatestDatePlaybackFlow(edges, direction) {
  if (!datePlaybackDirection || !edges.length) return;
  const revealedEdges = sortDatePlaybackEdges([...edges], direction).filter(edge => graph?.hasEdge(edge));
  if (!revealedEdges.length) return;
  datePlaybackAutoFlashEdge = revealedEdges[0];
  revealedEdges.forEach(startDatePlaybackFlash);
}

function stopDatePlaybackFlash(edge) {
  datePlaybackFlashDeadlines.delete(edge);
  if (datePlaybackFlashDeadlines.size === 0 && datePlaybackNodeFlashDeadlines.size === 0 && datePlaybackFlashFrame !== null) {
    cancelAnimationFrame(datePlaybackFlashFrame);
    datePlaybackFlashFrame = null;
  }
}

function clearDatePlaybackFocus({ refresh = true } = {}) {
  datePlaybackFocusedEdges.clear();
  timelineMultiSelectedNodes.clear();
  datePlaybackFlashDeadlines.clear();
  datePlaybackNodeFlashDeadlines.clear();
  datePlaybackAutoFlashEdge = null;
  if (datePlaybackFlashFrame !== null) cancelAnimationFrame(datePlaybackFlashFrame);
  datePlaybackFlashFrame = null;
  document.querySelectorAll(".date-playback-transaction.active").forEach(item => item.classList.remove("active"));
  const clearButton = document.getElementById("date-playback-clear-focus");
  if (clearButton) clearButton.hidden = true;
  rebuildVisibleGraphMetrics();
  refreshSelectedNodePanelIfOpen();
  if (refresh) renderer?.refresh?.();
}

function focusDatePlaybackTransaction(edge) {
  if (!graph?.hasEdge(edge)) return;
  if (datePlaybackFocusedEdges.has(edge)) {
    datePlaybackFocusedEdges.delete(edge);
    stopDatePlaybackFlash(edge);
  } else {
    datePlaybackFocusedEdges.add(edge);
    startDatePlaybackFlash(edge);
  }
  timelineMultiSelectedNodes.clear();
  if (multiSelectionEnabled) {
    datePlaybackFocusedEdges.forEach(focusedEdge => {
      if (!graph?.hasEdge(focusedEdge)) return;
      timelineMultiSelectedNodes.add(graph.source(focusedEdge));
      timelineMultiSelectedNodes.add(graph.target(focusedEdge));
    });
  }
  document.querySelectorAll(".date-playback-transaction").forEach(item => {
    item.classList.toggle("active", datePlaybackFocusedEdges.has(item.dataset.edgeId));
  });
  const clearButton = document.getElementById("date-playback-clear-focus");
  if (clearButton) clearButton.hidden = datePlaybackFocusedEdges.size === 0;
  rebuildVisibleGraphMetrics();
  refreshSelectedNodePanelIfOpen();
  renderer?.refresh?.();
}

function getDatePlaybackTransactionNode(edge) {
  if (!graph?.hasEdge(edge)) return null;
  const source = graph.source(edge);
  const target = graph.target(edge);
  return selectedNode === source || selectedNode === target ? selectedNode : target;
}

function handleDatePlaybackTransactionTouch(edge) {
  if (!graph?.hasEdge(edge)) return;
  const now = Date.now();
  const isSecondTap =
    datePlaybackLastTouchTransaction.edge === edge &&
    now - datePlaybackLastTouchTransaction.time < 1200 &&
    datePlaybackFocusedEdges.has(edge);
  datePlaybackLastTouchTransaction = { edge, time: now };
  datePlaybackLastHandledTouchAt = now;
  const node = getDatePlaybackTransactionNode(edge);

  if (isSecondTap && node && graph.hasNode(node)) {
    showNodePanel(node);
    renderer?.refresh?.();
    return;
  }

  focusDatePlaybackTransaction(edge);
  // The first tap filters by transaction only. Selecting an endpoint here can
  // leave the generic node focus active if a delayed synthetic click toggles
  // the transaction off, which dims unrelated nodes instead of hiding them.
  setNodePanelOpen(false);
  renderer?.refresh?.();
}

function getTransactionsEnteringDateRange(previousRange, nextRange) {
  if (!graph?.edges) return [];
  const [previousMin, previousMax] = previousRange.map(Number);
  const [nextMin, nextMax] = nextRange.map(Number);
  return graph.edges().filter(edge => {
    const timestamp = Number(graph.getEdgeAttribute(edge, "timestamp"));
    const wasVisible = timestamp >= previousMin && timestamp <= previousMax;
    const isVisible = timestamp >= nextMin && timestamp <= nextMax;
    return Number.isFinite(timestamp) && isVisible && !wasVisible;
  });
}

function getTransactionsVisibleInDateRange(range = currentRange) {
  if (!graph?.edges) return [];
  const [min, max] = range.map(Number);
  return graph.edges().filter(edge => {
    const timestamp = Number(graph.getEdgeAttribute(edge, "timestamp"));
    const source = graph.source(edge);
    const target = graph.target(edge);
    return Number.isFinite(timestamp) && timestamp >= min && timestamp <= max &&
      (!selectedNode || source === selectedNode || target === selectedNode) &&
      graphEdgeMatchesActiveView(edge) &&
      graph.getNodeAttribute(source, "searchHidden") !== true &&
      graph.getNodeAttribute(target, "searchHidden") !== true &&
      (!strictTouchFocusedNode || edgeMatchesStrictTouchFocus(edge));
  });
}

function resetDatePlaybackFeed(message = "Timeline reset") {
  clearDatePlaybackFocus({ refresh: false });
  datePlaybackVisibleEdges = new Set();
  const list = document.getElementById("date-playback-feed-list");
  const empty = document.getElementById("date-playback-feed-empty");
  const title = document.getElementById("date-playback-feed-title");
  list?.replaceChildren();
  if (list) list.scrollTop = 0;
  datePlaybackFeedPinnedTop = true;
  if (empty) {
    empty.hidden = false;
    empty.textContent = message;
  }
  if (title) title.textContent = "No visible transactions";
  renderer?.refresh?.();
}

function refreshDatePlaybackFeedForCurrentRange() {
  const feed = document.getElementById("date-playback-feed");
  if (!datePlaybackAdvancedEnabled || !feed || feed.hidden) return;
  const visibleEdges = getTransactionsVisibleInDateRange(currentRange);
  const newlyVisibleEdges = visibleEdges.filter(edge => !datePlaybackVisibleEdges.has(edge));
  renderDatePlaybackFeed(
    visibleEdges,
    datePlaybackDirection || 1,
    currentRange,
    newlyVisibleEdges
  );
}

const DATE_PLAYBACK_SORT_LABELS = {
  sender: "Sender address",
  receiver: "Receiver address",
  amount: "Amount (upper ten)",
  "date-day": "Date — day",
  "date-hour": "Date — hour",
  "date-minute": "Date — minute"
};

function normalizeDatePlaybackSortRules(rules) {
  if (!Array.isArray(rules)) return [];
  const seen = new Set();
  return rules.filter(rule => {
    const kind = String(rule?.kind || "");
    if (!DATE_PLAYBACK_SORT_LABELS[kind] || seen.has(kind)) return false;
    seen.add(kind);
    return true;
  }).map(rule => ({
    kind: String(rule.kind),
    direction: rule.direction === "desc" ? "desc" : "asc"
  }));
}

function roundTimestampUp(timestamp, unitMilliseconds) {
  const numericTimestamp = Number(timestamp) || 0;
  const numericUnit = Math.max(1, Number(unitMilliseconds) || 1);
  return Math.ceil(numericTimestamp / numericUnit) * numericUnit;
}

function getDatePlaybackSortValue(edge, kind) {
  const attrs = graph.getEdgeAttributes(edge);
  if (kind === "sender") return String(graph.source(edge) || "").toLocaleLowerCase();
  if (kind === "receiver") return String(graph.target(edge) || "").toLocaleLowerCase();
  if (kind === "amount") {
    let displayedAmount;
    try { displayedAmount = formatNodeTransactionAmount(attrs); } catch (_error) { displayedAmount = attrs.amount ?? 0; }
    const numericAmount = Number(String(displayedAmount).replace(/\s/g, "").replace(",", ".").match(/[-+]?\d+(?:\.\d+)?/)?.[0] || 0);
    return Math.ceil(Math.abs(numericAmount) / 10) * 10;
  }
  const timestamp = Number(attrs.timestamp) || 0;
  if (kind === "date-hour") return roundTimestampUp(timestamp, 3600000);
  if (kind === "date-minute") return roundTimestampUp(timestamp, 60000);
  if (kind === "date-day") return Math.floor(timestamp / DAY_IN_MILLISECONDS) * DAY_IN_MILLISECONDS;
  return "";
}

function sortDatePlaybackEdges(edges, direction) {
  return edges.map((edge, index) => ({ edge, index })).sort((left, right) => {
    for (const rule of datePlaybackSortRules) {
      const a = getDatePlaybackSortValue(left.edge, rule.kind);
      const b = getDatePlaybackSortValue(right.edge, rule.kind);
      const comparison = typeof a === "number" && typeof b === "number"
        ? a - b
        : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
      if (comparison !== 0) return comparison * (rule.direction === "desc" ? -1 : 1);
    }
    const timestampDelta = Number(graph.getEdgeAttribute(left.edge, "timestamp")) - Number(graph.getEdgeAttribute(right.edge, "timestamp"));
    if (timestampDelta !== 0) return direction < 0 ? timestampDelta : -timestampDelta;
    return left.index - right.index;
  }).map(entry => entry.edge);
}

function rerenderDatePlaybackFeedWithSort() {
  const feed = document.getElementById("date-playback-feed");
  if (!datePlaybackAdvancedEnabled || !feed || feed.hidden) return;
  renderDatePlaybackFeed(getTransactionsVisibleInDateRange(currentRange), datePlaybackDirection || 1, currentRange);
}

function renderDatePlaybackSortRules() {
  const container = document.getElementById("date-playback-sort-rules");
  if (!container) return;
  container.replaceChildren();
  datePlaybackSortRules.forEach((rule, index) => {
    const row = document.createElement("div");
    row.className = "date-playback-sort-rule";
    const order = document.createElement("strong");
    order.textContent = String(index + 1);
    const label = document.createElement("span");
    label.textContent = DATE_PLAYBACK_SORT_LABELS[rule.kind];
    const direction = document.createElement("button");
    direction.type = "button";
    direction.className = "date-playback-sort-direction";
    direction.title = rule.direction === "asc" ? "Ascending — click for descending" : "Descending — click for ascending";
    direction.setAttribute("aria-label", direction.title);
    direction.textContent = rule.direction === "asc" ? "↑" : "↓";
    direction.addEventListener("click", () => {
      rule.direction = rule.direction === "asc" ? "desc" : "asc";
      saveDatePlaybackSettings();
      renderDatePlaybackSortRules();
      rerenderDatePlaybackFeedWithSort();
    });
    const moveUp = document.createElement("button");
    moveUp.type = "button";
    moveUp.textContent = "⌃";
    moveUp.title = "Move criterion up";
    moveUp.disabled = index === 0;
    moveUp.addEventListener("click", () => {
      [datePlaybackSortRules[index - 1], datePlaybackSortRules[index]] = [datePlaybackSortRules[index], datePlaybackSortRules[index - 1]];
      saveDatePlaybackSettings(); renderDatePlaybackSortRules(); rerenderDatePlaybackFeedWithSort();
    });
    const moveDown = document.createElement("button");
    moveDown.type = "button";
    moveDown.textContent = "⌄";
    moveDown.title = "Move criterion down";
    moveDown.disabled = index === datePlaybackSortRules.length - 1;
    moveDown.addEventListener("click", () => {
      [datePlaybackSortRules[index], datePlaybackSortRules[index + 1]] = [datePlaybackSortRules[index + 1], datePlaybackSortRules[index]];
      saveDatePlaybackSettings(); renderDatePlaybackSortRules(); rerenderDatePlaybackFeedWithSort();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "Remove criterion";
    remove.addEventListener("click", () => {
      datePlaybackSortRules.splice(index, 1);
      saveDatePlaybackSettings(); renderDatePlaybackSortRules(); rerenderDatePlaybackFeedWithSort();
    });
    row.append(order, label, direction, moveUp, moveDown, remove);
    container.append(row);
  });
  container.classList.toggle("empty", datePlaybackSortRules.length === 0);
  requestAnimationFrame(syncDateSlicerWithNodePanel);
}

function renderDatePlaybackFeed(edges, direction, range, newEdges = []) {
  const feed = document.getElementById("date-playback-feed");
  const list = document.getElementById("date-playback-feed-list");
  const empty = document.getElementById("date-playback-feed-empty");
  const title = document.getElementById("date-playback-feed-title");
  if (!feed || !list || !empty || !title) return;

  feed.hidden = false;
  syncDateSlicerWithNodePanel();
  title.textContent = `${edges.length} visible transaction${edges.length === 1 ? "" : "s"}`;
  const previousScrollTop = list.scrollTop;
  list.replaceChildren();
  const visibleEdgeIds = new Set(edges);
  newEdges = newEdges.filter(edge => visibleEdgeIds.has(edge));
  const newEdgeIds = new Set(newEdges);
  const orderedEdges = sortDatePlaybackEdges([...edges], direction);
  highlightLatestDatePlaybackFlow(newEdges, direction);

  orderedEdges.forEach(edge => {
    if (!graph.hasEdge(edge)) return;
    const attrs = graph.getEdgeAttributes(edge);
    const source = graph.source(edge);
    const target = graph.target(edge);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "date-playback-transaction";
    button.dataset.edgeId = edge;
    button.classList.toggle("active", datePlaybackFocusedEdges.has(edge));
    button.classList.toggle("is-new", newEdgeIds.has(edge));

    const meta = document.createElement("span");
    meta.className = "date-playback-transaction-meta";
    meta.textContent = `${formatDatePlaybackTimestamp(Number(attrs.timestamp))} · ${attrs.blockchain || "unknown"}`;
    const route = document.createElement("span");
    route.className = "date-playback-transaction-route";
    route.textContent = `${formatDatePlaybackParty(attrs.sender_name, source)} → ${formatDatePlaybackParty(attrs.receiver_name, target)}`;
    const detailsLine = document.createElement("span");
    detailsLine.className = "date-playback-transaction-data";
    const type = attrs.command_type || attrs.label || "transaction";
    let amount = "-";
    try { amount = formatNodeTransactionAmount(attrs); } catch (_error) { amount = attrs.amount ?? "-"; }
    const transactionKind = document.createElement("span");
    transactionKind.className = "date-playback-transaction-kind";
    transactionKind.textContent = `${type} · ${attrs.status || "unknown"}`;
    const transactionAmount = document.createElement("strong");
    transactionAmount.className = "date-playback-transaction-amount";
    transactionAmount.textContent = amount;
    detailsLine.append(transactionKind, transactionAmount);
    button.append(meta, route, detailsLine);
    let touchCandidate = null;
    let suppressSyntheticClick = false;
    let suppressSyntheticClickTimer = null;
    button.addEventListener("pointerdown", event => {
      if (event.pointerType !== "touch") return;
      event.stopPropagation();
      touchCandidate = { id: event.pointerId, x: event.clientX, y: event.clientY, startedAt: Date.now() };
    }, { passive: true });
    button.addEventListener("pointermove", event => {
      if (!touchCandidate || touchCandidate.id !== event.pointerId) return;
      if (Math.hypot(event.clientX - touchCandidate.x, event.clientY - touchCandidate.y) > 12) touchCandidate = null;
    }, { passive: true });
    button.addEventListener("pointerup", event => {
      const candidate = touchCandidate;
      touchCandidate = null;
      if (!candidate || candidate.id !== event.pointerId || Date.now() - candidate.startedAt > 600) return;
      event.preventDefault();
      event.stopPropagation();
      suppressSyntheticClick = true;
      clearTimeout(suppressSyntheticClickTimer);
      suppressSyntheticClickTimer = setTimeout(() => { suppressSyntheticClick = false; }, 2000);
      handleDatePlaybackTransactionTouch(edge);
    });
    button.addEventListener("pointercancel", () => { touchCandidate = null; });
    button.addEventListener("click", event => {
      event.stopPropagation();
      const comesFromTouch = event.sourceCapabilities?.firesTouchEvents === true;
      if (suppressSyntheticClick || comesFromTouch || Date.now() - datePlaybackLastHandledTouchAt < 2000) {
        suppressSyntheticClick = false;
        clearTimeout(suppressSyntheticClickTimer);
        return;
      }
      focusDatePlaybackTransaction(edge);
    });
    list.append(button);
  });

  while (list.children.length > DATE_PLAYBACK_MAX_FEED_ITEMS) list.lastElementChild.remove();
  list.scrollTop = datePlaybackFeedPinnedTop ? 0 : previousScrollTop;
  empty.hidden = list.children.length > 0;
  const clearButton = document.getElementById("date-playback-clear-focus");
  if (clearButton) clearButton.hidden = datePlaybackFocusedEdges.size === 0;
  datePlaybackVisibleEdges = visibleEdgeIds;
  feed.dataset.range = `${range[0]}-${range[1]}`;
  renderer?.refresh?.();
}

function setDatePlaybackStatus(message) {
  const status = document.getElementById("date-playback-status");
  if (status) status.textContent = message;
}

function updateDatePlaybackBoundaryButtons() {
  const isPlaying = datePlaybackDirection !== 0;
  const unavailable = isPlaying || !datePlaybackAdvancedEnabled;
  const trimStart = document.getElementById("date-playback-trim-start");
  const trimEnd = document.getElementById("date-playback-trim-end");
  if (trimStart) trimStart.disabled = unavailable || currentRange[0] >= currentRange[1];
  if (trimEnd) trimEnd.disabled = unavailable || currentRange[1] <= currentRange[0];
}

function updateDatePlaybackUi() {
  const controls = document.getElementById("date-playback-controls");
  const content = document.getElementById("date-filter-content");
  const reverse = document.getElementById("date-playback-reverse");
  const pause = document.getElementById("date-playback-pause");
  const forward = document.getElementById("date-playback-forward");
  const stepBackward = document.getElementById("date-playback-step-backward");
  const stepForward = document.getElementById("date-playback-step-forward");
  const isPlaying = datePlaybackDirection !== 0;
  controls?.classList.toggle("playing", isPlaying);
  content?.classList.toggle("playing", isPlaying);
  reverse?.classList.toggle("active", datePlaybackDirection < 0);
  forward?.classList.toggle("active", datePlaybackDirection > 0);
  pause?.classList.toggle("active", !isPlaying);
  if (stepBackward) stepBackward.disabled = isPlaying || !datePlaybackAdvancedEnabled;
  if (stepForward) stepForward.disabled = isPlaying || !datePlaybackAdvancedEnabled;
  updateDatePlaybackBoundaryButtons();
  document.querySelectorAll("#slicer-range .noUi-handle").forEach(handle => {
    handle.tabIndex = isPlaying ? -1 : 0;
  });
  configureDateWindowShiftControl(currentRange);
}

function pauseDatePlayback(message = "Paused — manual controls enabled") {
  if (datePlaybackTimer) clearTimeout(datePlaybackTimer);
  datePlaybackTimer = null;
  datePlaybackDirection = 0;
  updateDatePlaybackUi();
  setDatePlaybackStatus(message);
}

function setDatePlaybackRange(range) {
  const slider = document.getElementById("slicer-range");
  if (!slider?.noUiSlider) return;
  updatingRangeFromWindowShift = true;
  slider.noUiSlider.set(range, true, true);
  updatingRangeFromWindowShift = false;
  configureDateWindowShiftControl(range);
  scheduleDateHistogramScaleRefresh(range);
}

function advanceDatePlayback(direction) {
  if (!datePlaybackAdvancedEnabled || !allTimestamps.length) return false;
  const previousRange = currentRange.map(Number);
  const globalMin = allTimestamps[0];
  const globalMax = allTimestamps[allTimestamps.length - 1];
  const span = previousRange[1] - previousRange[0];
  const step = getDatePlaybackStepMilliseconds();
  const rangeMode = document.getElementById("date-playback-range-mode")?.value || "cumulative";
  let nextRange;
  if (rangeMode === "cumulative") {
    nextRange = direction > 0
      ? [previousRange[0], Math.min(globalMax, previousRange[1] + step)]
      : [Math.max(globalMin, previousRange[0] - step), previousRange[1]];
  } else {
    nextRange = previousRange.map(value => value + direction * step);
    if (nextRange[1] > globalMax) nextRange = [globalMax - span, globalMax];
    if (nextRange[0] < globalMin) nextRange = [globalMin, globalMin + span];
  }
  nextRange = [Math.max(globalMin, nextRange[0]), Math.min(globalMax, nextRange[1])];
  if (nextRange[0] === previousRange[0] && nextRange[1] === previousRange[1]) return false;

  const enteringEdges = getTransactionsEnteringDateRange(previousRange, nextRange);
  setDatePlaybackRange(nextRange);
  renderDatePlaybackFeed(getTransactionsVisibleInDateRange(nextRange), direction, nextRange, enteringEdges);
  return true;
}

function scheduleDatePlaybackTick() {
  if (!datePlaybackDirection) return;
  datePlaybackTimer = setTimeout(() => {
    if (!advanceDatePlayback(datePlaybackDirection)) {
      pauseDatePlayback(datePlaybackDirection > 0 ? "End of timeline reached" : "Start of timeline reached");
      return;
    }
    scheduleDatePlaybackTick();
  }, getDatePlaybackCadenceMilliseconds());
}

function preserveDatePlaybackDuringPanelToggle() {
  const activeDirection = datePlaybackDirection;
  requestAnimationFrame(() => {
    syncDateSlicerWithNodePanel();
    scheduleRotateSliderPosition();
    if (activeDirection && datePlaybackDirection === activeDirection && datePlaybackTimer === null) {
      scheduleDatePlaybackTick();
    }
  });
}

function startDatePlayback(direction) {
  if (!datePlaybackAdvancedEnabled) return;
  pauseDatePlayback();
  datePlaybackDirection = direction < 0 ? -1 : 1;
  updateDatePlaybackUi();
  setDatePlaybackStatus(datePlaybackDirection > 0 ? "Playing forward" : "Playing backward");
  document.getElementById("date-playback-feed")?.removeAttribute("hidden");
  if (!advanceDatePlayback(datePlaybackDirection)) {
    pauseDatePlayback(datePlaybackDirection > 0 ? "End of timeline reached" : "Start of timeline reached");
    return;
  }
  scheduleDatePlaybackTick();
}

function manuallyAdvanceDatePlayback(direction) {
  if (datePlaybackDirection !== 0 || !datePlaybackAdvancedEnabled) return;
  document.getElementById("date-playback-feed")?.removeAttribute("hidden");
  if (advanceDatePlayback(direction)) {
    setDatePlaybackStatus(direction > 0 ? "Advanced one step" : "Moved back one step");
  } else {
    setDatePlaybackStatus(direction > 0 ? "End of timeline reached" : "Start of timeline reached");
  }
}

function moveDatePlaybackBoundary(boundary) {
  if (datePlaybackDirection !== 0 || !datePlaybackAdvancedEnabled || !allTimestamps.length) return;
  const previousRange = currentRange.map(Number);
  const step = getDatePlaybackStepMilliseconds();
  const nextRange = [...previousRange];
  if (boundary === "start") {
    nextRange[0] = Math.min(previousRange[1], previousRange[0] + step);
  } else if (boundary === "end") {
    nextRange[1] = Math.max(previousRange[0], previousRange[1] - step);
  } else {
    return;
  }
  if (nextRange[0] === previousRange[0] && nextRange[1] === previousRange[1]) return;
  setDatePlaybackRange(nextRange);
  renderDatePlaybackFeed(getTransactionsVisibleInDateRange(nextRange), boundary === "start" ? 1 : -1, nextRange);
  setDatePlaybackStatus(boundary === "start" ? "Lower bound advanced one step" : "Upper bound moved back one step");
  updateDatePlaybackUi();
}

function initializeDatePlaybackControls() {
  const enabled = document.getElementById("date-playback-enabled");
  const settings = document.getElementById("date-playback-settings");
  const primaryControls = document.getElementById("date-playback-primary-controls");
  const feed = document.getElementById("date-playback-feed");
  const feedList = document.getElementById("date-playback-feed-list");
  const collapse = document.getElementById("date-playback-collapse");
  if (!enabled || !settings || enabled.dataset.bound === "true") return;
  initializeDatePlaybackFeedResize();

  feedList?.addEventListener("scroll", () => {
    datePlaybackFeedPinnedTop = feedList.scrollTop <= 2;
  }, { passive: true });

  const storedSettings = getStoredDatePlaybackSettings();
  const stepValue = document.getElementById("date-playback-step-value");
  const stepUnit = document.getElementById("date-playback-step-unit");
  const cadence = document.getElementById("date-playback-cadence");
  const highlightDuration = document.getElementById("date-playback-highlight-duration");
  const rangeMode = document.getElementById("date-playback-range-mode");
  const liveView = document.getElementById("date-playback-live-view");
  const liveAutoLayout = document.getElementById("date-playback-live-auto-layout");
  const liveAutoLayoutToggle = liveAutoLayout?.closest(".date-playback-live-layout-toggle");
  const sortToggle = document.getElementById("date-playback-sort-toggle");
  const sortPanel = document.getElementById("date-playback-sort-panel");
  if (stepValue && Number(storedSettings.stepValue) >= 1) stepValue.value = String(storedSettings.stepValue);
  if (stepUnit && ["days", "hours", "minutes", "seconds"].includes(storedSettings.stepUnit)) stepUnit.value = storedSettings.stepUnit;
  if (cadence && Number(storedSettings.cadence) >= 0.1) cadence.value = String(storedSettings.cadence);
  if (highlightDuration) {
    highlightDuration.value = String(Number(storedSettings.highlightDuration) >= 0.1
      ? storedSettings.highlightDuration
      : DATE_PLAYBACK_DEFAULT_HIGHLIGHT_DURATION_SECONDS);
  }
  if (rangeMode) rangeMode.value = ["window", "cumulative"].includes(storedSettings.rangeMode)
    ? storedSettings.rangeMode
    : "cumulative";
  if (liveView) liveView.checked = storedSettings.liveView === true;
  if (liveAutoLayout) liveAutoLayout.checked = storedSettings.liveAutoLayout !== false;
  datePlaybackSortRules = normalizeDatePlaybackSortRules(storedSettings.sortRules);
  renderDatePlaybackSortRules();
  enabled.checked = storedSettings.enabled === true;
  datePlaybackAdvancedEnabled = enabled.checked;
  if (collapse) collapse.setAttribute("aria-expanded", storedSettings.collapsed === true ? "false" : "true");
  const syncSettingsVisibility = () => {
    const collapsed = collapse?.getAttribute("aria-expanded") === "false";
    settings.hidden = !datePlaybackAdvancedEnabled || collapsed;
    if (primaryControls) primaryControls.hidden = !datePlaybackAdvancedEnabled;
    if (collapse) {
      collapse.disabled = !datePlaybackAdvancedEnabled;
      collapse.title = collapsed ? "Expand advanced playback" : "Collapse advanced playback";
    }
    requestAnimationFrame(syncDateSlicerWithNodePanel);
  };
  const syncLiveAutoLayoutVisibility = () => {
    if (liveAutoLayoutToggle) liveAutoLayoutToggle.hidden = liveView?.checked !== true;
  };
  syncSettingsVisibility();
  syncLiveAutoLayoutVisibility();

  enabled.addEventListener("change", () => {
    datePlaybackAdvancedEnabled = enabled.checked;
    syncSettingsVisibility();
    pauseDatePlayback();
    clearDatePlaybackFocus();
    if (!datePlaybackAdvancedEnabled && feed) feed.hidden = true;
    if (!datePlaybackAdvancedEnabled) clearLiveViewQueue();
    updateDateSliderStep();
    applyDateFilter();
    saveDatePlaybackSettings();
  });
  collapse?.addEventListener("click", () => {
    if (!datePlaybackAdvancedEnabled) return;
    collapse.setAttribute("aria-expanded", collapse.getAttribute("aria-expanded") === "false" ? "true" : "false");
    syncSettingsVisibility();
    saveDatePlaybackSettings();
    preserveDatePlaybackDuringPanelToggle();
  });
  sortToggle?.addEventListener("click", () => {
    const willOpen = sortPanel?.hidden !== false;
    if (sortPanel) sortPanel.hidden = !willOpen;
    feed?.classList.toggle("sorting", willOpen);
    sortToggle.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) renderDatePlaybackSortRules();
    requestAnimationFrame(syncDateSlicerWithNodePanel);
  });
  document.getElementById("date-playback-sort-add")?.addEventListener("click", () => {
    const kind = document.getElementById("date-playback-sort-kind")?.value;
    const direction = document.getElementById("date-playback-sort-direction")?.value === "desc" ? "desc" : "asc";
    if (!DATE_PLAYBACK_SORT_LABELS[kind]) return;
    const existingRule = datePlaybackSortRules.find(rule => rule.kind === kind);
    if (existingRule) existingRule.direction = direction;
    else datePlaybackSortRules.push({ kind, direction });
    saveDatePlaybackSettings();
    renderDatePlaybackSortRules();
    rerenderDatePlaybackFeedWithSort();
  });
  document.getElementById("date-playback-sort-clear")?.addEventListener("click", () => {
    datePlaybackSortRules = [];
    saveDatePlaybackSettings();
    renderDatePlaybackSortRules();
    rerenderDatePlaybackFeedWithSort();
  });
  document.getElementById("date-playback-reverse")?.addEventListener("click", () => startDatePlayback(-1));
  document.getElementById("date-playback-pause")?.addEventListener("click", () => pauseDatePlayback());
  document.getElementById("date-playback-forward")?.addEventListener("click", () => startDatePlayback(1));
  document.getElementById("date-playback-step-backward")?.addEventListener("click", () => manuallyAdvanceDatePlayback(-1));
  document.getElementById("date-playback-step-forward")?.addEventListener("click", () => manuallyAdvanceDatePlayback(1));
  document.getElementById("date-playback-trim-start")?.addEventListener("click", () => moveDatePlaybackBoundary("start"));
  document.getElementById("date-playback-trim-end")?.addEventListener("click", () => moveDatePlaybackBoundary("end"));
  document.getElementById("date-playback-clear-focus")?.addEventListener("click", () => clearDatePlaybackFocus());
  document.getElementById("date-playback-reset-feed")?.addEventListener("click", () => resetDatePlaybackFeed());
  document.getElementById("date-playback-close-feed")?.addEventListener("click", () => {
    pauseDatePlayback();
    clearDatePlaybackFocus();
    if (feed) feed.hidden = true;
  });
  ["date-playback-step-value", "date-playback-step-unit", "date-playback-cadence", "date-playback-highlight-duration", "date-playback-range-mode"].forEach(id => {
    document.getElementById(id)?.addEventListener("change", () => {
      if (datePlaybackDirection) pauseDatePlayback("Settings changed — press play to resume");
      if (["date-playback-step-value", "date-playback-step-unit"].includes(id)) {
        updateDateSliderStep();
        refreshDateHistogramScale();
      }
      saveDatePlaybackSettings();
    });
  });
  liveView?.addEventListener("change", () => {
    syncLiveAutoLayoutVisibility();
    saveDatePlaybackSettings();
    if (!liveView.checked) clearLiveViewQueue();
  });
  liveAutoLayout?.addEventListener("change", saveDatePlaybackSettings);
  document.querySelectorAll("[data-number-target]").forEach(button => {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.numberTarget);
      if (!input) return;
      const decimals = String(input.step).split(".")[1]?.length || 0;
      const nextValue = Math.max(Number(input.min) || 0, Number(input.value || 0) + Number(button.dataset.numberDelta || 0));
      input.value = nextValue.toFixed(decimals);
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });
  window.addEventListener("resize", () => {
    syncDateSlicerWithNodePanel();
  });
  enabled.dataset.bound = "true";
}

function isLiveViewEnabled() {
  return datePlaybackAdvancedEnabled &&
    document.getElementById("date-playback-live-view")?.checked === true;
}

function isLiveViewAutoLayoutEnabled() {
  return isLiveViewEnabled() &&
    document.getElementById("date-playback-live-auto-layout")?.checked !== false;
}

function clearLiveViewQueue() {
  if (liveViewQueueTimer) clearTimeout(liveViewQueueTimer);
  liveViewQueueTimer = null;
  liveViewQueue.length = 0;
  liveViewQueuedAddresses.clear();
}

function parseLiveViewNotificationTimestamp(notification) {
  const candidates = [
    notification?.transaction_timestamp,
    notification?.transactionTimestamp,
    notification?.transaction_date,
    notification?.transactionDate,
    notification?.blockTime,
    notification?.timestamp,
    notification?.date,
    String(notification?.message_id || "").split("-")[0]
  ];
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined || candidate === "") continue;
    const numeric = Number(candidate);
    if (Number.isFinite(numeric)) {
      const milliseconds = numeric < 1e12 ? numeric * 1000 : numeric;
      if (Number.isFinite(new Date(milliseconds).getTime())) return milliseconds;
    }
    const parsed = Date.parse(String(candidate));
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function getUtcDayRange(timestamp) {
  const date = new Date(timestamp);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return [start, start + DAY_IN_MILLISECONDS - 1];
}

function scheduleLiveViewQueue() {
  if (liveViewProcessing || liveViewQueueTimer || !liveViewQueue.length || !isLiveViewEnabled()) return;
  const nextReadyAt = Math.min(...liveViewQueue.map(item => item.readyAt));
  liveViewQueueTimer = setTimeout(processLiveViewQueue, Math.max(0, nextReadyAt - Date.now()));
}

function getLiveViewNotificationAddresses(notification) {
  const chain = String(notification?.chain || notification?.blockchain || "").toLowerCase();
  if (!chain) return { chain: "", addresses: [] };
  const addresses = [notification?.sender, notification?.receiver]
    .map(address => typeof address === "string" ? normalizeAddressForChain(address.trim(), chain) : "")
    .filter(Boolean);
  return { chain, addresses: [...new Set(addresses)] };
}

function queueLiveViewNotification(notification) {
  if (!isLiveViewEnabled() || !graph) return;
  const messageId = String(notification?.message_id || "");
  if (messageId && liveViewHandledMessages.has(messageId)) return;

  const { chain, addresses } = getLiveViewNotificationAddresses(notification);
  if (!chain || addresses.length === 0 || !addresses.some(address => graph.hasNode(address))) return;
  const transactionTimestamp = parseLiveViewNotificationTimestamp(notification);
  const readyAt = Date.now() + LIVE_VIEW_INITIAL_DELAY_MS;
  if (messageId) {
    liveViewHandledMessages.add(messageId);
    if (liveViewHandledMessages.size > 500) {
      liveViewHandledMessages.delete(liveViewHandledMessages.values().next().value);
    }
  }

  addresses.forEach(address => {
    const queueKey = `${chain}:${address}`;
    if (liveViewQueuedAddresses.has(queueKey)) return;
    liveViewQueuedAddresses.add(queueKey);
    liveViewQueue.push({ chain, address, queueKey, messageId, transactionTimestamp, readyAt });
  });

  setDatePlaybackStatus(`Live View queued ${addresses.length} address${addresses.length === 1 ? "" : "es"} — refresh in 3 minutes`);
  scheduleLiveViewQueue();
}

async function processLiveViewQueue() {
  liveViewQueueTimer = null;
  if (liveViewProcessing || !isLiveViewEnabled()) return;
  liveViewQueue.sort((left, right) => left.readyAt - right.readyAt);
  if (liveViewQueue[0]?.readyAt > Date.now()) {
    scheduleLiveViewQueue();
    return;
  }
  liveViewProcessing = true;
  try {
    while (liveViewQueue.length && liveViewQueue[0].readyAt <= Date.now() && isLiveViewEnabled()) {
      const item = liveViewQueue.shift();
      liveViewQueuedAddresses.delete(item.queueKey);
      setDatePlaybackStatus(`Live View refreshing ${item.address.slice(0, 7)}… on ${item.chain}`);
      try {
        await fetchLiveViewAddress(item.address, item.chain, item.messageId, item.transactionTimestamp);
      } catch (error) {
        console.warn("Live View refresh failed:", error);
      }
      if (liveViewQueue.length) await new Promise(resolve => setTimeout(resolve, LIVE_VIEW_BETWEEN_FETCHES_MS));
    }
  } finally {
    liveViewProcessing = false;
    if (isLiveViewEnabled()) {
      setDatePlaybackStatus(liveViewQueue.length ? "Live View refresh queued" : "Live View active — waiting for notifications");
      scheduleLiveViewQueue();
    }
  }
}

async function fetchLiveViewAddress(address, chain, messageId = "", transactionTimestamp = Date.now()) {
  if (!graph || !renderer) return;
  const previousState = {
    baseKey: BASE_KEY,
    firstLimit: FIRST_ITERATION_LIMIT,
    limit: LIMIT,
    fetchStart: FETCH_START_TIMESTAMP,
    fetchEnd: FETCH_END_TIMESTAMP,
    cancelled: cancelRequested
  };
  const previousNodes = new Set(graph.nodes());
  const previousEdges = new Set(graph.edges());
  try {
    BASE_KEY = address;
    // EVM adapters split the requested total between transfer categories.
    FIRST_ITERATION_LIMIT = isEvmChain(chain) ? LIVE_VIEW_FETCH_LIMIT * 2 : LIVE_VIEW_FETCH_LIMIT;
    LIMIT = 0;
    [FETCH_START_TIMESTAMP, FETCH_END_TIMESTAMP] = getUtcDayRange(transactionTimestamp);
    cancelRequested = false;
    const signature = `live:${messageId || Date.now()}:${chain}:${address}`;
    await buildGraphRecursively(address, 0, 0, chain, signature);
  } finally {
    BASE_KEY = previousState.baseKey;
    FIRST_ITERATION_LIMIT = previousState.firstLimit;
    LIMIT = previousState.limit;
    FETCH_START_TIMESTAMP = previousState.fetchStart;
    FETCH_END_TIMESTAMP = previousState.fetchEnd;
    cancelRequested = previousState.cancelled;
  }

  const newNodes = graph.nodes().filter(node => !previousNodes.has(node));
  const newEdges = graph.edges().filter(edge => !previousEdges.has(edge));
  if (!newNodes.length && !newEdges.length) return;
  applyNodeSizesByDegree();
  rebuildTransactionsByNeighbor();
  setupReducers();
  refreshDateSlicerAfterLiveUpdate(newEdges);
  highlightLiveViewAdditions(newNodes, newEdges);
  renderer.refresh();
  runLiveViewLayoutIfIdle();
}

function highlightLiveViewAdditions(nodes = [], edges = []) {
  edges.filter(edge => graph?.hasEdge(edge)).forEach(edge => {
    startDatePlaybackFlash(edge);
    startDatePlaybackNodeFlash(graph.source(edge));
    startDatePlaybackNodeFlash(graph.target(edge));
  });
  nodes.filter(node => graph?.hasNode(node)).forEach(startDatePlaybackNodeFlash);
}

function runLiveViewLayoutIfIdle() {
  if (!isLiveViewAutoLayoutEnabled() || isLayoutRunning || !graph?.order) return false;
  // Live View must honor the complete active layout configuration, including
  // the user-selected iteration count, rather than an automatic short profile.
  animateLayout(null, "initial");
  return true;
}

function refreshDateSlicerAfterLiveUpdate(newEdges = []) {
  if (!graph?.edges) return;
  const timestamps = graph.edges().map(edge => getTransactionTimestampMs(graph.getEdgeAttributes(edge)))
    .filter(timestamp => timestamp !== null).sort((left, right) => left - right);
  const slider = document.getElementById("slicer-range");
  if (!timestamps.length) {
    allTimestamps = [];
    currentRange = [0, 0];
    dateHistogramBins = [];
    datePlaybackFocusedEdges.clear();
    timelineMultiSelectedNodes.clear();
    pauseDatePlayback("No dated transactions");
    resetDatePlaybackFeed("No transactions in the current graph");
    if (histogramChart) {
      histogramChart.data.labels = [];
      histogramChart.data.datasets[0].data = [];
      histogramChart.update("none");
    }
    slider?.noUiSlider?.disable?.();
    const startLabel = document.getElementById("slicer-start-label");
    const endLabel = document.getElementById("slicer-end-label");
    if (startLabel) startLabel.textContent = "From: --";
    if (endLabel) endLabel.textContent = "To: --";
    const shiftControl = document.getElementById("date-window-shift");
    if (shiftControl) shiftControl.disabled = true;
    updateDatePlaybackBoundaryButtons();
    renderer?.refresh?.();
    return;
  }
  if (!slider?.noUiSlider) {
    setupDateSlicer();
    return;
  }

  const newMin = timestamps[0];
  const newMax = timestamps[timestamps.length - 1];
  const previousRange = currentRange.map(Number);
  const liveTimestamps = newEdges
    .filter(edge => graph.hasEdge(edge))
    .map(edge => getTransactionTimestampMs(graph.getEdgeAttributes(edge)))
    .filter(timestamp => timestamp !== null);
  const rangeMode = document.getElementById("date-playback-range-mode")?.value || "cumulative";
  let nextRange = [Math.max(newMin, previousRange[0]), Math.min(newMax, previousRange[1])];
  if (liveTimestamps.length) {
    const liveMin = Math.min(...liveTimestamps);
    const liveMax = Math.max(...liveTimestamps);
    if (rangeMode === "window") {
      const span = Math.max(0, previousRange[1] - previousRange[0], liveMax - liveMin);
      if (liveMax > previousRange[1]) nextRange = [Math.max(newMin, liveMax - span), liveMax];
      else if (liveMin < previousRange[0]) nextRange = [liveMin, Math.min(newMax, liveMin + span)];
    } else {
      nextRange = [Math.min(previousRange[0], liveMin), Math.max(previousRange[1], liveMax)];
    }
  }
  if (!Number.isFinite(previousRange[0]) || !Number.isFinite(previousRange[1])) nextRange = [newMin, newMax];
  nextRange = [Math.max(newMin, nextRange[0]), Math.min(newMax, nextRange[1])];
  if (nextRange[0] > nextRange[1]) {
    nextRange = previousRange[0] > newMax ? [newMax, newMax] : [newMin, newMin];
  }
  allTimestamps = timestamps;

  const sliderMaximum = newMax > newMin
    ? newMax
    : newMin + (datePlaybackAdvancedEnabled ? getDatePlaybackStepMilliseconds() : DAY_IN_MILLISECONDS);
  slider.noUiSlider.updateOptions({ range: { min: newMin, max: sliderMaximum } }, false);
  slider.noUiSlider.enable?.();
  setDatePlaybackRange(nextRange);

  applyDateFilter();
  if (datePlaybackAdvancedEnabled && !document.getElementById("date-playback-feed")?.hidden) {
    const visibleEdges = getTransactionsVisibleInDateRange(currentRange);
    const visibleNewEdges = newEdges.filter(edge => visibleEdges.includes(edge));
    renderDatePlaybackFeed(visibleEdges, datePlaybackDirection || 1, currentRange, visibleNewEdges);
  }
  configureDateWindowShiftControl(currentRange);
}

function refreshDateSlicerAfterGraphMutation() {
  refreshDateSlicerAfterLiveUpdate([]);
}

let nodePanelViewportSyncFrame = 0;
let nodePanelViewportSyncTimers = [];

function syncNodePanelViewportHeight() {
  const nodePanel = document.getElementById("side-panel");
  const nodeDetails = document.getElementById("node-details");
  if (!nodePanel || !nodeDetails) return;

  const viewportHeight = Math.round(window.visualViewport?.height || window.innerHeight || 0);
  if (viewportHeight <= 0) return;

  const previousScrollTop = nodeDetails.scrollTop;
  const previousMaxScroll = Math.max(0, nodeDetails.scrollHeight - nodeDetails.clientHeight);
  const wasAtBottom = previousMaxScroll - previousScrollTop <= 8;
  nodePanel.style.setProperty("--node-panel-viewport-height", `${viewportHeight}px`);

  // Reading the new dimensions commits the flex layout before restoring the
  // scroll position. This matters when returning from an external explorer:
  // some mobile browsers update the visual viewport without a window resize.
  void nodePanel.offsetHeight;
  const nextMaxScroll = Math.max(0, nodeDetails.scrollHeight - nodeDetails.clientHeight);
  nodeDetails.scrollTop = wasAtBottom ? nextMaxScroll : Math.min(previousScrollTop, nextMaxScroll);
  syncDateSlicerWithNodePanel();
}

function scheduleNodePanelViewportSync({ followViewportSettling = false } = {}) {
  if (nodePanelViewportSyncFrame) cancelAnimationFrame(nodePanelViewportSyncFrame);
  nodePanelViewportSyncFrame = requestAnimationFrame(() => {
    nodePanelViewportSyncFrame = 0;
    syncNodePanelViewportHeight();
  });

  if (followViewportSettling) {
    nodePanelViewportSyncTimers.forEach(clearTimeout);
    nodePanelViewportSyncTimers = [100, 350].map(delay =>
      setTimeout(syncNodePanelViewportHeight, delay)
    );
  }
}

function setNodePanelOpen(open, { restoreFocus = false } = {}) {
  const nodePanel = document.getElementById("side-panel");
  if (!nodePanel) return;
  const isOpen = Boolean(open);
  nodePanel.style.removeProperty("display");
  nodePanel.classList.toggle("open", isOpen);
  nodePanel.setAttribute("aria-hidden", String(!isOpen));
  document.body.classList.toggle("node-panel-open", isOpen);
  if (isOpen) scheduleNodePanelViewportSync();
  syncDateSlicerWithNodePanel();
  if (restoreFocus && !isOpen) {
    document.getElementById("sigma-container")?.focus({ preventScroll: true });
  }
}

function initializeNodePanelResize() {
  const nodePanel = document.getElementById("side-panel");
  const resizeHandle = document.getElementById("node-panel-resize-handle");
  if (!nodePanel || !resizeHandle) return;

  const clampWidth = width => Math.min(Math.max(width, 360), Math.max(360, window.innerWidth - 240));
  const applyWidth = width => {
    if (window.innerWidth <= 768) {
      nodePanel.style.removeProperty("width");
      return;
    }
    nodePanel.style.width = `${clampWidth(width)}px`;
    syncDateSlicerWithNodePanel();
  };

  resizeHandle.addEventListener("pointerdown", event => {
    if (window.innerWidth <= 768) return;
    event.preventDefault();
    resizeHandle.setPointerCapture(event.pointerId);
    document.body.classList.add("node-panel-resizing");
  });

  resizeHandle.addEventListener("pointermove", event => {
    if (!resizeHandle.hasPointerCapture(event.pointerId)) return;
    applyWidth(window.innerWidth - event.clientX);
  });

  const finishResize = event => {
    if (resizeHandle.hasPointerCapture(event.pointerId)) resizeHandle.releasePointerCapture(event.pointerId);
    document.body.classList.remove("node-panel-resizing");
  };
  resizeHandle.addEventListener("pointerup", finishResize);
  resizeHandle.addEventListener("pointercancel", finishResize);
  resizeHandle.addEventListener("dblclick", () => {
    nodePanel.style.removeProperty("width");
    syncDateSlicerWithNodePanel();
  });
  window.addEventListener("resize", () => {
    if (window.innerWidth <= 768) nodePanel.style.removeProperty("width");
    else if (nodePanel.style.width) applyWidth(nodePanel.getBoundingClientRect().width);
    syncDateSlicerWithNodePanel();
    scheduleNodePanelViewportSync();
  });
}

async function copyNodeKey(key, button) {
  try {
    await navigator.clipboard.writeText(key);
  } catch (_error) {
    const input = document.createElement("textarea");
    input.value = key;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    document.execCommand("copy");
    input.remove();
  }

  if (!button) return;
  const originalLabel = button.getAttribute("aria-label") || "Copy address";
  button.classList.add("copied");
  button.setAttribute("aria-label", "Address copied");
  button.setAttribute("title", "Address copied");
  const status = button.querySelector("span");
  if (status) status.textContent = "Copied";
  setTimeout(() => {
    if (!button.isConnected) return;
    button.classList.remove("copied");
    button.setAttribute("aria-label", originalLabel);
    button.setAttribute("title", originalLabel);
    if (status) status.textContent = "Copy";
  }, 1600);
}
let layoutBtn;
let toggleTokenBtn;
let arrow;
let tokenSection;
let sigmaContainer;
let controls;
let fullscreenBtn;
let donateBtn;
let exitFullscreenBtn;
let slicer;
let extraTokens = {}; // New loaded tokens
let auroProvider = null;
let zoomSlider;    // no const/var inside DOMContentLoaded
let rotateSlider;
let cameraControlsBound = false;
const cameraControlBoundCameras = new WeakSet();
let syncingCameraControls = false;
let recenterAfterLayout = false;
const NODE_TRANSACTION_SORT_STORAGE_KEY = "minagraph-node-transaction-sort";
let nodeTransactionSort = loadNodeTransactionSort();
let lastTechnicalDiagnostics = null;
let reloadAfterServiceWorkerActivation = false;
let sigmaWebGlContextLosses = 0;
let sigmaWebGlLossIncidents = 0;
let sigmaWebGlRecoveries = 0;
let sigmaRecoveryTimer = null;
let sigmaRecoveryInProgress = false;
let rotatePositionRun = 0;
let pinchReference = null;
let lastGraphTouchAt = 0;
let graphTouchTapCandidate = null;
let lastQualifiedGraphTouchTapAt = 0;
let suppressFullscreenUiRevealUntil = 0;
const interactionInitializedRenderers = new WeakSet();

function bindStablePinchReference(container) {
  if (!container || container.dataset.minagraphPinchReference === "true") return;
  container.dataset.minagraphPinchReference = "true";

  container.addEventListener("pointerdown", event => {
    if (isFullscreen && fullscreenUiVisible) {
      // Once the temporary fullscreen interface is visible, any new pointer
      // interaction on the graph hides it immediately. Do not
      // let the click generated by this same gesture reveal it again.
      suppressFullscreenUiRevealUntil = Date.now() + 800;
      lastQualifiedGraphTouchTapAt = 0;
      setFullscreenUiVisible(false);
    }
    if (event.pointerType !== "touch") return;
    lastGraphTouchAt = Date.now();
    if (!event.isPrimary || graphTouchTapCandidate) {
      graphTouchTapCandidate = null;
      return;
    }
    graphTouchTapCandidate = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startedAt: Date.now(),
      moved: false
    };
  }, { passive: true, capture: true });

  container.addEventListener("pointermove", event => {
    const candidate = graphTouchTapCandidate;
    if (!candidate || candidate.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) > 10) {
      candidate.moved = true;
    }
  }, { passive: true, capture: true });

  container.addEventListener("pointerup", event => {
    const candidate = graphTouchTapCandidate;
    graphTouchTapCandidate = null;
    if (!candidate || candidate.id !== event.pointerId || candidate.moved) return;
    if (Date.now() - candidate.startedAt <= 450) lastQualifiedGraphTouchTapAt = Date.now();
  }, { passive: true, capture: true });

  container.addEventListener("pointercancel", () => {
    graphTouchTapCandidate = null;
  }, { passive: true, capture: true });

  container.addEventListener("touchstart", event => {
    lastGraphTouchAt = Date.now();
    if (event.touches.length > 1) graphTouchTapCandidate = null;
    if (event.touches.length < 2 || !renderer || !graph?.order) return;
    const gestureRenderer = renderer;

    // downNode is emitted during the same touchstart and may release the BBox
    // used by node dragging. Freeze the final state just after that dispatch,
    // before the browser can deliver the first touchmove of the pinch.
    queueMicrotask(() => {
      if (renderer !== gestureRenderer || pinchReference) return;
      const previousBBox = gestureRenderer.getCustomBBox();
      const gestureBBox = previousBBox || gestureRenderer.getBBox();
      gestureRenderer.setCustomBBox(gestureBBox);
      pinchReference = { renderer: gestureRenderer, previousBBox };
    });
  }, { passive: true, capture: true });

  const releasePinchReference = event => {
    // Sigma continues the gesture as a one-finger pan after the first finger is
    // lifted. Retain the same reference until the complete gesture has ended.
    if (event.touches?.length || !pinchReference) return;
    const reference = pinchReference;
    pinchReference = null;
    if (renderer !== reference.renderer) return;
    reference.renderer.setCustomBBox(reference.previousBBox || null);
    reference.renderer.refresh();
  };

  document.addEventListener("touchend", releasePinchReference, { passive: true });
  document.addEventListener("touchcancel", releasePinchReference, { passive: true });
}

function positionRotateSlider() {
  if (!rotateSlider || !sigmaContainer) return;

  const graphBounds = sigmaContainer.getBoundingClientRect();
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const visibleLeft = Math.max(0, graphBounds.left);
  const visibleRight = Math.min(viewportWidth, graphBounds.right);
  const visibleTop = Math.max(0, graphBounds.top);
  const visibleBottom = Math.min(viewportHeight, graphBounds.bottom);
  const visibleWidth = Math.max(0, visibleRight - visibleLeft);
  const visibleHeight = Math.max(0, visibleBottom - visibleTop);

  if (!visibleWidth || !visibleHeight) return;

  const edgeOffset = window.innerWidth <= 768
    ? 5
    : 8;
  const width = Math.min(300, Math.max(180, visibleWidth * 0.52));
  const sliderCenterX = visibleLeft + visibleWidth / 2;
  let sliderCenterY = visibleBottom - edgeOffset;
  const dateSlicer = document.getElementById("date-slicer-container");

  if (zoomSlider) {
    if (window.innerWidth <= 768) {
      const timeline = document.getElementById("date-playback-feed");
      const timelineBounds = timeline && !timeline.hidden
        ? timeline.getBoundingClientRect()
        : null;
      const slicerBounds = dateSlicer && getComputedStyle(dateSlicer).display !== "none"
        ? dateSlicer.getBoundingClientRect()
        : null;
      const zoomGap = 5;
      const zoomTopLimit = Math.max(
        visibleTop + zoomGap,
        timelineBounds?.height ? timelineBounds.bottom + zoomGap : visibleTop + zoomGap
      );
      const zoomBottomLimit = Math.min(
        visibleBottom - zoomGap,
        slicerBounds?.height ? slicerBounds.top - zoomGap : visibleBottom - zoomGap
      );
      const availableZoomHeight = Math.max(0, zoomBottomLimit - zoomTopLimit);
      const zoomHeight = Math.min(230, availableZoomHeight);
      zoomSlider.style.height = `${zoomHeight}px`;
      zoomSlider.style.top = `${zoomTopLimit + Math.max(0, (availableZoomHeight - zoomHeight) / 2)}px`;
      zoomSlider.style.transform = "none";
      zoomSlider.style.visibility = zoomHeight >= 80 ? "visible" : "hidden";
    } else {
      zoomSlider.style.removeProperty("height");
      zoomSlider.style.removeProperty("top");
      zoomSlider.style.removeProperty("transform");
      zoomSlider.style.removeProperty("visibility");
    }
  }

  if (dateSlicer && getComputedStyle(dateSlicer).display !== "none") {
    const slicerBounds = dateSlicer.getBoundingClientRect();
    const overlapsHorizontally =
      sliderCenterX + width / 2 > slicerBounds.left &&
      sliderCenterX - width / 2 < slicerBounds.right;

    if (overlapsHorizontally && slicerBounds.bottom < visibleBottom) {
      const sliderHandleRadius = 9;
      const slicerGap = 14;
      sliderCenterY = Math.max(
        sliderCenterY,
        Math.min(visibleBottom - sliderHandleRadius, slicerBounds.bottom + slicerGap + sliderHandleRadius)
      );
    }
  }

  const bottom = Math.max(0, viewportHeight - sliderCenterY);

  rotateSlider.style.left = `${sliderCenterX}px`;
  rotateSlider.style.bottom = `${bottom}px`;
  rotateSlider.style.width = `${width}px`;
}

function scheduleRotateSliderPosition() {
  const currentRun = ++rotatePositionRun;
  const startedAt = performance.now();
  let previousGeometry = "";
  let stableFrames = 0;

  const settlePosition = () => {
    if (currentRun !== rotatePositionRun) return;

    positionRotateSlider();

    const graphBounds = sigmaContainer?.getBoundingClientRect();
    const slicerBounds = document.getElementById("date-slicer-container")?.getBoundingClientRect();
    const timelineBounds = document.getElementById("date-playback-feed")?.getBoundingClientRect();
    const geometry = [
      window.innerWidth,
      window.innerHeight,
      window.visualViewport?.width,
      window.visualViewport?.height,
      document.body.classList.contains("mobile-mode"),
      graphBounds?.left,
      graphBounds?.top,
      graphBounds?.right,
      graphBounds?.bottom,
      slicerBounds?.left,
      slicerBounds?.top,
      slicerBounds?.right,
      slicerBounds?.bottom,
      timelineBounds?.top,
      timelineBounds?.right,
      timelineBounds?.bottom,
      timelineBounds?.left
    ].map(value => typeof value === "number" ? Math.round(value) : value).join("|");

    stableFrames = geometry === previousGeometry ? stableFrames + 1 : 0;
    previousGeometry = geometry;

    const elapsed = performance.now() - startedAt;
    if (elapsed < 900 || stableFrames < 4) {
      requestAnimationFrame(settlePosition);
    }
  };

  requestAnimationFrame(settlePosition);
}
let sigmaRecoveryIncidentActive = false;
let sigmaRecoverySnapshot = null;
let sigmaRecoveryLastError = 'None';
const sigmaLostCanvases = new Set();

function rebuildSigmaRendererAfterContextLoss() {
  sigmaRecoveryTimer = null;
  if (sigmaRecoveryInProgress || (!renderer && !sigmaRecoverySnapshot) || !graph) return;

  if (renderer) {
    const contexts = Object.values(renderer.webGLContexts || {});
    if (contexts.some(context => context?.isContextLost?.())) {
      waitForSigmaWebGlRestoration();
      return;
    }
  }
  sigmaRecoveryInProgress = true;

  if (renderer) {
    const failedRenderer = renderer;
    sigmaRecoverySnapshot = {
      container: failedRenderer.getContainer(),
      settings: failedRenderer.getSettings(),
      cameraState: failedRenderer.getCamera().getState(),
      customBBox: failedRenderer.getCustomBBox()
    };

    try {
      // Sigma 2.4 explicitly invokes WEBGL_lose_context from killLayer. During
      // recovery that would reset the GPU again just before creating the new
      // renderer. The restored contexts can be released normally instead.
      failedRenderer.webGLContexts = {};
      failedRenderer.kill();
    } catch (error) {
      console.warn('[Sigma] Failed renderer could not be fully released:', error);
    }
    renderer = null;
  }

  const { container, settings, cameraState, customBBox } = sigmaRecoverySnapshot;

  try {
    container.replaceChildren();
    renderer = new Sigma(graph, container, settings);
    syncAdaptiveViewportContext();
    if (customBBox) renderer.setCustomBBox(customBBox);
    renderer.getCamera().setState(cameraState);
    bindSigmaRenderingRecovery();
    setupInteractions();
    syncCameraControlsToRenderer();
    renderer.getCamera().setState(cameraState);
    renderer.refresh();
    sigmaWebGlRecoveries += 1;
    sigmaRecoveryIncidentActive = false;
    sigmaRecoverySnapshot = null;
    sigmaRecoveryLastError = 'None';
    sigmaLostCanvases.clear();
    console.info('[Sigma] Renderer and WebGL resources rebuilt successfully.');
  } catch (error) {
    renderer = null;
    sigmaRecoveryLastError = error?.stack || error?.message || String(error);
    console.error('[Sigma] Unable to rebuild renderer after WebGL context loss:', error);
    clearTimeout(sigmaRecoveryTimer);
    sigmaRecoveryTimer = setTimeout(rebuildSigmaRendererAfterContextLoss, 1500);
  } finally {
    sigmaRecoveryInProgress = false;
  }
}

function scheduleSigmaRendererRecovery(delay = 100) {
  if (sigmaRecoveryInProgress) return;
  clearTimeout(sigmaRecoveryTimer);
  sigmaRecoveryTimer = setTimeout(rebuildSigmaRendererAfterContextLoss, delay);
}

function waitForSigmaWebGlRestoration() {
  if (sigmaRecoveryInProgress) return;
  clearTimeout(sigmaRecoveryTimer);
  sigmaRecoveryTimer = setTimeout(() => {
    sigmaRecoveryTimer = null;
    const contexts = Object.values(renderer?.webGLContexts || {});
    if (contexts.length && contexts.every(context => !context?.isContextLost?.())) {
      scheduleSigmaRendererRecovery();
    } else {
      waitForSigmaWebGlRestoration();
    }
  }, 500);
}

function bindSigmaRenderingRecovery() {
  if (!renderer?.getCanvases) return;
  Object.values(renderer.getCanvases()).forEach(canvas => {
    if (canvas.dataset.minagraphWebglRecoveryBound === 'true') return;
    canvas.dataset.minagraphWebglRecoveryBound = 'true';
    canvas.addEventListener('webglcontextlost', event => {
      if (sigmaRecoveryInProgress) return;
      event.preventDefault();
      sigmaWebGlContextLosses += 1;
      sigmaLostCanvases.add(canvas);
      if (!sigmaRecoveryIncidentActive) {
        sigmaRecoveryIncidentActive = true;
        sigmaWebGlLossIncidents += 1;
      }
      console.warn('[Sigma] WebGL context lost; waiting for all contexts to be restored.');
      waitForSigmaWebGlRestoration();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      if (sigmaRecoveryInProgress) return;
      sigmaLostCanvases.delete(canvas);
      console.info(`[Sigma] Browser restored a WebGL context; ${sigmaLostCanvases.size} still lost.`);
      if (sigmaLostCanvases.size === 0) scheduleSigmaRendererRecovery();
    });
  });
}

function collectSigmaRenderingDiagnostics() {
  const container = renderer?.getContainer?.() || document.getElementById('sigma-container');
  const canvases = renderer?.getCanvases?.() || {};
  const canvasBuffers = Object.entries(canvases).map(([name, canvas]) =>
    `${name}: ${canvas.width}x${canvas.height} px / ${canvas.clientWidth}x${canvas.clientHeight} CSS`
  );
  const gl = Object.values(renderer?.webGLContexts || {})[0] || null;
  const contextLost = gl?.isContextLost?.() === true;
  const webGlApi = gl
    ? typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext
      ? 'WebGL2'
      : 'WebGL1 compatibility'
    : 'Unavailable';
  const debugInfo = gl?.getExtension('WEBGL_debug_renderer_info');
  const webGlRenderer = contextLost
    ? 'Context lost'
    : debugInfo
    ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
    : gl ? 'Available (renderer hidden)' : 'Unavailable';

  return {
    devicePixelRatio: window.devicePixelRatio || 1,
    visualViewport: window.visualViewport
      ? `${Math.round(window.visualViewport.width)}x${Math.round(window.visualViewport.height)}, scale ${window.visualViewport.scale}`
      : 'Unavailable',
    sigmaContainer: container
      ? `${container.clientWidth}x${container.clientHeight} CSS px`
      : 'Unavailable',
    sigmaPixelRatio: renderer?.pixelRatio ?? 'Renderer not initialized',
    sigmaPixelRatioLimit: /Android/i.test(navigator.userAgent) && /Chrome\/|Chromium\/|EdgA\//i.test(navigator.userAgent)
      ? '2 (Android Chromium compatibility)'
      : 'Native device ratio',
    sigmaCanvasBuffers: canvasBuffers.join(' | ') || 'Renderer not initialized',
    webGlApi,
    webGlRenderer,
    webGlLimits: gl && !contextLost
      ? `texture ${gl.getParameter(gl.MAX_TEXTURE_SIZE)}, renderbuffer ${gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)}`
      : contextLost ? 'Context lost' : 'Unavailable',
    webGlContextLosses: sigmaWebGlContextLosses,
    webGlLossIncidents: sigmaWebGlLossIncidents,
    webGlRecoveries: sigmaWebGlRecoveries,
    webGlContextsAwaitingRestore: sigmaLostCanvases.size,
    webGlRecoveryError: sigmaRecoveryLastError
  };
}

navigator.serviceWorker?.addEventListener('controllerchange', () => {
  if (!reloadAfterServiceWorkerActivation) return;
  reloadAfterServiceWorkerActivation = false;
  window.location.reload();
});

function requestServiceWorkerDiagnostics(worker) {
  if (!worker) return Promise.resolve(null);

  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => resolve(null), 1500);
    channel.port1.onmessage = event => {
      clearTimeout(timeout);
      resolve(event.data || null);
    };
    worker.postMessage({ type: 'get-technical-diagnostics' }, [channel.port2]);
  });
}

async function collectTechnicalDiagnostics() {
  const supportsServiceWorker = 'serviceWorker' in navigator;
  const registration = supportsServiceWorker
    ? await navigator.serviceWorker.getRegistration().catch(() => null)
    : null;
  const worker = navigator.serviceWorker?.controller || registration?.active || null;
  const workerInfo = await requestServiceWorkerDiagnostics(worker);
  const waitingWorkerInfo = await requestServiceWorkerDiagnostics(registration?.waiting || null);
  const subscription = registration?.pushManager
    ? await registration.pushManager.getSubscription().catch(() => null)
    : null;
  const cacheNames = 'caches' in window ? await caches.keys().catch(() => []) : [];
  const maxActions = typeof Notification !== 'undefined' && Number.isInteger(Notification.maxActions)
    ? Notification.maxActions
    : null;
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
  const sigmaDiagnostics = collectSigmaRenderingDiagnostics();

  return {
    appVersion: workerInfo?.cacheName || 'Unavailable',
    availableVersion: waitingWorkerInfo?.cacheName || 'None',
    buildDate: workerInfo?.buildDate || 'Unavailable',
    serviceWorker: !supportsServiceWorker
      ? 'Unsupported'
      : registration?.waiting
        ? 'Update waiting'
        : registration?.installing
          ? 'Installing'
          : registration?.active
            ? 'Active'
            : 'Not registered',
    controlledPage: navigator.serviceWorker?.controller ? 'Yes' : 'No',
    workerScope: registration?.scope || 'Unavailable',
    cachedVersion: workerInfo?.cacheName && cacheNames.includes(workerInfo.cacheName)
      ? 'Present'
      : cacheNames.length
        ? `Other cache: ${cacheNames.join(', ')}`
        : 'No application cache',
    notificationPermission: typeof Notification === 'undefined' ? 'Unsupported' : Notification.permission,
    pushSubscription: !registration?.pushManager ? 'Unsupported' : subscription ? 'Active' : 'Inactive',
    userId: localStorage.getItem('mge_user_id') || 'Not created',
    notificationButtons: maxActions === null
      ? 'Not reported by browser'
      : maxActions > 0
        ? `Supported (maximum ${maxActions})`
        : 'Not supported (maximum 0)',
    displayMode: standalone ? 'Installed PWA' : 'Browser tab',
    network: navigator.onLine ? 'Online' : 'Offline',
    ...sigmaDiagnostics,
    checkedAt: new Date().toLocaleString(),
    userAgent: navigator.userAgent,
    updateReady: Boolean(registration?.waiting)
  };
}

function renderTechnicalDiagnostics(diagnostics) {
  const container = document.getElementById('technical-info-content');
  if (!container) return;

  const rows = [
    ['Application version', diagnostics.appVersion],
    ['Available update', diagnostics.availableVersion],
    ['Build date', diagnostics.buildDate],
    ['Service worker', diagnostics.serviceWorker],
    ['Page controlled', diagnostics.controlledPage],
    ['Worker scope', diagnostics.workerScope],
    ['Offline cache', diagnostics.cachedVersion],
    ['Notification permission', diagnostics.notificationPermission],
    ['Push subscription', diagnostics.pushSubscription],
    ['Notification user ID', diagnostics.userId],
    ['Notification buttons', diagnostics.notificationButtons],
    ['Display mode', diagnostics.displayMode],
    ['Network', diagnostics.network],
    ['Device pixel ratio', diagnostics.devicePixelRatio],
    ['Visual viewport', diagnostics.visualViewport],
    ['Sigma container', diagnostics.sigmaContainer],
    ['Sigma pixel ratio', diagnostics.sigmaPixelRatio],
    ['Sigma pixel ratio limit', diagnostics.sigmaPixelRatioLimit],
    ['Sigma canvas buffers', diagnostics.sigmaCanvasBuffers],
    ['WebGL API', diagnostics.webGlApi],
    ['WebGL renderer', diagnostics.webGlRenderer],
    ['WebGL limits', diagnostics.webGlLimits],
    ['WebGL context losses', diagnostics.webGlContextLosses],
    ['WebGL loss incidents', diagnostics.webGlLossIncidents],
    ['WebGL renderer recoveries', diagnostics.webGlRecoveries],
    ['WebGL contexts awaiting restore', diagnostics.webGlContextsAwaitingRestore],
    ['WebGL recovery error', diagnostics.webGlRecoveryError],
    ['Checked at', diagnostics.checkedAt],
    ['Browser', diagnostics.userAgent]
  ];

  container.replaceChildren();
  rows.forEach(([label, value]) => {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    const normalized = String(value).toLowerCase();
    term.textContent = label;
    description.textContent = value;
    const isWarning = normalized.includes('inactive')
      || normalized.includes('unsupported')
      || normalized.includes('not ')
      || normalized.includes('unavailable')
      || normalized.includes('no application cache');
    const isHealthy = normalized.includes('active')
      || normalized.includes('supported')
      || value === 'Yes'
      || value === 'Online'
      || value === 'Present';
    description.className = isWarning
      ? 'technical-info-value-warning'
      : isHealthy
        ? 'technical-info-value-ok'
        : '';
    container.append(term, description);
  });
}

async function refreshTechnicalDiagnostics() {
  const status = document.getElementById('technical-info-status');
  if (status) status.textContent = 'Collecting diagnostics...';
  try {
    lastTechnicalDiagnostics = await collectTechnicalDiagnostics();
    renderTechnicalDiagnostics(lastTechnicalDiagnostics);
    const activateButton = document.getElementById('technical-activate-update-button');
    if (activateButton) activateButton.hidden = !lastTechnicalDiagnostics.updateReady;
    if (status) status.textContent = '';
  } catch (error) {
    console.error('[Diagnostics] Collection failed:', error);
    if (status) status.textContent = `Unable to collect diagnostics: ${error.message}`;
  }
}

async function openTechnicalInfoPanel() {
  const modal = document.getElementById('technical-info-modal');
  if (!modal) return;
  modal.hidden = false;
  await refreshTechnicalDiagnostics();
}

async function checkForApplicationUpdate() {
  const status = document.getElementById('technical-info-status');
  if (!('serviceWorker' in navigator)) {
    if (status) status.textContent = 'Service workers are not supported by this browser.';
    return;
  }

  if (status) status.textContent = 'Checking for an update...';
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) {
      if (status) status.textContent = 'No service worker is registered.';
      return;
    }

    await registration.update();
    if (registration.installing) {
      registration.installing.addEventListener('statechange', event => {
        if (event.target.state === 'installed') refreshTechnicalDiagnostics();
      });
    }
    await refreshTechnicalDiagnostics();
    if (status) {
      status.textContent = registration.waiting
        ? 'An update is ready. Reload the application to activate it.'
        : registration.installing
          ? 'An update is currently installing.'
          : 'Update check completed.';
    }
  } catch (error) {
    console.error('[Diagnostics] Update check failed:', error);
    if (status) status.textContent = `Update check failed: ${error.message}`;
  }
}

async function activateApplicationUpdate() {
  const status = document.getElementById('technical-info-status');
  const registration = await navigator.serviceWorker?.getRegistration();
  if (!registration?.waiting) {
    if (status) status.textContent = 'No update is ready to activate.';
    await refreshTechnicalDiagnostics();
    return;
  }

  if (status) status.textContent = 'Activating update...';
  reloadAfterServiceWorkerActivation = true;
  registration.waiting.postMessage({ type: 'activate-update' });
}

function ensureCacheResetScript() {
  if (document.querySelector('script[data-minagraph-cache-reset]')) return;
  const script = document.createElement('script');
  script.dataset.minagraphCacheReset = 'true';
  script.src = new URL('scripts/cache-reset.js?v=237', document.baseURI).href;
  document.head.append(script);
}

async function copyTechnicalDiagnostics() {
  if (!lastTechnicalDiagnostics) await refreshTechnicalDiagnostics();
  const status = document.getElementById('technical-info-status');
  try {
    await navigator.clipboard.writeText(JSON.stringify(lastTechnicalDiagnostics, null, 2));
    if (status) status.textContent = 'Diagnostics copied.';
  } catch (error) {
    if (status) status.textContent = 'Unable to copy diagnostics.';
  }
}


const knownTokens = {
  "0xdac17f958d2ee523a2206206994597c13d831ec7": { name: "Tether USD", symbol: "USDT", decimals: 6 },
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": { name: "USD Coin", symbol: "USDC", decimals: 6 },
  "0x6b175474e89094c44da98b954eedeac495271d0f": { name: "Dai Stablecoin", symbol: "DAI", decimals: 18 },
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": { name: "Wrapped Ether", symbol: "WETH", decimals: 18 },
  "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": { name: "Wrapped Bitcoin", symbol: "WBTC", decimals: 8 },
  "0x514910771af9ca656af840dff83e8264ecf986ca": { name: "ChainLink", symbol: "LINK", decimals: 18 },
  "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9": { name: "Aave", symbol: "AAVE", decimals: 18 },
  "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984": { name: "Uniswap", symbol: "UNI", decimals: 18 },
  "0xaf4dce16da2877f8c9e00544c93b62ac40631f16": { name: "Monetha", symbol: "MTH", decimals: 5 },
  "0x54318a379935d545eb8e474a191e11faac5a46e8": { name: "KKCOIN ", symbol: "KK", decimals: 8 },
  "0x58d0a58e4b165a27e4e1b8c2a3ef39c89b581180": { name: "ShowCoin  ", symbol: "Show", decimals: 18 },
  // Add more as needed
};

function positionLayoutParameterHelp(anchorElement, tooltip) {
  const anchor = anchorElement.getBoundingClientRect();
  const margin = 8;
  const viewportWidth = window.visualViewport?.width || window.innerWidth;
  const viewportHeight = window.visualViewport?.height || window.innerHeight;
  const tooltipWidth = tooltip.offsetWidth;
  const tooltipHeight = tooltip.offsetHeight;
  let left = anchor.right + margin;
  if (left + tooltipWidth > viewportWidth - margin) left = anchor.left - tooltipWidth - margin;
  if (left < margin) left = Math.max(margin, (viewportWidth - tooltipWidth) / 2);
  const top = Math.min(
    Math.max(margin, anchor.top + anchor.height / 2 - tooltipHeight / 2),
    Math.max(margin, viewportHeight - tooltipHeight - margin)
  );
  tooltip.style.left = `${Math.round(left)}px`;
  tooltip.style.top = `${Math.round(top)}px`;
}

function showLayoutParameterHelp(anchorElement, { pinned = false } = {}) {
  const tooltip = document.getElementById("layout-parameter-tooltip");
  const helpText = LAYOUT_PARAMETER_HELP[anchorElement?.dataset.layoutHelpFor];
  if (!tooltip || !helpText) return;
  if (activeLayoutHelpAnchor && activeLayoutHelpAnchor !== anchorElement) {
    activeLayoutHelpAnchor.setAttribute("aria-expanded", "false");
  }
  activeLayoutHelpAnchor = anchorElement;
  layoutHelpPinned = pinned;
  anchorElement.setAttribute("aria-expanded", "true");
  tooltip.textContent = helpText;
  tooltip.hidden = false;
  positionLayoutParameterHelp(anchorElement, tooltip);
}

function closeLayoutParameterHelp() {
  const tooltip = document.getElementById("layout-parameter-tooltip");
  activeLayoutHelpAnchor?.setAttribute("aria-expanded", "false");
  activeLayoutHelpAnchor = null;
  layoutHelpPinned = false;
  if (tooltip) tooltip.hidden = true;
}

function initializeLayoutParameterHelp() {
  if (document.getElementById("layout-parameter-tooltip")) return;
  const tooltip = document.createElement("div");
  tooltip.id = "layout-parameter-tooltip";
  tooltip.className = "layout-parameter-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;
  document.body.appendChild(tooltip);

  Object.keys(LAYOUT_PARAMETER_HELP).forEach(controlId => {
    const control = document.getElementById(controlId);
    if (!control) return;
    const label = control.closest("label") || document.querySelector(`label[for="${controlId}"]`);
    if (!label || label.dataset.layoutHelpFor) return;
    label.classList.add("layout-parameter-label-help");
    label.dataset.layoutHelpFor = controlId;
    label.tabIndex = 0;
    label.setAttribute("aria-describedby", tooltip.id);
    label.setAttribute("aria-expanded", "false");

    label.addEventListener("mouseenter", () => {
      const supportsHover = window.matchMedia?.("(hover: hover) and (pointer: fine)").matches ?? true;
      if (supportsHover) showLayoutParameterHelp(label);
    });
    label.addEventListener("mouseleave", () => {
      if (!layoutHelpPinned) closeLayoutParameterHelp();
    });
    label.addEventListener("focus", () => showLayoutParameterHelp(label, { pinned: layoutHelpPinned }));
    label.addEventListener("blur", () => {
      if (!layoutHelpPinned) closeLayoutParameterHelp();
    });
    label.addEventListener("click", event => {
      if (event.target !== label) return;
      event.preventDefault();
      if (activeLayoutHelpAnchor === label && layoutHelpPinned) closeLayoutParameterHelp();
      else showLayoutParameterHelp(label, { pinned: true });
    });
    label.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (activeLayoutHelpAnchor === label && layoutHelpPinned) closeLayoutParameterHelp();
      else showLayoutParameterHelp(label, { pinned: true });
    });
  });

  document.addEventListener("pointerdown", event => {
    if (!activeLayoutHelpAnchor || event.target.closest?.(".layout-parameter-label-help")) return;
    const sidebarElement = document.getElementById("left-sidebar");
    const outsideOpenSidebar = sidebarElement?.classList.contains("open") && !sidebarElement.contains(event.target);
    closeLayoutParameterHelp();
    if (outsideOpenSidebar) {
      // On mobile the backdrop closes the sidebar on click. Consume this first
      // outside tap so it dismisses only the contextual help.
      suppressLayoutHelpDismissalClick = true;
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  document.addEventListener("click", event => {
    if (!suppressLayoutHelpDismissalClick) return;
    suppressLayoutHelpDismissalClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener("resize", () => {
    const tooltipElement = document.getElementById("layout-parameter-tooltip");
    if (activeLayoutHelpAnchor && tooltipElement && !tooltipElement.hidden) {
      positionLayoutParameterHelp(activeLayoutHelpAnchor, tooltipElement);
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  initializeLegendDisclosures();
  const tokenUsdCheckbox = document.getElementById("token-usd-enabled");
  if (tokenUsdCheckbox) {
    tokenUsdCheckbox.checked = tokenUsdEnabled();
    tokenUsdCheckbox.addEventListener("change", () => {
      localStorage.setItem(TOKEN_USD_STORAGE_KEY, String(tokenUsdCheckbox.checked));
      if (selectedNode) showNodePanel(selectedNode, false);
    });
  }
  ensureCacheResetScript();
  panel = document.getElementById("side-panel");
  tooltip = document.getElementById("tooltip");
  details = document.getElementById("node-details");
  initializeNodePanelResize();
  setupTransactionMemoTouch();
  apiTokenInput = document.getElementById("param-api-token");
  blockchainSelect = document.getElementById("blockchain-select");    
  tokenInput = document.getElementById("param-api-token");
  //chain = blockchainSelect.value;
  toggleBtn = document.getElementById("search-icon");
  searchDiv = document.getElementById("searchdiv");
  searchInput = document.getElementById("search-input");
  // The command bar must remain interactive even while Sigma is still loading
  // or recovering its renderer.
  setupSearch();
  initializeLayoutScopePersistence();
  initializeAdaptiveViewportControl();
  initializeAmountWeightedLayoutControl();
  initializeNodeExplorerMenuDismissal();
  algorithmSelect = document.getElementById("layout-algorithm");
  initializeLayoutParameterHelp();
  faSettings = document.getElementById("forceatlas-settings");
  ordSettings = document.getElementById("openord-settings");
  themeToggleBtn = document.getElementById("theme-toggle-btn");
  sidebar = document.getElementById("left-sidebar");
  appContainer = document.getElementById("app-container");
  // Select all inputs inside the sidebar
  inputs = sidebar.querySelectorAll("input, select, textarea");
  layoutBtn = document.getElementById("layout-toggle-btn");
  toggleTokenBtn = document.getElementById("toggle-token-section");
  arrow = document.getElementById("toggle-token-arrow");
  tokenSection = document.getElementById("minataur-token-section");
  sigmaContainer = document.getElementById("sigma-container");
  bindStablePinchReference(sigmaContainer);
  sigmaContainer.addEventListener("pointerdown", () => sigmaContainer.focus({ preventScroll: true }));
  controls = document.getElementById("controls");
  fullscreenBtn = document.getElementById("fullscreen-toggle");
  donateBtn = document.getElementById("donate-btn");
  exitFullscreenBtn = document.getElementById("exit-fullscreen-btn");
  slicer = document.getElementById("date-slicer-container");
  initializeDatePlaybackControls();
  initializeLegendPillColors();
  initializeNodeColorFilters();

  const technicalModal = document.getElementById('technical-info-modal');
  try {
    setEdgeThicknessMode(localStorage.getItem(EDGE_THICKNESS_STORAGE_KEY) || "uniform", { persist: false });
  } catch (error) {
    console.warn("Could not restore edge thickness mode:", error);
    setEdgeThicknessMode("uniform", { persist: false });
  }
  document.getElementById("edge-thickness-mode")?.addEventListener("change", event => {
    setEdgeThicknessMode(event.target.value);
  });
  try {
    isFilterPanelVisible = localStorage.getItem(FILTER_PANEL_VISIBILITY_KEY) !== "false";
  } catch (error) {
    console.warn("Could not restore filter visibility:", error);
  }
  setFilterPanelVisible(isFilterPanelVisible, { persist: false });
  document.getElementById('filter-toggle-btn')?.addEventListener('click', () => {
    setFilterPanelVisible(!isFilterPanelVisible);
  });
  document.getElementById('technical-info-button')?.addEventListener('click', openTechnicalInfoPanel);
  document.getElementById('technical-info-close')?.addEventListener('click', () => { technicalModal.hidden = true; });
  document.getElementById('technical-refresh-button')?.addEventListener('click', refreshTechnicalDiagnostics);
  document.getElementById('technical-update-button')?.addEventListener('click', checkForApplicationUpdate);
  document.getElementById('technical-activate-update-button')?.addEventListener('click', activateApplicationUpdate);
  document.getElementById('technical-copy-button')?.addEventListener('click', copyTechnicalDiagnostics);
  technicalModal?.addEventListener('click', event => {
    if (event.target === technicalModal) technicalModal.hidden = true;
  });
  const errorPopup = document.getElementById("error-popup");
  document.getElementById("error-popup-close")?.addEventListener("click", closeErrorPopup);
  errorPopup?.addEventListener("click", event => {
    if (event.target === errorPopup) closeErrorPopup();
  });

  const params = new URLSearchParams(window.location.search);
  const param_chain = params.get("chain");
  const param_address = params.get("address");
  const param_firstLimit = params.get("firstiterationlimit");
  const param_depth = params.get("depth");
  const param_limit = params.get("iterationlimit");
  const param_startDate = params.get("startdate");
  const param_endDate = params.get("enddate");
  const sharedLayoutParams = {
    algorithm: params.get("layout"),
    scope: params.get("layoutscope"),
    iterations: params.get("iterations"),
    width: params.get("width"),
    height: params.get("height"),
    gravity: params.get("gravity"),
    scale: params.get("scale"),
    labels: params.get("labels"),
    directions: params.get("directions"),
    linlog: params.get("linlog"),
    outbound: params.get("outbound"),
    strongGravity: params.get("stronggravity"),
    preventOverlap: params.get("preventoverlap"),
    edgeWeightInfluence: params.get("ewi"),
    cooling: params.get("cooling"),
    attraction: params.get("attraction"),
    repulsion: params.get("repulsion")
  };
  
  // Load selected blockchain from localStorage
  const storedBlockchain = localStorage.getItem('selectedBlockchain');
  if (storedBlockchain) {
    blockchainSelect.value = storedBlockchain;
    apiTokenInput.value = getApiToken(storedBlockchain) || ''; // Si le token est manquant, réinitialiser à une valeur vide
    loadStartKeyForBlockchain(storedBlockchain); // Charger la clé de départ pour la blockchain sélectionnée
  } else {
    // Si aucune blockchain n'est stockée, définir la valeur par défaut
    blockchainSelect.value = "mina"; // Par exemple, Mina comme valeur par défaut
    apiTokenInput.value = getApiToken("mina") || ''; // Récupérer le token pour Mina
    loadStartKeyForBlockchain("mina"); // Charger la clé de départ pour Mina
  }

  blockchainSelect.addEventListener("change", () => {
    const chain = blockchainSelect.value;
    // Save selected blockchain to localStorage
    localStorage.setItem('selectedBlockchain', chain);
    apiTokenInput.value = getApiToken(chain);
    loadStartKeyForBlockchain(chain);
    updateStartKeyPlaceholder(chain);
  });
  updateStartKeyPlaceholder(blockchainSelect.value);
  
  tokenInput.addEventListener("focus", () => {
    tokenInput.type = "text";
  });

  tokenInput.addEventListener("blur", () => {
    tokenInput.type = "password";
  });

  document.getElementById("layout-algorithm").addEventListener("change", (e) => {
    const algorithm = e.target.value;
    loadLayoutSettings(algorithm);
  });

  document.getElementById("layout-toggle-btn").addEventListener("click", () => {
    const algorithm = document.getElementById("layout-algorithm").value;
    saveLayoutSettings(algorithm);
  });
    
  document.getElementById("start-graph-btn").addEventListener("click", () => {
    // Read values from input fields
    LIMIT = parseInt(document.getElementById("param-limit").value, 10);
    FIRST_ITERATION_LIMIT = parseInt(document.getElementById("param-first-iteration").value, 10);
    DEPTH = parseInt(document.getElementById("param-depth").value, 10);
    BASE_KEY = document.getElementById("param-base-key").value.trim();
    API_TOKEN = document.getElementById("param-api-token").value.trim();
    if (!syncFetchDateRangeFromInputs()) return;

    // Get the wipe option
    const wipeGraph = document.getElementById("wipe-select").value === "yes";

    // Reset visited keys
    //visitedKeys.clear();

    // Launch the graph builder
    main(DEPTH, wipeGraph).catch(console.error);
    
    // 👉 Hide the sidebar after launching
    const sidebar = document.getElementById("left-sidebar");
    const appContainer = document.getElementById("app-container");
    setLeftSidebarOpen(false);
  });  

  document.getElementById("clear-token-button").addEventListener("click", () => {
    const chain = blockchainSelect.value;
    clearApiToken(chain);
    apiTokenInput.value = "";
  });

  // Load token when blockchain changes
  blockchainSelect.addEventListener("change", () => {
    const chain = blockchainSelect.value;
    apiTokenInput.value = getApiToken(chain);
    loadStartKeyForBlockchain(chain);
  });

  // Save token on change
  apiTokenInput.addEventListener("input", () => {
    const chain = blockchainSelect.value;
    saveApiToken(chain, apiTokenInput.value.trim());
  });

  document.getElementById("param-base-key").addEventListener("input", (e) => {
    const key = e.target.value;
    localStorage.setItem(`start-key-${selectedBlockchain}`, key);
  });
  
  if (param_chain && param_address) {
    document.getElementById("blockchain-select").value = param_chain;
    selectedBlockchain = param_chain;
    localStorage.setItem("selectedBlockchain", param_chain);
    API_TOKEN = getApiToken(param_chain) || "";
    apiTokenInput.value = API_TOKEN;
    updateStartKeyPlaceholder(param_chain);
    document.getElementById("param-base-key").value = param_address;

    if (param_firstLimit) {
      document.getElementById("param-first-iteration").value = param_firstLimit;
    }
    if (param_depth) {
      document.getElementById("param-depth").value = param_depth;
    }
    if (param_limit) {
      document.getElementById("param-limit").value = param_limit;
    }
    if (param_startDate) document.getElementById("param-start-date").value = param_startDate;
    if (param_endDate) document.getElementById("param-end-date").value = param_endDate;
    FIRST_ITERATION_LIMIT = parseInt(document.getElementById("param-first-iteration").value, 10);
    LIMIT = parseInt(document.getElementById("param-limit").value, 10);
    DEPTH = parseInt(document.getElementById("param-depth").value, 10);
    applySharedLayoutParams(sharedLayoutParams);
    syncFetchDateRangeFromInputs();

    // Optionally trigger graph fetch automatically
    setTimeout(() => {
      // Safer version: call main() directly
      BASE_KEY = param_address;
      main(DEPTH, true, selectedBlockchain);
      history.replaceState(null, '', window.location.pathname);
    }, 600);
  } else {  
  loadFetchParams();
  }
  setupFetchParamListeners();

  document.getElementById("shareGraphBtn")?.addEventListener("click", shareGraphLink);
  document.getElementById("copyGraphLinkBtn")?.addEventListener("click", copyGraphLink);

  apiTokenInput.value = getApiToken(chain);
  loadStartKeyForBlockchain(chain);  

  initializeTokenFilter();
  document.querySelectorAll('.legend-item').forEach(item => {
    item.addEventListener('click', () => {
      const type = item.getAttribute('data-command-type');

      if (!type) {
        // Reset both filters
        commandTypeFilter.clear();
        chainFilter.clear();
        tokenFilter.clear();
        document.getElementById("token-filter-search").value = "";
        renderTokenFilterControls();
        nodeColorFilter.clear();
        minimumNodeExchangeAmount = 0;
        selectedNodeDirectionFilter = "all";
        console.log("🔄 All filters reset");

        // Visually reset all items
        document.querySelectorAll('.legend-item').forEach(el => el.classList.remove('active'));
        document.querySelectorAll('.legend-chain').forEach(el => el.classList.remove('active'));
        syncNodeColorFilterControls();
        syncNodeDirectionFilterControls();
        const amountInput = document.getElementById("minimum-node-exchange-amount");
        if (amountInput) amountInput.value = "";
        amountInput?.closest(".node-amount-filter-control")?.classList.remove("active");

        refreshLegendFilteredViews();
        return; // Exit early, no further processing needed for reset
      } else {
        const aliases = commandTypeAliases[type] || [type];
        const isActive = aliases.every(t => commandTypeFilter.has(t));

        if (isActive) {
          // Remove all aliases
          aliases.forEach(t => commandTypeFilter.delete(t));
          console.log("❌ Removed aliases:", aliases);
        } else {
          // Add all aliases
          aliases.forEach(t => commandTypeFilter.add(t));
          console.log("✅ Added aliases:", aliases);
        }
      }

      // Update visual state
      document.querySelectorAll('.legend-item').forEach(el => {
        const t = el.getAttribute('data-command-type');
        if (!t) {
          el.classList.remove('active');
          return;
        }

        const aliases = commandTypeAliases[t] || [t];
        const active = aliases.every(type => commandTypeFilter.has(type));
        el.classList.toggle('active', active);
      });

      console.log("🧪 Final filter set:", Array.from(commandTypeFilter));
      refreshLegendFilteredViews();
    });
  });
  
  document.querySelectorAll('.legend-chain').forEach(item => {
    item.addEventListener('click', () => {
      const chain = item.getAttribute('data-chain');

      if (!chain) return;

      const isActive = chainFilter.has(chain);
      if (isActive) {
        chainFilter.delete(chain);
        console.log(`❌ Removed chain filter: ${chain}`);
      } else {
        chainFilter.add(chain);
        console.log(`✅ Added chain filter: ${chain}`);
      }

      // Update visual state
      document.querySelectorAll('.legend-chain').forEach(el => {
        const ch = el.getAttribute('data-chain');
        el.classList.toggle('active', chainFilter.has(ch));
      });

      console.log(`🌐 Final chain filter set: ${Array.from(chainFilter)}`);
      refreshLegendFilteredViews();
    });
  });

  
  document.getElementById("import-json").addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (file) {
      importJSON(file);
    }
  });  
  
  document.getElementById("toggle-labels").addEventListener("change", (e) => {
    showAllLabels = e.target.checked;
    renderer.refresh();
  });

  document.querySelectorAll('[data-node-direction]').forEach(button => {
    button.addEventListener('click', event => {
      event.stopPropagation();
      setSelectedNodeDirectionFilter(button.dataset.nodeDirection);
    });
  });
  syncNodeDirectionFilterControls();

  const minimumAmountInput = document.getElementById("minimum-node-exchange-amount");
  let minimumAmountInputTimer = null;
  const applyMinimumAmountFilter = () => {
    clearTimeout(minimumAmountInputTimer);
    setMinimumNodeExchangeAmount(minimumAmountInput?.value);
  };
  minimumAmountInput?.addEventListener("input", () => {
    clearTimeout(minimumAmountInputTimer);
    minimumAmountInputTimer = setTimeout(applyMinimumAmountFilter, 250);
  });
  minimumAmountInput?.addEventListener("change", applyMinimumAmountFilter);
  minimumAmountInput?.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      applyMinimumAmountFilter();
    }
  });

  document.getElementById("toggle-edge-directions").addEventListener("change", (e) => {
    showEdgeDirections = e.target.checked;
    renderer?.refresh();
  });
  
  document.getElementById("stop-loading-btn").addEventListener("click", () => {
    cancelRequested = true;
    appendLoaderLog("⚠️ Loading cancelled by user.");
  });
  

  // Hide on outside click
  document.addEventListener("click", (e) => {
    if (!searchDiv.contains(e.target) && !toggleBtn.contains(e.target)) {
      searchDiv.style.display = "none";
    }
  });
  


  algorithmSelect.addEventListener("change", () => {
    const value = algorithmSelect.value;
    faSettings.style.display = value === "fa" ? "block" : "none";
    ordSettings.style.display = value === "ord" ? "block" : "none";
        });
        
  if (blockchainSelect) {
    // Ensure selectedBlockchain is synced with current value on page load
    selectedBlockchain = blockchainSelect.value;
    console.log("🌐 Initial selected blockchain:", selectedBlockchain);      
    blockchainSelect.addEventListener("change", (e) => {
      selectedBlockchain = e.target.value;
      console.log("🌐 Selected blockchain:", selectedBlockchain);
    });
  }  
 
  function applyTheme(theme) {
    currentTheme = theme;
    const isLight = theme === "light";
    document.body.dataset.theme = theme;

    // Update button text
    const iconContainer = document.getElementById("theme-icon");
    iconContainer.innerHTML = isLight
      ? `
        <!-- Sun -->
        <svg viewBox="0 0 24 24" width="24" height="24" style="fill:white;">
          <path fill="black" d="M12,9c1.65,0,3,1.35,3,3s-1.35,3-3,3s-3-1.35-3-3S10.35,9,12,9 M12,7c-2.76,0-5,2.24-5,5s2.24,5,5,5s5-2.24,5-5 S14.76,7,12,7L12,7z M2,13l2,0c0.55,0,1-0.45,1-1s-0.45-1-1-1l-2,0c-0.55,0-1,0.45-1,1S1.45,13,2,13z M20,13l2,0c0.55,0,1-0.45,1-1 s-0.45-1-1-1l-2,0c-0.55,0-1,0.45-1,1S19.45,13,20,13z M11,2v2c0,0.55,0.45,1,1,1s1-0.45,1-1V2c0-0.55-0.45-1-1-1S11,1.45,11,2z M11,20v2c0,0.55,0.45,1,1,1s1-0.45,1-1v-2c0-0.55-0.45-1-1-1C11.45,19,11,19.45,11,20z M5.99,4.58c-0.39-0.39-1.03-0.39-1.41,0 c-0.39,0.39-0.39,1.03,0,1.41l1.06,1.06c0.39,0.39,1.03,0.39,1.41,0s0.39-1.03,0-1.41L5.99,4.58z M18.36,16.95 c-0.39-0.39-1.03-0.39-1.41,0c-0.39,0.39-0.39,1.03,0,1.41l1.06,1.06c0.39,0.39,1.03,0.39,1.41,0c0.39-0.39,0.39-1.03,0-1.41 L18.36,16.95z M19.42,5.99c0.39-0.39,0.39-1.03,0-1.41c-0.39-0.39-1.03-0.39-1.41,0l-1.06,1.06c-0.39,0.39-0.39,1.03,0,1.41 s1.03,0.39,1.41,0L19.42,5.99z M7.05,18.36c0.39-0.39,0.39-1.03,0-1.41c-0.39-0.39-1.03-0.39-1.41,0l-1.06,1.06 c-0.39,0.39-0.39,1.03,0,1.41s1.03,0.39,1.41,0L7.05,18.36z"/>
        </svg>
      `
      : `
        <!-- Moon -->
        <svg viewBox="0 0 24 24" width="24" height="24" style="fill:white;">
          <path fill="white" d="M9.37,5.51C9.19,6.15,9.1,6.82,9.1,7.5c0,4.08,3.32,7.4,7.4,7.4c0.68,0,1.35-0.09,1.99-0.27C17.45,17.19,14.93,19,12,19 c-3.86,0-7-3.14-7-7C5,9.07,6.81,6.55,9.37,5.51z M12,3c-4.97,0-9,4.03-9,9s4.03,9,9,9s9-4.03,9-9c0-0.46-0.04-0.92-0.1-1.36 c-0.98,1.37-2.58,2.26-4.4,2.26c-2.98,0-5.4-2.42-5.4-5.4c0-1.81,0.89-3.42,2.26-4.4C12.92,3.04,12.46,3,12,3L12,3z"/>
        </svg>
      `;

    const searchIconSvg = document.getElementById("search-icon-svg");
    if (searchIconSvg) {
      searchIconSvg.setAttribute("fill", isLight ? "black" : "white");
    }

    // Apply styles only if elements exist
    document.body.style.background = isLight ? "#f5f5f5" : "#000";

    const sidebar = document.getElementById("left-sidebar");
    if (sidebar) {
      sidebar.style.background = isLight ? "#EEECFE" : "#1e1e1e";
      sidebar.style.color = isLight ? "#111" : "#fff";
    }

    const legend = document.getElementById("legend");
    if (legend) {
      legend.style.background = isLight ? "#fff" : "#1e1e1e";
      legend.style.color = isLight ? "#111" : "#fff";
    }

    const searchDiv = document.getElementById("searchdiv");
    if (searchDiv) {
      searchDiv.style.background = isLight ? "#fff" : "#1e1e1e";
      searchDiv.style.color = isLight ? "#111" : "#fff";
    }

    document.querySelectorAll("#layout-toggle-btn, #layout-sidebar-toggle-btn, #start-graph-btn, #exportBtn, #importBtn, #exportPngBtn, #saveBtn, #loadBtn, #demoBtn").forEach(btn => {
      if (btn) {
        btn.style.background = isLight ? "#fff" : "#444";
        btn.style.color = isLight ? "#111" : "#fff";
        btn.style.border = isLight ? "1px solid #aaa" : "none";
      }
    });

    const controls = document.getElementById("controls");
    if (controls) {
      controls.style.background = isLight ? "#fff" : "#222";
      controls.style.border = isLight ? "1px solid #aaa" : "none";
      controls.style.color = isLight ? "#000" : "#fff";
    }

    const fillColor = isLight ? "black" : "white";
    controls.querySelectorAll("svg").forEach(svg => {
      // 1) override via CSS style (highest priority)
      svg.style.fill = fillColor;
      // 2) force any explicit fill-attrs on inner shapes
      svg.querySelectorAll("path, circle, rect, polygon, ellipse, line, polyline")
         .forEach(shape => shape.setAttribute("fill", fillColor));
    });

    const dateSlicer = document.getElementById("date-slicer-container");
    if (dateSlicer) {
        dateSlicer.style.background = isLight ? "#fff" : "#444";
        dateSlicer.style.color = isLight ? "#111" : "#fff";      
    }
    updateDateFilterTheme(isLight);

    const menuToggle = document.getElementById("menu-toggle");
    if (menuToggle) {
        menuToggle.style.background = isLight ? "rgba(255,255,255,0)" : "rgba(68,68,68,0)";
        menuToggle.style.color = isLight ? "#111" : "#fff";      
    }

    const sigmaContainer = document.getElementById("sigma-container");
    if (sigmaContainer) {
      sigmaContainer.style.background = isLight ? "#FEECEE" : "#000";
    }

    document.querySelectorAll("#left-sidebar input, #left-sidebar select,#left-sidebar textarea, #controls input").forEach(input => {
      input.style.background = isLight ? "#FBFCFD" : "#222";
      input.style.color = isLight ? "#000" : "#fff";
    });

    document.querySelectorAll('.foldable-header').forEach(header => {
      header.style.removeProperty('background');
      header.style.removeProperty('border-radius');
    });
    // Apply to Sigma renderer
    if (typeof renderer !== "undefined") {
      //console.log("Inside applyTheme");
      renderer.setSetting("labelColor", {color: isLightTheme() ? "#000" : "#9999ff"});
      renderer.setSetting("labelBackground", {color: isLightTheme() ? "#fff" : "#000"});
      //console.log(isLight ? "Label Color switched to #000" : "Label Color switched to #fff");
      renderer.setSetting("defaultNodeColor", isLight ? "#444" : "#ccc");
      renderer.setSetting("defaultEdgeColor", isLight ? "#aaa" : "#555");
      renderer.refresh();
      renderer.render();
    }
    
  }

  themeToggleBtn?.addEventListener("click", () => {
    applyTheme(currentTheme === "dark" ? "light" : "dark");
    setupReducers(); // 👈 Ajout essentiel
    renderer.refresh(); // 👈 Pour forcer le redraw après les nouveaux reducers
    renderer.render();
  });


  applyTheme("dark"); // init


  const savedSidebarState = localStorage.getItem(SIDEBAR_STATE_STORAGE_KEY);
  setLeftSidebarOpen(window.innerWidth >= 769 && savedSidebarState !== "false");
  
  inputs.forEach(input => {
    input.addEventListener("focus", () => {
      if (isFullscreen && fullscreenUiVisible) fullscreenUiSidebarRequested = true;
      setLeftSidebarOpen(true);
    });
  });
  
  /*document.getElementById("menu-toggle").addEventListener("click", () => {
    const sidebar = document.getElementById("left-sidebar");
    sidebar.classList.toggle("open");
    const app = document.getElementById("app-container");
    if (window.innerWidth >= 769) {
      if (sidebar.classList.contains("open")) {
        app.classList.add("sidebar-open");
      } else {
        app.classList.remove("sidebar-open");
      }
    }     
  });*/

  updateSlicerView(); // ⬅️ initial call

  window.addEventListener("resize", updateSlicerView);
  window.addEventListener("DOMContentLoaded", updateSlicerView);   
  window.addEventListener("orientationchange", () => {
    scheduleRotateSliderPosition();
    setTimeout(() => {
      updateSlicerView();
      scheduleRotateSliderPosition();
    }, 300);
  });


  const toggleCurrentLayout = () => {
    if (isLayoutRunning) {
      layoutController.stop({ remember: true });
    } else {
      runLayoutInWorker();
    }
  };
  layoutBtn.addEventListener("click", toggleCurrentLayout);
  initializeLayoutAlgorithmMenu();
  document.getElementById("layout-sidebar-toggle-btn")?.addEventListener("click", toggleCurrentLayout);

  toggleTokenBtn?.addEventListener("click", () => {
    const isHidden = tokenSection.style.display === "none";
    tokenSection.style.display = isHidden ? "block" : "none";
    arrow.textContent = isHidden ? "▾" : "▸";
  });

  document.getElementById("connect-auro-btn")?.addEventListener("click", connectAuroAndSend);
  
  adjustSidebarState(); // Appel initial

  // Responsive: surveille resize
  // ✅ Resize Sigma on window resize
  window.addEventListener("resize", () => {
    adjustSidebarState();
    updateLegendOffset();
    scheduleRotateSliderPosition();
    if (renderer) {
      renderer.resize();
      renderer.refresh();
    }
  });

  // ✅ Resize Sigma if #sigma-container itself is resized (e.g. flexbox, sidebar toggle, etc.)
  const resizeObserver = new ResizeObserver(() => {
    scheduleRotateSliderPosition();
    if (renderer) {
      renderer.resize();
      renderer.refresh();
    }
  });

  if (sigmaContainer) {
    resizeObserver.observe(sigmaContainer);
  }
  const rotateLayoutObserver = new ResizeObserver(() => {
    syncDateSlicerWithNodePanel();
    scheduleRotateSliderPosition();
  });
  const dateSlicerContainer = document.getElementById("date-slicer-container");
  if (dateSlicerContainer) rotateLayoutObserver.observe(dateSlicerContainer);
  const datePlaybackFeed = document.getElementById("date-playback-feed");
  if (datePlaybackFeed) rotateLayoutObserver.observe(datePlaybackFeed);
  window.visualViewport?.addEventListener("resize", scheduleRotateSliderPosition);
  window.visualViewport?.addEventListener("resize", () => scheduleNodePanelViewportSync());
  window.visualViewport?.addEventListener("scroll", () => scheduleNodePanelViewportSync());
  window.addEventListener("pageshow", () => scheduleNodePanelViewportSync({ followViewportSettling: true }));
  window.addEventListener("focus", () => scheduleNodePanelViewportSync({ followViewportSettling: true }));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleNodePanelViewportSync({ followViewportSettling: true });
  });
  document.getElementById("app-container")?.addEventListener("transitionend", scheduleRotateSliderPosition);

  /*document.getElementById("menu-toggle").addEventListener("click", () => {
    const sidebar = document.getElementById("left-sidebar");
    sidebar.classList.toggle("open");
    const app = document.getElementById("app-container");
    if (window.innerWidth >= 769) {
      if (sidebar.classList.contains("open")) {
        app.classList.add("sidebar-open");
      } else {
        app.classList.remove("sidebar-open");
      }
    }     
  });*/

  document.getElementById("menu-toggle").addEventListener("click", () => {
    toggleLeftSidebar();
    
    // Give layout time to settle before resizing Sigma
    setTimeout(() => {
      if (renderer) {
        renderer.resize();
        renderer.refresh();
      }
    }, 150);        
  });
  document.getElementById("sidebar-close")?.addEventListener("click", () => {
    if (isFullscreen && fullscreenUiVisible) fullscreenUiSidebarRequested = false;
    setLeftSidebarOpen(false, { persist: true, restoreFocus: true });
  });
  document.getElementById("sidebar-backdrop")?.addEventListener("click", () => {
    if (isFullscreen && fullscreenUiVisible) {
      setFullscreenUiVisible(false);
      return;
    }
    setLeftSidebarOpen(false, { restoreFocus: true });
  });
  window.matchMedia("(min-width: 769px)").addEventListener("change", event => {
    const savedState = localStorage.getItem(SIDEBAR_STATE_STORAGE_KEY);
    setLeftSidebarOpen(event.matches ? savedState !== "false" : false);
  });

  // Close side panel (right panel)
  document.getElementById("close-panel-btn").addEventListener("click", () => {
    hideNodePanel({ restoreFocus: true });
  });
  window.matchMedia("(min-width: 769px)").addEventListener("change", () => {
    if (document.getElementById("side-panel")?.classList.contains("open")) setNodePanelOpen(true);
  });
  
  donateBtn.addEventListener("click", () => sendDonation());
  //document.getElementById("donate-btn-evm").addEventListener("click", sendEVMDonation);


  fullscreenBtn.addEventListener("click", () => toggleFullscreen());
  exitFullscreenBtn.addEventListener("click", () => toggleFullscreen(true));
  document.addEventListener("fullscreenchange", () => {
    setFullscreenMode(Boolean(document.fullscreenElement));
  });
  window.dispatchEvent(new Event("resize"));  

  const legend = document.getElementById("legend");
  let isDragging = false;
  let offsetX = 0;
  let offsetY = 0;
  let dragStartX = 0;
  let dragStartY = 0;
  let suppressLegendClick = false;

  if (!legend) return;

  legend.style.cursor = "move";
  legend.style.userSelect = "none"; // prevent text selection
  legend.style.touchAction = "auto"; // allow scrolling and typing inside filter controls

  const startDrag = (e) => {
    suppressLegendClick = false;
    if (e.target.closest("input, button, select, textarea, a, #token-filter")) return;
    isDragging = true;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    dragStartX = clientX;
    dragStartY = clientY;
    offsetX = clientX - legend.offsetLeft;
    offsetY = clientY - legend.offsetTop;
  };

  const onDrag = (e) => {
    if (!isDragging) return;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    if (!suppressLegendClick && Math.hypot(clientX - dragStartX, clientY - dragStartY) < 8) return;
    suppressLegendClick = true;
    legend.style.transition = "none";
    legend.style.right = "auto";
    legend.style.left = `${clientX - offsetX}px`;
    legend.style.top = `${clientY - offsetY}px`;
    if (e.cancelable) e.preventDefault(); // avoid scrolling on touch
  };

  const stopDrag = () => {
    isDragging = false;
    legend.style.transition = "";
  };

  // Mouse events
  legend.addEventListener("mousedown", startDrag);
  document.addEventListener("mousemove", onDrag);
  document.addEventListener("mouseup", stopDrag);

  // Touch events
  legend.addEventListener("touchstart", startDrag, { passive: false });
  document.addEventListener("touchmove", onDrag, { passive: false });
  document.addEventListener("touchend", stopDrag);
  document.addEventListener("touchcancel", stopDrag);
  legend.addEventListener("click", event => {
    if (!suppressLegendClick) return;
    suppressLegendClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  
  // Filter sections use native details/summary disclosure. No synthetic-click
  // handler or inline display state should compete with the browser on touch.
  
  const status = document.getElementById('network-status');

  function updateNetworkStatus() {
    if (navigator.onLine) {
      status.style.display = 'none';
      console.log('[PWA] Online');
    } else {
      status.style.display = 'block';
      console.warn('[PWA] Offline mode – using cached data');
    }
  }

  updateNetworkStatus(); // initial

  window.addEventListener('online', updateNetworkStatus);
  window.addEventListener('offline', updateNetworkStatus);  
  
  if ('launchQueue' in window && 'files' in LaunchParams.prototype) {
    window.launchQueue.setConsumer(launchParams => {
      const fileHandle = launchParams.files[0];
      if (fileHandle) {
        fileHandle.getFile().then(file => {
          importJSON(file);
        });
      }
    });
  }
  
  document.getElementById("search-input").addEventListener("input", e => {
    handleSearch(e.target.value);
  });
  
  // --- Listen to service worker push message
  navigator.serviceWorker?.addEventListener('message', event => {
    if (event.data?.type === 'notification-action') {
      const { payload, action } = event.data;

      // Exécuter selon l'action
      if (action === 'show_graph' && payload.chain && payload.address) {
        console.log('[UI] Triggering graph from notification action');
        handleNotificationActions(payload); // ou ta logique directe
      }
    }

    if (event.data?.type === 'push-received') {
      const notif = event.data.payload;
      if (!notif?.message_id) {
        console.warn('[UI] Ignored message with no ID');
        return;
      }

      saveNotificationToStorage(notif)
        .then(updateNotificationBadge)
        .catch(err => console.error('Failed to store notification:', err));

      queueLiveViewNotification(notif);

      //handleNotificationActions(notif); // Optionnel ici si déjà couvert plus haut
    }
  });

  const resetBtn = document.getElementById('reset-db-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      const confirmed = confirm("Are you sure you want to delete all saved notifications?");
      if (confirmed) {
        indexedDB.deleteDatabase('notificationDB');
        alert("Notifications database deleted. Reload the page to reinitialize.");
        location.reload();
      }
    });
  }

  if (location.hostname !== 'localhost') {
    document.getElementById('reset-db-btn')?.remove();
  }

  
  document.getElementById('notification-button')?.addEventListener('click', () => {
    const panel = document.getElementById('notification-list');
    if (panel.style.display === 'block') {
      panel.style.display = 'none';
    } else {
      showNotificationList();
    }
  });
  
  document.addEventListener('click', function (event) {
    const list = document.getElementById('notification-list');
    const button = document.getElementById('notification-button');
    if (!list.contains(event.target) && !button.contains(event.target)) {
      list.style.display = 'none';
    }
  });
  
  document.getElementById("favorites-btn").onclick = () => {
    showFavoritesAddressesModal();
  };

  document.getElementById("watched-btn").onclick = () => {
    showWatchedAddressesModal();
  };

  window.addEventListener("mina:announceProvider", (event) => {
    if (event.detail?.info?.slug === "aurowallet" ||
        event.detail?.provider?.isAuro) {
      auroProvider = event.detail.provider;
      console.log("✔️  Auro provider ready:", auroProvider);
    }
  });

  window.dispatchEvent(new Event("mina:requestProvider"));
  setTimeout(() => window.dispatchEvent(new Event("mina:requestProvider")), 1000);

  const importInput = document.getElementById('import-settings');
  importInput.addEventListener('change', (event) => {
      const file = event.target.files[0];
      if (file) {
          loadLocalStorageFromJsonFile(file);
      }
  });

  if (Notification.permission === 'default') {
    Notification.requestPermission().then(permission => {
      if (permission === 'granted') {
        console.log("✅ Push permission granted");
      } else {
        console.warn("⚠️ Push permission denied:", permission);
      }
    });
  }
  
  updateNotificationBadge();

  if (params.get("reset") === "true") {
    clearEverything();
  }  
  
  // 1) Initialize the noUiSlider
  zoomSlider = document.getElementById('zoom-slider');
  noUiSlider.create(zoomSlider, {
    orientation: 'vertical',
    start: [1],            // initial zoom ratio
    range: {
      min: [0.25],         // 25% zoom
      max: [5]             // 500% zoom
    },
    step: 0.01,
    connect: 'lower'
  });  
  
  // === Initialize the rotate slider ===
  rotateSlider = document.getElementById('rotate-slider');
  noUiSlider.create(rotateSlider, {
    orientation: 'horizontal',
    start: [0],            // degrees 0–360
    range: {
      min: [0],
      max: [360]
    },
    step: 1,
    connect: 'lower'
  });
  scheduleRotateSliderPosition();
  bindCameraControls();
  bindCameraStateToControls();
});

init();

function handleNotificationActions(notif) {
  if (!notif?.chain || !notif?.address) return;

  console.log('[UI] Triggering graph display from push:', notif.chain, notif.address);
  // Use the same entry point as favorites and notification-list actions so
  // the current Wipe graph data setting and fetch parameters are respected.
  launchGraphFetchFromShortcut(notif.address, notif.chain, 2).catch(error => {
    console.error('Error triggering graph from notification:', error);
  });
}



async function init() {
  await loadExtraTokensFromCSV('./tokens/tokens.csv');
  // Ensuite tu peux continuer ton code ici
}

async function loadExtraTokensFromCSV(filePath) {
  try {
    const response = await fetch(filePath);
    const csvText = await response.text();
    const lines = csvText.split('\n');
    
    for (let line of lines) {
      line = line.trim();
      if (!line || line.startsWith("#")) continue; // skip empty or comment lines
      const [address, name, symbol, decimals] = line.split(',').map(v => v.trim());
      if (address && name && symbol && !isNaN(decimals)) {
        extraTokens[address.toLowerCase()] = {
          name,
          symbol,
          decimals: parseInt(decimals, 10)
        };
      }
    }
    console.log(`Loaded ${Object.keys(extraTokens).length} extra tokens.`);
  } catch (err) {
    console.error("Failed to load token CSV:", err);
  }
}

function getKnownTokenInfo(contractAddress) {
  if (!contractAddress) return null;
  const addr = contractAddress.toLowerCase();
  return knownTokens[addr] || extraTokens[addr] || null;
}

function updateLegendOffset() {
  const legend = document.getElementById("legend");
  const appContainer = document.getElementById("app-container");
  const isWideScreen = window.innerWidth >= 769;
  const sidebarOpen = appContainer.classList.contains("sidebar-open");
  const fullscreen = document.body.classList.contains("fullscreen-mode");

  if (isWideScreen && sidebarOpen && !fullscreen) {
    const sidebarWidth = document.getElementById("left-sidebar")?.getBoundingClientRect().width || 300;
    legend.style.left = `${sidebarWidth + 50}px`; // Sidebar visible
  } else {
    legend.style.left = "50px";  // Sidebar hidden or fullscreen
  }
}

function showOverlaySpinner(chain, nb=100) {
  document.getElementById("overlay-message").textContent = `Fetching ${nb} more from ${capitalize(chain)}...`;
  const spinner = document.getElementById("overlay-spinner");
  spinner.classList.remove("overlay-hidden");
  spinner.classList.add("overlay-visible");
}

function hideOverlaySpinner() {
  const spinner = document.getElementById("overlay-spinner");
  spinner.classList.remove("overlay-visible");
  spinner.classList.add("overlay-hidden");
}



function getContrastingLabelColor(bgColor) {
  if (!bgColor || typeof bgColor !== "string") return currentTheme === "light" ? "#000" : "#fff";

  // Ensure it's a valid 6-digit hex color
  if (!/^#[0-9a-fA-F]{6}$/.test(bgColor)) return currentTheme === "light" ? "#000" : "#fff";

  const r = parseInt(bgColor.substr(1, 2), 16);
  const g = parseInt(bgColor.substr(3, 2), 16);
  const b = parseInt(bgColor.substr(5, 2), 16);

  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  return luminance > 0.6 ? "#000" : "#fff";
}

function getDecimalsForBlockchain(chain) {
  if (isEvmChain(chain)) return 18;
  switch (chain) {
    case "solana":      
    case "mina":
    case "mina-devnet":
      return 9;
    case "tezos": 
      return 6;
    case "bitcoin":
      return 8;
    default:
      return 18; // Default fallback
  }
}

function saveToFile(filename, content) {
  const blob = new Blob([content], { type: "text/csv" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
}

function formatAmount(amount, decimals = 9) {
  if (!amount) return "-";
  try {
    return (parseFloat(amount) / Math.pow(10, decimals)).toFixed(2);
  } catch (e) {
    return "-";
  }
}

function formatBitcoinAmount(satoshis) {
  if (satoshis === null || satoshis === undefined || satoshis === "") return "-";
  const value = Number(satoshis);
  if (!Number.isFinite(value)) return "-";
  if (value === 0) return "0 BTC";
  if (Math.abs(value) < 100000) {
    return `${Math.abs(value).toLocaleString(undefined, { maximumFractionDigits: 0 })} sat${Math.abs(value) === 1 ? "" : "s"}`;
  }
  const btc = value / 1e8;
  const formatted = btc.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
    useGrouping: false
  });
  return `${formatted} BTC`;
}

function showLoader() {
  cancelRequested = false;
  document.getElementById("loader-modal").style.display = "flex";
  document.getElementById("loader-log").textContent = "";
}

function hideLoader() {
  document.getElementById("loader-modal").style.display = "none";
}

function appendLoaderLog(message) {
  const logEl = document.getElementById("loader-log");
  const lines = logEl.textContent.trim().split("\n");
  lines.push(message);
  if (lines.length > 10) lines.shift(); // Keep max 10 lines
  logEl.textContent = lines.join("\n");
}

const activeAddressLoads = new Set();

function logAddressLoading(load, resumed = false) {
  const { address, chain, level, received } = load;
  const progress = resumed && received !== null ? ` (${received} tx received so far)` : "";
  appendLoaderLog(`🔄 Loading tx for ${address.slice(0, 4)}…${address.slice(-4)} on ${chain} depth ${level}…${progress}`);
}

function logResumedAddressLoads() {
  for (const load of activeAddressLoads) logAddressLoading(load, true);
}

function getColorByName(name) {
  if (!name || name === "noname") return "hsl(300, 100%, 65%)";
  if (!nameColorMap.has(name)) {
    const hue = Array.from(name).reduce((acc, char) => acc + char.charCodeAt(0), 0) % 360;
    nameColorMap.set(name, `hsl(${hue}, 100%, 60%)`);
  }
  return nameColorMap.get(name);
}

function getBrightColorByName(name) {
  if (!name || name === "noname") return "#F984EF";
  if (!nameColorMap.has(name)) {
    const hash = Array.from(name).reduce((acc, char) => acc + char.charCodeAt(0), 0);
    const hue = hash % 360;

    // Convert HSL( hue, 100%, 65% ) to HEX:
    const hex = hslToHex(hue, 100, 65);
    nameColorMap.set(name, hex);
  }
  return nameColorMap.get(name);
}

function getColorByDegree(degree, minDeg, maxDeg, chain) {
  const chainBaseHSL = {
    solana: [280, 100, 70],
    tezos: [215, 100, 55],
    starknet: [260, 100, 55],
    mina: [180, 50, 45],
    "mina-devnet": [174, 58, 54],
    bitcoin: [34, 93, 54],
    ...Object.fromEntries(EVM_CHAINS.map(chainName => [chainName, EVM_CHAIN_CONFIG[chainName].color]))
  };

  const [baseHue, baseSat, baseLight] = chainBaseHSL[chain] || [300, 100, 50];

  if (maxDeg === minDeg) return hslToHex(baseHue, baseSat, baseLight);

  const ratio = (degree - minDeg) / (maxDeg - minDeg);
  const hue = baseHue;
  const saturation = baseSat - ratio * 20;
  const lightness = baseLight + ratio * 20;

  return hslToHex(hue, saturation, lightness);
}

function getNodeChains(node, data = graph.getNodeAttributes(node)) {
  const storedChains = data?.chains instanceof Set
    ? [...data.chains]
    : Array.isArray(data?.chains)
      ? data.chains
      : data?.chains
        ? [data.chains]
        : [];
  const edgeChains = graph.edges(node)
    .map(edge => graph.getEdgeAttribute(edge, "blockchain"))
    .filter(Boolean);
  return [...new Set(
    [...storedChains, data?.blockchain, ...edgeChains]
      .filter(value => typeof value === "string" && value.trim())
      .map(value => value.toLowerCase())
  )];
}

function getDominantNodeChain(node, data = graph.getNodeAttributes(node), fallbackChain = selectedBlockchain) {
  const chains = getNodeChains(node, data);
  const connectionCounts = new Map(chains.map(chainName => [chainName, 0]));
  graph.edges(node).forEach(edge => {
    const edgeChain = graph.getEdgeAttribute(edge, "blockchain");
    if (!edgeChain) return;
    const normalizedChain = String(edgeChain).toLowerCase();
    connectionCounts.set(normalizedChain, (connectionCounts.get(normalizedChain) || 0) + 1);
  });
  return chains.reduce((dominant, chainName) =>
    (connectionCounts.get(chainName) || 0) > (connectionCounts.get(dominant) || 0) ? chainName : dominant,
  chains[0] || String(fallbackChain || "mina").toLowerCase());
}

function refreshNodeChainColors(fallbackChain = selectedBlockchain) {
  if (!graph?.order) return;
  const degrees = graph.nodes().map(node => graph.degree(node));
  const minDegree = Math.min(...degrees);
  const maxDegree = Math.max(...degrees);

  graph.forEachNode((node, data) => {
    const chains = getNodeChains(node, data);
    const dominantChain = getDominantNodeChain(node, data, fallbackChain);
    const color = ["mina", "mina-devnet"].includes(dominantChain)
      ? getBrightColorByName(data.name || "noname")
      : getColorByDegree(graph.degree(node), minDegree, maxDegree, dominantChain);
    graph.setNodeAttribute(node, "chains", chains.length ? chains : [dominantChain]);
    graph.setNodeAttribute(node, "dominantChain", dominantChain);
    graph.setNodeAttribute(node, "colorByDegree", color);
    graph.setNodeAttribute(node, "originalColor", color);
    const customColor = data.customColor || getPersistedNodeCustomColor(node);
    if (customColor) graph.setNodeAttribute(node, "customColor", customColor);
    graph.setNodeAttribute(node, "color", customColor || color);
  });
}


// Converts HSL to HEX
function hslToHex(h, s, l) {
  s /= 100;
  l /= 100;

  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n =>
    Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));

  return `#${[f(0), f(8), f(4)]
    .map(x => x.toString(16).padStart(2, "0"))
    .join("")}`;
}




function updateLayoutProgressBar(percent) {
  const bar = document.getElementById("progress-bar");
  const text = document.getElementById("progress-text");

  bar.max = 100;
  bar.value = percent;
  text.textContent = percent + "%";
}

function setLayoutUiState(state, message = "") {
  const button = document.getElementById("layout-toggle-btn");
  const sidebarButton = document.getElementById("layout-sidebar-toggle-btn");
  const progress = document.getElementById("layout-progress");
  const progressText = document.getElementById("layout-progress-text");
  const info = document.getElementById("layout-info");

  if (button) {
    const running = state === "running";
    button.classList.toggle("is-running", running);
    button.setAttribute("aria-pressed", String(running));
    button.setAttribute("aria-label", running ? "Stop current layout" : "Apply current layout");
    button.title = running
      ? "Stop current layout (L); hold or right-click to choose an algorithm"
      : "Apply current layout (L); hold or right-click to choose an algorithm";
  }
  if (sidebarButton) {
    sidebarButton.textContent = state === "running" ? "Stop Layout" : "Apply Layout (L)";
    sidebarButton.setAttribute("aria-pressed", String(state === "running"));
  }
  if (progressText && message) progressText.textContent = message;
  if (info && state === "error") info.textContent = `Layout error: ${message}`;
  if (progress && state === "stopped") progress.value = 0;
}

class LayoutController {
  constructor() {
    this.worker = null;
    this.runId = 0;
    this.algorithm = null;
    this.origin = null;
  }

  stop({ message = "Stopped", remember = false } = {}) {
    this.runId++;
    if (this.worker) this.worker.terminate();
    this.worker = null;
    layoutWorker = null;
    isLayoutRunning = false;
    if (remember && this.algorithm) previousLayout = this.algorithm;
    this.algorithm = null;
    this.origin = null;
    currentLayout = null;
    recenterAfterLayout = false;
    setLayoutUiState("stopped", message);
    adaptiveViewportManager?.resume("layout-stop");
  }

  run({ iterationsOverride = null, origin = "manual" } = {}) {
    this.stop({ message: "0%" });

    // A custom bounding box is useful only while a node is actively dragged.
    // Never let a stale drag normalization constrain a new layout.
    renderer?.setCustomBBox(null);

    if (window.location.protocol === "file:") {
      const message = "Layouts require the local server: run `npm run dev`, then open http://127.0.0.1:8765";
      setLayoutUiState("error", message);
      showErrorPopup(message);
      return;
    }

    adaptiveViewportManager?.suspend();

    const requestedIterations = Math.max(1, iterationsOverride ?? (parseInt(document.getElementById("layout-iterations").value, 10) || 5000));
    const gravity = Math.max(0, parseFloat(document.getElementById("layout-gravity").value) || 0.01);
    const scale = Math.max(0.0001, parseFloat(document.getElementById("layout-scale").value) || 1000);
    const width = Math.max(1, parseInt(document.getElementById("layout-width").value, 10) || 2000);
    const height = Math.max(1, parseInt(document.getElementById("layout-height").value, 10) || 2000);
    const algorithm = document.getElementById("layout-algorithm").value;
    const layoutScope = document.getElementById("layout-scope")?.value || "all";
    const amountWeightedLayout = document.getElementById("layout-amount-weight-enabled")?.checked === true;
    const amountInfluence = Math.max(0, Math.min(1,
      (Number(document.getElementById("layout-amount-weight-influence")?.value) || 0) / 100
    ));
    const iterations = requestedIterations;
    const runId = ++this.runId;

    let workerFile = "fruchtermanReingold.js";
    const settings = { iterations, gravity, scalingRatio: scale, width, height };
    settings.amountWeightedLayout = amountWeightedLayout;

    if (algorithm === "fa") {
      workerFile = "forceAtlas.js";
      settings.linLogMode = document.getElementById("layout-linlog")?.checked || false;
      settings.outboundAttractionDistribution = document.getElementById("layout-outbound")?.checked || false;
      settings.strongGravityMode = document.getElementById("layout-strong-gravity")?.checked || false;
      settings.preventOverlap = document.getElementById("layout-prevent-overlap")?.checked ?? true;
    } else if (algorithm === "spacious") {
      workerFile = "spaciousLayout.js";
      settings.preventOverlap = true;
    } else if (algorithm === "ord") {
      workerFile = "openOrd.js";
      settings.edgeWeightInfluence = parseFloat(document.getElementById("layout-ewi")?.value) || 0;
      settings.coolingFactor = parseFloat(document.getElementById("layout-cooling")?.value) || 0.95;
      settings.attractionMultiplier = parseFloat(document.getElementById("layout-attraction")?.value) || 0.1;
      settings.repulsionMultiplier = parseFloat(document.getElementById("layout-repulsion")?.value) || 1;
    }

    const visibleSubset = layoutScope === "visible" ? getActiveGraphSubset() : null;
    const layoutEdges = visibleSubset ? visibleSubset.edges : graph.edges();
    const layoutNodeIds = visibleSubset ? visibleSubset.nodes : graph.nodes();
    const layoutNodeSet = new Set(layoutNodeIds);
    // Deliberately skip every amount calculation while disabled. In that mode
    // workers receive the exact same stored edge weights as before this option.
    const amountWeightedEdges = amountWeightedLayout
      ? (visibleSubset?.edges || getActiveGraphSubset().edges)
      : null;
    const amountWeights = amountWeightedLayout
      ? buildAmountWeightedLayoutEdgeWeights(amountWeightedEdges, amountInfluence)
      : null;

    // Keep the collision radii sent to layout workers aligned with the sizes
    // that Sigma actually renders. This matters after filters, where the
    // visible degree can differ substantially from the stored graph degree.
    if (layoutScope === "visible") rebuildVisibleGraphMetrics();

    if (previousLayout === "ord" && algorithm !== "ord") {
      layoutNodeIds.forEach(id => {
        graph.setNodeAttribute(id, "x", Math.random() * width);
        graph.setNodeAttribute(id, "y", Math.random() * height);
      });
      renderer.refresh();
    }

    const worker = new Worker(`./scripts/${workerFile}`);
    this.worker = worker;
    layoutWorker = worker;
    this.algorithm = algorithm;
    this.origin = origin;
    currentLayout = algorithm;
    isLayoutRunning = true;
    setLayoutUiState("running", "0%");

    const layoutLabel = origin === "manual" ? "Manual" : "Automatic";
    const scopeLabel = layoutScope === "visible" ? ` · ${layoutNodeIds.length}/${graph.order} visible nodes` : "";
    document.getElementById("layout-info").textContent = `${layoutLabel} layout: ${iterations} iterations${scopeLabel}`;

    const nodes = layoutNodeIds.map(id => ({
      id,
      x: graph.getNodeAttribute(id, "x"),
      y: graph.getNodeAttribute(id, "y"),
      size: layoutScope === "visible"
        ? (nodeVisualSizes.get(id) ?? calculateDensityAwareNodeSize(graph.degree(id), layoutNodeIds.length))
        : calculateDensityAwareNodeSize(graph.degree(id), layoutNodeIds.length)
    }));
    const edges = layoutEdges.filter(id =>
      layoutNodeSet.has(graph.source(id)) && layoutNodeSet.has(graph.target(id))
    ).map(id => ({
      source: graph.source(id),
      target: graph.target(id),
      weight: amountWeightedLayout
        ? (amountWeights.get(id) ?? 1)
        : (graph.getEdgeAttribute(id, "weight") ?? 1)
    }));
    let lastRenderTime = 0;
    const renderInterval = algorithm === "spacious" ? 80 : 300;

    const restoreInitialPositions = () => {
      for (const node of nodes) {
        if (!graph.hasNode(node.id)) continue;
        if (Number.isFinite(node.x)) graph.setNodeAttribute(node.id, "x", node.x);
        if (Number.isFinite(node.y)) graph.setNodeAttribute(node.id, "y", node.y);
      }
      renderer?.refresh();
    };

    const applyPositions = (positions, packed = false) => {
      if (packed) {
        const positionCount = Math.min(nodes.length, Math.floor(positions.length / 2));
        for (let index = 0; index < positionCount; index++) {
          const id = nodes[index].id;
          const x = positions[index * 2];
          const y = positions[index * 2 + 1];
          if (!graph.hasNode(id) || !Number.isFinite(x) || !Number.isFinite(y)) continue;
          graph.setNodeAttribute(id, "x", x);
          graph.setNodeAttribute(id, "y", y);
        }
        return;
      }
      for (const id in positions) {
        if (!graph.hasNode(id)) continue;
        const { x, y } = positions[id];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        graph.setNodeAttribute(id, "x", x);
        graph.setNodeAttribute(id, "y", y);
      }
    };

    worker.onmessage = event => {
      if (runId !== this.runId || worker !== this.worker) return;
      const { type, progress, positions, packed = false } = event.data;
      if (type === "progress") {
        const percent = Math.min(99, Math.round(progress * 100));
        document.getElementById("layout-progress").value = percent;
        setLayoutUiState("running", `${percent}%`);
        const now = performance.now();
        if (positions && now - lastRenderTime > renderInterval) {
          applyPositions(positions, packed);
          renderer.refresh();
          lastRenderTime = now;
        }
      } else if (type === "done") {
        if (algorithm === "spacious") {
          const expectedCoordinates = packed ? nodes.length * 2 : nodes.length;
          const receivedCoordinates = packed
            ? Math.floor((positions?.length || 0))
            : Object.keys(positions || {}).length;
          const valid = receivedCoordinates === expectedCoordinates && (packed
            ? Array.from(positions).every(Number.isFinite)
            : nodes.every(node => {
                const position = positions?.[node.id];
                return Number.isFinite(position?.x) && Number.isFinite(position?.y);
              }));
          if (!valid) {
            const message = "Spacious layout returned invalid positions; the graph was left unchanged.";
            console.error(message);
            restoreInitialPositions();
            this.stop({ message });
            setLayoutUiState("error", message);
            showErrorPopup(message);
            return;
          }
        }
        applyPositions(positions, packed);
        renderer.refresh();
        document.getElementById("layout-progress").value = 100;
        previousLayout = algorithm;
        this.worker = null;
        layoutWorker = null;
        this.algorithm = null;
        this.origin = null;
        currentLayout = null;
        isLayoutRunning = false;
        worker.terminate();
        setLayoutUiState("completed", "100%");
        // Sigma updates its normalized extent and camera matrix on the frames
        // following the last worker positions. Resume adaptive fitting only
        // after both frames, matching the stable state otherwise reached by a
        // browser resize.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (runId !== this.runId || isLayoutRunning) return;
          renderer?.refresh();
          if (adaptiveViewportManager?.enabled) {
            adaptiveViewportManager.resume("layout-complete", layoutNodeIds);
          } else if (algorithm === "spacious") {
            fitGraphNodesInViewport(layoutNodeIds);
          } else {
            centerGraphInViewport({ trackLayout: false });
          }
        }));
        // Layout completion already performs the one authoritative fit above,
        // using the exact node snapshot sent to the worker. A second legacy
        // recenter here could race the adaptive passes after fetch-selected
        // and move the finished Spacious result partly outside the viewport.
        recenterAfterLayout = false;
      }
    };

    worker.onerror = event => {
      if (runId !== this.runId || worker !== this.worker) return;
      console.error("Layout worker failed", event);
      const message = event.message || "Worker failure";
      if (algorithm === "spacious") restoreInitialPositions();
      this.stop({ message });
      setLayoutUiState("error", message);
    };

    worker.postMessage({ nodes, edges, settings });
  }
}

function calculateNormalizedCenter(allPositions, visiblePositions) {
  const finite = position => Number.isFinite(position?.x) && Number.isFinite(position?.y);
  const all = allPositions.filter(finite);
  const visible = visiblePositions.filter(finite);
  if (all.length === 0 || visible.length === 0) return { x: 0.5, y: 0.5 };

  const extent = positions => positions.reduce((bounds, position) => ({
    minX: Math.min(bounds.minX, position.x),
    maxX: Math.max(bounds.maxX, position.x),
    minY: Math.min(bounds.minY, position.y),
    maxY: Math.max(bounds.maxY, position.y)
  }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });

  const allExtent = extent(all);
  const visibleExtent = extent(visible);
  const normalizationScale = Math.max(
    allExtent.maxX - allExtent.minX,
    allExtent.maxY - allExtent.minY,
    1
  );
  const allCenterX = (allExtent.minX + allExtent.maxX) / 2;
  const allCenterY = (allExtent.minY + allExtent.maxY) / 2;
  const visibleCenterX = (visibleExtent.minX + visibleExtent.maxX) / 2;
  const visibleCenterY = (visibleExtent.minY + visibleExtent.maxY) / 2;

  return {
    x: 0.5 + (visibleCenterX - allCenterX) / normalizationScale,
    y: 0.5 + (visibleCenterY - allCenterY) / normalizationScale
  };
}

function getRecenteringNodePositions(nodeIds = null) {
  const allPositions = [];
  const visiblePositions = [];
  const centeredNodes = new Set(nodeIds || getAdaptiveViewportNodeIds());

  graph.forEachNode((node, attributes) => {
    const position = { x: Number(attributes.x), y: Number(attributes.y) };
    allPositions.push(position);
    if (centeredNodes.has(node)) visiblePositions.push(position);
  });
  return { allPositions, visiblePositions: visiblePositions.length > 0 ? visiblePositions : allPositions };
}

function getSidePanelCoveredWidth(panelWidth, viewportWidth, compactViewport) {
  if (compactViewport || !Number.isFinite(panelWidth) || !Number.isFinite(viewportWidth)) return 0;
  if (panelWidth <= 0 || viewportWidth <= 0 || panelWidth >= viewportWidth * 0.8) return 0;
  return Math.min(panelWidth, viewportWidth);
}

function applyGraphRecentering(nodeIds = null) {
  if (!renderer || !graph?.order) return;
  const camera = renderer.getCamera();
  const { ratio, angle } = camera.getState();
  const { allPositions, visiblePositions } = getRecenteringNodePositions(nodeIds);
  const graphCenter = calculateNormalizedCenter(allPositions, visiblePositions);
  const dimensions = renderer.getDimensions();
  const insets = getGraphViewportInsets();
  const desiredViewportCenter = {
    x: insets.left + Math.max(0, dimensions.width - insets.left - insets.right) / 2,
    y: insets.top + Math.max(0, dimensions.height - insets.top - insets.bottom) / 2
  };
  const centeredState = { ...graphCenter, ratio, angle };
  const pointAtDesiredCenter = renderer.viewportToFramedGraph(desiredViewportCenter, {
    cameraState: centeredState
  });

  camera.setState({
    x: graphCenter.x + graphCenter.x - pointAtDesiredCenter.x,
    y: graphCenter.y + graphCenter.y - pointAtDesiredCenter.y,
    ratio,
    angle
  });
}

function centerGraphInViewport({ trackLayout = true, nodeIds = null } = {}) {
  if (!renderer) return;
  if (trackLayout && isLayoutRunning) recenterAfterLayout = true;

  // Refresh Sigma's normalization before using the current graph coordinates,
  // then repeat once on the next frame in case the refresh was scheduled.
  renderer.refresh();
  applyGraphRecentering(nodeIds);
  requestAnimationFrame(() => applyGraphRecentering(nodeIds));
}

function fitGraphNodesInViewport(nodeIds, marginPercent = 0.06) {
  if (!renderer || !graph || !Array.isArray(nodeIds) || nodeIds.length === 0) return;
  const camera = renderer.getCamera();
  const state = camera.getState();
  const points = nodeIds
    .filter(node => graph.hasNode(node))
    .map(node => {
      const point = renderer.graphToViewport({
        x: Number(graph.getNodeAttribute(node, "x")),
        y: Number(graph.getNodeAttribute(node, "y"))
      });
      const renderedRadius = nodeVisualSizes.get(node) ??
        calculateDensityAwareNodeSize(graph.degree(node), nodeIds.length);
      return { ...point, radius: Math.max(1, Number(renderedRadius) || 1) };
    })
    .filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y));
  if (points.length < 2) {
    centerGraphInViewport({ trackLayout: false, nodeIds });
    return;
  }

  const dimensions = renderer.getDimensions();
  const insets = getGraphViewportInsets();
  const usableWidth = Math.max(1, dimensions.width - insets.left - insets.right);
  const usableHeight = Math.max(1, dimensions.height - insets.top - insets.bottom);
  // Node sizes are screen-space radii in Sigma. Include them in the measured
  // extent so large hubs do not end up clipped or hidden beneath UI panels.
  const spanX = Math.max(1,
    Math.max(...points.map(point => point.x + point.radius)) -
    Math.min(...points.map(point => point.x - point.radius))
  );
  const spanY = Math.max(1,
    Math.max(...points.map(point => point.y + point.radius)) -
    Math.min(...points.map(point => point.y - point.radius))
  );
  const availableWidth = usableWidth * Math.max(0.1, 1 - marginPercent * 2);
  const availableHeight = usableHeight * Math.max(0.1, 1 - marginPercent * 2);
  const scale = Math.min(availableWidth / spanX, availableHeight / spanY);
  if (Number.isFinite(scale) && scale > 0 && Number.isFinite(state.ratio)) {
    camera.setState({ ratio: Math.max(0.01, Math.min(100, state.ratio / scale)) });
  }
  renderer.refresh();
  requestAnimationFrame(() => centerGraphInViewport({ trackLayout: false, nodeIds }));
}

function bindCameraControls() {
  if (cameraControlsBound || !zoomSlider?.noUiSlider || !rotateSlider?.noUiSlider) return;
  cameraControlsBound = true;

  zoomSlider.noUiSlider.on('update', (values, handleIndex) => {
    if (!renderer || syncingCameraControls) return;
    renderer.getCamera().setState({ ratio: parseFloat(values[handleIndex]) });
  });

  // `slide` is emitted after noUiSlider has calculated the new value. This
  // covers handle drags as well as clicks on the rail and keeps the panel
  // offset correct for the new zoom ratio.
  zoomSlider.noUiSlider.on('slide', () => centerGraphInViewport());
  zoomSlider.noUiSlider.on('change', () => centerGraphInViewport());

  rotateSlider.noUiSlider.on('update', (values, handleIndex) => {
    if (!renderer || syncingCameraControls) return;
    const angle = parseFloat(values[handleIndex]) * Math.PI / 180;
    renderer.getCamera().setState({ angle });
  });
}

function syncControlsFromCamera(state) {
  if (!zoomSlider?.noUiSlider || !rotateSlider?.noUiSlider || !state) return;
  const ratio = Math.min(5, Math.max(0.25, Number(state.ratio) || 1));
  const degrees = ((Number(state.angle) || 0) * 180 / Math.PI + 360) % 360;
  const currentRatio = Number(zoomSlider.noUiSlider.get());
  const currentDegrees = Number(rotateSlider.noUiSlider.get());
  const ratioChanged = Math.abs(currentRatio - ratio) > 0.001;
  const angularDifference = Math.abs(currentDegrees - degrees);
  const angleChanged = Math.min(angularDifference, 360 - angularDifference) > 0.25;
  if (!ratioChanged && !angleChanged) return;
  syncingCameraControls = true;
  try {
    if (ratioChanged) zoomSlider.noUiSlider.set(ratio);
    if (angleChanged) rotateSlider.noUiSlider.set(degrees);
  } finally {
    syncingCameraControls = false;
  }
}

function bindCameraStateToControls() {
  if (!renderer || !zoomSlider?.noUiSlider || !rotateSlider?.noUiSlider) return;
  const camera = renderer.getCamera();
  if (!cameraControlBoundCameras.has(camera)) {
    cameraControlBoundCameras.add(camera);
    camera.on("updated", syncControlsFromCamera);
  }
  syncControlsFromCamera(camera.getState());
}

function syncCameraControlsToRenderer() {
  if (!renderer || !zoomSlider?.noUiSlider || !rotateSlider?.noUiSlider) return;
  const ratio = parseFloat(zoomSlider.noUiSlider.get());
  const angle = parseFloat(rotateSlider.noUiSlider.get()) * Math.PI / 180;
  renderer.getCamera().setState({ ratio, angle });
  bindCameraStateToControls();
}

function getRotatedPanDelta(key, step, angle) {
  const screenDirections = {
    ArrowLeft: { x: step, y: 0 },
    ArrowRight: { x: -step, y: 0 },
    ArrowUp: { x: 0, y: -step },
    ArrowDown: { x: 0, y: step }
  };
  const direction = screenDirections[key];
  if (!direction) return null;

  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: direction.x * cos - direction.y * sin,
    y: direction.x * sin + direction.y * cos
  };
}

function handleGraphKeyboardNavigation(event) {
  if (!renderer || document.activeElement !== sigmaContainer) return false;

  if (event.key.toLowerCase() === "c") {
    centerGraphInViewport();
    event.preventDefault();
    return true;
  }

  if (!event.key.startsWith("Arrow")) return false;

  const camera = renderer.getCamera();
  const state = camera.getState();
  const panStep = 0.08 * state.ratio;
  const rotationStep = 5 * Math.PI / 180;
  let nextState;

  if (event.shiftKey) {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      const angle = (state.angle + direction * rotationStep + 2 * Math.PI) % (2 * Math.PI);
      nextState = { angle };
    } else {
      const factor = event.key === "ArrowUp" ? 0.85 : 1 / 0.85;
      const ratio = Math.min(5, Math.max(0.25, state.ratio * factor));
      nextState = { ratio };
    }
  } else {
    const delta = getRotatedPanDelta(event.key, panStep, state.angle);
    nextState = delta ? { x: state.x + delta.x, y: state.y + delta.y } : null;
  }

  if (nextState) camera.setState(nextState);
  event.preventDefault();
  return true;
}

const layoutController = new LayoutController();

function stopLayoutInWorker() {
  layoutController.stop({ remember: true });
}


function runLayoutInWorker() {
  layoutController.run({ origin: "manual" });
}

function initializeLayoutAlgorithmMenu() {
  const button = document.getElementById("layout-toggle-btn");
  const menu = document.getElementById("layout-algorithm-menu");
  const select = document.getElementById("layout-algorithm");
  const controlsElement = document.getElementById("controls");
  const adaptiveMenuToggle = document.getElementById("layout-menu-adaptive-viewport");
  const adaptiveSettingsCheckbox = document.getElementById("adaptive-viewport-enabled");
  if (!button || !menu || !select || button.dataset.longPressInitialized === "true") return;
  button.dataset.longPressInitialized = "true";

  const holdDelay = 600;
  const moveTolerance = 10;
  let holdTimer = 0;
  let pointerStart = null;
  let suppressNextClick = false;

  const positionMenu = () => {
    const buttonRect = button.getBoundingClientRect();
    const controlsRect = controlsElement?.getBoundingClientRect() || { left: 0 };
    const menuWidth = menu.offsetWidth || 230;
    const desiredLeft = buttonRect.left - controlsRect.left;
    const maximumLeft = Math.max(6, window.innerWidth - menuWidth - 6);
    menu.style.left = `${Math.max(6, Math.min(desiredLeft, maximumLeft))}px`;
  };

  const setMenuOpen = open => {
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (!open) return;
    menu.querySelectorAll("[data-layout-algorithm]").forEach(option => {
      const selected = option.dataset.layoutAlgorithm === select.value;
      option.setAttribute("aria-checked", String(selected));
      option.classList.toggle("is-selected", selected);
    });
    if (adaptiveMenuToggle && adaptiveSettingsCheckbox) {
      const adaptiveEnabled = adaptiveSettingsCheckbox.checked;
      adaptiveMenuToggle.setAttribute("aria-checked", String(adaptiveEnabled));
      adaptiveMenuToggle.classList.toggle("is-active", adaptiveEnabled);
    }
    requestAnimationFrame(() => {
      positionMenu();
      menu.querySelector(".is-selected")?.focus({ preventScroll: true });
    });
  };

  const cancelHold = () => {
    if (holdTimer) window.clearTimeout(holdTimer);
    holdTimer = 0;
    pointerStart = null;
  };

  button.addEventListener("pointerdown", event => {
    if (event.button !== undefined && event.button !== 0) return;
    cancelHold();
    if (event.pointerId !== undefined) button.setPointerCapture?.(event.pointerId);
    pointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
    holdTimer = window.setTimeout(() => {
      holdTimer = 0;
      suppressNextClick = true;
      setMenuOpen(true);
      navigator.vibrate?.(20);
    }, holdDelay);
  });

  button.addEventListener("pointermove", event => {
    if (!pointerStart || pointerStart.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > moveTolerance) cancelHold();
  });
  const finishHold = event => {
    if (event.pointerId !== undefined && button.hasPointerCapture?.(event.pointerId)) {
      button.releasePointerCapture(event.pointerId);
    }
    cancelHold();
  };
  button.addEventListener("pointerup", finishHold);
  button.addEventListener("pointercancel", finishHold);
  button.addEventListener("contextmenu", event => {
    event.preventDefault();
    cancelHold();
    setMenuOpen(true);
  });
  button.addEventListener("click", event => {
    if (!suppressNextClick) return;
    suppressNextClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  menu.addEventListener("click", event => {
    const option = event.target.closest("[data-layout-algorithm]");
    if (!option) return;
    select.value = option.dataset.layoutAlgorithm;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    saveLayoutSettings(select.value);
    setMenuOpen(false);
    runLayoutInWorker();
  });

  adaptiveMenuToggle?.addEventListener("click", event => {
    event.stopPropagation();
    if (!adaptiveSettingsCheckbox) return;
    const adaptiveEnabled = adaptiveMenuToggle.getAttribute("aria-checked") !== "true";
    adaptiveMenuToggle.setAttribute("aria-checked", String(adaptiveEnabled));
    adaptiveMenuToggle.classList.toggle("is-active", adaptiveEnabled);
    adaptiveSettingsCheckbox.checked = adaptiveEnabled;
    adaptiveSettingsCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
  });

  menu.addEventListener("keydown", event => {
    const options = [...menu.querySelectorAll("[data-layout-algorithm]")];
    const currentIndex = options.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      setMenuOpen(false);
      button.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      options[(currentIndex + direction + options.length) % options.length]?.focus();
    }
  });

  // Foreground Firebase messages do not necessarily pass through the active
  // service worker, so fcm-init forwards the same payload through this event.
  window.addEventListener("minagraph-push-received", event => {
    queueLiveViewNotification(event.detail);
  });

  button.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    setMenuOpen(true);
  });
  const closeMenuFromOutside = event => {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) setMenuOpen(false);
  };
  // Mobile browsers can hand a graph gesture to Sigma without emitting the
  // synthetic click observed on desktop. Capture the initial primary pointer
  // contact so any tap outside closes the popover consistently.
  document.addEventListener("pointerdown", event => {
    if (event.button !== undefined && event.button !== 0) return;
    closeMenuFromOutside(event);
  }, true);
  document.addEventListener("click", closeMenuFromOutside);
  window.addEventListener("resize", () => {
    if (!menu.hidden) positionMenu();
  });
}


function updateProgress() {
  const bar = document.getElementById("progress-bar");
  bar.max = totalSteps;
  bar.value = currentStep;
}

let lastApiErrorPopup = { signature: "", timestamp: 0 };

function closeErrorPopup() {
  const popup = document.getElementById("error-popup");
  if (!popup) return;
  popup.hidden = true;
}

function showErrorPopup(message, { title = "Request failed", advice = "" } = {}) {
  const popup = document.getElementById("error-popup");
  const titleBox = document.getElementById("error-title");
  const msgBox = document.getElementById("error-message");
  const adviceBox = document.getElementById("error-advice");
  if (!popup || !msgBox) return;
  if (titleBox) titleBox.textContent = title;
  msgBox.textContent = message;
  if (adviceBox) {
    adviceBox.textContent = advice;
    adviceBox.hidden = !advice;
  }
  popup.hidden = false;
  document.getElementById("error-popup-close")?.focus({ preventScroll: true });
}

function getApiErrorStatus(error) {
  const directStatus = Number(error?.status);
  if (Number.isInteger(directStatus) && directStatus >= 400 && directStatus <= 599) return directStatus;
  const match = String(error?.message || error || "").match(/\b(4\d\d|5\d\d)\b/);
  return match ? Number(match[1]) : null;
}

function showApiError(error, provider = "API") {
  const status = getApiErrorStatus(error);
  const rawMessage = String(error?.message || error || "Unknown API error");
  const isRateLimited = status === 429;
  const title = isRateLimited ? "API rate limit reached" : `${provider} request failed`;
  const message = isRateLimited
    ? `${provider} returned HTTP 429 (too many requests).`
    : rawMessage;
  const advice = isRateLimited
    ? "Reduce the number of nodes or transactions requested, wait a few minutes, then try again."
    : "Check your connection and request parameters, then try again.";
  const signature = `${status || "unknown"}:${provider}:${message}`;
  const now = Date.now();
  if (now - lastApiErrorPopup.timestamp < 3000 ||
      (lastApiErrorPopup.signature === signature && now - lastApiErrorPopup.timestamp < 8000)) return;
  lastApiErrorPopup = { signature, timestamp: now };
  showErrorPopup(message, { title, advice });
}

async function createApiHttpError(response, provider = "API") {
  let responseMessage = "";
  try {
    const body = await response.text();
    if (body) {
      try {
        const json = JSON.parse(body);
        responseMessage = json?.error?.message || json?.message || json?.result || "";
      } catch {
        responseMessage = body.slice(0, 300);
      }
    }
  } catch {
    // The HTTP status is sufficient when the body cannot be read.
  }
  const suffix = responseMessage ? ` — ${responseMessage}` : "";
  const error = new Error(`${provider} error: ${response.status} ${response.statusText || ""}${suffix}`.trim());
  error.status = response.status;
  error.provider = provider;
  return error;
}

async function assertApiResponse(response, provider = "API") {
  if (!response.ok) throw await createApiHttpError(response, provider);
  return response;
}

async function log_api_call (bc) {
  const res = await fetch(`https://www.akirion.com:4664/proxy?url=https://webapp.minagraph.com/api/log.json?bc=${bc}`, {
      method: "GET",
      headers: {
          'x-api-key': '755beb7f-24bc-4ead-924c-031e89af6d89',
          "Content-Type": "application/json"
      }
  });
  
  if (!res.ok) {
      throw new Error(`API error: ${res.status} ${res.statusText}`);
  }
} 


function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function getSolCommandType(tx) {
  const instructions = tx.transaction.message.instructions || [];

  for (const inst of instructions) {
    // Handle parsed instructions (system, token, etc.)
    if (inst.parsed?.type) {
      const type = inst.parsed.type.toLowerCase();

      if (inst.program === "system" && type === "transfer") return "transfer";
      if (inst.program === "spl-token" && type === "transfer") return "token_transfer";
      if (inst.program === "stake") return "stake";
      if (inst.program === "vote") return "vote";
      if (inst.program === "memo") return "memo";
    }

    // Handle raw programId-based logic
    const programId = inst.programId;
    if (programId === "11111111111111111111111111111111") return "transfer"; // system
    if (programId.startsWith("Tokenkeg")) return "token_transfer"; // SPL Token Program
    if (programId.startsWith("Stake111")) return "stake";
    if (programId.startsWith("Vote111")) return "vote";
    if (programId.startsWith("MemoSq4")) return "memo";
    if (programId.startsWith("BPFLoader")) return "contract_deploy";
    if (programId.startsWith("metaqb")) return "nft_mint";
    if (programId.startsWith("cmtDvXum")) return "nft_collection";
    if (programId.startsWith("9xQeW")) return "serum_order"; // Serum DEX
    if (programId.startsWith("RVKd61")) return "raydium_swap";
  }

  return "contract_call"; // fallback
}

function getTezosCommandType(op) {
  if (op.type === 'delegation') return { command_type: 'delegate', contract_call_entrypoint: null };
  if (op.type === 'reveal') return { command_type: 'reveal', contract_call_entrypoint: null };
  if (op.type === 'origination') return { command_type: 'contract_creation', contract_call_entrypoint: null };
  if (op.type === 'transaction') {
    if (!op.target) return { command_type: 'contract_call', contract_call_entrypoint: null };

    const entrypoint = op.parameter?.entrypoint;

    if (entrypoint) {
      // Handling contract calls (everything starting with "contract_call:")
      if (entrypoint.startsWith("contract_call:")) {
        return { command_type: 'contract_call', contract_call_entrypoint: entrypoint };
      }

      // For other known specific cases
      switch (entrypoint) {
        case 'transfer': return { command_type: 'token_transfer', contract_call_entrypoint: null };
        case 'mint': return { command_type: 'token_mint', contract_call_entrypoint: null };
        case 'burn': return { command_type: 'token_burn', contract_call_entrypoint: null };
        case 'update_operators': return { command_type: 'update_operators', contract_call_entrypoint: null };
        case 'set_delegate': return { command_type: 'set_delegate', contract_call_entrypoint: null };
        case 'withdraw': return { command_type: 'withdraw', contract_call_entrypoint: null };
        case 'deposit': return { command_type: 'deposit', contract_call_entrypoint: null };
        case 'default': return { command_type: 'contract_call', contract_call_entrypoint: null }; // Default case for contract calls
        default: return { command_type: 'contract_call', contract_call_entrypoint: entrypoint }; // fallback for unknown entrypoints
      }
    }

    // Simple native tez transfer
    return { command_type: 'transfer', contract_call_entrypoint: null };
  }

  return { command_type: 'unknown', contract_call_entrypoint: null };
}


// Analyse les changements de balances pour trouver sender et receiver token
function getTokenTransferInfo(tx) {
  const result = {
    sender_key: null,
    receiver_key: null,
    token_receiver: null,
    token_contract: null,
    token_amount: null,
    token_decimals: null,
    token_name: null,
  };

  if (!tx.meta?.postTokenBalances || !tx.meta?.preTokenBalances) return result;

  const preByIndex = Object.fromEntries(tx.meta.preTokenBalances.map(p => [p.accountIndex, p]));
  const postByIndex = Object.fromEntries(tx.meta.postTokenBalances.map(p => [p.accountIndex, p]));

  for (const index in postByIndex) {
    const post = postByIndex[index];
    const pre = preByIndex[index];
    const change =
      (parseFloat(post.uiTokenAmount?.uiAmount || "0") -
        parseFloat(pre?.uiTokenAmount?.uiAmount || "0"));

    const account = tx.transaction.message.accountKeys[post.accountIndex];
    const owner = post.owner;
    const mint = post.mint;

    result.token_contract = mint;
    result.token_decimals = post.uiTokenAmount?.decimals || null;

    // optionnel : nom du token
    const cached = getKnownTokenInfo?.(mint);
    if (cached?.symbol) {
      result.token_name = cached.symbol;
    }

    if (change > 0) {
      result.receiver_key = owner;
      result.token_receiver = account.pubkey;
      result.token_amount = change.toString();  // ✅ ici le delta réel
    } else if (change < 0) {
      result.sender_key = owner;
    }
  }

  return result;
}

async function fetchSolanaTransactions(publicKey, limit, baseUrl, load = null) {
  const headers = {
    'x-api-key': '2c57fa11-3463-47fa-802d-116c2dfff660',
    "Content-Type": "application/json"
  };
  
  const transactions = [];

  const hasDateRange = FETCH_START_TIMESTAMP !== null || FETCH_END_TIMESTAMP !== null;
  const rpc = async (method, params) => {
    const signaturesRes = await fetchAlchemy(baseUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    });
    await assertApiResponse(signaturesRes, "Solana API");
    const signaturesJson = await signaturesRes.json();
    if (signaturesJson?.error) {
      const error = new Error(signaturesJson.error.message || "Solana API request failed");
      error.status = Number(signaturesJson.error.code) === 429 ? 429 : undefined;
      throw error;
    }
    return signaturesJson?.result;
  };
  const loadSignatures = async (address, maxPages) => {
    const signatures = [];
    let before;
    for (let pageCount = 0; !cancelRequested && pageCount < maxPages; pageCount++) {
      const pageLimit = hasDateRange ? 1000 : Math.min(1000, limit - signatures.length);
      if (pageLimit <= 0) break;
      const options = { limit: pageLimit };
      if (before) options.before = before;
      const page = await rpc("getSignaturesForAddress", [address, options]);
      if (!Array.isArray(page)) throw new Error("Invalid Solana signature response");
      signatures.push(...(hasDateRange ? page.filter(sig => isTransactionInFetchDateRange(sig)) : page));
      const oldest = page[page.length - 1];
      const oldestTimestamp = oldest ? getTransactionTimestampMs(oldest) : null;
      if (!oldest || page.length < pageLimit || signatures.length >= limit || oldest.signature === before ||
          (FETCH_START_TIMESTAMP !== null && oldestTimestamp !== null && oldestTimestamp < FETCH_START_TIMESTAMP)) break;
      before = oldest.signature;
    }
    return signatures;
  };

  const walletSignatures = await loadSignatures(publicKey, 200);
  const walletSignatureSet = new Set(walletSignatures.map(sig => sig.signature));
  const signatures = new Map(walletSignatures.map(sig => [sig.signature, sig]));
  const tokenPrograms = [
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
  ];
  if (!cancelRequested) {
    const lists = await Promise.allSettled(tokenPrograms.map(programId =>
      rpc("getTokenAccountsByOwner", [publicKey, { programId }, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }])
    ));
    const accounts = [...new Set(lists.flatMap(result =>
      result.status === "fulfilled" && Array.isArray(result.value?.value)
        ? result.value.value.map(account => account.pubkey).filter(Boolean) : []
    ))];
    if (accounts.length > 24) console.warn("Solana token history is limited to 24 open token accounts.");
    for (let offset = 0; !cancelRequested && offset < Math.min(accounts.length, 24); offset += 4) {
      const pages = await Promise.allSettled(accounts.slice(offset, offset + 4).map(address => loadSignatures(address, 3)));
      for (const result of pages) {
        if (result.status !== "fulfilled") continue;
        result.value.forEach(sig => {
          if (!signatures.has(sig.signature)) signatures.set(sig.signature, sig);
        });
      }
      if (pages.some(result => result.status === "rejected" && getApiErrorStatus(result.reason) === 429)) break;
    }
  }

  const orderedSignatures = [...signatures.values()].sort((a, b) => (b.slot ?? 0) - (a.slot ?? 0));
  for (const sig of orderedSignatures.slice(0, limit)) {
    if (cancelRequested) break;
    const txPayload = {
      jsonrpc: "2.0",
      id: 1,
      method: "getTransaction",
      params: [sig.signature, {
        encoding: "jsonParsed",
        commitment: "finalized",
        maxSupportedTransactionVersion: 1
      }]
    };

    let tx = null;
    try {
    const txRes = await fetchAlchemy(baseUrl, { method: "POST", headers, body: JSON.stringify(txPayload) });
    await assertApiResponse(txRes, "Solana API");
    const txJson = await txRes.json();
      if (txJson?.error) {
        const error = new Error(txJson.error.message || "Solana transaction request failed");
        error.status = Number(txJson.error.code) === 429 ? 429 : undefined;
        throw error;
      }
      tx = txJson?.result;
      if (!tx) throw new Error("No tx result");
      if (load) load.received++;
    } catch (err) {
      if (getApiErrorStatus(err) === 429) throw err;
      console.warn(`⚠️ Failed to fetch Solana tx ${sig.signature}: ${err.message}`);
      continue; // skip this tx and continue with others
    }


    const accountKeys = tx.transaction.message.accountKeys || [];
    const fallbackSender = accountKeys?.[0]?.pubkey || null;
    const blockTime = tx.blockTime ? `${tx.blockTime * 1000}` : null;
    const tokenAccountOnly = !walletSignatureSet.has(sig.signature);
    const command_type = tokenAccountOnly ? "token_transfer" : getSolCommandType(tx);

    console.log("Detected command type:", command_type, "for tx:", tx.transaction.signatures[0], " sender:", fallbackSender);



    let hasTokenTransfer = false;
    let hasSolTransfer = false;
    let hasStakeTransaction = false;

    // === 1. SPL TOKEN TRANSFERS ===
    const preToken = tx.meta?.preTokenBalances || [];
    const postToken = tx.meta?.postTokenBalances || [];
    const addTokenTransfer = (sender, receiver, tokenAccount, tokenMint, tokenDecimals, tokenAmount, transferId = null) => {
      const tokenName = getKnownTokenInfo?.(tokenMint)?.symbol || null;
      transactions.push({
        blockchain: 'solana',
        block_id: tx.slot,
        height: tx.slot,
        timestamp: blockTime,
        hash: tx.transaction.signatures[0],
        command_type: "token_transfer",
        label: "token_transfer",
        amount: "0",
        fee: tx.meta?.fee?.toString() || "0",
        memo: "",
        status: tx.meta?.err ? "failed" : "applied",
        failure_reason: tx.meta?.err ? JSON.stringify(tx.meta.err) : null,
        sender_key: sender,
        receiver_key: receiver,
        sender_name: "noname",
        receiver_name: "noname",
        fee_payer_key: fallbackSender,
        chain_status: "canonical",
        block_hash: tx.slot,
        token_contract: tokenMint,
        token_receiver: tokenAccount,
        token_amount: tokenAmount,
        token_name: tokenName,
        token_decimals: tokenDecimals,
        transfer_id: transferId,
        r_thief: 0, s_thief: 0, r_scammer: 0, s_scammer: 0, r_spammer: 0, s_spammer: 0
      });

      hasTokenTransfer = true;
    };

    const tokenAccounts = new Map([...preToken, ...postToken].map(balance =>
      [accountKeys[balance.accountIndex]?.pubkey, balance]));
    const coveredTransfers = new Set();
    const readTokenInstructions = (instructions, group) => {
      instructions.forEach((instruction, index) => {
        if (!["spl-token", "spl-token-2022"].includes(instruction.program) ||
            !["transfer", "transferChecked"].includes(instruction.parsed?.type)) return;
        const info = instruction.parsed.info || {};
        const source = tokenAccounts.get(info.source);
        const destination = tokenAccounts.get(info.destination);
        const mint = info.mint || source?.mint;
        if (!source?.owner || !destination?.owner || !mint || source.mint !== mint || destination.mint !== mint) return;
        if (tokenAccountOnly && source.owner !== publicKey && destination.owner !== publicKey) return;
        const decimals = info.tokenAmount?.decimals ?? source.uiTokenAmount?.decimals;
        const raw = String(info.tokenAmount?.amount ?? info.amount ?? "");
        if (!/^\d+$/.test(raw) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return;
        const digits = raw.padStart(decimals + 1, "0");
        const amount = decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : `${digits}.0`;
        addTokenTransfer(source.owner, destination.owner, info.destination, mint, decimals, amount,
          `${sig.signature}:spl:${group}:${index}`);
        coveredTransfers.add(source.accountIndex);
        coveredTransfers.add(destination.accountIndex);
      });
    };
    if (!tx.meta?.err) {
      readTokenInstructions(tx.transaction.message.instructions || [], "outer");
      for (const group of tx.meta?.innerInstructions || []) {
        readTokenInstructions(group.instructions || [], `inner:${group.index}`);
      }
    }

    for (const post of postToken) {
      if (coveredTransfers.has(post.accountIndex) || (tokenAccountOnly && post.owner !== publicKey)) continue;
      const pre = preToken.find(p => p.accountIndex === post.accountIndex);
      const preAmount = parseFloat(pre?.uiTokenAmount?.uiAmount || "0");
      const postAmount = parseFloat(post.uiTokenAmount?.uiAmount || "0");
      const delta = postAmount - preAmount;
      if (delta === 0) continue;

      addTokenTransfer(delta < 0 ? post.owner : fallbackSender, delta > 0 ? post.owner : null,
        delta > 0 ? accountKeys[post.accountIndex]?.pubkey : null,
        post.mint, post.uiTokenAmount?.decimals ?? null, Math.abs(delta).toString());
    }
    if (tokenAccountOnly) continue;

    // === 2. NATIVE SOL TRANSFERS ===
    const preSol = tx.meta?.preBalances || [];
    const postSol = tx.meta?.postBalances || [];
    const deltaSol = preSol.map((pre, i) => (postSol[i] || 0) - pre);
    const solTransfers = [];

    for (let i = 0; i < deltaSol.length; i++) {
      const delta = deltaSol[i];
      if (delta !== 0) {
        solTransfers.push({
          key: accountKeys[i]?.pubkey || `unknown_${i}`,
          delta,
          index: i
        });
      }
    }

    const senders = solTransfers.filter(d => d.delta < 0).sort((a, b) => a.delta - b.delta);
    const receivers = solTransfers.filter(d => d.delta > 0).sort((a, b) => b.delta - a.delta);

    while (senders.length && receivers.length) {
      const sender = senders.shift();
      const receiver = receivers.shift();
      const amount = Math.min(Math.abs(sender.delta), receiver.delta);

      if (amount < 1) continue;
      if (command_type === "token_transfer") continue;

      transactions.push({
        blockchain: 'solana',
        block_id: tx.slot,
        height: tx.slot,
        timestamp: blockTime,
        hash: tx.transaction.signatures[0],
        command_type,
        label: command_type === "transfer" ? "payment" : command_type,
        amount: amount.toString(),
        fee: tx.meta?.fee?.toString() || "0",
        memo: "",
        status: tx.meta?.err ? "failed" : "applied",
        failure_reason: tx.meta?.err ? JSON.stringify(tx.meta.err) : null,
        sender_key: sender.key,
        receiver_key: receiver.key,
        sender_name: "noname",
        receiver_name: "noname",
        fee_payer_key: fallbackSender,
        chain_status: "canonical",
        block_hash: tx.slot,
        token_contract: null,
        token_receiver: null,
        token_amount: null,
        token_name: null,
        token_decimals: null,
        r_thief: 0, s_thief: 0, r_scammer: 0, s_scammer: 0, r_spammer: 0, s_spammer: 0
      });

      hasSolTransfer = true;

      const remainingSender = Math.abs(sender.delta) - amount;
      const remainingReceiver = receiver.delta - amount;

      if (remainingSender > 0) {
        senders.unshift({ ...sender, delta: -remainingSender });
      }

      if (remainingReceiver > 0) {
        receivers.unshift({ ...receiver, delta: remainingReceiver });
      }
    }

  // === 3. STAKE TRANSACTIONS ===
  if (command_type === "stake") {
    const stakeInstr = tx.transaction.message.instructions.find(
      inst => inst.program === "stake" && inst.parsed?.info?.voteAccount
    );
    const voteAccount = stakeInstr?.parsed?.info?.voteAccount || null;

    transactions.push({
      blockchain: 'solana',
      block_id: tx.slot,
      height: tx.slot,
      timestamp: blockTime,
      hash: tx.transaction.signatures[0],
      command_type: "stake",
      label: "stake",
      nonce: null,
      amount: "0",
      fee: tx.meta?.fee?.toString() || "0",
      memo: "",
      sequence_no: null,
      status: tx.meta?.err ? "failed" : "applied",
      failure_reason: tx.meta?.err ? JSON.stringify(tx.meta.err) : null,
      confirm: null,
      sender_id: null,
      receiver_id: null,
      sender_key: fallbackSender,
      receiver_key: voteAccount,
      sender_name: "noname",
      receiver_name: "validator",
      fee_payer_id: null,
      fee_payer_key: fallbackSender,
      fee_payer_name: null,
      chain_status: "canonical",
      block_hash: tx.slot,
      r_thief: 0, s_thief: 0,
      r_scammer: 0, s_scammer: 0,
      r_spammer: 0, s_spammer: 0,
      token_contract: null,
      token_receiver: null,
      token_amount: null,
      token_name: null,
      token_decimals: null
    });
    
    hasStakeTransaction = true;
    
  }

    // === 3. CONTRACT / STAKE / MISC INTERACTIONS ===
    if (!hasTokenTransfer && !hasSolTransfer && !hasStakeTransaction) {
      transactions.push({
        blockchain: 'solana',
        block_id: tx.slot,
        height: tx.slot,
        timestamp: blockTime,
        hash: tx.transaction.signatures[0],
        command_type,
        label: command_type,
        amount: "0",
        fee: tx.meta?.fee?.toString() || "0",
        memo: "",
        status: tx.meta?.err ? "failed" : "applied",
        failure_reason: tx.meta?.err ? JSON.stringify(tx.meta.err) : null,
        sender_key: fallbackSender,
        receiver_key: null,
        sender_name: "noname",
        receiver_name: "noname",
        fee_payer_key: fallbackSender,
        chain_status: "canonical",
        block_hash: tx.slot,
        token_contract: null,
        token_receiver: null,
        token_amount: null,
        token_name: null,
        token_decimals: null,
        r_thief: 0, s_thief: 0, r_scammer: 0, s_scammer: 0, r_spammer: 0, s_spammer: 0
      });
    }
  }



  return transactions;
}

async function getCronosBlockRange(baseTargetUrl, headers) {
  if (FETCH_START_TIMESTAMP === null && FETCH_END_TIMESTAMP === null) {
    return { startblock: "0", endblock: "99999999" };
  }
  const cacheKey = `cronos:${FETCH_START_TIMESTAMP ?? "start"}:${FETCH_END_TIMESTAMP ?? "end"}`;
  if (fetchBlockRangeCache.has(cacheKey)) return fetchBlockRangeCache.get(cacheKey);

  const blockAt = async (timestamp, closest) => {
    const params = new URLSearchParams({
      module: "block",
      action: "getblocknobytime",
      timestamp: Math.floor(timestamp / 1000).toString(),
      closest
    });
    const target = encodeURIComponent(`${baseTargetUrl}?${params}`);
    const res = await fetch(`https://www.akirion.com:4664/proxy?url=${target}`, { headers });
    await assertApiResponse(res, "Cronos block lookup API");
    const json = await res.json();
    if (json.status === "0") throw new Error(json.message || "Cronos block lookup failed");
    const value = typeof json.result === "object" ? json.result.blockNumber : json.result;
    if (value === undefined || value === null) throw new Error("Invalid Cronos block lookup response");
    return value.toString();
  };

  const range = {
    startblock: FETCH_START_TIMESTAMP === null ? "0" : await blockAt(FETCH_START_TIMESTAMP, "after"),
    endblock: FETCH_END_TIMESTAMP === null ? "99999999" : await blockAt(FETCH_END_TIMESTAMP, "before")
  };
  fetchBlockRangeCache.set(cacheKey, range);
  return range;
}

async function fetchCronosTransactions(normalizedKey, limit = 10000, baseUrl) {
  const headers = {
    'x-api-key': '75e3206b-5dc8-493c-ad1e-72fe521b3a01'
  };

  // === 1. Extraire l'URL cible actuelle de l’URL proxy
  const currentEncodedTarget = new URL(baseUrl).searchParams.get("url");
  if (!currentEncodedTarget) throw new Error("Missing 'url' param in proxy URL");

  const baseTargetUrl = decodeURIComponent(currentEncodedTarget);
  const blockRange = await getCronosBlockRange(baseTargetUrl, headers);

  // === 2. Construire l'URL complète avec tous les paramètres
  const queryParams = new URLSearchParams({
    module: "account",
    action: "txlist",
    address: normalizedKey, // <- injecté depuis appel
    startblock: blockRange.startblock,
    endblock: blockRange.endblock,
    sort: "asc",
    page: "1",
    offset: limit.toString()
  });

  const fullTargetUrl = `${baseTargetUrl}?${queryParams.toString()}`;
  const encodedTargetUrl = encodeURIComponent(fullTargetUrl);

  // === 3. Reconstruire l'URL finale complète vers le proxy
  const finalUrl = `https://www.akirion.com:4664/proxy?url=${encodedTargetUrl}`;

  const res = await fetch(finalUrl, { headers });

  await assertApiResponse(res, "Cronos API");

  const json = await res.json();
  if (!json || !json.result) throw new Error("Unexpected response format from Cronos");

  if (json.status === "0" && json.message === "No transactions found") {
    return [];
  }

  const transactions = [];

  for (const tx of json.result) {
    const isContractCreation = !tx.to;
    const isTokenTransfer = tx.input && tx.input.startsWith("0xa9059cbb");

    let tokenReceiver = null;
    let tokenAmount = null;
    let tokenName = null;
    let tokenDecimals = null;

    if (isTokenTransfer && tx.input.length >= 138) {
      try {
        tokenReceiver = "0x" + tx.input.slice(34, 74);
        tokenAmount = BigInt("0x" + tx.input.slice(74, 138)).toString();
        const tokenInfo = getKnownTokenInfo?.(tx.to);
        if (tokenInfo) {
          tokenName = tokenInfo.symbol;
          tokenDecimals = tokenInfo.decimals;
        }
      } catch (err) {
        console.warn(`Failed to parse ERC20 input for tx ${tx.hash}`);
      }
    }

    const baseTx = {
      blockchain: 'cronos',
      block_id: parseInt(tx.blockNumber),
      height: parseInt(tx.blockNumber),
      timestamp: `${parseInt(tx.timeStamp) * 1000}`,
      hash: tx.hash,
      amount: tx.value,
      fee: (BigInt(tx.gasUsed || "0") * BigInt(tx.gasPrice || "0")).toString(),
      memo: "",
      status: tx.isError === "0" ? "applied" : "failed",
      failure_reason: tx.isError === "0" ? null : "execution_error",
      sender_key: tx.from.toLowerCase(),
      receiver_key: tx.to ? tx.to.toLowerCase() : null,
      sender_name: "noname",
      receiver_name: isContractCreation ? "contract_creation" : "noname",
      fee_payer_key: tx.from.toLowerCase(),
      chain_status: "canonical",
      block_hash: tx.blockHash,
      token_contract: isTokenTransfer ? tx.to?.toLowerCase() : null,
      token_receiver: tokenReceiver?.toLowerCase() || null,
      token_amount: tokenAmount,
      token_name: tokenName,
      token_decimals: tokenDecimals,
      r_thief: 0, s_thief: 0, r_scammer: 0, s_scammer: 0, r_spammer: 0, s_spammer: 0
    };

    // Token transfer = 2 lignes : appel contrat + transfert
    if (isTokenTransfer) {
      transactions.push({
        ...baseTx,
        command_type: "contract_call",
        label: "contract_call"
      });

      transactions.push({
        ...baseTx,
        command_type: "token_transfer",
        label: "token_transfer",
        amount: "0", // pas de CRO transféré
        receiver_key: tokenReceiver?.toLowerCase() || null,
        receiver_name: tokenReceiver
          ? tokenReceiver.toLowerCase().slice(0, 6) + "..." + tokenReceiver.toLowerCase().slice(-6)
          : "unknown"
      });
    } else {
      // Paiement CRO ou appel contractuel sans transfert explicite
      transactions.push({
        ...baseTx,
        command_type: tx.input && tx.input !== "0x" ? "contract_call" : "transfer",
        label: tx.input && tx.input !== "0x" ? "contract_call" : "payment"
      });
    }
  }

  return transactions;
}

async function fetchTezosTransactions(tezosAddress, limit = 100) {
  const baseUrl = 'https://api.tzkt.io/v1';
  const headers = {
    'Accept': 'application/json'
  };

  const operations = [];
  const addDateFilters = params => {
    if (FETCH_START_TIMESTAMP !== null) params.set("timestamp.ge", new Date(FETCH_START_TIMESTAMP).toISOString());
    if (FETCH_END_TIMESTAMP !== null) params.set("timestamp.le", new Date(FETCH_END_TIMESTAMP).toISOString());
    return params;
  };

  // 1. Fetch transfers (simple + contract calls)
  const transactionParams = addDateFilters(new URLSearchParams({
    "anyof.sender.target": tezosAddress,
    limit: limit.toString(),
    "sort.desc": "id"
  }));
  const txRes = await fetch(`${baseUrl}/operations/transactions?${transactionParams}`, { headers });
  await assertApiResponse(txRes, "TzKT transactions API");
  const txs = await txRes.json();
  operations.push(...txs);

  // 2. Fetch delegations
  const delegationParams = addDateFilters(new URLSearchParams({
    "anyof.sender.newDelegate": tezosAddress,
    limit: limit.toString(),
    "sort.desc": "id"
  }));
  const delRes = await fetch(`${baseUrl}/operations/delegations?${delegationParams}`, { headers });
  await assertApiResponse(delRes, "TzKT delegations API");
  const dels = await delRes.json();
  operations.push(...dels);

  // 3. Sort by time descending
  operations.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

  const transactions = [];

  const tokenCache = new Map(); // Map of `${contract}_${tokenId}` → metadata

  for (const op of operations) {
    const { command_type, contract_call_entrypoint } = getTezosCommandType(op);  // Get both values

    const totalFee = (op.bakerFee || 0) + (op.storageFee || 0) + (op.allocationFee || 0);

    let sender_key = op.sender?.address || null;
    let receiver_key = op.target?.address || op.newDelegate?.address || null;
    let token_receiver = null;
    let token_amount = null;
    let token_id = null;
    let token_contract = op.target?.address || null;
    let token_name = null;
    let token_decimals = null;
    let token_symbol  = null;
    let token_thumbnail = null;

    // Token transfer detection
    if (op.parameter?.entrypoint === "transfer" && Array.isArray(op.parameter?.value)) {
      const transfers = op.parameter.value;
      if (transfers.length > 0 && transfers[0].txs?.length > 0) {
        const tx = transfers[0].txs[0];
        token_receiver = tx.to_;
        token_amount = tx.amount;
        token_id = tx.token_id;
        receiver_key = token_receiver;
      }
    }

    // Mint detection
    if (op.parameter?.entrypoint === "mint" && op.parameter.value) {
      token_receiver = op.parameter.value.address;
      token_amount = op.parameter.value.amount;
      token_id = op.parameter.value.token_id;
      receiver_key = token_receiver;
    }

    // Fetch token metadata (once per contract/token_id)
    if (token_contract && token_id !== null) {
      const tokenKey = `${token_contract}_${token_id}`;
      if (!tokenCache.has(tokenKey)) {
        try {
          const res = await fetch(`https://api.tzkt.io/v1/tokens?contract=${token_contract}&tokenId=${token_id}`);
          const meta = await res.json();
          if (meta.length > 0) {
            tokenCache.set(tokenKey, {
              name: meta[0].metadata?.name || null,
              symbol: meta[0].metadata?.symbol || null,
              decimals: meta[0].metadata?.decimals || null,
              thumbnail: meta[0].metadata?.thumbnailUri || meta[0].metadata?.displayUri || null
            });
          } else {
            tokenCache.set(tokenKey, { name: null, decimals: null });
          }
        } catch (err) {
          console.warn(`Error fetching token metadata for ${tokenKey}:`, err);
          tokenCache.set(tokenKey, { name: null, decimals: null });
        }
      }
      const cachedMeta = tokenCache.get(tokenKey);
      token_name = cachedMeta?.name;
      token_decimals = cachedMeta?.decimals;
      token_symbol = cachedMeta?.symbol;
      token_thumbnail = cachedMeta?.thumbnail;
    }

    const baseTx = {
      blockchain: 'tezos',
      block_id: op.level,
      height: op.level,
      timestamp: new Date(op.timestamp).getTime().toString(),
      hash: op.hash,
      amount: op.amount ? op.amount.toString() : "0",
      fee: totalFee.toString(),
      memo: "",
      status: op.status === "applied" ? "applied" : "failed",
      failure_reason: op.status === "applied" ? null : (op.errors?.[0]?.message || "unknown_error"),
      sender_key: sender_key,
      receiver_key: receiver_key,
      sender_name: op.sender?.alias || "noname",
      receiver_name: op.target?.alias || op.newDelegate?.alias || "noname",
      fee_payer_key: sender_key,
      chain_status: "canonical",
      block_hash: op.block || null,
      token_contract: token_contract,
      token_receiver: token_receiver,
      token_amount: token_amount,
      token_name: token_name,
      token_symbol: token_symbol,
      token_thumbnail: token_thumbnail,
      token_decimals: token_decimals,      
      command_type: command_type,  // Always set as contract_call if it's a contract call
      contract_call_entrypoint: contract_call_entrypoint,  // Store the specific entrypoint here
      label: command_type,
      r_thief: 0, s_thief: 0,
      r_scammer: 0, s_scammer: 0,
      r_spammer: 0, s_spammer: 0
    };


    transactions.push(baseTx);
  }

  // 2. Fetch FA2 token transfers (independent of contract calls)
  const tokenTransferParams = addDateFilters(new URLSearchParams({
    "anyof.from.to": tezosAddress,
    limit: limit.toString(),
    "sort.desc": "timestamp"
  }));
  const tokenRes = await fetch(`${baseUrl}/tokens/transfers?${tokenTransferParams}`, { headers });
  await assertApiResponse(tokenRes, "TzKT token transfers API");
  const tokenTransfers = await tokenRes.json();

  // Optional: push tokenTransfers into a second loop or convert to the same structure
  for (const tf of tokenTransfers) {
    const tokenKey = `${tf.token.contract.address}_${tf.token.tokenId}`;
    if (!tokenCache.has(tokenKey)) {
      try {
        const res = await fetch(`https://api.tzkt.io/v1/tokens?contract=${tf.token.contract.address}&tokenId=${tf.token.tokenId}&sort.desc=timestamp`);
        const meta = await res.json();
        tokenCache.set(tokenKey, {
          name: meta[0]?.metadata?.name || null,
          symbol: meta[0]?.metadata?.symbol || null,
          decimals: meta[0]?.metadata?.decimals || null,
          thumbnail: meta[0]?.metadata?.thumbnailUri || meta[0]?.metadata?.displayUri || null
        });
      } catch {
        tokenCache.set(tokenKey, { name: null, symbol: null, decimals: null, thumbnail: null });
      }
    }
    const cachedMeta = tokenCache.get(tokenKey);

    transactions.push({
      blockchain: 'tezos',
      block_id: tf.level,
      height: tf.level,
      timestamp: new Date(tf.timestamp).getTime().toString(),
      hash: tf.transactionHash,
      amount: "0",
      fee: "0",
      memo: "",
      status: "applied",
      failure_reason: null,
      sender_key: tf.from?.address || null,
      receiver_key: tf.to?.address || null,
      sender_name: tf.from?.alias || "noname",
      receiver_name: tf.to?.alias || "noname",
      fee_payer_key: tf.from?.address || null,
      chain_status: "canonical",
      block_hash: null,
      token_contract: tf.token.contract.address,
      token_id: tf.token.tokenId,
      token_receiver: tf.to?.address || null,
      token_amount: tf.amount,
      token_name: cachedMeta?.name,
      token_symbol: cachedMeta?.symbol,
      token_thumbnail: cachedMeta?.thumbnail,
      token_decimals: cachedMeta?.decimals,
      command_type: "token_transfer",
      label: "token_transfer",
      r_thief: 0, s_thief: 0,
      r_scammer: 0, s_scammer: 0,
      r_spammer: 0, s_spammer: 0
    });
  }



  return transactions;
}


const alchemyRequestQueue = [];
let alchemyActiveRequests = 0;
let alchemyConcurrency = 3;
let alchemySuccessStreak = 0;
let alchemyRequestSpacing = 0;
let alchemyNextRequestAt = 0;
let alchemyPausedUntil = 0;
let alchemyRateLimitEpoch = 0;
let alchemyResumePending = false;
let alchemyWakeScheduled = false;
let alchemyQueueFailure = null;

function getAlchemyRetryDelay(retryAfter, attempt, now = Date.now()) {
  const header = retryAfter?.trim() || "";
  const seconds = /^\d+$/.test(header) ? Number(header) * 1000 : NaN;
  const date = header ? Date.parse(header) - now : NaN;
  const serverDelay = Number.isFinite(seconds) ? seconds : date;
  const fallback = Math.min(30000, 1000 * 2 ** attempt);
  return Math.max(fallback, Number.isFinite(serverDelay) ? serverDelay : 0) + Math.floor(Math.random() * 250);
}

function findAlchemyRateLimitError(payload) {
  return (Array.isArray(payload) ? payload : [payload]).map(item => item?.error).find(error =>
    Number(error?.code) === 429 || /compute units per second capacity/i.test(error?.message || "")
  );
}

function fetchAlchemy(url, init) {
  return new Promise((resolve, reject) => {
    alchemyRequestQueue.push({ url, init, resolve, reject, attempt: 0, priorFailure: alchemyQueueFailure });
    drainAlchemyQueue();
  });
}

function drainAlchemyQueue() {
  while (alchemyRequestQueue.length && alchemyActiveRequests < alchemyConcurrency) {
    const request = alchemyRequestQueue[0];
    if (request.priorFailure !== alchemyQueueFailure) {
      alchemyRequestQueue.shift().reject(alchemyQueueFailure);
      continue;
    }
    const delay = Math.max(alchemyPausedUntil, alchemyNextRequestAt) - Date.now();
    if (delay > 0) {
      if (!alchemyWakeScheduled) {
        alchemyWakeScheduled = true;
        sleep(delay).then(() => {
          alchemyWakeScheduled = false;
          drainAlchemyQueue();
        });
      }
      return;
    }
    alchemyRequestQueue.shift();
    if (alchemyResumePending) {
      alchemyResumePending = false;
      logResumedAddressLoads();
    }
    alchemyActiveRequests++;
    alchemyNextRequestAt = Date.now() + alchemyRequestSpacing;
    const epoch = alchemyRateLimitEpoch;
    runAlchemyRequest(request, epoch).catch(request.reject).finally(() => {
      alchemyActiveRequests--;
      drainAlchemyQueue();
    });
  }
}

async function runAlchemyRequest(request, epoch) {
  const response = await fetch(request.url, request.init);
  let rpcError;
  if (response.ok && request.init?.body) {
    const json = await response.clone().json().catch(() => null);
    rpcError = findAlchemyRateLimitError(json);
  }
  if (response.status !== 429 && !rpcError) {
    if (response.ok && epoch === alchemyRateLimitEpoch && ++alchemySuccessStreak >= 12) {
      alchemySuccessStreak = 0;
      alchemyConcurrency = Math.min(6, alchemyConcurrency + 1);
      alchemyRequestSpacing = Math.floor(alchemyRequestSpacing / 2);
      if (alchemyRequestSpacing < 20) alchemyRequestSpacing = 0;
    }
    request.resolve(response);
    return;
  }

  if (request.priorFailure !== alchemyQueueFailure) throw alchemyQueueFailure;
  const delay = getAlchemyRetryDelay(response.headers.get("Retry-After"), request.attempt);
  alchemyPausedUntil = Math.max(alchemyPausedUntil, Date.now() + delay);
  if (epoch === alchemyRateLimitEpoch) {
    alchemyRateLimitEpoch++;
    alchemySuccessStreak = 0;
    alchemyConcurrency = Math.max(1, Math.floor(alchemyConcurrency / 2));
    alchemyRequestSpacing = Math.min(1000, Math.max(150, alchemyRequestSpacing * 2));
    appendLoaderLog(`Alchemy rate limit reached. Retrying in ${Math.ceil(delay / 1000)} s…`);
    alchemyResumePending = true;
  }
  if (request.attempt >= 5 || delay > 60000) {
    const error = new Error(rpcError?.message || "Alchemy rate limit reached");
    error.status = 429;
    alchemyQueueFailure = error;
    throw error;
  }
  request.attempt++;
  alchemyRequestQueue.unshift(request);
}

async function callAlchemyRpc(url, headers, method, params = []) {
  const res = await fetchAlchemy(url, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  await assertApiResponse(res, `Alchemy RPC ${method}`);
  const json = await res.json();
  if (json.error) {
    const error = new Error(json.error.message || `Alchemy RPC ${method} failed`);
    error.status = Number(json.error.code) === 429 ? 429 : undefined;
    throw error;
  }
  return json.result;
}

function parseAlchemyBlockTimestamp(value) {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

async function resolveAlchemyTransferTimestamps(transfers, blockchain, url, headers) {
  const timestampByBlock = new Map();

  for (const transfer of transfers) {
    const blockNumber = transfer.blockNum;
    if (!blockNumber) continue;
    const metadataTimestamp = parseAlchemyBlockTimestamp(transfer.metadata?.blockTimestamp);
    if (metadataTimestamp !== null) {
      timestampByBlock.set(blockNumber, metadataTimestamp);
      alchemyBlockTimestampCache.set(`${blockchain}:${blockNumber}`, metadataTimestamp);
    }
  }

  const missingBlocks = [...new Set(transfers
    .map(transfer => transfer.blockNum)
    .filter(blockNumber => blockNumber && !timestampByBlock.has(blockNumber)))]
    .filter(blockNumber => {
      const cached = alchemyBlockTimestampCache.get(`${blockchain}:${blockNumber}`);
      if (cached !== undefined) timestampByBlock.set(blockNumber, cached);
      return cached === undefined;
    });

  // Some Alchemy networks omit metadata.blockTimestamp from asset transfers.
  // Resolve the missing values through batched standard JSON-RPC block calls.
  const batchSize = 10;
  for (let offset = 0; offset < missingBlocks.length; offset += batchSize) {
    const blockBatch = missingBlocks.slice(offset, offset + batchSize);
    const response = await fetchAlchemy(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(blockBatch.map((blockNumber, index) => ({
        jsonrpc: "2.0",
        id: index + 1,
        method: "eth_getBlockByNumber",
        params: [blockNumber, false]
      })))
    });
    await assertApiResponse(response, `Alchemy ${blockchain} block timestamps`);
    const payload = await response.json();
    if (!Array.isArray(payload)) {
      throw new Error(payload?.error?.message || `Alchemy ${blockchain} block timestamp batch failed`);
    }
    payload.forEach(item => {
      if (item?.error) throw new Error(item.error.message || `Alchemy ${blockchain} block timestamp lookup failed`);
      const blockNumber = blockBatch[Number(item.id) - 1];
      const rawTimestamp = item?.result?.timestamp;
      if (!blockNumber || !rawTimestamp) return;
      const timestamp = Number(BigInt(rawTimestamp)) * 1000;
      if (!Number.isFinite(timestamp)) return;
      timestampByBlock.set(blockNumber, timestamp);
      alchemyBlockTimestampCache.set(`${blockchain}:${blockNumber}`, timestamp);
    });
  }

  return timestampByBlock;
}

function normalizeAlchemyTransferRawValue(transfer) {
  const value = transfer?.rawContract?.value ?? transfer?.value ?? "";
  if (typeof value === "string" && /^0x[0-9a-f]+$/i.test(value)) {
    try {
      return BigInt(value).toString();
    } catch (_) {
      // Keep the original representation if a provider returns malformed hex.
    }
  }
  return String(value);
}

function getAlchemyTokenDecimals(transfer) {
  const value = transfer?.rawContract?.decimals ?? transfer?.rawContract?.decimal;
  if (value === null || value === undefined || value === "") return null;
  try {
    const parsed = typeof value === "string" && value.startsWith("0x")
      ? Number(BigInt(value))
      : Number(value);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  } catch (_) {
    return null;
  }
}

function getAlchemyTransferIdentity(transfer) {
  // A transaction hash identifies the transaction, not an individual asset
  // movement. Swaps commonly contain one outgoing and one incoming ERC-20
  // transfer (and sometimes several intermediary movements). Some newer
  // Alchemy networks omit uniqueId or reuse a coarse value, so include the
  // movement fields while still collapsing the same result returned by both
  // the fromAddress and toAddress queries, or reconstructed from its receipt.
  return [
    transfer.hash || "",
    transfer.category || "",
    String(transfer.from || "").toLowerCase(),
    String(transfer.to || "").toLowerCase(),
    String(transfer.rawContract?.address || "").toLowerCase(),
    normalizeAlchemyTransferRawValue(transfer),
    transfer.tokenId ?? transfer.erc721TokenId ?? "",
    transfer.receiptLogIndex ?? "",
    JSON.stringify(transfer.erc1155Metadata || null)
  ].join(":");
}

async function recoverAlchemyCounterpartTransfers(transfers, publicKey, blockchain, url, headers, baseParams) {
  const wallet = String(publicKey || "").toLowerCase();
  const requestsByBlock = new Map();

  const addRequest = (transfer, addressField) => {
    if (!transfer?.blockNum || !transfer?.hash) return;
    const hash = transfer.hash.toLowerCase();
    const key = `${transfer.blockNum}:${addressField}`;
    const existing = requestsByBlock.get(key);
    if (existing) {
      existing.hashes.add(hash);
      return;
    }
    requestsByBlock.set(key, {
      hashes: new Set([hash]),
      params: {
        ...baseParams,
        fromBlock: transfer.blockNum,
        toBlock: transfer.blockNum,
        maxCount: "0x3e8",
        ...(addressField === "toAddress"
          ? { toAddress: publicKey }
          : { fromAddress: publicKey })
      }
    });
  };

  for (const transfer of transfers) {
    if (String(transfer.from || "").toLowerCase() === wallet) addRequest(transfer, "toAddress");
    if (String(transfer.to || "").toLowerCase() === wallet) addRequest(transfer, "fromAddress");
  }
  const requests = [...requestsByBlock.values()];
  if (!requests.length) return [];

  const recovered = [];
  const batchSize = 4;
  for (let offset = 0; offset < requests.length; offset += batchSize) {
    const requestBatch = requests.slice(offset, offset + batchSize);
    const response = await fetchAlchemy(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(requestBatch.map((request, index) => ({
        jsonrpc: "2.0",
        id: index + 1,
        method: "alchemy_getAssetTransfers",
        params: [request.params]
      })))
    });
    await assertApiResponse(response, `Alchemy ${blockchain} swap counterpart transfers`);
    const payload = await response.json();
    if (!Array.isArray(payload)) {
      throw new Error(payload?.error?.message || `Alchemy ${blockchain} counterpart transfer batch failed`);
    }
    for (const item of payload) {
      if (item?.error) throw new Error(item.error.message || `Alchemy ${blockchain} counterpart transfer lookup failed`);
      const request = requestBatch[Number(item.id) - 1];
      if (!request) continue;
      for (const transfer of item?.result?.transfers || []) {
        if (request.hashes.has(String(transfer.hash || "").toLowerCase())) recovered.push(transfer);
      }
    }
  }
  return recovered;
}

async function recoverWalletErc20TransfersFromReceipts(transfers, publicKey, url, headers, getReceiptData) {
  const wallet = String(publicKey || "").toLowerCase();
  const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const hashes = [...new Set(transfers.map(transfer => transfer.hash).filter(Boolean))];
  const metadataByContract = new Map();
  const recovered = [];

  const getMetadata = contract => {
    const normalized = contract.toLowerCase();
    if (!metadataByContract.has(normalized)) {
      metadataByContract.set(normalized, callAlchemyRpc(url, headers, "alchemy_getTokenMetadata", [normalized])
        .catch(error => {
          console.warn(`Could not load token metadata for ${normalized}`, error);
          return null;
        }));
    }
    return metadataByContract.get(normalized);
  };

  await Promise.all(hashes.map(async hash => {
    const receipt = await getReceiptData(hash);
    if (!receipt) return;
    for (const log of receipt.logs || []) {
      if (String(log?.topics?.[0] || "").toLowerCase() !== transferTopic || log.topics.length !== 3) continue;
      const from = `0x${String(log.topics[1]).slice(-40)}`.toLowerCase();
      const to = `0x${String(log.topics[2]).slice(-40)}`.toLowerCase();
      if (from !== wallet && to !== wallet) continue;
      const contract = String(log.address || "").toLowerCase();
      if (!contract || !log.data || log.data === "0x") continue;
      const metadata = await getMetadata(contract);
      const decimals = Number.isInteger(Number(metadata?.decimals)) ? Number(metadata.decimals) : null;
      recovered.push({
        uniqueId: `${hash}:receipt-log:${log.logIndex ?? recovered.length}`,
        receiptLogIndex: log.logIndex ?? recovered.length,
        hash,
        blockNum: receipt.blockNumber,
        category: "erc20",
        from,
        to,
        value: null,
        asset: metadata?.symbol || "ERC20",
        rawContract: {
          address: contract,
          value: log.data,
          decimals
        },
        metadata: null
      });
    }
  }));

  return recovered;
}

async function getAlchemyBlockRange(blockchain, url, headers) {
  if (FETCH_START_TIMESTAMP === null && FETCH_END_TIMESTAMP === null) {
    return { fromBlock: "0x0", toBlock: "latest" };
  }

  const cacheKey = `${blockchain}:${FETCH_START_TIMESTAMP ?? "start"}:${FETCH_END_TIMESTAMP ?? "end"}`;
  if (fetchBlockRangeCache.has(cacheKey)) return fetchBlockRangeCache.get(cacheKey);

  const latestHex = await callAlchemyRpc(url, headers, "eth_blockNumber");
  const latest = Number(BigInt(latestHex));
  const blockTimestamp = async blockNumber => {
    const block = await callAlchemyRpc(url, headers, "eth_getBlockByNumber", [`0x${blockNumber.toString(16)}`, false]);
    return Number(BigInt(block.timestamp)) * 1000;
  };
  const latestTimestamp = await blockTimestamp(latest);

  const firstBlockAtOrAfter = async target => {
    if (target > latestTimestamp) return latest + 1;
    let low = 0;
    let high = latest;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (await blockTimestamp(middle) < target) low = middle + 1;
      else high = middle;
    }
    return low;
  };

  const from = FETCH_START_TIMESTAMP === null ? 0 : await firstBlockAtOrAfter(FETCH_START_TIMESTAMP);
  let to = latest;
  if (FETCH_END_TIMESTAMP !== null && FETCH_END_TIMESTAMP < latestTimestamp) {
    to = Math.max(0, (await firstBlockAtOrAfter(FETCH_END_TIMESTAMP + 1)) - 1);
  }

  const range = {
    fromBlock: `0x${from.toString(16)}`,
    toBlock: `0x${to.toString(16)}`,
    empty: from > to
  };
  fetchBlockRangeCache.set(cacheKey, range);
  return range;
}

const alchemyTransferProgress = new Map();

async function fetchAlchemyTransferPages(url, headers, params, limit, progress, onPage) {
  const maxCount = `0x${Math.min(250, limit).toString(16)}`;
  while (!progress.done && progress.transfers.length < limit) {
    const page = await callAlchemyRpc(url, headers, "alchemy_getAssetTransfers", [{
      ...params,
      maxCount,
      ...(progress.pageKey ? { pageKey: progress.pageKey } : {})
    }]);
    if (!Array.isArray(page?.transfers)) throw new Error("Invalid Alchemy transfer page");
    if (page.pageKey && progress.cursors.has(page.pageKey)) throw new Error("Alchemy returned a repeated transfer cursor");
    progress.transfers.push(...page.transfers);
    onPage?.(page.transfers);
    progress.pageKey = page.pageKey;
    progress.done = !page.pageKey;
    if (page.pageKey) progress.cursors.add(page.pageKey);
  }
  return progress.transfers.slice(0, limit);
}

async function fetchTransactionsFromAlchemy(publicKey, blockchain, limit, load = null) {
  const baseUrls = {
    solana: `https://solana-mainnet.g.alchemy.com/v2/`,
    cronos: `https://explorer-api.cronos.org/mainnet/api/v2`,
    tezos: `https://api.tzkt.io/v1`,
    ...Object.fromEntries(ALCHEMY_EVM_CHAINS.map(chainName => [chainName, EVM_CHAIN_CONFIG[chainName].endpoint]))
  };

  const encodedTargetUrl = encodeURIComponent(`${baseUrls[blockchain]}`);
  const url = `https://www.akirion.com:4664/proxy?url=${encodedTargetUrl}`;
  const apiKeyHeader = { 'x-api-key': '2c57fa11-3463-47fa-802d-116c2dfff660' };
  const receiptPromises = new Map();
  const getReceiptData = hash => {
    const normalizedHash = String(hash || "").toLowerCase();
    if (!receiptPromises.has(normalizedHash)) {
      receiptPromises.set(normalizedHash, callAlchemyRpc(
        url, apiKeyHeader, "eth_getTransactionReceipt", [hash]
      ).catch(error => {
        if (getApiErrorStatus(error) === 429) throw error;
        console.warn(`Receipt fetch failed for tx ${hash}`, error.message);
        return null;
      }));
    }
    return receiptPromises.get(normalizedHash);
  };
  console.log(`Calling ${blockchain.toUpperCase()}Scan API`);

  if (blockchain === 'solana') {
    return await fetchSolanaTransactions(publicKey, limit, url, load);
  }

  if (blockchain === 'cronos') {
    return await fetchCronosTransactions(publicKey, limit, url);
  }
  if (blockchain === 'tezos') {
    return await fetchTezosTransactions(publicKey, limit);
  }  
  // Set category for ETH, POLYGON, BSC
  /*let category = ["external", "erc20"];
  if (blockchain === "ethereum" || blockchain === "polygon") {
    category.push("internal", "erc721", "erc1155");
  }
  if (blockchain === "zksync"  || blockchain === "optimism" || blockchain === "arbitrum" || blockchain === "cronos" || blockchain === "base" ) {
    category.push("erc721", "erc1155");
  }*/

  const category = EVM_CHAIN_CONFIG[blockchain]?.categories || ["external"];
  const blockRange = await getAlchemyBlockRange(blockchain, url, apiKeyHeader);
  if (blockRange.empty) return [];


  // Setup query parameters for both directions
  const baseParams = {
    fromBlock: blockRange.fromBlock,
    toBlock: blockRange.toBlock,
    category,
    withMetadata: true,
    maxCount: `0x${limit.toString(16)}`,
    order: "desc",
    excludeZeroValue: false
  };

  const toParams = { ...baseParams, toAddress: publicKey };
  const fromParams = { ...baseParams, fromAddress: publicKey };
  const progressKey = JSON.stringify([blockchain, publicKey, baseParams]);
  const savedProgress = alchemyTransferProgress.get(progressKey);
  alchemyTransferProgress.delete(progressKey);
  const newDirection = () => ({ transfers: [], cursors: new Set(), pageKey: null, done: false });
  const progress = savedProgress?.expiresAt > Date.now() ? savedProgress : { incoming: newDirection(), outgoing: newDirection() };
  const received = new Set();
  const onPage = load && (transfers => {
    for (const transfer of transfers) {
      const id = getAlchemyTransferIdentity(transfer);
      if (id) received.add(id);
    }
    load.received = received.size;
  });
  onPage?.([...progress.incoming.transfers, ...progress.outgoing.transfers]);
  const pages = await Promise.allSettled([
    fetchAlchemyTransferPages(url, apiKeyHeader, toParams, limit, progress.incoming, onPage),
    fetchAlchemyTransferPages(url, apiKeyHeader, fromParams, limit, progress.outgoing, onPage)
  ]);
  const failure = pages.find(page => page.status === "rejected");
  if (failure) {
    if (getApiErrorStatus(failure.reason) === 429) {
      progress.expiresAt = Date.now() + 2 * 60 * 1000;
      alchemyTransferProgress.set(progressKey, progress);
      if (alchemyTransferProgress.size > 16) alchemyTransferProgress.delete(alchemyTransferProgress.keys().next().value);
    }
    throw failure.reason;
  }
  const [{ value: incoming }, { value: outgoing }] = pages;

  const initialTransfers = [...incoming, ...outgoing];
  let counterpartTransfers = [];
  try {
    counterpartTransfers = await recoverAlchemyCounterpartTransfers(
      initialTransfers, publicKey, blockchain, url, apiKeyHeader, baseParams
    );
  } catch (error) {
    if (getApiErrorStatus(error) === 429) throw error;
    console.warn(`Could not recover ${blockchain} swap counterpart transfers`, error);
  }
  let transfers = [...initialTransfers, ...counterpartTransfers];

  // Asset Transfers can omit a swap leg when the directional result reaches
  // its page limit. Transaction receipts remain authoritative for ERC-20
  // Transfer logs, so recover any direct wallet movements still missing.
  try {
    const receiptTransfers = await recoverWalletErc20TransfersFromReceipts(
      transfers, publicKey, url, apiKeyHeader, getReceiptData
    );
    // For hashes with standard wallet-facing Transfer logs, the receipt is
    // authoritative. Replace the provider rows instead of appending to them:
    // providers may encode the same raw amount differently.
    const receiptHashes = new Set(receiptTransfers.map(transfer => transfer.hash?.toLowerCase()));
    transfers = [
      ...transfers.filter(transfer => !(
        transfer.category === "erc20" &&
        receiptHashes.has(String(transfer.hash || "").toLowerCase())
      )),
      ...receiptTransfers
    ];
  } catch (error) {
    if (getApiErrorStatus(error) === 429) throw error;
    console.warn(`Could not recover ${blockchain} ERC-20 receipt transfers`, error);
  }

  // Deduplicate movements, not whole transactions: a swap has several asset
  // transfers sharing the same transaction hash.
  const seen = new Set();
  const uniqueTransfers = transfers.filter(tx => {
    const id = getAlchemyTransferIdentity(tx);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  const timestampByBlock = await resolveAlchemyTransferTimestamps(
    uniqueTransfers, blockchain, url, apiKeyHeader
  );
  const unresolvedTimestamp = uniqueTransfers.find(transfer =>
    parseAlchemyBlockTimestamp(transfer.metadata?.blockTimestamp) === null &&
    !timestampByBlock.has(transfer.blockNum)
  );
  if (unresolvedTimestamp) {
    throw new Error(`Alchemy ${blockchain} did not provide a timestamp for block ${unresolvedTimestamp.blockNum}`);
  }

  // Enrich with contract creation / call info
  const enriched = await Promise.all(uniqueTransfers.map(async (tx) => {
    const receiptData = await getReceiptData(tx.hash);

    const contractFromLogs = receiptData?.logs?.[0]?.address?.toLowerCase() || null;
    const contractAddress = receiptData?.contractAddress?.toLowerCase() || contractFromLogs;

    const nativeAssets = {
      tezos: "XTZ",
      ...Object.fromEntries(EVM_CHAINS.map(chainName => [chainName, EVM_CHAIN_CONFIG[chainName].nativeSymbol]))
    };

    const isNativeTransfer = (
      tx.category?.includes("external") &&
      tx.asset?.toUpperCase() === nativeAssets[blockchain]
    );

    // ❗ NE PAS se baser sur receipt.contractAddress seul
    const isContractCreation =
      receiptData?.to === null &&
      tx.from?.toLowerCase() === receiptData?.from?.toLowerCase() &&
      tx.rawContract?.address?.toLowerCase() === receiptData?.contractAddress?.toLowerCase();

    const hasTokenContract = !!tx.rawContract?.address;
    const isTokenTransfer = !isContractCreation && hasTokenContract;

    let command_type = "contract_call";

    if (isContractCreation) {
      command_type = "contract_creation";
    } else if (isNativeTransfer) {
      command_type = "transfer";
    } else if (tx.category?.includes("erc1155")) {
      command_type = "token_transfer";
    } else if (tx.category?.includes("erc721")) {
      command_type = "nft_transfer";
    } else if (isTokenTransfer) {
      command_type = "token_transfer";
    }

    const tokenAmount =
      tx.erc1155Metadata?.[0]?.value
        ? parseInt(tx.erc1155Metadata[0].value, 16).toString()
        : tx.category?.includes("erc721") && (tx.tokenId || tx.erc721TokenId)
          ? "1"
          : tx.rawContract?.value || null;



    const tokenId = tx.erc721TokenId || tx.tokenId || null;

    console.log("token amount", tokenAmount);

    const gasUsed = receiptData?.gasUsed ? BigInt(receiptData.gasUsed) : 0n;
    const gasPrice = receiptData?.effectiveGasPrice ? BigInt(receiptData.effectiveGasPrice) : 0n;
    const decimals = getDecimalsForBlockchain(blockchain);
    const fee = gasUsed * gasPrice;
    const feeFloat = Number(fee) / 10 ** decimals;
    const formattedFee = feeFloat.toFixed(2);

    if (!receiptData || receiptData.from == null || receiptData.to == null) {
      console.warn("Incomplete transaction receipt; keeping transfer without receipt details", {
        transaction: tx,
        receipt: receiptData
      });
    }

    return {
      blockchain,
      block_id: parseInt(tx.blockNum, 16),
      height: parseInt(tx.blockNum, 16),
      timestamp: String(
        parseAlchemyBlockTimestamp(tx.metadata?.blockTimestamp) ??
        timestampByBlock.get(tx.blockNum)
      ),
      timestamp_iso: tx.metadata?.blockTimestamp || null,
      hash: tx.hash,
      amount: tx.value ? (parseFloat(tx.value)).toString() : "0",
      fee: formattedFee,
      memo: "",
      status: "applied",
      sender_key: tx.from?.toLowerCase() || null,
      receiver_key: tx.to?.toLowerCase() || null,
      sender_name: tx.from ? tx.from.slice(0, 6) + "..." + tx.from.slice(-4) : "unknown",
      receiver_name: tx.to ? tx.to.slice(0, 6) + "..." + tx.to.slice(-4) : "unknown",
      command_type,
      label: command_type,
      token_contract: tx.rawContract?.address ? tx.rawContract.address.toLowerCase() : null,
      token_receiver: tx.to?.toLowerCase() || null,
      token_amount: tokenAmount,
      token_name: tx.asset || null,
      token_decimals: tx.category === "erc1155" || tx.category === "erc721" ? 0 : getAlchemyTokenDecimals(tx),
      token_id: tokenId,
      // 📦 Nouveaux champs enrichis depuis receipt :
      block_hash: receiptData?.blockHash || null,
      gas_used: receiptData?.gasUsed || null,
      gas_price: receiptData?.effectiveGasPrice || null,
      receipt_from: receiptData?.from?.toLowerCase() || null,
      receipt_to: receiptData?.to?.toLowerCase() || null,
      receipt_contract_address: contractAddress,
      receipt_logs: receiptData?.logs || [],
      transfer_id: getAlchemyTransferIdentity(tx)
    };
  }));

  return enriched;
}

async function fetchMinaTransactions(publicKey, limit) {
  const hasDateRange = FETCH_START_TIMESTAMP !== null || FETCH_END_TIMESTAMP !== null;
  const pageSize = hasDateRange ? Math.min(1000, Math.max(100, limit)) : limit;
  const collected = [];
  let offset = 0;
  let pageCount = 0;
  const maxPages = 200;

  while (!cancelRequested && collected.length < limit && pageCount < maxPages) {
    const res = await fetch("https://www.akirion.com:4664/proxy?url=https://minataur.net/api/v1/transactions", {
      method: "POST",
      headers: {
        "Minataur-Authorization": API_TOKEN,
        "x-api-key": "755beb7f-24bc-4ead-924c-031e89af6d89",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ publicKey, limit: pageSize, offset })
    });

    await assertApiResponse(res, "Minataur API");
    const json = await res.json();
    const page = json?.payload?.transactions;
    if (!Array.isArray(page)) throw new Error("Unexpected response format from Minataur API");

    if (!hasDateRange) return page;
    collected.push(...page.filter(isTransactionInFetchDateRange));

    const timestamps = page.map(getTransactionTimestampMs).filter(Number.isFinite);
    const oldestTimestamp = timestamps.length ? Math.min(...timestamps) : null;
    if (!page.length || page.length < pageSize ||
        (FETCH_START_TIMESTAMP !== null && oldestTimestamp !== null && oldestTimestamp < FETCH_START_TIMESTAMP)) break;

    offset += pageSize;
    pageCount++;
  }

  if (pageCount >= maxPages) console.warn(`Minataur date pagination stopped after ${maxPages} pages for ${publicKey}.`);
  return collected.slice(0, limit);
}

async function requestMinaDevnetRosetta(path, body) {
  const target = `${MINA_DEVNET_ROSETTA_URL}${path}`;
  const response = await fetch(`https://www.akirion.com:4664/proxy?url=${encodeURIComponent(target)}`, {
    method: "POST",
    headers: { "x-api-key": MINA_ROSETTA_PROXY_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await assertApiResponse(response, `Mina Devnet Rosetta ${path}`);
  const json = await response.json();
  if (json?.code !== undefined && json?.message) throw new Error(`Rosetta: ${json.message}`);
  return json;
}

async function getMinaDevnetBlockTimestamp(blockIdentifier) {
  const key = `${blockIdentifier?.index}:${blockIdentifier?.hash || ""}`;
  if (!minaRosettaBlockTimestampCache.has(key)) {
    const pending = requestMinaDevnetRosetta("/block", {
      network_identifier: window.MinaRosettaAdapter.NETWORK_IDENTIFIER,
      block_identifier: blockIdentifier
    }).then(result => {
      const timestamp = Number(result?.block?.timestamp);
      if (!Number.isFinite(timestamp)) throw new Error(`Missing Rosetta timestamp for block ${blockIdentifier?.index}`);
      return timestamp < 1e12 ? timestamp * 1000 : timestamp;
    }).catch(error => {
      minaRosettaBlockTimestampCache.delete(key);
      throw error;
    });
    minaRosettaBlockTimestampCache.set(key, pending);
  }
  return minaRosettaBlockTimestampCache.get(key);
}

async function fetchMinaDevnetTransactions(publicKey, limit) {
  if (!window.MinaRosettaAdapter) throw new Error("Mina Devnet Rosetta adapter is unavailable");
  return window.MinaRosettaAdapter.fetchAddressTransactions(publicKey, limit, {
    request: requestMinaDevnetRosetta,
    getBlockTimestamp: getMinaDevnetBlockTimestamp,
    fromTimestamp: FETCH_START_TIMESTAMP,
    toTimestamp: FETCH_END_TIMESTAMP,
    isCancelled: () => cancelRequested
  });
}



async function fetchTransactionsForKey2(publicKey, blockchain = selectedBlockchain, delay = 0) {
    const normalizedKey = blockchain === "polygon" ? publicKey.toLowerCase() : publicKey;
    
    if (normalizedKey === "genesis") 
      return;
    
    delay = delayByBlockchain[blockchain] || delay;
    console.log("selectedBlockchain : ", selectedBlockchain);
    console.log("Normalized Key : ", normalizedKey);

    const chain = blockchain;
    if (!visitedKeysByChain.has(chain)) {
      visitedKeysByChain.set(chain, new Set());
    }
    const visitedForChain = visitedKeysByChain.get(chain);

    if (visitedForChain.has(normalizedKey)) return [];
    visitedForChain.add(normalizedKey);

    const limit = (normalizedKey === BASE_KEY) ? FIRST_ITERATION_LIMIT : LIMIT;

    try {
        if (delay > 0) {
            await new Promise(resolve => setTimeout(resolve, delay));
        }

        let transactions = [];

        if (blockchain === 'mina') {
            console.log("Calling Minataur API");
            transactions = Array.from(new Map((await fetchMinaTransactions(normalizedKey, limit)).map(tx => [tx.hash, tx])).values());

            transactions.forEach(tx => {
              tx.blockchain = 'mina';
              // 🔵 New fields added for ERC-20 Tokens
              tx.token_contract = null;
              tx.token_receiver = null;
              tx.token_amount = null;                                   
              tx.token_name = null,
              tx.token_decimals = null
            });


        } else if (blockchain === 'ethereum') {
            const etherscanApiKey = API_TOKEN;
          const url = `https://api.etherscan.io/api?module=account&action=txlist&address=${normalizedKey}&startblock=0&endblock=99999999&sort=asc&page=1&offset=${limit}&apikey=${etherscanApiKey}`;

            console.log("Calling Etherscan API");

            const res = await fetch(url);
            if (!res.ok) {
                throw new Error(`Etherscan API error: ${res.status} ${res.statusText}`);
            }

            const json = await res.json();
          
          if (!json || !json.result) {
                throw new Error("Unexpected response format from EtherScan API");
            }

            log_api_call (blockchain);
            
          if (json.status === "0" && json.message === "No transactions found") {
            console.log(`No transactions found for ${normalizedKey} on ${blockchain.toUpperCase()}.`);
            transactions = []; // Just return empty
          } else if (json.status === "1") {
            log_api_call(blockchain);

          transactions = [];

          for (const tx of json.result) {
            const isContractCreation = !tx.to;
            const isTokenTransfer = tx.input && tx.input.startsWith("0xa9059cbb");
              let tokenReceiver = null;
              let tokenAmount = null;
              let tokenName = null;
              let tokenDecimals = null;              
              
            if (isTokenTransfer && tx.input.length >= 138) {
                  try {
                tokenReceiver = "0x" + tx.input.slice(34, 74);
                tokenAmount = BigInt("0x" + tx.input.slice(74, 138)).toString();
                      const tokenInfo = getKnownTokenInfo(tx.to);
                      if (tokenInfo) {
                  tokenName = tokenInfo.symbol;
                  tokenDecimals = tokenInfo.decimals;
                  console.log(tokenInfo);
                      }
                  } catch (err) {
                      console.warn(`Failed to parse ERC20 input for tx ${tx.hash}`);
                  }
              }              

            const baseTx = {
                blockchain: blockchain,
                block_id: parseInt(tx.blockNumber),
                height: parseInt(tx.blockNumber),
                timestamp: `${parseInt(tx.timeStamp) * 1000}`,
                hash: tx.hash,
                nonce: tx.nonce,
                fee: (BigInt(tx.gasUsed) * BigInt(tx.gasPrice)).toString(),
                memo: "",
                sequence_no: null,
                status: tx.isError === "0" ? "applied" : "failed",
                failure_reason: tx.isError === "0" ? null : "error",
                confirm: null,
                sender_id: null,
                sender_key: tx.from.toLowerCase(),
                fee_payer_id: null,
                fee_payer_key: tx.from.toLowerCase(),
                fee_payer_name: null,
                chain_status: "canonical",
                block_hash: tx.blockHash,
                r_thief: 0,
                s_thief: 0,
                r_scammer: 0,
                s_scammer: 0,
                r_spammer: 0,
                s_spammer: 0,
              token_amount: tokenAmount,
              token_name: tokenName,
              token_decimals: tokenDecimals          
            };
                
            if (isTokenTransfer) {
              // 1. First record: the contract execution itself
              transactions.push({
                ...baseTx,
                command_type: "contract_call",
                amount: tx.value,
                sender_name: "noname",
                receiver_id: null,
                receiver_key: tx.to.toLowerCase(),
                receiver_name: "noname",
                label: "contract_call",
                token_amount: tokenAmount,
                token_name: tokenName,
                token_decimals: tokenDecimals   
              });

              // 2. Second record: the token transfer itself
              transactions.push({
                ...baseTx,
                command_type: "token_transfer",
                amount: "0", // direct token transfers don't move native ETH
                sender_name: "noname",
                receiver_id: null,
                receiver_key: tokenReceiver ? tokenReceiver.toLowerCase() : "unknown",
                receiver_name: tokenReceiver ? tokenReceiver.toLowerCase().slice(0,6) + "..." + tokenReceiver.toLowerCase().slice(-6) : "unknown",
                label: "token_transfer",
                token_contract: tx.to ? tx.to.toLowerCase() : null,
                token_receiver: tokenReceiver ? tokenReceiver.toLowerCase() : null,
                token_amount: tokenAmount,
                token_name: tokenName,
                token_decimals: tokenDecimals
            });
            } else {
              // Simple ETH transfer or contract call
              transactions.push({
                ...baseTx,
                command_type: tx.input && tx.input !== "0x" ? "contract_call" : "transfer",
                amount: tx.value,
                sender_name: "noname",
                receiver_id: null,
                receiver_key: isContractCreation ? tx.from.toLowerCase() : tx.to.toLowerCase(),
                receiver_name: isContractCreation ? "contract_creation" : "noname",
                label: tx.input && tx.input !== "0x" ? "contract_call" : "payment",
                token_amount: tokenAmount,
                token_name: tokenName,
                token_decimals: tokenDecimals   
              });
            }
          }
          }
        } else if (blockchain === 'polygon' || blockchain === 'bsc') {
          const apiKey = API_TOKEN;
          const apiBaseUrl = blockchain === 'polygon'
            ? 'https://api.polygonscan.com'
            : 'https://api.bscscan.com';
            
            const encodedTargetUrl = encodeURIComponent(
            `${apiBaseUrl}/api?module=account&action=txlist&address=${normalizedKey}&startblock=0&endblock=99999999&sort=asc&page=1&offset=${limit}&apikey=${apiKey}`
            );

          const url = blockchain === 'polygon'
            ? `${apiBaseUrl}/api?module=account&action=txlist&address=${normalizedKey}&startblock=0&endblock=99999999&sort=asc&page=1&offset=${limit}&apikey=${apiKey}`
            : `https://www.akirion.com:4664/proxy?url=${encodedTargetUrl}`; // Use proxy for BSC
        
          console.log(`Calling ${blockchain.toUpperCase()}Scan API`);

            const res = await fetch(url, {
            headers: blockchain === 'bsc' ? {
                    'x-api-key': '755beb7f-24bc-4ead-924c-031e89af6d89',
              'Content-Type': 'application/json'
            } : {}
            });
            
            if (!res.ok) {
            throw new Error(`${blockchain.toUpperCase()}Scan API error: ${res.status} ${res.statusText}`);
            }

            const json = await res.json();
          // 🛡️ Proper handling if "no transactions found"
          if (!json || !json.result) {
            throw new Error(`Unexpected response format from ${blockchain.toUpperCase()}Scan API`);
            }

          if (json.status === "0" && json.message === "No transactions found") {
            console.log(`No transactions found for ${normalizedKey} on ${blockchain.toUpperCase()}.`);
            transactions = []; // Just return empty
          } else if (json.status === "1") {
            log_api_call (blockchain);

          transactions = [];

          for (const tx of json.result) {
            const isContractCreation = !tx.to;
            const isTokenTransfer = tx.input && tx.input.startsWith("0xa9059cbb");
            let tokenReceiver = null;
            let tokenAmount = null;
            let tokenName = null;
            let tokenDecimals = null;

            if (isTokenTransfer && tx.input.length >= 138) {
              try {
                tokenReceiver = "0x" + tx.input.slice(34, 74);
                tokenAmount = BigInt("0x" + tx.input.slice(74, 138)).toString();
                const tokenInfo = getKnownTokenInfo(tx.to); // You already have this for Ethereum
                if (tokenInfo) {
                  tokenName = tokenInfo.symbol;
                  tokenDecimals = tokenInfo.decimals;
                  console.log(tokenInfo);
                }
              } catch (err) {
                console.warn(`Failed to parse ERC20 input for tx ${tx.hash}`);
              }
            }

            const baseTx = {
                blockchain: blockchain,
                block_id: parseInt(tx.blockNumber),
                height: parseInt(tx.blockNumber),
                timestamp: `${parseInt(tx.timeStamp) * 1000}`,
                hash: tx.hash,
                nonce: tx.nonce,
                fee: (BigInt(tx.gasUsed) * BigInt(tx.gasPrice)).toString(),
                memo: "",
                sequence_no: null,
                status: tx.isError === "0" ? "applied" : "failed",
                failure_reason: tx.isError === "0" ? null : "error",
                confirm: null,
                sender_id: null,
                sender_key: tx.from.toLowerCase(),
                fee_payer_id: null,
                fee_payer_key: tx.from.toLowerCase(),
                fee_payer_name: null,
                chain_status: "canonical",
                block_hash: tx.blockHash,
                r_thief: 0,
                s_thief: 0,
                r_scammer: 0,
                s_scammer: 0,
                r_spammer: 0,
                s_spammer: 0,
              token_amount: tokenAmount,
              token_name: tokenName,
              token_decimals: tokenDecimals
              };

            if (isTokenTransfer) {
              // 1. Contract execution
              transactions.push({
                ...baseTx,
                command_type: "contract_call",
                amount: tx.value,
                sender_name: "noname",
                receiver_id: null,
                receiver_key: tx.to.toLowerCase(),
                receiver_name: "noname",
                label: "contract_call",
                token_amount: tokenAmount,
                token_name: tokenName,
                token_decimals: tokenDecimals
            });

              // 2. Token transfer
              transactions.push({
                ...baseTx,
                command_type: "token_transfer",
                amount: "0", // Token transfers do not move native coins
                sender_name: "noname",
                receiver_id: null,
                receiver_key: tokenReceiver ? tokenReceiver.toLowerCase() : "unknown",
                receiver_name: tokenReceiver ? tokenReceiver.toLowerCase().slice(0,6) + "..." + tokenReceiver.toLowerCase().slice(-6) : "unknown",
                label: "token_transfer",
                token_contract: tx.to ? tx.to.toLowerCase() : null,
                token_receiver: tokenReceiver ? tokenReceiver.toLowerCase() : null,
                token_amount: tokenAmount,
                token_name: tokenName,
                token_decimals: tokenDecimals
              });
            } else {
              transactions.push({
                ...baseTx,
                command_type: tx.input && tx.input !== "0x" ? "contract_call" : "transfer",
                amount: tx.value,
                sender_name: "noname",
                receiver_id: null,
                receiver_key: isContractCreation ? tx.from.toLowerCase() : tx.to.toLowerCase(),
                receiver_name: isContractCreation ? "contract_creation" : "noname",
                label: tx.input && tx.input !== "0x" ? "contract_call" : "payment",
                token_amount: tokenAmount,
                token_name: tokenName,
                token_decimals: tokenDecimals
              });
            }
          }
          } else {
             throw new Error(`Error from ${blockchain.toUpperCase()}Scan API: ${json.message || "Unknown error"}`);
          }
        } else if (blockchain === 'solana') {
        
        // ======== SOLANA =========
          console.log("Calling Helius Solana API");

          const HELIUS_API_KEY = API_TOKEN;
          const url = `https://mainnet.helius-rpc.com/?api-key=${HELIUS_API_KEY}`;

          const signaturesPayload = {
            jsonrpc: "2.0",
            id: 1,
            method: "getSignaturesForAddress",
            params: [
              normalizedKey,
              { limit: limit }
            ]
          };

          const signaturesRes = await fetch(url, {
            method: "POST",
            headers: {
              'x-api-key': '755beb7f-24bc-4ead-924c-031e89af6d89',
              "Content-Type": "application/json"
            },
            body: JSON.stringify(signaturesPayload)
          });

          await assertApiResponse(signaturesRes, "Helius API");

          const signaturesJson = await signaturesRes.json();

          if (!signaturesJson || !signaturesJson.result) {
            throw new Error("Unexpected response format from Helius API");
          }
          
          console.log("signaturesJson : ", signaturesJson);

          appendLoaderLog(`🔄 Loading ${signaturesJson.result.length} tx for ${normalizedKey.slice(0, 6)}…${normalizedKey.slice(-6)}`);

          const txDetails = [];

          for (const sig of signaturesJson.result) {
            const txPayload = {
              jsonrpc: "2.0",
              id: 1,
              method: "getTransaction",
              params: [
                sig.signature,
                {
                  encoding: "jsonParsed",
                  maxSupportedTransactionVersion: 1
                }
              ]
            };

            const txRes = await fetch(url, {
              method: "POST",
              headers: {
                'x-api-key': '755beb7f-24bc-4ead-924c-031e89af6d89',
                "Content-Type": "application/json"
              },
              body: JSON.stringify(txPayload)
            });

            await assertApiResponse(txRes, "Helius API");
            const txJson = await txRes.json();
            if (txJson && txJson.result) {
              txDetails.push(txJson.result);
            }

            await sleep(delay);
          }

          log_api_call(blockchain);

          transactions = txDetails
            .filter(tx => tx !== null)
            .map(tx => {
              const accountKeys = tx.transaction.message.accountKeys;
              const senderKey = accountKeys[0].pubkey;

              let receiverKey = senderKey;
              if (tx.meta && tx.meta.postTokenBalances && tx.meta.postTokenBalances.length > 0) {
                const tokenRecipient = accountKeys[tx.meta.postTokenBalances[0].accountIndex];
                receiverKey = tokenRecipient.pubkey;
              } else if (accountKeys.length > 1) {
                receiverKey = accountKeys[1].pubkey;
              }

              return {
                tx,
                senderKey,
                receiverKey
              };
            })
            .filter(({ senderKey, receiverKey }) =>
              senderKey === normalizedKey || receiverKey === normalizedKey
            )
            .map(({ tx, senderKey, receiverKey }) => {
              const commandType = getSolCommandType(tx);
              
              const accountKeys = tx.transaction.message.accountKeys;

              let amount = "0";
              if (tx.meta && tx.meta.preToken && tx.meta.postToken) {
                const receiverIndex = accountKeys.findIndex(k => k.pubkey === receiverKey);
                if (receiverIndex >= 0) {
                  const pre = tx.meta.preToken[receiverIndex] || 0;
                  const post = tx.meta.postToken[receiverIndex] || 0;
                  if (post - pre > 0) {
                    amount = (post - pre).toString();
                  }
                }
              }

              return {
                blockchain: blockchain,
                block_id: tx.slot,
                height: tx.slot,
                timestamp: tx.blockTime ? `${tx.blockTime * 1000}` : null,
                hash: tx.transaction.signatures[0],
                command_type: commandType,
                nonce: null,
                amount: amount,
                fee: tx.meta?.fee?.toString() || "0",
                memo: "",
                sequence_no: null,
                status: tx.meta?.err ? "failed" : "applied",
                failure_reason: tx.meta?.err ? JSON.stringify(tx.meta.err) : null,
                confirm: null,
                sender_id: null,
                sender_key: senderKey,
                receiver_key: receiverKey,
                sender_name: "noname",
                receiver_id: null,
                receiver_name: "noname",
                fee_payer_id: null,
                fee_payer_key: senderKey,
                fee_payer_name: null,
                chain_status: "canonical",
                block_hash: tx.slot,
                r_thief: 0,
                s_thief: 0,
                r_scammer: 0,
                s_scammer: 0,
                r_spammer: 0,
                s_spammer: 0,
                // 🔵 New fields added for ERC-20 Tokens
                token_contract: null,
                token_receiver: null,
                token_amount: null,
                token_name: null,
                token_decimals: null
              };
            });
        }

        console.log(transactions);

        currentStep++;
        updateProgressBar(currentStep, totalSteps);
        return transactions;

    } catch (error) {
        console.error("Error occurred:", error);
        cancelRequested = true;
        hideLoader();
        showApiError(error, capitalize(blockchain));
        return transactions || [];
    }
}

async function fetchTransactionsForKey(publicKey, blockchain = selectedBlockchain, delay = 0, load = null) {
    const normalizedKey = normalizeAddressForChain(publicKey, blockchain);
      
    if (normalizedKey === "genesis") 
      return;
    
    delay = delayByBlockchain[blockchain] || delay;
    console.log("selectedBlockchain : ", selectedBlockchain);
    console.log("Normalized Key : ", normalizedKey);

  const chain = blockchain;
  if (!visitedKeysByChain.has(chain)) {
    visitedKeysByChain.set(chain, new Set());
  }
  const visitedForChain = visitedKeysByChain.get(chain);

  let limit;

  if (["mina", "mina-devnet", "bitcoin"].includes(blockchain)) {
    limit = (normalizedKey.toLowerCase() === BASE_KEY.toLowerCase())
      ? FIRST_ITERATION_LIMIT
      : LIMIT;
  } else {
    limit = (normalizedKey.toLowerCase() === BASE_KEY.toLowerCase())
      ? Math.floor(FIRST_ITERATION_LIMIT / 2)
      : Math.floor(LIMIT / 2);
  }

  limit = Math.max(1, Math.floor(limit)); // évite un limit de 0 ou inférieur


    console.log("normalizedKey=",normalizedKey, " | BASEKEY=",BASE_KEY);

    try {
        if (delay > 0) {
            await new Promise(resolve => setTimeout(resolve, delay));
        }

        let transactions = [];

        //log_api_call(blockchain);

        if (blockchain === 'mina') {
            console.log("Calling Minataur API");
            transactions = Array.from(new Map((await fetchMinaTransactions(normalizedKey, limit)).map(tx => [tx.hash, tx])).values());

            transactions.forEach(tx => {
              tx.blockchain = 'mina';
              // 🔵 New fields added for ERC-20 Tokens
              tx.token_contract = null;
              tx.token_receiver = null;
              tx.token_amount = null;                                   
              tx.token_name = null,
              tx.token_decimals = null
            });


        } else if (blockchain === "mina-devnet") {
          console.log("Calling Mina Devnet Rosetta API");
          transactions = await fetchMinaDevnetTransactions(normalizedKey, limit);
        } else if (blockchain === "bitcoin") {
          if (!window.BitcoinAdapter) throw new Error("Bitcoin adapter is unavailable");
          transactions = window.BitcoinAdapter.isBitcoinTxid(normalizedKey)
            ? await window.BitcoinAdapter.fetchTransaction(normalizedKey)
            : await window.BitcoinAdapter.fetchAddressTransactions(normalizedKey, limit);
        } else if (isEvmChain(blockchain) || blockchain === "solana" || blockchain === "tezos") {
          transactions = await fetchTransactionsFromAlchemy(normalizedKey, blockchain, limit, load);
        }

        transactions = filterTransactionsByFetchDateRange(transactions);

        visitedForChain.add(normalizedKey);
        addNodeFetchCoverage(
          chain,
          normalizedKey,
          getNodeFetchCoverageSignature(chain, limit)
        );

        console.log(transactions);

        currentStep++;
        updateProgressBar(currentStep, totalSteps);
        return transactions;

    } catch (error) {
    console.warn("⚠️ Error during fetch, continuing anyway:", error.message || error);
    
    // Optionnel : log visible pour debugging si debugLevel >= 2
    console.warn(`⚠️ Error fetching tx for ${normalizedKey}: ${error.message}`);
    visitedForChain.delete(normalizedKey);
    if (getApiErrorStatus(error) === 429) {
      cancelRequested = true;
      hideLoader();
    }
    showApiError(error, capitalize(blockchain));

    // On continue le processus même en cas d'échec
    return typeof transactions !== "undefined" ? transactions : [];
    }
}

async function buildGraphRecursively(publicKey, depth, level = 0, chainOverride = null, fetchProfileSignature = null) {
  const chain = chainOverride || selectedBlockchain;

  const normalizedKey = normalizeAddressForChain(publicKey, chain);
    
  if (normalizedKey === "genesis") return;
  if (!window.initialPublicKey) window.initialPublicKey = normalizedKey;

  if (depth < 0 || cancelRequested) return;

  // Init visitedKeysByChain[chain]
  if (!visitedKeysByChain.has(chain)) {
    visitedKeysByChain.set(chain, new Set());
  }
  const visitedForChain = visitedKeysByChain.get(chain);
  const profileSignature = fetchProfileSignature || getFetchProfileSignature(chain, BASE_KEY, depth);

  if (hasFetchProfile(chain, normalizedKey, profileSignature)) return;
  // Mark before recursion so cycles in the graph cannot trigger the same API
  // request repeatedly during one incremental fetch run.
  addFetchProfile(chain, normalizedKey, profileSignature);

  log_api_call(chain);
    
  while (pause) await new Promise(r => setTimeout(r, 100));
  if (cancelRequested) {
    removeFetchProfile(chain, normalizedKey, profileSignature);
    return;
  }
  const load = { address: normalizedKey, chain, level, received: isAlchemyEvmChain(chain) || chain === "solana" ? 0 : null };
  let transactions;
  logAddressLoading(load);
  activeAddressLoads.add(load);
  try {
    transactions = await fetchTransactionsForKey(normalizedKey, chain, 1000, load);
  } finally {
    activeAddressLoads.delete(load);
  }

  // fetchTransactionsForKey only records the address as visited after a
  // successful API response. Failed requests must remain retryable.
  if (!visitedForChain.has(normalizedKey)) {
    removeFetchProfile(chain, normalizedKey, profileSignature);
    return;
  }

  transactionsByNeighbor[normalizedKey] = transactions; // ✅ ici

  appendLoaderLog(`🔄 Loaded ${transactions.length} tx for ${normalizedKey.slice(0, 4)}…${normalizedKey.slice(-4)} on ${chain} depth ${level}`);

  const isValidEdge = (tx) => tx?.sender_key && tx?.receiver_key; // && tx.sender_key !== tx.receiver_key;

  const addOrUpdateNode = (key, name, chain) => {
    if (!graph.hasNode(key)) {
      graph.addNode(key, {
        label: `${name !== "noname" ? name : "Address"} (${key.slice(0, 6)}…${key.slice(-6)})`,
        name,
        chains: [chain],
        x: Math.random() * 1000,
        y: Math.random() * 1000
      });
    } else {
      const existingChains = graph.getNodeAttribute(key, 'chains') || [];
      if (!existingChains.includes(chain)) {
        graph.setNodeAttribute(key, 'chains', [...existingChains, chain]);
      }
    }
    applyPersistedNodeCustomColor(key);
  };

  for (const tx of transactions) {
    const sender = tx.sender_key;
    const receiver = tx.receiver_key;
    
    if (tx.command_type === "stake") {
      console.warn("🌱 Stake tx detected:", tx);
    }
    
    if (!isValidEdge(tx)) {
      console.warn(`⚠️ Skipping tx with missing or invalid sender/receiver:`, tx);
      continue;
    }    
    
    const senderName = tx.sender_name;
    const receiverName = tx.receiver_name;
    const txChain = tx.blockchain || chain;

    addOrUpdateNode(sender, senderName, txChain);
    addOrUpdateNode(receiver, receiverName, txChain);

    const edgeId = tx.transfer_id
      ? `${txChain}:${tx.transfer_id}`
      : `${txChain}:${tx.hash}-${tx.command_type}-${sender}-${receiver}-${tx.token_contract || "native"}-${tx.token_id ?? tx.nonce ?? ""}`;
    const edgeColor =
        isTokenMovement(tx.command_type)
        ? "#f9a825" // 🟨 Dark Yellow for token transfers
        : tx.status === "applied"
          ? "#ccc"  // Light grey for normal applied tx
          : "#f66"; // Red for failed

    if (!graph.hasEdge(edgeId)) {
      const timestamp = parseInt(tx.timestamp); // parse to ensure it's a number
      graph.addEdgeWithKey(edgeId, sender, receiver, {
        label: tx.command_type,
        command_type: tx.command_type,
        contract_call_entrypoint: tx.contract_call_entrypoint ? tx.contract_call_entrypoint : null,  // Store the specific entrypoint here
        status: tx.status,
        sender_key: tx.sender_key,
        receiver_key: tx.receiver_key,
        sender_name: tx.sender_name,
        receiver_name: tx.receiver_name,
        timestamp: timestamp,
        fee: tx.fee,
        amount: tx.amount,
        block_id: tx.block_id,
        block_hash: tx.block_hash,
        memo: tx.memo,
        blockchain: txChain,
        token_contract: tx.token_contract,
        token_receiver: tx.token_receiver,
        token_amount: tx.token_amount,        
        token_name: tx.token_name,
        token_decimals: tx.token_decimals,
        token_id: tx.token_id ?? null,
        token_symbol: tx.token_symbol || null,
        transfer_id: tx.transfer_id || null,
        utxo_ambiguous: tx.utxo_ambiguous === true,
        color: edgeColor,
        hash: tx.hash 
      });
    }
  }

  // 🎨 Color every node from its own dominant chain, not from the sidebar.
  refreshNodeChainColors(chain);

  // Prepare next keys
  const normalize = (key) => key ? normalizeAddressForChain(key, chain) : key;

  const nextKeys = [...new Set(
    transactions.flatMap(t => [
      normalize(t.receiver_key),
      normalize(t.sender_key)
    ]).filter(k => k && k !== normalizedKey && (chain !== "bitcoin" || window.BitcoinAdapter?.isBitcoinAddress(k)))
  )];



  visitedForChain.add(normalizedKey);

  /*for (const t of transactions) {
    const rk = t.receiver_key;
    if (!rk) continue;
    
    const rkLower = rk.toLowerCase();
    const isSame = rkLower === normalizedKey;

    if (isSame) {
      console.warn("⚠️ Receiver equals normalizedKey after toLowerCase:");
      console.warn("  → receiver_key (original):", rk);
      console.warn("  → normalizedKey:", normalizedKey);
    } else {
      console.log("📬 New candidate receiver:", rk, "→", rkLower);
    }
  }*/

  totalSteps += nextKeys.length;
  updateProgressBar(currentStep, totalSteps);
  
  for (const k of nextKeys) {
    if (cancelRequested) break;
    await buildGraphRecursively(k, depth - 1, level + 1, chain, profileSignature);
  }  
  
}

function applyNodeSizesByDegree() {
  graph.forEachNode(node => {
    const degree = graph.degree(node);
    graph.setNodeAttribute(node, "size", 4 + Math.sqrt(degree));
  });
}

function stopLayout() {
  layoutController.stop({ remember: true });
}

function getAutomaticLayoutIterations(profile = "initial") {
  const nodeCount = graph?.order || 0;

  if (profile === "incremental") return nodeCount <= 500 ? 500 : 250;
  if (nodeCount <= 150) return 2000;
  if (nodeCount <= 400) return 1200;
  if (nodeCount <= 1000) return 600;
  if (nodeCount <= 2000) return 250;
  return 100;
}

function animateLayout(iterations = null, profile = "initial") {
  layoutController.run({
    iterationsOverride: iterations ?? (profile === "initial" ? null : getAutomaticLayoutIterations(profile)),
    origin: "automatic"
  });
}

function setFilterPanelVisible(visible, { persist = true } = {}) {
  isFilterPanelVisible = Boolean(visible);
  const legend = document.getElementById("legend");
  const button = document.getElementById("filter-toggle-btn");

  const interfaceCanShowFilters = !isFullscreen || fullscreenUiVisible;
  if (legend) {
    legend.style.display = isFilterPanelVisible && interfaceCanShowFilters ? "block" : "none";
  }
  if (button) {
    const label = isFilterPanelVisible ? "Hide filters" : "Show filters";
    button.classList.toggle("is-active", isFilterPanelVisible);
    button.setAttribute("aria-pressed", String(isFilterPanelVisible));
    button.setAttribute("aria-label", label);
    button.title = label;
  }

  if (persist) {
    try {
      localStorage.setItem(FILTER_PANEL_VISIBILITY_KEY, String(isFilterPanelVisible));
    } catch (error) {
      console.warn("Could not save filter visibility:", error);
    }
  }
}

function deleteSelectedNode(nodeId) {
  const panel = document.getElementById("side-panel");
  
  if (!graph.hasNode(nodeId)) return;

  // Clear selection *before* deletion
  if (selectedNode === nodeId) selectedNode = null;
  if (hoveredNode === nodeId) hoveredNode = null;

  if (isLayoutRunning) {
    stopLayoutInWorker();
    isLayoutRunning = false;
    setLayoutUiState("stopped");
  }

  const neighbors = graph.neighbors(nodeId);
  const toDelete = new Set([nodeId]); // Start with selected node

  neighbors.forEach(neighbor => {
    const neighborEdges = graph.edges(neighbor);
    let connectedOutside = false;

    for (const edge of neighborEdges) {
      const other = graph.source(edge) === neighbor ? graph.target(edge) : graph.source(edge);
      if (other !== nodeId && !toDelete.has(other)) {
        connectedOutside = true;
        break;
      }
    }

    if (!connectedOutside) {
      toDelete.add(neighbor);
    }
  });

  // Drop all nodes marked for deletion
  toDelete.forEach(n => {
    // Extra safety before deleting
    if (selectedNode === n) selectedNode = null;
    if (hoveredNode === n) hoveredNode = null;
    if (graph.hasNode(n)) graph.dropNode(n);
  });

  for (const node of [...manuallyMultiSelectedNodes]) if (!graph.hasNode(node)) manuallyMultiSelectedNodes.delete(node);
  for (const node of [...timelineMultiSelectedNodes]) if (!graph.hasNode(node)) timelineMultiSelectedNodes.delete(node);
  for (const edge of [...datePlaybackFocusedEdges]) if (!graph.hasEdge(edge)) datePlaybackFocusedEdges.delete(edge);
  if (strictTouchFocusedNode && !graph.hasNode(strictTouchFocusedNode)) strictTouchFocusedNode = null;
  rebuildTransactionsByNeighbor();
  refreshDateSlicerAfterGraphMutation();
  rebuildVisibleGraphMetrics();

  setNodePanelOpen(false);
  syncNodeDirectionFilterControls();
  renderer.refresh();
}

function renderTransactionDeleteButton(edgeId) {
  const encodedEdgeId = encodeURIComponent(String(edgeId)).replaceAll("'", "%27");
  return `<button class="transaction-delete-button" type="button"
    onclick="deleteTransactionFromGraph('${encodedEdgeId}'); return false;"
    aria-label="Delete this transfer from the graph" title="Delete this transfer from the graph">&times;</button>`;
}

function renderTransactionActionHeader(nodeId) {
  const encodedNodeId = encodeURIComponent(String(nodeId)).replaceAll("'", "%27");
  return `<th class="transaction-action-column" aria-label="Delete visible interactions">
    <button class="transaction-action-header" type="button"
      onclick="deleteNodeFromTransactionHeader('${encodedNodeId}'); return false;"
      aria-label="Delete this node's visible interactions"
      title="Delete this node's interactions matching the active filters">&times;</button>
  </th>`;
}

function deleteNodeFromTransactionHeader(encodedNodeId) {
  let nodeId;
  try {
    nodeId = decodeURIComponent(encodedNodeId);
  } catch (_) {
    nodeId = String(encodedNodeId || "");
  }
  deleteVisibleNodeInteractions(nodeId);
}

function deleteVisibleNodeInteractions(nodeId) {
  if (!graph?.hasNode(nodeId)) return;

  if (isLayoutRunning) {
    stopLayoutInWorker();
    isLayoutRunning = false;
    setLayoutUiState("stopped");
  }

  const visibleEdges = graph.edges(nodeId).filter(edge =>
    graphEdgeMatchesActiveView(edge, nodeId)
  );
  const affectedNodes = new Set([nodeId]);

  visibleEdges.forEach(edge => {
    affectedNodes.add(graph.source(edge));
    affectedNodes.add(graph.target(edge));
    graph.dropEdge(edge);
  });

  affectedNodes.forEach(affectedNode => {
    if (!graph.hasNode(affectedNode) || graph.degree(affectedNode) > 0) return;
    if (selectedNode === affectedNode) selectedNode = null;
    if (hoveredNode === affectedNode) hoveredNode = null;
    graph.dropNode(affectedNode);
  });

  rebuildTransactionsByNeighbor();
  refreshDateSlicerAfterGraphMutation();
  rebuildVisibleGraphMetrics();

  if (selectedNode && graph.hasNode(selectedNode)) {
    showNodePanel(selectedNode, false);
  } else {
    setNodePanelOpen(false);
  }
  renderer.refresh();
}

function deleteTransactionFromGraph(encodedEdgeId) {
  let edgeId;
  try {
    edgeId = decodeURIComponent(encodedEdgeId);
  } catch (_) {
    edgeId = String(encodedEdgeId || "");
  }
  if (!graph?.hasEdge(edgeId)) return;

  if (isLayoutRunning) {
    stopLayoutInWorker();
    isLayoutRunning = false;
    setLayoutUiState("stopped");
  }

  const source = graph.source(edgeId);
  const target = graph.target(edgeId);
  graph.dropEdge(edgeId);

  [source, target].forEach(nodeId => {
    if (!graph.hasNode(nodeId) || graph.degree(nodeId) > 0) return;
    if (selectedNode === nodeId) selectedNode = null;
    if (hoveredNode === nodeId) hoveredNode = null;
    graph.dropNode(nodeId);
  });

  rebuildTransactionsByNeighbor();
  refreshDateSlicerAfterGraphMutation();
  rebuildVisibleGraphMetrics();

  if (selectedNode && graph.hasNode(selectedNode)) {
    showNodePanel(selectedNode, false);
  } else {
    setNodePanelOpen(false);
  }
  renderer.refresh();
}

function updateProgressBar(step, max) {
  const bar = document.getElementById("progress-bar");
  const text = document.getElementById("progress-text");
  bar.max = max;
  bar.value = step;
  text.textContent = `${Math.round((step / max) * 100)}%`;
}

function isLightTheme() {
  return currentTheme === "light";
}

function formatTimestamp(timestamp) {
  if (timestamp === null || timestamp === undefined || timestamp === "") return "-";
  var t = Number(timestamp);
  if (!Number.isFinite(t) || t <= 0) return "-";
  var date = new Date(t);
  if (isNaN(date.getTime())) return "-";
  return date.toISOString().replace(/:\d{2}\.\d{3}Z$/, "Z");
}

function formatTransactionTimestamp(timestamp, status) {
  const formatted = formatTimestamp(timestamp);
  return formatted === "-" && status === "pending" ? "Pending" : formatted;
}

function formatTokenAmount(amount, decimals = 18) {
  try {
    if (!amount) return "0";

    // Convert hex if necessary
    if (typeof amount === "string" && amount.startsWith("0x")) {
      amount = BigInt(amount);
    } else if (typeof amount === "string" && /^[0-9]+$/.test(amount)) {
      amount = BigInt(amount);
    } else if (typeof amount === "number" && Number.isInteger(amount)) {
      amount = BigInt(amount);
    } else {
      // If it's a decimal number, return it as is (assuming it's already formatted)
      return Number(amount).toLocaleString(undefined, {
        minimumFractionDigits: 0,
        maximumFractionDigits: 6
      });
    }

    const divisor = BigInt(10) ** BigInt(decimals);
    const result = Number(amount) / Number(divisor);

    return result.toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 6
    });

  } catch (e) {
    console.warn("Invalid token amount:", amount, e);
    return "0";
  }
}

async function fetchMoreForNode(key, chain = selectedBlockchain) {
  cancelRequested = false;

  const previousInitialKey = BASE_KEY;
  const initialFirstLimit = FIRST_ITERATION_LIMIT;
  const initialLimit = LIMIT;
  
  BASE_KEY = key;
  FIRST_ITERATION_LIMIT = getRequestedNodeFetchLimit();
  LIMIT = 0;
  showOverlaySpinner(chain, FIRST_ITERATION_LIMIT);  // ⬅️ Show fullscreen spinner
  //showLoader();
  const fetchProfileSignature = getFetchProfileSignature(chain, key, 0);
  await buildGraphRecursively(key, 0, 0, chain, fetchProfileSignature); // 👉 passe `chain`
  applyNodeSizesByDegree();
  setupReducers();
  rebuildTransactionsByNeighbor();
  setupDateSlicer(); // ✅ Update the slicer to reflect new edges
  if (isLayoutRunning) {
    stopLayoutInWorker();
    isLayoutRunning = false;
    setLayoutUiState("stopped");
  }  
  renderer.refresh();
  //hideLoader();
  hideOverlaySpinner();       // ⬅️ Hide spinner overlay
  showNodePanel(key); // 🔁 Refresh node panel after fetch
  // A cross-chain expansion is an explicit user action: honor every current
  // layout setting, including the iterations field, instead of using the
  // automatic incremental profile.
  // The layout recomputes every node position. Refit the camera when it ends
  // so clusters from the previously loaded chains cannot move off-screen and
  // appear to have been deleted.
  recenterAfterLayout = true;
  animateLayout(null, "initial");

  BASE_KEY = previousInitialKey;
  //FIRST_ITERATION_LIMIT = initialFirstLimit;
  LIMIT = initialLimit;
}



function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function getChainIcon(chain) {
  return blockchainSVGs[chain] || "";
}

function isTimestampInCurrentRange(timestamp) {
  if (timestamp === null || timestamp === undefined || timestamp === "") return false;
  const value = Number(timestamp);
  const [min, max] = currentRange;
  if (typeof datePlaybackAdvancedEnabled !== "undefined" && datePlaybackAdvancedEnabled) return Number.isFinite(value) && value >= Number(min) && value <= Number(max);
  const lowerBound = new Date(min);
  const upperBound = new Date(max);
  lowerBound.setHours(0, 0, 0, 0);
  upperBound.setHours(24, 0, 0, 0);
  // The labels expose calendar days, so both selected days are inclusive even
  // when the underlying slider handles retain a transaction's time of day.
  return Number.isFinite(value) && value >= lowerBound.getTime() && value < upperBound.getTime();
}

function setNodeTransactionsChronological(enabled) {
  showNodeTransactionsChronologically = Boolean(enabled);
  if (selectedNode && graph?.hasNode(selectedNode)) showNodePanel(selectedNode, false);
}

function getNodeTransactionRenderContext(node) {
  return JSON.stringify({
    node,
    chronological: showNodeTransactionsChronologically,
    sort: nodeTransactionSort,
    range: currentRange,
    commandTypes: [...commandTypeFilter].sort(),
    chains: [...chainFilter].sort(),
    tokens: [...tokenFilter].sort(),
    nodeColors: [...nodeColorFilter].sort(),
    minimumNodeExchangeAmount,
    timelineEdges: [...datePlaybackFocusedEdges].sort()
  });
}

function resetNodeTransactionPaginationIfNeeded(node) {
  const context = getNodeTransactionRenderContext(node);
  if (context !== nodeTransactionRenderContext) {
    nodeTransactionRenderContext = context;
    nodeTransactionRenderLimit = NODE_TRANSACTION_PAGE_SIZE;
  }
}

function renderNodeTransactionLoadMore(total) {
  const shown = Math.min(nodeTransactionRenderLimit, total);
  if (shown >= total) return "";
  return `<div class="node-transactions-pagination">
    <span>Showing ${shown.toLocaleString()} of ${total.toLocaleString()} operations</span>
    <button type="button" onclick="showMoreNodeTransactions()">Load 100 more</button>
  </div>`;
}

function showMoreNodeTransactions() {
  if (!selectedNode || !graph?.hasNode(selectedNode)) return;
  const details = document.getElementById("node-details");
  const previousScrollTop = details?.scrollTop || 0;
  nodeTransactionRenderLimit += NODE_TRANSACTION_PAGE_SIZE;
  showNodePanel(selectedNode, false);
  if (details) details.scrollTop = previousScrollTop;
}

function loadNodeTransactionSort() {
  const fallback = { column: "timestamp", direction: "desc" };
  try {
    const saved = JSON.parse(localStorage.getItem(NODE_TRANSACTION_SORT_STORAGE_KEY));
    const columns = new Set(["timestamp", "linkedNode", "blockchain", "block", "type", "amount", "fee", "status"]);
    if (columns.has(saved?.column) && ["asc", "desc"].includes(saved?.direction)) return saved;
  } catch (error) {
    console.warn("Unable to restore transaction sorting:", error);
  }
  return fallback;
}

function setNodeTransactionSort(column) {
  nodeTransactionSort = {
    column,
    direction: nodeTransactionSort.column === column && nodeTransactionSort.direction === "asc" ? "desc" : "asc"
  };
  try {
    localStorage.setItem(NODE_TRANSACTION_SORT_STORAGE_KEY, JSON.stringify(nodeTransactionSort));
  } catch (error) {
    console.warn("Unable to save transaction sorting:", error);
  }
  if (selectedNode && graph?.hasNode(selectedNode)) showNodePanel(selectedNode, false);
}

function renderSortableTransactionHeader(column, label, textAlign = "center") {
  const active = nodeTransactionSort.column === column;
  const indicator = active ? (nodeTransactionSort.direction === "asc" ? " ▲" : " ▼") : "";
  const nextDirection = active && nodeTransactionSort.direction === "asc" ? "descending" : "ascending";
  return `<th style="text-align:${textAlign};" aria-sort="${active ? (nodeTransactionSort.direction === "asc" ? "ascending" : "descending") : "none"}">
    <button type="button" class="transaction-sort-button" onclick="setNodeTransactionSort('${column}')"
      title="Sort ${nextDirection}">${label}<span aria-hidden="true">${indicator}</span></button>
  </th>`;
}

function parseNodeTransactionNumber(value) {
  if (typeof value === "string" && /^0x[0-9a-f]+$/i.test(value)) return Number(BigInt(value));
  const number = Number.parseFloat(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

function getSortableNodeTransactionAmount(tx, field) {
  const value = parseNodeTransactionNumber(tx[field]);
  if (field === "amount" && isAlchemyEvmChain(tx.blockchain)) return value;
  if (field === "token_amount") {
    if (tx.blockchain === "solana" && !/^0x/i.test(String(tx.token_amount ?? ""))) return value;
    const decimals = tx.token_decimals ?? getKnownTokenInfo(tx.token_contract)?.decimals ?? 18;
    return value / Math.pow(10, decimals);
  }
  return value / Math.pow(10, getDecimalsForBlockchain(tx.blockchain));
}

function normalizeEdgeVisualMetric(value, minimum, maximum) {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(maximum) || maximum <= minimum) {
    return MIN_WEIGHTED_EDGE_SIZE;
  }
  const safeMinimum = Math.max(0, minimum);
  const denominator = Math.log1p(maximum) - Math.log1p(safeMinimum);
  if (denominator <= 0) return MIN_WEIGHTED_EDGE_SIZE;
  const ratio = (Math.log1p(value) - Math.log1p(safeMinimum)) / denominator;
  return MIN_WEIGHTED_EDGE_SIZE + Math.max(0, Math.min(1, ratio)) *
    (MAX_WEIGHTED_EDGE_SIZE - MIN_WEIGHTED_EDGE_SIZE);
}

function getEdgeRelationKey(source, target) {
  return [String(source), String(target)].sort().join("\u0000");
}

function getEdgeAssetKey(attributes) {
  const chain = attributes.blockchain || "unknown";
  const command = attributes.command_type || attributes.label;
  if (isTokenMovement(command)) {
    const token = attributes.token_contract || attributes.token_id || attributes.token_name || "unknown-token";
    return `${chain}:token:${String(token).toLowerCase()}`;
  }
  return `${chain}:native`;
}

function getEdgeTransferredAmount(attributes) {
  const command = attributes.command_type || attributes.label;
  if (attributes.blockchain === "bitcoin" && attributes.utxo_ambiguous === true) return 0;
  if (isTokenMovement(command)) {
    return getSortableNodeTransactionAmount(attributes, "token_amount");
  }
  // Contract values are execution fields, not necessarily asset movements.
  if (!["payment", "transfer"].includes(command)) return 0;
  return getSortableNodeTransactionAmount(attributes, "amount");
}

function normalizeLayoutAmountMetric(value, minimum, maximum, influence) {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(minimum) ||
      !Number.isFinite(maximum) || maximum <= minimum) return 1;
  const denominator = Math.log1p(maximum) - Math.log1p(minimum);
  if (!(denominator > 0)) return 1;
  const ratio = (Math.log1p(value) - Math.log1p(minimum)) / denominator;
  return 1 + Math.max(0, Math.min(1, ratio)) * Math.max(0, Math.min(1, influence));
}

function buildAmountWeightedLayoutEdgeWeights(edgeIds, influence) {
  const totals = new Map();
  const edgeKeys = new Map();
  const valuesByAsset = new Map();

  edgeIds.forEach(edge => {
    if (!graph?.hasEdge(edge)) return;
    const attributes = graph.getEdgeAttributes(edge);
    const amount = Math.abs(getEdgeTransferredAmount(attributes));
    if (!Number.isFinite(amount) || amount <= 0) return;
    const relation = getEdgeRelationKey(graph.source(edge), graph.target(edge));
    const asset = getEdgeAssetKey(attributes);
    const key = `${relation}\u0001${asset}`;
    edgeKeys.set(edge, key);
    totals.set(key, (totals.get(key) || 0) + amount);
  });

  totals.forEach((amount, key) => {
    const asset = key.slice(key.indexOf("\u0001") + 1);
    if (!valuesByAsset.has(asset)) valuesByAsset.set(asset, []);
    valuesByAsset.get(asset).push(amount);
  });
  const ranges = new Map([...valuesByAsset].map(([asset, values]) => [asset, {
    minimum: Math.min(...values),
    maximum: Math.max(...values)
  }]));
  const weights = new Map();
  edgeIds.forEach(edge => {
    const key = edgeKeys.get(edge);
    if (!key) {
      weights.set(edge, 1);
      return;
    }
    const asset = key.slice(key.indexOf("\u0001") + 1);
    const range = ranges.get(asset);
    weights.set(edge, normalizeLayoutAmountMetric(
      totals.get(key), range?.minimum, range?.maximum, influence
    ));
  });
  return weights;
}

function getRenderedEdgeRecords() {
  if (!graph) return [];
  const renderedEdges = new Set(getActiveGraphSubset().edges);
  const records = [];
  renderedEdges.forEach(edge => {
    if (!graph.hasEdge(edge)) return;
    const source = graph.source(edge);
    const target = graph.target(edge);
    records.push({
      edge,
      source,
      target,
      attributes: graph.getEdgeAttributes(edge),
      relation: getEdgeRelationKey(source, target)
    });
  });
  return records;
}

function getNodeSizeDensityScale(nodeCount) {
  const dimensions = renderer?.getDimensions?.();
  const viewportWidth = dimensions?.width || window.innerWidth || 1280;
  const viewportHeight = dimensions?.height || window.innerHeight || 720;
  const insets = renderer ? getGraphViewportInsets() : { left: 0, right: 0, top: 0, bottom: 0 };
  const usableWidth = Math.max(1, viewportWidth - insets.left - insets.right);
  const usableHeight = Math.max(1, viewportHeight - insets.top - insets.bottom);
  const pixelsPerNode = Math.sqrt((usableWidth * usableHeight) / Math.max(1, nodeCount));
  return Math.max(0.55, Math.min(1, pixelsPerNode / 70));
}

function calculateDensityAwareNodeSize(degree, nodeCount) {
  const densityScale = getNodeSizeDensityScale(nodeCount);
  const size = 4 + Math.sqrt(Math.max(0, Number(degree) || 0)) * densityScale;
  const densityCap = Math.max(8, Math.min(18, 4 + 12 * densityScale));
  return Math.min(densityCap, size);
}

function rebuildNodeVisualSizes(visibleEdges = getRenderedEdgeRecords()) {
  nodeVisualSizes = new Map();
  if (!graph) return;
  const visibleDegrees = new Map();
  visibleEdges.forEach(({ source, target }) => {
    visibleDegrees.set(source, (visibleDegrees.get(source) || 0) + 1);
    visibleDegrees.set(target, (visibleDegrees.get(target) || 0) + 1);
  });
  const visibleNodeCount = Math.max(1, getActiveGraphSubset().nodes.length);
  graph.forEachNode(node => {
    nodeVisualSizes.set(node, calculateDensityAwareNodeSize(visibleDegrees.get(node) || 0, visibleNodeCount));
  });
}

function rebuildEdgeVisualSizes(visibleEdges = getRenderedEdgeRecords()) {
  edgeVisualSizes = new Map();
  if (!graph || edgeThicknessMode === "uniform") return;

  if (edgeThicknessMode === "transactions") {
    const counts = new Map();
    visibleEdges.forEach(({ relation }) => counts.set(relation, (counts.get(relation) || 0) + 1));
    const maximum = Math.max(1, ...counts.values());
    visibleEdges.forEach(({ edge, relation }) => {
      edgeVisualSizes.set(edge, normalizeEdgeVisualMetric(counts.get(relation), 1, maximum));
    });
    return;
  }

  const totals = new Map();
  const assetValues = new Map();
  visibleEdges.forEach(({ attributes, relation }) => {
    const asset = getEdgeAssetKey(attributes);
    const key = `${relation}\u0001${asset}`;
    const amount = getEdgeTransferredAmount(attributes);
    if (Number.isFinite(amount) && amount > 0) totals.set(key, (totals.get(key) || 0) + amount);
  });
  totals.forEach((amount, key) => {
    const asset = key.slice(key.indexOf("\u0001") + 1);
    if (!assetValues.has(asset)) assetValues.set(asset, []);
    assetValues.get(asset).push(amount);
  });
  const assetRanges = new Map([...assetValues].map(([asset, values]) => [asset, {
    minimum: Math.min(...values),
    maximum: Math.max(...values)
  }]));

  visibleEdges.forEach(({ edge, attributes, relation }) => {
    const asset = getEdgeAssetKey(attributes);
    const amount = totals.get(`${relation}\u0001${asset}`) || 0;
    const range = assetRanges.get(asset);
    edgeVisualSizes.set(edge, range
      ? normalizeEdgeVisualMetric(amount, range.minimum, range.maximum)
      : MIN_WEIGHTED_EDGE_SIZE);
  });
}

function rebuildVisibleGraphMetrics() {
  rebuildNodeExchangeAmountTotals();
  syncTokenFilterCatalog();
  const visibleEdges = getRenderedEdgeRecords();
  rebuildEdgeVisualSizes(visibleEdges);
  rebuildNodeVisualSizes(visibleEdges);
}

function setEdgeThicknessMode(mode, { persist = true } = {}) {
  edgeThicknessMode = EDGE_THICKNESS_MODES.has(mode) ? mode : "uniform";
  const select = document.getElementById("edge-thickness-mode");
  if (select) select.value = edgeThicknessMode;
  if (persist) {
    try {
      localStorage.setItem(EDGE_THICKNESS_STORAGE_KEY, edgeThicknessMode);
    } catch (error) {
      console.warn("Unable to save edge thickness mode:", error);
    }
  }
  rebuildVisibleGraphMetrics();
  renderer?.refresh();
}

function addressesMatchForTransaction(left, right) {
  if (!left || !right) return false;
  const a = String(left);
  const b = String(right);
  return a.startsWith("0x") && b.startsWith("0x")
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function getNodeTransactionDirection(tx, node) {
  const isSender = addressesMatchForTransaction(tx.sender_key, node);
  const isReceiver = addressesMatchForTransaction(tx.receiver_key || tx.token_receiver, node);
  if (tx.label === "token_mint") return isReceiver ? 1 : null;
  if (tx.label === "token_burn") return isSender ? -1 : null;
  if (isSender && isReceiver) return 0;
  if (isSender) return -1;
  if (isReceiver) return 1;
  return null;
}

function formatSignedNodeTransactionAmount(tx, node) {
  const formattedAmount = formatNodeTransactionAmount(tx);
  if (formattedAmount === "-" || formattedAmount === "") return formattedAmount;
  const direction = getNodeTransactionDirection(tx, node);
  const ambiguityMarker = tx.blockchain === "bitcoin" && tx.utxo_ambiguous === true ? "≈" : "";
  if (direction === -1) return `${ambiguityMarker}−${formattedAmount}`;
  if (direction === 1) return `${ambiguityMarker}+${formattedAmount}`;
  if (direction === 0) return `±${formattedAmount}`;
  return formattedAmount;
}

function getNodeTransactionTypeLabel(tx) {
  if (tx?.blockchain !== "bitcoin") {
    return `${tx?.label || tx?.command_type || "-"}${tx?.contract_call_entrypoint ? `:${tx.contract_call_entrypoint}` : ""}`;
  }
  if (tx.bitcoin_relation === "coinbase_reward") return "Coinbase reward";
  if (tx.bitcoin_relation === "utxo_participation" || tx.utxo_ambiguous === true) return "UTXO participation";
  return "Transaction output";
}

function getTokenExplorerURL(tx) {
  if (tx?.token_id && ["mina", "mina-devnet"].includes(tx.blockchain)) {
    const network = tx.blockchain === "mina-devnet" ? "devnet" : "mainnet";
    return `https://minascan.io/${network}/token/${encodeURIComponent(tx.token_id)}/zk-txs`;
  }
  return tx?.token_contract ? getExplorerURL("account", tx.token_contract, tx.blockchain) : null;
}

function renderSignedNodeTransactionAmount(tx, node) {
  const amount = formatSignedNodeTransactionAmount(tx, node);
  if (!isTokenMovement(tx.label)) return amount;
  const tokenLink = getTokenExplorerURL(tx);
  return tokenLink
    ? `<a href="${tokenLink}" target="_blank" rel="noopener noreferrer" style="color:#f9a825; text-decoration:none;">${amount}</a>`
    : amount;
}

const NATIVE_ASSET_BY_CHAIN = Object.freeze({
  mina: { symbol: "MINA", priceId: "mina-protocol" },
  "mina-devnet": { symbol: "MINA", priceId: "mina-protocol" },
  solana: { symbol: "SOL", priceId: "solana" },
  tezos: { symbol: "XTZ", priceId: "tezos" },
  bitcoin: { symbol: "BTC", priceId: "bitcoin" },
  ...Object.fromEntries(EVM_CHAINS.map(chain => [chain, {
    symbol: EVM_CHAIN_CONFIG[chain].nativeSymbol,
    priceId: EVM_CHAIN_CONFIG[chain].priceId
  }]))
});
const nativeUsdPriceCache = new Map();
const NATIVE_USD_PRICE_TTL = 60 * 1000;

function summarizeNativeMovements(transactions, node) {
  const summary = new Map();
  const countedAmbiguousBitcoinReceipts = new Set();

  for (const transaction of transactions || []) {
    const chain = transaction.blockchain;
    const asset = NATIVE_ASSET_BY_CHAIN[chain];
    const commandType = transaction.label || transaction.command_type;
    const failed = ["failed", "error", "reverted"].includes(String(transaction.status || "").toLowerCase());
    // Contract operation values are API/execution fields and are not reliable
    // native-asset movements. Only explicit native payment/transfer records
    // belong in this summary; contracts remain visible in the operation table.
    if (!asset || failed || !["payment", "transfer"].includes(commandType)) continue;

    const direction = getNodeTransactionDirection(transaction, node);
    if (direction !== -1 && direction !== 1) continue;
    const amount = getSortableNodeTransactionAmount(transaction, "amount");
    if (!Number.isFinite(amount) || amount < 0) continue;

    if (!summary.has(chain)) {
      summary.set(chain, { chain, symbol: asset.symbol, priceId: asset.priceId, incoming: 0, outgoing: 0, ambiguousOutgoingExcluded: false });
    }
    const row = summary.get(chain);

    if (chain === "bitcoin" && transaction.utxo_ambiguous === true) {
      if (direction === -1) {
        row.ambiguousOutgoingExcluded = true;
        continue;
      }
      const receiptKey = `${transaction.hash || "unknown"}:${String(node)}`;
      if (countedAmbiguousBitcoinReceipts.has(receiptKey)) continue;
      countedAmbiguousBitcoinReceipts.add(receiptKey);
    }

    if (direction === 1) row.incoming += amount;
    else row.outgoing += amount;
  }

  return [...summary.values()].map(row => ({ ...row, net: row.incoming - row.outgoing }));
}

function includeBalanceRowsForVisibleChains(rows, transactions, node) {
  const byChain = new Map(rows.map(row => [row.chain, row]));
  for (const transaction of transactions || []) {
    const chain = transaction.blockchain;
    const asset = NATIVE_ASSET_BY_CHAIN[chain];
    if (!asset || byChain.has(chain) || getNodeTransactionDirection(transaction, node) === null) continue;
    byChain.set(chain, {
      chain,
      symbol: asset.symbol,
      priceId: asset.priceId,
      incoming: 0,
      outgoing: 0,
      net: 0,
      ambiguousOutgoingExcluded: false
    });
  }
  return [...byChain.values()];
}

function formatNativeMovementAmount(value, symbol) {
  return `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 8 })} ${symbol}`;
}

function renderNativeMovementSummary(rows, node) {
  if (!rows.length) return `<p class="native-movement-empty">No native asset movement matches the active filters.</p>`;
  return rows.map(row => `
    <section class="native-movement-row" data-native-chain="${row.chain}">
      <header class="native-movement-heading">
        <h4><a href="${getExplorerURL("account", node, row.chain)}" target="_blank" rel="noopener noreferrer"
          title="Open this address in ${getExplorerChainLabel(row.chain)}">${getExplorerChainLabel(row.chain)} · ${row.symbol}</a></h4>
        <span class="native-movement-actions" aria-label="${getExplorerChainLabel(row.chain)} address actions">
          <span data-native-favorite-status></span>
          ${supportsAddressWatch(row.chain) ? `<span data-native-watch-status></span>` : ""}
        </span>
      </header>
      <div><span>Current balance</span><strong data-native-balance>Loading…</strong><small data-native-balance-usd>USD price loading…</small></div>
      <div><span>Incoming</span><strong>+${formatNativeMovementAmount(row.incoming, row.symbol)}</strong><small data-native-usd="incoming">USD price loading…</small></div>
      <div><span>Outgoing</span><strong>−${formatNativeMovementAmount(row.outgoing, row.symbol)}</strong><small data-native-usd="outgoing">USD price loading…</small></div>
      <div><span>Visible net</span><strong>${row.net >= 0 ? "+" : "−"}${formatNativeMovementAmount(Math.abs(row.net), row.symbol)}</strong><small data-native-usd="net">USD price loading…</small></div>
      ${row.ambiguousOutgoingExcluded ? `<p>Ambiguous Bitcoin multi-input outputs are excluded from outgoing totals.</p>` : ""}
    </section>`).join("");
}

function getTokenMovementBaseUnits(tx, decimals) {
  const raw = String(tx.token_amount ?? "");
  if (/^0x[0-9a-f]+$/i.test(raw)) return BigInt(raw);
  if (tx.blockchain !== "solana") return /^\d+$/.test(raw) ? BigInt(raw) : null;

  // Solana transfers store UI amounts. RPC balances and other chains' token
  // movements use base units. Normalize here, including previously saved graphs.
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null;
  const decimal = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (decimal && (decimal[2] || "").replace(/0+$/, "").length <= decimals) {
    return BigInt(decimal[1] + (decimal[2] || "").slice(0, decimals).padEnd(decimals, "0"));
  }
  if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw) || decimals > 100) return null;
  const amount = Number(raw).toFixed(decimals).replace(".", "");
  return /^\d+$/.test(amount) ? BigInt(amount) : null;
}

function summarizeTokenMovements(transactions, node) {
  const rows = new Map();
  for (const tx of transactions) {
    const type = tx.label || tx.command_type;
    if (!isTokenMovement(type) || type === "nft_transfer") continue;
    const key = getTransactionTokenKey(tx);
    if (!rows.has(key)) {
      const { label, title } = getTransactionTokenDescription(tx);
      const decimals = Number(tx.token_decimals ?? getKnownTokenInfo(tx.token_contract)?.decimals ?? (tx.blockchain === "tezos" ? 0 : 18));
      rows.set(key, { tx, label, title, decimals, incoming: 0n, outgoing: 0n });
    }
    if (["failed", "error", "reverted"].includes(String(tx.status).toLowerCase())) continue;
    const direction = getNodeTransactionDirection(tx, node);
    const row = rows.get(key);
    const amount = getTokenMovementBaseUnits(tx, row.decimals);
    if (amount === null) continue;
    if (direction === 1) row.incoming += amount;
    if (direction === -1) row.outgoing += amount;
  }
  return [...rows.values()].sort((a, b) => a.label.localeCompare(b.label));
}

function formatTokenMovement(value, decimals) {
  const units = 10n ** BigInt(Number.isInteger(decimals) && decimals >= 0 && decimals <= 255 ? decimals : 0);
  const absolute = value < 0n ? -value : value;
  const whole = (absolute / units).toLocaleString();
  const fraction = (absolute % units).toString().padStart(units.toString().length - 1, "0").replace(/0+$/, "");
  const separator = (1.1).toLocaleString().replace(/\p{Number}/gu, "");
  return (value < 0n ? "−" : "") + whole + (fraction ? separator + fraction : "");
}

function renderTokenMovementSummary(rows, open, showUsd = false) {
  const usd = kind => showUsd ? `<small data-token-usd="${kind}">Loading…</small>` : "";
  return `<details class="native-movement-summary token-movement-summary"${open ? " open" : ""}>
    <summary>Token movements (${rows.length})</summary>
    <p class="native-movement-disclaimer">Balances are live for the tokens shown. Movements reflect loaded transfers matching the active filters.</p>
    <div class="token-movement-rows${showUsd ? " token-movement-usd" : ""}">
    ${rows.length ? rows.map(row => {
      const net = row.incoming - row.outgoing;
      const url = getTokenExplorerURL(row.tx);
      const label = escapeHtmlText(row.label);
      return `<section class="native-movement-row">
        <h4 title="${escapeHtmlText(row.title)}">${url
          ? `<a href="${escapeHtmlText(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`
          : label}</h4>
        <div><span>Current balance</span><strong data-token-balance>—</strong>${usd("balance")}</div>
        <div><span>Incoming</span><strong>+${formatTokenMovement(row.incoming, row.decimals)}</strong>${usd("incoming")}</div>
        <div><span>Outgoing</span><strong>−${formatTokenMovement(row.outgoing, row.decimals)}</strong>${usd("outgoing")}</div>
        <div><span>Visible net</span><strong>${net >= 0n ? "+" : ""}${formatTokenMovement(net, row.decimals)}</strong>${usd("net")}</div>
      </section>`;
    }).join("") : '<p class="native-movement-empty">No token movement matches the active filters.</p>'}
    </div>
  </details>`;
}

const tokenBalanceCache = new Map();
const tokenPriceCache = new Map();
const TOKEN_USD_STORAGE_KEY = "minagraphTokenUsdEnabled";

function tokenUsdEnabled() {
  return localStorage.getItem(TOKEN_USD_STORAGE_KEY) !== "false";
}

function getTokenUsdPriceId(tx) {
  if (tx.blockchain === "solana" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(tx.token_contract || "")) {
    return `solana:${tx.token_contract}`;
  }
  if (!isEvmChain(tx.blockchain) || tx.token_id != null || !/^0x[0-9a-f]{40}$/i.test(tx.token_contract || "")) return null;
  const chain = { gnosis: "xdai", polygon: "polygon", zksync: "era" }[tx.blockchain] || tx.blockchain;
  return `${chain}:${tx.token_contract.toLowerCase()}`;
}

async function getTokenUsdPrices(rows, signal) {
  const ids = [...new Set(rows.map(row => getTokenUsdPriceId(row.tx)).filter(Boolean))];
  const missing = ids.filter(id => !(tokenPriceCache.get(id)?.expiresAt > Date.now()));
  for (let offset = 0; offset < missing.length && !signal.aborted; offset += 40) {
    const batch = missing.slice(offset, offset + 40);
    try {
      const { coins } = await fetchJsonWithApiError(
        `https://coins.llama.fi/prices/current/${batch.join(",")}`, { signal }, "DefiLlama token prices"
      );
      for (const id of batch) {
        const price = coins?.[id]?.price;
        tokenPriceCache.set(id, {
          value: Number.isFinite(price) && price > 0 ? price : null,
          expiresAt: Date.now() + NATIVE_USD_PRICE_TTL
        });
      }
    } catch (error) {
      if (!signal.aborted) console.warn("Unable to load token USD prices:", error);
    }
  }
  return new Map(ids.map(id => {
    const cached = tokenPriceCache.get(id);
    return [id, cached?.expiresAt > Date.now() ? cached.value : null];
  }));
}

function formatMovementUsd(value) {
  return `≈ ${value.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 })}`;
}

function getMovementUsdValues(price, balance, incoming, outgoing) {
  const convert = value => Number.isFinite(value) && Number.isFinite(price) && Number.isFinite(value * price)
    ? value * price : null;
  return { balance: convert(balance), incoming: convert(incoming), outgoing: convert(outgoing), net: convert(incoming - outgoing) };
}

function renderConsolidatedUsdSummary(showTokenUsd) {
  return `<section class="native-movement-summary consolidated-usd-summary" aria-label="Consolidated USD value">
    <h3>Consolidated USD value</h3>
    <p class="native-movement-disclaimer">${showTokenUsd
      ? "Native assets and tokens shown in this panel, valued at current prices."
      : "Native assets only. USD valuation for non-native tokens is disabled in Settings."}</p>
    <div class="native-movement-row">
      <div><span>Current balance</span><strong data-consolidated-usd="balance">Loading…</strong></div>
      <div><span>Incoming</span><strong data-consolidated-usd="incoming">Loading…</strong></div>
      <div><span>Outgoing</span><strong data-consolidated-usd="outgoing">Loading…</strong></div>
      <div><span>Visible net</span><strong data-consolidated-usd="net">Loading…</strong></div>
    </div>
    <p class="native-movement-empty" data-consolidated-coverage aria-live="polite"></p>
  </section>`;
}

function updateConsolidatedUsdSummary(container, values) {
  if (!container?.isConnected) return;
  for (const element of container.querySelectorAll("[data-consolidated-usd]")) {
    const amounts = values.map(value => value[element.dataset.consolidatedUsd]).filter(Number.isFinite);
    element.textContent = amounts.length
      ? formatMovementUsd(amounts.reduce((sum, value) => sum + value, 0)) + (amounts.length < values.length ? " (partial)" : "")
      : "Unavailable";
  }
  const partial = values.some(value => Object.values(value).some(amount => amount === null));
  container.querySelector("[data-consolidated-coverage]").textContent = partial
    ? "Assets with unavailable prices or balances are excluded from the affected totals." : "";
}

async function fetchTokenAccountBalance(tx, address) {
  const chain = tx.blockchain;
  const contract = tx.token_contract;
  if (chain === "mina-devnet" && tx.token_id) {
    const data = await requestMinaDevnetRosetta("/account/balance", {
      network_identifier: window.MinaRosettaAdapter.NETWORK_IDENTIFIER,
      account_identifier: { address, metadata: { token_id: tx.token_id } }
    });
    return BigInt(data.balances[0].value);
  }
  if (chain === "tezos" && contract && tx.token_id != null) {
    const params = new URLSearchParams({ account: address, "token.contract": contract, "token.tokenId": tx.token_id, limit: 1 });
    const balances = await fetchJsonWithApiError(`https://api.tzkt.io/v1/tokens/balances?${params}`, {}, "TzKT token balance API");
    return BigInt(balances[0]?.balance ?? 0);
  }

  const isSolana = chain === "solana";
  const target = isSolana ? "https://solana-mainnet.g.alchemy.com/v2/"
    : chain === "cronos" ? "https://evm.cronos.org" : EVM_CHAIN_CONFIG[chain]?.endpoint;
  if (!target || !contract) return null;
  if (!isSolana && (!/^0x[0-9a-f]{40}$/i.test(contract) || !/^0x[0-9a-f]{40}$/i.test(address))) return null;
  const method = isSolana ? "getTokenAccountsByOwner" : "eth_call";
  const params = isSolana
    ? [address, { mint: contract }, { encoding: "jsonParsed", commitment: "confirmed" }]
    : [{ to: contract, data: `0x70a08231${address.slice(2).padStart(64, "0")}` }, "latest"];
  const data = await fetchJsonWithApiError(`https://www.akirion.com:4664/proxy?url=${encodeURIComponent(target)}`, {
    method: "POST",
    headers: { "x-api-key": getNativeBalanceProxyApiKey(chain), "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  }, `${chain} token balance API`);
  if (data.error) throw new Error(data.error.message);
  return isSolana
    ? data.result.value.reduce((sum, item) => sum + BigInt(item.account.data.parsed.info.tokenAmount.amount), 0n)
    : BigInt(data.result);
}

let tokenPriceRequest;

async function initializeTokenMovementSummary(section, rows, node, showUsd) {
  tokenPriceRequest?.abort();
  if (!section) return [];
  const controller = new AbortController();
  tokenPriceRequest = controller;
  const balances = section.querySelectorAll("[data-token-balance]");
  const prices = showUsd ? await getTokenUsdPrices(rows, controller.signal) : new Map();
  if (controller.signal.aborted || !section.isConnected) return [];
  const states = rows.map((row, index) => {
    const price = prices.get(getTokenUsdPriceId(row.tx));
    const units = 10 ** row.decimals;
    const values = getMovementUsdValues(price, null, Number(row.incoming) / units, Number(row.outgoing) / units);
    const container = balances[index].closest(".native-movement-row");
    const renderUsd = kind => {
      const target = container.querySelector(`[data-token-usd="${kind}"]`);
      if (target) target.textContent = Number.isFinite(values[kind]) ? formatMovementUsd(values[kind]) : "Unavailable";
    };
    ["balance", "incoming", "outgoing", "net"].forEach(renderUsd);
    return { row, values, units, price, renderUsd, element: balances[index], loaded: false };
  });
  let loading = false;
  const load = async () => {
    if (loading || !section.isConnected) return;
    loading = true;
    const worker = async () => {
      while (section.isConnected) {
        const state = states.find(item => !item.loaded && (section.open || Number.isFinite(item.price)));
        if (!state) return;
        state.loaded = true;
        const { row, element } = state;
        const key = JSON.stringify([normalizeAddressForChain(node, row.tx.blockchain), getTransactionTokenKey(row.tx)]);
        element.textContent = "Loading…";
        try {
          let cached = tokenBalanceCache.get(key);
          if (!cached || cached.expiresAt <= Date.now()) {
            cached = { value: await fetchTokenAccountBalance(row.tx, node), expiresAt: Date.now() + NATIVE_BALANCE_TTL };
            tokenBalanceCache.set(key, cached);
          }
          element.textContent = cached.value === null ? "Unavailable" : formatTokenMovement(cached.value, row.decimals);
          if (cached.value !== null && Number.isFinite(state.price)) {
            const usd = Number(cached.value) / state.units * state.price;
            state.values.balance = Number.isFinite(usd) ? usd : null;
          }
        } catch {
          element.textContent = "Unavailable";
        }
        state.renderUsd("balance");
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker));
    loading = false;
  };
  section.addEventListener("toggle", load);
  await load();
  return showUsd ? states.map(state => state.values) : [];
}

function supportsAddressWatch(chain) {
  if (isEvmChain(chain)) return EVM_CHAIN_CONFIG[chain].watchSupported !== false;
  return ["mina", "tezos", "solana"].includes(chain);
}

function initializeNativeMovementActions(rows, node) {
  rows.forEach(row => {
    const container = document.querySelector(`.native-movement-row[data-native-chain="${row.chain}"]`);
    if (!container || selectedNode !== node) return;

    const favoriteContainer = container.querySelector("[data-native-favorite-status]");
    const refreshFavorite = () => {
      if (!favoriteContainer.isConnected || selectedNode !== node) return;
      renderFavIcon(favoriteContainer, isFavorite(node, row.chain), node, row.chain, refreshFavorite);
    };
    refreshFavorite();

    const watchContainer = container.querySelector("[data-native-watch-status]");
    if (!watchContainer) return;
    isWatched(node, row.chain).then(watched => {
      if (!watchContainer.isConnected || selectedNode !== node) return;
      const refreshWatch = () => isWatched(node, row.chain).then(nextState => {
        if (watchContainer.isConnected && selectedNode === node) {
          renderWatchIcon(watchContainer, nextState, node, row.chain, refreshWatch);
        }
      });
      renderWatchIcon(watchContainer, watched, node, row.chain, refreshWatch);
    });
  });
}

const nativeBalanceCache = new Map();
const NATIVE_BALANCE_TTL = 60_000;
const ALCHEMY_PROXY_API_KEY = "2c57fa11-3463-47fa-802d-116c2dfff660";
const GENERAL_PROXY_API_KEY = "755beb7f-24bc-4ead-924c-031e89af6d89";

function getNativeBalanceProxyApiKey(chain) {
  return isAlchemyEvmChain(chain) || chain === "solana"
    ? ALCHEMY_PROXY_API_KEY
    : GENERAL_PROXY_API_KEY;
}

async function fetchJsonWithApiError(url, options, label) {
  const target = new URL(url, location.href);
  const upstream = new URL(target.searchParams.get("url") || target.href, target);
  const request = upstream.hostname.endsWith(".alchemy.com") ? fetchAlchemy : fetch;
  const response = await request(url, options);
  await assertApiResponse(response, label);
  return response.json();
}

async function fetchNativeAccountBalance(chain, address) {
  const cacheKey = `${chain}:${String(address).toLowerCase()}`;
  const cached = nativeBalanceCache.get(cacheKey);
  if (cached?.expiresAt > Date.now()) return cached.value;

  let value;
  if (chain === "bitcoin") {
    const data = await fetchJsonWithApiError(
      `https://mempool.space/api/address/${encodeURIComponent(address)}`, {}, "mempool.space balance API"
    );
    const confirmed = Number(data.chain_stats?.funded_txo_sum || 0) - Number(data.chain_stats?.spent_txo_sum || 0);
    const pending = Number(data.mempool_stats?.funded_txo_sum || 0) - Number(data.mempool_stats?.spent_txo_sum || 0);
    value = (confirmed + pending) / 1e8;
  } else if (chain === "tezos") {
    const data = await fetchJsonWithApiError(
      `https://api.tzkt.io/v1/accounts/${encodeURIComponent(address)}/balance`, {}, "TzKT balance API"
    );
    value = Number(data) / 1e6;
  } else if (chain === "mina-devnet") {
    if (!window.MinaRosettaAdapter) throw new Error("Mina Devnet Rosetta adapter is unavailable");
    const data = await requestMinaDevnetRosetta("/account/balance", {
      network_identifier: window.MinaRosettaAdapter.NETWORK_IDENTIFIER,
      account_identifier: {
        address,
        metadata: { token_id: window.MinaRosettaAdapter.DEFAULT_TOKEN_ID }
      }
    });
    const balance = (data?.balances || []).find(item => item?.currency?.symbol === "MINA") || data?.balances?.[0];
    value = Number(balance?.value) / 1e9;
  } else {
    const rpcTargets = {
      solana: "https://solana-mainnet.g.alchemy.com/v2/",
      cronos: "https://evm.cronos.org",
      ...Object.fromEntries(ALCHEMY_EVM_CHAINS.map(chainName => [chainName, EVM_CHAIN_CONFIG[chainName].endpoint]))
    };
    const target = chain === "mina"
      ? "https://api.minascan.io/node/mainnet/v1/graphql"
      : rpcTargets[chain];
    if (!target) throw new Error(`No balance provider configured for ${chain}`);
    const proxyUrl = `https://www.akirion.com:4664/proxy?url=${encodeURIComponent(target)}`;
    const body = chain === "mina"
      ? { query: "query AccountBalance($publicKey: PublicKey!) { account(publicKey: $publicKey) { balance { total } } }", variables: { publicKey: address } }
      : chain === "solana"
        ? { jsonrpc: "2.0", id: 1, method: "getBalance", params: [address, { commitment: "confirmed" }] }
        : { jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] };
    const data = await fetchJsonWithApiError(proxyUrl, {
      method: "POST",
      headers: { "x-api-key": getNativeBalanceProxyApiKey(chain), "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }, `${capitalize(chain)} balance API`);
    if (data.error || data.errors) throw new Error(data.error?.message || data.errors?.[0]?.message || `${chain} balance unavailable`);
    if (chain === "mina") value = Number(data.data?.account?.balance?.total) / 1e9;
    else if (chain === "solana") value = Number(data.result?.value) / 1e9;
    else value = Number(BigInt(data.result)) / 1e18;
  }
  if (!Number.isFinite(value)) throw new Error(`${chain} balance unavailable`);
  nativeBalanceCache.set(cacheKey, { value, expiresAt: Date.now() + NATIVE_BALANCE_TTL });
  return value;
}

async function getNativeUsdPrices(rows) {
  const now = Date.now();
  const missingIds = [...new Set(rows.map(row => row.priceId))].filter(id => {
    const cached = nativeUsdPriceCache.get(id);
    return !cached || cached.expiresAt <= now;
  });
  if (missingIds.length) {
    const params = new URLSearchParams({
      ids: missingIds.join(","),
      vs_currencies: "usd",
      include_last_updated_at: "true"
    });
    const response = await fetch(`https://api.coingecko.com/api/v3/simple/price?${params}`);
    if (!response.ok) throw new Error(`CoinGecko price API returned HTTP ${response.status}`);
    const prices = await response.json();
    missingIds.forEach(id => {
      const usd = Number(prices[id]?.usd);
      if (Number.isFinite(usd)) nativeUsdPriceCache.set(id, { usd, expiresAt: now + NATIVE_USD_PRICE_TTL });
    });
  }
  return Object.fromEntries(rows.map(row => [row.chain, nativeUsdPriceCache.get(row.priceId)?.usd ?? null]));
}

async function updateNativeMovementUsdValues(rows, node) {
  if (!rows.length) return [];
  let prices = {};
  try {
    prices = await getNativeUsdPrices(rows);
  } catch (error) {
    console.warn("Unable to load native asset USD prices:", error);
  }
  if (selectedNode !== node) return [];
  return Promise.all(rows.map(async row => {
    const container = document.querySelector(`.native-movement-row[data-native-chain="${row.chain}"]`);
    const price = prices[row.chain];
    if (!container) return getMovementUsdValues(price, null, row.incoming, row.outgoing);
    [["incoming", row.incoming], ["outgoing", row.outgoing], ["net", row.net]].forEach(([kind, amount]) => {
      const target = container.querySelector(`[data-native-usd="${kind}"]`);
      if (target) target.textContent = Number.isFinite(price)
        ? formatMovementUsd(amount * price)
        : "USD price unavailable";
    });
    let balance = null;
    try {
      balance = await fetchNativeAccountBalance(row.chain, node);
    } catch (error) {
      console.warn(`Unable to load ${row.chain} balance`, error);
    }
    const values = getMovementUsdValues(price, balance, row.incoming, row.outgoing);
    if (container.isConnected && selectedNode === node) {
      const balanceElement = container.querySelector("[data-native-balance]");
      const balanceUsdElement = container.querySelector("[data-native-balance-usd]");
      if (balanceElement) balanceElement.textContent = balance === null ? "Unavailable" : formatNativeMovementAmount(balance, row.symbol);
      if (balanceUsdElement) balanceUsdElement.textContent = Number.isFinite(values.balance)
        ? formatMovementUsd(values.balance) : "USD price unavailable";
    }
    return values;
  }));
}

function getNodeTransactionSortValue(item, column, node) {
  const tx = item.tx || item;
  switch (column) {
    case "timestamp": return Number(tx.timestamp || 0);
    case "linkedNode": return item.linkedNodeLabel || item.linkedNode || "";
    case "blockchain": return tx.blockchain || "";
    case "block": return Number.isFinite(Number(tx.block_id)) ? Number(tx.block_id) : (tx.block_id || tx.block_hash || "");
    case "type": return `${tx.label || tx.command_type || ""}${tx.contract_call_entrypoint || ""}`;
    case "amount": {
      const amount = getSortableNodeTransactionAmount(
        tx,
        isTokenMovement(tx.label) ? "token_amount" : "amount"
      );
      const direction = getNodeTransactionDirection(tx, node);
      return direction === null ? amount : amount * direction;
    }
    case "fee": return getSortableNodeTransactionAmount(tx, "fee");
    case "status": return tx.status || "";
    default: return "";
  }
}

function sortNodeTransactions(items, node) {
  const direction = nodeTransactionSort.direction === "asc" ? 1 : -1;
  return items.map((item, index) => ({ item, index })).sort((left, right) => {
    const a = getNodeTransactionSortValue(left.item, nodeTransactionSort.column, node);
    const b = getNodeTransactionSortValue(right.item, nodeTransactionSort.column, node);
    let comparison;
    if (typeof a === "number" && typeof b === "number") comparison = a - b;
    else comparison = String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
    return comparison === 0 ? left.index - right.index : comparison * direction;
  }).map(entry => entry.item);
}

function formatNodeTransactionAmount(tx) {
  const isAlchemyChain = isAlchemyEvmChain(tx.blockchain);
  if (!isTokenMovement(tx.label)) {
    if (tx.blockchain === "bitcoin") return formatBitcoinAmount(tx.amount);
    return isAlchemyChain
      ? parseFloat(tx.amount || 0).toFixed(2)
      : formatAmount(tx.amount, getDecimalsForBlockchain(tx.blockchain));
  }

  if (!tx.token_amount) return "-";
  const decimals = tx.token_decimals !== undefined && tx.token_decimals !== null
    ? tx.token_decimals
    : (getKnownTokenInfo(tx.token_contract)?.decimals ?? 18);
  const normalizedAmount = typeof tx.token_amount === "string" && tx.token_amount.startsWith("0x")
    ? BigInt(tx.token_amount).toString()
    : tx.token_amount.toString();
  const tokenInfo = getKnownTokenInfo(tx.token_contract);
  const tokenLabel = tx.token_name || tx.token_symbol || tokenInfo?.symbol ||
    (tx.token_id ? `Token ${String(tx.token_id).slice(0, 6)}…${String(tx.token_id).slice(-6)}` : "token");
  return `${formatTokenAmount(normalizedAmount, decimals)} ${tokenLabel}`;
}

function formatNodeTransactionFee(tx) {
  if (tx?.blockchain === "bitcoin") return formatBitcoinAmount(tx.fee);
  return isAlchemyEvmChain(tx?.blockchain)
    ? parseFloat(tx?.fee || 0).toFixed(2)
    : formatAmount(tx?.fee, getDecimalsForBlockchain(tx?.blockchain));
}

function getTransactionMemoAttributes(memo) {
  const value = String(memo || "");
  const escapedTitle = value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `data-transaction-memo="${encodeURIComponent(value)}" title="${escapedTitle}"`;
}

function renderTransactionMemoIndicator(memo) {
  if (!String(memo || "").trim()) return "";
  return `<span class="transaction-memo-indicator" role="img" aria-label="Memo available" ${getTransactionMemoAttributes(memo)}><svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M3 2.5h10v8H7l-4 3v-11Z"/><path d="M5 5h6M5 8h4"/></svg></span>`;
}

function closeTransactionMemoPopup() {
  const popup = document.getElementById("transaction-memo-popup");
  if (popup) popup.hidden = true;
}

function showTransactionMemoPopup(encodedMemo) {
  const popup = document.getElementById("transaction-memo-popup");
  const content = document.getElementById("transaction-memo-content");
  if (!popup || !content) return;
  let memo = "";
  try {
    memo = decodeURIComponent(encodedMemo || "").trim();
  } catch (_) {
    memo = String(encodedMemo || "").trim();
  }
  content.textContent = memo || "No memo is available for this transaction.";
  popup.hidden = false;
}

function setupTransactionMemoTouch() {
  const details = document.getElementById("node-details");
  const popup = document.getElementById("transaction-memo-popup");
  const closeButton = document.getElementById("transaction-memo-close");
  if (!details || !popup || details.dataset.memoTouchInitialized === "true") return;
  details.dataset.memoTouchInitialized = "true";
  let touchStart = null;
  let dismissingPointerId = null;

  document.addEventListener("pointerdown", event => {
    if (popup.hidden) return;
    dismissingPointerId = event.pointerId;
    touchStart = null;
    closeTransactionMemoPopup();
  }, true);

  details.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch") return;
    if (dismissingPointerId === event.pointerId) return;
    // Interactive content embedded in a memo-enabled cell keeps its native
    // action. Opening the modal on pointerup would otherwise cover the target
    // before the synthetic click can navigate (notably Mina token links).
    if (event.target.closest("a, button, input, select, textarea, [role='button']")) {
      touchStart = null;
      return;
    }
    const cell = event.target.closest(".transaction-memo-trigger");
    touchStart = cell
      ? { cell, pointerId: event.pointerId, x: event.clientX, y: event.clientY }
      : null;
  });

  details.addEventListener("pointerup", event => {
    if (dismissingPointerId === event.pointerId) {
      dismissingPointerId = null;
      touchStart = null;
      return;
    }
    if (event.pointerType !== "touch" || !touchStart || touchStart.pointerId !== event.pointerId) return;
    const { cell, x, y } = touchStart;
    touchStart = null;
    if (Math.hypot(event.clientX - x, event.clientY - y) > 10 || !cell.contains(event.target)) return;
    showTransactionMemoPopup(cell.dataset.transactionMemo);
  });

  details.addEventListener("pointercancel", () => { touchStart = null; });
  closeButton?.addEventListener("click", closeTransactionMemoPopup);
}

function getPaginatedNodeEdges(visibleEdges, node) {
  return sortNodeTransactions(visibleEdges.map(edge => {
    const source = graph.source(edge);
    const target = graph.target(edge);
    const linkedNode = source === node ? target : source;
    return {
      edge,
      tx: graph.getEdgeAttributes(edge),
      linkedNode,
      linkedNodeLabel: graph.hasNode(linkedNode) ? graph.getNodeAttribute(linkedNode, "label") : linkedNode
    };
  }), node).slice(0, nodeTransactionRenderLimit).map(item => item.edge);
}

function renderChronologicalNodeTransactions(visibleEdges, node) {
  if (!visibleEdges.length) return '<p style="color:#888; margin-bottom: 16px;">No operations in the selected period.</p>';

  const operations = sortNodeTransactions(visibleEdges.map(edge => {
    const source = graph.source(edge);
    const target = graph.target(edge);
    const linkedNode = source === node ? target : source;
    return {
      edge,
      tx: graph.getEdgeAttributes(edge),
      linkedNode,
      linkedNodeLabel: graph.hasNode(linkedNode) ? graph.getNodeAttribute(linkedNode, "label") : linkedNode
    };
  }), node);
  const renderedOperations = operations.slice(0, nodeTransactionRenderLimit);

  return `
    <div class="mono">
      <table style="width:100%; border-collapse: collapse; font-size: 8px; margin-bottom: 20px;">
        <thead>
          <tr>
            ${renderTransactionActionHeader(node)}
            ${renderSortableTransactionHeader("timestamp", "Timestamp", "left")}
            ${renderSortableTransactionHeader("linkedNode", "Linked Node", "left")}
            ${renderSortableTransactionHeader("blockchain", "Chain")}
            ${renderSortableTransactionHeader("block", "Block")}
            ${renderSortableTransactionHeader("type", "Type")}
            ${renderSortableTransactionHeader("amount", "Amount")}
            ${renderSortableTransactionHeader("fee", "Fee")}
            ${renderSortableTransactionHeader("status", "Status")}
          </tr>
        </thead>
        <tbody>
          ${renderedOperations.map(({ edge, tx, linkedNode }) => {
            const linkedLabel = graph.hasNode(linkedNode) ? graph.getNodeAttribute(linkedNode, "label") : linkedNode;
            const transactionLink = tx.hash
              ? getExplorerURL("transaction", tx.hash, tx.blockchain)
              : getExplorerURL("block", tx.block_hash || tx.block_id, tx.blockchain);
            const typeLabel = getNodeTransactionTypeLabel(tx);
            const fee = formatNodeTransactionFee(tx);
            return `
              <tr ${getTransactionMemoAttributes(tx.memo)}>
                <td class="transaction-action-column">${renderTransactionDeleteButton(edge)}</td>
                <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${formatTransactionTimestamp(tx.timestamp, tx.status)}${renderTransactionMemoIndicator(tx.memo)}</td>
                <td>
                  <a href="#" onclick="showNodePanel('${linkedNode}'); return false;" style="color:#4fc3f7; text-decoration:none;">
                    ${linkedLabel}
                  </a>
                </td>
                <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${tx.blockchain}</td>
                <td>${tx.block_id || tx.block_hash
                  ? `<a href="${getExplorerURL("block", tx.block_hash || tx.block_id, tx.blockchain)}" target="_blank" rel="noopener noreferrer" style="color:white; text-decoration:none;">${tx.block_id || tx.block_hash}</a>`
                  : "-"}</td>
                <td><a href="${transactionLink}" target="_blank" rel="noopener noreferrer" style="color:white; text-decoration:none;">${typeLabel}</a></td>
                <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${renderSignedNodeTransactionAmount(tx, node)}</td>
                <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${fee}</td>
                <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${tx.status || "-"}</td>
              </tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>`;
}

function showNodePanel(node, refreshExternalStatus = true) {
  if (multiSelectionEnabled && !multiSelectionFocused) return;
  //rebuildTransactionsByNeighbor();
  const panel = document.getElementById("side-panel");
  const previouslySelectedNode = selectedNode;
  const currentWatchIcon = document.querySelector("#watch-status > span");
  const cachedWatchState = currentWatchIcon?.title === "Unwatch address";
  const data = graph.getNodeAttributes(node);
  const visibleEdges = graph.edges(node).filter(edge =>
    graphEdgeMatchesActiveView(edge, node) && edgeMatchesTimelineSelection(edge)
  );
  resetNodeTransactionPaginationIfNeeded(node);
  const neighbors = [...new Set(visibleEdges.map(edge => {
    const source = graph.source(edge);
    const target = graph.target(edge);
    return source === node ? target : source;
  }))];
  const groupedEdges = showNodeTransactionsChronologically
    ? visibleEdges
    : getPaginatedNodeEdges(visibleEdges, node);
  const groupedNeighbors = [...new Set(groupedEdges.map(edge => {
    const source = graph.source(edge);
    const target = graph.target(edge);
    return source === node ? target : source;
  }))];
  const isFav = isFavorite(node, selectedBlockchain);
  const hasAmbiguousBitcoinRelations = visibleEdges.some(edge => graph.getEdgeAttribute(edge, "utxo_ambiguous") === true);
  const visibleTransactions = visibleEdges.map(edge => graph.getEdgeAttributes(edge));
  const tokenMovementRows = summarizeTokenMovements(visibleTransactions, node);
  const showTokenUsd = tokenUsdEnabled();
  const tokenMovementsOpen = previouslySelectedNode === node && details.querySelector(".token-movement-summary")?.open;
  const nativeMovementSummary = includeBalanceRowsForVisibleChains(
    summarizeNativeMovements(visibleTransactions, node),
    visibleTransactions,
    node
  );
  let favName;
  
  setNodePanelOpen(true);
  
  selectedNode = node;
  syncNodeDirectionFilterControls();
  if (previouslySelectedNode !== node) rebuildVisibleGraphMetrics();
  refreshDatePlaybackFeedForCurrentRange();

  let tx = 0, del = 0, failed = 0, sc = 0, tt = 0;
  visibleEdges.forEach(edge => {
    const attr = graph.getEdgeAttributes(edge);
    if (attr.status !== "applied") failed++;
        else if (attr.command_type === "delegation") del++;
        else if (attr.command_type === "stake" || attr.command_type === "delegate") del++;
        else if (attr.command_type === "payment" || attr.command_type === "transfer") tx++;
        else if (attr.command_type === "contract_call" || attr.command_type === "zkapp" || attr.command_type === "contract_creation") sc++;
        else if (isTokenMovement(attr.command_type)) tt++;
  });


  const compatibleChains = getCompatibleChainsForNode(node);

  const requestedNodeLimit = getRequestedNodeFetchLimit();
  const chainsToFetch = compatibleChains.filter(chain => {
    const normalizedNode = normalizeAddressForChain(node, chain);
    const effectiveLimit = ["mina", "mina-devnet", "bitcoin"].includes(chain)
      ? requestedNodeLimit
      : Math.max(1, Math.floor(requestedNodeLimit / 2));
    const coverageSignature = getNodeFetchCoverageSignature(chain, effectiveLimit);
    return !hasNodeFetchCoverage(chain, normalizedNode, coverageSignature);
  });

  let fetchButtonsHTML = "";

  if (chainsToFetch.length === 0) {
    fetchButtonsHTML = `<p style="font-size: 12px; color: #aaa; margin-top: 4px;">✅ Already fetched for all chains</p>`;
  } else {
    const links = chainsToFetch.map(chain => `
      <a class="chain-fetch-link" href="#" onclick="fetchMoreForNode('${node}', '${chain}'); return false;"
         title="Fetch with the current parameters from ${capitalize(chain)}">
        <span class="chain-fetch-icon-wrap">
          <img class="chain-fetch-icon${chain === "bitcoin" ? " chain-fetch-icon--bitcoin" : ""}"
            src="${getChainIconPath(chain)}" alt="${chain} icon" />
          ${chain === "mina-devnet" ? '<span class="chain-fetch-testnet-badge" aria-hidden="true">T</span>' : ''}
        </span>
      </a>`).join("");

    fetchButtonsHTML = `
      <p style="margin-top: 4px; margin-bottom: 0px; font-size: 14px;">
        ${links}
      </p>`;
  }


  //console.log('transactionsByNeighbor keys:', Object.keys(transactionsByNeighbor));
  //console.log('Looking for node:', node);
  //neighbors.forEach(n => {
  //  console.log('Looking for neighbor:', n);
  //});
  
  const html = `
    ${renderNodeFavoriteIdentity(node)}
    <h3 class="node-title">
      ${renderNodeExplorerTitle(node, data)}
      <span id="favorite-status"></span>
      <span id="watch-status"></span>
    </h3>      
    <button class="node-delete-button" onclick="deleteSelectedNode('${node}')" title="Delete node (Del)">🗑️ Delete Node from Graph</button>
    <div class="node-key-row">
      <code class="node-key-value" title="${node}">${node}</code>
      <button class="node-key-copy" type="button" aria-label="Copy address" title="Copy address">
        <span>Copy</span>
      </button>
    </div>
    ${fetchButtonsHTML}
    <div class="node-stats">
      <div><span>Degree</span><strong>${neighbors.length}</strong></div>
      <div><span>Transactions</span><strong>${tx}</strong></div>
      <div><span>Delegations</span><strong>${del}</strong></div>
      <div><span>Contracts</span><strong>${sc}</strong></div>
      <div><span>Token transfers</span><strong>${tt}</strong></div>
      <div><span>Failed</span><strong>${failed}</strong></div>
    </div>
    <section class="native-movement-summary" aria-label="Filtered native asset movements">
      <h3>Native asset movements</h3>
      <p class="native-movement-disclaimer">Current balance is live and independent of filters. Movements only include native transfers loaded in this graph and matching the active filters; fees, rewards/coinbase and unloaded activity may be absent.</p>
      ${renderNativeMovementSummary(nativeMovementSummary, node)}
    </section>
    ${renderConsolidatedUsdSummary(showTokenUsd)}
    ${renderTokenMovementSummary(tokenMovementRows, tokenMovementsOpen, showTokenUsd)}
    <p class="node-period">
      ${allTimestamps.length
        ? `Operations from ${new Date(currentRange[0]).toLocaleDateString()} to ${new Date(currentRange[1]).toLocaleDateString()}`
        : "Operations without confirmed timestamps"}
    </p>
    <p class="node-transactions-heading"><strong>Linked Nodes & Transactions</strong></p>
    ${hasAmbiguousBitcoinRelations ? `<p class="bitcoin-utxo-note">≈ marks Bitcoin multi-input UTXO participation. The displayed value is the transaction output, not an amount uniquely attributable to each input address; ambiguous links are excluded from transferred-amount weighting and outgoing totals.</p>` : ""}
    <label class="node-chronological-toggle">
      <input type="checkbox" id="chronological-transactions-toggle"
        ${showNodeTransactionsChronologically ? "checked" : ""}
        onchange="setNodeTransactionsChronological(this.checked)">
      Show all transactions chronologically
    </label>
    <div>
      ${showNodeTransactionsChronologically
        ? renderChronologicalNodeTransactions(visibleEdges, node)
        : (groupedNeighbors.length ? groupedNeighbors
        .map(n => {
          const directEdges = groupedEdges.filter(e => {
            const source = graph.source(e);
            const target = graph.target(e);
            return (source === node && target === n) || (source === n && target === node);
          });
          const interactions = directEdges.map(e => graph.getEdgeAttributes(e));
          const latestTimestamp = interactions.reduce((max, tx) => Math.max(max, tx.timestamp || 0), 0);
          return { n, latestTimestamp };
        })
        .sort((a, b) => b.latestTimestamp - a.latestTimestamp)
        .map(({ n, latestTimestamp }) => {
          const isFav = isFavorite(n, selectedBlockchain);
          const favName = getFavoriteName(n, selectedBlockchain);
          const shortId = n.slice(0,6) + '…' + n.slice(-6);
          const label = graph.getNodeAttribute(n, 'label');
          const age = Date.now() - (latestTimestamp || 0);
          let recencyBadge = '';

          if (latestTimestamp) {
            if (age < 30 * 24 * 60 * 60 * 1000) {
              recencyBadge = `<span style="color:#00e676; font-size: 10px; margin-left: 6px;">● last 30 days</span>`;
            } else if (age < 365 * 24 * 60 * 60 * 1000) {
              recencyBadge = `<span style="color:#ffee58; font-size: 10px; margin-left: 6px;">● last 365 days</span>`;
            } else {
              recencyBadge = `<span style="color:#90a4ae; font-size: 10px; margin-left: 6px;">● older</span>`;
            }
          }

        const directEdges = groupedEdges.filter(e => {
          const source = graph.source(e);
          const target = graph.target(e);
          return (source === node && target === n) || (source === n && target === node);
        });

        const interactions = directEdges.map(e => graph.getEdgeAttributes(e));

          const sortedInteractions = sortNodeTransactions(interactions, node);

        const txTable = interactions.length > 0 ? `
          <table style="width:100%; border-collapse: collapse; font-size: 8px; margin-bottom: 20px;">
            <thead>
              <tr>
                ${renderTransactionActionHeader(n)}
                ${renderSortableTransactionHeader("blockchain", "Chain")}
                ${renderSortableTransactionHeader("timestamp", "Timestamp", "left")}
                ${renderSortableTransactionHeader("block", "Block")}
                ${renderSortableTransactionHeader("type", "Type")}
                ${renderSortableTransactionHeader("amount", "Amount")}
                ${renderSortableTransactionHeader("fee", "Fee")}
                ${renderSortableTransactionHeader("status", "Status")}
                <!--<th>Chain</th>-->
              </tr>
            </thead>
            <tbody>
              ${sortNodeTransactions(directEdges.map(edge => ({ edge, tx: graph.getEdgeAttributes(edge) })), node).map(({ edge, tx }) => {
                return `
                <tr ${getTransactionMemoAttributes(tx.memo)}>
                  <td class="transaction-action-column">${renderTransactionDeleteButton(edge)}</td>
                  <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${tx.blockchain}</td>
                  <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${formatTransactionTimestamp(tx.timestamp, tx.status)}${renderTransactionMemoIndicator(tx.memo)}</td>
                  <td>
                      ${tx.block_id || tx.block_hash
                        ? `<a href="${getExplorerURL('block', tx.block_hash || tx.block_id, tx.blockchain)}" 
                              target="_blank" rel="noopener noreferrer" style="color: white; text-decoration: none;">
                             ${tx.block_id || tx.block_hash}
                        </a> <span style="font-size: 9px; opacity: 0.7;">🔗</span>`
                      : "-"}
                  </td>                    
                  <td>
                    ${(() => {
                        const isTokenTransfer = isTokenMovement(tx.label);
                      //const link = isTokenTransfer
                      //  ? (tx.token_contract ? getExplorerURL('account', tx.token_contract, tx.blockchain) : "#")
                      //  : (tx.hash ? getExplorerURL('transaction', tx.hash, tx.blockchain) : "#");
                        const link = tx.hash ? getExplorerURL('transaction', tx.hash, tx.blockchain) : getExplorerURL('block', tx.block_hash || tx.block_id, tx.blockchain);           
                        const label = getNodeTransactionTypeLabel(tx);
                      return `
                        <a href="${link}" target="_blank" rel="noopener noreferrer" style="color: white; text-decoration: none;">
                          ${label} <span style="font-size: 9px; opacity: 0.7;">🔗</span>
                    </a>
                      `;
                    })()}
                  </td>
                  <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${renderSignedNodeTransactionAmount(tx, node)}</td>
                  <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${formatNodeTransactionFee(tx)}</td>
                  <td class="transaction-memo-trigger" data-transaction-memo="${encodeURIComponent(String(tx.memo || ""))}">${tx.status || "-"}</td>
                </tr>
                  ${isTokenMovement(tx.label) ? `
                  <tr style="opacity: 0.7;">
                    <td class="transaction-action-column"></td>
                    <td colspan="2" style="text-align: right;">
                      Receiver: ${(tx.token_receiver ? `${tx.token_receiver.slice(0,6)}...${tx.token_receiver.slice(-6)}` : "unknown")}
                    </td>
                    <td colspan="5" style="text-align: right;">
                      ${(() => {
                        if (!tx.token_amount) return "-";

                        const decimals = (tx.token_decimals !== undefined && tx.token_decimals !== null)
                          ? tx.token_decimals
                          : (getKnownTokenInfo(tx.token_contract)?.decimals ?? 18);

                        let normalizedAmount;

                        // Case 1: Hex string (e.g., "0x7d2b7500")
                        if (typeof tx.token_amount === "string" && tx.token_amount.startsWith("0x")) {
                          normalizedAmount = BigInt(tx.token_amount).toString(); // Convert hex to decimal string
                        }
                        // Case 2: Number (e.g., 2100) — convert to string
                        else if (typeof tx.token_amount === "number") {
                          normalizedAmount = tx.token_amount.toString();
                        }
                        // Case 3: Already a decimal string (e.g., "2100")
                        else {
                          normalizedAmount = tx.token_amount;
                        }
                        //console.log("Amount : ",normalizedAmount, "| Decimals : ", decimals);
                        return formatTokenAmount(normalizedAmount, decimals);
                      })()} 
                      ${(() => {
                        const tokenLink = getTokenExplorerURL(tx);
                        let tokenLabel = "UnknownToken";

                        if (tx.token_name) {
                          tokenLabel = tx.token_name;
                        } else {
                          const tokenInfo = getKnownTokenInfo(tx.token_contract);
                          if (tokenInfo) {
                            tokenLabel = tokenInfo.symbol;
                          } else if (tx.token_contract) {
                            tokenLabel = tx.token_contract.slice(0, 6) + "..." + tx.token_contract.slice(-6);
                          } else if (tx.token_id) {
                            tokenLabel = `Token ${String(tx.token_id).slice(0, 6)}…${String(tx.token_id).slice(-6)}`;
                          }
                        }

                        return tokenLink ? `
                          <a href="${tokenLink}" target="_blank" rel="noopener noreferrer" style="color: #f9a825; text-decoration: none;">
                            ${tokenLabel} 🔗
                          </a>
                        ` : `<span title="${tx.token_id || tokenLabel}" style="color: #f9a825;">${tokenLabel}</span>`;
                      })()}
                    </td>
                  </tr>` : ""}
              `}).join("")}
            </tbody>
          </table>
        ` : `<p style="color:#888; margin-bottom: 16px;">No direct interactions.</p>`;

        return `
          <div style="margin-bottom: 20px;">
              <div class="linked-node" onclick="showNodePanel('${n}')">
                ${((isFav && favName) ? ` ⭐ ${favName} (${shortId})` : label)}${recencyBadge}
              </div>
            <div class="mono">
              ${txTable}
            </div>
          </div>
        `;
      }).join('') : '<p style="color:#888; margin-bottom: 16px;">No operations in the selected period.</p>')}
      ${renderNodeTransactionLoadMore(visibleEdges.length)}
    </div>`;
    
  details.innerHTML = html;
  initializeNativeMovementActions(nativeMovementSummary, node);
  const consolidatedUsd = details.querySelector(".consolidated-usd-summary");
  Promise.all([
    updateNativeMovementUsdValues(nativeMovementSummary, node),
    initializeTokenMovementSummary(details.querySelector(".token-movement-summary"), tokenMovementRows, node, showTokenUsd)
  ]).then(values => updateConsolidatedUsdSummary(consolidatedUsd, values.flat()));
  details.querySelector(".node-key-copy")?.addEventListener("click", event => copyNodeKey(node, event.currentTarget));
  if (previouslySelectedNode !== node) details.scrollTop = 0;
  
  if (supportsAddressWatch(selectedBlockchain)) {
    const watchSpan = document.getElementById("watch-status");
    if (!watchSpan) return;

    if (refreshExternalStatus) {
      isWatched(node, selectedBlockchain).then(watched => {
        renderWatchIcon(watchSpan, watched, node, selectedBlockchain);
      });
    } else {
      renderWatchIcon(watchSpan, cachedWatchState, node, selectedBlockchain);
    }
  }

  const favSpan = document.getElementById("favorite-status");
  renderFavIcon(favSpan, isFav, node, selectedBlockchain);

  
  renderer.refresh(); // ✅ ensures selection is visible immediately
}

function initRenderer() {
  const container = document.getElementById("sigma-container");
  
  // ⛔ Block init if container is not visible
  if (!container.offsetWidth || !container.offsetHeight) {
    console.warn("Sigma container not ready. Retrying in 100ms...");
    setTimeout(initRenderer, 100); // retry later
    return;
  }    
  
  graph = new Graph({ multi: true });
  //console.log("Dans InitRenderer - isLightTheme = " + isLightTheme())
  param = {
    zIndex: true,
    tapMoveTolerance: 16,
    labelColor: {
        color: isLightTheme() ? "#000" : "#9999ff"
    },
    defaultNodeType: "bordered",
    nodeProgramClasses: {
      bordered: NodeBorderProgram,
    },
    defaultDrawNodeLabel: drawNodeLabelWithFetchStatus,
  }
  //renderer = new Sigma(graph, container);

  renderer = new Sigma(graph,container,param);
  syncAdaptiveViewportContext();
  bindSigmaRenderingRecovery();
  renderer.setSetting("defaultNodeBorderColor", "#fff");
  renderer.setSetting("defaultNodeBorderSize", 40);
  syncCameraControlsToRenderer();
  
  // Re-apply settings and listeners
  setupReducers();
  setupInteractions();
  setupSearch();
}

function setupReducers() {
  rebuildVisibleGraphMetrics();
  // Degree bounds must describe the loaded graph, independently of the chain
  // currently selected in the sidebar.
  const degrees = graph.nodes().map(node => graph.degree(node));
  const minDegree = degrees.length ? Math.min(...degrees) : 0;
  const maxDegree = degrees.length ? Math.max(...degrees) : 0;
  
  renderer.setSetting("nodeReducer", (node, data) => {
    if (!graph.hasNode(node)) return { ...data, hidden: true };
    if (data.searchHidden === true) return { ...data, hidden: true };
    if (!nodeMatchesActiveColorFilter(node)) return { ...data, hidden: true };
    if (!nodeMatchesMultiSelection(node)) return { ...data, hidden: true };
    if (!nodeMatchesMinimumExchangeAmount(node)) return { ...data, hidden: true };
    if (tokenFilter.size > 0 && !graph.edges(node).some(edge => graphEdgeMatchesActiveView(edge, selectedNode))) return { ...data, hidden: true };
    const playbackFocus = getDatePlaybackFocus();
    if (playbackFocus && !playbackFocus.nodes.has(node)) {
      return { ...data, hidden: true };
    }
    if (strictTouchFocusedNode && !nodeMatchesStrictTouchFocus(node, strictTouchFocusedNode, playbackFocus?.edges)) {
      return { ...data, hidden: true };
    }
    if (!playbackFocus && !nodeMatchesSelectedNodeDirection(node)) return { ...data, hidden: true };

    const focusCandidate = strictTouchFocusedNode || (playbackFocus ? null : (hoveredNode || selectedNode));
    const focusNode = focusCandidate && graph.hasNode(focusCandidate) ? focusCandidate : null;
    const neighbors = focusNode ? new Set(graph.neighbors(focusNode)) : null;
    const isFocus = focusNode === node;
    const isNeighbor = neighbors?.has(node);
    //console.log("getBrightColorByName " + data.name); 
    //const glowColor =  getBrightColorByName(data.name || "noname");
    //const glowColor =  data.color;
    

    // 🖌️ Use color from degree for Polygon & Ethereum, or name-based color for Mina
    // 🖌️ Use color from degree for Polygon & Ethereum, or name-based color for Mina
    let glowColor;

    const primaryChain = getDominantNodeChain(node, data);
    const allNetworksFetched = areAllCompatibleNetworksFetched(node);

    // ★— NEW: check if this node is in favorites
    const favName = getFavoriteName(node, primaryChain) || getFavoriteName(node);
    const isFav = Boolean(favName) || isAddressInFavorites(node, primaryChain);
    const renderedLabel = `${allNetworksFetched ? "✓ " : ""}${data.label}${isFav ? ` ⭐ (${favName})` : ""}`;

    if (data.customColor) {
      glowColor = data.customColor;
    } else if (node === window.initialPublicKey) {
      glowColor = "#FF0000"; // 🔥 Red for the initial key
    } else if (["mina", "mina-devnet"].includes(primaryChain)) {
      glowColor = getBrightColorByName(data.name || "noname");
    } else {
      glowColor = getColorByDegree(graph.degree(node), minDegree, maxDegree, primaryChain);
    }

    
    const mobileNodeScale = window.innerWidth <= 768 ? 1.25 : 1;
    const defaultSize = (nodeVisualSizes.get(node) ?? data.size ?? 5) * mobileNodeScale;
    //console.log("Dans nodeReducer - isLightTheme = " + isLightTheme())


    const hasActiveLegendFilters = !playbackFocus && (commandTypeFilter.size > 0 || chainFilter.size > 0 || tokenFilter.size > 0);
    const matchesActiveFilters = !hasActiveLegendFilters || graph.edges(node).some(edge =>
      transactionMatchesActiveLegendFilters(graph.getEdgeAttributes(edge))
    );

    if (!matchesActiveFilters) {
        return {
          ...data,
          color: isLightTheme() ? "#eee" : "#111",
          label: "",
          labelSize: 36,
          hidden: false,
          opacity: 0.05,
          size: defaultSize * 0.1, //* 0.7,
          borderSize: 0,
          zIndex: 0
        };
      }

    if (isDatePlaybackNodeFlashing(node)) {
      const flashFill = isLightTheme() ? "#b07a00" : "#ffdc33";
      return {
        ...data,
        color: flashFill,
        overrideColor: flashFill,
        borderColor: "#ff3b30",
        borderSize: 16,
        opacity: 1,
        label: showAllLabels ? renderedLabel : "",
        labelSize: 36,
        labelColor: { color: isLightTheme() ? "#000" : "#fff" },
        forceLabelColor: true,
        size: defaultSize * 1.8,
        zIndex: 10
      };
    }

    // Selection candidates stay prominent while the user is building the set.
    // Once focused, restore normal hover/click/label rendering so "Show labels"
    // and mobile's two-step interaction behave like the regular graph view.
    if (multiSelectionEnabled && !multiSelectionFocused && getMultiSelectedNodes().has(node)) {
      return {
        ...data,
        color: glowColor,
        overrideColor: glowColor,
        label: renderedLabel,
        labelSize: 40,
        labelColor: { color: isLightTheme() ? "#004f6d" : "#7fddff" },
        forceLabelColor: true,
        highlighted: true,
        size: defaultSize * 2.25,
        borderColor: isLightTheme() ? "#007da8" : "#ffffff",
        borderSize: 20,
        opacity: 1,
        zIndex: 12
      };
    }

    // ✨ Focus or neighbor styling
    if (focusNode) {
      if (isFocus) {
        //console.log ("Node Focused");
        return {
          ...data,
          //type: "circle",
          color: glowColor,
          overrideColor: glowColor, // 🟢 force Sigma to use this color
          label: renderedLabel,
          //label: showAllLabels ? data.label : "",
          labelSize: 36,
          labelColor: {color: "#000"},
          forceLabelColor: true,
          //labelBackground: {
          //  color: currentTheme === "light" ? "#000" : "#fff",
          //  opacity: 0.6,
          //  padding: 3,
          //  borderRadius: 4,
          //},  
          //forceLabelBackground: true,
          zIndex: 2,
          size: defaultSize * 2.2,
          borderColor: isLightTheme() ? "#111" : "#eee",
          borderSize: 12,
          opacity: 0.9,
        };
      }

      if (isNeighbor) {
        return {
          ...data,
          //type: "circle",
          color: glowColor,
          overrideColor: glowColor, // 🟢 force Sigma to use this color
          label: showAllLabels ? renderedLabel : "",
          //label: showAllLabels ? data.label : "",
          labelSize: 36,
          // 👇 Force label color
          labelColor: {color: isLightTheme() ? "#000" : "#fff"},
          forceLabelColor: true,
          labelBackground: {
            color: currentTheme === "light" ? "#000" : "#fff",
            opacity: 0.6,
            padding: 3,
            borderRadius: 4,
          },  
          forceLabelBackground: true,                
          zIndex: 1,
          size: defaultSize * 1.5,
          borderColor: isLightTheme() ? "#111" : "#eee", //glowColor,
          borderSize: 4,
          opacity: 0.5,
        };
      }

      // Dim unrelated nodes
      return {
        ...data,
        //type: "circle",
        color: isLightTheme() ? "#EEECEE" : "#111",
        labelColor: {color: isLightTheme() ? "#000" : "#fff"},
        label: "",
        labelSize: 36,
        size: defaultSize * 0.7,
        opacity: 0.1,
        borderSize: 0,
        borderColor: isLightTheme() ? "#EEECEE" : "#111",
        zIndex: 0
      };
    }

    if (searchDirectlyMatchedNodes.has(node)) {
      return {
        ...data,
        color: "#ffff00",
        overrideColor: "#ffff00",
        label: renderedLabel,
        labelSize: 36,
        labelColor: { color: "#000" },
        forceLabelColor: true,
        highlighted: true,
        size: defaultSize * 1.6,
        borderColor: isLightTheme() ? "#8a6f00" : "#fff",
        borderSize: 8,
        opacity: 1,
        zIndex: 10
      };
    }

    // 🧩 Default view
    standardNode = {
      ...data,
      //type: "circle",
      color: glowColor,
      overrideColor: glowColor, // 🟢 force Sigma to use this color
      borderColor: isLightTheme() ? "#111" : "#eee",
      borderSize: 10,
      opacity: 1,
      label: showAllLabels ? renderedLabel : "",
      //label: showAllLabels ? data.label : "",
      // 👇 Force label color
      labelColor: {color: isLightTheme() ? "#000" : "#fff"},
      forceLabelColor: true,
      //labelBackground: {
      //  color: currentTheme === "light" ? "#000" : "#fff",
      //  opacity: 0.6,
      //  padding: 3,
      //  borderRadius: 4,
      //},
      labelSize: 36,
      //forceLabelBackground: true,          
      size: defaultSize,
      zIndex: 1
    };

    //console.log("Rendering node:", node, standardNode);

    // 🧩 Default view
    return standardNode;
  });
  
  //renderer.setSetting("defaultNodeColor", "#fff"); // or any default fallback


  renderer.setSetting("edgeReducer", (edge, data) => {
    // Sigma can render from its cache while Graphology is emitting a removal or
    // replacement event. Never resolve extremities for an edge that has already
    // disappeared from the graph.
    if (!graph.hasEdge(edge)) return { ...data, hidden: true };
    if (data.searchHidden === true) return { ...data, hidden: true };

    data = { ...data, type: showEdgeDirections ? "arrow" : "line" };

    const command = data.command_type || data.label;
    const visualSize = edgeThicknessMode === "uniform"
      ? DEFAULT_EDGE_SIZE
      : (edgeVisualSizes.get(edge) || MIN_WEIGHTED_EDGE_SIZE);

    const source = graph.source(edge);
    const target = graph.target(edge);
    const sourceNode = graph.getNodeAttributes(source);
    const targetNode = graph.getNodeAttributes(target);
    if (!edgeMatchesActiveColorFilter(source, target)) return { ...data, hidden: true };
    if (!edgeMatchesMultiSelection(source, target)) return { ...data, hidden: true };
    if (!edgeMatchesMinimumExchangeAmount(source, target)) return { ...data, hidden: true };

    // Base color by type
    let baseColor = "#666";
    switch (command) {
      case "payment": baseColor = "#4caf50"; break;
      case "transfer": baseColor = "#4caf50"; break;
      case "delegation": baseColor = "#2196f3"; break;
      case "delegate": baseColor = "#2196f3"; break;
      case "stake": baseColor = "#2196f3"; break;
      case "zkapp": baseColor = "#ff57c1"; break;
      case "contract_call": baseColor = "#ff57c1"; break;
      case "contract_creation": baseColor = "#ff57c1"; break;
      case "token_transfer": baseColor = "#f9a825"; break;
      case "token_mint": baseColor = "#f9a825"; break;
      case "token_burn": baseColor = "#f9a825"; break;
      case "nft_transfer": baseColor = "#f9a825"; break;
    }

    const fadedStyle = {
        ...data,
        color: isLightTheme() ? "#eee" : "#111",
        size: 0.3,
        opacity: 0.05,
        zIndex: 0
      };

    const playbackFocus = getDatePlaybackFocus();
    // Hover remains a temporary visual focus while an unfixed multi-selection
    // is being built. Only its persistent click selection is suppressed.
    // This ordering mirrors the node reducer, including touch and playback.
    const focusCandidate = strictTouchFocusedNode || (playbackFocus
      ? null
      : (hoveredNode || (multiSelectionEnabled && !multiSelectionFocused ? null : selectedNode)));
    const focusNode = focusCandidate && graph.hasNode(focusCandidate) ? focusCandidate : null;
    if (strictTouchFocusedNode && !edgeMatchesStrictTouchFocus(edge)) {
      return { ...data, hidden: true };
    }
    if (playbackFocus) {
      if (!playbackFocus.edges.has(edge)) return { ...data, hidden: true };
      const flashing = isDatePlaybackFlashVisible(edge);
      return {
        ...data,
        hidden: false,
        color: flashing ? "#ff3b30" : baseColor,
        size: flashing ? Math.max(4.2, visualSize * 2.8) : Math.max(2.4, visualSize * 1.7),
        opacity: 1,
        zIndex: flashing ? 12 : 5
      };
    }

    if (!edgeMatchesSelectedNodeDirection(source, target)) return { ...data, hidden: true };
    if (!transactionMatchesActiveLegendFilters(data)) return fadedStyle;

    if (isDatePlaybackFlashVisible(edge)) {
      return {
        ...data,
        hidden: false,
        color: "#ff3b30",
        size: Math.max(4.2, visualSize * 2.8),
        opacity: 1,
        zIndex: 12
      };
    }

    if (focusNode) {
      const neighbors = new Set(graph.neighbors(focusNode));

      const isFocusEdge =
        (source === focusNode && neighbors.has(target)) ||
        (target === focusNode && neighbors.has(source));

        return {
          ...data,
        color: isFocusEdge ? baseColor : (isLightTheme() ? "#eee" : "#111"),
        size: isFocusEdge ? Math.max(1.5, visualSize * 1.35) : 0.4,
        opacity: isFocusEdge ? 0.6 : 0.1,
        zIndex: isFocusEdge ? 2 : 0
        };
      }

    // 🌐 Default
    return {
      ...data,
      color: baseColor,
      size: visualSize,
      opacity: 0.3,
      zIndex: 0
    };
  });
}

function syncTimelineNodesToMultiSelection() {
  timelineMultiSelectedNodes.clear();
  if (!multiSelectionEnabled) return;
  datePlaybackFocusedEdges.forEach(edge => {
    if (!graph?.hasEdge(edge)) return;
    timelineMultiSelectedNodes.add(graph.source(edge));
    timelineMultiSelectedNodes.add(graph.target(edge));
  });
}

function refreshMultiSelectionViews() {
  if (getMultiSelectedNodes().size === 0) multiSelectionFocused = false;
  syncNodeDirectionFilterControls();
  refreshDatePlaybackFeedForCurrentRange();
  rebuildVisibleGraphMetrics();
  renderer?.refresh?.();
  updateGraphMultiSelectionMenu();
}

function setMultiSelectionEnabled(enabled, { clear = false, mode = "explicit" } = {}) {
  multiSelectionEnabled = Boolean(enabled);
  multiSelectionActivationMode = multiSelectionEnabled ? mode : null;
  if (!multiSelectionEnabled) {
    multiSelectionFocused = false;
    multiSelectionFollowLinks = false;
  }
  selectedNode = null;
  strictTouchFocusedNode = null;
  setNodePanelOpen(false);
  if (!multiSelectionEnabled || clear) {
    manuallyMultiSelectedNodes.clear();
    timelineMultiSelectedNodes.clear();
  } else {
    syncTimelineNodesToMultiSelection();
  }
  refreshMultiSelectionViews();
}

function resetMultiSelectionState() {
  multiSelectionEnabled = false;
  multiSelectionActivationMode = null;
  multiSelectionFocused = false;
  multiSelectionFollowLinks = false;
  manuallyMultiSelectedNodes.clear();
  timelineMultiSelectedNodes.clear();
  closeGraphMultiSelectionMenu();
}

function toggleMultiSelectedNode(node) {
  if (!graph?.hasNode(node)) return;
  if (!multiSelectionEnabled) setMultiSelectionEnabled(true);
  if (getMultiSelectedNodes().has(node)) {
    manuallyMultiSelectedNodes.delete(node);
    timelineMultiSelectedNodes.delete(node);
    for (const edge of [...datePlaybackFocusedEdges]) {
      if (!graph.hasEdge(edge) || graph.source(edge) === node || graph.target(edge) === node) {
        datePlaybackFocusedEdges.delete(edge);
        stopDatePlaybackFlash(edge);
      }
    }
    document.querySelectorAll(".date-playback-transaction").forEach(item => {
      item.classList.toggle("active", datePlaybackFocusedEdges.has(item.dataset.edgeId));
    });
    const clearButton = document.getElementById("date-playback-clear-focus");
    if (clearButton) clearButton.hidden = datePlaybackFocusedEdges.size === 0;
    syncTimelineNodesToMultiSelection();
  } else {
    manuallyMultiSelectedNodes.add(node);
  }
  refreshMultiSelectionViews();
}

function getNodesVisibleInCurrentViewport() {
  if (!graph || !renderer) return [];
  const dimensions = renderer.getDimensions?.();
  if (!(dimensions?.width > 0 && dimensions?.height > 0)) return [];
  const insets = getGraphViewportInsets();
  const bounds = {
    left: insets.left,
    right: dimensions.width - insets.right,
    top: insets.top,
    bottom: dimensions.height - insets.bottom
  };

  return graph.nodes().filter(node => {
    const displayData = renderer.getNodeDisplayData?.(node);
    if (!displayData || displayData.hidden === true) return false;
    const position = renderer.framedGraphToViewport?.({ x: displayData.x, y: displayData.y });
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return false;
    const radius = Math.max(0, Number(renderer.scaleSize?.(displayData.size)) || Number(displayData.size) || 0);
    return position.x + radius >= bounds.left && position.x - radius <= bounds.right &&
      position.y + radius >= bounds.top && position.y - radius <= bounds.bottom;
  });
}

function selectAllVisibleNodes() {
  const visibleNodes = getNodesVisibleInCurrentViewport();
  if (!multiSelectionEnabled) setMultiSelectionEnabled(true, { mode: "explicit" });
  visibleNodes.forEach(node => manuallyMultiSelectedNodes.add(node));
  refreshMultiSelectionViews();
  return visibleNodes;
}

function ensureGraphMultiSelectionMenu() {
  let menu = document.getElementById("graph-multi-selection-menu");
  if (menu) return menu;
  menu = document.createElement("div");
  menu.id = "graph-multi-selection-menu";
  menu.className = "graph-multi-selection-menu";
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  menu.innerHTML = `
    <div class="graph-multi-selection-title">Node selection</div>
    <button type="button" class="graph-multi-selection-toggle" role="switch" aria-checked="false">Multi-selection</button>
    <button type="button" class="graph-multi-selection-neighbors" role="switch" aria-checked="false">Follow links</button>
    <button type="button" class="graph-multi-selection-focus" role="switch" aria-checked="false">Focus selection</button>
    <div class="graph-multi-selection-count" aria-live="polite">0 nodes selected</div>
    <button type="button" data-multi-selection-action="select-visible">Select All</button>
    <button type="button" data-multi-selection-action="fetch-selected">Fetch selected nodes</button>
    <button type="button" data-multi-selection-action="delete-filtered-transactions">Del. filtered Txs</button>
    <button type="button" data-multi-selection-action="delete-selected">Del. sel. nodes</button>
    <button type="button" data-multi-selection-action="delete-unselected">Del. unsel. nodes</button>
  `;
  document.body.append(menu);
  menu.querySelector(".graph-multi-selection-toggle").addEventListener("click", event => {
    event.stopPropagation();
    setMultiSelectionEnabled(!multiSelectionEnabled, { clear: multiSelectionEnabled, mode: "explicit" });
  });
  menu.querySelector(".graph-multi-selection-focus").addEventListener("click", event => {
    event.stopPropagation();
    if (!multiSelectionEnabled || getMultiSelectedNodes().size === 0) return;
    multiSelectionFocused = !multiSelectionFocused;
    refreshMultiSelectionViews();
  });
  menu.querySelector(".graph-multi-selection-neighbors").addEventListener("click", event => {
    event.stopPropagation();
    if (!multiSelectionEnabled) return;
    multiSelectionFollowLinks = !multiSelectionFollowLinks;
    refreshMultiSelectionViews();
  });
  menu.querySelectorAll("[data-multi-selection-action]").forEach(button => {
    button.addEventListener("click", event => {
      event.stopPropagation();
      const action = button.dataset.multiSelectionAction;
      if (action === "select-visible") selectAllVisibleNodes();
      else if (action === "fetch-selected") fetchSelectedMultiSelectionNodes().catch(console.error);
      else if (action === "delete-filtered-transactions") deleteFilteredTransactionsFromMultiSelection();
      else deleteNodesFromMultiSelection(action === "delete-selected");
    });
  });
  return menu;
}

function updateGraphMultiSelectionMenu() {
  const menu = document.getElementById("graph-multi-selection-menu");
  if (!menu) return;
  const selectedCount = getMultiSelectedNodes().size;
  const toggle = menu.querySelector(".graph-multi-selection-toggle");
  toggle?.setAttribute("aria-checked", String(multiSelectionEnabled));
  toggle?.classList.toggle("is-active", multiSelectionEnabled);
  const neighborsToggle = menu.querySelector(".graph-multi-selection-neighbors");
  neighborsToggle?.setAttribute("aria-checked", String(multiSelectionFollowLinks));
  neighborsToggle?.classList.toggle("is-active", multiSelectionFollowLinks);
  if (neighborsToggle) neighborsToggle.disabled = !multiSelectionEnabled;
  const count = menu.querySelector(".graph-multi-selection-count");
  if (count) count.textContent = `${selectedCount} node${selectedCount === 1 ? "" : "s"} selected`;
  const focusToggle = menu.querySelector(".graph-multi-selection-focus");
  focusToggle?.setAttribute("aria-checked", String(multiSelectionFocused));
  focusToggle?.classList.toggle("is-active", multiSelectionFocused);
  if (focusToggle) focusToggle.disabled = !multiSelectionEnabled || selectedCount === 0;
  menu.querySelectorAll("[data-multi-selection-action]").forEach(button => {
    const canSelectVisible = button.dataset.multiSelectionAction === "select-visible";
    button.disabled = canSelectVisible
      ? !graph?.order
      : !multiSelectionEnabled || selectedCount === 0 || multiSelectionFetchInProgress;
  });
}

function showGraphMultiSelectionMenu(clientX, clientY) {
  hideNodeColorMenu();
  const menu = ensureGraphMultiSelectionMenu();
  updateGraphMultiSelectionMenu();
  menu.hidden = false;
  const margin = 8;
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(margin, Math.min(clientX, window.innerWidth - bounds.width - margin))}px`;
  menu.style.top = `${Math.max(margin, Math.min(clientY, window.innerHeight - bounds.height - margin))}px`;
}

function closeGraphMultiSelectionMenu() {
  const menu = document.getElementById("graph-multi-selection-menu");
  if (menu) menu.hidden = true;
}

function removeOrphanedGraphNodes() {
  if (!graph) return [];
  const orphanedNodes = graph.nodes().filter(node => graph.degree(node) === 0);
  orphanedNodes.forEach(node => {
    if (graph.hasNode(node)) graph.dropNode(node);
  });
  if (selectedNode && !graph.hasNode(selectedNode)) selectedNode = null;
  if (hoveredNode && !graph.hasNode(hoveredNode)) hoveredNode = null;
  if (strictTouchFocusedNode && !graph.hasNode(strictTouchFocusedNode)) strictTouchFocusedNode = null;
  return orphanedNodes;
}

async function fetchSelectedMultiSelectionNodes() {
  const selectedNodes = [...getMultiSelectedNodes()].filter(node => graph?.hasNode(node));
  if (!multiSelectionEnabled || selectedNodes.length === 0 || multiSelectionFetchInProgress) return;
  if (!syncFetchDateRangeFromInputs()) return;

  const previousState = {
    baseKey: BASE_KEY,
    apiToken: API_TOKEN,
    limit: LIMIT,
    firstIterationLimit: FIRST_ITERATION_LIMIT,
    depth: DEPTH
  };
  LIMIT = parseInt(document.getElementById("param-limit")?.value, 10);
  FIRST_ITERATION_LIMIT = parseInt(document.getElementById("param-first-iteration")?.value, 10);
  DEPTH = parseInt(document.getElementById("param-depth")?.value, 10);
  const requestedDepth = Number.isFinite(DEPTH) ? DEPTH : 2;
  const failures = [];
  let completed = 0;

  multiSelectionFetchInProgress = true;
  cancelRequested = false;
  updateGraphMultiSelectionMenu();
  closeGraphMultiSelectionMenu();
  if (isLayoutRunning) stopLayoutInWorker();
  showLoader();

  try {
    for (const node of selectedNodes) {
      if (cancelRequested) break;
      const attributes = graph.getNodeAttributes(node);
      const chain = getDominantNodeChain(node, attributes, selectedBlockchain) || selectedBlockchain;
      try {
        BASE_KEY = node;
        API_TOKEN = chain === selectedBlockchain
          ? (document.getElementById("param-api-token")?.value.trim() || getApiToken(chain))
          : getApiToken(chain);
        const profileSignature = getFetchProfileSignature(chain, node, requestedDepth);
        await buildGraphRecursively(node, requestedDepth, 0, chain, profileSignature);
        completed += 1;
      } catch (error) {
        failures.push({ node, chain, error });
        console.error(`[Multi-selection] Fetch failed for ${node} on ${chain}:`, error);
      }
    }

    applyNodeSizesByDegree();
    rebuildTransactionsByNeighbor();
    rebuildVisibleGraphMetrics();
    setupReducers();
    setupInteractions();
    setupSearch();
    setupDateSlicer();
    renderer?.refresh?.();
    if (!cancelRequested && completed > 0) {
      recenterAfterLayout = true;
      animateLayout(null, "initial");
    }
    const failureText = failures.length ? ` ${failures.length} failed.` : "";
    showToastNotification("Selected nodes fetched", `${completed}/${selectedNodes.length} completed.${failureText}`);
  } finally {
    BASE_KEY = previousState.baseKey;
    API_TOKEN = previousState.apiToken;
    LIMIT = previousState.limit;
    FIRST_ITERATION_LIMIT = previousState.firstIterationLimit;
    DEPTH = previousState.depth;
    multiSelectionFetchInProgress = false;
    hideLoader();
    updateGraphMultiSelectionMenu();
  }
}

function deleteNodesFromMultiSelection(deleteSelected) {
  const selected = getMultiSelectedNodes();
  if (!multiSelectionEnabled || selected.size === 0 || !graph) return;
  const nodesToDelete = graph.nodes().filter(node => deleteSelected ? selected.has(node) : !selected.has(node));
  if (nodesToDelete.length === 0) return;
  const label = deleteSelected ? "selected" : "unselected";
  if (!confirm(`Delete ${nodesToDelete.length} ${label} node${nodesToDelete.length === 1 ? "" : "s"} from the graph?`)) return;
  if (isLayoutRunning) stopLayoutInWorker();
  nodesToDelete.forEach(node => {
    if (graph.hasNode(node)) graph.dropNode(node);
  });
  removeOrphanedGraphNodes();
  for (const node of [...manuallyMultiSelectedNodes]) if (!graph.hasNode(node)) manuallyMultiSelectedNodes.delete(node);
  for (const node of [...timelineMultiSelectedNodes]) if (!graph.hasNode(node)) timelineMultiSelectedNodes.delete(node);
  for (const edge of [...datePlaybackFocusedEdges]) if (!graph.hasEdge(edge)) datePlaybackFocusedEdges.delete(edge);
  rebuildTransactionsByNeighbor();
  refreshDateSlicerAfterGraphMutation();
  rebuildVisibleGraphMetrics();
  if (deleteSelected) setMultiSelectionEnabled(false, { clear: true });
  else refreshMultiSelectionViews();
  closeGraphMultiSelectionMenu();
}

function deleteFilteredTransactionsFromMultiSelection() {
  const selected = getMultiSelectedNodes();
  if (!multiSelectionEnabled || selected.size === 0 || !graph) return;
  const edgesToDelete = graph.edges().filter(edge => {
    const source = graph.source(edge);
    const target = graph.target(edge);
    return (selected.has(source) || selected.has(target)) &&
      graphEdgeMatchesActiveView(edge) &&
      edgeMatchesTimelineSelection(edge);
  });
  if (edgesToDelete.length === 0) {
    showToastNotification("No filtered transactions", "No currently filtered transaction is linked to the selection.");
    closeGraphMultiSelectionMenu();
    return;
  }
  if (!confirm(`Delete ${edgesToDelete.length} filtered transaction${edgesToDelete.length === 1 ? "" : "s"} from the graph?`)) return;
  if (isLayoutRunning) stopLayoutInWorker();
  edgesToDelete.forEach(edge => {
    if (graph.hasEdge(edge)) graph.dropEdge(edge);
  });
  removeOrphanedGraphNodes();
  for (const node of [...manuallyMultiSelectedNodes]) if (!graph.hasNode(node)) manuallyMultiSelectedNodes.delete(node);
  for (const node of [...timelineMultiSelectedNodes]) if (!graph.hasNode(node)) timelineMultiSelectedNodes.delete(node);
  for (const edge of [...datePlaybackFocusedEdges]) if (!graph.hasEdge(edge)) datePlaybackFocusedEdges.delete(edge);
  rebuildTransactionsByNeighbor();
  refreshDateSlicerAfterGraphMutation();
  rebuildVisibleGraphMetrics();
  refreshMultiSelectionViews();
  closeGraphMultiSelectionMenu();
}

function setupNativeGraphStageGestures() {
  if (document.documentElement.dataset.graphStageGesturesInitialized === "true") return;
  document.documentElement.dataset.graphStageGesturesInitialized = "true";

  let desktopLongPressTimer = null;
  let desktopLongPressStart = null;

  const clearDesktopLongPress = () => {
    if (desktopLongPressTimer !== null) clearTimeout(desktopLongPressTimer);
    desktopLongPressTimer = null;
    desktopLongPressStart = null;
  };
  const getGraphSurfaceContext = event => {
    const container = document.getElementById("sigma-container");
    if (!container || !renderer || !container.contains(event.target)) return null;
    const bounds = container.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) return null;
    const position = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    return {
      node: renderer.getNodeAtPosition?.(position) || null,
      clientX: event.clientX,
      clientY: event.clientY
    };
  };

  // Capture before Sigma: Firefox and Chromium do not consistently forward
  // native contextmenu events through Sigma's rightClickStage abstraction.
  document.addEventListener("contextmenu", event => {
    const customMenu = event.target?.closest?.("#graph-multi-selection-menu, #node-color-menu");
    const context = getGraphSurfaceContext(event);
    if (!context && !customMenu) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // A right-button mousedown can place our menu beneath the pointer before
    // the browser dispatches contextmenu. In that case only suppress the
    // delayed native menu: the intended Minagraph menu is already open.
    if (customMenu) return;
    if (context.node && graph?.hasNode(context.node)) {
      showNodeColorMenu(context.node, context.clientX, context.clientY);
    } else {
      showGraphMultiSelectionMenu(context.clientX, context.clientY);
    }
  }, true);

  document.addEventListener("pointerdown", event => {
    clearDesktopLongPress();
    if (event.pointerType === "touch" || event.button !== 0) return;
    const context = getGraphSurfaceContext(event);
    if (!context || context.node) return;
    desktopLongPressStart = { x: event.clientX, y: event.clientY };
    desktopLongPressTimer = setTimeout(() => {
      desktopLongPressTimer = null;
      suppressGraphStageClickUntil = Date.now() + 700;
      showGraphMultiSelectionMenu(context.clientX, context.clientY);
    }, 600);
  }, true);

  document.addEventListener("pointermove", event => {
    if (!desktopLongPressStart) return;
    if (Math.hypot(event.clientX - desktopLongPressStart.x, event.clientY - desktopLongPressStart.y) > 10) {
      clearDesktopLongPress();
    }
  }, true);
  document.addEventListener("pointerup", clearDesktopLongPress, true);
  document.addEventListener("pointercancel", clearDesktopLongPress, true);
}

function setupInteractions() {
  // Importing data reuses the current Sigma renderer. Never stack another set
  // of click/drag handlers on that same instance: a single stage click would
  // otherwise reveal the fullscreen UI and immediately hide it again.
  if (!renderer || interactionInitializedRenderers.has(renderer)) return;
  interactionInitializedRenderers.add(renderer);
  setupNativeGraphStageGestures();

  // State for drag'n'drop
  let draggedNode   = null;
  let isDragging = false;  
  let hasMoved = false;
  let dragOwnsCustomBBox = false;
  let suppressNodeClick = false;
  let nodeLongPressTimer = null;
  let stageLongPressTimer = null;
  let stageLongPressStart = null;
  let ignoreStageClickUntil = 0;
  let lastSigmaNodeContextMenuAt = 0;
  let lastSigmaStageContextMenuAt = 0;
  let lastTouchNodeClick = { node: null, time: 0, source: null };
  const nodeDetailsSecondTapWindowMs = 1800;
  let dragStartPos = { x: 0, y: 0 };
  const interactionContainer = renderer.getContainer();
  const sigmaMouseCanvas = renderer.getCanvases?.().mouse || interactionContainer.querySelector(".sigma-mouse");

  const isNativeTouchInteraction = event =>
    event?.original?.type?.startsWith("touch") === true ||
    event?.original?.pointerType === "touch" ||
    event?.original?.sourceCapabilities?.firesTouchEvents === true;
  const isTouchCompatibilityClick = event =>
    !isNativeTouchInteraction(event) && Date.now() - lastGraphTouchAt < 800;
  const isTouchInteraction = event =>
    isNativeTouchInteraction(event) || isTouchCompatibilityClick(event);
  const getTouchCount = event => event?.original?.touches?.length || 0;
  const getEventClientPosition = event => {
    const original = event?.original;
    const touch = original?.touches?.[0] || original?.changedTouches?.[0];
    return {
      x: touch?.clientX ?? original?.clientX ?? event?.x ?? window.innerWidth / 2,
      y: touch?.clientY ?? original?.clientY ?? event?.y ?? window.innerHeight / 2
    };
  };
  const cancelNodeLongPress = () => {
    if (nodeLongPressTimer !== null) clearTimeout(nodeLongPressTimer);
    nodeLongPressTimer = null;
  };
  const cancelStageLongPress = () => {
    if (stageLongPressTimer !== null) clearTimeout(stageLongPressTimer);
    stageLongPressTimer = null;
    stageLongPressStart = null;
  };

  if (sigmaMouseCanvas && sigmaMouseCanvas.dataset.multiSelectionMouseGestures !== "true") {
    sigmaMouseCanvas.dataset.multiSelectionMouseGestures = "true";
    let mouseLongPressTimer = null;
    let mouseLongPressStart = null;
    const clearMouseLongPress = () => {
      if (mouseLongPressTimer !== null) clearTimeout(mouseLongPressTimer);
      mouseLongPressTimer = null;
      mouseLongPressStart = null;
    };
    const getMouseCanvasTarget = event => {
      const bounds = interactionContainer.getBoundingClientRect();
      const position = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      return {
        node: renderer.getNodeAtPosition?.(position) || null,
        clientX: event.clientX,
        clientY: event.clientY
      };
    };

    sigmaMouseCanvas.addEventListener("mousedown", event => {
      clearMouseLongPress();
      const target = getMouseCanvasTarget(event);
      if (event.button === 2) {
        event.preventDefault();
        if (target.node && graph.hasNode(target.node)) showNodeColorMenu(target.node, target.clientX, target.clientY);
        else showGraphMultiSelectionMenu(target.clientX, target.clientY);
        return;
      }
      if (event.button !== 0 || target.node) return;
      mouseLongPressStart = { x: event.clientX, y: event.clientY };
      mouseLongPressTimer = setTimeout(() => {
        mouseLongPressTimer = null;
        suppressGraphStageClickUntil = Date.now() + 700;
        showGraphMultiSelectionMenu(target.clientX, target.clientY);
      }, 600);
    }, true);
    sigmaMouseCanvas.addEventListener("mousemove", event => {
      if (!mouseLongPressStart) return;
      if (Math.hypot(event.clientX - mouseLongPressStart.x, event.clientY - mouseLongPressStart.y) > 10) {
        clearMouseLongPress();
      }
    }, true);
    sigmaMouseCanvas.addEventListener("mouseup", clearMouseLongPress, true);
    sigmaMouseCanvas.addEventListener("mouseleave", clearMouseLongPress, true);
    sigmaMouseCanvas.addEventListener("contextmenu", event => event.preventDefault(), true);
  }

  const cancelDrag = () => {
    cancelNodeLongPress();
    if (draggedNode && graph.hasNode(draggedNode)) {
      graph.removeNodeAttribute(draggedNode, "highlighted");
    }
    if (dragOwnsCustomBBox) {
      renderer.setCustomBBox(null);
      dragOwnsCustomBBox = false;
    }
    draggedNode = null;
    isDragging = false;
    hasMoved = false;
  };

  const activateTouchedNode = (node, source = "native") => {
    if (!graph.hasNode(node)) return;
    const now = Date.now();
    const isSecondTouchTap = lastTouchNodeClick.node === node && now - lastTouchNodeClick.time < nodeDetailsSecondTapWindowMs;
    lastTouchNodeClick = { node, time: now, source };
    ignoreStageClickUntil = now + 150;
    if (isSecondTouchTap) {
      showNodePanel(node);
    } else {
      setNodePanelOpen(false);
      selectedNode = node;
      strictTouchFocusedNode = node;
      syncNodeDirectionFilterControls();
      refreshDatePlaybackFeedForCurrentRange();
      rebuildVisibleGraphMetrics();
    }
    renderer.refresh();
  };

  const findNearestTouchableNode = event => {
    if (window.innerWidth > 768 || !graph?.order) return null;
    const position = getEventClientPosition(event);
    const containerBounds = interactionContainer.getBoundingClientRect();
    const pointerX = position.x - containerBounds.left;
    const pointerY = position.y - containerBounds.top;
    let nearestNode = null;
    let nearestDistance = Infinity;
    graph.forEachNode(node => {
      const displayData = renderer.getNodeDisplayData(node);
      if (!displayData || displayData.hidden) return;
      const viewportPosition = renderer.framedGraphToViewport({ x: displayData.x, y: displayData.y });
      const distance = Math.hypot(viewportPosition.x - pointerX, viewportPosition.y - pointerY);
      const touchRadius = Math.max(22, Number(displayData.size || 0) + 10);
      if (distance <= touchRadius && distance < nearestDistance) {
        nearestNode = node;
        nearestDistance = distance;
      }
    });
    return nearestNode;
  };
  
  // Hover in/out to show tooltip & halo
  renderer.on("enterNode", ({ node, event }) => {
    // A first finger temporarily looks like a hover before the second finger
    // lands. Never turn that transient touch state into a node selection.
    if (isTouchInteraction(event)) return;
    hoveredNode = node;
    tooltip.style.display = "block";
    tooltip.innerText = graph.getNodeAttribute(node, "label");
    
    const pos = renderer.getNodeDisplayData(node);
    const halo = document.createElement("div");
    halo.className = "node-halo";
    halo.style.left = `${pos.x}px`;
    halo.style.top = `${pos.y}px`;
    halo.id = "node-halo";
    document.getElementById("sigma-container").appendChild(halo);        
    
    renderer.refresh();
  });

  renderer.on("leaveNode", ({ event }) => {
    if (isTouchInteraction(event)) return;
    hoveredNode = null;
    tooltip.style.display = "none";
    const halo = document.getElementById("node-halo");
    if (halo) halo.remove();        
    renderer.refresh();
  });

  // Click on the background to hide the panel
  renderer.on("clickStage", ({ event }) => {
    if (Date.now() <= ignoreStageClickUntil || Date.now() <= suppressGraphStageClickUntil) return;
    closeGraphMultiSelectionMenu();
    if (isFullscreen && fullscreenUiVisible) {
      setFullscreenUiVisible(false);
      return;
    }
    const touchStageClick = isTouchInteraction(event);
    const qualifiedStageReveal = !touchStageClick || Date.now() - lastQualifiedGraphTouchTapAt < 300;
    const nearbyTouchNode = touchStageClick && qualifiedStageReveal ? findNearestTouchableNode(event) : null;
    if (nearbyTouchNode) {
      const compatibilityDuplicate =
        isTouchCompatibilityClick(event) &&
        lastTouchNodeClick.node === nearbyTouchNode &&
        lastTouchNodeClick.source === "native" &&
        Date.now() - lastTouchNodeClick.time < 250;
      if (!compatibilityDuplicate) {
        if (multiSelectionEnabled && !multiSelectionFocused) toggleMultiSelectedNode(nearbyTouchNode);
        else activateTouchedNode(nearbyTouchNode, isNativeTouchInteraction(event) ? "native" : "compatibility");
      }
      return;
    }
    if (isFullscreen && Date.now() > suppressFullscreenUiRevealUntil && qualifiedStageReveal) {
      lastQualifiedGraphTouchTapAt = 0;
      setFullscreenUiVisible(true, { openSidebar: false });
      return;
    }
    hideNodePanel();
  });

  // Sigma's dedicated click event is reliable even when pointer-up lands a
  // few pixels outside the node. Drag completion must never open the panel.
  renderer.on("clickNode", ({ node, event }) => {
    if (hasMoved || suppressNodeClick || !graph.hasNode(node)) return;
    if (isFullscreen && fullscreenUiVisible) setFullscreenUiVisible(false);
    const now = Date.now();
    const nativeTouchInteraction = isNativeTouchInteraction(event);
    const touchCompatibilityClick = isTouchCompatibilityClick(event);
    const touchInteraction = isTouchInteraction(event);

    // Chromium can emit a compatibility mouse click immediately after Sigma's
    // touch tap. It is the same physical tap, not a request to open details.
    if (
      touchCompatibilityClick &&
      lastTouchNodeClick.node === node &&
      lastTouchNodeClick.source === "native" &&
      now - lastTouchNodeClick.time < 250
    ) {
      return;
    }
    ignoreStageClickUntil = Date.now() + 150;

    const ctrlSelection = event?.original?.ctrlKey === true;
    if (ctrlSelection && !multiSelectionFocused) {
      if (!multiSelectionEnabled) setMultiSelectionEnabled(true, { mode: "ctrl" });
      toggleMultiSelectedNode(node);
      return;
    }

    // A plain desktop click after a Ctrl selection returns immediately to the
    // normal one-node interaction model.
    if (!touchInteraction && multiSelectionEnabled && !multiSelectionFocused && multiSelectionActivationMode === "ctrl") {
      setMultiSelectionEnabled(false, { clear: true });
    } else if (multiSelectionEnabled && !multiSelectionFocused) {
      toggleMultiSelectedNode(node);
      return;
    }

    // On touch, the first tap mirrors desktop hover/selection. A deliberate
    // second tap on the same node opens its details. Mouse clicks keep their
    // existing one-step behaviour.
    if (touchInteraction) {
      activateTouchedNode(node, nativeTouchInteraction ? "native" : "compatibility");
      return;
    }

    selectedNode = node;
    strictTouchFocusedNode = null;
    rebuildVisibleGraphMetrics();
    showNodePanel(node);
    renderer.refresh();
  });

  renderer.on("rightClickNode", ({ node, event }) => {
    if (!graph.hasNode(node)) return;
    lastSigmaNodeContextMenuAt = Date.now();
    event.preventSigmaDefault?.();
    event.original?.preventDefault?.();
    const position = getEventClientPosition(event);
    showNodeColorMenu(node, position.x, position.y);
  });

  renderer.on("rightClickStage", ({ event }) => {
    lastSigmaStageContextMenuAt = Date.now();
    event.preventSigmaDefault?.();
    event.original?.preventDefault?.();
    const position = getEventClientPosition(event);
    showGraphMultiSelectionMenu(position.x, position.y);
  });

  renderer.on("downStage", ({ event }) => {
    cancelStageLongPress();
    const originalButton = event?.original?.button;
    const isPrimaryDesktopPress = !isNativeTouchInteraction(event) && (originalButton === 0 || originalButton == null);
    if ((!isNativeTouchInteraction(event) && !isPrimaryDesktopPress) || getTouchCount(event) > 1) return;
    const position = getEventClientPosition(event);
    stageLongPressStart = { x: position.x, y: position.y };
    stageLongPressTimer = setTimeout(() => {
      stageLongPressTimer = null;
      ignoreStageClickUntil = Date.now() + 500;
      showGraphMultiSelectionMenu(position.x, position.y);
      navigator.vibrate?.(20);
    }, 600);
  });

  renderer.on("upStage", cancelStageLongPress);

  // Keep tooltip following pointer. The container survives WebGL renderer
  // rebuilds, so this DOM listener must only be installed once.
  if (interactionContainer.dataset.minagraphTooltipTracking !== "true") {
    interactionContainer.dataset.minagraphTooltipTracking = "true";
    interactionContainer.addEventListener("mousemove", e => {
      tooltip.style.left = e.pageX + 10 + "px";
      tooltip.style.top = e.pageY + 10 + "px";
    });
  }
  
  // Start drag on downNode (mouse or touch)
    renderer.on("downNode", ({ node, event }) => {
      const originalButton = event?.original?.button;
      if (!isNativeTouchInteraction(event) && Number.isInteger(originalButton) && originalButton !== 0) {
        cancelDrag();
        return;
      }
      if (getTouchCount(event) > 1) {
        cancelDrag();
        return;
      }
      draggedNode = node;
      isDragging = true;
      hasMoved = false;
      dragStartPos = { x: event.x, y: event.y };
      cancelNodeLongPress();
      if (isNativeTouchInteraction(event)) {
        const position = getEventClientPosition(event);
        nodeLongPressTimer = setTimeout(() => {
          nodeLongPressTimer = null;
          suppressNodeClick = true;
          lastTouchNodeClick = { node: null, time: 0, source: null };
          cancelDrag();
          showNodeColorMenu(node, position.x, position.y);
          setTimeout(() => { suppressNodeClick = false; }, 800);
        }, 600);
      }
    });

  // During drag, move the node and detect “real” drag vs click
    renderer.on("moveBody", ({ event }) => {
      if (stageLongPressStart) {
        const position = getEventClientPosition(event);
        if (Math.hypot(position.x - stageLongPressStart.x, position.y - stageLongPressStart.y) > 10) {
          cancelStageLongPress();
        }
      }
      // If a second finger joins a node drag, hand the gesture back to Sigma's
      // camera immediately. In particular, do not prevent the pinch default.
      if (getTouchCount(event) > 1) {
        cancelDrag();
        return;
      }
      if (!isDragging || !draggedNode) return;

    const dx = event.x - dragStartPos.x,
          dy = event.y - dragStartPos.y;
    const dragTolerance = isNativeTouchInteraction(event) ? 12 : 5;
    if (!hasMoved && Math.hypot(dx, dy) > dragTolerance) {
      cancelNodeLongPress();
      hasMoved = true;
      graph.setNodeAttribute(draggedNode, "highlighted", true);
      if (!renderer.getCustomBBox()) {
        renderer.setCustomBBox(renderer.getBBox());
        dragOwnsCustomBBox = true;
      }
    }

      if (hasMoved) {
        const pos = renderer.viewportToGraph(event);
        graph.setNodeAttribute(draggedNode, "x", pos.x);
        graph.setNodeAttribute(draggedNode, "y", pos.y);
      }

    // prevent Sigma’s default camera drag
      event.preventSigmaDefault();
      event.original.preventDefault();
      event.original.stopPropagation();
    });

  // End drag (mouse-up or touch-end) — handle as click if no real drag
  const endDrag = ({ node }) => {
    cancelNodeLongPress();
    // clear highlighting
      if (draggedNode) {
        graph.removeNodeAttribute(draggedNode, "highlighted");
      }

    // Release Sigma's frozen normalization before opening details or starting
    // another layout. Only clear a BBox installed by this drag interaction.
    if (dragOwnsCustomBBox) {
      renderer.setCustomBBox(null);
      dragOwnsCustomBBox = false;
    }

    if (hasMoved) {
      suppressNodeClick = true;
      if (draggedNode && graph.hasNode(draggedNode)) {
        graph.setNodeAttribute(draggedNode, "manuallyPositioned", true);
      }
      // A manual drag is an explicit placement choice. Keep the node where it
      // was dropped; the user can still reorganize the whole graph with the
      // Apply Layout command.
      setTimeout(() => { suppressNodeClick = false; }, 0);
    }

    // reset state
    isDragging   = false;
    draggedNode  = null;
    hasMoved     = false;
  };

  renderer.on("upNode", endDrag);
  renderer.on("upStage", endDrag);

  if (interactionContainer.dataset.multiSelectionMenuInitialized !== "true") {
    interactionContainer.dataset.multiSelectionMenuInitialized = "true";
    document.addEventListener("pointerdown", event => {
      const menu = document.getElementById("graph-multi-selection-menu");
      if (menu && !menu.hidden && !menu.contains(event.target)) closeGraphMultiSelectionMenu();
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      closeGraphMultiSelectionMenu();
      if (multiSelectionEnabled) setMultiSelectionEnabled(false, { clear: true });
    });
  }
}

function setupSearch_old() {
  const searchInput = document.getElementById("search-input");
  const clearBtn = document.getElementById("clear-search");
  const panel = document.getElementById("side-panel");


  searchInput.addEventListener("input", e => {
    const query = e.target.value.toLowerCase();
    const panel = document.getElementById("side-panel");

    clearBtn.style.display = query ? "block" : "none";

    if (!query) {
      selectedNode = null;
      setNodePanelOpen(false);
      renderer.refresh();
      return;
    }

    const match = graph.nodes().find(n =>
      graph.getNodeAttribute(n, "label").toLowerCase().includes(query)
    );

    selectedNode = match || null;

    if (match) {
      //showNodePanel(match);
      //panel.style.display = "flex";
    } else {
      setNodePanelOpen(false);
    }

    renderer.refresh();
  });
  
  document.getElementById("search-icon").addEventListener("click", () => {
    const searchDiv = document.getElementById("searchdiv");
    const input = document.getElementById("search-input");
    const searchVisible = searchDiv.style.display === "block" ? false : true;
    searchDiv.style.display = searchVisible ? "none" : "block";
    input.style.display = searchVisible ? "none" : "block";
    if (searchVisible) input.focus();
  });
  

  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    selectedNode = null;
    syncNodeDirectionFilterControls();
    clearBtn.style.display = "none";
    setNodePanelOpen(false);
    renderer.refresh();
  });
}

function setupSearch() {
  const searchInput = document.getElementById("search-input");
  const clearBtn = document.getElementById("clear-search");
  const searchButton = document.getElementById("search-icon");

  // Renderer recovery can call setupSearch again. Keep a single set of DOM
  // listeners so one tap always produces exactly one visibility transition.
  if (!searchInput || !clearBtn || !searchButton || searchButton.dataset.searchInitialized === "true") return;
  searchButton.dataset.searchInitialized = "true";

  searchInput.addEventListener("input", e => {
    const query = e.target.value;
    clearBtn.style.display = query ? "block" : "none";
    if (graph && renderer) handleSearch(query);
  });

  searchButton.addEventListener("click", () => {
    const searchDiv = document.getElementById("searchdiv");
    const input = document.getElementById("search-input");
    const shouldShow = searchDiv.style.display !== "block";
    searchDiv.style.display = shouldShow ? "block" : "none";
    input.style.display = shouldShow ? "block" : "none";
    searchButton.setAttribute("aria-expanded", String(shouldShow));
    if (shouldShow) input.focus();
  });

  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    selectedNode = null;
    clearBtn.style.display = "none";
    setNodePanelOpen(false);
    if (graph && renderer) handleSearch("");
  });
}

function handleSearch(query) {
  const trimmed = query.trim();
  searchQuery = trimmed;

  if (!trimmed) {
    graph.forEachNode(n => {
      graph.removeNodeAttribute(n, "searchHidden");
    });
    graph.forEachEdge(e => {
      graph.removeEdgeAttribute(e, "searchHidden");
    });
    searchDirectlyMatchedNodes = new Set();
    rebuildVisibleGraphMetrics();
    refreshSelectedNodePanelIfOpen();
    refreshDatePlaybackFeedForCurrentRange();
    renderer.refresh();
    return;
  }

  let lowerQuery = trimmed.toLowerCase();
  const directlyMatchedNodes = new Set(); // ✅ Strictly matched
  const visibleNodes = new Set();         // ✅ For visibility
  const visibleEdges = new Set();

  // ✅ Step 1: find direct matches from edges
  let matchMode = "both"; // default legacy mode

  if (lowerQuery.startsWith("-")) {
    matchMode = "sender";
    lowerQuery = lowerQuery.slice(1);
  } else if (lowerQuery.startsWith("+")) {
    matchMode = "receiver";
    lowerQuery = lowerQuery.slice(1);
  }

  // Favorite labels live in localStorage rather than in graphology. Resolve
  // matching labels back to their node addresses so custom names participate
  // in search without changing the graph's canonical labels.
  const favoriteAddresses = new Set(
    getFavorites()
      .filter(favorite => String(favorite.label || "").toLowerCase().includes(lowerQuery))
      .map(favorite => String(favorite.address || "").toLowerCase())
      .filter(Boolean)
  );

  graph.forEachNode((node, attr) => {
    const nodeAddress = String(node || "").toLowerCase();
    const nodeFields = [node, attr.label, attr.name]
      .map(value => String(value || "").toLowerCase());

    if (favoriteAddresses.has(nodeAddress) || nodeFields.some(field => field.includes(lowerQuery))) {
      directlyMatchedNodes.add(node);
      visibleNodes.add(node);
    }
  });

  graph.forEachEdge((edge, attr) => {
      const source = graph.source(edge);
      const target = graph.target(edge);

    let senderMatched = false;
    let receiverMatched = false;

    const senderFields = [attr.sender_key, attr.sender_name]
      .map(v => (v || "").toLowerCase());

    const receiverFields = [attr.receiver_key, attr.receiver_name]
      .map(v => (v || "").toLowerCase());

    if (matchMode === "sender" || matchMode === "both") {
      senderMatched = senderFields.some(f => f.includes(lowerQuery));
    }

    if (matchMode === "receiver" || matchMode === "both") {
      receiverMatched = receiverFields.some(f => f.includes(lowerQuery));
    }

    if (senderMatched || receiverMatched) {
      if (senderMatched) directlyMatchedNodes.add(source);
      if (receiverMatched) directlyMatchedNodes.add(target);

      visibleEdges.add(edge);
      visibleNodes.add(source);
      visibleNodes.add(target);
      }
    });

  // ✅ Step 2: expand visibility to 1-hop neighbors
  directlyMatchedNodes.forEach(node => {
    graph.forEachNeighbor(node, neighbor => {
      visibleNodes.add(neighbor);
      graph.edges(node, neighbor).forEach(e => visibleEdges.add(e));
    });
  });

  // ✅ Step 3: update visibility attributes
  graph.forEachNode(n => {
    graph.setNodeAttribute(n, "searchHidden", !visibleNodes.has(n));
  });

  graph.forEachEdge(e => {
    graph.setEdgeAttribute(e, "searchHidden", !visibleEdges.has(e));
  });

  // Keep search highlighting inside the shared reducer so favorite labels,
  // touch selection and multi-selection retain their normal behavior.
  searchDirectlyMatchedNodes = directlyMatchedNodes;
  rebuildVisibleGraphMetrics();
  refreshSelectedNodePanelIfOpen();
  refreshDatePlaybackFeedForCurrentRange();
  renderer.refresh();
}




async function main(depth = 2, wipeGraph = true, chainOverride = null) {
  const panel = document.getElementById("side-panel");
  
  showLoader(); // ✅ show modal

  if (wipeGraph) {
    // Reducers close over the global `graph`. Keeping the previous Sigma
    // instance alive after replacing that object makes it resolve old edge ids
    // against the new graph while the asynchronous fetch is running.
    layoutController.stop({ message: "Graph changed" });
    adaptiveViewportManager?.setContext({ graph: null, renderer: null });
    if (renderer) {
      renderer.kill();
      renderer = null;
    }
    hoveredNode = null;
    selectedNode = null;
    resetMultiSelectionState();
  }

  totalSteps = 1;
  currentStep = 0;
  //visitedKeys.clear();

  // Rebuild the graph object BEFORE rendering
  if (wipeGraph || !graph) {
    graph = new Graph({ multi: true });
    window.initialPublicKey = "";
  }
  // Preserve the per-chain history when extending an existing graph. Clearing
  // it here made an incremental multichain fetch behave partly like a fresh
  // graph and allowed already-loaded networks to be treated as stale.
  if (wipeGraph) {
    visitedKeysByChain.clear();
    fetchProfilesByChain.clear();
    nodeFetchCoverageByChain.clear();
  }
  
  const fetchChain = chainOverride || selectedBlockchain;
  const fetchProfileSignature = getFetchProfileSignature(fetchChain, BASE_KEY, depth);
  await buildGraphRecursively(BASE_KEY, depth, 0, chainOverride, fetchProfileSignature);

  applyNodeSizesByDegree();
  //fruchtermanReingold(graph);

  // Only now, create the renderer
  const container = document.getElementById("sigma-container");
  
  if (wipeGraph || !renderer) {
    container.innerHTML = ""; // ✅ clears canvas and attached DOM elements
    tooltip.style.display = "none";
    setNodePanelOpen(false);
    hoveredNode = null;
    selectedNode = null;      
    resetMultiSelectionState();

    param = {
        zIndex: true,
        tapMoveTolerance: 16,
        labelColor: {
            color: isLightTheme() ? "#000" : "#9999ff"
        },
        defaultNodeType: "bordered",
        nodeProgramClasses: {
          bordered: NodeBorderProgram,
        },        
    }

    //renderer = new Sigma(graph, container);

    renderer = new Sigma(graph,container,param);
    syncAdaptiveViewportContext();
    bindSigmaRenderingRecovery();
    renderer.setSetting("defaultNodeBorderColor", "#fff");
    renderer.setSetting("defaultNodeBorderSize", 40);
    syncCameraControlsToRenderer();
    
  } else {
    syncAdaptiveViewportContext();
  }
 
 if (!wipeGraph)
  rebuildTransactionsByNeighbor();
 
  // Apply reducers and interactions
  setupReducers();
  setupInteractions();
  setupSearch();

  renderer.refresh();
  
  animateLayout(null, "initial");
  
  hideLoader(); // ✅ hide modal
  
  setTimeout(() => updateProgressBar(0, 1), 500); // clear bar after delay
  
  setupDateSlicer();  // 👈 à ajouter à la fin de main()
  
}




function exportJSON() {
  const json = {
    nodes: graph.nodes().map(n => {
      const attrs = graph.getNodeAttributes(n);

      // Convert Set to Array for export
      const exportedChains = Array.isArray(attrs.chains) ? attrs.chains : [attrs.chains];

      return {
        id: n,
        ...attrs,
        chains: exportedChains
      };
    }),
    edges: graph.edges().map(e => ({
      id: e,
      source: graph.source(e),
      target: graph.target(e),
      ...graph.getEdgeAttributes(e)
    }))
  };

  const blob = new Blob([JSON.stringify(json, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");

  const timestamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14); // YYYYMMDDHHMMSS
  const algorithm = document.getElementById("layout-algorithm")?.value || "unknown";
  const address = (BASE_KEY || "address").substring(0, 8);
  const filename = `${selectedBlockchain}-${algorithm}-${address}_${timestamp}.json`;

  a.href = url;
  a.download = filename;
  a.click();
}


function importJSON(file, mode="", iterations=500) {
  if (!graph || !renderer) {
    initRenderer();
  }

  hoveredNode = null;
  selectedNode = null;
  resetMultiSelectionState();

  const reader = new FileReader();
  const progressBar = document.getElementById("progress-bar");

  reader.onload = function (event) {
    try {
      const data = JSON.parse(event.target.result);

      if (!data.nodes || !data.edges) {
        alert("Invalid JSON format (missing 'nodes' or 'edges')");
        return;
      }

      layoutController.stop({ message: "Graph changed" });
      graph.clear();
      const total = data.nodes.length + data.edges.length;
      let current = 0;
      let importedCustomColors = false;
      updateProgressBar(current, total);

      data.nodes.forEach(n => {
        if (typeof n.chains === "string") {
          n.chains = [n.chains];
        }
        const persistedCustomColor = getPersistedNodeCustomColor(n.id);
        if (!n.customColor && persistedCustomColor) {
          n.customColor = persistedCustomColor;
          n.color = persistedCustomColor;
        }
        graph.addNode(n.id, n);
        if (n.customColor) {
          setPersistedNodeCustomColor(n.id, n.customColor, { save: false });
          importedCustomColors = true;
        }
        current++;
        updateProgressBar(current, total);
      });
      if (importedCustomColors) savePersistedNodeCustomColors();

      data.edges.forEach((e) => {
        if (e.timestamp) {
          e.timestamp = parseInt(e.timestamp); // 🛠️ Convert back to number
        }        
        graph.addEdgeWithKey(e.id, e.source, e.target, e);
        current++;
        updateProgressBar(current, total);
      });

      refreshNodeChainColors();
      applyNodeSizesByDegree();     // reuse your logic
      //fruchtermanReingold(graph);   // optional
      renderer.refresh();

      // Reset bar
      setTimeout(() => {
        progressBar.value = 0;
        document.getElementById("progress-text").textContent = "";
      }, 300);

      if (mode === "")
        alert("Graph imported successfully!");
      rebuildTransactionsByNeighbor();
      setupDateSlicer();    
      setupReducers();
      setupInteractions();
      setupSearch();
      renderer.refresh();
      animateLayout(iterations);
    } catch (e) {
      console.error("Failed to load graph JSON:", e);
      alert("Failed to load graph JSON. See console for details.");
    }
  };

  reader.readAsText(file);
}


function exportPNG() {
  const nodeCanvas = document.querySelector("canvas.sigma-nodes");
  if (!nodeCanvas) {
    console.error("❌ Node canvas (.sigma-nodes) not found");
    return;
  }

  // Use the DISPLAY size (CSS) for output
  const cssWidth = nodeCanvas.offsetWidth;
  const cssHeight = nodeCanvas.offsetHeight;

  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = cssWidth;
  exportCanvas.height = cssHeight;

  const ctx = exportCanvas.getContext("2d");

  // Optional black background
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  // Draw node canvas scaled from internal resolution to display size
  ctx.drawImage(
    nodeCanvas,
    0, 0, nodeCanvas.width, nodeCanvas.height, // source
    0, 0, cssWidth, cssHeight                  // destination (scaled)
  );

  // Export
  const link = document.createElement("a");
  link.download = "mina-nodes.png";
  link.href = exportCanvas.toDataURL("image/png");
  link.click();
}

async function demo() {
  const sampleFiles = [
    "sample1.json",
    "sample2.json",
    "sample3.json",
    "sample4.json",
  ];

  const randomFile = sampleFiles[Math.floor(Math.random() * sampleFiles.length)];

  try {
    const response = await fetch(`./sample/${randomFile}`);
    if (!response.ok) throw new Error(`Erreur chargement ${randomFile}`);

    const blob = await response.blob();
    const file = new File([blob], randomFile, { type: "application/json" });

    // Injecter les valeurs spécifiques du layout dans l'UI
    document.getElementById("layout-algorithm").value = "fr";
    document.getElementById("layout-iterations").value = 5000;
    document.getElementById("layout-gravity").value = 0.1;
    document.getElementById("layout-scale").value = 100;

    // Largeur/hauteur par défaut si non initialisées
    document.getElementById("layout-width").value = 2000;
    document.getElementById("layout-height").value = 2000;

    // Importer le graphe
    importJSON(file, "demo", 2000);

    // Lancer le layout avec petit délai (laisser le temps à importJSON de finir)
    const layoutBtn = document.getElementById("layout-toggle-btn");
    setTimeout(() => {
      //runLayoutInWorker();
      //layoutBtn.textContent = "Stop Layout";
      //isLayoutRunning = true;
      log_api_call("demo");
    }, 1200); // ajustable si import plus long
  } catch (error) {
    console.error("Erreur lors du chargement du fichier de démo :", error);
  }
}

// Save current layout parameters
function saveLayoutSettings(algorithm) {
  const settings = JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY)) || {};

  const inputIds = {
    fr: ["layout-iterations", "layout-width", "layout-height", "layout-gravity", "layout-scale"],
    fa: [
      "layout-iterations",
      "layout-width",
      "layout-height",
      "layout-gravity",
      "layout-scale",
      "layout-linlog",
      "layout-outbound",
      "layout-strong-gravity",
      "layout-prevent-overlap"
    ],
    spacious: ["layout-iterations", "layout-width", "layout-height", "layout-gravity", "layout-scale"],
    ord: ["layout-iterations", "layout-width", "layout-height", "layout-ewi", "layout-cooling", "layout-attraction", "layout-repulsion"]
  };

  settings[algorithm] = {};

  inputIds[algorithm].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    settings[algorithm][id] = el.type === "checkbox"
      ? el.checked
      : el.tagName === "SELECT"
        ? el.value
        : parseFloat(el.value);
  });

  localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(settings));
}

// Load layout parameters
function loadLayoutSettings(algorithm) {
  const settings = JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY));
  if (!settings || !settings[algorithm]) {
    if (algorithm === "spacious") {
      document.getElementById("layout-iterations").value = 800;
      document.getElementById("layout-width").value = 2400;
      document.getElementById("layout-height").value = 2400;
      document.getElementById("layout-gravity").value = 0.01;
      document.getElementById("layout-scale").value = 1000;
    }
    return;
  }

  Object.entries(settings[algorithm]).forEach(([id, val]) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.type === "checkbox") el.checked = val;
    else el.value = val;
  });
}

function getExplorerURL(type, value, blockchain) {
  const chain = blockchain?.toLowerCase?.();
  const configuredEvmExplorer = EVM_CHAIN_CONFIG[chain]?.explorer;
  if (configuredEvmExplorer) {
    const resource = type === "transaction" ? "tx" : type === "account" ? "address" : "block";
    return `${configuredEvmExplorer}/${resource}/${value}`;
  }
  const explorerMap = {
    mina: {
      block: (val) => `https://minascan.io/mainnet/block/${val}/txs`,
      transaction: (val) => `https://minascan.io/mainnet/tx/${val}/txInfo`,
      account: (val) => `https://minascan.io/mainnet/account/${val}`,
    },
    "mina-devnet": {
      block: (val) => `https://minascan.io/devnet/block/${val}/txs`,
      transaction: (val) => `https://minascan.io/devnet/tx/${val}/txInfo`,
      account: (val) => `https://minascan.io/devnet/account/${val}`,
    },
    ethereum: {
      block: (val) => `https://etherscan.io/block/${val}`,
      transaction: (val) => `https://etherscan.io/tx/${val}`,
      account: (val) => `https://etherscan.io/address/${val}`,
    },
    polygon: {
      block: (val) => `https://polygonscan.com/block/${val}`,
      transaction: (val) => `https://polygonscan.com/tx/${val}`,
      account: (val) => `https://polygonscan.com/address/${val}`,
    },
    bsc: {
      block: (val) => `https://bscscan.com/block/${val}`,
      transaction: (val) => `https://bscscan.com/tx/${val}`,
      account: (val) => `https://bscscan.com/address/${val}`,
    },    
    solana: {
      block: (val) => `https://solscan.io/block/${val}`,
      transaction: (val) => `https://solscan.io/tx/${val}`,
      account: (val) => `https://solscan.io/account/${val}`,
    },
    zksync: {
      block: (val) => `https://explorer.zksync.io/block/${val}`,
      transaction: (val) => `https://explorer.zksync.io/tx/${val}`,
      account: (val) => `https://explorer.zksync.io/address/${val}`,
    },
    optimism: {
      block: (val) => `https://optimistic.etherscan.io/block/${val}`,
      transaction: (val) => `https://optimistic.etherscan.io/tx/${val}`,
      account: (val) => `https://optimistic.etherscan.io/address/${val}`,
    },
    arbitrum: {
      block: (val) => `https://arbiscan.io/block/${val}`,
      transaction: (val) => `https://arbiscan.io/tx/${val}`,
      account: (val) => `https://arbiscan.io/address/${val}`,
    },
    cronos: {
      block: (val) => `https://cronoscan.com/block/${val}`,
      transaction: (val) => `https://cronoscan.com/tx/${val}`,
      account: (val) => `https://cronoscan.com/address/${val}`,
    },
    tezos: {
      block: (val) => `https://tzkt.io/${val}`,
      transaction: (val) => `https://tzkt.io/${val}`,
      account: (val) => `https://tzkt.io/${val}`,
    },
    starknet: {
      block: (val) => `https://voyager.online/block/${val}`,
      transaction: (val) => `https://voyager.online/tx/${val}`,
      account: (val) => `https://voyager.online/contract/${val}`,
    },
    base: {
      block: (val) => `https://basescan.org/block/${val}`,
      transaction: (val) => `https://basescan.org/tx/${val}`,
      account: (val) => `https://basescan.org/address/${val}`,
    },
    bitcoin: {
      block: (val) => `https://mempool.space/block/${val}`,
      transaction: (val) => `https://mempool.space/tx/${val}`,
      account: (val) => val === window.BitcoinAdapter?.COINBASE_NODE ? "#" : `https://mempool.space/address/${val}`,
    },
  };

  const explorer = explorerMap[chain]?.[type];
  return typeof explorer === "function" ? explorer(value) : "#";
}

function getExplorerChainLabel(chain) {
  const evmLabel = EVM_CHAIN_CONFIG[String(chain || "").toLowerCase()]?.label;
  if (evmLabel) return evmLabel;
  const labels = {
    mina: "Mina", "mina-devnet": "Mina Devnet", ethereum: "Ethereum", polygon: "Polygon", bsc: "BNB Smart Chain",
    solana: "Solana", zksync: "zkSync Era", optimism: "Optimism", arbitrum: "Arbitrum",
    cronos: "Cronos", tezos: "Tezos", starknet: "Starknet", base: "Base", bitcoin: "Bitcoin"
  };
  return labels[String(chain || "").toLowerCase()] || capitalize(String(chain || ""));
}

function getNodeExplorerChains(node, data = graph.getNodeAttributes(node)) {
  const fetchedChains = getNodeChains(node, data);
  if (!fetchedChains.length) return [];
  const dominantChain = getDominantNodeChain(node, data);
  return [...new Set([dominantChain, ...fetchedChains])]
    .filter(chain => getExplorerURL("account", node, chain) !== "#")
    .sort((left, right) => left === dominantChain ? -1 : right === dominantChain ? 1 : left.localeCompare(right));
}

function renderNodeExplorerTitle(node, data) {
  const chains = getNodeExplorerChains(node, data);
  if (!chains.length) return `<span class="node-title-label">${data.label}</span>`;
  if (chains.length === 1) {
    const chain = chains[0];
    return `<a class="node-explorer-link" href="${getExplorerURL("account", node, chain)}" target="_blank"
      rel="noopener noreferrer" title="Open in ${getExplorerChainLabel(chain)}">${data.label}</a>`;
  }
  return `<details class="node-explorer-selector">
    <summary title="Choose a blockchain explorer">${data.label}<span aria-hidden="true">▾</span></summary>
    <div class="node-explorer-options" role="menu">
      ${chains.map(chain => `<a href="${getExplorerURL("account", node, chain)}" target="_blank" rel="noopener noreferrer"
        role="menuitem"><img class="node-explorer-chain-icon node-explorer-chain-icon--${chain}"
        src="${getChainIconPath(chain)}" alt="">${getExplorerChainLabel(chain)}</a>`).join("")}
    </div>
  </details>`;
}

function initializeNodeExplorerMenuDismissal() {
  if (document.documentElement.dataset.nodeExplorerDismissalInitialized === "true") return;
  document.documentElement.dataset.nodeExplorerDismissalInitialized = "true";
  document.addEventListener("pointerdown", event => {
    document.querySelectorAll(".node-explorer-selector[open]").forEach(menu => {
      if (!menu.contains(event.target)) menu.removeAttribute("open");
    });
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    document.querySelectorAll(".node-explorer-selector[open]").forEach(menu => menu.removeAttribute("open"));
  });
}

function getChainIconPath(chain) {
  if (chain === "mina-devnet") return "img/mina.png";
  if (["bitcoin", "avalanche", "linea", "scroll"].includes(chain)) return `img/${chain}.svg`;
  return `img/${chain}.png`;
}

function getCompatibleChainsForNode(node) {
  const isEvmAddress = /^0x[a-fA-F0-9]{40}$/.test(node);
  const isTezosAddress = /^(tz[1-3]|KT1)[a-zA-Z0-9]{33}$/.test(node);
  const isMinaAddress = /^B62[a-zA-Z0-9]{52}$/.test(node);
  const isBitcoinAddress = window.BitcoinAdapter?.isBitcoinAddress(node) === true;
  const isSolanaAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(node) &&
    !isTezosAddress && !isMinaAddress && !isEvmAddress && !isBitcoinAddress;

  if (isBitcoinAddress) return ["bitcoin"];
  if (isMinaAddress) return ["mina", "mina-devnet"];
  if (isTezosAddress) return ["tezos"];
  if (isSolanaAddress) return ["solana"];
  if (isEvmAddress) return EVM_CHAINS;
  return [];
}

function areAllCompatibleNetworksFetched(node) {
  const compatibleChains = getCompatibleChainsForNode(node);
  if (compatibleChains.length === 0) return false;
  return compatibleChains.every(chain => {
    const normalizedNode = normalizeAddressForChain(node, chain);
    return visitedKeysByChain.get(chain)?.has(normalizedNode) === true;
  });
}

function drawNodeLabelWithFetchStatus(context, data, settings) {
  if (!data.label) return;
  const hasFetchStatus = data.label.startsWith("✓ ");
  const label = hasFetchStatus ? data.label.slice(2) : data.label;
  const size = settings.labelSize;
  const color = settings.labelColor.attribute
    ? data[settings.labelColor.attribute] || settings.labelColor.color || "#000"
    : settings.labelColor.color;
  const startX = data.x + data.size + 3;
  let textX = startX;

  context.save();
  context.fillStyle = color;
  context.strokeStyle = color;
  context.font = `${settings.labelWeight} ${size}px ${settings.labelFont}`;

  if (hasFetchStatus) {
    const radius = Math.max(5, size * 0.32);
    const centerX = startX + radius;
    const centerY = data.y;
    context.strokeStyle = isLightTheme() ? "#000" : "#fff";
    context.lineWidth = Math.max(1.4, size * 0.1);
    context.beginPath();
    context.arc(centerX, centerY, radius, 0, Math.PI * 2);
    context.stroke();
    context.beginPath();
    context.moveTo(centerX - radius * 0.48, centerY);
    context.lineTo(centerX - radius * 0.1, centerY + radius * 0.38);
    context.lineTo(centerX + radius * 0.55, centerY - radius * 0.42);
    context.stroke();
    textX = startX + radius * 2 + 4;
  }

  context.fillStyle = color;
  context.fillText(label, textX, data.y + size / 3);
  context.restore();
}

function updateStartKeyPlaceholder(chain) {
  const input = document.getElementById("param-base-key");
  if (!input) return;
  input.placeholder = chain === "bitcoin"
    ? "Bitcoin address or 64-character transaction hash"
    : "Starting wallet address to explore";
}

function saveApiToken(chain, token) {
  const tokens = JSON.parse(localStorage.getItem("apiTokens") || "{}");
  tokens[chain] = token;
  localStorage.setItem("apiTokens", JSON.stringify(tokens));
}

function getApiToken(chain) {
  const tokens = JSON.parse(localStorage.getItem("apiTokens") || "{}");
  return tokens[chain] || "";
}

function clearApiToken(chain) {
  const tokens = JSON.parse(localStorage.getItem("apiTokens") || "{}");
  delete tokens[chain];
  localStorage.setItem("apiTokens", JSON.stringify(tokens));
}

function loadFetchParams() {
  const storedDepth = localStorage.getItem("param-depth");
  const storedLimit = localStorage.getItem("param-limit");
  const storedFirstLimit = localStorage.getItem("param-first-iteration");
  const storedStartDate = localStorage.getItem("param-start-date");
  const storedEndDate = localStorage.getItem("param-end-date");

  if (storedDepth !== null) document.getElementById("param-depth").value = storedDepth;
  if (storedLimit !== null) document.getElementById("param-limit").value = storedLimit;
  if (storedFirstLimit !== null) document.getElementById("param-first-iteration").value = storedFirstLimit;
  if (storedStartDate !== null) document.getElementById("param-start-date").value = storedStartDate;
  if (storedEndDate !== null) document.getElementById("param-end-date").value = storedEndDate;
  syncFetchDateRangeFromInputs();
}

function setupFetchParamListeners() {
  const refreshNodeFetchAvailability = () => {
    if (selectedNode && graph?.hasNode(selectedNode)) showNodePanel(selectedNode, false);
  };
  document.getElementById("param-depth").addEventListener("input", e => {
    localStorage.setItem("param-depth", e.target.value);
  });
  document.getElementById("param-limit").addEventListener("input", e => {
    localStorage.setItem("param-limit", e.target.value);
  });
  document.getElementById("param-first-iteration").addEventListener("input", e => {
    localStorage.setItem("param-first-iteration", e.target.value);
    refreshNodeFetchAvailability();
  });
  document.getElementById("param-start-date").addEventListener("input", e => {
    localStorage.setItem("param-start-date", e.target.value);
    syncFetchDateRangeFromInputs();
    refreshNodeFetchAvailability();
  });
  document.getElementById("param-end-date").addEventListener("input", e => {
    localStorage.setItem("param-end-date", e.target.value);
    syncFetchDateRangeFromInputs();
    refreshNodeFetchAvailability();
  });
  document.querySelectorAll(".fetch-date-clear").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      const input = document.getElementById(button.dataset.dateInput);
      if (!input) return;
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus({ preventScroll: true });
    });
  });
}

function loadStartKeyForBlockchain(blockchain) {
  const savedKey = localStorage.getItem(`start-key-${blockchain}`);
  if (savedKey) {
    document.getElementById("param-base-key").value = savedKey;
    BASE_KEY = savedKey;
  }
}

function updateDateFilterTheme(isLight = currentTheme === "light") {
  if (!histogramChart) return;
  const textColor = isLight ? "#263238" : "#f1f5f7";
  const gridColor = isLight ? "rgba(38, 50, 56, 0.18)" : "rgba(255, 255, 255, 0.18)";
  [histogramChart.options.scales.x, histogramChart.options.scales.y].forEach(scale => {
    scale.ticks = { ...scale.ticks, color: textColor };
    scale.grid = { ...scale.grid, color: gridColor };
    scale.border = { ...scale.border, color: gridColor };
    scale.title = { ...scale.title, color: textColor };
  });
  histogramChart.update("none");
}

function updateSlicerView() {
  const slicerContainer = document.getElementById("date-slicer-container");
  const slicerInner = document.getElementById("slicer-container");
  const chartCanvas = document.getElementById("slicer-chart");
  const labels = slicerContainer.querySelectorAll("#slicer-start-label, #slicer-end-label");
  const slider = document.getElementById("slicer-range");
  const isMobile = window.innerWidth <= 768;

  if (isMobile) {
    document.body.classList.add("mobile-mode");

    if (chartCanvas) {
      chartCanvas.style.display = "none";
      chartCanvas.style.height = "0";
    }

    if (slicerInner) {
      slicerInner.style.height = "auto";
    }

    if (slicerContainer) {
      // 🧹 Clear any stale inline height or display
      slicerContainer.style.removeProperty("height");
      slicerContainer.style.removeProperty("display");

      // ✅ Force mobile layout re-apply
      slicerContainer.style.height = "auto";
      slicerContainer.style.display = "block";
    }
    labels.forEach(label => label.style.display = "inline-block");
  } else {
    document.body.classList.remove("mobile-mode");

    if (chartCanvas) {
      chartCanvas.style.display = "block";
      chartCanvas.style.height = "150px";
    }

    if (slicerInner) {
      slicerInner.style.height = "140px";
    }

    labels.forEach(label => label.style.display = "inline-block");

    slicerContainer.style.display = "block";
    slicerContainer.style.height = "auto";
  }

  // Slider refresh or rebuild
  if (slider && slider.noUiSlider) {
    try {
      slider.noUiSlider.refresh?.(); // Optional chaining for non-standard APIs
    } catch (err) {
      console.warn("⚠️ noUiSlider.refresh failed, reinitializing...");

      try {
        if (!Array.isArray(allTimestamps) || allTimestamps.length < 2) {
          console.error("❌ allTimestamps are invalid, cannot rebuild slider.");
          slicerContainer.style.display = "none";
          return;
        }

        const values = slider.noUiSlider.get();
        const min = allTimestamps[0];
        const max = allTimestamps[allTimestamps.length - 1];

        slider.noUiSlider.destroy();
        slider.innerHTML = "";

        setTimeout(() => {
          noUiSlider.create(slider, {
            start: values.map(v => parseInt(v)),
            connect: true,
            range: { min, max },
            step: datePlaybackAdvancedEnabled ? getDatePlaybackStepMilliseconds() : DAY_IN_MILLISECONDS,
            format: {
              to: value => Math.round(value),
              from: Number
            }
          });

          //console.log("✅ noUiSlider reinitialized");

          slider.noUiSlider.on("update", function (values) {
            currentRange = values.map(v => parseInt(v));
            applyDateFilter();
          });
          slider.noUiSlider.on("end", function (values) {
            if (!updatingRangeFromWindowShift) {
              const releasedRange = values.map(v => parseInt(v));
              configureDateWindowShiftControl(releasedRange);
              refreshDateHistogramScale(releasedRange);
            }
          });
          configureDateWindowShiftControl(values.map(v => parseInt(v)));

          applyDateFilter();
        }, 50);
      } catch (e2) {
        console.error("🔥 Rebuild of noUiSlider failed:", e2);
      }
    }
  }
  
  // 🔒 Prevent re-showing slicer if fullscreen is active
  if (isFullscreen && !fullscreenUiVisible && slicerContainer) {
    slicerContainer.style.display = "none";
    return;
  }
}

async function connectAuroAndSend() {
  const email = document.getElementById("minataur-email").value.trim();
  if (!email || !email.includes("@")) {
    alert("Merci d'entrer un email valide");
    return;
  }

  if (!window.mina) {
    alert("Auro Wallet n'est pas détecté. Installez-le depuis https://www.aurowallet.com/");
    return;
  }

  try {
    const accounts = await window.mina.requestAccounts();
    const publicKey = accounts[0];
    console.log("Wallet connecté :", publicKey);

    // Construction transaction
    const { hash } = await window.mina.sendPayment({
      to: MINATAUR_API_ADDRESS,
      amount: "1.0",
      fee: "0.01",
      memo: email
    });

    alert("Transaction envoyée ! Hash : " + hash + "\nVotre token arrivera bientôt par email.");

    // Fold the section after success
    const tokenSection = document.getElementById("minataur-token-section");
    const arrow = document.getElementById("toggle-token-arrow");
    tokenSection.style.display = "none";
    if (arrow) arrow.textContent = "▸";
  } catch (err) {
    console.error("Erreur avec Auro :", err);
    alert("Erreur lors de l'envoi : " + err.message);
  }
}

function adjustSidebarState() {
  if (isFullscreen) {
    setLeftSidebarOpen(fullscreenUiSidebarRequested);
  } else if (window.innerWidth >= 769) {
    const savedState = localStorage.getItem(SIDEBAR_STATE_STORAGE_KEY);
    setLeftSidebarOpen(savedState !== "false");
  }
  // On mobile, preserve the current state. Focusing or leaving an input opens
  // and closes the virtual keyboard, which resizes the visual viewport; that
  // resize must never be interpreted as a request to close the sidebar.

  if (isFullscreen && slicer) {
    slicer.style.removeProperty("display");
  }

  updateLegendOffset(); // 👈 met aussi à jour la légende
}

async function sendDonation() {
  const params = new URLSearchParams(window.location.search);
  const debug = params.get("debug");  
  //if (debug === "1")
  //  alert ("in sendDonation");
  const amount = parseFloat(document.getElementById("donation-amount").value);
  if (!amount || amount <= 0) {
    //alert("Please enter a valid donation amount (at least 0.1 MINA).");
    showStatus("Please enter a valid donation amount (at least 0.1 MINA).", 'error');
    return;
  }

  try {
    const injectedProvider = auroProvider || window.mina;
    const provider = window.MinagraphWallets
      ? await window.MinagraphWallets.getMinaProvider(injectedProvider)
      : injectedProvider;
    if (!provider) {
      showStatus(
        "Auro Wallet not detected. Please install it from https://www.aurowallet.com/",
        "error"
      );
      return;
    }

    const accounts = await provider.requestAccounts();
    const sender = accounts[0];
    //showStatus(`Donating from: ${sender.slice(0,6) + "..." + sender.slice(-6)}`, 'info');
    showStatus(`Donating from: ${sender}`, 'info');
    console.log("Donating from:", sender);

    const { hash } = await provider.sendPayment({
      to: DONATION_ADDRESS,
      amount: amount.toString(),
      fee: "0.01",
      memo: "Thanks for Mina Graph!"
    });

    //alert("Thanks for your donation! Tx hash: " + hash);
    showStatus("Thank you for you donation !", 'info');
  } catch (err) {
    console.error("Donation error:", err);
    //alert("Error while sending donation: " + err.message);
    showStatus(`Donation error: ${err.message}`, 'error');
  }
}

/*async function sendEVMDonation() {
  const amount = parseFloat(document.getElementById("donation-amount-evm").value);
  const token = document.getElementById("donation-token").value;
  if (!amount || amount <= 0) return alert("Enter a valid amount.");

  let provider;
  let ethersProvider;
  let signer;
  let chainId;
  let chain;

  try {
    if (window.ethereum && window.ethereum.isMetaMask) {
      // ✅ MetaMask or injected provider
    provider = window.ethereum;
    await provider.request({ method: 'eth_requestAccounts' });
      ethersProvider = new ethers.BrowserProvider(provider);
    } else if (window.WalletConnectEthereumProvider?.default) {
      // ✅ WalletConnect (even with no wallet installed, shows QR modal)
      const WalletConnectProvider = window.WalletConnectEthereumProvider.default;

      provider = await WalletConnectProvider.init({
        projectId: WALLETCONNECT_PROJECT_ID,
        chains: [1, 56, 137],
        showQrModal: true
    });

      await provider.connect(); // Instead of enable() to trigger QR modal
      ethersProvider = new ethers.BrowserProvider(provider);
    } else {
      // ❌ Neither MetaMask nor WalletConnect available
      alert("WalletConnect is not loaded. Please check your script import.");
      return;
  }

    signer = await ethersProvider.getSigner();
    chainId = (await ethersProvider.getNetwork()).chainId;
    chain = CHAIN_NAMES[Number(chainId)];

    if (!chain) return alert("Unsupported chain");

    if (token === "native") {
      const tx = await signer.sendTransaction({
        to: EVM_DONATION_ADDRESS,
        value: ethers.parseEther(amount.toString())
      });
      alert(`Thanks! TX hash: ${tx.hash}`);
    } else {
      const tokenAddr = ERC20_ADDRESSES[token][chain];
      if (!tokenAddr) return alert("Unsupported token for this chain");

      const contract = new ethers.Contract(tokenAddr, ERC20_ABI, signer);
      const decimals = await contract.decimals();
      const value = ethers.parseUnits(amount.toString(), decimals);

      const tx = await contract.transfer(EVM_DONATION_ADDRESS, value);
      alert(`Thanks for your donation! TX hash: ${tx.hash}`);
    }
  } catch (err) {
    console.error(err);
    alert("Error: " + (err.message || err));
  }

  // Optional disconnect
  if (provider?.disconnect) {
    try {
      await provider.disconnect();
    } catch (e) {
      console.warn("WalletConnect disconnect failed:", e);
}
  }
}*/

async function toggleFullscreen(forceExit = false) {
  const nativeFullscreenActive = Boolean(document.fullscreenElement);
  const shouldExit = forceExit || isFullscreen || nativeFullscreenActive;

  if (shouldExit) {
    if (nativeFullscreenActive && document.exitFullscreen) {
      try {
        await document.exitFullscreen();
      } catch (error) {
        console.warn("Could not exit native fullscreen:", error);
      }
    }
    setFullscreenMode(Boolean(document.fullscreenElement));
    return;
  }

  if (document.documentElement.requestFullscreen) {
    try {
      // navigationUI is a hint to Chromium to hide its remaining browser UI.
      await document.documentElement.requestFullscreen({ navigationUI: "hide" });
      setFullscreenMode(true);
      return;
    } catch (error) {
      // Keep the existing in-page mode as a graceful fallback (unsupported
      // browser, denied permission, or non-user-initiated keyboard shortcut).
      console.warn("Native fullscreen unavailable; using in-page mode:", error);
    }
  }

  setFullscreenMode(true);
}

function getGraphShareUrl() {
  const url = new URL(window.location.origin + window.location.pathname);
  const values = {
    chain: document.getElementById("blockchain-select")?.value,
    address: document.getElementById("param-base-key")?.value.trim(),
    firstiterationlimit: document.getElementById("param-first-iteration")?.value,
    iterationlimit: document.getElementById("param-limit")?.value,
    depth: document.getElementById("param-depth")?.value,
    startdate: document.getElementById("param-start-date")?.value,
    enddate: document.getElementById("param-end-date")?.value,
    layout: document.getElementById("layout-algorithm")?.value,
    layoutscope: document.getElementById("layout-scope")?.value,
    iterations: document.getElementById("layout-iterations")?.value,
    width: document.getElementById("layout-width")?.value,
    height: document.getElementById("layout-height")?.value,
    gravity: document.getElementById("layout-gravity")?.value,
    scale: document.getElementById("layout-scale")?.value,
    labels: document.getElementById("toggle-labels")?.checked ? "1" : "0",
    directions: document.getElementById("toggle-edge-directions")?.checked ? "1" : "0",
    linlog: document.getElementById("layout-linlog")?.checked ? "1" : "0",
    outbound: document.getElementById("layout-outbound")?.checked ? "1" : "0",
    stronggravity: document.getElementById("layout-strong-gravity")?.checked ? "1" : "0",
    preventoverlap: document.getElementById("layout-prevent-overlap")?.checked ? "1" : "0",
    ewi: document.getElementById("layout-ewi")?.value,
    cooling: document.getElementById("layout-cooling")?.value,
    attraction: document.getElementById("layout-attraction")?.value,
    repulsion: document.getElementById("layout-repulsion")?.value
  };

  Object.entries(values).forEach(([name, value]) => {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(name, value);
  });
  return url.toString();
}

function setGraphShareStatus(message, isError = false) {
  const status = document.getElementById("graph-share-status");
  if (!status) return;
  status.textContent = message;
  status.style.color = isError ? "#ff8a80" : "#70d68b";
}

async function writeGraphLinkToClipboard(url) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(url);
    return;
  }
  const input = document.createElement("textarea");
  input.value = url;
  input.setAttribute("readonly", "");
  input.style.position = "fixed";
  input.style.opacity = "0";
  document.body.appendChild(input);
  input.select();
  const copied = document.execCommand("copy");
  input.remove();
  if (!copied) throw new Error("Clipboard unavailable");
}

async function copyGraphLink() {
  const url = getGraphShareUrl();
  if (!new URL(url).searchParams.get("address")) {
    setGraphShareStatus("Choose a start node before copying the link.", true);
    return;
  }
  try {
    await writeGraphLinkToClipboard(url);
    setGraphShareStatus("Graph link copied.");
  } catch (error) {
    console.error("Could not copy graph link:", error);
    setGraphShareStatus("Unable to copy the graph link.", true);
  }
}

async function shareGraphLink() {
  const url = getGraphShareUrl();
  if (!new URL(url).searchParams.get("address")) {
    setGraphShareStatus("Choose a start node before sharing the graph.", true);
    return;
  }

  if (!navigator.share) {
    await copyGraphLink();
    return;
  }

  try {
    await navigator.share({
      title: "Minagraph",
      text: "Open this blockchain graph in Minagraph.",
      url
    });
    setGraphShareStatus("Graph link shared.");
  } catch (error) {
    if (error?.name !== "AbortError") {
      console.error("Could not share graph link:", error);
      setGraphShareStatus("Sharing failed. You can still copy the link.", true);
    }
  }
}

function applySharedLayoutParams(shared) {
  const setValue = (id, value) => {
    if (value === null || value === undefined || value === "") return;
    const element = document.getElementById(id);
    if (element) element.value = value;
  };
  const setChecked = (id, value) => {
    if (value === null || value === undefined) return;
    const element = document.getElementById(id);
    if (element) element.checked = value === "1" || value === "true";
  };

  if (shared.algorithm && ["fr", "fa", "spacious", "ord"].includes(shared.algorithm)) {
    setValue("layout-algorithm", shared.algorithm);
    document.getElementById("layout-algorithm")?.dispatchEvent(new Event("change"));
  }
  if (["all", "visible"].includes(shared.scope)) setValue("layout-scope", shared.scope);
  setValue("layout-iterations", shared.iterations);
  setValue("layout-width", shared.width);
  setValue("layout-height", shared.height);
  setValue("layout-gravity", shared.gravity);
  setValue("layout-scale", shared.scale);
  setValue("layout-ewi", shared.edgeWeightInfluence);
  setValue("layout-cooling", shared.cooling);
  setValue("layout-attraction", shared.attraction);
  setValue("layout-repulsion", shared.repulsion);
  setChecked("toggle-labels", shared.labels);
  setChecked("toggle-edge-directions", shared.directions);
  setChecked("layout-linlog", shared.linlog);
  setChecked("layout-outbound", shared.outbound);
  setChecked("layout-strong-gravity", shared.strongGravity);
  setChecked("layout-prevent-overlap", shared.preventOverlap);
  showAllLabels = document.getElementById("toggle-labels")?.checked !== false;
  showEdgeDirections = document.getElementById("toggle-edge-directions")?.checked !== false;
}

function setFullscreenMode(active) {
  isFullscreen = active;
  const legend = document.getElementById("legend");
  const menu = document.getElementById("menu-toggle");
  const fillColor = currentTheme === "dark" ? "white" : "black"  
  const exitfillColor = currentTheme === "dark" ? "black" : "white"  

  if (isFullscreen) {
    sidebar.style.removeProperty("display");
    controls.style.removeProperty("display");
    slicer.style.removeProperty("display");
    appContainer.classList.remove("sidebar-open"); // 👈 remove margin
    //sidebar.classList.remove("open"); // 👈 remove margin
    fullscreenBtn.title = "Exit Full Screen (F)";
    fullscreenBtn.setAttribute("aria-label", "Exit Full Screen");
    exitFullscreenBtn.style.background = exitfillColor;
    exitFullscreenBtn.style.color = fillColor;
    exitFullscreenBtn.style.display = "block";
    document.body.classList.add("fullscreen-mode");
    legend.style.left = "50px";
    legend.style.display="none";
    menu.style.removeProperty("display");
    setFullscreenUiVisible(false);
  } else {
    fullscreenUiVisible = false;
    document.body.classList.remove("fullscreen-ui-visible");
    sidebar.style.display = "block";
    controls.style.display = "flex";
    slicer.style.display = "block";
    setFilterPanelVisible(isFilterPanelVisible, { persist: false });
    legend.style.top = "70px";
    menu.style.display="block"

    // 👇 Only add sidebar-open on desktop
    if (window.innerWidth >= 769 && sidebar.classList.contains("open")) {
      appContainer.classList.add("sidebar-open");
      legend.style.left = `${sidebar.getBoundingClientRect().width + 50}px`; // sidebar + margin
    } else { 
      appContainer.classList.remove("sidebar-open");
      legend.style.left = "50px";
    }

    fullscreenBtn.title = "Full Screen (F)";
    fullscreenBtn.setAttribute("aria-label", "Full Screen");
    exitFullscreenBtn.style.display = "none";
    document.body.classList.remove("fullscreen-mode");
    updateLegendOffset(); // 👈 and here too
  }

  // Chromium updates the visual viewport asynchronously when Android system
  // bars are hidden or restored. Resize Sigma after that transition so its
  // canvases use the newly available area instead of retaining the old inset.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (renderer?.resize) renderer.resize();
      window.dispatchEvent(new Event("resize"));
    });
  });
}

function setFullscreenUiVisible(visible, { openSidebar = true } = {}) {
  if (!isFullscreen) return;
  fullscreenUiVisible = Boolean(visible);
  fullscreenUiSidebarRequested = fullscreenUiVisible && Boolean(openSidebar);
  document.body.classList.toggle("fullscreen-ui-visible", fullscreenUiVisible);
  setLeftSidebarOpen(fullscreenUiSidebarRequested, { persist: false });
  const backdrop = document.getElementById("sidebar-backdrop");
  if (backdrop && fullscreenUiVisible) {
    // Keep the graph, command bar and date slicer directly interactive while
    // the fullscreen controls are temporarily revealed.
    backdrop.hidden = true;
    backdrop.classList.remove("visible");
  }
  controls?.style.removeProperty("display");
  slicer?.style.removeProperty("display");
  // Fullscreen keeps the preference, but only renders the filter window while
  // the temporary interface is visible. This also hides it again with the
  // toolbar when S or a graph click dismisses the fullscreen UI.
  setFilterPanelVisible(isFilterPanelVisible, { persist: false });
  if (fullscreenUiVisible) {
    updateSlicerView();
    slicer?.style.removeProperty("display");
  }
  scheduleRotateSliderPosition();
  requestAnimationFrame(() => renderer?.resize?.());
}

function setupDateSlicer() {
  if (!graph || !graph.edges) return;

  pauseDatePlayback("Paused — graph data changed");
  clearDatePlaybackFocus({ refresh: false });
  const playbackList = document.getElementById("date-playback-feed-list");
  if (playbackList) playbackList.replaceChildren();
  datePlaybackVisibleEdges = new Set();

  const timestamps = graph.edges()
    .map(id => getTransactionTimestampMs(graph.getEdgeAttributes(id)))
    .filter(timestamp => timestamp !== null)
    .sort((a, b) => a - b);

  if (!timestamps.length) {
    allTimestamps = [];
    currentRange = [0, 0];
    dateHistogramBins = [];
    return;
  }

  allTimestamps = timestamps;

  const minTimestamp = Math.min(...timestamps);
  const maxTimestamp = Math.max(...timestamps);
  currentRange = [minTimestamp, maxTimestamp];
  const histogramScale = buildDateHistogramScale(timestamps, minTimestamp, maxTimestamp);
  dateHistogramBins = histogramScale.bins;

  const ctx = document.getElementById("slicer-chart").getContext("2d");
  if (histogramChart) histogramChart.destroy();

  Chart.defaults.font.family = "'Coda', sans-serif";

  histogramChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: histogramScale.labels,
      datasets: [{
        label: 'Tx Count',
        data: histogramScale.counts,
        backgroundColor: histogramScale.counts.map(() => '#4fc3f7')
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (tooltipItems) => {
              const index = tooltipItems[0].dataIndex;
              const bin = dateHistogramBins[index];
              if (!bin) return '';
              const startDate = new Date(bin.start);
              const endDate = new Date(bin.end);
              return `${startDate.toLocaleString()} – ${endDate.toLocaleString()}`;
            }
          }
        }
      },
      scales: {
        x: {
          offset: false,
          ticks: {
            autoSkip: true,
            maxTicksLimit: 6,
            autoSkipPadding: 6,
            maxRotation: 0,
            minRotation: 0,
            font: { size: 8 }
          }
        },
        y: {
          beginAtZero: true,
          title: {
            display: true,
            text: 'Count'
          }
        }
      }
    }
  });
  updateDateFilterTheme();

  // Create noUiSlider range control
  const slider = document.getElementById("slicer-range");
  slider.innerHTML = ""; // Clear any previous

  // 💥 Prevent re-initialization
  if (slider.noUiSlider) {
    slider.noUiSlider.destroy();
  }

  noUiSlider.create(slider, {
    start: [minTimestamp, maxTimestamp],
    connect: true,
    range: {
      min: minTimestamp,
      max: maxTimestamp > minTimestamp
        ? maxTimestamp
        : minTimestamp + (datePlaybackAdvancedEnabled ? getDatePlaybackStepMilliseconds() : DAY_IN_MILLISECONDS)
    },
    step: 1000, // advanced playback can move with one-second precision
    tooltips: [false, false], // start with no tooltip
    format: {
      to: value => Math.round(value),
      from: Number
    }
  });

  const handles = slider.querySelectorAll('.noUi-handle');

  // On drag start: add tooltip divs
  slider.noUiSlider.on("start", () => {
    clearDatePlaybackFocus();
    resetDatePlaybackFeed("Move the range, then start playback");
    handles.forEach((handle, i) => {
      if (!handle.querySelector('.tooltip')) {
        const tooltip = document.createElement('div');
        tooltip.className = 'tooltip';
        tooltip.style.position = 'absolute';
        tooltip.style.top = '-28px';
        tooltip.style.left = '50%';
        tooltip.style.transform = 'translateX(-50%)';
        tooltip.style.background = '#000';
        tooltip.style.color = '#fff';
        tooltip.style.padding = '2px 6px';
        tooltip.style.borderRadius = '4px';
        tooltip.style.fontSize = '11px';
        tooltip.style.whiteSpace = 'nowrap';
        tooltip.style.pointerEvents = 'none';
        tooltip.style.opacity = '0.9';
        handle.appendChild(tooltip);
      }
    });
  });

  // On slide: update tooltip content
  slider.noUiSlider.on("slide", (values) => {
    handles.forEach((handle, i) => {
      const tooltip = handle.querySelector('.tooltip');
      if (tooltip) {
        tooltip.textContent = formatDatePlaybackSliderValue(+values[i]);
      }
    });
  });

  // On end: remove tooltips
  slider.noUiSlider.on("end", () => {
    handles.forEach(handle => {
      const tooltip = handle.querySelector('.tooltip');
      if (tooltip) tooltip.remove();
    });
    if (!updatingRangeFromWindowShift) {
      const releasedRange = slider.noUiSlider.get().map(v => parseInt(v));
      configureDateWindowShiftControl(releasedRange);
      refreshDateHistogramScale(releasedRange);
    }
  });

  // Update range filter
  slider.noUiSlider.on("update", function (values) {
    currentRange = values.map(v => parseInt(v));
    updateDatePlaybackBoundaryButtons();
    applyDateFilter(); // filter the graph dynamically
  });


  configureDateWindowShiftControl(currentRange);
  applyDateFilter(); // Initial filtering
}

function getDateWindowShiftConfig(globalMin, globalMax, rangeStart, rangeEnd) {
  const selectedSpan = Math.max(0, rangeEnd - rangeStart);
  const stepDays = Math.max(1, Math.floor(selectedSpan / DAY_IN_MILLISECONDS) + 1);
  const stepMilliseconds = stepDays * DAY_IN_MILLISECONDS;
  return {
    stepDays,
    stepMilliseconds,
    minPage: Math.ceil((globalMin - rangeStart) / stepMilliseconds),
    maxPage: Math.floor((globalMax - rangeEnd) / stepMilliseconds)
  };
}

function configureDateWindowShiftControl(range = currentRange) {
  const control = document.getElementById("date-window-shift");
  const valueLabel = document.getElementById("date-window-shift-value");
  const stepLabel = document.getElementById("date-window-shift-step");
  const previousButton = document.getElementById("date-window-shift-previous");
  const nextButton = document.getElementById("date-window-shift-next");
  const panel = document.getElementById("date-filter-panel");
  if (!control || !valueLabel || !allTimestamps.length) return;
  if (control.dataset.shiftListenerBound !== "true") {
    control.addEventListener("input", event => {
      shiftSelectedDateWindow(event.target.value);
      updateDateWindowShiftButtons(event.target);
    });
    previousButton?.addEventListener("click", () => moveDateWindowByOnePeriod(-1));
    nextButton?.addEventListener("click", () => moveDateWindowByOnePeriod(1));
    if (panel) {
      const savedPanelState = localStorage.getItem(DATE_WINDOW_PANEL_STORAGE_KEY);
      const initialPanelMode = savedPanelState === "full" || savedPanelState === "compact" || savedPanelState === "minimal"
        ? savedPanelState
        : savedPanelState === "true"
          ? "full"
          : savedPanelState === "false"
            ? "compact"
            : window.matchMedia("(max-width: 768px)").matches ? "compact" : "full";
      const summary = document.getElementById("date-filter-summary");
      const setPanelMode = mode => {
        const normalizedMode = ["full", "compact", "minimal"].includes(mode) ? mode : "full";
        panel.open = true;
        panel.classList.toggle("is-compact", normalizedMode === "compact");
        panel.classList.toggle("is-minimal", normalizedMode === "minimal");
        panel.dataset.displayMode = normalizedMode;
        summary?.setAttribute("aria-expanded", String(normalizedMode === "full"));
        summary?.setAttribute("title", normalizedMode === "full"
          ? "Show compact date controls"
          : normalizedMode === "compact"
            ? "Reduce to one line"
            : "Expand date controls");
      };
      setPanelMode(initialPanelMode);
      summary?.addEventListener("click", event => {
        event.preventDefault();
        const currentMode = panel.dataset.displayMode || "full";
        const nextMode = currentMode === "full" ? "compact" : currentMode === "compact" ? "minimal" : "full";
        setPanelMode(nextMode);
        localStorage.setItem(DATE_WINDOW_PANEL_STORAGE_KEY, nextMode);
        preserveDatePlaybackDuringPanelToggle();
      });
    }
    control.dataset.shiftListenerBound = "true";
  }

  const [rangeStart, rangeEnd] = range.map(Number);
  const globalMin = allTimestamps[0];
  const globalMax = allTimestamps[allTimestamps.length - 1];
  const config = getDateWindowShiftConfig(globalMin, globalMax, rangeStart, rangeEnd);
  dateWindowShiftState = { ...config, rangeStart, rangeEnd };

  control.min = String(Math.min(0, config.minPage));
  control.max = String(Math.max(0, config.maxPage));
  control.value = "0";
  control.disabled = datePlaybackDirection !== 0 || (config.minPage === 0 && config.maxPage === 0);
  if (stepLabel) stepLabel.textContent = `${config.stepDays} day${config.stepDays > 1 ? "s" : ""}`;
  valueLabel.textContent = control.disabled
    ? `Selected period: ${config.stepDays} day${config.stepDays > 1 ? "s" : ""} (no complete adjacent period)`
    : `Move by ${config.stepDays}-day periods`;
  updateDateWindowShiftButtons(control);
}

function updateDateWindowShiftButtons(control = document.getElementById("date-window-shift")) {
  if (!control) return;
  const value = Number(control.value);
  const previousButton = document.getElementById("date-window-shift-previous");
  const nextButton = document.getElementById("date-window-shift-next");
  if (previousButton) previousButton.disabled = control.disabled || value <= Number(control.min);
  if (nextButton) nextButton.disabled = control.disabled || value >= Number(control.max);
}

function moveDateWindowByOnePeriod(direction) {
  if (datePlaybackDirection !== 0) return;
  resetDatePlaybackFeed("Timeline reset after manual range change");
  const control = document.getElementById("date-window-shift");
  if (!control || control.disabled) return;
  const nextValue = Math.max(Number(control.min), Math.min(Number(control.max), Number(control.value) + direction));
  control.value = String(nextValue);
  shiftSelectedDateWindow(nextValue);
  updateDateWindowShiftButtons(control);
}

function getShiftedDateRange(rangeStart, rangeEnd, stepMilliseconds, pageIndex) {
  const delta = Number(pageIndex) * stepMilliseconds;
  return [rangeStart + delta, rangeEnd + delta];
}

function shiftSelectedDateWindow(pageIndex) {
  if (datePlaybackDirection !== 0) return;
  resetDatePlaybackFeed("Timeline reset after manual range change");
  const slider = document.getElementById("slicer-range");
  const valueLabel = document.getElementById("date-window-shift-value");
  if (!slider?.noUiSlider || !dateWindowShiftState) return;

  const index = Number(pageIndex);
  const { rangeStart, rangeEnd, stepMilliseconds, stepDays } = dateWindowShiftState;
  const shiftedRange = getShiftedDateRange(rangeStart, rangeEnd, stepMilliseconds, index);
  updatingRangeFromWindowShift = true;
  // exactInput=true prevents each handle from being rounded independently to
  // noUiSlider's step grid, which would progressively change the window span.
  slider.noUiSlider.set(shiftedRange, true, true);
  updatingRangeFromWindowShift = false;
  scheduleDateHistogramScaleRefresh(shiftedRange);
  if (valueLabel) {
    const formatter = timestamp => new Date(timestamp).toLocaleDateString();
    valueLabel.textContent = `${formatter(shiftedRange[0])} – ${formatter(shiftedRange[1])} (${stepDays}-day period)`;
  }
}


function applyDateFilter() {
  const [min, max] = currentRange;

  const formatter = ts => datePlaybackAdvancedEnabled
    ? formatDatePlaybackTimestamp(ts)
    : new Date(ts).toLocaleDateString();
  document.getElementById("slicer-start-label").textContent = `From: ${formatter(min)}`;
  document.getElementById("slicer-end-label").textContent = `To: ${formatter(max)}`;

  graph.forEachEdge((e, attrs) => {
    const keep = isTimestampInCurrentRange(attrs.timestamp);
    graph.setEdgeAttribute(e, "hidden", !keep);
  });

  const visibleNodes = new Set();
  graph.forEachEdge((e) => {
    if (!graph.getEdgeAttribute(e, "hidden")) {
      visibleNodes.add(graph.source(e));
      visibleNodes.add(graph.target(e));
    }
  });

  graph.forEachNode((n) => {
    graph.setNodeAttribute(n, "hidden", !visibleNodes.has(n));
  });

  updateDateHistogramRange();

  rebuildVisibleGraphMetrics();

  refreshSelectedNodePanelIfOpen();

  renderer.refresh();
  refreshDatePlaybackFeedForCurrentRange();
}

function updateDateHistogramRange() {
  if (!histogramChart || !dateHistogramBins.length) return;
  const [min, max] = currentRange.map(Number);
  histogramChart.data.datasets[0].backgroundColor = dateHistogramBins.map(bin => {
    const overlaps = bin.end >= min && bin.start <= max;
    return overlaps ? "#4fc3f7" : "rgba(79, 195, 247, 0.18)";
  });
  histogramChart.update("none");
}

function hideNodePanel(options = {}) {
  setNodePanelOpen(false, options);
  selectedNode = null;
  strictTouchFocusedNode = null;
  syncNodeDirectionFilterControls();
  rebuildVisibleGraphMetrics();
  refreshDatePlaybackFeedForCurrentRange();
  renderer?.refresh();
}

function rebuildTransactionsByNeighbor() {
  transactionsByNeighbor = {}; // ⚠️ Assure-toi que cette variable est bien déclarée globalement avec let

  graph.forEachEdge((edge, attrs, source, target) => {
    const tx = {
      blockchain: attrs.blockchain,
      sender_key: source,
      receiver_key: target,
      sender_name: attrs.sender_name || null,
      receiver_name: attrs.receiver_name || null,
      command_type: attrs.label,
      status: attrs.status,
      timestamp: attrs.timestamp,
      hash: attrs.hash,
      fee: attrs.fee,
      amount: attrs.amount,
      block_id: attrs.block_id,
      block_hash: attrs.block_hash,
      memo: attrs.memo,
      label: attrs.label,
      token_contract: attrs.token_contract,
      token_receiver: attrs.token_receiver,
      token_amount: attrs.token_amount,
      token_name: attrs.token_name,
      token_decimals: attrs.token_decimals,
      contract_call_entrypoint: attrs.contract_call_entrypoint || null, // Valeur par défaut si non défini
      utxo_ambiguous: attrs.utxo_ambiguous === true,
      bitcoin_relation: attrs.bitcoin_relation || null,
      bitcoin_input_count: attrs.bitcoin_input_count ?? null,
      bitcoin_output_index: attrs.bitcoin_output_index ?? null,
      bitcoin_output_value: attrs.bitcoin_output_value ?? null,
    };

    if (!transactionsByNeighbor[source]) transactionsByNeighbor[source] = [];
    if (!transactionsByNeighbor[target]) transactionsByNeighbor[target] = [];

    transactionsByNeighbor[source].push(tx);
    transactionsByNeighbor[target].push(tx);
  });
}

document.addEventListener("keydown", function (event) {
  const tag = document.activeElement.tagName.toLowerCase();
  const input = document.getElementById("search-input");
  const searchDiv = document.getElementById("searchdiv");
  const clearBtn = document.getElementById("clear-search");

  if (event.key === "Escape" && activeLayoutHelpAnchor) {
    const helpAnchor = activeLayoutHelpAnchor;
    closeLayoutParameterHelp();
    helpAnchor.focus({ preventScroll: true });
    return;
  }

  if (event.key === "Escape" && !document.getElementById("error-popup")?.hidden) {
    closeErrorPopup();
    return;
  }

  // ESC clears search only if focused
  if (event.key === "Escape" && document.activeElement === input) {
    input.value = "";
    selectedNode = null;
    clearBtn.style.display = "none";
    searchDiv.style.display = "none";
    handleSearch("");
    renderer.refresh();
    return;
  } else if (event.key === "Escape") {
    if (document.getElementById("side-panel")?.classList.contains("open")) {
      hideNodePanel({ restoreFocus: true });
      return;
    }
    if (document.getElementById("left-sidebar")?.classList.contains("open")) {
      setLeftSidebarOpen(false, { restoreFocus: true });
      return;
    }
    if (isLayoutRunning) {
      layoutController.stop({ remember: true });
    }
  }

  // Ignore all other keys if typing in a field
  if (tag === "input" || tag === "textarea" || tag === "select" || document.activeElement.isContentEditable) return;

  if (handleGraphKeyboardNavigation(event)) return;

  // Layout (L)
  if (event.key === "l" || event.key === "L") {
    const layoutBtn = document.getElementById("layout-toggle-btn");
    if (layoutBtn) layoutBtn.click();
  }
  
  // Sidebar toggle (S)
  if (event.key === "s" || event.key === "S") {
    if (isFullscreen) {
      event.preventDefault();
      setFullscreenUiVisible(!fullscreenUiVisible, { openSidebar: true });
      return;
    }
    const menuBtn = document.getElementById("menu-toggle");
    if (menuBtn) menuBtn.click();
  }  
  
  // Fullscreen toggle (F)
  if (event.key === "f" || event.key === "F") {
    const fullscreenBtn = document.getElementById("fullscreen-toggle");
    if (fullscreenBtn) fullscreenBtn.click();
  }  
  
  // Delete selected node (Del, Backspace, D)
  if (
    selectedNode &&
    (event.key === "Delete" || event.key === "Backspace" || event.key === "d" || event.key === "D")
  ) {
    deleteSelectedNode(selectedNode);
  }

  // Focus search ("/")
  if (event.key === "/") {
    event.preventDefault(); // avoid triggering default quick-find
    searchDiv.style.display = "block";
    input.style.display = "block";
    input.focus();
  }
});

async function isWatched(address, chain) {
  const userId = getOrCreateUserId();
  try {
    const res = await fetch(`https://akirion.com:4665/api/iswatched?userId=${userId}&address=${encodeURIComponent(address)}&chain=${chain}`, {
      headers: { 'x-api-key': '0e74cb18-74fa-458e-8adb-f3a8096c0678' }
    });
    const json = await res.json();
    return json.isWatched;
  } catch (err) {
    console.error('Failed to check watch status:', err);
    return false;
  }
}

function getApiEndpoint(chain, watch = true) {
  const API_URL = "https://akirion.com:4665";

  if (chain === "mina") {
    return `${API_URL}/api/${watch ? "watch-mina" : "unwatch-mina"}`;
  }

  if (chain === "tezos") {
    return `${API_URL}/api/${watch ? "watch-tezos" : "unwatch-tezos"}`;
  }

  // Default to EVM chains (Ethereum, Polygon, BSC, etc.)
  return `${API_URL}/api/${watch ? "watch-alchemy" : "unwatch-alchemy"}`;
}

async function watchThisAddress(address, chain) {
  const API_KEY = "0e74cb18-74fa-458e-8adb-f3a8096c0678";
  const userId = getOrCreateUserId();
  const endpoint = getApiEndpoint(chain, true);

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY
    },
    body: JSON.stringify({ userId, address, chain })
  });

  const result = await res.json();
  //alert(`✅ Watch registered: ${result.status}`);
}

async function unwatchThisAddress(address, chain, refreshModal = false) {
  const API_KEY = "0e74cb18-74fa-458e-8adb-f3a8096c0678";
  const endpoint = getApiEndpoint(chain, false);
  const userId = getOrCreateUserId();
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': API_KEY
    },
    body: JSON.stringify({ userId, address, chain })
  }).then(() => {
    if (refreshModal) showWatchedAddressesModal();
    //alert(`✅ Unwatched: ${address} (${chain})`);
  });
}


async function unWatchThisAddress_old(address, chain) {
  const API_KEY = "0e74cb18-74fa-458e-8adb-f3a8096c0678";
  const userId = getOrCreateUserId();

  const res = await fetch("https://akirion.com:4665/api/unwatch-alchemy", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY
    },
    body: JSON.stringify({ userId, address, chain })
  });

  const result = await res.json();
  alert(`✅ Watch unregistered: ${result.status}`);
}

function renderWatchIcon(container, isWatched, address, chain, refreshCallback = null) {
  container.innerHTML = "";
  const icon = document.createElement("span");
  icon.title = isWatched ? "Unwatch address" : "Watch address";
  icon.style.cursor = "pointer";
  icon.style.fontSize = "18px";
  icon.textContent = isWatched ? "🔔" : "🔕";
  icon.dataset.busy = "false";

  icon.onclick = async () => {
    if (icon.dataset.busy === "true") return; // prevent spamming
    icon.dataset.busy = "true";

    try {
      await toggleWatch(!isWatched, address, chain);
      if (typeof refreshCallback === "function") {
        await refreshCallback(); // 🧠 use await here
  }
    } catch (err) {
      console.error("Watch toggle failed:", err);
    } finally {
      icon.dataset.busy = "false";
}
  };

  container.appendChild(icon);
}



async function toggleWatch(shouldWatch, address, chain) {
  const userId = getOrCreateUserId();
  const endpoint = getApiEndpoint(chain, shouldWatch);
  const method = shouldWatch ? 'POST' : 'POST'; // both are POST, different endpoints
  const body = JSON.stringify({ userId, address, chain });

  try {
    const res = await fetch(endpoint, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': '0e74cb18-74fa-458e-8adb-f3a8096c0678'
      },
      body
    });

    if (res.ok) {
      const watchSpan = document.getElementById("watch-status");
      if (watchSpan && chain === selectedBlockchain) renderWatchIcon(watchSpan, shouldWatch, address, chain);
      const favoriteSpan = document.getElementById("favorite-status");
      if (favoriteSpan) renderFavIcon(favoriteSpan, isFavorite(address, selectedBlockchain), address, selectedBlockchain);
      return shouldWatch;
    } else {
      throw new Error(`Failed to update watch status: ${await res.text()}`);
    }
  } catch (err) {
    console.error("Error updating watch status:", err);
    throw err;
  }
}

async function showWatchedAddressesModal() {
  const userId = getOrCreateUserId();
  try {
    const response = await fetch(`https://akirion.com:4665/api/watched?userId=${userId}`, {
      headers: { 'x-api-key': '0e74cb18-74fa-458e-8adb-f3a8096c0678' }
    });
    const data = await response.json();
    const list = document.getElementById('watched-list');
    list.innerHTML = '';
    list.innerHTML = `
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
      </table>
      <div style="max-height: 300px; overflow-y: auto;">
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tbody id="watched-table-body"></tbody>
      </table>
      </div>
    `;

    const tbody = document.getElementById('watched-table-body');
    data.watched.forEach(({ address, chain }) => {
      const shortened = address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-6)}` : address;
      const row = document.createElement('tr');
      row.innerHTML = `
        <td style="padding: 6px;font-size: 10px;"><code>${shortened}</code></td>
        <td style="padding: 6px;"><small style="color:#aaa">${chain}</small></td>
        <td style="padding: 6px; text-align: center;">
          <button onclick="unwatchThisAddress('${address}', '${chain}', true)" style="
            padding: 4px 10px;
            font-size: 10px;
            background: #e53935;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
          ">Unwatch</button>
        </td>
      `;

      tbody.appendChild(row);
    });
    document.getElementById('watched-modal').style.display = 'block';
  } catch (err) {
    alert('Error fetching watched addresses');
    console.error(err);
  }
}

function getOrCreateUserId() {
  let id = localStorage.getItem("mge_user_id");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("mge_user_id", id);
  }
  return id;
}

// UNUSED
function showInAppNotification(title, body) {
  const notif = document.createElement('div');
  notif.style.position = 'fixed';
  notif.style.bottom = '20px';
  notif.style.right = '20px';
  notif.style.background = '#333';
  notif.style.color = 'white';
  notif.style.padding = '12px 18px';
  notif.style.borderRadius = '8px';
  notif.style.boxShadow = '0 0 10px rgba(0,0,0,0.5)';
  notif.style.zIndex = 9999;
  notif.style.fontSize = '14px';
  notif.style.maxWidth = '300px';
  notif.style.cursor = 'pointer';
  notif.style.transition = 'opacity 0.3s';

  notif.innerHTML = `<strong>${title}</strong><br>${body}`;

  notif.onclick = () => notif.remove();

  document.body.appendChild(notif);

  // Auto-remove after 5 seconds
  setTimeout(() => notif.remove(), 10000);
}

function getFavorites() {
  return JSON.parse(localStorage.getItem("favorites")) || [];
}

function saveFavorites(favs) {
  localStorage.setItem("favorites", JSON.stringify(favs));
}

function isAddressInFavorites(address, chain) {
  return getFavorites().some(fav => fav.address === address && fav.chain === chain);
}

function isFavorite(address, chain) {
  const favorites = JSON.parse(localStorage.getItem("favorites") || "[]");
  return favorites.some(entry => entry.address === address && entry.chain === chain);
}

function unFavThisAddress(address, chain) {
  let favorites = getFavorites();
  favorites = favorites.filter(fav => !(fav.address === address && fav.chain === chain));
  saveFavorites(favorites);
}

function renderFavIcon(container, isFav, address, chain, refreshCallback = null) {
  container.innerHTML = "";
  const icon = document.createElement("span");
  icon.title = isFav ? "Remove from favorites" : "Add to favorites";
  icon.style.cursor = "pointer";
  icon.style.fontSize = "18px";
  icon.textContent = isFav ? "⭐" : "☆";
  icon.onclick = () => {
    toggleFavorite(!isFav, address, chain);
    if (typeof refreshCallback === "function") refreshCallback();
  };
  container.appendChild(icon);
}

function toggleFavorite(shouldAdd, address, chain) {
  const favorites = getFavorites();
  const index = favorites.findIndex(entry => entry.address === address && entry.chain === chain);

  if (shouldAdd && index === -1) {
    favorites.push({ address, chain, label: "" });
  } else if (!shouldAdd && index !== -1) {
    favorites.splice(index, 1);
  }

  saveFavorites(favorites);

  const favSpan = document.getElementById("favorite-status");
  if (favSpan) {
    renderFavIcon(favSpan, isFavorite(address, selectedBlockchain), address, selectedBlockchain);
  }
}

function toggleSort(key) {
  if (currentSortKey === key) {
    currentSortAsc = !currentSortAsc;
  } else {
    currentSortKey = key;
    currentSortAsc = true;
  }

  favorites.sort((a, b) => {
    const v1 = (a[currentSortKey] || "").toLowerCase();
    const v2 = (b[currentSortKey] || "").toLowerCase();
    return currentSortAsc ? v1.localeCompare(v2) : v2.localeCompare(v1);
  });

  renderFavoritesTable(favorites);

  // Update sort indicators
  modal.querySelectorAll("th[data-sort-key]").forEach(th => {
    const icon = th.querySelector(".sort-indicator");
    if (th.dataset.sortKey === currentSortKey) {
      icon.textContent = currentSortAsc ? "▲" : "▼";
    } else {
      icon.textContent = "↕";
    }
  });
}

function copyAddressToClipboard(el, address) {
  navigator.clipboard.writeText(address).then(() => {
    const toast = document.createElement("div");
    toast.textContent = "✅ Copied!";
    toast.style.cssText = `
      position: absolute;
      top: -18px;
      left: 0;
      background: #222;
      color: #fff;
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 4px;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.2s ease;
    `;
    el.appendChild(toast);
    requestAnimationFrame(() => (toast.style.opacity = "1"));
    setTimeout(() => {
      toast.style.opacity = "0";
      setTimeout(() => toast.remove(), 300);
    }, 1000);
  });
}

function showFavoritesAddressesModal() {
  let currentSortKey = null;
  let currentSortAsc = true;

  // Supprime tout modal existant pour repartir propre
  const existing = document.getElementById("favorites-overlay");
  if (existing) existing.remove();

  // Fonction de tri appelée depuis les en-têtes
  function toggleSort(key) {
    if (currentSortKey === key) {
      currentSortAsc = !currentSortAsc;
    } else {
      currentSortKey = key;
      currentSortAsc = true;
    }
    renderFavoritesTable(getFilteredFavorites());
    updateSortIndicators();
  }

  const modal = createFavoritesModal(toggleSort);
  modal.style.display = "flex";

  const favorites = getFavorites();
  const tableBody = modal.querySelector("#favorites-table-body");
  const searchInputs = modal.querySelectorAll(".fav-search");

  if (!tableBody) {
    console.error("❌ #favorites-table-body introuvable dans le modal.");
    console.log("Contenu du modal:", modal.outerHTML);
    return;
  }

  searchInputs.forEach(input => {
    input.addEventListener("input", () => {
      renderFavoritesTable(getFilteredFavorites());
    });
  });

  function getFilteredFavorites() {
    const [addrFilter, chainFilter, labelFilter] = Array.from(searchInputs).map(i => i.value.toLowerCase());
    let filtered = favorites.filter(f =>
      f.address.toLowerCase().includes(addrFilter) &&
      f.chain.toLowerCase().includes(chainFilter) &&
      (f.label || "").toLowerCase().includes(labelFilter)
    );

    if (currentSortKey) {
      filtered.sort((a, b) => {
        const valA = (a[currentSortKey] || "").toLowerCase();
        const valB = (b[currentSortKey] || "").toLowerCase();
        return currentSortAsc ? valA.localeCompare(valB) : valB.localeCompare(valA);
      });
    }

    return filtered;
  }

  function updateSortIndicators() {
    const indicators = modal.querySelectorAll(".sort-indicator");
    indicators.forEach(indicator => {
      const sortKey = indicator.closest("th")?.querySelector("input")?.dataset.sortKey;
      if (!sortKey) return;

      if (sortKey === currentSortKey) {
        indicator.textContent = currentSortAsc ? "▲" : "▼";
      } else {
        indicator.textContent = "↕";
      }
    });
  }

  function renderFavoritesTable(favs) {
    tableBody.innerHTML = "";
    favs.forEach(async ({ address, chain, label }) => {
    const shortened = address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-6)}` : address;
      const explorerURL = getExplorerURL("account", address, chain);
    const row = document.createElement("tr");

    row.innerHTML = `
        <td style="white-space: nowrap;">
          <code title="${address}" style="cursor: pointer; position: relative;" onclick="copyAddressToClipboard(this, '${address}')">
            ${shortened}
          </code>
        </td>     
        <td style="white-space: nowrap;">${chain}</td>
        <td style="width: 100%;">
          <input class="fav-label" value="${label || ""}" onchange="updateFavoriteLabel('${address}', '${chain}', this.value)"
                 style="width: 100%; box-sizing: border-box;" />
        </td>
        <td style="white-space: nowrap; text-align: right; width:1%;">
          <span id="watch-icon-${address}-${chain}" style="margin-left: 4px;"></span>
          <a class="fav-link" href="${explorerURL}" target="_blank" title="Voir dans explorer">🔗</a>
          <button class="fav-btn" title="QR Code" onclick="showQRCode('${address}')">📱</button>
          <button class="fav-btn" title="Fetch" onclick="fetchFavorite('${address}', '${chain}'); document.getElementById('favorites-overlay')?.remove();">🔍</button>
          <button class="fav-btn" title="Supprimer" onclick="unFavThisAddress('${address}', '${chain}'); showFavoritesAddressesModal()">❌</button>
      </td>
    `;
      tableBody.appendChild(row);
      // 🕵️ Check watch status and render the icon
      const isWatchedNow = await isWatched(address, chain);
      const iconContainer = row.querySelector(`#watch-icon-${address}-${chain}`);
      if (iconContainer) {
        const refreshIcon = async () => {
          const newStatus = await isWatched(address, chain);
          renderWatchIcon(iconContainer, newStatus, address, chain, refreshIcon);
        };
        renderWatchIcon(iconContainer, isWatchedNow, address, chain, refreshIcon); 
      }        
    });
    // 🔁 Refresh sort icons after render
    updateSortIndicators();
  }

  function addManualFavoriteRow() {
    const row = document.createElement("tr");

    const addressInput = document.createElement("input");
    addressInput.placeholder = "Full address";
    addressInput.style.cssText = "width:100%;background:#1a1a1a;color:#fff;";

    const chainSelect = document.createElement("select");
    [...EVM_CHAINS, "solana", "mina", "mina-devnet", "tezos", "bitcoin"].forEach(chain => {
      const opt = document.createElement("option");
      opt.value = chain;
      opt.textContent = getExplorerChainLabel(chain);
      chainSelect.appendChild(opt);
    });
    chainSelect.style.cssText = "width:100%;background:#1a1a1a;color:#fff;";

    const labelInput = document.createElement("input");
    labelInput.placeholder = "Label";
    labelInput.style.cssText = "width:100%;background:#1a1a1a;color:#fff;";

    const addBtn = document.createElement("button");
    addBtn.textContent = "✔";
    addBtn.className = "fav-btn";
    addBtn.onclick = () => {
      const address = addressInput.value.trim();
      const chain = chainSelect.value;
      const label = labelInput.value.trim();
      if (!address || !chain) return alert("Please fill all fields.");
      toggleFavorite(true, address, chain);
      updateFavoriteLabel(address, chain, label);
      
      // ✅ Update the `favorites` array
      favorites.push({ address, chain, label });      
      
  renderFavoritesTable(getFilteredFavorites());
    };

    [addressInput, chainSelect, labelInput, addBtn].forEach(el => {
      const td = document.createElement("td");
      td.appendChild(el);
      row.appendChild(td);
    });

    tableBody.prepend(row);
}

  const addButton = modal.querySelector("#add-favorite-btn");
  if (addButton) addButton.onclick = () => addManualFavoriteRow();

  // Initial render
  renderFavoritesTable(getFilteredFavorites());
}

function createFavoritesModal(toggleSortCallback) {
  const modal = document.createElement("div");
  modal.id = "favorites-overlay";
  modal.style.display = "flex";

  // Isolate editable controls from graph gestures and document-level mobile
  // handlers without cancelling their native focus or virtual keyboard.
  const editableSelector = "input:not([readonly]):not([disabled]), textarea:not([readonly]):not([disabled]), select:not([disabled])";
  ["pointerdown", "touchstart", "click", "focusin"].forEach(eventName => {
    modal.addEventListener(eventName, event => {
      if (event.target.closest(editableSelector)) event.stopPropagation();
    }, eventName === "touchstart" ? { passive: true } : false);
  });

  const closeButton = document.createElement("button");
  closeButton.textContent = "CLOSE";
  closeButton.className = "close-fav";
  closeButton.onclick = () => modal.remove();

  const title = document.createElement("h2");
  title.textContent = "⭐ Favorites";
  title.style.fontSize = "20px";
  title.style.marginBottom = "32px";

  const scrollWrapper = document.createElement("div");
  scrollWrapper.className = "favorites-scroll-wrapper";

  const table = document.createElement("table");
  table.className = "favorites-table"; // 📌 Add this for CSS
  table.style.cssText = `
    width: 100%;
    min-width: 400px;
    table-layout: fixed;
    border-collapse: collapse;
    font-size: 12px;
  `;

  const thead = document.createElement("thead");
  const tr = document.createElement("tr");

  const sortKeys = ["address", "chain", "label"];
  ["Adresse", "Blockchain", "Label"].forEach((placeholder, index) => {
    const sortKey = sortKeys[index];

    const th = document.createElement("th");
    //th.style.position = "relative";

    const inputWrapper = document.createElement("div");
    inputWrapper.style.position = "relative";
    inputWrapper.style.width = "100%";

    const input = document.createElement("input");
    input.className = "fav-search";
    input.placeholder = placeholder;
    input.dataset.sortKey = sortKey;
    input.style.cssText = `
      padding: 6px 22px 6px 6px;
      width: 100%;
      border-radius: 4px;
      border: 1px solid #444;
      background: #1a1a1a;
      color: #f0f0f0;
      font-size: 13px;
    `;

    const icon = document.createElement("span");
    icon.className = "sort-indicator";
    icon.textContent = "↕";
    icon.style.cssText = `
      position: absolute;
      right: 6px;
      top: 50%;
      transform: translateY(-50%);
      font-size: 11px;
      color: #aaa;
      cursor: pointer;
      user-select: none;
    `;

    icon.onclick = (e) => {
      e.stopPropagation();
      if (typeof toggleSortCallback === "function") {
        toggleSortCallback(sortKey);
      }
    };

    inputWrapper.appendChild(input);
    inputWrapper.appendChild(icon);
    th.appendChild(inputWrapper);

    tr.appendChild(th);
  });


  const emptydiv = document.createElement("input");
  emptydiv.className = "fav-search";
  emptydiv.placeholder = "Actions";
  emptydiv.style.cssText = `
      padding: 6px 22px 6px 6px;
      width: 100%;
      border-radius: 4px;
      border: 1px solid #444;
      background: #1a1a1a;
      color: #f0f0f0;
      font-size: 13px;
      
    `;  
  emptydiv.style.pointerEvents = "none";
  emptydiv.readOnly = true;
  const thActions = document.createElement("th");
  //thActions.style.background = "#333333";
  //thActions.style.border = "none";
  //thActions.style.opacity = "0";
  //thActions.style.pointerEvents = "none";
  thActions.style.display = "flex";
  //thActions.style.justifyContent = "flex-end";
  //thActions.style.alignItems = "center";
  thActions.appendChild(emptydiv);
  
  const addBtn = document.createElement("button");
  addBtn.textContent = "➕";
  addBtn.title = "Add a new favorite";
  addBtn.className = "fav-btn";
  addBtn.style.float = "right";
  addBtn.style.cssText = `
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    background: #333;
    color: #fff;
    border: 1px solid #555;
    cursor: pointer;
    margin-left: auto;
  `;
  
  //addBtn.onclick = () => addManualFavoriteRow();
  addBtn.id = "add-favorite-btn"; // we'll hook it later

  thActions.appendChild(addBtn);
  
  
  tr.appendChild(thActions);

  thead.appendChild(tr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  tbody.id = "favorites-table-body";
  table.appendChild(tbody);

  scrollWrapper.appendChild(table);
  modal.appendChild(closeButton);
  modal.appendChild(title);
  modal.appendChild(scrollWrapper);

  document.body.appendChild(modal);
  return modal;
}




function updateFavoriteLabel(address, chain, newLabel) {
  const favorites = getFavorites();
  const idx = favorites.findIndex(f => f.address === address && f.chain === chain);
  if (idx !== -1) {
    favorites[idx].label = newLabel;
    saveFavorites(favorites);

    // Keep an already-open search synchronized with a renamed favorite.
    const activeQuery = document.getElementById("search-input")?.value || "";
    if (activeQuery.trim() && graph && renderer) {
      handleSearch(activeQuery);
    }
  }
}


function fetchFavorite(address, chain) {
  launchGraphFetchFromShortcut(address, chain).catch(console.error);
  document.getElementById("favorites-overlay")?.remove();
}

async function launchGraphFetchFromShortcut(address, chain, depthOverride = null) {
  if (!address || !chain) return;

  const select = document.getElementById("blockchain-select");
  if (select && select.value !== chain) {
    select.value = chain;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  const baseKeyInput = document.getElementById("param-base-key");
  if (baseKeyInput) baseKeyInput.value = address;

  LIMIT = parseInt(document.getElementById("param-limit")?.value, 10);
  FIRST_ITERATION_LIMIT = parseInt(document.getElementById("param-first-iteration")?.value, 10);
  DEPTH = parseInt(document.getElementById("param-depth")?.value, 10);
  BASE_KEY = address.trim();
  API_TOKEN = document.getElementById("param-api-token")?.value.trim() || "";
  if (!syncFetchDateRangeFromInputs()) return;

  const wipeGraph = document.getElementById("wipe-select")?.value !== "no";
  const requestedDepth = Number.isInteger(depthOverride) ? depthOverride : DEPTH;
  await main(requestedDepth, wipeGraph, chain);
}

function showQRCode(address) {
  const modal = document.getElementById("qrcode-modal");
  const container = document.getElementById("qrcode-container");
  container.innerHTML = ''; // Clear previous QR code

  // Créer un conteneur centré
  const innerWrapper = document.createElement("div");
  innerWrapper.style.display = "flex";
  innerWrapper.style.flexDirection = "column";
  innerWrapper.style.alignItems = "center";
  innerWrapper.style.justifyContent = "center";

  // Générer le QR Code
  const qrDiv = document.createElement("div");
  new QRCode(qrDiv, {
    text: address,
    width: 200,
    height: 200,
    correctLevel: QRCode.CorrectLevel.M
  });
  innerWrapper.appendChild(qrDiv);

  // Ajouter l'adresse en dessous
  const label = document.createElement("p");
  label.style.marginTop = "10px";
  label.style.fontSize = "12px";
  label.style.wordBreak = "break-all";
  label.style.color = "#000";
  label.style.textAlign = "center";
  label.textContent = address;
  innerWrapper.appendChild(label);

  container.appendChild(innerWrapper);
  modal.style.display = "flex";
}

// ✅ Ensure DB version is 2 and uses message_id as key
function openNotificationDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('notificationDB', 2);

    request.onupgradeneeded = function(event) {
      const db = event.target.result;
      if (db.objectStoreNames.contains('notifications')) {
        db.deleteObjectStore('notifications');
      }
      db.createObjectStore('notifications', { keyPath: 'message_id' });
    };

    request.onsuccess = event => resolve(event.target.result);
    request.onerror = event => reject(event.target.error);
  });
}

// --- Load all notifications
function getSavedNotifications() {
  return openNotificationDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('notifications', 'readonly');
      const store = tx.objectStore('notifications');
      const getAll = store.getAll();
      getAll.onsuccess = () => resolve(getAll.result);
      getAll.onerror = reject;
    });
  });
}

// --- Save notification
function saveNotificationToStorage(data) {
  return openNotificationDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('notifications', 'readwrite');
      const store = tx.objectStore('notifications');

      const timestamp = Date.now();
      const newEntry = { ...data, timestamp };

      if (!newEntry.message_id) {
        console.warn('[UI] Cannot save notification: missing message_id');
        resolve();
        return;
      }

      const getRequest = store.get(newEntry.message_id);

      getRequest.onsuccess = () => {
        const existing = getRequest.result;

        if (existing) {
          const hasAllFields =
            existing.click_action &&
            existing.chain &&
            (existing.sender || existing.receiver || existing.address) &&
            existing.action_primary;

          if (hasAllFields) {
            console.log('[UI] Duplicate message_id with complete data, skipping:', newEntry.message_id);
          resolve();
            return;
        } else {
            // Overwrite with more complete data
            console.log('[UI] Overwriting incomplete notification:', newEntry.message_id);
            store.put(newEntry);
          }
        } else {
          console.log('[UI] Saving new notification:', newEntry.message_id);
          store.add(newEntry);
        }

        tx.oncomplete = () => resolve();
        tx.onerror = (err) => {
          console.error('[UI] IndexedDB transaction error:', err);
          reject(err);
        };
      };

      getRequest.onerror = reject;
    });
  });
}


// --- Update badge
async function updateNotificationBadge() {
  const badge = document.getElementById('notification-badge');
  if (!badge) return;

  try {
    const notifs = await getSavedNotifications();
    badge.textContent = notifs.length;
    badge.style.display = notifs.length > 0 ? 'inline-block' : 'none';
  } catch (err) {
    console.error('Badge update error:', err);
  }
}

function deleteNotification(message_id) {
  return openNotificationDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('notifications', 'readwrite');
      const store = tx.objectStore('notifications');
      store.delete(message_id);
      tx.oncomplete = resolve;
      tx.onerror = reject;
    });
  });
}

function clearAllNotifications() {
  return openNotificationDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('notifications', 'readwrite');
      tx.objectStore('notifications').clear();
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  });
}

async function confirmAndClearAllNotifications() {
  const confirmed = confirm('Delete all notifications? This action cannot be undone.');
  if (!confirmed) return;

  try {
    await clearAllNotifications();
    await updateNotificationBadge();
    await showNotificationList();
  } catch (error) {
    console.error('Failed to clear notifications:', error);
    showErrorPopup('Unable to clear notifications. Please try again.');
  }
}

function findNotificationOperationAmount(notification) {
  const queue = [notification];
  const visited = new Set();
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    for (const [key, value] of Object.entries(current)) {
      const normalizedKey = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
      const excluded = /coinbase|fee|balance|reward/.test(normalizedKey);
      const amountKey = /amount|value/.test(normalizedKey);
      const operationKey = /payment|operation|transaction|transfer/.test(normalizedKey);
      if (!excluded && amountKey && (operationKey || normalizedKey === "amount" || normalizedKey === "value")) {
        if (typeof value === "string" || typeof value === "number") return { key: normalizedKey, value };
      }
      if (value && typeof value === "object") queue.push(value);
      if (typeof value === "string" && /^[\[{]/.test(value.trim())) {
        try {
          const parsed = JSON.parse(value);
          if (parsed && typeof parsed === "object") queue.push(parsed);
        } catch (_error) {
          // Ordinary notification text is not structured payload data.
        }
      }
    }
  }
  return null;
}

function formatMinaNotificationAmount(notification) {
  const chain = String(notification?.chain || notification?.blockchain || "").toLowerCase();
  if (chain !== "mina" && chain !== "mina-devnet") return "";

  const minaAmount = notification?.amount_mina ?? notification?.amountMina;
  const explicitAmount = minaAmount ??
    notification?.payment_amount ?? notification?.paymentAmount ??
    notification?.operation_amount ?? notification?.operationAmount ??
    notification?.transaction_amount ?? notification?.transactionAmount ??
    notification?.amount ?? notification?.value;
  const discoveredAmount = explicitAmount === null || explicitAmount === undefined || explicitAmount === ""
    ? findNotificationOperationAmount(notification)
    : null;
  const rawAmount = discoveredAmount ? discoveredAmount.value : explicitAmount;
  if (rawAmount === null || rawAmount === undefined || rawAmount === "") return "";

  const rawAmountText = String(rawAmount).trim();
  const includesMinaUnit = /\bmina\b/i.test(rawAmountText);
  const numericAmount = Number(rawAmountText.replace(/\s*mina\s*$/i, "").replace(",", "."));
  if (!Number.isFinite(numericAmount)) return "";
  const declaredUnit = String(
    notification?.amount_unit || notification?.amountUnit || notification?.currency || notification?.symbol || ""
  ).trim().toLowerCase();
  const discoveredMinaUnit = discoveredAmount?.key?.includes("mina") || false;
  const alreadyInMina = minaAmount !== null && minaAmount !== undefined || declaredUnit === "mina" || includesMinaUnit || discoveredMinaUnit;
  const looksLikeNanomina = !alreadyInMina && Number.isInteger(numericAmount) && Math.abs(numericAmount) >= 1e6;
  const normalizedAmount = looksLikeNanomina ? numericAmount / 1e9 : numericAmount;
  return `${normalizedAmount.toFixed(2)} MINA`;
}

function getNotificationBodyWithoutStructuredAmount(notification) {
  return String(notification?.body || "")
    .split(/\r?\n/)
    .filter(line => !/^\s*Amount\s*:/i.test(line))
    .join("\n");
}

async function showNotificationList() {
  const container = document.getElementById('notification-list');
  
  const isLight   = currentTheme === 'light';

  // theme-aware palette
  const bgColor             = isLight ? '#fff' : '#222';
  const textColor           = isLight ? '#000' : '#fff';
  const secondaryTextColor  = isLight ? '#555' : '#aaa';
  const borderColor         = isLight ? '#ccc' : '#555';
  const btnBgDefault        = isLight ? '#eee' : '#444';
  const btnColorDefault     = isLight ? '#333' : '#ccc';  

  // style the container itself
  Object.assign(container.style, {
    background: bgColor,
    color: textColor,
    border: `1px solid ${borderColor}`,
    boxShadow: isLight
      ? '0 2px 8px rgba(0,0,0,0.15)'
      : '0 2px 8px rgba(0,0,0,0.5)',
  });
  
  const notifs = await getSavedNotifications();

  if (!notifs.length) {
    container.innerHTML = "<p style='margin:0;color:#888;'>No notifications</p>";
  } else {
    const header = `
      <div style="
        position: sticky;
        top: -8px;
        z-index: 2;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin: -8px -8px 8px;
        padding: 8px;
        background: ${bgColor};
        border-bottom: 1px solid ${borderColor};
      ">
        <strong>Notifications</strong>
        <button id="clear-all-notifications" type="button" style="
          padding: 4px 8px;
          color: white;
          background: #b3261e;
          border: none;
          border-radius: 4px;
          cursor: pointer;
          font-size: 11px;
        ">Clear all</button>
      </div>`;

    container.innerHTML = header + notifs
      .sort((a, b) => b.timestamp - a.timestamp)
      .map(n => {
        let graphButtons = '';
        const operationAmount = formatMinaNotificationAmount(n);
        const notificationBody = getNotificationBodyWithoutStructuredAmount(n);

        if (n.action_primary === 'show_graph' && n.chain) {
          if (n.sender) {
            graphButtons += `<button onclick="handleShowGraph('${n.chain}', '${n.sender}')" style="
              margin-top: 6px;
              margin-right: 6px;
              padding: 4px 8px;
              background: #2c88ff;
              color: white;
              border: none;
              border-radius: 4px;
              cursor: pointer;
              font-size: 11px;
            ">Sender</button>`;
          }
          if (n.receiver) {
            graphButtons += `<button onclick="handleShowGraph('${n.chain}', '${n.receiver}')" style="
              margin-top: 6px;
              margin-right: 6px;
              padding: 4px 8px;
              background: #27a745;
              color: white;
              border: none;
              border-radius: 4px;
              cursor: pointer;
              font-size: 11px;
            ">Receiver</button>`;
          }
          if (n.creatorAccount) {
            graphButtons += `<button onclick="handleShowGraph('${n.chain}', '${n.creatorAccount}')" style="
              margin-top: 6px;
              margin-right: 6px;
              padding: 4px 8px;
              background: #6f42c1;
              color: white;
              border: none;
              border-radius: 4px;
              cursor: pointer;
              font-size: 11px;
            ">BP</button>`;
          }
          if (n.coinbaseReceiverAccount) {
            graphButtons += `<button onclick="handleShowGraph('${n.chain}', '${n.coinbaseReceiverAccount}')" style="
              margin-top: 6px;
              margin-right: 6px;
              padding: 4px 8px;
              background: #D57109;
              color: white;
              border: none;
              border-radius: 4px;
              cursor: pointer;
              font-size: 11px;
            ">Coinbase</button>`;
          }
          if (!n.sender && !n.receiver && n.address) {
            graphButtons += `<button onclick="handleShowGraph('${n.chain}', '${n.address}')" style="
              margin-top: 6px;
              margin-right: 6px;
              padding: 4px 8px;
              background: #2c88ff;
              color: white;
              border: none;
              border-radius: 4px;
              cursor: pointer;
              font-size: 11px;
            ">Show Graph</button>`;
          }
        }

        const dismissBtn = `<button onclick="deleteAndRefresh('${n.message_id}')" style="
            margin-top: 6px;
            padding: 4px 8px;
            background: ${btnBgDefault};
            color: ${btnColorDefault};
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 11px;
          ">Dismiss</button>`;

        return `
          <div class="notif-item" data-id="${n.message_id}" style="
            padding: 6px 4px;
            border-bottom: 1px solid ${borderColor};
            position: relative;
            background: ${bgColor};
            color: ${textColor};
          ">
          <strong>${n.title}</strong><br>
            <small style="color: ${secondaryTextColor};">${notificationBody.replace(/\n/g, '<br/>')}</small><br/>
          ${operationAmount ? `<small class="notification-operation-amount" style="color: ${textColor};"><strong>Amount:</strong> ${operationAmount}</small><br/>` : ''}
          <small style="color: #aaa;">${new Date(n.timestamp).toLocaleString()}</small>
          <button style="
            position: absolute;
            top: 4px;
            right: 4px;
            background: transparent;
              color: ${secondaryTextColor};
            border: none;
            cursor: pointer;
            font-size: 14px;
          " title="Delete" onclick="deleteAndRefresh('${n.message_id}')">✖</button>
            <div style="margin-top: 6px;">${graphButtons}${dismissBtn}</div>
        </div>
        `;
      }).join('');

      document.getElementById('clear-all-notifications')
        ?.addEventListener('click', confirmAndClearAllNotifications);

      // ✅ Enable swipe-to-delete
      container.querySelectorAll('.notif-item').forEach(el => {
        let startX = null;

      // Mobile
      el.addEventListener('touchstart', e => { startX = e.touches[0].clientX; });
        el.addEventListener('touchmove', e => {
          if (startX === null) return;
          const deltaX = e.touches[0].clientX - startX;
          el.style.transform = `translateX(${Math.min(deltaX, 100)}px)`;
          el.style.opacity = `${1 - Math.min(deltaX / 100, 1)}`;
        });

        el.addEventListener('touchend', async () => {
          const deltaX = parseFloat(el.style.transform.replace(/[^0-9.-]/g, '') || 0);
          if (deltaX > 50) {
            const id = el.dataset.id;
            await deleteAndRefresh(id);
          } else {
            el.style.transform = '';
            el.style.opacity = '';
          }
          startX = null;
        });

        // --- Desktop: mouse
        let mouseStartX = null;

        el.addEventListener('mousedown', e => {
          mouseStartX = e.clientX;
          el.style.transition = 'none';
        });

        el.addEventListener('mousemove', e => {
          if (mouseStartX === null) return;
          const deltaX = e.clientX - mouseStartX;
          el.style.transform = `translateX(${Math.min(deltaX, 100)}px)`;
          el.style.opacity = `${1 - Math.min(deltaX / 100, 1)}`;
        });

        el.addEventListener('mouseup', async e => {
          const deltaX = e.clientX - mouseStartX;
          el.style.transition = 'transform 0.2s ease, opacity 0.2s ease';

          if (deltaX > 50) {
            const id = el.dataset.id;
            await deleteAndRefresh(id);
          } else {
            el.style.transform = '';
            el.style.opacity = '';
          }
          mouseStartX = null;
        });

        el.addEventListener('mouseleave', () => {
          mouseStartX = null;
          el.style.transform = '';
          el.style.opacity = '';
        });
      });
  }

  container.style.display = 'block';
}

// Global graph launcher
window.handleShowGraph = function(chain, address) {
  if (!chain || !address) return;
  console.log('[UI] Triggering graph display from notification list:', chain, address);
  launchGraphFetchFromShortcut(address, chain, 1).catch(console.error);
};


// Then attach it globally
window.deleteAndRefresh = async function(message_id) {
  await deleteNotification(message_id);
  await updateNotificationBadge();
  await showNotificationList();
};

function showToastNotification(title, body) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  const titleElement = document.getElementById('toast-title');
  const bodyElement = document.getElementById('toast-body');
  const closeButton = document.getElementById('toast-close');
  if (titleElement) titleElement.textContent = title || 'Notification';
  if (bodyElement) bodyElement.textContent = body || '';

  if (window._toastTimeout) {
    clearTimeout(window._toastTimeout);
  }

  const hideToast = () => {
    toast.classList.remove('show');
    setTimeout(() => {
      if (!toast.classList.contains('show')) toast.hidden = true;
    }, 240);
  };
  toast.hidden = false;
  requestAnimationFrame(() => toast.classList.add('show'));
  if (closeButton) closeButton.onclick = hideToast;
  window._toastTimeout = setTimeout(hideToast, 5000);
}

const SETTINGS_BACKUP_FORMAT = "minagraph-settings";
const SETTINGS_BACKUP_VERSION = 1;
const EXPORTABLE_LEGACY_STORAGE_KEYS = new Set([
  "apiTokens",
  "favorites",
  "layoutSettings",
  "minagraphEdgeThicknessMode",
  "minagraphFilterPanelVisible",
  "param-depth",
  "param-end-date",
  "param-first-iteration",
  "param-limit",
  "param-start-date",
  "selectedBlockchain",
]);

function isExportableMinagraphStorageKey(key) {
  const normalizedKey = String(key || "");
  return normalizedKey.startsWith("minagraph-") ||
    normalizedKey.startsWith("start-key-") ||
    EXPORTABLE_LEGACY_STORAGE_KEYS.has(normalizedKey);
}

function collectExportableLocalStorage(storage = localStorage) {
  const settings = {};
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!isExportableMinagraphStorageKey(key)) continue;
    const value = storage.getItem(key);
    if (value !== null) settings[key] = value;
  }
  return settings;
}

function normalizeImportedSettingsBackup(loadedData) {
  if (!loadedData || typeof loadedData !== "object" || Array.isArray(loadedData)) {
    throw new Error("Invalid JSON structure: expected a settings object.");
  }

  const isVersionedBackup = loadedData.format === SETTINGS_BACKUP_FORMAT;
  if (isVersionedBackup) {
    if (loadedData.version !== SETTINGS_BACKUP_VERSION ||
        !loadedData.settings || typeof loadedData.settings !== "object" || Array.isArray(loadedData.settings)) {
      throw new Error("Unsupported or invalid Minagraph settings backup.");
    }
  }

  const source = isVersionedBackup ? loadedData.settings : loadedData;
  const settings = {};
  for (const [key, value] of Object.entries(source)) {
    if (!isExportableMinagraphStorageKey(key) || value === undefined) continue;
    settings[key] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return settings;
}

function restoreExportableLocalStorage(settings, storage = localStorage) {
  const keysToRemove = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (isExportableMinagraphStorageKey(key)) keysToRemove.push(key);
  }
  keysToRemove.forEach(key => storage.removeItem(key));
  Object.entries(settings).forEach(([key, value]) => storage.setItem(key, value));
}

/** Saves all exportable Minagraph settings to a versioned JSON file. */
function saveLocalStorageToJsonFile(filename = 'localStorage_backup.json') {
    const timestamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14); 
    const fileToSave = `localStorage_backup_${timestamp}.json`;    

    try {
        const dataToSave = {
          format: SETTINGS_BACKUP_FORMAT,
          version: SETTINGS_BACKUP_VERSION,
          exportedAt: new Date().toISOString(),
          settings: collectExportableLocalStorage(),
        };
        console.log('localStorage data collected successfully.');
        const jsonString = JSON.stringify(dataToSave, null, 2);
        const blob = new Blob([jsonString], { type: 'application/json' });
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = fileToSave;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        console.log(`Download initiated for ${fileToSave}`);
        // Remove the alert - let the browser handle the download feedback
    } catch (error) {
        console.error('Error creating or downloading JSON file:', error);
        alert('Failed to prepare download. Check console for details.');
    }
}

/**
 * Loads localStorage data from a JSON file and restores it.
 *
 * @param {File} file The JSON file selected by the user.
 */
function loadLocalStorageFromJsonFile(file) {
    if (!file) {
        alert('No file selected.');
        return;
    }

    const reader = new FileReader();

    reader.onload = (event) => {
        try {
            const loadedData = JSON.parse(event.target.result);

            const settings = normalizeImportedSettingsBackup(loadedData);
            restoreExportableLocalStorage(settings);
            console.log('localStorage data restored successfully.');
            alert('Minagraph settings imported successfully. The application will now reload.');
            window.location.reload();
        } catch (error) {
            console.error('Error loading localStorage data from file:', error);
            alert(`Failed to load data from file: ${error.message}. Please ensure it's a valid JSON backup.`);
        }
    };

    reader.onerror = (error) => {
        console.error('Error reading file:', error);
        alert('Failed to read the selected file. Check console for details.');
    };

    reader.readAsText(file);
}

  function clearEverything() {
    // Clear localStorage
    localStorage.clear();

    // Clear sessionStorage
    sessionStorage.clear();

    // Clear all cookies
    document.cookie.split(';').forEach(cookie => {
      const eqPos = cookie.indexOf('=');
      const name = eqPos > -1 ? cookie.substr(0, eqPos) : cookie;
      document.cookie = name + '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/';
    });

    // Delete IndexedDB databases
    if (window.indexedDB && indexedDB.databases) {
      indexedDB.databases().then(dbs => {
        dbs.forEach(db => indexedDB.deleteDatabase(db.name));
      });
    }

    // Remove FCM tokens (if using Firebase)
    if (window.firebase && firebase.messaging) {
      firebase.messaging().getToken().then(token => {
        firebase.messaging().deleteToken(token);
      });
    }

    // Clear caches (Service Worker)
    if ('caches' in window) {
      caches.keys().then(names => names.forEach(name => caches.delete(name)));
    }

    console.log('✅ Everything cleared. Reloading...');

    // Reload after a short delay to ensure all async operations complete
    setTimeout(() => window.location.href = window.location.origin + window.location.pathname, 1000);
  }
  
  function getFavoriteName(address, chain = null) {
    const favorites = getFavorites();
    const addressMatches = favorite => addressesMatchForTransaction(favorite.address, address);
    const fav = (chain
      ? favorites.find(favorite => addressMatches(favorite) && favorite.chain === chain)
      : null) || favorites.find(addressMatches);
    return fav ? fav.label : null;
  }  
