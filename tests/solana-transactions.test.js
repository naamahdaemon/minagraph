const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');

const source = fs.readFileSync(path.join(__dirname, '../scripts/script.js'), 'utf8');
const adapter = source.match(/async function fetchSolanaTransactions\(publicKey, limit, baseUrl, load = null\) \{[\s\S]*?\n\}/)[0];
const classifier = source.match(/function getSolCommandType\(tx\) \{[\s\S]*?\n\}/)[0];

async function main() {
  const versions = ['legacy', 0, 1];
  const requests = [];
  const recipient = 'HA3iFYkMmh6NSijrJcjD9CNH7HJmryvocZrN7RDDRjta';
  const tokenAccount = 'g7Zs5nJTvF7xAeQfsi1875PCrdUhjJ85q21oC5gmiyL';
  const tokenSignature = '2JpMRYHwxjSBheeB3tLAeQUEuQwWE6z1Uf8Q82BEqwtU1CPQtVZaTSN88b7oQ38QpYtVgLamjbvmfx5LZ6iJBbbG';
  const sweepSignature = '5bFQcbRaTnwGBqBHzrZfKzDibdJv4796Go8nwWmE1gDJaPJ2bssM68DnUPA2B3Zt3Pmm6U2Vn86WV1zsF2TcAxUK';
  const sweepOwner = '6LY1JzAFVZsP2a2xKrtU6znQMQ5h4i7tocWdgrkZzkzF';
  const sweepAccount = '6TzYiZQXFt7nXyLq91QeBnEXTgmcvtxpQ61j2jUfMoa7';
  // Model the RPC version gate from the reported -32015 response over real HTTP.
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const rpc = JSON.parse(body);
    requests.push(rpc);
    res.setHeader('Content-Type', 'application/json');
    if (rpc.method === 'getTokenAccountsByOwner') {
      if (rpc.params[0] !== recipient) {
        res.end(JSON.stringify({ error: { code: -32601, message: 'Unavailable' } }));
      } else {
        res.end(JSON.stringify({ result: { value: [{ pubkey: tokenAccount }] } }));
      }
      return;
    }
    if (rpc.method === 'getSignaturesForAddress') {
      if (rpc.params[0] === sweepOwner) {
        res.end(JSON.stringify({ result: [{ signature: sweepSignature, slot: 477737394 }] }));
        return;
      }
      if (rpc.params[0] === recipient || rpc.params[0] === tokenAccount) {
        const duplicate = { signature: 'signature-0', slot: 477737288 };
        const history = rpc.params[0] === tokenAccount
          ? [{ signature: tokenSignature, slot: 477737289 }, duplicate] : [duplicate];
        res.end(JSON.stringify({ result: history }));
        return;
      }
      res.end(JSON.stringify({ result: versions.map((version, i) => ({ signature: `signature-${i}` })) }));
      return;
    }
    if (rpc.params[0] === sweepSignature) {
      const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
      const instruction = (source, amount) => ({
        program: 'spl-token', programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
        parsed: { type: 'transferChecked', info: {
          source, destination: sweepAccount, mint, tokenAmount: { amount, decimals: 6 }
        } }
      });
      const accountKeys = [sweepOwner, tokenAccount, sweepAccount, 'second-source'].map(pubkey => ({ pubkey }));
      const balances = amounts => amounts.map((uiAmount, index) => ({
        accountIndex: index + 1, mint, owner: [recipient, sweepOwner, 'second-owner'][index],
        uiTokenAmount: { uiAmount, decimals: 6 }
      }));
      res.end(JSON.stringify({ result: {
        slot: 477737394, blockTime: 1700000000,
        transaction: { signatures: [sweepSignature], message: {
          accountKeys, instructions: [instruction(tokenAccount, '571524619')]
        } },
        meta: {
          fee: 0, err: null, preBalances: [0, 0, 0, 0], postBalances: [0, 0, 0, 0],
          preTokenBalances: balances([571.524619, 0, 2]),
          postTokenBalances: balances([0, 573.524619, 0]),
          innerInstructions: [{ index: 0, instructions: [instruction('second-source', '1000000'), instruction('second-source', '1000000')] }]
        }
      } }));
      return;
    }
    if (rpc.params[0] === tokenSignature) {
      const tokenBalance = {
        accountIndex: 1, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        owner: recipient, uiTokenAmount: { uiAmount: 571.524619, decimals: 6 }
      };
      res.end(JSON.stringify({ result: {
        slot: 477737289, blockTime: 1700000000,
        transaction: { signatures: [tokenSignature], message: {
          accountKeys: [{ pubkey: 'sender' }, { pubkey: tokenAccount }],
          instructions: [{ program: 'spl-token', parsed: { type: 'transferChecked' } }]
        } },
        meta: { fee: 0, err: null, preBalances: [0, 0], postBalances: [0, 0], postTokenBalances: [tokenBalance] }
      } }));
      return;
    }
    const version = versions[Number(rpc.params[0].split('-')[1])];
    if (typeof version === 'number' && rpc.params[1].maxSupportedTransactionVersion < version) {
      res.end(JSON.stringify({ error: { code: -32015, message: 'Transaction version (1) is not supported' } }));
      return;
    }
    res.end(JSON.stringify({ result: {
      version, slot: 123, blockTime: 1700000000,
      transaction: { signatures: [rpc.params[0]], message: {
        accountKeys: [{ pubkey: 'sender' }, { pubkey: 'receiver' }],
        instructions: [{ program: 'system', parsed: { type: 'transfer' } }]
      } },
      meta: { fee: 5000, err: null, preBalances: [2000005000, 0], postBalances: [1000000000, 1000000000] }
    } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const context = vm.createContext({
      fetchAlchemy: fetch, console, FETCH_START_TIMESTAMP: null, FETCH_END_TIMESTAMP: null,
      cancelRequested: false,
      getTransactionTimestampMs: () => null,
      assertApiResponse: async response => assert.equal(response.status, 200),
      getApiErrorStatus: error => error.status,
      getKnownTokenInfo: () => ({ symbol: 'USDC' })
    });
    vm.runInContext(`${classifier}\n${adapter}`, context);
    const transactions = await context.fetchSolanaTransactions('sender', 3, `http://127.0.0.1:${server.address().port}`);
    assert.equal(transactions.length, 3, 'Legacy, v0 and v1 transfers must all be loaded');
    for (const tx of transactions) {
      assert.equal(tx.sender_key, 'sender');
      assert.equal(tx.receiver_key, 'receiver');
      assert.equal(tx.amount, '1000000000');
      assert.equal(tx.command_type, 'transfer');
    }
    assert.equal(requests.filter(r => r.method === 'getTransaction').length, 3);
    for (const rpc of requests.filter(r => r.method === 'getTransaction')) {
      assert.equal(rpc.params[1].maxSupportedTransactionVersion, 1);
      assert.equal(rpc.params[1].encoding, 'jsonParsed');
    }
    requests.length = 0;
    const recipientTransactions = await context.fetchSolanaTransactions(recipient, 2, `http://127.0.0.1:${server.address().port}`);
    const credits = recipientTransactions.filter(tx => tx.hash === tokenSignature);
    assert.equal(credits.length, 1);
    assert.equal(credits[0].receiver_key, recipient);
    assert.equal(credits[0].token_amount, '571.524619');
    assert.deepEqual(requests.filter(r => r.method === 'getTransaction').map(r => r.params[0]), [tokenSignature, 'signature-0']);
    const sweep = await context.fetchSolanaTransactions(sweepOwner, 3, `http://127.0.0.1:${server.address().port}`);
    assert.equal(sweep.length, 3, 'each SPL instruction yields a single edge');
    assert.equal(sweep[0].sender_key, recipient);
    assert.equal(sweep[0].receiver_key, sweepOwner);
    assert.equal(sweep[0].command_type, 'token_transfer');
    assert.equal(sweep[0].token_amount, '571.524619');
    assert.equal(new Set(sweep.map(tx => tx.transfer_id)).size, 3);
    console.log('Solana transaction compatibility tests passed');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
