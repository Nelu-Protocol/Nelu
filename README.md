\# Nelu Protocol



Read what a wallet request really does before you sign it. Built for Robinhood Chain.



Live at \[nelu.yachts](https://www.nelu.yachts)



\## What it does



Paste a transaction, a signature request, a link or an address. Nelu decodes the

data itself and tells you what it would actually do.



\- \*\*Check\*\* — decodes calldata and typed-data, simulates the call, and returns one

&#x20; of three verdicts: BLOCK, WARN or ALLOW. An unavailable check is BLOCK, never ALLOW.

\- \*\*Threat list\*\* — mirrors MetaMask's public phishing list in the browser, so a

&#x20; lookup tells nobody else, alongside Nelu's own confirmed entries.

\- \*\*Account\*\* — an optional prepaid balance held in a contract, not by us. You can

&#x20; withdraw it without asking anyone.

\- \*\*Docs\*\* — every warning explained in plain words.



ALLOW means nothing alarming was found. It does not mean something is safe.



\## What it cannot do



\- It cannot tell you whether a project will honour its promises.

\- It cannot see a contract's intent, only what the code does with your call.

\- It cannot protect you after you sign. The signature is yours.

\- It never asks for a seed phrase or a private key. Nothing on this site ever will.



\## Stack



Plain HTML, CSS and JavaScript. No framework, no bundler, no build step. ES modules,

one job per file.



| Layer | What |

|---|---|

| Pages | Static HTML, served as-is |

| Wallet | EIP-6963 provider discovery, no wallet library |

| Chain reads | `eth\_call`, `eth\_simulateV1` with fallbacks, BigInt only |

| Database | Neon Data API with anonymous tokens and row-level security |

| Threat data | MetaMask eth-phishing-detect, fetched client-side |

| Hosting | Vercel |



\## Chain



| | |

|---|---|

| Network | Robinhood Chain |

| Chain ID | 4663 (`0x1237`) |

| RPC | `https://rpc.mainnet.chain.robinhood.com` |

| Currency | ETH, 18 decimals |



\## Contracts



| Contract | Address |

|---|---|

| NeluRegistry | `0x7Ab1134F1594145f85CE74D223f4C60096B8Bcb8` |

| NeluPayments | `0x4bA2b0B498CD55cc500b1729Fb1968A2c181E79D` |



`NeluRegistry` publishes a Merkle root of the Nelu threat list on chain, so the list

can be checked for quiet edits. `NeluPayments` holds prepaid balances; spending

requires an EIP-712 signature from the account owner, and `withdraw` has no lock.



\*\*These contracts are not audited.\*\* Keep amounts small.



\## Running it locally



No install, no build. Any static server works:



&#x20;   python3 -m http.server 8000



Then open `http://localhost:8000`.



\## Security notes



\- No private key, seed phrase or mnemonic field exists anywhere in this project.

\- No transaction is sent without a confirm panel showing the full recipient address.

\- All value maths uses BigInt. `parseFloat` and `Number` are never used for amounts.

\- Only a hostname, an address being checked, or a token contract address ever leaves

&#x20; the browser. The pasted calldata and signature JSON do not.

\- The database is reachable only through row-level security policies. Reports can be

&#x20; written but not read back by visitors.



Found something? Open an issue, or use the report form on the threat list page.



\## Status



Early. Expect rough edges. Nelu Protocol is not affiliated with Robinhood.

