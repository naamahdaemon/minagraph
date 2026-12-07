const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "..", "scripts", "script.js"), "utf8");
const names = [
  "getDecimalsForBlockchain",
  "parseNodeTransactionNumber",
  "getSortableNodeTransactionAmount",
  "addressesMatchForTransaction",
  "getNodeTransactionDirection",
  "summarizeNativeMovements",
  "includeBalanceRowsForVisibleChains"
];
const functions = names.map(name => {
  const match = source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`));
  assert.ok(match, `${name} should exist`);
  return match[0];
}).join("\n");
const assets = source.match(/const NATIVE_ASSET_BY_CHAIN = Object\.freeze\(\{[^]*?\n\}\);/)?.[0];
assert.ok(assets, "native asset map should exist");
const evmConfig = source.match(/const EVM_CHAIN_CONFIG = Object\.freeze\(\{[^]*?\n\}\);/)?.[0];
const evmChains = source.match(/const EVM_CHAINS = Object\.freeze\([^;]+;/)?.[0];
const alchemyEvmChains = source.match(/const ALCHEMY_EVM_CHAINS = Object\.freeze\([^;]+;/)?.[0];
const isEvmChain = source.match(/function isEvmChain\([^]*?\n\}/)?.[0];
const isAlchemyEvmChain = source.match(/function isAlchemyEvmChain\([^]*?\n\}/)?.[0];
assert.ok(evmConfig && evmChains && alchemyEvmChains && isEvmChain && isAlchemyEvmChain, "shared EVM chain configuration should exist");

const context = {};
vm.runInNewContext(`${evmConfig}\n${evmChains}\n${alchemyEvmChains}\n${isEvmChain}\n${isAlchemyEvmChain}\n${functions}\n${assets}\nresult = summarizeNativeMovements;`, context);
const summarize = context.result;
const evmNode = "0x1111111111111111111111111111111111111111";
const otherEvm = "0x2222222222222222222222222222222222222222";
const tokenHelpers = [
  "escapeHtmlText", "getTransactionTokenKey", "getTransactionTokenDescription",
  "summarizeTokenMovements", "formatTokenMovement", "renderTokenMovementSummary",
  "getTokenExplorerURL", "getMovementUsdValues", "getTokenUsdPriceId", "getTokenMovementBaseUnits"
].map(name => source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0]).join("\n");
vm.runInNewContext(`
  const isTokenMovement = type => ["token_transfer", "token_mint", "token_burn", "nft_transfer"].includes(type);
  const getKnownTokenInfo = () => null;
  const getExplorerURL = (kind, address) => \`https://explorer.example/\${kind}/\${address}\`;
  ${tokenHelpers}
  tokenSummary = summarizeTokenMovements;
  renderTokens = renderTokenMovementSummary;
  getUsdValues = getMovementUsdValues;
  getPriceId = getTokenUsdPriceId;
`, context);
const tokenTransfer = {
  blockchain: "ethereum", command_type: "token_transfer", token_contract: otherEvm,
  token_decimals: 6, token_symbol: "USDC", token_amount: "9007199254740993",
  sender_key: otherEvm, receiver_key: evmNode, status: "applied"
};
const tokenRows = context.tokenSummary([
  tokenTransfer,
  { ...tokenTransfer, token_amount: "0x1", sender_key: evmNode, receiver_key: otherEvm },
  { ...tokenTransfer, status: "reverted" },
  { ...tokenTransfer, blockchain: "base" }
], evmNode);
assert.equal(tokenRows.length, 2);
const ethereumToken = tokenRows.find(row => row.tx.blockchain === "ethereum");
assert.equal(ethereumToken.incoming, 9007199254740993n);
assert.equal(ethereumToken.outgoing, 1n);
assert.match(context.renderTokens(tokenRows), /^<details[^>]+">/);
assert.match(context.renderTokens(tokenRows, true), /^<details[^>]+ open>/);
assert.match(context.renderTokens(tokenRows), /href="https:\/\/explorer\.example\/account\/0x222/);
assert.doesNotMatch(context.renderTokens(tokenRows), /data-token-usd/);
assert.match(context.renderTokens(tokenRows, false, true), /data-token-usd="balance"/);
assert.equal(context.getPriceId(tokenTransfer), `ethereum:${otherEvm}`);
assert.equal(context.getPriceId({ ...tokenTransfer, blockchain: "base" }), `base:${otherEvm}`);
assert.equal(context.getUsdValues(2, 5, 3, 4).balance, 10);
assert.equal(context.getUsdValues(2, 5, 3, 4).net, -2);
assert.equal(context.getUsdValues(null, 5, 3, 4).net, null);
const solanaToken = context.tokenSummary(
  ["633.376188", "2.7", "4.7", "9.700000000000001"].map(token_amount => ({
    ...tokenTransfer, blockchain: "solana", token_amount, sender_key: evmNode, receiver_key: otherEvm
  })), evmNode
)[0];
assert.equal(solanaToken.outgoing, 650476188n, "Solana UI amounts must be converted to base units before summing");
assert.equal(context.tokenSummary([
  { ...solanaToken.tx, token_amount: "2" }, { ...solanaToken.tx, token_amount: "1e-6" }
], evmNode)[0].outgoing, 2000001n);

const bitcoinNode = "bc1q0wd209cv5k9pd9mhk7nspacywcj038xxdhnt5u";
const bitcoinSenderA = "1Nb1ykSD7J5k4RFjJQGsrD9gxBE6jzfNa9";
const bitcoinSenderB = "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy";

const ethereum = summarize([
  { blockchain: "ethereum", sender_key: otherEvm, receiver_key: evmNode, amount: "1.5", status: "applied", command_type: "transfer" },
  { blockchain: "ethereum", sender_key: evmNode, receiver_key: otherEvm, amount: "0.4", status: "applied", command_type: "transfer" },
  { blockchain: "ethereum", sender_key: otherEvm, receiver_key: evmNode, amount: "99", status: "applied", command_type: "token_transfer" },
  { blockchain: "ethereum", sender_key: otherEvm, receiver_key: evmNode, amount: "126.23", status: "applied", command_type: "contract_creation" },
  { blockchain: "ethereum", sender_key: otherEvm, receiver_key: evmNode, amount: "4.58", status: "applied", command_type: "contract_call" },
  { blockchain: "ethereum", sender_key: otherEvm, receiver_key: evmNode, amount: "8", status: "failed", command_type: "transfer" }
], evmNode)[0];
assert.equal(ethereum.incoming, 1.5);
assert.equal(ethereum.outgoing, 0.4);
assert.ok(Math.abs(ethereum.net - 1.1) < 1e-12);

const bitcoin = summarize([
  { blockchain: "bitcoin", hash: "same", sender_key: bitcoinSenderA, receiver_key: bitcoinNode, amount: "100000000", status: "applied", command_type: "transfer", utxo_ambiguous: true },
  { blockchain: "bitcoin", hash: "same", sender_key: bitcoinSenderB, receiver_key: bitcoinNode, amount: "100000000", status: "applied", command_type: "transfer", utxo_ambiguous: true },
  { blockchain: "bitcoin", hash: "ambiguous-out", sender_key: bitcoinNode, receiver_key: bitcoinSenderA, amount: "50000000", status: "applied", command_type: "transfer", utxo_ambiguous: true }
], bitcoinNode)[0];
assert.equal(bitcoin.incoming, 1, "ambiguous multi-input receipt must be counted once");
assert.equal(bitcoin.outgoing, 0, "ambiguous Bitcoin outgoing attribution must be excluded");
assert.equal(bitcoin.net, 1);
assert.equal(bitcoin.ambiguousOutgoingExcluded, true);

const tezosNode = "tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb";
const tezos = summarize([{
  blockchain: "tezos", sender_key: otherEvm, receiver_key: tezosNode,
  amount: "1000000", status: "applied", command_type: "transfer",
  token_contract: "KT1TargetAddress"
}], tezosNode)[0];
assert.equal(tezos.incoming, 1, "a native Tezos transfer must not be discarded because TzKT supplies a target contract field");

console.log("Native movement summary tests passed");
